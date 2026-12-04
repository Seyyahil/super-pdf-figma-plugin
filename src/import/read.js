// Reads a PDF with pdf.js into a plain description of each page: paths, text,
// images, clipping and groups in drawing order, in the page's own coordinates
// (points, top-left origin). The Figma side turns that description into layers.
import { getDocument, OPS, ImageKind } from 'pdfjs-dist/legacy/build/pdf.mjs';
import 'pdfjs-dist/legacy/build/pdf.worker.mjs'; // runs pdf.js in this window; Figma may block workers
import { PDFDocument, PDFDict, PDFName, PDFRawStream } from 'pdf-lib';
import { cutPath, outline } from './cut.js';

const N = s => PDFName.of(s);
const MAX_IMAGE = 4096; // Figma's largest image side
const mul = (m, n) => [m[0]*n[0]+m[1]*n[2], m[0]*n[1]+m[1]*n[3], m[2]*n[0]+m[3]*n[2], m[2]*n[1]+m[3]*n[3], m[4]*n[0]+m[5]*n[2]+n[4], m[4]*n[1]+m[5]*n[3]+n[5]];
const apply = (m, x, y) => [m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]];
const linear = (m, x, y) => [m[0]*x + m[2]*y, m[1]*x + m[3]*y];
const scaleOf = m => Math.sqrt(Math.abs(m[0]*m[3] - m[1]*m[2]));
const round = v => Math.round(v * 100) / 100;
const BLEND = { multiply: 'MULTIPLY', screen: 'SCREEN', overlay: 'OVERLAY', darken: 'DARKEN', lighten: 'LIGHTEN', 'color-dodge': 'COLOR_DODGE', 'color-burn': 'COLOR_BURN', 'hard-light': 'HARD_LIGHT', 'soft-light': 'SOFT_LIGHT', difference: 'DIFFERENCE', exclusion: 'EXCLUSION', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR', luminosity: 'LUMINOSITY' };
const PAINT = { [OPS.fill]: 'f', [OPS.eoFill]: 'f*', [OPS.stroke]: 's', [OPS.closeStroke]: 's', [OPS.fillStroke]: 'fs', [OPS.eoFillStroke]: 'fs*', [OPS.closeFillStroke]: 'fs', [OPS.closeEOFillStroke]: 'fs*', [OPS.rawFillPath]: 'f' };

export async function openPdf(bytes) {
  // pdf.js takes ownership of the buffer it reads, so it gets its own copy.
  const doc = await getDocument({ data: bytes.slice(), fontExtraProperties: true, isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n), { width, height } = page.getViewport({ scale: 1 });
    pages.push({ n, width: round(width), height: round(height) });
  }
  return { doc, pages, fonts: pageFonts(bytes, doc.numPages) };
}

// pdf.js 6 closes a document through the task that opened it.
export function closePdf(doc) {
  doc?.loadingTask?.destroy().catch(() => {});
}

// Font names per page, read from the PDF's resources without drawing anything.
async function pageFonts(bytes, count) {
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    return pdf.getPages().map(page => {
      const names = new Set(), seen = new Set();
      const visit = resources => {
        if (!(resources instanceof PDFDict) || seen.has(resources)) return;
        seen.add(resources);
        const fonts = resources.lookup(N('Font'));
        if (fonts instanceof PDFDict) for (const [, ref] of fonts.entries()) {
          const font = pdf.context.lookup(ref), base = font instanceof PDFDict && font.lookup(N('BaseFont'));
          if (base) names.add(cleanFontName(base.decodeText()));
        }
        const objects = resources.lookup(N('XObject'));
        if (objects instanceof PDFDict) for (const [, ref] of objects.entries()) {
          const object = pdf.context.lookup(ref);
          if (object instanceof PDFRawStream && object.dict.lookup(N('Subtype'))?.toString() === '/Form') visit(object.dict.lookup(N('Resources')));
        }
      };
      visit(page.node.Resources());
      return [...names];
    });
  } catch {
    return Array.from({ length: count }, () => []);
  }
}
// Illustrator saves a .ai file without its PDF copy when Create PDF Compatible
// File is off. Its one page then only says to save it again with it on.
export async function savedWithoutPdf(doc) {
  if (doc.numPages !== 1) return false;
  const text = (await (await doc.getPage(1)).getTextContent()).items.map(item => item.str).join(' ');
  return /without PDF Content|PDF Compatible File/i.test(text);
}
export const cleanFontName = name => name.replace(/^[A-Z]{6}\+/, '').replace(/-Identity-[HV]$/, '');

export async function renderThumbnail(doc, n, width) {
  const page = await doc.getPage(n), base = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: width / base.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
  return canvas.toDataURL('image/png');
}

// The whole page as one picture, at twice its size where Figma allows it.
export async function readPageImage(doc, n) {
  const page = await doc.getPage(n), base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, MAX_IMAGE / Math.max(base.width, base.height)), viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#ffffff' }).promise;
  const bytes = await canvasBytes(canvas, true);
  return { width: round(base.width), height: round(base.height), images: { page: bytes }, nodes: [{ type: 'image', id: 'page', matrix: [base.width, 0, 0, base.height, 0, 0], opacity: 1 }], warnings: {} };
}

export async function canvasBytes(canvas, opaque) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, opaque ? 'image/jpeg' : 'image/png', 0.92));
  return new Uint8Array(await blob.arrayBuffer());
}

// One image as PNG or JPEG bytes, from pdf.js's decoded pixels.
async function imageBytes(img, tint) {
  let { width, height } = img;
  const source = document.createElement('canvas');
  source.width = width; source.height = height;
  const ctx = source.getContext('2d');
  let opaque = !tint;
  if (img.bitmap) { ctx.drawImage(img.bitmap, 0, 0); opaque = false; }
  else {
    const out = ctx.createImageData(width, height), d = out.data, src = img.data;
    if (tint) {
      // A stencil mask paints the current color wherever the mask is set.
      const [r, g, b] = hexRgb(tint), packed = src.length < width * height, row = (width + 7) >> 3;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4, on = packed ? (src[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 : src[y * width + x] > 127;
        d[i] = r; d[i+1] = g; d[i+2] = b; d[i+3] = on ? 255 : 0;
      }
    } else if (img.kind === ImageKind.RGBA_32BPP) {
      d.set(src.subarray(0, d.length));
      for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) { opaque = false; break; }
    } else if (img.kind === ImageKind.RGB_24BPP) {
      for (let i = 0, j = 0; i < d.length; i += 4, j += 3) { d[i] = src[j]; d[i+1] = src[j+1]; d[i+2] = src[j+2]; d[i+3] = 255; }
    } else {
      const row = (width + 7) >> 3;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const v = (src[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0, i = (y * width + x) * 4; d[i] = d[i+1] = d[i+2] = v; d[i+3] = 255; }
    }
    ctx.putImageData(out, 0, 0);
  }
  const scale = Math.min(1, MAX_IMAGE / Math.max(width, height));
  if (scale >= 1) return canvasBytes(source, opaque);
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(width * scale)); small.height = Math.max(1, Math.round(height * scale));
  const sctx = small.getContext('2d'); sctx.imageSmoothingQuality = 'high'; sctx.drawImage(source, 0, 0, small.width, small.height);
  return canvasBytes(small, opaque);
}
const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

// Filling a PDF path closes every outline, even ones written without a close.
// Figma fills only closed outlines, so `close` says which ones to close here:
// 'all' for fills and clips, 'touching' (only outlines that already end where
// they start) for shapes that are also stroked, 'none' for plain lines.
export function pathData(draw, m, close = 'all') {
  if (!draw?.length) return null; // pdf.js passes no data for an empty path
  const grow = (b, x0, y0, x1 = x0, y1 = y0) => b ? [Math.min(b[0], x0), Math.min(b[1], y0), Math.max(b[2], x1), Math.max(b[3], y1)] : [x0, y0, x1, y1];
  let d = '', bounds = null, sub = '', box = null, start = null, at = null, cur = null, drawn = false, closed = false, i = 0;
  const xy = () => apply(m, draw[i++], draw[i++]), text = p => round(p[0]) + ' ' + round(p[1]);
  const to = p => { box = grow(box, p[0], p[1]); cur = p; return at = text(p); };
  // A curve's box is where the curve reaches, not where its handles sit:
  // its ends, plus any point where it turns back along x or y.
  const reach = (p0, p1, p2, p3) => {
    for (let k = 0; k < 2; k++) {
      const a = p3[k] - 3 * p2[k] + 3 * p1[k] - p0[k], b = 2 * (p2[k] - 2 * p1[k] + p0[k]), c = p1[k] - p0[k], disc = b * b - 4 * a * c;
      const turns = Math.abs(a) < 1e-9 ? (Math.abs(b) < 1e-9 ? [] : [-c / b]) : disc < 0 ? [] : [(-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a)];
      for (const t of turns) if (t > 0 && t < 1) { const u = 1 - t, on = j => u * u * u * p0[j] + 3 * u * u * t * p1[j] + 3 * u * t * t * p2[j] + t * t * t * p3[j]; box = grow(box, on(0), on(1)); }
    }
  };
  // An outline with nothing drawn (a lone move) is left out.
  const finish = () => {
    if (drawn) {
      if (!closed && (close === 'all' || (close === 'touching' && at === start.text))) sub += 'Z ';
      d += sub; bounds = grow(bounds, ...box);
    }
    sub = ''; box = null; drawn = false; closed = false;
  };
  const move = p => { finish(); const t = to(p); start = { text: t, p }; sub = 'M ' + t + ' '; };
  // Drawing on after a close starts a new outline at the closed one's start.
  const draws = () => {
    if (closed) { const from = start; finish(); start = from; to(from.p); sub = 'M ' + from.text + ' '; }
    drawn = true;
  };
  while (i < draw.length) {
    switch (draw[i++]) {
      case 0: move(xy()); break;
      case 1: draws(); sub += 'L ' + to(xy()) + ' '; break;
      case 2: { draws(); const p0 = cur, p1 = xy(), p2 = xy(), p3 = xy(); reach(p0, p1, p2, p3); sub += 'C ' + text(p1) + ' ' + text(p2) + ' ' + to(p3) + ' '; break; }
      // A quadratic curve is a cubic with both handles two thirds of the way to its one.
      case 3: { draws(); const p0 = cur, q = xy(), p3 = xy(); reach(p0, [p0[0] + 2 / 3 * (q[0] - p0[0]), p0[1] + 2 / 3 * (q[1] - p0[1])], [p3[0] + 2 / 3 * (q[0] - p3[0]), p3[1] + 2 / 3 * (q[1] - p3[1])], p3); sub += 'Q ' + text(q) + ' ' + to(p3) + ' '; break; }
      case 4: if (drawn && !closed) { sub += 'Z '; closed = true; at = start.text; cur = start.p; } break;
      default: return null;
    }
  }
  finish();
  return d ? { d: d.trim(), bounds } : null;
}

const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const contains = (a, b, slack = 0.5) => a[0] <= b[0] + slack && a[1] <= b[1] + slack && a[2] >= b[2] - slack && a[3] >= b[3] - slack;
// An axis-aligned rectangle: one move, three or four lines, nothing curved.
const isRect = d => { const m = d.match(/^M (\S+) (\S+) L (\S+) (\S+) L (\S+) (\S+) L (\S+) (\S+)(?: L (\S+) (\S+))? Z$/); if (!m || (m[9] !== undefined && (m[9] !== m[1] || m[10] !== m[2]))) return false; const v = m.slice(1, 9).map(Number); return (v[0] === v[2] && v[3] === v[5] && v[4] === v[6] && v[7] === v[1]) || (v[1] === v[3] && v[2] === v[4] && v[5] === v[7] && v[6] === v[0]); };
// A box: one closed outline of straight sides along x and y, where each
// corner is square or a quarter round of its own size, as Figma draws a
// rectangle. A corner may be drawn as more than one curve. Text and icons
// sitting in one can become an auto-layout frame with the box's fill, border
// and corners. Gives the corner radii: top left, top right, bottom right,
// bottom left.
export function boxShape(d, bounds) {
  const [x0, y0, x1, y1] = bounds, w = x1 - x0, h = y1 - y0, tol = 0.6, t = d.split(' ');
  if (Math.min(w, h) < 12) return null;
  const pts = [], curved = [];
  let i = 0, closed = false;
  const num = () => Number(t[i++]), near = (p, q) => Math.abs(p[0] - q[0]) < tol && Math.abs(p[1] - q[1]) < tol;
  while (i < t.length) {
    const c = t[i++];
    if (closed) { if (c === 'Z') continue; return null; }
    if (c === 'M') { if (pts.length) return null; pts.push([num(), num()]); }
    else if (c === 'L' || c === 'C' || c === 'Q') { if (c !== 'L') i += c === 'C' ? 4 : 2; const p = [num(), num()]; if (!pts.length) return null; if (!near(p, pts[pts.length - 1])) { pts.push(p); curved.push(c !== 'L'); } }
    else if (c === 'Z') closed = true;
    else return null;
  }
  if (pts.length < 3) return null;
  // Closed: the last point is the first, or a straight side back to it.
  if (near(pts[pts.length - 1], pts[0])) pts.pop(); else if (closed) curved.push(false); else return null;
  const n = pts.length;
  if (curved.length !== n) return null;
  const edges = p => [Math.abs(p[1] - y0) < tol && 'top', Math.abs(p[0] - x1) < tol && 'right', Math.abs(p[1] - y1) < tol && 'bottom', Math.abs(p[0] - x0) < tol && 'left'].filter(Boolean);
  // Start where a side or a corner starts: at a point on an edge.
  const first = pts.findIndex(p => edges(p).length);
  if (first < 0) return null;
  const at = k => pts[(first + k) % n], isCurve = k => curved[(first + k) % n];
  const CORNERS = { 'top left': 0, 'left top': 0, 'top right': 1, 'right top': 1, 'right bottom': 2, 'bottom right': 2, 'bottom left': 3, 'left bottom': 3 };
  const radii = [null, null, null, null];
  let run = null;
  for (let k = 0; k < n; k++) {
    const a = at(k), b = at(k + 1), ea = edges(a), eb = edges(b);
    if (!isCurve(k)) {
      // A straight side: along x or y, on one of the box's edges.
      if (run) return null;
      const side = Math.abs(a[1] - b[1]) < tol ? ['top', 'bottom'] : Math.abs(a[0] - b[0]) < tol ? ['left', 'right'] : null;
      if (!side || !side.some(e => ea.includes(e) && eb.includes(e))) return null;
      continue;
    }
    // A corner: curves from a point on one edge to a point on the next.
    if (!run) { if (ea.length !== 1) return null; run = { from: a, edge: ea[0] }; }
    if (!eb.length) continue;
    if (eb.includes(run.edge)) return null;
    const corner = eb.map(e => CORNERS[run.edge + ' ' + e]).find(c => c !== undefined);
    if (corner === undefined || radii[corner] !== null) return null;
    const dx = Math.abs(b[0] - run.from[0]), dy = Math.abs(b[1] - run.from[1]), r = (dx + dy) / 2;
    if (dx < tol || Math.abs(dx - dy) > Math.max(tol, 0.08 * r) || r > Math.min(w, h) / 2 + tol) return null;
    radii[corner] = round(Math.min(r, Math.min(w, h) / 2));
    run = null;
  }
  if (run) return null;
  // A corner with no curve is square, and its point is on the outline.
  const points = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (let c = 0; c < 4; c++) if (radii[c] === null) { if (!pts.some(p => near(p, points[c]))) return null; radii[c] = 0; }
  return { radii };
}
// A path whose outline changed: whether it's still a box.
function withBox(node) { const box = node.type === 'path' && boxShape(node.d, node.bounds); delete node.box; return box ? { ...node, box } : node; }
const invertColor = hex => '#' + [1, 3, 5].map(i => (255 - parseInt(hex.slice(i, i + 2), 16)).toString(16).padStart(2, '0')).join('');
const union = (a, b) => a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b.slice();
const intersect = (a, b) => { if (!a || !b) return null; const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]; return r[0] <= r[2] && r[1] <= r[3] ? r : null; };
// An image drawn the right way up, not turned, skewed or mirrored.
const upright = m => m[0] > 0 && m[3] < 0 && Math.abs(m[1]) < 1e-3 && Math.abs(m[2]) < 1e-3;

export async function readPage(doc, n) {
  const page = await doc.getPage(n), viewport = page.getViewport({ scale: 1 });
  const list = await page.getOperatorList(), optional = await doc.getOptionalContentConfig();
  const V = viewport.transform, warnings = {}, images = {}, fonts = {};
  const warn = key => { warnings[key] = (warnings[key] || 0) + 1; };
  const object = (id) => new Promise(resolve => (id.startsWith('g_') ? page.commonObjs : page.objs).get(id, resolve));
  const root = [];
  let state = { ctm: [1, 0, 0, 1, 0, 0], base: [1, 0, 0, 1, 0, 0], fill: '#000000', stroke: '#000000', fillPaint: null, strokePaint: null, fillAlpha: 1, strokeAlpha: 1, blend: 'NORMAL', lineWidth: 1, cap: 'NONE', join: 'MITER', miter: 10, dash: [], font: null, size: 0, tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lineX: 0, lineY: 0, charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0, mode: 0, container: root };
  const stack = [], hidden = [];
  let pendingClip = null, pendingMask = null, imageCount = 0;
  const visible = () => !hidden.includes(true);
  const fillPaint = () => state.fillPaint ? { ...state.fillPaint, opacity: state.fillAlpha } : state.fill && { type: 'SOLID', color: state.fill, opacity: state.fillAlpha };
  const strokePaint = () => state.strokePaint ? { ...state.strokePaint, opacity: state.strokeAlpha } : state.stroke && { type: 'SOLID', color: state.stroke, opacity: state.strokeAlpha };
  const frameMatrix = () => mul(state.ctm, V);

  function shadingPaint(ir, matrix) {
    const m = mul(matrix, V);
    if (ir[0] === 'RadialAxial') {
      const stops = ir[3].map(([position, color]) => [position, color]);
      if (ir[1] === 'axial') return { type: 'LINEAR', from: apply(m, ...ir[4]), to: apply(m, ...ir[5]), stops };
      const r0 = ir[6], r1 = ir[7] || 1;
      return { type: 'RADIAL', center: apply(m, ...ir[5]), rx: linear(m, r1, 0), ry: linear(m, 0, r1), stops: stops.map(([p, c]) => [(r0 + p * (r1 - r0)) / r1, c]) };
    }
    warn(ir[0] === 'Mesh' ? 'meshGradients' : 'patterns');
    return null;
  }
  function addPath(draw, kind, rule) {
    const m = frameMatrix(), path = pathData(draw, m, kind.includes('s') ? (kind.includes('f') ? 'touching' : 'none') : 'all');
    if (!path || !visible()) return path;
    const fill = kind.includes('f') ? fillPaint() : null, stroke = kind.includes('s') ? strokePaint() : null;
    if (!fill && !stroke) return path;
    const container = state.container, last = container[container.length - 1], box = boxShape(path.d, path.bounds);
    // Neighbouring fills with the same paint become one layer, as long as their
    // outlines don't overlap, which keeps big outlined-text pages light in Figma.
    // Boxes stay apart: each can become a frame around what sits in it.
    if (fill && !stroke && !box && last?.type === 'path' && !last.box && !last.stroke && last.rule === rule && last.blend === state.blend && JSON.stringify(last.fill) === JSON.stringify(fill) && last.parts < 4000 && !last.parts_bounds.some(b => overlaps(b, path.bounds))) {
      last.d += ' ' + path.d; last.bounds = union(last.bounds, path.bounds); last.parts++; last.parts_bounds.push(path.bounds);
      return path;
    }
    const s = scaleOf(m);
    container.push({ type: 'path', d: path.d, bounds: path.bounds, rule, fill, stroke, blend: state.blend, parts: 1, parts_bounds: [path.bounds], ...(box ? { box } : {}),
      ...(stroke ? { strokeWeight: round(Math.max(state.lineWidth * s, 0.25)), cap: state.cap, join: state.join, miter: state.miter, dash: state.dash.map(v => round(v * s)) } : {}) });
    return path;
  }
  async function addImage(img, matrix, tint) {
    if (!img || !visible()) return;
    const id = 'i' + imageCount++;
    images[id] = await imageBytes(img, tint);
    state.container.push({ type: 'image', id, matrix: mul(matrix, V), opacity: state.fillAlpha, blend: state.blend });
  }
  // A soft mask's artwork, ready to mask. Illustrator's "Invert Mask" is a
  // transfer function that turns light to dark: the artwork's colors are
  // turned instead. Where a luminosity mask has no artwork it shows its
  // backdrop, black unless the PDF says otherwise.
  function maskArt({ art, box, luminance, backdrop, map }) {
    const near = f => map && Array.from({ length: 256 }, (_, i) => Math.abs(map[i] - f(i)) <= 1).every(Boolean);
    if (map && !near(i => i)) {
      if (near(i => 255 - i)) { backdrop = invertColor(backdrop); invertArt(art.children); }
      else warn('softMasks');
    }
    if (luminance && box && backdrop !== '#000000') art.children.unshift({ type: 'path', d: box.d, bounds: box.bounds, rule: 'NONZERO', fill: { type: 'SOLID', color: backdrop, opacity: 1 }, stroke: null, blend: 'NORMAL', parts: 1, parts_bounds: [box.bounds] });
    return { art, luminance };
  }
  function invertArt(list) {
    const paint = p => p && (p.type === 'SOLID' ? { ...p, color: invertColor(p.color) } : p.stops ? { ...p, stops: p.stops.map(([at, c]) => [at, invertColor(c)]) } : p);
    for (const node of list) {
      if (node.type === 'path') { node.fill = paint(node.fill); node.stroke = paint(node.stroke); }
      else if (node.type === 'run') { node.fill = paint(node.fill); node.stroke = paint(node.stroke); }
      else if (node.type === 'image') warn('softMasks');
      if (node.children) invertArt(node.children);
    }
  }
  function showText(glyphs) {
    const font = state.font && fonts[state.font];
    if (!font || !visible()) return;
    if (font.type3) { if (!font.invisible) warn('type3Text'); return; }
    const size = state.size, hs = state.hScale, dir = size < 0 ? -1 : 1, m = mul(mul(state.tm, state.ctm), V);
    const sy = Math.hypot(m[2], m[3]), sx = Math.hypot(m[0], m[1]), frameSize = Math.abs(size) * sy;
    let x = 0, text = '', inkFrom = null, inkTo = null;
    const x0 = state.x, start = apply(m, x0, state.y + state.rise);
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        const gap = -glyph * Math.abs(size) / 1000;
        x += gap;
        if (gap * hs * sx > 0.2 * frameSize && text && !text.endsWith(' ')) text += ' ';
        continue;
      }
      let ch = LIGATURES[glyph.unicode] ?? glyph.unicode ?? '';
      if (/^[0-9]$/.test(ch)) ch = digitForm(font, glyph.fontChar, ch);
      text += ch;
      const inked = ch.trim() !== '';
      if (inked && inkFrom === null) inkFrom = x;
      x += glyph.width * Math.abs(size) * (font.matrix[0] || 0.001) + (glyph.isSpace ? state.wordSpacing : 0) + state.charSpacing;
      if (inked) inkTo = x;
    }
    const advance = x * hs * dir;
    state.x += advance;
    if (state.mode === 3 || state.mode === 7 || !text) return;
    const end = apply(m, state.x, state.y + state.rise);
    // Where the letters are, without the spaces at either end.
    const ink = inkFrom === null ? null : [apply(m, x0 + inkFrom * hs * dir, state.y + state.rise), apply(m, x0 + inkTo * hs * dir, state.y + state.rise)];
    const paint = state.mode === 1 || state.mode === 5 ? null : fillPaint();
    state.container.push({ type: 'run', text, font: font.name, ascent: font.ascent, descent: font.descent, size: round(frameSize), start, end, ink, angle: Math.atan2(m[1], m[0]),
      fill: paint && paint.type === 'SOLID' ? paint : paint ? { type: 'SOLID', color: paint.stops?.[0]?.[1] || '#000000', opacity: paint.opacity } : null,
      stroke: state.mode === 1 || state.mode === 2 || state.mode === 5 || state.mode === 6 ? strokePaint() : null, letterSpacing: round(state.charSpacing * hs * sx) });
  }

  const { fnArray, argsArray } = list;
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i], a = argsArray[i];
    switch (op) {
      case OPS.save: stack.push(state); state = { ...state }; break;
      case OPS.restore: if (stack.length) state = stack.pop(); break;
      case OPS.transform: state.ctm = mul(a, state.ctm); break;
      case OPS.setLineWidth: state.lineWidth = a[0]; break;
      case OPS.setLineCap: state.cap = ['NONE', 'ROUND', 'SQUARE'][a[0]] || 'NONE'; break;
      case OPS.setLineJoin: state.join = ['MITER', 'ROUND', 'BEVEL'][a[0]] || 'MITER'; break;
      case OPS.setMiterLimit: state.miter = a[0]; break;
      case OPS.setDash: state.dash = a[0] || []; break;
      case OPS.setGState:
        for (const [key, value] of a[0]) {
          if (key === 'LW') state.lineWidth = value;
          else if (key === 'LC') state.cap = ['NONE', 'ROUND', 'SQUARE'][value] || 'NONE';
          else if (key === 'LJ') state.join = ['MITER', 'ROUND', 'BEVEL'][value] || 'MITER';
          else if (key === 'ML') state.miter = value;
          else if (key === 'D') state.dash = value[0] || [];
          else if (key === 'CA') state.strokeAlpha = value;
          else if (key === 'ca') state.fillAlpha = value;
          else if (key === 'BM') state.blend = BLEND[value] || 'NORMAL';
          else if (key === 'SMask') {
            // A soft mask covers what's painted while it's on, until the state
            // is restored: that becomes a mask group, with the mask's own
            // artwork, kept aside when pdf.js read it, at the bottom.
            // Turning masks off doesn't drop one still waiting: Illustrator
            // does that inside the mask's own artwork.
            if (state.unmasked) { state.container = state.unmasked; state.unmasked = null; }
            if (value && pendingMask) {
              const masked = { type: 'softmask', luminance: pendingMask.luminance, children: [pendingMask.art] };
              state.unmasked = state.container; state.container.push(masked); state.container = masked.children;
              pendingMask = null;
            }
          }
          else if (key === 'Font') await setFont(value[0], value[1]);
        }
        break;
      case OPS.setFillRGBColor: state.fill = a[0]; state.fillPaint = null; break;
      case OPS.setStrokeRGBColor: state.stroke = a[0]; state.strokePaint = null; break;
      case OPS.setFillTransparent: state.fill = null; state.fillPaint = null; break;
      case OPS.setStrokeTransparent: state.stroke = null; state.strokePaint = null; break;
      case OPS.setFillColorN: case OPS.setStrokeColorN: {
        let paint = null;
        if (a[0] === 'TilingPattern') warn('patterns');
        else paint = shadingPaint(await object(a[1]), mul(a[2] || [1, 0, 0, 1, 0, 0], state.base));
        if (op === OPS.setFillColorN) { state.fillPaint = paint; state.fill = paint ? null : '#808080'; }
        else { state.strokePaint = paint; state.stroke = paint ? null : '#808080'; }
        break;
      }
      case OPS.clip: pendingClip = 'NONZERO'; break;
      case OPS.eoClip: pendingClip = 'EVENODD'; break;
      case OPS.constructPath: {
        const kind = PAINT[a[0]];
        const path = kind ? addPath(a[1][0], kind, kind.includes('*') ? 'EVENODD' : 'NONZERO') : pathData(a[1][0], frameMatrix());
        if (pendingClip) {
          if (path && visible()) { const clip = { type: 'clip', d: path.d, bounds: path.bounds, rule: pendingClip, children: [] }; state.container.push(clip); state.container = clip.children; }
          pendingClip = null;
        }
        break;
      }
      case OPS.paintFormXObjectBegin: {
        stack.push(state); state = { ...state };
        if (a[0]) state.ctm = mul(a[0], state.ctm);
        state.base = state.ctm;
        const box = a[1];
        if (box && visible()) {
          const path = pathData([0, box[0], box[1], 1, box[2], box[1], 1, box[2], box[3], 1, box[0], box[3], 4], frameMatrix());
          const clip = { type: 'clip', d: path.d, bounds: path.bounds, rule: 'NONZERO', rect: true, children: [] };
          state.container.push(clip); state.container = clip.children;
        }
        break;
      }
      case OPS.paintFormXObjectEnd: if (stack.length) state = stack.pop(); break;
      case OPS.beginGroup: {
        stack.push(state); state = { ...state };
        const { smask, bbox, matrix } = a[0] || {};
        if (smask) {
          // A soft mask's own artwork isn't painted: it's kept aside when the
          // group ends, for the graphics state that turns the mask on.
          const art = { type: 'group', opacity: 1, blend: 'NORMAL', mask: true, children: [] };
          const box = bbox && pathData([0, bbox[0], bbox[1], 1, bbox[2], bbox[1], 1, bbox[2], bbox[3], 1, bbox[0], bbox[3], 4], mul(mul(matrix || [1, 0, 0, 1, 0, 0], state.ctm), V));
          state.maskArt = { art, box, luminance: smask.subtype !== 'Alpha', backdrop: smask.backdrop || '#000000', map: smask.transferMap };
          state.container = art.children; state.unmasked = null;
        } else {
          const group = { type: 'group', opacity: state.fillAlpha, blend: state.blend, children: [] };
          // A group is masked as a whole: turning masks off inside it doesn't
          // reach the mask outside it.
          state.container.push(group); state.container = group.children; state.maskArt = null; state.unmasked = null;
        }
        state.fillAlpha = state.strokeAlpha = 1; state.blend = 'NORMAL';
        break;
      }
      case OPS.endGroup: {
        const done = state.maskArt;
        if (stack.length) state = stack.pop();
        if (done && done !== state.maskArt) pendingMask = maskArt(done);
        break;
      }
      case OPS.shadingFill: {
        const paint = shadingPaint(await object(a[0]), state.ctm);
        if (paint && visible()) state.container.push({ type: 'path', d: `M 0 0 L ${round(viewport.width)} 0 L ${round(viewport.width)} ${round(viewport.height)} L 0 ${round(viewport.height)} Z`, bounds: [0, 0, viewport.width, viewport.height], rule: 'NONZERO', fill: { ...paint, opacity: state.fillAlpha }, stroke: null, blend: state.blend, parts: 1, parts_bounds: [] });
        break;
      }
      case OPS.paintImageXObject: await addImage(await object(a[0]), state.ctm); break;
      case OPS.paintInlineImageXObject: await addImage(a[0], state.ctm); break;
      case OPS.paintImageXObjectRepeat: { const img = await object(a[0]); for (let p = 0; p < a[3].length; p += 2) await addImage(img, mul([a[1], 0, 0, a[2], a[3][p], a[3][p + 1]], state.ctm)); break; }
      case OPS.paintImageMaskXObject: { const img = typeof a[0].data === 'string' ? await object(a[0].data) : a[0]; if (state.fill) await addImage(img, state.ctm, state.fill); else warn('patterns'); break; }
      case OPS.paintImageMaskXObjectGroup: for (const img of a[0]) if (state.fill) await addImage(img, mul(img.transform, state.ctm), state.fill); break;
      case OPS.paintSolidColorImageMask: addPath([0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 4], 'f', 'NONZERO'); break;
      case OPS.beginMarkedContentProps: hidden.push(a[0] === 'OC' && !optional.isVisible(a[1])); break;
      case OPS.beginMarkedContent: hidden.push(false); break;
      case OPS.endMarkedContent: hidden.pop(); break;
      case OPS.beginText: state.tm = [1, 0, 0, 1, 0, 0]; state.x = state.y = state.lineX = state.lineY = 0; break;
      case OPS.setFont: await setFont(a[0], a[1]); break;
      case OPS.setCharSpacing: state.charSpacing = a[0]; break;
      case OPS.setWordSpacing: state.wordSpacing = a[0]; break;
      case OPS.setHScale: state.hScale = a[0] / 100; break;
      case OPS.setLeading: state.leading = -a[0]; break;
      case OPS.setTextRise: state.rise = a[0]; break;
      case OPS.setTextRenderingMode: state.mode = a[0]; break;
      case OPS.setTextMatrix: state.tm = a[0]; state.x = state.y = state.lineX = state.lineY = 0; break;
      case OPS.moveText: state.x = state.lineX += a[0]; state.y = state.lineY += a[1]; break;
      case OPS.setLeadingMoveText: state.leading = a[1]; state.x = state.lineX += a[0]; state.y = state.lineY += a[1]; break;
      case OPS.nextLine: state.x = state.lineX; state.y = state.lineY += state.leading; break;
      case OPS.showText: case OPS.showSpacedText: showText(a[0]); break;
      case OPS.nextLineShowText: state.x = state.lineX; state.y = state.lineY += state.leading; showText(a[0]); break;
      case OPS.nextLineSetSpacingShowText: state.wordSpacing = a[0]; state.charSpacing = a[1]; state.x = state.lineX; state.y = state.lineY += state.leading; showText(a[2]); break;
    }
  }
  async function setFont(id, size) {
    state.font = id; state.size = size;
    if (!fonts[id]) {
      const f = await object(id);
      // Figma's exports add a hidden copy of the text in a font whose glyphs
      // draw nothing; that copy is for search, and its letters are already shapes.
      const drawing = new Set([OPS.constructPath, OPS.paintImageXObject, OPS.paintImageMaskXObject, OPS.paintInlineImageXObject, OPS.shadingFill, OPS.showText]);
      const invisible = !!f.isType3Font && Object.values(f.charProcOperatorList || {}).every(proc => !proc.fnArray?.some(op => drawing.has(op)));
      fonts[id] = { name: cleanFontName(f.name || f.loadedName || ''), loaded: f.loadedName, forms: {}, type3: !!f.isType3Font, invisible, matrix: f.fontMatrix || [0.001], ascent: f.ascent || 0.9, descent: f.descent || -0.25 };
    }
  }
  const view = [0, 0, viewport.width, viewport.height];
  return { width: round(viewport.width), height: round(viewport.height), nodes: await uprightCrops(onPage(finish(root, view), view), images), images, warnings };
}

// Layers wholly off the page can't be seen, and are left out: a PDF can draw
// past its page, and an EPS's artboards each show part of one drawing.
function onPage(nodes, view) {
  const out = [];
  for (const node of nodes) {
    // A turned line of text has only a rough box: it stays.
    if (!(node.type === 'text' && node.angle) && !intersect(boundsOf(node), view)) continue;
    if (node.type !== 'group' && node.type !== 'clip') { out.push(node); continue; }
    const children = onPage(node.children, view);
    if (children.length) out.push({ ...node, children });
  }
  return out;
}

// Text runs become text layers: runs on one baseline join into a line, and
// lines that share an edge and a steady spacing join into a paragraph.
// `view` is the part of the page these layers can show through: the page
// itself, cut down by every clip further out.
function finish(nodes, view) {
  const out = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.type !== 'run') {
      if (node.children) node.children = finish(node.children, node.type === 'clip' ? intersect(view, node.bounds) : view);
      if (node.type === 'path') { delete node.parts; delete node.parts_bounds; }
      if ((node.type === 'clip' || node.type === 'group') && !node.children.length) continue;
      // A soft mask with no artwork left hides everything; with nothing under it, there's nothing to show.
      if (node.type === 'softmask' && (!node.children[0]?.mask || node.children.length < 2)) continue;
      if (node.type === 'softmask' && node.luminance) plainMask(node);
      if (node.type === 'clip') {
        // PDFs clip far more than artwork masks anything: around placed art,
        // groups, the page. A rectangle is applied to what it holds instead,
        // so no mask is made: shapes are cut to it and pictures cropped.
        const box = node.rect || isRect(node.d) ? node.bounds : frameOf(node);
        const cut = box && node.children.map(child => cutTo(child, box, view));
        if (cut && !cut.includes(false)) { out.push(...cut.filter(Boolean)); continue; }
        // A filled box under the mask, covering all of it you can see, is the
        // mask's own shape filled: the way PDFs paint a gradient-filled shape.
        const [only] = node.children;
        if (node.children.length === 1 && only.type === 'path' && !only.stroke && isRect(only.d) && contains(only.bounds, intersect(node.bounds, view) || node.bounds, 0.01)) {
          out.push(withBox({ ...only, d: node.d, bounds: node.bounds, rule: node.rule })); continue;
        }
      }
      out.push(node);
      continue;
    }
    const runs = [];
    while (i < nodes.length && nodes[i].type === 'run') runs.push(nodes[i++]);
    i--;
    out.push(...paragraphs(lines(runs)));
  }
  return out;
}
// A luminosity mask drawn as white shapes on black (on its black backdrop)
// shows exactly what the shapes cover: an ordinary shape mask in Figma.
function plainMask(node) {
  const art = node.children[0], flat = list => list.flatMap(n => n.type === 'group' && n.opacity >= 1 && n.blend === 'NORMAL' ? flat(n.children) : [n]);
  const solid = (n, color) => n.type === 'path' && !n.stroke && n.blend === 'NORMAL' && n.fill?.type === 'SOLID' && n.fill.color === color && n.fill.opacity >= 1;
  const shapes = flat(art.children);
  while (shapes.length && solid(shapes[0], '#000000')) shapes.shift();
  if (shapes.length && shapes.every(n => solid(n, '#ffffff'))) { art.children = shapes; node.luminance = false; }
}
// One layer with a rectangular clip applied: unchanged, cut, cropped, or
// null when nothing of it is left. False when only a mask can do it: a stroke
// or live text the box would cut into.
function cutTo(node, box, view) {
  const bounds = boundsOf(node), seen = intersect(bounds, view);
  if (!seen || contains(box, seen, 0.01)) return node;
  if (!intersect(box, seen)) return null;
  switch (node.type) {
    case 'path': if (node.stroke) return contains(box, seen) && node; // falls through for fills
    case 'clip': { const cut = cutPath(node.d, box); return cut && withBox({ ...node, d: cut.d, bounds: cut.bounds }); }
    case 'image': {
      const crop = intersect(box, bounds);
      if (upright(node.matrix)) return { ...node, crop };
      return contains(box, seen) ? node : { ...node, crop, turned: true };
    }
    case 'group': {
      const kids = node.children.map(child => cutTo(child, box, view));
      if (kids.includes(false)) return false;
      const left = kids.filter(Boolean);
      return left.length ? { ...node, children: left } : null;
    }
    case 'softmask': {
      // What's masked is cut; the mask stays as it is.
      const [art, ...rest] = node.children, kids = rest.map(child => cutTo(child, box, view));
      if (kids.includes(false)) return false;
      const left = kids.filter(Boolean);
      return left.length ? { ...node, children: [art, ...left] } : null;
    }
    default: return contains(box, seen) && node;
  }
}
// A clip that isn't a rectangle can still crop one picture to a box, when
// every edge it doesn't share with that box runs along the picture's own edge.
function frameOf(clip) {
  const [image] = clip.children;
  if (clip.children.length !== 1 || image.type !== 'image') return null;
  const segs = outline(clip.d), [x0, y0, x1, y1] = clip.bounds, m = image.matrix;
  if (!segs.length || clip.d.split(/(?=M )/).length > 1 || segs.some(s => s.length !== 2)) return null;
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => apply(m, x, y));
  const off = (p, a, b) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
  const onBox = ([p, q]) => [x0, x1].some(x => Math.abs(p[0] - x) < 0.05 && Math.abs(q[0] - x) < 0.05) || [y0, y1].some(y => Math.abs(p[1] - y) < 0.05 && Math.abs(q[1] - y) < 0.05);
  const onPicture = ([p, q]) => corners.some((a, i) => { const b = corners[(i + 1) % 4]; return off(p, a, b) < 0.05 && off(q, a, b) < 0.05; });
  if (!segs.every(s => onBox(s) || onPicture(s))) return null;
  // Only a convex outline is the overlap of the box and the picture.
  const turn = segs.map((s, i) => { const t = segs[(i + 1) % segs.length]; return (s[1][0] - s[0][0]) * (t[1][1] - t[0][1]) - (s[1][1] - s[0][1]) * (t[1][0] - t[0][0]); }).filter(v => Math.abs(v) > 1e-6);
  if (!(turn.every(v => v > 0) || turn.every(v => v < 0))) return null;
  // ...and it has to lie on the picture's side of those edges.
  const mid = [0, 1].map(k => segs.reduce((sum, s) => sum + s[0][k], 0) / segs.length);
  const side = corners.map((a, i) => { const b = corners[(i + 1) % 4]; return (b[0] - a[0]) * (mid[1] - a[1]) - (b[1] - a[1]) * (mid[0] - a[0]); });
  return side.every(v => v >= 0) || side.every(v => v <= 0) ? clip.bounds : null;
}
// A turned picture cropped to a box becomes an upright picture of just the
// part that shows, at the picture's own resolution.
async function uprightCrops(nodes, images) {
  let n = 0;
  const visit = async list => {
    for (const [i, node] of list.entries()) {
      if (node.children) await visit(node.children);
      if (node.type !== 'image' || !node.turned) continue;
      const [x0, y0, x1, y1] = node.crop, m = node.matrix, bitmap = await createImageBitmap(new Blob([images[node.id]]));
      const density = Math.max(bitmap.width / Math.hypot(m[0], m[1]), bitmap.height / Math.hypot(m[2], m[3]));
      const scale = Math.min(density, MAX_IMAGE / Math.max(x1 - x0, y1 - y0)), canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((x1 - x0) * scale)); canvas.height = Math.max(1, Math.round((y1 - y0) * scale));
      const ctx = canvas.getContext('2d'), W = bitmap.width, H = bitmap.height;
      ctx.imageSmoothingQuality = 'high';
      // Image pixels to page: the picture's unit square has its top-left at (0, 1).
      ctx.setTransform(m[0] / W * scale, m[1] / W * scale, -m[2] / H * scale, -m[3] / H * scale, (m[2] + m[4] - x0) * scale, (m[3] + m[5] - y0) * scale);
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const id = node.id + '-crop' + n++;
      images[id] = await canvasBytes(canvas, false);
      list[i] = { type: 'image', id, matrix: [x1 - x0, 0, 0, -(y1 - y0), x0, y1], opacity: node.opacity, blend: node.blend };
    }
  };
  await visit(nodes);
  // Pictures now only shown cropped aren't sent to Figma at all.
  const used = new Set(), mark = list => list.forEach(node => { if (node.type === 'image') used.add(node.id); if (node.children) mark(node.children); });
  mark(nodes);
  for (const id of Object.keys(images)) if (!used.has(id)) delete images[id];
  return nodes;
}
// Footnote marks and the like: small text raised or lowered off its line.
// Figma can't raise part of a text layer, so digits and signs become the
// superscript or subscript characters fonts draw for exactly this.
const SUPER = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '–': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '–': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎' };
// A digit the PDF calls "2" may be drawn with the font's superscript or
// subscript figure, as Illustrator does for m² or H₂O. Its ink tells: a
// superscript figure starts well above the baseline, a subscript one stops
// well below the height of figures. Measured in the PDF's own font, which
// pdf.js has loaded into the page.
let measurer = null;
// Ligatures are spelt out: Figma's font joins the letters itself, and may not
// have the ligature characters.
const LIGATURES = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };
function digitForm(font, fontChar, digit) {
  if (!font.loaded || !fontChar) return digit;
  if (font.forms[fontChar] === undefined) {
    font.forms[fontChar] = digit;
    try {
      if (typeof document !== 'undefined' && document.fonts?.check(`10px "${font.loaded}"`)) {
        measurer ||= (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(8, 8) : document.createElement('canvas')).getContext('2d');
        measurer.font = `100px "${font.loaded}"`;
        const m = measurer.measureText(fontChar), top = m.actualBoundingBoxAscent / 100, bottom = -m.actualBoundingBoxDescent / 100;
        if (top - bottom < 0.6 && top > bottom) font.forms[fontChar] = bottom > 0.2 ? 'super' : top < 0.45 ? 'sub' : digit;
      }
    } catch { /* no fonts to measure with: keep the digit */ }
  }
  const form = font.forms[fontChar];
  return form === 'super' ? SUPER[digit] : form === 'sub' ? SUB[digit] : digit;
}
const script = (text, table) => /[^ ,]/.test(text) && [...text].every(ch => table[ch] || ch === ',' || ch === ' ') ? [...text].map(ch => table[ch] || ch).join('') : null;
export function lines(runs) {
  const result = [];
  for (const run of runs) {
    const line = result[result.length - 1], prev = line?.runs[line.runs.length - 1];
    const along = prev && Math.cos(run.angle) * (run.start[0] - prev.end[0]) + Math.sin(run.angle) * (run.start[1] - prev.end[1]);
    const across = prev && -Math.sin(run.angle) * (run.start[0] - prev.end[0]) + Math.cos(run.angle) * (run.start[1] - prev.end[1]);
    const level = prev && Math.abs(run.angle - prev.angle) < 0.01;
    if (level && Math.abs(across) < 0.2 * Math.max(run.size, prev.size) && along > -0.3 * run.size && along < 1.5 * run.size) {
      if (along > 0.15 * run.size && !prev.text.endsWith(' ') && !run.text.startsWith(' ')) run.text = ' ' + run.text;
      line.runs.push(run);
      continue;
    }
    const marks = level && run.size < 0.85 * prev.size && Math.abs(across) < 0.6 * prev.size && along > -0.3 * prev.size && along < 0.6 * prev.size && script(run.text, across < 0 ? SUPER : SUB);
    if (marks) {
      // It joins the line at the line's size, set back on the line's baseline.
      const nx = -Math.sin(run.angle), ny = Math.cos(run.angle), down = p => [p[0] - nx * across, p[1] - ny * across];
      run.start = down(run.start); run.end = down(run.end); run.ink = run.ink && run.ink.map(down);
      run.text = marks; run.size = prev.size; run.letterSpacing = 0;
      line.runs.push(run);
    } else if (run.ink) result.push({ runs: [run] });
    // Spaces alone on a line show nothing, so they make no layer.
  }
  for (const line of result) {
    const first = line.runs[0], last = line.runs[line.runs.length - 1], inked = line.runs.filter(r => r.ink);
    line.start = first.start; line.end = last.end; line.angle = first.angle;
    line.size = Math.max(...line.runs.map(r => r.size));
    // The line's letters, first to last: what alignment and widths go by.
    line.left = inked[0].ink[0]; line.right = inked[inked.length - 1].ink[1];
  }
  return result;
}
const sizes = line => line.runs.filter(r => r.text.trim()).map(r => r.size);
export function paragraphs(lines) {
  const out = [];
  let group = null;
  const close = () => { if (group) out.push(textNode(group)); group = null; };
  for (const line of lines) {
    const prev = group?.lines[group.lines.length - 1];
    // Lines of one paragraph share a text size, even when one also has a
    // bigger lead-in; a heading over body text shares none.
    if (prev && Math.abs(line.angle) < 0.01 && Math.abs(prev.angle) < 0.01 && sizes(line).some(a => sizes(prev).some(b => Math.abs(a - b) < 0.5))) {
      const gap = line.start[1] - prev.start[1], gaps = [...group.gaps, gap];
      // Centred lines may sit a little apart: a hanging indent under a bullet
      // moves the lines after the first by half of it, which Figma can't do.
      const off = { LEFT: Math.abs(line.left[0] - prev.left[0]), RIGHT: Math.abs(line.right[0] - prev.right[0]), CENTER: Math.abs((line.left[0] + line.right[0]) / 2 - (prev.left[0] + prev.right[0]) / 2) };
      const fits = { LEFT: off.LEFT < 1, RIGHT: off.RIGHT < 1, CENTER: off.CENTER < Math.max(1, 0.5 * Math.min(line.size, prev.size)) };
      const align = group.align ?? ['LEFT', 'RIGHT', 'CENTER'].filter(a => fits[a]).sort((a, b) => off[a] - off[b])[0];
      const keeps = !!align && fits[align];
      // Lines are evenly spaced, apart from a bigger gap between paragraphs,
      // as under a heading: up to one line more than the rest.
      const even = Math.max(...gaps) - Math.min(...gaps) <= Math.min(line.size, prev.size);
      if (gap > 0.8 * line.size && gap < 2.2 * line.size && even && keeps) { group.lines.push(line); group.gaps = gaps; group.align = align; continue; }
    }
    close();
    group = { lines: [line], gaps: [] };
  }
  close();
  return out;
}
// Lines already known to be one paragraph, in this alignment.
export const textLayer = (lines, align) => textNode({ lines, gaps: lines.slice(1).map((line, i) => line.start[1] - lines[i].start[1]), align });
// One text layer. Spaces at the ends of lines go: they show nothing, and
// would move centred or right-aligned lines in Figma. The closest lines set
// the line height; a bigger gap is space after that paragraph.
function textNode({ lines, gaps, align = 'LEFT' }) {
  const first = lines[0], run = first.runs[0], segments = [];
  lines.forEach((line, i) => {
    const texts = line.runs.map(r => r.text);
    for (let k = texts.length - 1; k >= 0; k--) { texts[k] = texts[k].replace(/\s+$/, ''); if (texts[k]) break; }
    texts[0] = texts[0].replace(/^\s+/, '');
    line.runs.forEach((r, j) => { if (texts[j] || (i && !j)) segments.push({ text: (i && !j ? '\n' : '') + texts[j], font: r.font, size: r.size, fill: r.fill, stroke: r.stroke, letterSpacing: r.letterSpacing }); });
  });
  const step = gaps.length ? Math.min(...gaps) : null, spacing = gaps.map(g => round(g - step));
  const left = Math.min(...lines.map(l => l.left[0])), right = Math.max(...lines.map(l => l.right[0]));
  return { type: 'text', segments, align, angle: first.angle, origin: first.left, left, right, lineHeight: step ? round(step) : null, ...(spacing.some(v => v > 0.05) ? { spacing } : {}),
    widths: lines.map(l => round(Math.hypot(l.right[0] - l.left[0], l.right[1] - l.left[1]))), size: first.size, ascent: run.ascent, descent: run.descent,
    bounds: [left, first.start[1] - first.size, right, lines[lines.length - 1].start[1] + 0.3 * first.size] };
}
function boundsOf(node) {
  if (node.type === 'image' && node.crop) return node.crop;
  if (node.type === 'path' && node.stroke) {
    // A stroke reaches past its outline: half its width, further at mitred corners and square ends.
    const b = node.bounds, pad = node.strokeWeight / 2 * Math.max(node.join === 'MITER' ? node.miter : 1, node.cap === 'SQUARE' ? Math.SQRT2 : 1);
    return [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
  }
  if (node.bounds) return node.bounds;
  if (node.type === 'image') { const m = node.matrix, pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => apply(m, x, y)); return [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))]; }
  const all = list => list.reduce((b, child) => union(b, boundsOf(child)), null);
  if (node.type === 'softmask') { const [art, ...rest] = node.children, under = all(rest); return intersect(boundsOf(art), under) || under || [0, 0, 0, 0]; }
  return all(node.children || []) || [0, 0, 0, 0];
}

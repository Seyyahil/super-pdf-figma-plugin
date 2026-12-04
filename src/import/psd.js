// Reads a Photoshop file with ag-psd into the same page description the PDF
// reader makes, in the file's pixels: text, shapes, pictures and groups from
// the bottom layer up. Each artboard is a page; a file without artboards is
// one page the size of the canvas.
import { readPsd } from 'ag-psd';
import { boxShape, canvasBytes } from './read.js';

const MAX_IMAGE = 4096; // Figma's largest image side
const round = v => Math.round(v * 100) / 100;
const BLEND = { normal: 'NORMAL', 'pass through': 'NORMAL', darken: 'DARKEN', multiply: 'MULTIPLY', 'color burn': 'COLOR_BURN', 'linear burn': 'LINEAR_BURN', lighten: 'LIGHTEN', screen: 'SCREEN', 'color dodge': 'COLOR_DODGE', 'linear dodge': 'LINEAR_DODGE', overlay: 'OVERLAY', 'soft light': 'SOFT_LIGHT', 'hard light': 'HARD_LIGHT', difference: 'DIFFERENCE', exclusion: 'EXCLUSION', hue: 'HUE', saturation: 'SATURATION', color: 'COLOR', luminosity: 'LUMINOSITY' };
const OPS = { combine: 'UNION', subtract: 'SUBTRACT', intersect: 'INTERSECT', exclude: 'EXCLUDE' };
const ALIGN = { inside: 'INSIDE', center: 'CENTER', outside: 'OUTSIDE' };
const CAP = { butt: 'NONE', round: 'ROUND', square: 'SQUARE' };
const JOIN = { miter: 'MITER', round: 'ROUND', bevel: 'BEVEL' };
// Photoshop's own placeholder font, which draws nothing.
const INVISIBLE = 'AdobeInvisFont';

export function openPsd(bytes, name) {
  const psd = readPsd(bytes, { skipThumbnail: true, skipLinkedFilesData: true });
  const top = psd.children ?? [], boards = top.filter(l => l.artboard && l.children);
  const pages = boards.length
    ? boards.map((board, i) => {
      const r = board.artboard.rect;
      return { n: i + 1, name: board.name || `Artboard ${i + 1}`, width: r.right - r.left, height: r.bottom - r.top, x: r.left, y: r.top, layers: board.children, board };
    })
    : [{ n: 1, name: name.replace(/\.[^.]+$/, ''), width: psd.width, height: psd.height, x: 0, y: 0, layers: top }];
  return { psd, pages, artboards: boards.length > 0 };
}

// What each layer becomes. A text layer Figma can't set (warped, vertical)
// becomes a picture; adjustment layers have no Figma equivalent.
export function kindOf(layer) {
  if (layer.children) return 'group';
  if (layer.adjustment) return 'adjustment';
  if (layer.text) return textAsPicture(layer) ? 'pixel' : 'text';
  if (layer.vectorFill || (layer.vectorMask && layer.vectorStroke?.strokeEnabled)) return 'shape';
  return layer.canvas && layer.right > layer.left && layer.bottom > layer.top ? 'pixel' : 'empty';
}
const textAsPicture = layer => (layer.text.warp?.style && layer.text.warp.style !== 'none') || layer.text.orientation === 'vertical';

// How many layers of each kind the chosen pages have: hidden ones only when
// they're included, though all hidden ones are counted on their own.
export function census(doc, indexes, includeHidden) {
  const count = { text: 0, shape: 0, pixel: 0, group: 0, adjustment: 0, hidden: 0, smart: 0 };
  const walk = (layers, shown) => {
    for (const layer of layers) {
      if (layer.hidden) count.hidden++;
      const on = shown && (!layer.hidden || includeHidden), kind = kindOf(layer);
      if (on && kind !== 'empty') { count[kind]++; if (layer.placedLayer) count.smart++; }
      if (layer.children) walk(layer.children, on);
    }
  };
  indexes.forEach(i => walk(doc.pages[i].layers, true));
  return { ...count, layers: count.text + count.shape + count.pixel + count.group };
}

// The PostScript names of the fonts the chosen pages' text uses.
export function psdFonts(doc, indexes, includeHidden) {
  const names = new Set();
  const walk = layers => {
    for (const layer of layers) {
      if (layer.hidden && !includeHidden) continue;
      if (layer.children) walk(layer.children);
      else if (layer.text && kindOf(layer) === 'text') {
        const runs = layer.text.styleRuns ?? [{ style: {} }];
        for (const run of runs) { const font = run.style.font?.name ?? layer.text.style?.font?.name; if (font && font !== INVISIBLE) names.add(font); }
      }
    }
  };
  indexes.forEach(i => walk(doc.pages[i].layers));
  return [...names];
}

// A page's flattened picture, as Photoshop saved it.
function flattened(doc, n, scale = 1) {
  const page = doc.pages[n - 1], source = doc.psd.canvas;
  if (!source) return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(page.width * scale)); canvas.height = Math.max(1, Math.round(page.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, page.x, page.y, page.width, page.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}
export async function psdThumbnail(doc, n, width) {
  const page = doc.pages[n - 1], canvas = flattened(doc, n, Math.min(1, width / page.width));
  return canvas ? canvas.toDataURL('image/png') : '';
}
// The page as one picture, as Photoshop shows it.
export async function readPsdImage(doc, n) {
  const page = doc.pages[n - 1], canvas = flattened(doc, n, Math.min(1, MAX_IMAGE / Math.max(page.width, page.height)));
  if (!canvas) throw new Error('This Photoshop file has no flattened picture saved in it. Save it again with Maximize PSD and PSB File Compatibility on, then choose it again.');
  return { width: page.width, height: page.height, background: null, images: { page: await canvasBytes(canvas, false) }, nodes: [{ type: 'image', id: 'page', matrix: [page.width, 0, 0, -page.height, 0, page.height], opacity: 1, name: page.name }], warnings: {} };
}

export async function readPsdPage(doc, n, { hidden = false } = {}) {
  const page = doc.pages[n - 1], resources = doc.psd.imageResources ?? {};
  const ctx = { page, hidden, ox: page.x, oy: page.y, images: {}, warnings: {}, count: 0, resolution: resources.resolutionInfo?.horizontalResolution || 72, light: resources.globalAngle ?? 120 };
  const nodes = await layerItems(page.layers, ctx);
  return { width: page.width, height: page.height, nodes, images: ctx.images, warnings: ctx.warnings, background: page.board ? boardBackground(page.board.artboard) : null };
}
// An artboard is white unless it's set to black, transparent or a color.
function boardBackground(board) {
  if (board.backgroundType === 2) return '#000000';
  if (board.backgroundType === 3) return null;
  if (board.backgroundType === 4 && board.color) return colorOf(board.color).hex;
  return '#ffffff';
}
const warn = (ctx, key) => { ctx.warnings[key] = (ctx.warnings[key] ?? 0) + 1; };

// Layers clipped to the layer under them show only where it has paint: an
// alpha mask made from a copy of that layer.
async function layerItems(layers, ctx) {
  const out = [];
  for (let i = 0; i < layers.length;) {
    let j = i + 1;
    while (j < layers.length && layers[j].clipping) j++;
    const base = await layerItem(layers[i], ctx), clipped = layers.slice(i + 1, j);
    i = j;
    // Photoshop hides what's clipped to a layer that doesn't show.
    if (!base) continue;
    out.push(base);
    const above = [];
    for (const layer of clipped) { const item = await layerItem(layer, ctx); if (item) above.push(item); }
    if (!above.length) continue;
    const copy = structuredClone(base);
    delete copy.name; delete copy.hidden; delete copy.effects; delete copy.outline;
    out.push({ type: 'softmask', luminance: false, name: 'Clipping mask', ...(base.hidden ? { hidden: true } : {}), children: [{ type: 'group', opacity: 1, blend: 'NORMAL', children: [copy] }, ...above] });
  }
  return out;
}

async function layerItem(layer, ctx) {
  if (layer.hidden && !ctx.hidden) return null;
  const kind = kindOf(layer), fx = effectsOf(layer, kind, ctx);
  let item = null;
  if (kind === 'adjustment') { warn(ctx, 'adjustments'); return null; }
  if (kind === 'group') {
    const children = await layerItems(layer.children, ctx);
    if (!children.length) return null;
    item = { type: 'group', opacity: 1, blend: 'NORMAL', children };
  } else if (kind === 'text') item = textItem(layer, fx, ctx);
  else if (kind === 'shape') item = shapeItem(layer, fx, ctx);
  else if (kind === 'pixel') { if (layer.text) warn(ctx, 'warpedText'); item = await pixelItem(layer, fx, ctx); }
  if (!item) return null;
  // A vector mask cuts what isn't a shape; a layer mask fades what isn't pixels.
  const vm = layer.vectorMask;
  if (kind !== 'shape' && vm && !vm.disable && !vm.invert && vm.paths?.length) {
    const shape = pathsOf(vm.paths, ctx);
    if (shape) item = { type: 'clip', d: shape.d, bounds: shape.bounds, rule: shape.rule, children: [item] };
  }
  if (kind !== 'pixel' && usableMask(layer.mask)) item = await maskTo(item, layer, ctx);
  if (layer.name) item.name = layer.name;
  if (layer.hidden) item.hidden = true;
  if ((layer.opacity ?? 1) < 1) item.layerOpacity = round(layer.opacity);
  if (item.type !== 'path' && item.type !== 'image') { const blend = blendOf(layer.blendMode, ctx); if (blend !== 'NORMAL') item.layerBlend = blend; }
  if (fx.effects.length) item.effects = fx.effects;
  if (fx.outline) { if (item.type === 'path' && !item.stroke || item.type === 'text') item.outline = fx.outline; else warn(ctx, 'effects'); }
  return item;
}
function blendOf(mode = 'normal', ctx) {
  const blend = BLEND[mode];
  if (!blend) warn(ctx, 'blendModes');
  return blend ?? 'NORMAL';
}

// Colors: ag-psd gives RGB as 0-255, float RGB as 0-1, HSB with the hue in
// degrees, CMYK and grey as 0-255 ink, Lab as 0-1 lightness.
const hex2 = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
const toHex = (r, g, b) => '#' + hex2(r) + hex2(g) + hex2(b);
function colorOf(c) {
  if (!c) return { hex: '#000000', alpha: 1 };
  if ('r' in c) return { hex: toHex(c.r, c.g, c.b), alpha: 'a' in c ? c.a / 255 : 1 };
  if ('fr' in c) return { hex: toHex(c.fr * 255, c.fg * 255, c.fb * 255), alpha: 1 };
  if ('h' in c) {
    const h = (c.h > 1 ? c.h / 360 : c.h) * 6, s = c.s, v = c.b, f = h - Math.floor(h), p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][Math.floor(h) % 6];
    return { hex: toHex(r * 255, g * 255, b * 255), alpha: 1 };
  }
  if ('c' in c) { const k = 1 - c.k / 255; return { hex: toHex(255 * (1 - c.c / 255) * k, 255 * (1 - c.m / 255) * k, 255 * (1 - c.y / 255) * k), alpha: 1 }; }
  if ('l' in c) {
    // Lab (D50) to sRGB, near enough for a swatch.
    const L = c.l * 100, A = c.a * 128, B = c.b * 128, fy = (L + 16) / 116, fx = fy + A / 500, fz = fy - B / 200;
    const inv = t => t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787, x = 0.9642 * inv(fx), y = inv(fy), z = 0.8249 * inv(fz);
    const gamma = u => 255 * (u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055);
    return { hex: toHex(gamma(3.1339 * x - 1.6169 * y - 0.4906 * z), gamma(-0.9785 * x + 1.9160 * y + 0.0334 * z), gamma(0.0720 * x - 0.2290 * y + 1.4057 * z)), alpha: 1 };
  }
  if ('k' in c) { const v = 255 - c.k; return { hex: toHex(v, v, v), alpha: 1 }; }
  return { hex: '#000000', alpha: 1 };
}
function mix(a, b, t) {
  const at = i => parseInt(a.slice(i, i + 2), 16), bt = i => parseInt(b.slice(i, i + 2), 16);
  return toHex(...[1, 3, 5].map(i => at(i) + (bt(i) - at(i)) * t));
}
// Sizes in an effect or stroke: pixels, or points and other lengths at the
// file's resolution.
function px(u, ctx) {
  if (!u) return 0;
  const per = { Points: ctx.resolution / 72, Picas: ctx.resolution / 6, Inches: ctx.resolution, Millimeters: ctx.resolution / 25.4, Centimeters: ctx.resolution / 2.54 }[u.units] ?? 1;
  return round(u.value * per);
}
const percent = u => !u ? 0 : u.units === 'Percent' ? u.value / 100 : u.value;

// A gradient across a layer's box, as Photoshop lays one out when it's
// aligned with the layer: through the middle at its angle, as long as the box
// is across in that direction. Opacity stops become the colors' alpha.
function gradientPaint(g, bounds, opacity) {
  const colors = g.colorStops ?? [], alphas = g.opacityStops?.length ? g.opacityStops : [{ location: 0, opacity: 1 }];
  if (g.type !== 'solid' || !colors.length) return null;
  const at = (stops, t, value) => {
    const sorted = stops.slice().sort((a, b) => a.location - b.location);
    if (t <= sorted[0].location) return value(sorted[0]);
    for (let k = 1; k < sorted.length; k++) {
      const a = sorted[k - 1], b = sorted[k];
      if (t <= b.location) { const u = (t - a.location) / Math.max(1e-6, b.location - a.location); return [a, b, u]; }
    }
    return value(sorted[sorted.length - 1]);
  };
  const colorAt = t => { const r = at(colors, t, s => colorOf(s.color).hex); return typeof r === 'string' ? r : mix(colorOf(r[0].color).hex, colorOf(r[1].color).hex, r[2]); };
  const alphaAt = t => { const r = at(alphas, t, s => s.opacity); return typeof r === 'number' ? r : r[0].opacity + (r[1].opacity - r[0].opacity) * r[2]; };
  let places = [...new Set([...colors, ...alphas].map(s => Math.max(0, Math.min(1, s.location))))].sort((a, b) => a - b);
  let stops = places.map(t => [t, colorAt(t), round(alphaAt(t))]);
  if (g.reverse) stops = stops.map(([t, c, a]) => [1 - t, c, a]).reverse();
  const [x0, y0, x1, y1] = bounds, w = x1 - x0, h = y1 - y0, scale = g.scale ?? 1, angle = (g.angle ?? 90) * Math.PI / 180;
  const off = v => (Math.abs(v ?? 0) > 1 ? (v ?? 0) / 100 : v ?? 0);
  const cx = (x0 + x1) / 2 + off(g.offset?.x) * w, cy = (y0 + y1) / 2 + off(g.offset?.y) * h, dx = Math.cos(angle), dy = -Math.sin(angle);
  if (g.style === 'radial') { const r = Math.hypot(w, h) / 2 * scale; return { type: 'RADIAL', center: [round(cx), round(cy)], rx: [round(r), 0], ry: [0, round(r)], stops, opacity }; }
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2 * scale;
  return { type: 'LINEAR', from: [round(cx - dx * half), round(cy - dy * half)], to: [round(cx + dx * half), round(cy + dy * half)], stops, opacity };
}
function contentPaint(content, bounds, opacity, ctx) {
  if (!content) return null;
  if (content.type === 'color') { const c = colorOf(content.color); return { type: 'SOLID', color: c.hex, opacity: round(c.alpha * opacity) }; }
  if (content.type === 'solid') return gradientPaint(content, bounds, opacity) ?? { type: 'SOLID', color: '#808080', opacity };
  warn(ctx, content.type === 'pattern' ? 'patterns' : 'gradients');
  const first = content.colorStops?.[0]?.color;
  return { type: 'SOLID', color: first ? colorOf(first).hex : '#808080', opacity };
}

// Layer styles: shadows and glows become Figma shadows, a stroke an outline,
// a color or gradient overlay the layer's own paint. Bevels, satin and
// pattern overlays have no Figma equivalent.
function effectsOf(layer, kind, ctx) {
  const fx = layer.effects, out = { effects: [], outline: null, overlay: null, gradient: null };
  if (!fx || fx.disabled) return out;
  const on = e => e && e.enabled !== false;
  const shadow = (type, s) => {
    const angle = (s.useGlobalLight !== false ? ctx.light : s.angle ?? ctx.light) * Math.PI / 180, distance = px(s.distance, ctx), size = px(s.size, ctx), c = colorOf(s.color);
    return { type, color: c.hex, opacity: round((s.opacity ?? 0.75) * c.alpha), offset: [round(-Math.cos(angle) * distance), round(Math.sin(angle) * distance)], radius: size, spread: round(size * percent(s.choke)) };
  };
  const glow = (type, g) => { const size = px(g.size, ctx), c = colorOf(g.color ?? { r: 255, g: 255, b: 190 }); return { type, color: c.hex, opacity: round((g.opacity ?? 0.75) * c.alpha), offset: [0, 0], radius: size, spread: round(size * percent(g.choke)) }; };
  for (const s of fx.dropShadow ?? []) if (on(s)) out.effects.push(shadow('DROP_SHADOW', s));
  for (const s of fx.innerShadow ?? []) if (on(s)) out.effects.push(shadow('INNER_SHADOW', s));
  if (on(fx.outerGlow)) out.effects.push(glow('DROP_SHADOW', fx.outerGlow));
  if (on(fx.innerGlow)) out.effects.push(glow('INNER_SHADOW', fx.innerGlow));
  if (on(fx.bevel) || on(fx.satin) || on(fx.patternOverlay)) warn(ctx, 'effects');
  const stroke = (fx.stroke ?? []).find(on);
  if (stroke) {
    const paint = stroke.fillType === 'gradient' && stroke.gradient ? null : colorOf(stroke.color);
    out.outline = { paint: { type: 'SOLID', color: paint?.hex ?? colorOf(stroke.gradient?.colorStops?.[0]?.color).hex, opacity: round((stroke.opacity ?? 1) * (paint?.alpha ?? 1)) }, weight: px(stroke.size, ctx) || 1, align: ALIGN[stroke.position] ?? 'OUTSIDE' };
    if (!paint) warn(ctx, 'effects');
  }
  const fill = (fx.solidFill ?? []).find(on);
  if (fill) { const c = colorOf(fill.color); out.overlay = { hex: c.hex, amount: (fill.opacity ?? 1) * c.alpha }; }
  const gradient = (fx.gradientOverlay ?? []).find(on);
  if (gradient?.gradient?.type === 'solid') out.gradient = { ...gradient.gradient, style: gradient.type, angle: gradient.angle, scale: gradient.scale, reverse: gradient.reverse, offset: gradient.offset, amount: gradient.opacity ?? 1 };
  else if (gradient) warn(ctx, 'effects');
  if (kind === 'group' && (out.outline || out.overlay || out.gradient)) { warn(ctx, 'effects'); out.outline = out.overlay = out.gradient = null; }
  return out;
}

// Text keeps its runs of font, size, color and tracking. Point text starts at
// its anchor on the first baseline; text in a box wraps at the box's width.
function textItem(layer, fx, ctx) {
  const t = layer.text, text = (t.text ?? '').replace(/[\r\u0003]/g, '\n').replace(/\n+$/, '');
  if (!text.trim()) return null;
  const [xx = 1, xy = 0, yx = 0, yy = 1, tx = 0, ty = 0] = t.transform ?? [], sx = Math.hypot(xx, xy) || 1, sy = Math.hypot(yx, yy) || 1;
  const runs = t.styleRuns?.length ? t.styleRuns : [{ length: text.length, style: {} }], fillOpacity = layer.fillOpacity ?? 1;
  const segments = [];
  let at = 0;
  runs.forEach((run, k) => {
    const style = { ...t.style, ...run.style }, piece = text.slice(at, k === runs.length - 1 ? text.length : at + run.length);
    at += run.length;
    if (!piece) return;
    const size = round((style.fontSize ?? 12) * sy), own = style.fillFlag === false ? null : colorOf(style.fillColor ?? { r: 0, g: 0, b: 0 });
    let color = own?.hex, alpha = own?.alpha ?? 0;
    if (fx.overlay) { color = own ? mix(own.hex, fx.overlay.hex, fx.overlay.amount) : fx.overlay.hex; alpha = own ? alpha : fx.overlay.amount; }
    else if (fx.gradient) { warn(ctx, 'effects'); color = colorOf(fx.gradient.colorStops[0].color).hex; alpha = 1; }
    const font = style.font?.name && style.font.name !== INVISIBLE ? style.font.name : 'MyriadPro-Regular';
    segments.push({ text: piece, font, size, fill: color ? { type: 'SOLID', color, opacity: round(alpha * fillOpacity) } : null, stroke: null, letterSpacing: round((style.tracking ?? 0) / 1000 * size),
      ...(style.underline ? { underline: true } : {}), ...(style.strikethrough ? { strike: true } : {}), ...(style.fontCaps === 2 ? { caps: true } : {}) });
  });
  if (!segments.length) return null;
  const first = { ...t.style, ...runs[0].style }, para = { ...t.paragraphStyle, ...t.paragraphStyleRuns?.[0]?.style }, size = segments[0].size;
  const lineHeight = round(first.autoLeading === false && first.leading ? first.leading * sy : (para.autoLeading ?? 1.2) * size);
  const just = para.justification ?? 'left', align = just === 'right' ? 'RIGHT' : just === 'center' ? 'CENTER' : just.startsWith('justify') ? 'JUSTIFIED' : 'LEFT';
  const place = (u, v) => [round(xx * u + yx * v + tx - ctx.ox), round(xy * u + yy * v + ty - ctx.oy)];
  const ink = layer.right > layer.left && layer.bottom > layer.top ? [layer.left - ctx.ox, layer.top - ctx.oy, layer.right - ctx.ox, layer.bottom - ctx.oy] : undefined;
  const base = { type: 'text', segments, align, angle: Math.atan2(xy, xx), lineHeight, size, ascent: 0.8, descent: -0.2, ...(ink ? { ink } : {}) };
  const box = t.shapeType === 'box' && t.boxBounds?.length === 4 ? t.boxBounds : null;
  if (box) {
    const origin = place(box[0], box[1] + 0.8 * size / sy), width = round((box[2] - box[0]) * sx);
    return { ...base, origin, left: origin[0], right: origin[0] + width, wrap: width };
  }
  const origin = place(0, 0);
  return { ...base, align: align === 'JUSTIFIED' ? 'LEFT' : align, origin, left: origin[0], right: origin[0] };
}

// A shape layer: its path, fill and stroke. A layer with a fill but no path
// (a fill layer) covers the whole page.
function shapeItem(layer, fx, ctx) {
  const vm = layer.vectorMask, vs = layer.vectorStroke, fillOpacity = layer.fillOpacity ?? 1;
  const shape = vm && !vm.disable && vm.paths?.length ? pathsOf(vm.paths, ctx) : rectShape(0, 0, ctx.page.width, ctx.page.height);
  if (!shape) return null;
  let fill = vs?.fillEnabled === false ? null : contentPaint(layer.vectorFill, shape.bounds, fillOpacity, ctx);
  if (fx.overlay) fill = { type: 'SOLID', color: fill?.type === 'SOLID' ? mix(fill.color, fx.overlay.hex, fx.overlay.amount) : fx.overlay.hex, opacity: round(fillOpacity * (fill?.type === 'SOLID' ? Math.max(fill.opacity, fx.overlay.amount) : fx.overlay.amount)) };
  else if (fx.gradient) fill = gradientPaint(fx.gradient, shape.bounds, round(fillOpacity * fx.gradient.amount)) ?? fill;
  const item = { type: 'path', d: shape.d, bounds: shape.bounds, rule: shape.rule, fill, stroke: null, blend: blendOf(layer.blendMode, ctx) };
  if (vs?.strokeEnabled) {
    const weight = px(vs.lineWidth, ctx) || 1;
    Object.assign(item, { stroke: contentPaint(vs.content, shape.bounds, round(fillOpacity * (vs.opacity ?? 1)), ctx), strokeWeight: weight, align: ALIGN[vs.lineAlignment] ?? 'CENTER', cap: CAP[vs.lineCapType] ?? 'NONE', join: JOIN[vs.lineJoinType] ?? 'MITER', miter: vs.miterLimit ?? 4 });
    const dash = (vs.lineDashSet ?? []).map(u => round(u.value * weight));
    if (dash.some(v => v > 0)) item.dash = dash;
  }
  if (shape.parts) item.parts = shape.parts;
  else { const box = boxShape(shape.d, shape.bounds); if (box) item.box = box; }
  return item;
}
const rectShape = (x0, y0, x1, y1) => ({ d: `M ${x0} ${y0} L ${x1} ${y0} L ${x1} ${y1} L ${x0} ${y1} Z`, bounds: [x0, y0, x1, y1], rule: 'NONZERO' });

// Photoshop's paths: subpaths that start a new component carry how it joins
// the ones before it; the rest belong to the component before them. Knots are
// the control point in, the point, then the control point out.
function pathsOf(paths, ctx) {
  const parts = [];
  for (const path of paths) {
    if (!path.knots?.length) continue;
    const sub = subpath(path, ctx);
    if (path.operation || !parts.length) parts.push({ op: OPS[path.operation] ?? 'UNION', rule: path.fillRule === 'non-zero' ? 'NONZERO' : 'EVENODD', d: [], bounds: null });
    const part = parts[parts.length - 1];
    part.d.push(sub.d); part.bounds = grow(part.bounds, sub.bounds);
    // Photoshop fills an open subpath as if closed; a part is only filled.
    part.closed = [...part.closed ?? [], path.open ? sub.d + ' Z' : sub.d];
  }
  if (!parts.length) return null;
  const bounds = parts.reduce((b, p) => grow(b, p.bounds), null).map(round), d = parts.map(p => p.d.join(' ')).join(' ');
  const list = parts.map(p => ({ d: p.closed.join(' '), rule: p.rule, op: p.op, bounds: p.bounds.map(round) }));
  // Parts that only add to each other without touching are one path.
  const apart = parts.every((p, i) => i === 0 || p.op === 'UNION') && parts.every(p => p.rule === parts[0].rule)
    && parts.every((p, i) => parts.every((q, k) => k <= i || !overlap(p.bounds, q.bounds)));
  return { d, bounds, rule: parts[0].rule, ...(list.length > 1 && !apart ? { parts: list } : {}) };
}
const grow = (b, r) => b ? [Math.min(b[0], r[0]), Math.min(b[1], r[1]), Math.max(b[2], r[2]), Math.max(b[3], r[3])] : r.slice();
const overlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
function subpath(path, ctx) {
  const k = path.knots, at = (i, j) => [round(k[i].points[j] - ctx.ox), round(k[i].points[j + 1] - ctx.oy)];
  const point = i => at(i, 2), cin = i => at(i, 0), cout = i => at(i, 4), same = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
  const start = point(0), tokens = ['M', ...start];
  let bounds = [start[0], start[1], start[0], start[1]];
  const segment = (i, j) => {
    const a = point(i), c1 = cout(i), c2 = cin(j), b = point(j);
    if (same(c1, a) && same(c2, b)) tokens.push('L', ...b);
    else tokens.push('C', ...c1, ...c2, ...b);
    bounds = grow(bounds, cubicBounds(a, same(c1, a) ? a : c1, same(c2, b) ? b : c2, b));
  };
  for (let i = 1; i < k.length; i++) segment(i - 1, i);
  if (!path.open) { if (k.length > 1) segment(k.length - 1, 0); tokens.push('Z'); }
  return { d: tokens.join(' '), bounds };
}
// The box a curve fills: its ends and where it turns along x or y.
function cubicBounds(p0, p1, p2, p3) {
  const xs = [p0[0], p3[0]], ys = [p0[1], p3[1]];
  for (const [axis, list] of [[0, xs], [1, ys]]) {
    const a = -p0[axis] + 3 * p1[axis] - 3 * p2[axis] + p3[axis], b = 2 * (p0[axis] - 2 * p1[axis] + p2[axis]), c = p1[axis] - p0[axis];
    const roots = Math.abs(a) < 1e-9 ? (Math.abs(b) < 1e-9 ? [] : [-c / b]) : (() => { const disc = b * b - 4 * a * c; return disc < 0 ? [] : [(-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a)]; })();
    for (const t of roots) if (t > 0 && t < 1) { const u = 1 - t; list.push(u * u * u * p0[axis] + 3 * u * u * t * p1[axis] + 3 * u * t * t * p2[axis] + t * t * t * p3[axis]); }
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// Pixels: the layer mask and a color overlay go into the picture itself. A
// picture of one flat color is a rectangle, as a Background layer often is.
async function pixelItem(layer, fx, ctx) {
  const w = layer.right - layer.left, h = layer.bottom - layer.top;
  if (!layer.canvas || w <= 0 || h <= 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const c2d = canvas.getContext('2d', { willReadFrequently: true });
  c2d.drawImage(layer.canvas, 0, 0);
  if (usableMask(layer.mask)) applyMask(c2d, layer, w, h);
  if (fx.overlay) { c2d.globalCompositeOperation = 'source-atop'; c2d.globalAlpha = fx.overlay.amount; c2d.fillStyle = fx.overlay.hex; c2d.fillRect(0, 0, w, h); c2d.globalCompositeOperation = 'source-over'; c2d.globalAlpha = 1; }
  if (fx.gradient) warn(ctx, 'effects');
  const data = c2d.getImageData(0, 0, w, h).data;
  let empty = true, opaque = true, flat = true;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a) empty = false;
    if (a !== 255) opaque = false;
    if (flat && (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2] || a !== data[3])) flat = false;
  }
  if (empty) return null;
  const x = layer.left - ctx.ox, y = layer.top - ctx.oy, fillOpacity = layer.fillOpacity ?? 1, blend = blendOf(layer.blendMode, ctx);
  if (flat) return { ...rectShape(x, y, x + w, y + h), type: 'path', fill: { type: 'SOLID', color: toHex(data[0], data[1], data[2]), opacity: round(data[3] / 255 * fillOpacity) }, stroke: null, blend, box: { radii: [0, 0, 0, 0] } };
  const id = 'layer' + ++ctx.count;
  ctx.images[id] = await canvasBytes(fit(canvas, ctx), opaque && w * h > 250_000);
  return { type: 'image', id, matrix: [w, 0, 0, -h, x, y + h], opacity: fillOpacity, blend };
}
function fit(canvas, ctx) {
  const scale = MAX_IMAGE / Math.max(canvas.width, canvas.height);
  if (scale >= 1) return canvas;
  warn(ctx, 'largeImages');
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(canvas.width * scale)); small.height = Math.max(1, Math.round(canvas.height * scale));
  const c2d = small.getContext('2d');
  c2d.imageSmoothingQuality = 'high'; c2d.drawImage(canvas, 0, 0, small.width, small.height);
  return small;
}

// A layer mask: grey levels from white (shows) to black (hidden), in the
// file's coordinates, and its default level outside its own box.
const usableMask = m => m && !m.disabled && (m.canvas || m.imageData) && m.right > m.left && m.bottom > m.top;
function maskLevels(m) {
  if (m.imageData) return m.imageData.data;
  return m.canvas.getContext('2d').getImageData(0, 0, m.right - m.left, m.bottom - m.top).data;
}
function applyMask(c2d, layer, w, h) {
  const m = layer.mask, levels = maskLevels(m), mw = m.right - m.left, mh = m.bottom - m.top, outside = m.defaultColor ?? 0;
  const image = c2d.getImageData(0, 0, w, h), d = image.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const mx = layer.left + x - m.left, my = layer.top + y - m.top;
    const level = mx >= 0 && my >= 0 && mx < mw && my < mh ? levels[(my * mw + mx) * 4] : outside;
    if (level !== 255) d[(y * w + x) * 4 + 3] = Math.round(d[(y * w + x) * 4 + 3] * level / 255);
  }
  c2d.putImageData(image, 0, 0);
}
// Anything but pixels fades through a luminosity mask: the mask's picture,
// over its default level where that shows.
async function maskTo(item, layer, ctx) {
  const m = layer.mask, w = m.right - m.left, h = m.bottom - m.top, levels = maskLevels(m);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const c2d = canvas.getContext('2d'), image = c2d.createImageData(w, h);
  for (let i = 0; i < image.data.length; i += 4) { image.data[i] = image.data[i + 1] = image.data[i + 2] = levels[i]; image.data[i + 3] = 255; }
  c2d.putImageData(image, 0, 0);
  const id = 'mask' + ++ctx.count, x = m.left - ctx.ox, y = m.top - ctx.oy, outside = m.defaultColor ?? 0;
  ctx.images[id] = await canvasBytes(fit(canvas, ctx), false);
  const art = [{ type: 'image', id, matrix: [w, 0, 0, -h, x, y + h], opacity: 1 }];
  if (outside > 0) art.unshift({ ...rectShape(0, 0, ctx.page.width, ctx.page.height), type: 'path', fill: { type: 'SOLID', color: toHex(outside, outside, outside), opacity: 1 }, stroke: null, blend: 'NORMAL' });
  return { type: 'softmask', luminance: true, children: [{ type: 'group', opacity: 1, blend: 'NORMAL', children: art }, item] };
}

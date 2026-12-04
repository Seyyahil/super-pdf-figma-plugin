// An EPS Illustrator saved keeps Illustrator's own copy of the document after
// its PostScript. Two things come back from it.
// Colors: Illustrator writes an RGB document's EPS in CMYK, and colors CMYK
// can't print, like a deep violet, come out duller. The copy writes each color
// in both CMYK and RGB, so each CMYK color the EPS draws with goes back to the
// RGB it was made from. Colors with no pair, as where Illustrator flattened
// transparency, are left for Ghostscript to convert.
// Artboards: unless saved with Use Artboards, the EPS is as big as all the
// artwork, hidden and empty items included. The copy says where each
// artboard is, so each one becomes a page, as in the .ai.
// Strokes: Illustrator's Medium Resolution flattener turns every stroke into
// a filled outline. The copy still has each line, to put back on its page.
import { decompress } from 'fzstd';

const text = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return s; };
const bytes = s => { const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };

// The PostScript of an EPS, without the preview picture some put in front.
export function postscriptOf(eps) {
  if (eps[0] !== 0xc5 || eps[1] !== 0xd0 || eps[2] !== 0xd3 || eps[3] !== 0xc6) return eps;
  const view = new DataView(eps.buffer, eps.byteOffset, eps.byteLength), start = view.getUint32(4, true);
  return eps.subarray(start, start + view.getUint32(8, true));
}

function ascii85(s) {
  const out = [];
  let group = 0, count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x7e) break; // ~> ends it
    if (c === 0x7a && count === 0) { out.push(0, 0, 0, 0); continue; } // z is four zeros
    if (c < 0x21 || c > 0x75) continue;
    group = group * 85 + (c - 0x21);
    if (++count === 5) { out.push(group >>> 24, (group >>> 16) & 255, (group >>> 8) & 255, group & 255); group = count = 0; }
  }
  if (count > 1) {
    for (let i = count; i < 5; i++) group = group * 85 + 84;
    out.push(...[group >>> 24, (group >>> 16) & 255, (group >>> 8) & 255].slice(0, count - 1));
  }
  return new Uint8Array(out);
}

// Illustrator's copy: after a marker, in comment lines, ASCII85 text of a
// Zstandard (Illustrator 2020 and later) or zlib (earlier) stream.
async function nativeCopy(ps) {
  const begin = ps.indexOf('%AI9_PrivateDataBegin'), end = ps.indexOf('%AI9_PrivateDataEnd', begin);
  if (begin < 0) return '';
  const body = ps.slice(begin, end < 0 ? ps.length : end), marker = /%AI\d+_(?:DataStream|CompressedData)\s/.exec(body);
  if (!marker) return body;
  const packed = ascii85(body.slice(marker.index + marker[0].length).replace(/(^|[\r\n])%/g, '$1'));
  if (packed[0] === 0x28 && packed[1] === 0xb5 && packed[2] === 0x2f && packed[3] === 0xfd) return text(decompress(packed));
  if (packed[0] === 0x78) return text(new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()));
  return '';
}

// c m y k r g b Xa sets a fill, XA a stroke, each on a line of its own.
// Swatches add a name, a tint and a kind, 1 for RGB; their CMYK is already
// tinted, their RGB is not.
const PAINT = /^((?:-?[\d.]+ ){7})(?:Xa|XA)$/;
const SWATCH = /^((?:-?[\d.]+ ){7})\([^)]*\) (-?[\d.]+) 1 (?:Xk|XK|Xz|XZ)$/;

export function colorPairs(native) {
  const pairs = [];
  for (const line of lines(native)) {
    if (!/ X[aAkKzZ]$/.test(line)) continue;
    const paint = PAINT.exec(line), swatch = !paint && SWATCH.exec(line), m = paint || swatch;
    if (!m) continue;
    const v = m[1].trim().split(' ').map(Number), tint = swatch ? +swatch[2] : 0;
    if (v.every(Number.isFinite)) pairs.push({ cmyk: v.slice(0, 4), rgb: v.slice(4).map(c => c + tint * (1 - c)) });
  }
  return pairs;
}
// Nested content, as in symbols and document settings, has %_ in front.
const lines = native => native.split(/[\r\n]+/).map(l => l.replace(/^(?:%_)+/, ''));

// PostScript writes Illustrator's CMYK to six figures.
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-5);
const COLOR = /(?<![\w.\-])((?:-?\d*\.?\d+\s+){4})(cmyk|setcmykcolor|nzopmsc)(?![\w])/g;

// The PostScript with its colors put back, or null when none were.
function restoreColors(ps, pairs) {
  if (!pairs.length) return null;
  // Only the drawing: not the procedures before it, nor Illustrator's copy after.
  const from = Math.max(0, ps.indexOf('%%EndProlog')), to = ps.indexOf('%AI9_PrivateDataBegin');
  let restored = 0;
  const drawing = ps.slice(from, to < 0 ? ps.length : to).replace(COLOR, (whole, numbers) => {
    const cmyk = numbers.trim().split(/\s+/).map(Number), pair = pairs.find(p => near(p.cmyk, cmyk));
    if (!pair) return whole;
    restored++;
    return `${pair.rgb.map(v => +v.toFixed(6)).join(' ')} setrgbcolor`;
  });
  return restored ? bytes(ps.slice(0, from) + drawing + ps.slice(to < 0 ? ps.length : to)) : null;
}

const hiRes = s => { const m = /^%%HiResBoundingBox:[ \t]*(-?[\d.]+)[ \t]+(-?[\d.]+)[ \t]+(-?[\d.]+)[ \t]+(-?[\d.]+)/m.exec(s); return m && m.slice(1).map(Number); };
// A name as PostScript writes a string, in UTF-8.
function unescape(s) {
  const raw = s.replace(/\\([0-7]{1,3}|[\s\S])/g, (_, c) => /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8) & 255) : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' })[c] ?? c);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes(raw)); } catch { return raw; }
}

// The lines Illustrator stroked in the artwork: each one's points, in the
// copy's coordinates (y up), its width, ends, corners, dashes and RGB color,
// when the copy gives it. Settings carry on until changed, as in PostScript;
// a path ends with how it is painted.
const PATH = { m: 0, l: 1, L: 1, c: 2, C: 2 };
function nativeStrokes(native, pairs) {
  const from = native.indexOf('%AI5_BeginLayer'), to = native.lastIndexOf('%AI5_EndLayer');
  if (from < 0) return [];
  const strokes = [];
  let width = 1, cap = 0, join = 0, miter = 10, dash = [], color = null, draw = [], at = [0, 0];
  const cmyk = values => pairs.find(p => near(p.cmyk, values))?.rgb ?? null;
  for (const line of native.slice(from, to < from ? native.length : to).split(/[\r\n]+/)) {
    // Comments, and the data nested in them, draw nothing.
    if (line.startsWith('%')) continue;
    let stack = [], list = null;
    for (const token of line.match(/\([^)]*\)|\[|\]|[^\s[\]()]+/g) ?? []) {
      const n = Number(token);
      if (token === '[') { list = []; continue; }
      if (token === ']') { stack.push(list ?? []); list = null; continue; }
      if (list) { list.push(n); continue; }
      if (token[0] === '(' || Number.isFinite(n)) { stack.push(token[0] === '(' ? token : n); continue; }
      const last = k => stack.slice(-k);
      switch (token) {
        case 'm': case 'l': case 'L': case 'c': case 'C': {
          const points = last(token === 'm' || PATH[token] === 1 ? 2 : 6);
          draw = token === 'm' ? [0, ...points] : [...draw, PATH[token], ...points]; at = points.slice(-2); break;
        }
        // v takes its first handle from where it starts, y its second from where it ends.
        case 'v': case 'V': { const [x2, y2, x3, y3] = last(4); draw.push(2, ...at, x2, y2, x3, y3); at = [x3, y3]; break; }
        case 'y': case 'Y': { const [x1, y1, x3, y3] = last(4); draw.push(2, x1, y1, x3, y3, x3, y3); at = [x3, y3]; break; }
        case 's': case 'b': draw.push(4); // closed, then stroked
        // falls through
        case 'S': case 'B': if (draw.length > 3) strokes.push({ draw, width, cap, join, miter, dash, color }); draw = []; break;
        case 'N': case 'n': case 'F': case 'f': case 'H': case 'h': draw = []; break;
        case 'w': width = last(1)[0]; break;
        case 'J': cap = last(1)[0]; break;
        case 'j': join = last(1)[0]; break;
        case 'M': miter = last(1)[0]; break;
        case 'd': dash = stack.find(Array.isArray) ?? []; break;
        case 'XA': color = last(3); break;
        case 'K': color = cmyk(last(4)); break;
        // A swatch: its CMYK is tinted, its RGB (kind 1) is not.
        case 'XK': case 'XZ': {
          const name = stack.findIndex(v => typeof v === 'string'), values = stack.slice(0, name), [tint, kind] = stack.slice(name + 1);
          color = name < 0 ? null : values.length === 7 && kind === 1 ? values.slice(4).map(c => c + tint * (1 - c)) : cmyk(values.slice(0, 4));
          break;
        }
        case 'G': case 'XX': case 'Xx': color = null; break;
      }
      stack = [];
    }
  }
  return strokes;
}
// Points of a path, through a function.
function mapDraw(draw, f) {
  const out = [];
  for (let i = 0; i < draw.length;) {
    const op = draw[i++], count = [2, 2, 6, 4, 0][op];
    out.push(op);
    for (let k = 0; k < count; k += 2) out.push(...f(draw[i + k], draw[i + k + 1]));
    i += count;
  }
  return out;
}

// Each artboard's name and box on the page Ghostscript makes of the EPS: PDF
// units, y up, from the EPS's bounding box's lower-left corner, and the lines
// on it, in the page's units from its top left. None when the EPS isn't the
// whole of the artwork, as when saved with Use Artboards.
export function artboardsOf(ps, native, strokes = []) {
  const head = ps.indexOf('%%EndComments'), end = native.indexOf('(ArtboardArray)');
  const eps = hiRes(ps.slice(0, head > 0 ? head : 4096)), art = hiRes(native);
  if (end < 0 || !eps || !art || [0, 1].some(k => Math.abs((eps[k + 2] - eps[k]) - (art[k + 2] - art[k])) > 0.01)) return [];
  // The copy writes a value, then its key; each artboard is a dictionary in the array.
  const list = lines(native.slice(native.lastIndexOf('/Array :', end), end)).join('\n'), boards = [];
  for (const entry of list.split('/Dictionary :').slice(1)) {
    const point = k => { const m = new RegExp(`(-?[\\d.]+) (-?[\\d.]+) /RealPoint\\w*\\s+\\(PositionPoint${k}\\)`).exec(entry); return m && [+m[1], +m[2]]; };
    const a = point(1), b = point(2), name = /\(((?:[^()\\]|\\[\s\S])*)\) \/UnicodeString \(Name\)/.exec(entry);
    if (!a || !b) continue;
    const [x0, y0, x1, y1] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    if (x1 - x0 <= 0.01 || y1 - y0 <= 0.01) continue;
    boards.push({ name: name ? unescape(name[1]) : `Artboard ${boards.length + 1}`, box: [x0 - art[0], y0 - art[1], x1 - art[0], y1 - art[1]].map(v => +v.toFixed(4)),
      strokes: strokes.map(line => ({ ...line, draw: mapDraw(line.draw, (x, y) => [x - x0, y1 - y]) })).filter(line => touches(line.draw, [0, 0, x1 - x0, y1 - y0])) });
  }
  return boards;
}
// Whether a path, handles included, reaches onto a box.
function touches(draw, [x0, y0, x1, y1]) {
  const xs = [], ys = [];
  mapDraw(draw, (x, y) => { xs.push(x); ys.push(y); return [x, y]; });
  return Math.min(...xs) <= x1 && Math.max(...xs) >= x0 && Math.min(...ys) <= y1 && Math.max(...ys) >= y0;
}

// What Illustrator's copy gives back: the EPS with its RGB colors, and the
// artboards. Any other EPS passes through as it is.
export async function fromIllustrator(eps) {
  const ps = text(postscriptOf(eps)), native = await nativeCopy(ps);
  if (!native) return { eps, artboards: [] };
  const pairs = colorPairs(native);
  return { eps: restoreColors(ps, pairs) ?? eps, artboards: artboardsOf(ps, native, nativeStrokes(native, pairs)) };
}

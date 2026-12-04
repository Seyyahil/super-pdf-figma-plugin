// A PNG or JPG read as a design, from its pixels alone. Areas of one color
// become shapes: boxes, rounded boxes, circles, outlines and other outlines
// traced from their edges. The text Tesseract reads becomes text in its own
// color, size and weight, and the pixels under it take the color around it.
// Thin lines and dotted lines become lines. What is left, such as photos,
// icons and shading, stays a picture, cut to where it is.
//
// Plain JavaScript on the picture's pixels, so it runs in a worker. Sizes are
// in the picture's pixels until the end, where they become the page's units:
// a picture taken at 2x is half its pixel size in Figma.

// The largest difference in any one channel between two pixels.
const diff = (d, i, j) => {
  const a = 4 * i, b = 4 * j, r = d[a] - d[b], g = d[a + 1] - d[b + 1], bl = d[a + 2] - d[b + 2];
  return Math.max(r < 0 ? -r : r, g < 0 ? -g : g, bl < 0 ? -bl : bl);
};
const away = (d, i, c) => {
  const a = 4 * i, r = d[a] - c[0], g = d[a + 1] - c[1], b = d[a + 2] - c[2];
  return Math.max(r < 0 ? -r : r, g < 0 ? -g : g, b < 0 ? -b : b);
};
const apart = (c, e) => Math.max(Math.abs(c[0] - e[0]), Math.abs(c[1] - e[1]), Math.abs(c[2] - e[2]));
export const hex = c => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const median = list => { if (!list.length) return NaN; const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// How far along the way from one color to another a pixel is: 0 at the
// first, 1 at the second.
const along = (d, i, from, to) => {
  const a = 4 * i, vx = to[0] - from[0], vy = to[1] - from[1], vz = to[2] - from[2], len = vx * vx + vy * vy + vz * vz;
  return len ? ((d[a] - from[0]) * vx + (d[a + 1] - from[1]) * vy + (d[a + 2] - from[2]) * vz) / len : 0;
};

// The picture on white, where it is see-through: pictures with no
// transparency come through unchanged.
export function onWhite({ width, height, data }) {
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    out[i] = data[i] * a + 255 * (1 - a); out[i + 1] = data[i + 1] * a + 255 * (1 - a); out[i + 2] = data[i + 2] * a + 255 * (1 - a); out[i + 3] = 255;
  }
  return { width, height, data: out };
}

// How far two neighbouring pixels of one area may differ. A JPEG's areas are
// never quite flat: compression leaves a little noise in them, and more near
// their edges. A PNG's are, unless it was a JPEG once.
export function tolerances({ width: w, height: h, data }) {
  let same = 0, close = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0, i = y * w; x < w - 1; x++, i++) {
    const d = diff(data, i, i + 1);
    if (d === 0) same++; else if (d <= 12) close++;
  }
  return close > 0.2 * (same + close) ? { noisy: true, flat: 6, step: 8, seed: 12, rounds: 3 } : { noisy: false, flat: 2, step: 5, seed: 8, rounds: 2 };
}

// The picture's areas of one color. Each grows from a pixel whose neighbours
// all match it, over neighbours that match the pixel they're reached from
// and the color it started from. Areas smaller than `least` pixels are
// details, not areas. The blurred pixels along an area's edge then join the
// area whose color they're closest to, or the nearer of two areas whose
// colors they're between. Every pixel gets its area's number, or -1.
export function segment({ width: w, height: h, data }, tol, least) {
  const n = w * h, label = new Int32Array(n).fill(-1), flat = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    flat[i] = diff(data, i, i - 1) <= tol.flat && diff(data, i, i + 1) <= tol.flat && diff(data, i, i - w) <= tol.flat && diff(data, i, i + w) <= tol.flat &&
      diff(data, i, i - w - 1) <= tol.flat && diff(data, i, i - w + 1) <= tol.flat && diff(data, i, i + w - 1) <= tol.flat && diff(data, i, i + w + 1) <= tol.flat ? 1 : 0;
  }
  const regions = [], stack = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (!flat[s] || label[s] >= 0) continue;
    const id = regions.length, seed = [0, 0, 0];
    for (const j of [s, s - 1, s + 1, s - w, s + w]) for (let c = 0; c < 3; c++) seed[c] += data[4 * j + c] / 5;
    let top = 0, count = 0, r = 0, g = 0, b = 0;
    stack[top++] = s; label[s] = id;
    while (top) {
      const i = stack[--top], x = i % w;
      count++; r += data[4 * i]; g += data[4 * i + 1]; b += data[4 * i + 2];
      const grow = j => { if (label[j] < 0 && diff(data, i, j) <= tol.step && away(data, j, seed) <= tol.seed) { label[j] = id; stack[top++] = j; } };
      if (x > 0) grow(i - 1);
      if (x < w - 1) grow(i + 1);
      if (i >= w) grow(i - w);
      if (i + w < n) grow(i + w);
    }
    regions.push({ id, color: [r / count, g / count, b / count], n: count });
  }
  for (let i = 0; i < n; i++) if (label[i] >= 0 && regions[label[i]].n < least) label[i] = -1;
  const blur = new Uint8Array(n);
  for (let round = 0; round < tol.rounds; round++) {
    const next = label.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (label[i] >= 0) continue;
      const near = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const l = label[yy * w + xx];
        if (l >= 0 && !near.includes(l)) near.push(l);
      }
      if (!near.length) continue;
      let best = -1, closest = Infinity;
      for (const l of near) { const d = away(data, i, regions[l].color); if (d < closest) { closest = d; best = l; } }
      // Between two areas, give or take: a JPEG blurs color over two pixels
      // and brightness over one, so its edges stray from the straight way
      // between the two colors, the more so the further apart they are.
      if (closest > 1.5 * tol.seed) {
        best = -1; closest = 1;
        for (let a = 0; a < near.length; a++) for (let b = a + 1; b < near.length; b++) {
          const from = regions[near[a]].color, to = regions[near[b]].color, gap = apart(from, to);
          if (gap < 3 * tol.seed) continue;
          const t = along(data, i, from, to);
          if (t < -0.1 || t > 1.1) continue;
          const p = 4 * i, off = Math.max(Math.abs(data[p] - from[0] - t * (to[0] - from[0])), Math.abs(data[p + 1] - from[1] - t * (to[1] - from[1])), Math.abs(data[p + 2] - from[2] - t * (to[2] - from[2])));
          const share = off / Math.max(tol.seed, (tol.noisy ? 0.2 : 0.08) * gap);
          if (share <= closest) { closest = share; best = t < 0.5 ? near[a] : near[b]; }
        }
      }
      if (best >= 0) { next[i] = best; blur[i] = 1; }
    }
    label.set(next);
  }
  for (const r of regions) { r.n = 0; r.box = [w, h, 0, 0]; r.edges = 0; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, l = label[i];
    if (l < 0) continue;
    const r = regions[l];
    r.n++;
    if (x < r.box[0]) r.box[0] = x; if (y < r.box[1]) r.box[1] = y; if (x + 1 > r.box[2]) r.box[2] = x + 1; if (y + 1 > r.box[3]) r.box[3] = y + 1;
    if (x === 0 || label[i - 1] !== l) r.edges++; if (x === w - 1 || label[i + 1] !== l) r.edges++;
    if (y === 0 || label[i - w] !== l) r.edges++; if (y === h - 1 || label[i + w] !== l) r.edges++;
  }
  // How thick an area is: twice its pixels over its edge's length. A line
  // or a letter's stroke is a few pixels; a box, many.
  for (const r of regions) r.thick = r.n ? 2 * r.n / r.edges : 0;
  return { width: w, height: h, label, regions, blur };
}

// The picture as text on white for Tesseract: every pixel as dark as it is
// different from the area it's in or next to, so text of any color, on any
// color, reads as dark on light. The areas themselves and the blurred edges
// between them are white.
export function textOnWhite({ width: w, height: h, data }, seg, gain = 2.5) {
  const n = w * h, { label, regions, blur } = seg;
  const ground = regions.map(r => r.n >= 200 && r.thick >= 5);
  const from = new Int32Array(n).fill(-1), queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (label[i] >= 0 && ground[label[i]]) { from[i] = label[i]; queue[tail++] = i; }
  while (head < tail) {
    const i = queue[head++], x = i % w, l = from[i];
    if (x > 0 && from[i - 1] < 0) { from[i - 1] = l; queue[tail++] = i - 1; }
    if (x < w - 1 && from[i + 1] < 0) { from[i + 1] = l; queue[tail++] = i + 1; }
    if (i >= w && from[i - w] < 0) { from[i - w] = l; queue[tail++] = i - w; }
    if (i + w < n && from[i + w] < 0) { from[i + w] = l; queue[tail++] = i + w; }
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const l = label[i];
    if (from[i] < 0 || (l >= 0 && ground[l])) { out[i] = 255; continue; }
    const c = regions[from[i]].color, r = data[4 * i] - c[0], g = data[4 * i + 1] - c[1], b = data[4 * i + 2] - c[2];
    out[i] = Math.max(0, 255 - Math.round(gain * Math.sqrt((r * r + g * g + b * b) / 3)));
  }
  return { width: w, height: h, data: out };
}

// How much bigger to make the picture for Tesseract: letters read best 20 to
// 30 pixels tall. The details that aren't areas tell how big the text is:
// most of them are letters.
export function enlargement(seg) {
  const { width: w, height: h, label } = seg, seen = new Uint8Array(w * h), heights = [], stack = [];
  for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) {
    const s = y * w + x;
    if (label[s] >= 0 || seen[s]) continue;
    let y0 = y, y1 = y, x0 = x, x1 = x, count = 0;
    stack.push(s); seen[s] = 1;
    while (stack.length && count < 4000) {
      const i = stack.pop(), xx = i % w, yy = (i - xx) / w;
      count++; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; if (xx < x0) x0 = xx; if (xx > x1) x1 = xx;
      for (const j of [xx > 0 ? i - 1 : -1, xx < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && label[j] < 0 && !seen[j]) { seen[j] = 1; stack.push(j); }
    }
    stack.length = 0;
    const bh = y1 - y0 + 1, bw = x1 - x0 + 1;
    if (bh >= 4 && bh <= 80 && bw <= 1.5 * bh) heights.push(bh);
  }
  const typical = median(heights);
  if (!(typical > 0)) return 2;
  const k = Math.round(22 / typical);
  return Math.max(1, Math.min(4, k, Math.floor(Math.sqrt(16e6 / (w * h)))));
}

// --- Text -------------------------------------------------------------------

// Inter's heights, as parts of its size: what the text is set in until a
// font is picked, and what the size is measured by.
const CAPS = 0.727, ASCENDERS = 0.757, X_HEIGHT = 0.546, T_HEIGHT = 0.66;
const heightOf = ch => /[A-Z0-9]/.test(ch) ? CAPS : /[bdfhkl]/.test(ch) ? ASCENDERS : ch === 't' ? T_HEIGHT : /[acemnorsuvwxz]/.test(ch) ? X_HEIGHT : null;
export const ASCENT = 0.969, DESCENT = -0.242;
export const STYLES = ['Regular', 'Medium', 'SemiBold', 'Bold'];
const SUPER = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '?': '²' };
// What Tesseract reads a bullet as.
const BULLETS = /^[«»*+•·°¢©=-]$/;

// The words worth keeping: sure enough, with a letter or a figure in them,
// and where two passes read the same place, the surer reading. A lone mark
// that may be a bullet is kept until its shape says. Words read less surely
// are kept aside: they count only where they carry on a line of sure ones.
export function bestWords(words) {
  const letters = word => word.text.replace(/[^\p{L}\p{N}]/gu, '').length;
  const sure = word => BULLETS.test(word.text) ? word.confidence >= 20 : letters(word) > 0 && word.confidence >= (letters(word) >= 3 ? 45 : 65);
  const ok = words.filter(word => word.text.trim() && word.box[2] > word.box[0] && word.box[3] > word.box[1] && (sure(word) || (letters(word) > 0 && word.confidence >= 25)))
    .map(word => ({ ...word, raw: word.text, text: word.text.trim().replace(/\*®/g, '®'), sure: sure(word) }))
    .sort((a, b) => b.sure - a.sure || b.confidence - a.confidence);
  // The same word read in both passes: the tighter box, as one pass may
  // stretch a word over the next.
  const areaOf = b => (b[2] - b[0]) * (b[3] - b[1]);
  for (const word of ok) for (const other of ok) {
    if (other === word || other.text !== word.text || other.gone || word.gone) continue;
    const ix = Math.min(word.box[2], other.box[2]) - Math.max(word.box[0], other.box[0]), iy = Math.min(word.box[3], other.box[3]) - Math.max(word.box[1], other.box[1]);
    if (ix > 0 && iy > 0 && ix * iy > 0.5 * Math.min(areaOf(word.box), areaOf(other.box))) {
      const [keep, drop] = areaOf(word.box) <= areaOf(other.box) ? [word, other] : [other, word];
      keep.confidence = Math.max(keep.confidence, drop.confidence); keep.sure ||= drop.sure; drop.gone = true;
    }
  }
  const kept = [];
  for (const word of ok.filter(x => !x.gone).sort((a, b) => b.sure - a.sure || b.confidence - a.confidence)) {
    const [x0, y0, x1, y1] = word.box, area = (x1 - x0) * (y1 - y0);
    const clash = kept.some(k => {
      const ix = Math.min(x1, k.box[2]) - Math.max(x0, k.box[0]), iy = Math.min(y1, k.box[3]) - Math.max(y0, k.box[1]);
      return ix > 0 && iy > 0 && ix * iy > 0.3 * Math.min(area, (k.box[2] - k.box[0]) * (k.box[3] - k.box[1]));
    });
    if (!clash) kept.push(word);
  }
  return kept;
}

// One word as it is drawn: the color around it and its own color, and
// whether it can come out of the picture at all. Text on a
// photo, or filled with one, stays in the picture.
function wordInk(word, image, seg, tol) {
  const { width: w, height: h, data } = image, { label, regions } = seg;
  const x0 = Math.max(0, Math.floor(word.box[0])), y0 = Math.max(0, Math.floor(word.box[1])), x1 = Math.min(w, Math.ceil(word.box[2])), y1 = Math.min(h, Math.ceil(word.box[3]));
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  // The color around it: the area most of a ring just outside it belongs to.
  const counts = new Map();
  let ring = 0;
  for (let y = y0 - 3; y < y1 + 3; y++) for (let x = x0 - 3; x < x1 + 3; x++) {
    if (x < 0 || y < 0 || x >= w || y >= h || (x >= x0 - 1 && x < x1 + 1 && y >= y0 - 1 && y < y1 + 1)) continue;
    ring++;
    const l = label[y * w + x];
    if (l >= 0) counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  let ground = -1, most = 0;
  for (const [l, c] of counts) if (c > most) { most = c; ground = l; }
  if (ground < 0 || most < 0.4 * ring) return null;
  const bg = regions[ground].color, far = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) far.push(away(data, y * w + x, bg));
  const contrast = [...far].sort((a, b) => a - b)[Math.floor(0.95 * (far.length - 1))];
  if (contrast < 3 * tol.seed) return null;
  // Its own color: the pixels furthest from the color around it, which are
  // the middles of its strokes.
  const fg = [0, 0, 0];
  let count = 0;
  for (let y = y0, k = 0; y < y1; y++) for (let x = x0; x < x1; x++, k++) {
    if (far[k] < 0.75 * contrast) continue;
    const p = 4 * (y * w + x);
    fg[0] += data[p]; fg[1] += data[p + 1]; fg[2] += data[p + 2]; count++;
  }
  fg[0] /= count; fg[1] /= count; fg[2] /= count;
  let spread = 0;
  for (let y = y0, k = 0; y < y1; y++) for (let x = x0; x < x1; x++, k++) if (far[k] >= 0.75 * contrast) spread += away(data, y * w + x, fg);
  if (spread / count > Math.max(24, 0.3 * apart(fg, bg))) return null;
  return { ground, bg, fg, box: [x0, y0, x1, y1] };
}

// The pixels of a word take the color around it. Areas reaching in from
// outside the word, such as a box's edge next to it, are left as they are.
function inpaint(image, seg, found) {
  const { width: w, height: h, data } = image, { label, regions } = seg, [x0, y0, x1, y1] = found.box, pad = 1 + Math.round(0.1 * (y1 - y0));
  const inside = r => r.box[0] >= x0 - pad && r.box[1] >= y0 - pad && r.box[2] <= x1 + pad && r.box[3] <= y1 + pad;
  for (let y = Math.max(0, y0 - pad); y < Math.min(h, y1 + pad); y++) for (let x = Math.max(0, x0 - pad); x < Math.min(w, x1 + pad); x++) {
    const i = y * w + x, l = label[i];
    if (l >= 0 && l !== found.ground && !inside(regions[l])) continue;
    data[4 * i] = found.bg[0]; data[4 * i + 1] = found.bg[1]; data[4 * i + 2] = found.bg[2];
  }
}

// How tall a word's text is: how far its tallest letters reach above the
// baseline, in its own ink, over how far those letters reach in Inter.
// Capitals and tall letters say it best; small letters only roughly, since
// fonts' small letters differ more. Tesseract places words and baselines
// well but not letters' tops, so these come from the pixels: the baseline is
// where the word's ink drops away, and the top is where it stops going up
// from there, less the part of the pixel above that it covers.
// Where each letter's ink is, top to bottom: Tesseract gives a letter's
// place along the word but its whole line's height.
function letterInk(word, image, ink) {
  const { width: w, height: h, data } = image, y0 = Math.max(0, Math.floor(word.box[1]) - 1), y1 = Math.min(h, Math.ceil(word.box[3]) + 1);
  for (const letter of word.letters) {
    const pad = 0.1 * (letter.box[2] - letter.box[0]), from = Math.max(0, Math.round(letter.box[0] + pad)), to = Math.min(w, Math.max(from + 1, Math.round(letter.box[2] - pad)));
    let top = null, bottom = null;
    for (let y = y0; y < y1; y++) {
      let most = 0;
      for (let x = from; x < to; x++) most = Math.max(most, along(data, y * w + x, ink.bg, ink.fg));
      if (most >= 0.4) { if (top === null) top = y; bottom = y + 1; }
    }
    letter.ink = top === null ? [letter.box[1], letter.box[3]] : [top, bottom];
  }
}

function measure(word, image, ink) {
  const { width: w, height: h, data } = image, base = word.baseline;
  const x0 = Math.max(0, Math.floor(word.box[0])), x1 = Math.min(w, Math.ceil(word.box[2]));
  const row = y => {
    let sum = 0, most = 0;
    if (y >= 0 && y < h) for (let x = x0; x < x1; x++) { const c = Math.max(0, Math.min(1, along(data, y * w + x, ink.bg, ink.fg))); sum += c; if (c > most) most = c; }
    return { sum, most };
  };
  const middle = (word.box[0] + word.box[2]) / 2;
  const guessed = !base ? word.box[3] : base[2] === base[0] ? base[1] : base[1] + (base[3] - base[1]) * (middle - base[0]) / (base[2] - base[0]);
  let drop = -1, last = Math.round(guessed) - 1;
  for (let y = Math.floor(guessed) - 2; y <= Math.floor(guessed) + 1; y++) { const d = row(y).sum - row(y + 1).sum; if (d > drop) { drop = d; last = y; } }
  const full = row(last).sum, baseline = last + 1 + (full > 0 ? Math.min(0.9, row(last + 1).sum / full) : 0);
  let y = last;
  while (y > word.box[1] - 3 && row(y - 1).most >= 0.5) y--;
  const reach = baseline - (y - row(y - 1).most), text = word.letters.map(l => l.text).join('') || word.text;
  const ratio = /[bdfhkl]/.test(text) ? ASCENDERS : /[A-Z0-9]/.test(text) ? CAPS : /t/.test(text) ? T_HEIGHT : /[acemnorsuvwxz]/.test(text) ? X_HEIGHT : null;
  const size = ratio && reach > 1 ? reach / ratio : (word.box[3] - word.box[1]) / (CAPS - DESCENT);
  return { tall: ratio && ratio !== X_HEIGHT ? [size] : [], low: ratio === X_HEIGHT ? [size] : [], guess: size, baseline };
}

// What Tesseract misreads in designs, put right by the shape of the letters:
// a raised 2 or ? is a squared sign, a ≥ read as 2 or = is lower than the
// figures after it, a bullet is a small dot clear of the baseline, and
// pounds are lb.
function fixLetters(word, size, baseline) {
  const letters = word.letters;
  let out = letters.map(l => l.text);
  if (!letters.length || out.join('') !== word.raw) return word.text;
  const top = l => l.ink[0], bottom = l => l.ink[1], height = l => l.ink[1] - l.ink[0];
  out = out.map((ch, k) => {
    const l = letters[k], raised = k > 0 && k === letters.length - 1 && baseline - bottom(l) > 0.25 * size && height(l) < 0.5 * size;
    if (raised && SUPER[ch]) return SUPER[ch];
    if (raised && ch === '°' && height(l) > 0.3 * size && /\d/.test(out[k - 1])) return '²';
    return ch;
  });
  if (/^[2=z]$/.test(out[0]) && letters.length > 1 && /\d/.test(out[1])) {
    const first = letters[0], next = letters[1];
    if (top(first) - top(next) > 0.12 * size && Math.abs(bottom(first) - baseline) < 0.15 * size) out[0] = '≥';
  }
  const first = letters[0];
  if (BULLETS.test(out[0]) && isBullet([first.box[0], top(first), first.box[2], bottom(first)], size, baseline)) out[0] = letters.length > 1 ? '• ' : '•';
  // A brace in a word is a misread bracket, unless it has its pair.
  const text = out.join('').replace(/\*®/g, '®').replace(/\{(?=[^{}]*\))/g, '(').replace(/(\([^()}]*)\}/g, '$1)');
  return text === 'Ib' ? 'lb' : text;
}
const isBullet = (box, size, baseline) => box[3] - box[1] < 0.45 * size && box[2] - box[0] < 0.45 * size && baseline - box[3] > 0.05 * size;

// Words into lines: words on one baseline with no bigger gap than a word
// space or two. A line's size is what its tall letters say.
function rowsOf(words) {
  const rows = [];
  const fits = (row, word) => {
    const size = Math.max(row.guess, word.guess);
    if (Math.abs(word.baseline - row.baseline) > 0.3 * size) return null;
    if (word.tall.length && row.tall.length && (word.guess > 1.4 * row.guess || row.guess > 1.4 * word.guess)) return null;
    const after = word.left - row.right, before = row.left - word.right;
    if (after >= -0.3 * size && after <= 1.2 * size) return after;
    if (!word.sure && before >= -0.3 * size && before <= 1.2 * size) return before;
    // A less sure word may fill a gap in a line.
    if (!word.sure && word.left >= row.left && word.right <= row.right && !row.words.some(x => x.left < word.right && word.left < x.right)) return 0;
    return null;
  };
  const add = (row, word) => {
    row.words.push(word); row.left = Math.min(row.left, word.left); row.right = Math.max(row.right, word.right); row.tall.push(...word.tall); row.low.push(...word.low);
    row.guess = row.tall.length ? median(row.tall) : median([...row.low, ...row.words.map(x => x.guess)]);
  };
  for (const word of words.filter(w => w.sure).sort((a, b) => a.left - b.left)) {
    let best = null, nearest = Infinity;
    for (const row of rows) { const gap = fits(row, word); if (gap !== null && gap < nearest) { nearest = gap; best = row; } }
    if (best) add(best, word);
    else rows.push({ words: [word], left: word.left, right: word.right, baseline: word.baseline, tall: [...word.tall], low: [...word.low], guess: word.guess });
  }
  for (let more = true; more;) {
    more = false;
    for (const word of words.filter(w => !w.sure && !w.placed)) {
      const row = rows.find(r => fits(r, word) !== null);
      if (row) { add(row, word); word.placed = more = true; }
    }
  }
  // Lines a less sure word now joins are one line.
  rows.sort((a, b) => a.left - b.left);
  for (let a = 0; a < rows.length; a++) for (let b = a + 1; b < rows.length; b++) {
    const p = rows[a], q = rows[b], size = Math.max(p.guess, q.guess), gap = q.left - p.right;
    if (Math.abs(p.baseline - q.baseline) <= 0.3 * size && gap >= -0.3 * size && gap <= 1.2 * size) { for (const word of q.words) add(p, word); rows.splice(b, 1); b = a; }
  }
  for (const row of rows) {
    row.size = row.guess;
    row.words.sort((a, b) => a.left - b.left);
    // A lone mark starting a line is its bullet, if it's shaped like one;
    // anywhere else, it was never text.
    row.words = row.words.filter((word, k) => {
      if (!BULLETS.test(word.text)) return true;
      const l = word.word.letters[0], box = l?.ink ? [word.box[0], l.ink[0], word.box[2], l.ink[1]] : word.box;
      if (k === 0 && row.words.length > 1 && isBullet(box, row.size, word.baseline)) { word.text = '•'; return true; }
      return false;
    });
    for (const word of row.words) if (word.text !== '•') word.text = fixLetters(word.word, row.size, word.baseline);
    if (!row.words.length) continue;
    row.left = Math.min(...row.words.map(x => x.left)); row.right = Math.max(...row.words.map(x => x.right)); row.baseline = median(row.words.map(x => x.baseline));
    row.fg = [0, 1, 2].map(c => median(row.words.map(x => x.fg[c])));
  }
  return rows.filter(row => row.words.length && row.size >= 4);
}

// Lines into paragraphs, in reading order: lines of one size, evenly
// spaced, lined up on the left, right or centre.
function paragraphsOf(rows) {
  const groups = [], ORDER = ['LEFT', 'CENTER', 'RIGHT'];
  for (const row of rows.sort((a, b) => a.baseline - b.baseline)) {
    let best = null, nearest = Infinity;
    for (const group of groups) {
      const last = group.rows[group.rows.length - 1], gap = row.baseline - last.baseline, size = Math.max(row.size, group.size);
      if (gap < 0.9 * size || gap > 2.2 * size || row.size > 1.2 * group.size || group.size > 1.2 * row.size) continue;
      if (group.gap && Math.abs(gap - group.gap) > 0.25 * size) continue;
      if (Math.hypot(...[0, 1, 2].map(c => row.fg[c] - group.fg[c])) > 36) continue;
      // The ways every line so far lines up, this one too: left first, as
      // most text is.
      const still = group.aligns.filter(a => group.rows.every(r => a === 'LEFT' ? Math.abs(row.left - r.left) < 0.4 * size : a === 'RIGHT' ? Math.abs(row.right - r.right) < 0.4 * size : Math.abs(row.left + row.right - r.left - r.right) / 2 < 0.6 * size));
      if (!still.length || gap >= nearest) continue;
      nearest = gap; best = { group, still };
    }
    if (best) {
      const { group } = best;
      group.rows.push(row); group.aligns = best.still; group.align = ORDER.find(a => best.still.includes(a)); group.gap = nearest;
      const tall = group.rows.flatMap(r => r.tall);
      group.size = tall.length ? median(tall) : median(group.rows.map(r => r.size));
    } else groups.push({ rows: [row], size: row.size, aligns: ORDER, align: null, gap: 0, fg: row.fg });
  }
  return groups;
}

// How heavy each paragraph's letters are: how wide its strokes are across,
// for its size, next to the page's usual text of the same kind (dark on
// light, or light on dark, which blurs thinner), taken to be regular. A
// stroke's width is the ink across it, so blur doesn't widen it.
function weigh(groups) {
  const lum = c => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  for (const group of groups) {
    const words = group.rows.flatMap(r => r.words), strokes = words.flatMap(t => t.strokes.filter(([, n]) => n <= 0.45 * group.size).map(([ink]) => ink));
    group.stroke = strokes.length ? median(strokes) / group.size : 0;
    group.light = words.filter(t => lum(t.color) > lum(t.found.bg)).length * 2 > words.length;
  }
  for (const light of [false, true]) {
    const kind = groups.filter(g => g.light === light && g.stroke);
    const usual = median(kind.flatMap(g => g.rows.flatMap(r => r.words.map(() => g.stroke))));
    for (const group of kind) {
      const r = group.stroke / usual;
      group.style = STYLES[r < 1.05 ? 0 : r < 1.4 ? 2 : 3];
    }
  }
  for (const group of groups) group.style ??= STYLES[0];
}

// Text colors a little apart are one color: the one most of its words have.
function textColors(words, tol) {
  const groups = [];
  for (const word of words) {
    const group = groups.find(g => apart(g.first, word.fg) <= (tol.noisy ? 28 : 10));
    if (group) group.words.push(word); else groups.push({ first: word.fg, words: [word] });
  }
  // Thin letters never quite reach their color once blurred: the words that
  // stand out most from what's around them show it best.
  for (const group of groups) {
    const strongest = [...group.words].sort((a, b) => apart(b.fg, b.found.bg) - apart(a.fg, a.found.bg)).slice(0, Math.max(1, Math.ceil(group.words.length / 4)));
    const color = [0, 1, 2].map(c => median(strongest.map(w => w.fg[c])));
    for (const word of group.words) word.color = color;
  }
}

// A word's ink against its color: blurring spreads ink but keeps how much
// there is, so it tells how heavy the letters are.
function inkOf(image, t) {
  const { width: w, height: h, data } = image, [x0, y0, x1, y1] = t.found.box;
  const cover = (x, y) => Math.max(0, Math.min(1, along(data, y * w + x, t.found.bg, t.color)));
  let ink = 0;
  t.strokes = [];
  for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) {
    let across = 0, n = 0;
    for (let x = Math.max(0, x0 - 1); x <= Math.min(w, x1 + 1); x++) {
      const c = x < w ? cover(x, y) : 0;
      ink += c;
      if (c > 0.15) { across += c; n++; } else if (n) { t.strokes.push([across, n]); across = 0; n = 0; }
    }
  }
  return ink;
}

// --- Areas into shapes ---------------------------------------------------------

// An area's outline, holes filled: whatever lies on top of an area is drawn
// over it, so the area goes on under it.
function silhouette(seg, r) {
  const { width: w, label } = seg, [x0, y0, x1, y1] = r.box, bw = x1 - x0, bh = y1 - y0, mask = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (label[(y0 + y) * w + x0 + x] === r.id) mask[y * bw + x] = 1;
  // Outside: reached from the box's edge without crossing the area.
  const out = new Uint8Array(bw * bh), stack = [];
  const push = k => { if (!mask[k] && !out[k]) { out[k] = 1; stack.push(k); } };
  for (let x = 0; x < bw; x++) { push(x); push((bh - 1) * bw + x); }
  for (let y = 0; y < bh; y++) { push(y * bw); push(y * bw + bw - 1); }
  while (stack.length) {
    const k = stack.pop(), x = k % bw;
    if (x > 0) push(k - 1); if (x < bw - 1) push(k + 1); if (k >= bw) push(k - bw); if (k + bw < bw * bh) push(k + bw);
  }
  let filled = 0;
  for (let k = 0; k < mask.length; k++) if (!out[k]) { mask[k] = 1; filled++; }
  return { mask, bw, bh, filled };
}

// Is this pixel inside a rounded box with these corners, or an ellipse?
function inRounded(x, y, bw, bh, [tl, tr, br, bl]) {
  const cx = x + 0.5, cy = y + 0.5;
  const corner = (r, ox, oy) => { const dx = cx - ox, dy = cy - oy; return dx * dx + dy * dy <= r * r; };
  if (cx < tl && cy < tl) return corner(tl, tl, tl);
  if (cx > bw - tr && cy < tr) return corner(tr, bw - tr, tr);
  if (cx > bw - br && cy > bh - br) return corner(br, bw - br, bh - br);
  if (cx < bl && cy > bh - bl) return corner(bl, bl, bh - bl);
  return true;
}
const inEllipse = (x, y, bw, bh) => { const dx = (x + 0.5 - bw / 2) / (bw / 2), dy = (y + 0.5 - bh / 2) / (bh / 2); return dx * dx + dy * dy <= 1; };
const mismatch = (mask, bw, bh, inside) => { let off = 0; for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (!!mask[y * bw + x] !== inside(x, y)) off++; return off; };

// What an outline is: a box, a rounded box (its corners' radii), an ellipse,
// or else the outline itself, traced.
export function fit({ mask, bw, bh, filled }) {
  const edge = 2 * (bw + bh), slack = 2 + 0.06 * edge;
  if (bw * bh - filled <= Math.max(1, 0.002 * bw * bh) && mismatch(mask, bw, bh, () => true) <= slack) return { kind: 'rect' };
  // A rounded corner leaves out (1 - π/4) of the square its radius makes.
  const q = Math.floor(Math.min(bw, bh) / 2), missing = [0, 0, 0, 0];
  for (let y = 0; y < q; y++) for (let x = 0; x < q; x++) {
    if (!mask[y * bw + x]) missing[0]++;
    if (!mask[y * bw + bw - 1 - x]) missing[1]++;
    if (!mask[(bh - 1 - y) * bw + bw - 1 - x]) missing[2]++;
    if (!mask[(bh - 1 - y) * bw + x]) missing[3]++;
  }
  const radii = missing.map(m => Math.min(q, Math.sqrt(m / (1 - Math.PI / 4))));
  if (Math.min(bw, bh) >= 6 && radii.some(r => r >= 1.5)) {
    const even = radii.map(r => r < 1.2 ? 0 : r), off = mismatch(mask, bw, bh, (x, y) => inRounded(x, y, bw, bh, even));
    if (off <= slack + even.reduce((a, r) => a + 0.6 * r, 0)) return { kind: 'round', radii: even };
  }
  if (Math.abs(filled / (bw * bh) - Math.PI / 4) < 0.06 && mismatch(mask, bw, bh, (x, y) => inEllipse(x, y, bw, bh)) <= slack) return { kind: 'ellipse' };
  return { kind: 'outline', points: simplify(trace(mask, bw, bh), 0.9) };
}

// The outline of the pixels in a mask, along their edges, clockwise.
function trace(mask, bw, bh) {
  const inside = (x, y) => x >= 0 && y >= 0 && x < bw && y < bh && mask[y * bw + x] === 1;
  let sx = -1, sy = -1;
  for (let k = 0; k < mask.length && sx < 0; k++) if (mask[k]) { sx = k % bw; sy = (k - sx) / bw; }
  if (sx < 0) return [];
  // Walking with the inside on the right: right, down, left, up.
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const ahead = (x, y, d) => d === 0 ? [[x, y - 1], [x, y]] : d === 1 ? [[x, y], [x - 1, y]] : d === 2 ? [[x - 1, y], [x - 1, y - 1]] : [[x - 1, y - 1], [x, y - 1]];
  const points = [];
  let x = sx, y = sy, d = 0, steps = 0;
  do {
    points.push([x, y]);
    x += DX[d]; y += DY[d];
    const [[lx, ly], [rx, ry]] = ahead(x, y, d);
    if (inside(lx, ly)) d = (d + 3) % 4; else if (!inside(rx, ry)) d = (d + 1) % 4;
  } while ((x !== sx || y !== sy || d !== 0) && ++steps < 8 * (bw + bh) * 4);
  return points;
}

// Fewer points, none further than `tolerance` from where the outline was
// (Douglas–Peucker), from the first point and the one furthest from it.
function simplify(points, tolerance) {
  const n = points.length;
  if (n < 4) return points;
  let far = 0, best = -1;
  for (let k = 1; k < n; k++) { const d = (points[k][0] - points[0][0]) ** 2 + (points[k][1] - points[0][1]) ** 2; if (d > best) { best = d; far = k; } }
  const loop = [...points, points[0]], keep = new Uint8Array(n + 1), stack = [[0, far], [far, n]];
  keep[0] = keep[far] = 1;
  while (stack.length) {
    const [a, b] = stack.pop(), [px, py] = loop[a], [qx, qy] = loop[b], len = Math.hypot(qx - px, qy - py) || 1;
    let worst = -1, at = -1;
    for (let k = a + 1; k < b; k++) { const d = Math.abs((qx - px) * (py - loop[k][1]) - (px - loop[k][0]) * (qy - py)) / len; if (d > worst) { worst = d; at = k; } }
    if (worst > tolerance) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return points.filter((_, k) => keep[k]);
}

// --- Details: lines, dots and pictures -----------------------------------------

// Pixels in no area, gathered into pieces that touch, corners included.
function details(seg) {
  const { width: w, height: h, label } = seg, seen = new Uint8Array(w * h), pieces = [];
  for (let s = 0; s < w * h; s++) {
    if (label[s] >= 0 || seen[s]) continue;
    const pixels = [s];
    seen[s] = 1;
    for (let k = 0; k < pixels.length; k++) {
      const i = pixels[k], x = i % w, y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (label[j] < 0 && !seen[j]) { seen[j] = 1; pixels.push(j); }
      }
    }
    pieces.push(pixels);
  }
  return pieces;
}

// A piece: its box, the area most of its neighbours are in, its own color
// (its pixels furthest from that area's), how much of each pixel it covers,
// and how thick it is.
function pieceInk(pixels, image, seg) {
  const { width: w, height: h, data } = image, { label, regions } = seg, counts = new Map();
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (const i of pixels) {
    const x = i % w, y = (i - x) / w;
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x + 1 > x1) x1 = x + 1; if (y + 1 > y1) y1 = y + 1;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && label[j] >= 0) counts.set(label[j], (counts.get(label[j]) ?? 0) + 1);
  }
  let ground = -1, most = 0;
  for (const [l, c] of counts) if (c > most) { most = c; ground = l; }
  const box = [x0, y0, x1, y1], bw = x1 - x0, bh = y1 - y0;
  if (ground < 0) return { box, ground: -1, n: pixels.length };
  const bg = regions[ground].color, far = pixels.map(i => away(data, i, bg)), contrast = Math.max(...far), fg = [0, 0, 0];
  let count = 0;
  pixels.forEach((i, k) => { if (far[k] >= 0.7 * contrast) { fg[0] += data[4 * i]; fg[1] += data[4 * i + 1]; fg[2] += data[4 * i + 2]; count++; } });
  fg[0] /= count; fg[1] /= count; fg[2] /= count;
  const cover = pixels.map(i => Math.max(0, Math.min(1, along(data, i, bg, fg))));
  const mask = new Float32Array(bw * bh);
  pixels.forEach((i, k) => { const x = i % w; mask[((i - x) / w - y0) * bw + x - x0] = Math.max(cover[k], 1e-3); });
  let ink = 0, edge = 0;
  const m = (x, y) => x < 0 || y < 0 || x >= bw || y >= bh ? 0 : mask[y * bw + x];
  for (let y = -1; y < bh; y++) for (let x = -1; x < bw; x++) { const c = m(x, y); ink += c; edge += Math.abs(c - m(x + 1, y)) + Math.abs(c - m(x, y + 1)); }
  return { box, ground, bg, fg, contrast, cover, mask, ink, thick: edge ? 2 * ink / edge : 0, n: pixels.length };
}

// A straight line: its pixels lie along one direction, a few pixels wide.
function straight(pixels, piece, w, thin) {
  let sum = 0, mx = 0, my = 0;
  pixels.forEach((i, k) => { const c = piece.cover[k], x = i % w + 0.5, y = (i - (i % w)) / w + 0.5; sum += c; mx += c * x; my += c * y; });
  if (sum <= 0) return null;
  mx /= sum; my /= sum;
  let sxx = 0, syy = 0, sxy = 0;
  pixels.forEach((i, k) => { const c = piece.cover[k], x = i % w + 0.5 - mx, y = (i - (i % w)) / w + 0.5 - my; sxx += c * x * x; syy += c * y * y; sxy += c * x * y; });
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(angle), uy = Math.sin(angle);
  let lo = Infinity, hi = -Infinity, off = 0;
  pixels.forEach((i, k) => {
    const x = i % w + 0.5 - mx, y = (i - (i % w)) / w + 0.5 - my, t = x * ux + y * uy;
    if (piece.cover[k] > 0.3) { if (t < lo) lo = t; if (t > hi) hi = t; off = Math.max(off, Math.abs(-x * uy + y * ux)); }
  });
  const length = hi - lo + 1, weight = sum / length;
  if (!(length >= 6 && weight <= thin && length >= 4 * weight && off <= weight / 2 + 1)) return null;
  // Lines along x or y are kept exactly so.
  let a = [mx + (lo - 0.5) * ux, my + (lo - 0.5) * uy], b = [mx + (hi + 0.5) * ux, my + (hi + 0.5) * uy];
  if (Math.abs(uy) < 0.05) { a = [a[0], my]; b = [b[0], my]; } else if (Math.abs(ux) < 0.05) { a = [mx, a[1]]; b = [mx, b[1]]; }
  return { from: a, to: b, weight };
}

// The middle lines of a thin piece, such as a bracket or a curved
// connector: its pixels thinned to one (Zhang–Suen), then followed from each
// end, and around each loop.
function centerlines(piece) {
  const [x0, y0, x1, y1] = piece.box, bw = x1 - x0, bh = y1 - y0, w = bw + 2, h = bh + 2, m = new Uint8Array(w * h);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (piece.mask[y * bw + x] > 0) m[(y + 1) * w + x + 1] = 1;
  for (let changed = true; changed;) {
    changed = false;
    for (const step of [0, 1]) {
      const gone = [];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const k = y * w + x;
        if (!m[k]) continue;
        const p = [m[k - w], m[k - w + 1], m[k + 1], m[k + w + 1], m[k + w], m[k + w - 1], m[k - 1], m[k - w - 1]];
        const b = p.reduce((a, v) => a + v, 0);
        if (b < 2 || b > 6) continue;
        let a = 0;
        for (let j = 0; j < 8; j++) if (!p[j] && p[(j + 1) % 8]) a++;
        if (a !== 1) continue;
        if (step === 0 ? !(p[0] && p[2] && p[4]) && !(p[2] && p[4] && p[6]) : !(p[0] && p[2] && p[6]) && !(p[0] && p[4] && p[6])) gone.push(k);
      }
      for (const k of gone) m[k] = 0;
      if (gone.length) changed = true;
    }
  }
  const STEPS = [1, w, -1, -w, w + 1, w - 1, -w - 1, -w + 1];
  const degree = k => STEPS.reduce((n, s) => n + m[k + s], 0);
  const seen = new Uint8Array(w * h), lines = [];
  const walk = start => {
    const path = [start];
    seen[start] = 1;
    for (let at = start, prev = -1; ;) {
      let next = STEPS.map(s => at + s).find(k => m[k] && !seen[k]);
      // A branch ends on the junction it meets, even one already passed.
      if (next === undefined) { const junction = STEPS.map(s => at + s).find(k => m[k] && k !== prev && degree(k) > 2 && !path.includes(k)); if (junction !== undefined) path.push(junction); break; }
      path.push(next); seen[next] = 1; prev = at; at = next;
      if (degree(next) > 2) break;
    }
    return path.map(k => [k % w - 1 + 0.5 + x0, (k - (k % w)) / w - 1 + 0.5 + y0]);
  };
  for (let k = 0; k < w * h; k++) if (m[k] && !seen[k] && degree(k) === 1) lines.push(walk(k));
  for (let k = 0; k < w * h; k++) if (m[k] && !seen[k]) lines.push(walk(k));
  return lines.filter(l => l.length >= 3).map(l => simplifyOpen(l, 0.7));
}
function simplifyOpen(points, tolerance) {
  const keep = new Uint8Array(points.length), stack = [[0, points.length - 1]];
  keep[0] = keep[points.length - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop(), [px, py] = points[a], [qx, qy] = points[b], len = Math.hypot(qx - px, qy - py) || 1;
    let worst = -1, at = -1;
    for (let k = a + 1; k < b; k++) { const d = Math.abs((qx - px) * (py - points[k][1]) - (px - points[k][0]) * (qy - py)) / len; if (d > worst) { worst = d; at = k; } }
    if (worst > tolerance) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return points.filter((_, k) => keep[k]);
}
const lengthOf = points => points.reduce((sum, p, k) => k ? sum + Math.hypot(p[0] - points[k - 1][0], p[1] - points[k - 1][1]) : 0, 0);

// Dots of one size in a row, evenly spaced, a few perhaps too faint to find:
// a dotted line.
function dotted(dots, scale) {
  const lines = [], used = new Set();
  for (const axis of [0, 1]) {
    const across = 1 - axis, rows = [];
    for (const dot of dots.filter(d => !used.has(d) && d.size <= 4 * scale + 1.5).sort((a, b) => a.center[across] - b.center[across])) {
      const row = rows.find(r => Math.abs(r.at - dot.center[across]) <= 1);
      if (row) row.dots.push(dot); else rows.push({ at: dot.center[across], dots: [dot] });
    }
    for (const row of rows) {
      const list = row.dots.sort((a, b) => a.center[axis] - b.center[axis]);
      for (let a = 0; a < list.length;) {
        let b = a + 1;
        while (b < list.length && list[b].center[axis] - list[b - 1].center[axis] <= 10 * scale) b++;
        const run = list.slice(a, b);
        a = b;
        if (run.length < 6) continue;
        const gaps = run.slice(1).map((d, k) => d.center[axis] - run[k].center[axis]), step = Math.min(median(gaps), median(gaps.filter(g => g <= 1.5 * median(gaps))));
        const regular = gaps.filter(g => { const m = Math.round(g / step); return m >= 1 && m <= 3 && Math.abs(g - m * step) <= 1; }).length;
        const start = run[0].center[axis], end = run[run.length - 1].center[axis];
        if (!(step >= 1.5 && regular >= 0.8 * gaps.length && end - start >= 20 * scale)) continue;
        const size = Math.max(1, median(run.map(d => d.size))), at = median(run.map(d => d.center[across]));
        const point = v => axis === 0 ? [v, at] : [at, v];
        const fg = [0, 1, 2].map(c => median(run.map(d => d.fg[c])));
        lines.push({ from: point(start - size / 2), to: point(end + size / 2), weight: Math.min(size, step / 2), dash: [Math.min(size, step / 2), step - Math.min(size, step / 2)], fg });
        run.forEach(d => used.add(d));
      }
    }
  }
  return { lines, rest: dots.filter(d => !used.has(d)) };
}

// --- The page -------------------------------------------------------------------

// Words read again, line by line, in place of those first read there, where
// they make more of the line.
export function reread(words, again, more) {
  let out = words;
  for (const box of again) {
    const inside = w => { const x = (w.box[0] + w.box[2]) / 2, y = (w.box[1] + w.box[3]) / 2; return x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3]; };
    const fresh = more.filter(inside), old = out.filter(inside), letters = list => Math.max(0, ...[...new Set(list.map(w => w.pass))].map(p => list.filter(w => w.pass === p).reduce((n, w) => n + w.text.length, 0)));
    if (fresh.length && letters(fresh) > letters(old)) out = [...out.filter(w => !inside(w)), ...fresh];
  }
  return out;
}

// The font text read in a picture is set in, until it's replaced by one the
// user picks: Figma has no font of this name.
export const FONT = 'Image text';
const KEEP = 1e-2;
const at = v => Math.round(v / KEEP) * KEEP;

// The picture read as a page. `words` are what Tesseract read in it; `scale`
// is how many pixels make one unit of the page. Gives the page's background,
// its shapes and pictures (top last), its text as runs in reading order, the
// pictures' pixels, and the lines of text (`again`, boxes in pixels) worth
// reading again one by one.
export function readRaster(source, words, { scale = 1 } = {}) {
  const image = onWhite(source), { width: w, height: h } = image, tol = tolerances(image);
  const least = Math.max(6, Math.round(12 * scale * scale));
  const first = segment(image, tol, least);
  // Text first: read, set in lines and paragraphs, then taken out of the
  // picture.
  const found = [];
  for (const word of bestWords(words)) {
    const ink = wordInk(word, image, first, tol);
    if (!ink) continue;
    letterInk(word, image, ink);
    found.push({ word, text: word.text, sure: word.sure, ...measure(word, image, ink), left: word.box[0], right: word.box[2], box: word.box, top: Math.min(...word.letters.map(l => l.box[1]), word.box[1]), fg: ink.fg, found: ink });
  }
  const groups = paragraphsOf(rowsOf(found)), texts = groups.flatMap(g => g.rows.flatMap(r => r.words));
  textColors(texts, tol);
  for (const t of texts) t.ink = inkOf(image, t);
  weigh(groups);
  for (const t of texts) inpaint(image, first, t.found);
  const seg = segment(image, tol, least), { regions } = seg;
  // The page's own color: the biggest area at its edge, if it's big enough.
  let page = null;
  for (const r of regions) if (r.n >= 0.2 * w * h && (r.box[0] === 0 || r.box[1] === 0 || r.box[2] === w || r.box[3] === h) && (!page || r.n > page.n)) page = r;
  // Colors a few steps apart are one color.
  const palette = [];
  const snap = color => {
    for (const p of palette) if (apart(p, color) <= (tol.noisy ? 6 : 2)) return p;
    const pure = color.map(v => v >= 251 ? 255 : v <= 4 ? 0 : Math.round(v));
    palette.push(pure);
    return pure;
  };
  for (const r of [...regions].sort((a, b) => b.n - a.n)) if (r.n >= least) r.paint = snap(r.color);
  // Areas into shapes, biggest first, so smaller ones go on top.
  const shapes = [];
  for (const r of regions) {
    if (r.n < least || r === page) continue;
    const s = silhouette(seg, r), shape = { region: r, outline: fit(s), box: r.box, area: s.filled, fill: r.paint };
    // An outline: a thin ring around a hole. Its inside is the area that
    // fills that hole, if one does.
    if (r.n < 0.5 * s.filled && r.thick <= Math.max(1.5, 3 * scale)) { shape.ring = Math.max(1, Math.round(r.thick * 2) / 2); shape.hole = s.filled - r.n; }
    shapes.push(shape);
  }
  for (const ring of shapes.filter(s => s.ring)) {
    const [x0, y0, x1, y1] = ring.box, slack = ring.ring + 2;
    const inner = shapes.find(s => s !== ring && !s.ring && !s.used && s.box[0] >= x0 && s.box[1] >= y0 && s.box[2] <= x1 && s.box[3] <= y1 &&
      s.box[0] - x0 <= slack && s.box[1] - y0 <= slack && x1 - s.box[2] <= slack && y1 - s.box[3] <= slack && s.area >= 0.85 * ring.hole);
    ring.stroke = ring.fill;
    ring.fill = inner ? inner.fill : null;
    if (inner) inner.used = true;
  }
  // Details: specks, dots, lines, traced strokes, and the rest, pictures.
  const thin = Math.max(2.5, 2 * scale), lines = [], strokes = [], dots = [], loose = [];
  for (const pixels of details(seg)) {
    const piece = pieceInk(pixels, image, seg);
    if (piece.ground < 0) continue;
    const [x0, y0, x1, y1] = piece.box, bw = x1 - x0, bh = y1 - y0, faint = piece.contrast < 2 * tol.seed;
    const centre = () => { let cx = 0, cy = 0; pixels.forEach((i, k) => { cx += piece.cover[k] * (i % w + 0.5); cy += piece.cover[k] * ((i - (i % w)) / w + 0.5); }); return [cx / piece.ink, cy / piece.ink]; };
    if (piece.ink <= 0) continue;
    // A speck, or a dot: small and round.
    if (!faint && ((bw <= 3 && bh <= 3) || (Math.max(bw, bh) <= 14 * scale && Math.max(bw, bh) <= 1.3 * Math.min(bw, bh) && piece.ink >= 0.55 * bw * bh))) {
      dots.push({ center: centre(), size: 2 * Math.sqrt(piece.ink / Math.PI), fg: piece.fg, speck: bw <= 3 && bh <= 3 });
      continue;
    }
    const line = piece.thick <= thin && straight(pixels, piece, w, thin);
    if (line) { lines.push({ ...line, fg: piece.fg }); continue; }
    if (piece.thick <= thin && Math.max(bw, bh) >= 10 * scale) {
      const paths = centerlines(piece), length = paths.reduce((sum, p) => sum + lengthOf(p), 0);
      if (length >= 10 * scale) { strokes.push({ paths, weight: piece.ink / length, fg: piece.fg, box: piece.box }); continue; }
    }
    if (!faint && piece.n >= 4) loose.push(piece);
  }
  const { lines: dashed, rest } = dotted(dots, scale);
  // Lines of text with marks left over beside them, the size of letters:
  // letters Tesseract missed. Each is read again on its own.
  const marks = [...loose.map(p => p.box), ...strokes.map(s => s.box),
    ...lines.map(l => [Math.min(l.from[0], l.to[0]), Math.min(l.from[1], l.to[1]), Math.max(l.from[0], l.to[0]), Math.max(l.from[1], l.to[1])])];
  const again = [], taken = new Set();
  for (const group of groups) for (const row of group.rows) {
    const size = group.size, top = Math.min(...row.words.map(t => t.top)), bottom = row.baseline + 0.35 * size;
    let x0 = row.left, x1 = row.right, more = false;
    for (let grew = true; grew;) {
      grew = false;
      for (const m of marks) {
        if (taken.has(m) || m[3] - m[1] > 1.6 * size || m[2] - m[0] > 6 * size) continue;
        if (Math.min(m[3], bottom) - Math.max(m[1], top) < 0.6 * Math.max(1, m[3] - m[1])) continue;
        if (m[0] > x1 + 1.5 * size || m[2] < x0 - 1.5 * size) continue;
        x0 = Math.min(x0, m[0]); x1 = Math.max(x1, m[2]); taken.add(m); grew = more = true;
      }
    }
    if (more) again.push([Math.max(0, Math.floor(x0 - 0.5 * size)), Math.max(0, Math.floor(top - 0.4 * size)), Math.min(w, Math.ceil(x1 + 0.5 * size)), Math.min(h, Math.ceil(bottom + 0.3 * size))]);
  }
  // Pictures: the rest, a pixel of room around each, joined where they meet
  // unless that makes a much bigger picture than the two.
  const areaOf = b => (b[2] - b[0]) * (b[3] - b[1]);
  let boxes = loose.map(p => ({ box: [Math.max(0, p.box[0] - 1), Math.max(0, p.box[1] - 1), Math.min(w, p.box[2] + 1), Math.min(h, p.box[3] + 1)], ink: p.n }));
  for (let merged = true; merged;) {
    merged = false;
    for (let a = 0; a < boxes.length && !merged; a++) for (let b = a + 1; b < boxes.length; b++) {
      const p = boxes[a].box, q = boxes[b].box, both = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])];
      if (p[0] <= q[2] + 2 && q[0] <= p[2] + 2 && p[1] <= q[3] + 2 && q[1] <= p[3] + 2 && areaOf(both) <= 1.5 * (areaOf(p) + areaOf(q))) {
        boxes[a] = { box: both, ink: boxes[a].ink + boxes[b].ink };
        boxes.splice(b, 1); merged = true; break;
      }
    }
  }
  boxes = boxes.filter(b => areaOf(b.box) >= 16);
  // A shape wholly under a picture can't be seen.
  for (const b of boxes) if (b.ink >= 0.2 * areaOf(b.box)) for (const s of shapes) {
    if (s.box[0] >= b.box[0] && s.box[1] >= b.box[1] && s.box[2] <= b.box[2] && s.box[3] <= b.box[3]) s.used = true;
  }
  // Into the page's units.
  const u = v => at(v / scale), point = ([x, y]) => [u(x), u(y)];
  const nodes = [];
  const solid = c => ({ type: 'SOLID', color: hex(c), opacity: 1 });
  for (const s of shapes.filter(s => !s.used).sort((a, b) => b.area - a.area)) {
    const [x0, y0, x1, y1] = s.box.map(u), o = s.outline;
    let d;
    if (o.kind === 'rect') d = `M ${x0} ${y0} L ${x1} ${y0} L ${x1} ${y1} L ${x0} ${y1} Z`;
    else if (o.kind === 'round') d = roundedPath(x0, y0, x1, y1, o.radii.map(u));
    else if (o.kind === 'ellipse') d = ellipsePath(x0, y0, x1, y1);
    else { if (o.points.length < 3) continue; d = 'M ' + o.points.map(([x, y]) => `${u(s.box[0] + x)} ${u(s.box[1] + y)}`).join(' L ') + ' Z'; }
    const node = { type: 'path', d, bounds: [x0, y0, x1, y1], rule: 'NONZERO', fill: s.fill ? solid(s.fill) : null, stroke: null, blend: 'NORMAL' };
    if (s.ring) Object.assign(node, { stroke: solid(s.stroke), strokeWeight: u(s.ring), align: 'INSIDE', cap: 'NONE', join: 'MITER', miter: 4 });
    nodes.push(node);
  }
  const crops = [];
  boxes.forEach((b, k) => {
    const [x0, y0, x1, y1] = b.box, cw = x1 - x0, ch = y1 - y0, pixels = new Uint8ClampedArray(cw * ch * 4);
    for (let y = 0; y < ch; y++) pixels.set(image.data.subarray(4 * ((y0 + y) * w + x0), 4 * ((y0 + y) * w + x1)), 4 * y * cw);
    const id = `picture-${k + 1}`;
    crops.push({ id, width: cw, height: ch, data: pixels });
    nodes.push({ type: 'image', id, matrix: [u(cw), 0, 0, -u(ch), u(x0), u(y1)], opacity: 1 });
  });
  for (const l of [...lines, ...dashed]) {
    const [a, b] = [point(l.from), point(l.to)];
    nodes.push({ type: 'path', d: `M ${a[0]} ${a[1]} L ${b[0]} ${b[1]}`, bounds: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], rule: 'NONZERO', fill: null,
      stroke: solid(l.fg), strokeWeight: Math.max(0.5, u(Math.round(l.weight * 2) / 2)), align: 'CENTER', cap: 'NONE', join: 'MITER', miter: 4, ...(l.dash ? { dash: l.dash.map(u) } : {}), blend: 'NORMAL' });
  }
  for (const stroke of strokes) for (const path of stroke.paths) {
    const pts = path.map(point), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    nodes.push({ type: 'path', d: 'M ' + pts.map(p => p.join(' ')).join(' L '), bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], rule: 'NONZERO', fill: null,
      stroke: solid(stroke.fg), strokeWeight: Math.max(0.5, u(Math.round(stroke.weight * 2) / 2)), align: 'CENTER', cap: 'ROUND', join: 'ROUND', blend: 'NORMAL' });
  }
  for (const dot of rest.filter(d => !d.speck)) {
    const r = dot.size / 2, [x0, y0, x1, y1] = [dot.center[0] - r, dot.center[1] - r, dot.center[0] + r, dot.center[1] + r].map(u);
    nodes.push({ type: 'path', d: ellipsePath(x0, y0, x1, y1), bounds: [x0, y0, x1, y1], rule: 'NONZERO', fill: solid(dot.fg), stroke: null, blend: 'NORMAL' });
  }
  // Text: in reading order, each word a run, in its paragraph's size and
  // weight, and the colors the page has.
  for (const t of texts) t.color = palette.find(p => apart(p, t.color) <= (tol.noisy ? 24 : 6)) ?? t.color.map(v => v >= 251 ? 255 : v <= 4 ? 0 : Math.round(v));
  const runs = [];
  groups.forEach((group, g) => {
    const size = u(Math.round(group.size * 2) / 2);
    group.rows.sort((a, b) => a.baseline - b.baseline);
    let left = Infinity, right = -Infinity;
    for (const row of group.rows) { left = Math.min(left, row.left); right = Math.max(right, row.right); }
    for (const row of group.rows) {
      const y = u(row.baseline), top = u(Math.min(...row.words.map(x => x.top)));
      row.words.sort((a, b) => a.left - b.left).forEach((t, k) => {
        let x0 = u(t.left), x1 = u(t.right);
        if (k === 0 && group.align === 'LEFT') x0 = u(left);
        if (k === row.words.length - 1 && group.align === 'RIGHT') x1 = u(right);
        runs.push({ type: 'run', text: t.text, font: `${FONT}-${group.style}`, align: group.align ?? 'LEFT', ascent: ASCENT, descent: DESCENT, size, start: [x0, y], end: [x1, y], ink: [[x0, y], [x1, y]], angle: 0,
          fill: solid(t.color), stroke: null, letterSpacing: 0, group: g, top });
      });
    }
  });
  return { width: u(w), height: u(h), background: page ? hex(page.paint) : '#ffffff', nodes, runs, crops, counts: { text: texts.length, shapes: nodes.filter(n => n.type === 'path').length, pictures: crops.length }, again };
}

// A rounded box, as Figma draws one: straight sides, quarter-round corners
// (a cubic's handles 0.5523 of the radius along).
export function roundedPath(x0, y0, x1, y1, [tl, tr, br, bl]) {
  const k = 0.5523, f = v => at(v);
  const parts = [`M ${f(x0 + tl)} ${f(y0)}`, `L ${f(x1 - tr)} ${f(y0)}`];
  if (tr) parts.push(`C ${f(x1 - tr + k * tr)} ${f(y0)} ${f(x1)} ${f(y0 + tr - k * tr)} ${f(x1)} ${f(y0 + tr)}`);
  parts.push(`L ${f(x1)} ${f(y1 - br)}`);
  if (br) parts.push(`C ${f(x1)} ${f(y1 - br + k * br)} ${f(x1 - br + k * br)} ${f(y1)} ${f(x1 - br)} ${f(y1)}`);
  parts.push(`L ${f(x0 + bl)} ${f(y1)}`);
  if (bl) parts.push(`C ${f(x0 + bl - k * bl)} ${f(y1)} ${f(x0)} ${f(y1 - bl + k * bl)} ${f(x0)} ${f(y1 - bl)}`);
  parts.push(`L ${f(x0)} ${f(y0 + tl)}`);
  if (tl) parts.push(`C ${f(x0)} ${f(y0 + tl - k * tl)} ${f(x0 + tl - k * tl)} ${f(y0)} ${f(x0 + tl)} ${f(y0)}`);
  return parts.join(' ') + ' Z';
}
export function ellipsePath(x0, y0, x1, y1) {
  const rx = (x1 - x0) / 2, ry = (y1 - y0) / 2, cx = x0 + rx, cy = y0 + ry, k = 0.5523, f = v => at(v);
  return `M ${f(cx)} ${f(y0)} C ${f(cx + k * rx)} ${f(y0)} ${f(x1)} ${f(cy - k * ry)} ${f(x1)} ${f(cy)} C ${f(x1)} ${f(cy + k * ry)} ${f(cx + k * rx)} ${f(y1)} ${f(cx)} ${f(y1)} ` +
    `C ${f(cx - k * rx)} ${f(y1)} ${f(x0)} ${f(cy + k * ry)} ${f(x0)} ${f(cy)} C ${f(x0)} ${f(cy - k * ry)} ${f(cx - k * rx)} ${f(y0)} ${f(cx)} ${f(y0)} Z`;
}

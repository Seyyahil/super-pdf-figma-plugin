// Cutting filled outlines to a rectangle, so a rectangular clip can be applied
// to the shapes themselves instead of becoming a mask in Figma.

const round = v => Math.round(v * 100) / 100;
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;

// One outline of path data as the reader writes it: a start, then segments
// that are lines [from, to] or cubic curves [from, handle, handle, to],
// ending back at the start. A quadratic curve becomes the cubic it equals.
export function outline(text) {
  const t = text.trim().split(/\s+/), segs = [];
  let i = 0, start = null, at = null;
  const pt = () => [+t[i++], +t[i++]];
  while (i < t.length) {
    const op = t[i++];
    if (op === 'M') { if (start) break; start = at = pt(); }
    else if (op === 'L') { const to = pt(); segs.push([at, to]); at = to; }
    else if (op === 'C') { const c1 = pt(), c2 = pt(), to = pt(); segs.push([at, c1, c2, to]); at = to; }
    else if (op === 'Q') { const q = pt(), to = pt(); segs.push([at, lerp(at, q, 2 / 3), lerp(to, q, 2 / 3), to]); at = to; }
    else if (op === 'Z') break;
  }
  if (start && !same(at, start)) segs.push([at, start]);
  return start ? segs.filter(s => !s.every(p => same(p, s[0]))) : [];
}

const point = (s, t) => {
  if (s.length === 2) return lerp(s[0], s[1], t);
  const u = 1 - t;
  return [0, 1].map(k => u * u * u * s[0][k] + 3 * u * u * t * s[1][k] + 3 * u * t * t * s[2][k] + t * t * t * s[3][k]);
};
const split = (s, t) => {
  if (s.length === 2) { const m = lerp(s[0], s[1], t); return [[s[0], m], [m, s[1]]]; }
  const [p0, p1, p2, p3] = s, a = lerp(p0, p1, t), b = lerp(p1, p2, t), c = lerp(p2, p3, t), d = lerp(a, b, t), e = lerp(b, c, t), m = lerp(d, e, t);
  return [[p0, a, d, m], [m, e, c, p3]];
};
// Where a cubic turns back along one axis, between its ends.
const turns = (s, k) => {
  const a = s[3][k] - 3 * s[2][k] + 3 * s[1][k] - s[0][k], b = 2 * (s[2][k] - 2 * s[1][k] + s[0][k]), c = s[1][k] - s[0][k], disc = b * b - 4 * a * c;
  const roots = Math.abs(a) < 1e-12 ? (Math.abs(b) < 1e-12 ? [] : [-c / b]) : disc < 0 ? [] : [(-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a)];
  return roots.filter(t => t > 0 && t < 1).sort((x, y) => x - y);
};
// Where a segment crosses the line at `c` on axis `k`.
const crossings = (s, k, c) => {
  if (s.length === 2) { const a = s[0][k] - c, b = s[1][k] - c; return a * b < 0 ? [a / (a - b)] : []; }
  const ts = [0, ...turns(s, k), 1], out = [];
  for (let i = 1; i < ts.length; i++) {
    let lo = ts[i - 1], hi = ts[i], flo = point(s, lo)[k] - c;
    if (flo * (point(s, hi)[k] - c) >= 0) continue;
    for (let n = 0; n < 60; n++) { const mid = (lo + hi) / 2, f = point(s, mid)[k] - c; if (flo * f <= 0) hi = mid; else { lo = mid; flo = f; } }
    out.push((lo + hi) / 2);
  }
  return out;
};

// Keeps the part of a closed outline on one side of a line. Wherever the
// outline leaves that side and comes back, the two crossings are joined
// along the line, which leaves the filled area inside exactly as it was.
function half(segs, k, c, above) {
  const pieces = [];
  for (const s of segs) {
    let rest = s, done = 0;
    for (const t of crossings(s, k, c)) {
      const [a, b] = split(rest, (t - done) / (1 - done));
      a[a.length - 1][k] = c; // b starts at the same point
      pieces.push(a); rest = b; done = t;
    }
    pieces.push(rest);
  }
  const keep = pieces.map(p => { const m = point(p, 0.5)[k]; return above ? m >= c : m <= c; });
  if (keep.every(Boolean)) return segs;
  if (!keep.some(Boolean)) return [];
  const n = pieces.length, first = keep.findIndex((kept, i) => kept && !keep[(i + n - 1) % n]), out = [];
  let gap = false;
  for (let j = 0; j < n; j++) {
    const i = (first + j) % n;
    if (!keep[i]) { gap = true; continue; }
    // The first piece kept follows one dropped, so `out` already has a piece here.
    if (gap) { const before = out[out.length - 1]; out.push([before[before.length - 1], pieces[i][0]]); }
    gap = false; out.push(pieces[i]);
  }
  const last = out[out.length - 1], end = last[last.length - 1];
  if (!same(end, out[0][0])) out.push([end, out[0][0]]);
  return out.filter(s => !s.every(p => same(p, s[0])));
}

// Where an outline reaches: its points, and where its curves turn back.
export function reach(segs) {
  let b = null;
  const grow = p => { b = b ? [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])] : [p[0], p[1], p[0], p[1]]; };
  for (const s of segs) { grow(s[0]); grow(s[s.length - 1]); if (s.length === 4) for (const k of [0, 1]) for (const t of turns(s, k)) grow(point(s, t)); }
  return b;
}

const text = segs => {
  const pt = p => round(p[0]) + ' ' + round(p[1]), last = segs[segs.length - 1];
  const body = (last.length === 2 && same(last[1], segs[0][0]) ? segs.slice(0, -1) : segs).map(s => s.length === 2 ? 'L ' + pt(s[1]) : 'C ' + pt(s[1]) + ' ' + pt(s[2]) + ' ' + pt(s[3]));
  return 'M ' + pt(segs[0][0]) + ' ' + body.join(' ') + ' Z';
};

// A filled path cut to the box [x0, y0, x1, y1]: outlines inside stay as they
// were, outlines outside go, and outlines across an edge are cut along it.
// Null when nothing is left.
export function cutPath(d, [x0, y0, x1, y1]) {
  let out = [], bounds = null;
  for (const part of d.split(/(?=M )/)) {
    let segs = outline(part);
    if (!segs.length) continue;
    let b = reach(segs);
    if (b[2] < x0 || b[0] > x1 || b[3] < y0 || b[1] > y1) continue;
    if (b[0] < x0 - 1e-6 || b[1] < y0 - 1e-6 || b[2] > x1 + 1e-6 || b[3] > y1 + 1e-6) {
      for (const [k, c, above] of [[0, x0, true], [0, x1, false], [1, y0, true], [1, y1, false]]) { segs = half(segs, k, c, above); if (!segs.length) break; }
      if (!segs.length) continue;
      b = reach(segs); out.push(text(segs));
    } else out.push(part.trim());
    bounds = bounds ? [Math.min(bounds[0], b[0]), Math.min(bounds[1], b[1]), Math.max(bounds[2], b[2]), Math.max(bounds[3], b[3])] : b;
  }
  return out.length ? { d: out.join(' '), bounds } : null;
}

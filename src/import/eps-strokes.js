// An EPS Illustrator saved with its strokes turned into filled outlines draws
// each line as a thin filled shape: it comes in without a border width to
// bind to a token. Illustrator's own copy still has the lines (see
// eps-illustrator.js). A filled part of the page that is a line's outline, in
// its color, its length and no wider, becomes that line again. The reader
// joins neighbouring fills of one color into a layer, so a layer can hold the
// outlines of several lines, and other shapes besides, which stay filled.
import { boxShape, pathData } from './read.js';

const CAPS = ['NONE', 'ROUND', 'SQUARE'], JOINS = ['MITER', 'ROUND', 'BEVEL'];
const round = v => Math.round(v * 100) / 100;
const grow = (b, k) => [b[0] - k, b[1] - k, b[2] + k, b[3] + k];
const union = (a, b) => a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b;
const inside = (outer, b) => outer[0] <= b[0] && outer[1] <= b[1] && outer[2] >= b[2] && outer[3] >= b[3];
const overlaps = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const sameColor = (rgb, hex) => channels(hex).every((v, i) => Math.abs(v - Math.round(Math.min(1, Math.max(0, rgb[i])) * 255)) <= 2);
const IDENTITY = [1, 0, 0, 1, 0, 0];

// A line, ready to be matched: its path, the area its outline can reach, and
// how long it runs, along its handles.
function prepare(stroke, index) {
  const path = pathData(stroke.draw, IDENTITY, 'none');
  if (!path) return null;
  const points = [];
  for (let i = 0; i < stroke.draw.length;) {
    const count = [2, 2, 6, 4, 0][stroke.draw[i++]];
    for (let k = 0; k < count; k += 2) points.push([stroke.draw[i + k], stroke.draw[i + k + 1]]);
    i += count;
  }
  const hull = points.reduce((b, [x, y]) => union(b, [x, y, x, y]), null);
  // Mitred corners reach furthest past the line.
  const reach = stroke.width / 2 * (stroke.join === 0 ? Math.min(stroke.miter, 4) : 1) + 0.75;
  const length = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);
  return { ...stroke, index, path, zone: grow(hull, reach), reach, length };
}

// Each outline of a layer's path: its text, its box (handles included), and
// its area through its points, signed by the way it runs.
function outlines(d) {
  return d.split(/ (?=M )/).map(text => {
    const v = (text.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? []).map(Number), points = [];
    for (let i = 0; i + 1 < v.length; i += 2) points.push([v[i], v[i + 1]]);
    let area = 0;
    points.forEach((p, i) => { const q = points[(i + 1) % points.length]; area += p[0] * q[1] - q[0] * p[1]; });
    return { text, box: points.reduce((b, [x, y]) => union(b, [x, y, x, y]), null), area: area / 2 };
  });
}
// A path as the reader writes it, back to drawing commands.
function draw(d) {
  const out = [], codes = { M: 0, L: 1, C: 2, Q: 3, Z: 4 };
  for (const [, op, args] of d.matchAll(/([MLCQZ])([^MLCQZ]*)/g)) out.push(codes[op], ...(args.trim() ? args.trim().split(/\s+/).map(Number) : []));
  return out;
}
const shape = (d, close) => pathData(draw(d), IDENTITY, close);

// The line, in the layer's paint and blend.
function lineLayer(line, layer) {
  const box = boxShape(line.path.d, line.path.bounds);
  return { type: 'path', d: line.path.d, bounds: line.path.bounds, rule: 'NONZERO', fill: null, stroke: { ...layer.fill }, blend: layer.blend, ...(layer.hidden ? { hidden: true } : {}), ...(box ? { box } : {}),
    strokeWeight: round(Math.max(line.width, 0.25)), cap: CAPS[line.cap] ?? 'NONE', join: JOINS[line.join] ?? 'MITER', miter: line.miter, dash: line.dash.map(round) };
}

// A filled layer, as it is, or as the lines and the rest it is made of.
function split(layer, lines) {
  if (layer.type !== 'path' || layer.stroke || layer.fill?.type !== 'SOLID') return null;
  const near = lines.filter(line => !line.used && (!line.color || sameColor(line.color, layer.fill.color)) && overlaps(line.zone, layer.bounds));
  if (!near.length) return null;
  const parts = outlines(layer.d), owner = parts.map(part => near.find(line => inside(line.zone, part.box)));
  const found = [...new Set(owner.filter(Boolean))].filter(line => {
    const mine = parts.filter((_, i) => owner[i] === line);
    // The outlines run the line's whole length, less a gap where it's dashed...
    const span = mine.reduce((b, part) => union(b, part.box), null), gap = line.dash.reduce((sum, v) => sum + v, 0);
    if (!inside(grow(span, line.reach + gap), line.path.bounds)) return false;
    // ...and cover no more than the line does.
    return Math.abs(mine.reduce((sum, part) => sum + part.area, 0)) <= 1.5 * line.length * line.width + 2 * line.width ** 2;
  });
  if (!found.length) return null;
  found.forEach(line => { line.used = true; });
  // Each layer takes the place of its first outline, so what is drawn on top stays on top.
  const out = found.map(line => ({ at: owner.indexOf(line), layer: lineLayer(line, layer) }));
  const rest = parts.filter((_, i) => !found.includes(owner[i]));
  if (rest.length) {
    const path = shape(rest.map(part => part.text).join(' '), 'none'), box = path && rest.length === 1 && boxShape(path.d, path.bounds), { box: _, ...base } = layer;
    if (path) out.push({ at: parts.findIndex((_, i) => !found.includes(owner[i])), layer: { ...base, d: path.d, bounds: path.bounds, ...(box ? { box } : {}) } });
  }
  return out.sort((a, b) => a.at - b.at).map(item => item.layer);
}

export function restoreStrokes(page, strokes) {
  const lines = strokes.map(prepare).filter(Boolean);
  if (!lines.length) return page;
  const walk = nodes => nodes.flatMap(node => {
    if (node.children && node.type !== 'softmask') return [{ ...node, children: walk(node.children) }];
    return split(node, lines) ?? [node];
  });
  return { ...page, nodes: walk(page.nodes) };
}

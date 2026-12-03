// Builds Figma layers from the page description that import/read.js produces.
import { bindNode, type Tokens, type BindStats } from './tokens';

type Point = [number, number];
type Stop = [number, string];
export type ScenePaint =
  | { type: 'SOLID'; color: string; opacity: number }
  | { type: 'LINEAR'; from: Point; to: Point; stops: Stop[]; opacity: number }
  | { type: 'RADIAL'; center: Point; rx: Point; ry: Point; stops: Stop[]; opacity: number };
type Bounds = [number, number, number, number];
type PathItem = { type: 'path'; d: string; bounds: Bounds; rule: 'NONZERO' | 'EVENODD'; fill: ScenePaint | null; stroke: ScenePaint | null; blend: BlendMode; strokeWeight?: number; cap?: StrokeCap; join?: StrokeJoin; miter?: number; dash?: number[] };
type ImageItem = { type: 'image'; id: string; matrix: number[]; opacity: number; blend?: BlendMode; crop?: number[] };
type Segment = { text: string; font: string; size: number; fill: ScenePaint | null; stroke: ScenePaint | null; letterSpacing: number };
type TextItem = { type: 'text'; segments: Segment[]; align: 'LEFT' | 'RIGHT' | 'CENTER'; angle: number; origin: Point; left: number; right: number; lineHeight: number | null; spacing?: number[]; widths?: number[]; size: number; ascent: number; descent: number };
type ClipItem = { type: 'clip'; d: string; bounds: Bounds; rule: 'NONZERO' | 'EVENODD'; children: Item[] };
type GroupItem = { type: 'group'; opacity: number; blend: BlendMode; children: Item[]; mask?: boolean };
// A soft mask: its own artwork first, then what it masks. A luminosity mask
// shows what's under its light parts; an alpha mask, what's under its paint.
type SoftMaskItem = { type: 'softmask'; luminance: boolean; children: [GroupItem, ...Item[]] };
type Item = PathItem | ImageItem | TextItem | ClipItem | GroupItem | SoftMaskItem;
export type ScenePage = { width: number; height: number; nodes: Item[]; images: Record<string, Uint8Array>; warnings: Record<string, number> };
export type BuildContext = { fonts: Map<string, FontName>; tokens: Tokens | null; stats: BindStats };

const rgb = (hex: string): RGB => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 });
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function invert(m: Transform): Transform {
  const [[a, c, e], [b, d, f]] = m, det = a * d - b * c || 1e-9;
  return [[d / det, -c / det, (c * f - d * e) / det], [-b / det, a / det, (b * e - a * f) / det]];
}
// Figma places a gradient in the layer's unit square: a linear one runs from
// (0, 0.5) to (1, 0.5), a radial one fills the circle inside that square.
export function figmaPaint(paint: ScenePaint, box: { x: number; y: number; width: number; height: number }): Paint {
  if (paint.type === 'SOLID') return { type: 'SOLID', color: rgb(paint.color), opacity: clamp01(paint.opacity) };
  const w = box.width || 1, h = box.height || 1, norm = (p: Point): Point => [(p[0] - box.x) / w, (p[1] - box.y) / h];
  const stops = paint.stops.map(([position, color]) => ({ position: clamp01(position), color: { ...rgb(color), a: 1 } }));
  let m: Transform;
  if (paint.type === 'LINEAR') {
    const s = norm(paint.from), e = norm(paint.to), a: Point = [e[0] - s[0], e[1] - s[1]], b: Point = [-a[1], a[0]];
    m = [[a[0], b[0], s[0] - 0.5 * b[0]], [a[1], b[1], s[1] - 0.5 * b[1]]];
  } else {
    const c = norm(paint.center), x: Point = [2 * paint.rx[0] / w, 2 * paint.rx[1] / h], y: Point = [2 * paint.ry[0] / w, 2 * paint.ry[1] / h];
    m = [[x[0], y[0], c[0] - 0.5 * x[0] - 0.5 * y[0]], [x[1], y[1], c[1] - 0.5 * x[1] - 0.5 * y[1]]];
  }
  return { type: paint.type === 'LINEAR' ? 'GRADIENT_LINEAR' : 'GRADIENT_RADIAL', gradientTransform: invert(m), gradientStops: stops, opacity: clamp01(paint.opacity) };
}
function shift(d: string, dx: number, dy: number): string {
  let axis = 0;
  return d.split(' ').map(token => {
    if (/^[A-Za-z]$/.test(token)) { axis = 0; return token; }
    const value = Number(token) + (axis++ % 2 ? dy : dx);
    return String(Math.round(value * 100) / 100);
  }).join(' ');
}

async function buildPath(item: PathItem | ClipItem, parent: BaseNode & ChildrenMixin, ctx: BuildContext): Promise<VectorNode> {
  const node = figma.createVector();
  parent.appendChild(node);
  node.vectorPaths = [{ windingRule: item.rule, data: shift(item.d, -item.bounds[0], -item.bounds[1]) }];
  node.x = item.bounds[0]; node.y = item.bounds[1];
  if (item.type === 'clip') { node.name = 'Clip'; node.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]; node.isMask = true; return node; }
  node.fills = item.fill ? [figmaPaint(item.fill, node)] : [];
  if (item.stroke) {
    node.strokes = [figmaPaint(item.stroke, node)];
    node.strokeWeight = item.strokeWeight ?? 1;
    node.strokeAlign = 'CENTER';
    node.strokeCap = item.cap ?? 'NONE';
    node.strokeJoin = item.join ?? 'MITER';
    node.strokeMiterLimit = Math.max(1, Math.min(item.miter ?? 10, 100));
    if (item.dash?.length) node.dashPattern = item.dash;
  } else node.strokes = [];
  if (item.blend && item.blend !== 'NORMAL') node.blendMode = item.blend;
  return node;
}
async function buildImage(item: ImageItem, parent: BaseNode & ChildrenMixin, images: Record<string, Uint8Array>): Promise<RectangleNode | null> {
  const bytes = images[item.id];
  if (!bytes) return null;
  const m = item.matrix, hash = figma.createImage(bytes).hash, opacity = clamp01(item.opacity);
  if (item.crop) {
    // An upright picture cut by a rectangle: the layer is the crop, and the
    // fill places the whole picture behind it, so there's no mask to select around.
    const [x0, y0, x1, y1] = item.crop, w = x1 - x0, h = y1 - y0, left = m[4], top = m[5] + m[3], width = m[0], height = -m[3];
    if (w < 0.01 || h < 0.01) return null;
    const node = figma.createRectangle();
    parent.appendChild(node);
    node.name = 'Image';
    node.resize(w, h); node.x = x0; node.y = y0;
    node.fills = [{ type: 'IMAGE', imageHash: hash, scaleMode: 'CROP', imageTransform: [[w / width, 0, (x0 - left) / width], [0, h / height, (y0 - top) / height]], opacity }];
    if (item.blend && item.blend !== 'NORMAL') node.blendMode = item.blend;
    return node;
  }
  const at = (x: number, y: number): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const tl = at(0, 1), tr = at(1, 1), bl = at(0, 0), ex: Point = [tr[0] - tl[0], tr[1] - tl[1]], ey: Point = [bl[0] - tl[0], bl[1] - tl[1]];
  const w = Math.hypot(...ex), h = Math.hypot(...ey);
  if (w < 0.01 || h < 0.01) return null;
  const node = figma.createRectangle();
  parent.appendChild(node);
  node.name = 'Image';
  node.resize(w, h);
  try { node.relativeTransform = [[ex[0] / w, ey[0] / h, tl[0]], [ex[1] / w, ey[1] / h, tl[1]]]; }
  catch { node.x = Math.min(tl[0], tr[0], bl[0]); node.y = Math.min(tl[1], tr[1], bl[1]); }
  node.fills = [{ type: 'IMAGE', imageHash: hash, scaleMode: 'FILL', opacity }];
  if (item.blend && item.blend !== 'NORMAL') node.blendMode = item.blend;
  return node;
}
async function buildText(item: TextItem, parent: BaseNode & ChildrenMixin, ctx: BuildContext): Promise<TextNode> {
  const node = figma.createText();
  parent.appendChild(node);
  const fonts = item.segments.map(s => ctx.fonts.get(s.font) ?? { family: 'Inter', style: 'Regular' });
  for (const font of new Set(fonts.map(f => JSON.stringify(f)))) await figma.loadFontAsync(JSON.parse(font));
  node.fontName = fonts[0];
  node.characters = item.segments.map(s => s.text).join('');
  let start = 0;
  item.segments.forEach((segment, i) => {
    const end = start + segment.text.length;
    if (end > start) {
      node.setRangeFontName(start, end, fonts[i]);
      node.setRangeFontSize(start, end, Math.max(1, segment.size));
      node.setRangeFills(start, end, segment.fill ? [figmaPaint(segment.fill, node)] : []);
      if (segment.letterSpacing) node.setRangeLetterSpacing(start, end, { unit: 'PIXELS', value: segment.letterSpacing });
    }
    start = end;
  });
  const stroke = item.segments.find(s => s.stroke)?.stroke;
  if (stroke) { node.strokes = [figmaPaint(stroke, node)]; node.strokeWeight = Math.max(0.25, item.size / 40); }
  const glyph = (item.ascent - item.descent) * item.size, lineHeight = item.lineHeight ?? glyph;
  node.lineHeight = { unit: 'PIXELS', value: Math.max(1, lineHeight) };
  node.textAutoResize = 'WIDTH_AND_HEIGHT';
  node.textAlignHorizontal = item.align;
  // A bigger gap after a line, as under a heading, is space after that paragraph.
  const lines = node.characters.split('\n');
  let at = 0;
  lines.forEach((line, i) => { const space = item.spacing?.[i] ?? 0; if (space > 0.05 && line.length) node.setRangeParagraphSpacing(at, at + line.length, space); at += line.length + 1; });
  fitWidth(node, item, lines);
  // Figma centres each line's glyphs in its line height; the first baseline
  // then sits half the extra space plus the ascent below the top.
  const baseline = (lineHeight - glyph) / 2 + item.ascent * item.size;
  if (Math.abs(item.angle) < 0.001) {
    const x = item.align === 'LEFT' ? item.left : item.align === 'RIGHT' ? item.right - node.width : (item.left + item.right) / 2 - node.width / 2;
    node.x = x; node.y = item.origin[1] - baseline;
  } else {
    const cos = Math.cos(item.angle), sin = Math.sin(item.angle);
    node.relativeTransform = [[cos, -sin, item.origin[0] + baseline * sin], [sin, cos, item.origin[1] - baseline * cos]];
  }
  return node;
}

// Figma may set the same font a little wider or narrower than the PDF did: a
// variable font's optical size, a replacement font, kerning. Letter spacing
// takes up the difference, so the text keeps the PDF's width and stays inside
// its box.
function fitWidth(node: TextNode, item: TextItem, lines: string[]) {
  if (!item.widths?.length || item.widths.length !== lines.length) return;
  const target = Math.max(...item.widths), widest = item.widths.indexOf(target), count = lines[widest].length;
  if (count < 2 || target <= 0) return;
  let extra = 0;
  for (let pass = 0; pass < 2; pass++) {
    const off = target - node.width;
    if (Math.abs(off) < Math.max(0.5, target * 0.005)) return;
    extra = Math.max(-0.15 * item.size, Math.min(0.15 * item.size, extra + off / count));
    let start = 0;
    for (const segment of item.segments) {
      const end = start + segment.text.length;
      if (end > start) node.setRangeLetterSpacing(start, end, { unit: 'PIXELS', value: (segment.letterSpacing || 0) + extra });
      start = end;
    }
  }
}

async function buildItems(items: Item[], parent: BaseNode & ChildrenMixin, ctx: BuildContext, images: Record<string, Uint8Array>): Promise<SceneNode[]> {
  const made: SceneNode[] = [];
  for (const item of items) {
    if (item.type === 'path') { const node = await buildPath(item, parent, ctx); if (ctx.tokens) await bindNode(node, ctx.tokens, ctx.stats); made.push(node); }
    else if (item.type === 'image') { const node = await buildImage(item, parent, images); if (node) made.push(node); }
    else if (item.type === 'text') { const node = await buildText(item, parent, ctx); if (ctx.tokens) await bindNode(node, ctx.tokens, ctx.stats); made.push(node); }
    else if (item.type === 'softmask') {
      const [art, ...rest] = item.children, shapes = await buildItems(art.children, parent, ctx, images);
      if (!shapes.length) continue;
      const mask = (shapes.length === 1 ? shapes[0] : figma.group(shapes, parent)) as SceneNode & BlendMixin;
      mask.name = 'Mask'; mask.isMask = true; mask.maskType = item.luminance ? 'LUMINANCE' : 'ALPHA';
      const layers = await buildItems(rest, parent, ctx, images);
      if (!layers.length) { mask.remove(); continue; }
      const group = figma.group([mask, ...layers], parent);
      group.name = 'Mask group';
      made.push(group);
    }
    else {
      // Groups need their layers when they are made: build the layers in
      // place, then wrap them, with a clip's mask as the bottom layer.
      const layers: SceneNode[] = [];
      if (item.type === 'clip') layers.push(await buildPath(item, parent, ctx));
      layers.push(...await buildItems(item.children, parent, ctx, images));
      if (item.type === 'clip' && layers.length < 2) { layers[0].remove(); continue; }
      if (!layers.length) continue;
      const group = figma.group(layers, parent);
      group.name = item.type === 'clip' ? 'Clip group' : 'Group';
      if (item.type === 'group') { if (item.opacity < 1) group.opacity = clamp01(item.opacity); if (item.blend !== 'NORMAL') group.blendMode = item.blend; }
      made.push(group);
    }
  }
  return made;
}

export async function buildPage(page: ScenePage, name: string, position: { x: number; y: number }, ctx: BuildContext): Promise<FrameNode> {
  const frame = figma.createFrame();
  frame.name = name;
  frame.resize(Math.max(1, page.width), Math.max(1, page.height));
  frame.x = position.x; frame.y = position.y;
  frame.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];
  frame.clipsContent = true;
  await buildItems(page.nodes, frame, ctx, page.images);
  return frame;
}

// Fonts: a PDF names a font like "Poppins-Bold" or "TimesNewRomanPS-BoldMT";
// Figma names it family "Poppins", style "Bold".
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export type FontIndex = { byKey: Map<string, FontName>; families: Map<string, FontName[]> };
export async function fontIndex(): Promise<FontIndex> {
  const byKey = new Map<string, FontName>(), families = new Map<string, FontName[]>();
  for (const { fontName } of await figma.listAvailableFontsAsync()) {
    byKey.set(compact(fontName.family + fontName.style), fontName);
    if (/^regular$/i.test(fontName.style) || !byKey.has(compact(fontName.family))) byKey.set(compact(fontName.family), fontName);
    const list = families.get(fontName.family) ?? [];
    list.push(fontName); families.set(fontName.family, list);
  }
  return { byKey, families };
}
export function matchFont(pdfName: string, index: FontIndex): FontName | null {
  const [base, style = ''] = pdfName.split(/[-,]/, 2), trim = (s: string) => s.replace(/(PSMT|PS|MT)$/, '');
  for (const key of [base + style, trim(base) + trim(style), trim(base) + style, style ? '' : base, style ? '' : trim(base)]) {
    if (!key) continue;
    const found = index.byKey.get(compact(key));
    if (found) return found;
  }
  return null;
}
const WEIGHTS = ['thin', 'extralight', 'light', 'regular', 'medium', 'semibold', 'bold', 'extrabold', 'black'];
// A replacement family keeps the original's weight and italic where it has them.
export function replacementFont(pdfName: string, family: string, index: FontIndex): FontName {
  const styles = index.families.get(family) ?? [{ family: 'Inter', style: 'Regular' }];
  const want = compact(pdfName.split(/[-,]/, 2)[1] ?? ''), italic = /italic|oblique/.test(want);
  const weight = [...WEIGHTS].reverse().find(w => want.includes(w)) ?? 'regular';
  const score = (f: FontName) => { const s = compact(f.style); return (s.replace(/italic|oblique/g, '') === weight || (weight === 'regular' && /^(regular|book|normal)$/.test(s.replace(/italic|oblique/g, ''))) ? 2 : 0) + (/italic|oblique/.test(s) === italic ? 1 : 0); };
  return styles.slice().sort((a, b) => score(b) - score(a))[0];
}

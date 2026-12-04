// Builds Figma layers from the page description that import/read.js produces.
import { bindNode, modesOf, pickModes, tokensIn, type BindStats, type System, type Tokens } from './tokens';

type Point = [number, number];
type Stop = [number, string] | [number, string, number];
export type ScenePaint =
  | { type: 'SOLID'; color: string; opacity: number }
  | { type: 'LINEAR'; from: Point; to: Point; stops: Stop[]; opacity: number }
  | { type: 'RADIAL'; center: Point; rx: Point; ry: Point; stops: Stop[]; opacity: number };
type Bounds = [number, number, number, number];
// What a layer from a layered file (a Photoshop file) keeps of its own: its
// name, whether it shows, its opacity and blend mode, its shadows, and an
// outline drawn around it.
type SceneEffect = { type: 'DROP_SHADOW' | 'INNER_SHADOW'; color: string; opacity: number; offset: Point; radius: number; spread: number };
type Outline = { paint: ScenePaint; weight: number; align: 'INSIDE' | 'CENTER' | 'OUTSIDE' };
type Layer = { name?: string; hidden?: boolean; layerOpacity?: number; layerBlend?: BlendMode; effects?: SceneEffect[]; outline?: Outline };
// A shape made of parts, each added to, cut from, crossed with or excluded
// from the parts before it.
type Part = { d: string; rule: 'NONZERO' | 'EVENODD'; op: 'UNION' | 'SUBTRACT' | 'INTERSECT' | 'EXCLUDE'; bounds?: Bounds };
type PathItem = Layer & { type: 'path'; d: string; bounds: Bounds; rule: 'NONZERO' | 'EVENODD'; fill: ScenePaint | null; stroke: ScenePaint | null; blend: BlendMode; strokeWeight?: number; align?: 'INSIDE' | 'CENTER' | 'OUTSIDE'; cap?: StrokeCap; join?: StrokeJoin; miter?: number; dash?: number[]; box?: { radii: [number, number, number, number] }; parts?: Part[] };
type ImageItem = Layer & { type: 'image'; id: string; matrix: number[]; opacity: number; blend?: BlendMode; crop?: number[] };
type Segment = { text: string; font: string; size: number; fill: ScenePaint | null; stroke: ScenePaint | null; letterSpacing: number; underline?: boolean; strike?: boolean; caps?: boolean };
// Text set in a box wraps at the box's width. `ink` is where the text's
// glyphs were drawn, which Figma's text is moved onto.
type TextItem = Layer & { type: 'text'; segments: Segment[]; align: 'LEFT' | 'RIGHT' | 'CENTER' | 'JUSTIFIED'; angle: number; origin: Point; left: number; right: number; lineHeight: number | null; spacing?: number[]; widths?: number[]; size: number; ascent: number; descent: number; wrap?: number; ink?: Bounds };
type ClipItem = Layer & { type: 'clip'; d: string; bounds: Bounds; rule: 'NONZERO' | 'EVENODD'; children: Item[] };
type GroupItem = Layer & { type: 'group'; opacity: number; blend: BlendMode; children: Item[]; mask?: boolean };
// A soft mask: its own artwork first, then what it masks. A luminosity mask
// shows what's under its light parts; an alpha mask, what's under its paint.
type SoftMaskItem = Layer & { type: 'softmask'; luminance: boolean; children: [GroupItem, ...Item[]] };
type Item = PathItem | ImageItem | TextItem | ClipItem | GroupItem | SoftMaskItem;
// A page has a white background unless it says otherwise; null is none.
export type ScenePage = { width: number; height: number; nodes: Item[]; images: Record<string, Uint8Array>; warnings: Record<string, number>; background?: string | null };
// What a page is doing, and how far it has got: matching tokens, building
// layers, making auto-layout frames, binding tokens.
export type Phase = 'tokens' | 'layers' | 'layout' | 'binding';
export type Progress = (phase: Phase, done: number, total: number) => Promise<void>;
export type BuildContext = { fonts: Map<string, FontName>; system: System | null; stats: BindStats; progress?: Progress };
// While a page is built: its tokens, its area, its frame and its progress.
type PageContext = BuildContext & { tokens: Tokens | null; area: number; root: FrameNode; track: Tracker };

// Reports a phase as it starts and ends, and how far it has got at most
// every 50 ms in between.
// Each report waits for Figma, which draws the canvas and passes the report
// to the plugin window, so a long page doesn't look frozen.
type Tracker = { phase(next: Phase, total?: number): Promise<void>; tick(): Promise<void> };
function tracker(report?: Progress): Tracker {
  let phase: Phase = 'layers', done = 0, total = 0, last = 0;
  const send = async (force: boolean) => {
    if (!report || (!force && Date.now() - last < 50)) return;
    last = Date.now();
    await report(phase, done, total);
  };
  return {
    async phase(next, count = 0) { phase = next; done = 0; total = count; await send(true); },
    async tick() { done++; await send(done === total); },
  };
}
// The layers a page's items make, groups not counted.
const countItems = (items: Item[]): number => items.reduce((n, item) => n + (item.type === 'clip' ? 1 + countItems(item.children) : 'children' in item ? countItems(item.children) : 1), 0);
// The nodes bindAll visits: a mask and its layers are skipped.
const countNodes = (node: SceneNode): number => 'isMask' in node && node.isMask ? 0 : 1 + kids(node).reduce((n, k) => n + countNodes(k), 0);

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
  const stops = paint.stops.map(([position, color, alpha]) => ({ position: clamp01(position), color: { ...rgb(color), a: clamp01(alpha ?? 1) } }));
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

type Shape = VectorNode | RectangleNode | BooleanOperationNode;
function paintShape(node: Shape, item: PathItem) {
  node.fills = item.fill ? [figmaPaint(item.fill, node)] : [];
  if (item.stroke) {
    node.strokes = [figmaPaint(item.stroke, node)];
    node.strokeWeight = item.strokeWeight ?? 1;
    node.strokeAlign = item.align ?? 'CENTER';
    node.strokeCap = item.cap ?? 'NONE';
    node.strokeJoin = item.join ?? 'MITER';
    // Figma refuses a miter limit above 16; Photoshop saves 100.
    node.strokeMiterLimit = Math.max(1, Math.min(item.miter ?? 10, 16));
    if (item.dash?.length) node.dashPattern = item.dash;
  } else node.strokes = [];
  if (item.blend && item.blend !== 'NORMAL') node.blendMode = item.blend;
}
async function buildPath(item: PathItem | ClipItem, parent: BaseNode & ChildrenMixin): Promise<Shape> {
  if (item.type === 'path' && item.parts && item.parts.length > 1) return buildParts(item, parent);
  if (item.type === 'path' && item.box) return buildBox(item, parent);
  const node = figma.createVector();
  parent.appendChild(node);
  node.vectorPaths = [{ windingRule: item.rule, data: shift(item.d, -item.bounds[0], -item.bounds[1]) }];
  node.x = item.bounds[0]; node.y = item.bounds[1];
  if (item.type === 'clip') { node.name = 'Clip'; node.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]; node.isMask = true; return node; }
  paintShape(node, item);
  return node;
}
// A shape made of parts is a boolean group in Figma, so each part stays
// editable: each part joins the parts before it as the shape says.
function buildParts(item: PathItem, parent: BaseNode & ChildrenMixin): Shape {
  const vector = (part: Part) => {
    const node = figma.createVector();
    parent.appendChild(node);
    // Figma puts a vector's path at the node's top-left: each part goes
    // where its own path starts, not where the whole shape does.
    const [x, y] = part.bounds ?? item.bounds;
    node.vectorPaths = [{ windingRule: part.rule, data: shift(part.d, -x, -y) }];
    node.x = x; node.y = y;
    // Figma combines a part with no fill by its stroke's outline: each part
    // needs a fill and no stroke. The combined shape gets the paint.
    node.fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]; node.strokes = [];
    return node;
  };
  const [first, ...rest] = item.parts!;
  let shape: Shape = vector(first);
  for (const part of rest) {
    const next = vector(part), pair: SceneNode[] = [shape, next];
    shape = part.op === 'SUBTRACT' ? figma.subtract(pair, parent) : part.op === 'INTERSECT' ? figma.intersect(pair, parent) : part.op === 'EXCLUDE' ? figma.exclude(pair, parent) : figma.union(pair, parent);
  }
  shape.name = 'Shape';
  paintShape(shape, item);
  return shape;
}
// A rectangle, rounded or not, is drawn as one, so its corner radius is a real
// radius that a variable can hold. Boxes can become frames around their text.
const boxes = new WeakSet<SceneNode>();
// Layers the file itself named, as Photoshop's are.
const named = new WeakSet<SceneNode>();
function buildBox(item: PathItem, parent: BaseNode & ChildrenMixin): RectangleNode {
  const [x0, y0, x1, y1] = item.bounds, node = figma.createRectangle();
  parent.appendChild(node);
  node.name = 'Rectangle';
  node.resize(Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0));
  node.x = x0; node.y = y0;
  // Corner radii: top left, top right, bottom right, bottom left.
  const [tl, tr, br, bl] = item.box!.radii;
  if (tl === tr && tr === br && br === bl) { if (tl > 0) node.cornerRadius = tl; }
  else { node.topLeftRadius = tl; node.topRightRadius = tr; node.bottomRightRadius = br; node.bottomLeftRadius = bl; }
  paintShape(node, item);
  if (!item.blend || item.blend === 'NORMAL') boxes.add(node);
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
async function buildText(item: TextItem, parent: BaseNode & ChildrenMixin, ctx: PageContext): Promise<TextNode> {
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
      if (segment.underline || segment.strike) node.setRangeTextDecoration(start, end, segment.underline ? 'UNDERLINE' : 'STRIKETHROUGH');
      if (segment.caps) node.setRangeTextCase(start, end, 'UPPER');
    }
    start = end;
  });
  const stroke = item.segments.find(s => s.stroke)?.stroke;
  if (stroke) { node.strokes = [figmaPaint(stroke, node)]; node.strokeWeight = Math.max(0.25, item.size / 40); }
  const glyph = (item.ascent - item.descent) * item.size, lineHeight = item.lineHeight ?? glyph;
  node.lineHeight = { unit: 'PIXELS', value: Math.max(1, lineHeight) };
  if (item.wrap) { node.resize(Math.max(1, item.wrap), node.height); node.textAutoResize = 'HEIGHT'; }
  else node.textAutoResize = 'WIDTH_AND_HEIGHT';
  node.textAlignHorizontal = item.wrap || item.align !== 'JUSTIFIED' ? item.align : 'LEFT';
  // A bigger gap after a line, as under a heading, is space after that paragraph.
  const lines = node.characters.split('\n');
  let at = 0;
  lines.forEach((line, i) => { const space = item.spacing?.[i] ?? 0; if (space > 0.05 && line.length) node.setRangeParagraphSpacing(at, at + line.length, space); at += line.length + 1; });
  fitWidth(node, item, lines);
  // Figma centres each line's glyphs in its line height; the first baseline
  // then sits half the extra space plus the ascent below the top.
  const baseline = (lineHeight - glyph) / 2 + item.ascent * item.size;
  if (Math.abs(item.angle) < 0.001) {
    const x = item.wrap || item.align === 'LEFT' || item.align === 'JUSTIFIED' ? item.left : item.align === 'RIGHT' ? item.right - node.width : (item.left + item.right) / 2 - node.width / 2;
    node.x = x; node.y = item.origin[1] - baseline;
    if (item.ink) toInk(node, item, ctx.root);
  } else {
    const cos = Math.cos(item.angle), sin = Math.sin(item.angle);
    node.relativeTransform = [[cos, -sin, item.origin[0] + baseline * sin], [sin, cos, item.origin[1] - baseline * cos]];
  }
  return node;
}

// A layered file knows where its text's glyphs were drawn but not the font's
// measurements, so the text moves down or up until its glyphs start at the
// same height. A big difference means the glyphs aren't comparable, as with a
// replacement font, and the text stays where it was placed.
function toInk(node: TextNode, item: TextItem, root: FrameNode) {
  const drawn = node.absoluteRenderBounds, top = item.ink![1];
  if (!drawn || drawn.height <= 0) return;
  const off = top - (drawn.y - root.absoluteTransform[1][2]);
  if (Math.abs(off) < 1.5 * item.size) node.y += off;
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

async function buildItems(items: Item[], parent: BaseNode & ChildrenMixin, ctx: PageContext, images: Record<string, Uint8Array>): Promise<SceneNode[]> {
  const made: SceneNode[] = [];
  for (const item of items) {
    if (item.type === 'path' || item.type === 'image' || item.type === 'text') {
      const node = item.type === 'path' ? await buildPath(item, parent) : item.type === 'image' ? await buildImage(item, parent, images) : await buildText(item, parent, ctx);
      if (node) made.push(asLayer(node, item));
      await ctx.track.tick();
    }
    else if (item.type === 'softmask') {
      const [art, ...rest] = item.children, shapes = await buildItems(art.children, parent, ctx, images);
      if (!shapes.length) continue;
      const mask = (shapes.length === 1 ? shapes[0] : figma.group(shapes, parent)) as SceneNode & BlendMixin;
      mask.name = 'Mask'; mask.isMask = true; mask.maskType = item.luminance ? 'LUMINANCE' : 'ALPHA';
      const layers = await buildItems(rest, parent, ctx, images);
      if (!layers.length) { mask.remove(); continue; }
      const group = figma.group([mask, ...layers], parent);
      group.name = 'Mask group';
      made.push(asLayer(group, item));
    }
    else {
      // Groups need their layers when they are made: build the layers in
      // place, then wrap them, with a clip's mask as the bottom layer.
      const layers: SceneNode[] = [];
      if (item.type === 'clip') { layers.push(await buildPath(item, parent)); await ctx.track.tick(); }
      layers.push(...await buildItems(item.children, parent, ctx, images));
      if (item.type === 'clip' && layers.length < 2) { layers[0].remove(); continue; }
      if (!layers.length) continue;
      const group = figma.group(layers, parent);
      group.name = item.type === 'clip' ? 'Clip group' : 'Group';
      if (item.type === 'group') { if (item.opacity < 1) group.opacity = clamp01(item.opacity); if (item.blend !== 'NORMAL') group.blendMode = item.blend; }
      made.push(asLayer(group, item));
    }
  }
  if (parent === ctx.root) await ctx.track.phase('layout');
  return arrange(made, parent, ctx);
}

// A layer's own name, visibility, opacity, blend mode, shadows and outline.
function asLayer<T extends SceneNode>(node: T, item: Layer): T {
  if (item.name) { node.name = item.name.slice(0, 200); named.add(node); }
  const blended = node as T & BlendMixin;
  if (item.layerOpacity !== undefined && item.layerOpacity < 1) blended.opacity = clamp01(item.layerOpacity);
  if (item.layerBlend && item.layerBlend !== 'NORMAL') blended.blendMode = item.layerBlend;
  if (item.effects?.length) blended.effects = item.effects.map(e => {
    const color = { ...rgb(e.color), a: clamp01(e.opacity) }, offset = { x: e.offset[0], y: e.offset[1] }, radius = Math.max(0, e.radius);
    // Figma spreads a shadow only around a box.
    const spread = node.type === 'RECTANGLE' || node.type === 'FRAME' ? e.spread : 0;
    return e.type === 'DROP_SHADOW'
      ? { type: 'DROP_SHADOW', color, offset, radius, spread, visible: true, blendMode: 'NORMAL', showShadowBehindNode: false }
      : { type: 'INNER_SHADOW', color, offset, radius, spread, visible: true, blendMode: 'NORMAL' };
  });
  if (item.outline && 'strokes' in node) {
    const shape = node as T & GeometryMixin & MinimalStrokesMixin;
    shape.strokes = [figmaPaint(item.outline.paint, node)];
    shape.strokeWeight = Math.max(0.01, item.outline.weight);
    shape.strokeAlign = item.outline.align;
  }
  if (item.hidden) node.visible = false;
  return node;
}

// Boxes with text in them become auto-layout frames: the box's fill, border
// and corner radius on the frame, its text, icons and dividers inside in one
// row or one column, with the padding, gap and alignment the PDF has. Smaller
// boxes go first, so a button inside a card is a frame inside a frame. A frame
// keeps the PDF box's width and height.
type Area = { x: number; y: number; w: number; h: number };
type Run = { run: true; items: (SceneNode | Run)[]; gap: number };
type Edge = 'MIN' | 'CENTER' | 'MAX';
type Mode = 'VERTICAL' | 'HORIZONTAL';
// How a box's members are laid out: in order, with the lines that divide them
// and where each member was drawn.
type Plan = { mode: Mode; align: Edge; tree: Run; dividers: Set<SceneNode>; areas: Map<SceneNode, Area> };
const areaOf = (n: SceneNode): Area => ({ x: n.x, y: n.y, w: n.width, h: n.height });
const within = (o: Area, i: Area) => i.x >= o.x - 0.5 && i.y >= o.y - 0.5 && i.x + i.w <= o.x + o.w + 0.5 && i.y + i.h <= o.y + o.h + 0.5;
const meets = (a: Area, b: Area) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const reach = (o: Area, by: number): Area => ({ x: o.x - by, y: o.y - by, w: o.w + 2 * by, h: o.h + 2 * by });
const union = (u: Area, r: Area): Area => ({ x: Math.min(u.x, r.x), y: Math.min(u.y, r.y), w: Math.max(u.x + u.w, r.x + r.w) - Math.min(u.x, r.x), h: Math.max(u.y + u.h, r.y + r.h) - Math.min(u.y, r.y) });
const kids = (n: SceneNode): readonly SceneNode[] => 'children' in n ? n.children : [];
const firstText = (n: SceneNode): TextNode | null => n.type === 'TEXT' ? n : kids(n).reduce<TextNode | null>((found, k) => found ?? firstText(k), null);
const thin = (n: SceneNode) => (n.type === 'VECTOR' || n.type === 'RECTANGLE') && Math.min(n.width, n.height) <= 3;
const mean = (v: number[]) => v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 100) / 100 : 0;
const hundredth = (v: number) => Math.max(0, Math.round(v * 100) / 100);
function arrange(made: SceneNode[], parent: BaseNode & ChildrenMixin, ctx: PageContext): SceneNode[] {
  let list = made.slice();
  const candidates = list.filter(n => boxes.has(n) && n.visible && (n as RectangleNode).opacity === 1).sort((a, b) => a.width * a.height - b.width * b.height) as RectangleNode[];
  for (const box of candidates) {
    const at = list.indexOf(box), b = areaOf(box);
    // A box the size of the page is the page's background, not a box.
    if (at < 0 || b.w * b.h > ctx.area / 2) continue;
    const inside: SceneNode[] = [], across: Area[] = [];
    let border: RectangleNode | null = null;
    for (const n of list.slice(at + 1)) {
      // A hidden layer stays where it is, on top.
      if (!n.visible) continue;
      const r = areaOf(n);
      if (!meets(b, r)) continue;
      // Something on top that crosses the box's edge stays on top of the frame;
      // a line drawn a little past its edges is still the box's divider.
      if (!within(b, r)) { if (thin(n) && within(reach(b, 12), r)) inside.push(n); else across.push(r); continue; }
      // A border drawn as its own outline over the box.
      if (!border && boxes.has(n) && !box.strokes.length && Array.isArray((n as RectangleNode).fills) && !((n as RectangleNode).fills as Paint[]).length && Math.abs(r.x - b.x) + Math.abs(r.y - b.y) + Math.abs(r.w - b.w) + Math.abs(r.h - b.h) < 1) { border = n as RectangleNode; continue; }
      inside.push(n);
    }
    // If it touches the text or icons, the box stays as it is: they'd move under it.
    if (across.some(r => inside.some(n => meets(r, areaOf(n))))) continue;
    if (!inside.some(n => firstText(n)) || inside.some(n => ('rotation' in n && Math.abs(n.rotation) > 0.01) || ('isMask' in n && n.isMask))) continue;
    const plan = layout(inside, b);
    if (!plan) continue;
    const content = inside.filter(n => !plan.dividers.has(n)).map(areaOf).reduce(union);
    const frame = figma.createFrame();
    parent.insertChild(parent.children.indexOf(box), frame);
    // A box the file named keeps its name; otherwise its first text names it.
    frame.name = named.has(box) ? box.name : firstText(inside.find(n => firstText(n))!)!.characters.split('\n')[0].trim().slice(0, 40) || 'Box';
    frame.fills = [...box.fills as Paint[]];
    const outline = border ?? box;
    frame.strokes = [...outline.strokes];
    if (outline.strokes.length) { frame.strokeWeight = outline.strokeWeight as number; frame.strokeAlign = outline.strokeAlign; if (outline.dashPattern.length) frame.dashPattern = [...outline.dashPattern]; }
    frame.effects = [...box.effects];
    frame.topLeftRadius = box.topLeftRadius; frame.topRightRadius = box.topRightRadius; frame.bottomRightRadius = box.bottomRightRadius; frame.bottomLeftRadius = box.bottomLeftRadius;
    frame.clipsContent = false;
    fill(frame, plan.tree, plan, plan.align);
    const left = hundredth(content.x - b.x), top = hundredth(content.y - b.y), right = hundredth(b.x + b.w - content.x - content.w), bottom = hundredth(b.y + b.h - content.y - content.h);
    // What it holds stays by the side it's drawn nearest: the start, the end or the middle.
    const row = plan.mode === 'HORIZONTAL', [lead, trail] = row ? [left, right] : [top, bottom];
    const even = (a: number, z: number) => Math.abs(a - z) <= Math.max(1, 0.1 * (a + z));
    const primary: Edge = even(lead, trail) ? 'CENTER' : lead < trail ? 'MIN' : 'MAX';
    // Members pushed out to both ends, as a footer's notice and its link, stay
    // at the ends: the gap between them is whatever room is left.
    frame.primaryAxisAlignItems = primary === 'CENTER' && plan.tree.items.length > 1 && plan.tree.gap > lead + trail ? 'SPACE_BETWEEN' : primary;
    // The far side keeps only the smaller padding: the frame's fixed size
    // keeps the box, and its content keeps the room up to that side.
    const slack = (a: number, z: number, edge: Edge): [number, number] => edge === 'MIN' ? [a, Math.min(a, z)] : edge === 'MAX' ? [Math.min(a, z), z] : even(a, z) ? [Math.min(a, z), Math.min(a, z)] : [a, z];
    const acrossEdge = row ? primary : plan.align, downEdge = row ? plan.align : primary;
    [frame.paddingLeft, frame.paddingRight] = slack(left, right, acrossEdge);
    [frame.paddingTop, frame.paddingBottom] = slack(top, bottom, downEdge);
    frame.primaryAxisSizingMode = 'FIXED'; frame.counterAxisSizingMode = 'FIXED';
    frame.resize(Math.max(0.01, b.w), Math.max(0.01, b.h));
    frame.x = b.x; frame.y = b.y;
    ctx.stats.frames++;
    list = list.filter(n => !inside.includes(n) && n !== border);
    list[list.indexOf(box)] = frame;
    box.remove(); border?.remove();
  }
  return list;
}
// One row or one column, its members lined up along one edge or the middle.
// Lines across the box between members divide them. Members that line up on no
// edge keep their places, each set in from the top or left.
function layout(nodes: SceneNode[], b: Area): Plan | null {
  const areas = new Map(nodes.map(n => [n, areaOf(n)] as [SceneNode, Area]));
  // One label alone, as on a button: a row with it in the middle.
  if (nodes.length === 1) return { mode: 'HORIZONTAL', align: 'CENTER', tree: { run: true, items: nodes, gap: 0 }, dividers: new Set(), areas };
  for (const loose of [false, true]) for (const mode of ['VERTICAL', 'HORIZONTAL'] as const) {
    const down = mode === 'VERTICAL', from = (n: SceneNode) => down ? n.y : n.x, to = (n: SceneNode) => down ? n.y + n.height : n.x + n.width;
    const dividers = new Set(nodes.filter(n => thin(n) && (down ? n.height <= 3 && n.width >= b.w / 2 : n.width <= 3 && n.height >= b.h / 2)));
    const content = nodes.filter(n => !dividers.has(n));
    if (!content.length) continue;
    const sorted = nodes.slice().sort((a, c) => from(a) - from(c)), gaps: number[] = [];
    for (let k = 1; k < sorted.length; k++) gaps.push(from(sorted[k]) - to(sorted[k - 1]));
    if (gaps.some(g => g < -1)) continue;
    const lo = (n: SceneNode) => down ? n.x : n.y, size = (n: SceneNode) => down ? n.width : n.height;
    const spread = (f: (n: SceneNode) => number) => { const v = content.map(f); return Math.max(...v) - Math.min(...v); };
    // Where several fit equally, a column lines up on the left, a row on the middle.
    const edges = [['MIN', spread(lo)], ['CENTER', spread(n => lo(n) + size(n) / 2)], ['MAX', spread(n => lo(n) + size(n))]] as const;
    const fits = (down ? edges : [edges[1], edges[0], edges[2]]).filter(([, s]) => s < 2.5).sort((a, c) => a[1] - c[1]);
    const tree = runs(sorted, gaps.map(g => Math.max(0, g)));
    if (fits.length) return { mode, align: fits[0][0], tree, dividers, areas };
    if (loose && content.length > 1) return { mode, align: 'MIN', tree, dividers, areas };
  }
  return null;
}
// Auto layout has one gap. Where the gaps differ, the members closer together
// share a frame of their own, as a title and its subtitle do in a card.
function runs(items: SceneNode[], gaps: number[]): Run {
  if (items.length < 2 || Math.max(...gaps) - Math.min(...gaps) <= 2) return { run: true, items, gap: mean(gaps) };
  const wide = Math.max(...gaps) - 2, out: (SceneNode | Run)[] = [], outer: number[] = [];
  let run = [items[0]], inner: number[] = [];
  gaps.forEach((g, k) => {
    if (g >= wide) { out.push(run.length > 1 ? runs(run, inner) : run[0]); outer.push(g); run = [items[k + 1]]; inner = []; }
    else { run.push(items[k + 1]); inner.push(g); }
  });
  out.push(run.length > 1 ? runs(run, inner) : run[0]);
  return { run: true, items: out, gap: mean(outer) };
}
// The frames inside a box hug what they hold. A divider stretches across its
// frame; a member drawn further in than the rest sits in a frame that keeps
// its offset.
function fill(frame: FrameNode, tree: Run, plan: Plan, align: Edge) {
  frame.layoutMode = plan.mode;
  frame.primaryAxisSizingMode = 'AUTO'; frame.counterAxisSizingMode = 'AUTO';
  frame.counterAxisAlignItems = align; frame.itemSpacing = tree.gap;
  const down = plan.mode === 'VERTICAL';
  const start = (item: SceneNode | Run): number => 'run' in item ? Math.min(...item.items.map(start)) : plan.dividers.has(item) ? Infinity : (down ? plan.areas.get(item)!.x : plan.areas.get(item)!.y);
  const base = Math.min(...tree.items.map(start));
  for (const item of tree.items) {
    let into: FrameNode = frame;
    const offset = align === 'MIN' ? start(item) - base : 0;
    if (offset > 2.5 && offset < Infinity) {
      into = figma.createFrame();
      frame.appendChild(into);
      into.name = 'Offset'; into.fills = []; into.clipsContent = false;
      into.layoutMode = plan.mode; into.primaryAxisSizingMode = 'AUTO'; into.counterAxisSizingMode = 'AUTO';
      if (down) into.paddingLeft = hundredth(offset); else into.paddingTop = hundredth(offset);
    }
    if ('run' in item) {
      const stack = figma.createFrame();
      into.appendChild(stack);
      stack.name = 'Stack'; stack.fills = []; stack.clipsContent = false;
      fill(stack, item, plan, align);
    } else {
      into.appendChild(item);
      if (plan.dividers.has(item)) (item as VectorNode).layoutAlign = 'STRETCH';
    }
  }
}

// Binding comes last, once every box is a frame.
async function bindAll(node: SceneNode, ctx: PageContext) {
  // A mask's own artwork decides what shows: its colors stay as drawn.
  if ('isMask' in node && node.isMask) return;
  bindNode(node, ctx.tokens!, ctx.stats);
  await ctx.track.tick();
  for (const child of kids(node)) await bindAll(child, ctx);
}

// The sizes that bind, to pick the modes that fit the page: outline widths
// and corners. Colors and text never bind, so they don't count.
function sizesOf(page: ScenePage): number[] {
  const numbers = new Set<number>();
  const walk = (items: Item[]) => {
    for (const item of items) {
      if (item.type === 'path') { if (item.stroke) numbers.add(item.strokeWeight ?? 1); item.box?.radii.forEach(r => { if (r > 0) numbers.add(r); }); }
      else if ('children' in item) walk(item.children);
    }
  };
  walk(page.nodes);
  return [...numbers];
}

export async function buildPage(page: ScenePage, name: string, position: { x: number; y: number }, ctx: BuildContext): Promise<FrameNode> {
  const frame = figma.createFrame();
  frame.name = name;
  frame.resize(Math.max(1, page.width), Math.max(1, page.height));
  frame.x = position.x; frame.y = position.y;
  const background = page.background === undefined ? '#ffffff' : page.background;
  frame.fills = background ? [{ type: 'SOLID', color: rgb(background) }] : [];
  frame.clipsContent = true;
  // A page that fails part way leaves nothing behind on the canvas.
  try { return await fillPage(frame, page, ctx); }
  catch (error) { if (!frame.removed) frame.remove(); throw error; }
}

async function fillPage(frame: FrameNode, page: ScenePage, ctx: BuildContext): Promise<FrameNode> {
  let tokens: Tokens | null = null;
  const track = tracker(ctx.progress);
  if (ctx.system) {
    await track.phase('tokens');
    // The page shows the modes its values are matched in, whatever mode the
    // Figma page is in. A mode that can't be set falls back to the default.
    const picked = await pickModes(ctx.system, sizesOf(page));
    for (const mode of await modesOf(ctx.system, picked)) {
      try { frame.setExplicitVariableModeForCollection(mode.collection, mode.modeId); if (!mode.isDefault) ctx.stats.modes.add(mode.name); }
      catch { picked.set(mode.id, mode.collection.defaultModeId); }
    }
    tokens = await tokensIn(ctx.system, picked);
  }
  const page_: PageContext = { ...ctx, tokens, area: page.width * page.height, root: frame, track };
  await track.phase('layers', countItems(page.nodes));
  await buildItems(page.nodes, frame, page_, page.images);
  if (tokens) {
    await track.phase('binding', frame.children.reduce((n, child) => n + countNodes(child), 0));
    for (const child of frame.children) await bindAll(child, page_);
  }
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

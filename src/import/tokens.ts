// Binds imported layers to design systems' variables and this file's text
// styles, only where the match can't be seen: colors within a just-noticeable
// difference, sizes and stroke widths exactly. Several systems can be used at
// once; where two match, the one earlier in the list wins: this file first,
// then libraries.
export type DesignSystem = { id: string; name: string };
type ColorToken = { variable: Variable; lab: [number, number, number]; alpha: number; scopes: VariableScope[]; rank: number };
type NumberToken = { variable: Variable; value: number; scopes: VariableScope[]; rank: number };
export type Tokens = { name: string; mode: string; colors: ColorToken[]; numbers: NumberToken[]; textStyles: TextStyle[] };
export type BindStats = { colors: Set<string>; sizes: Set<number>; strokes: Set<number>; unmatched: Set<string>; unmatchedNodes: string[] };
export const emptyStats = (): BindStats => ({ colors: new Set(), sizes: new Set(), strokes: new Set(), unmatched: new Set(), unmatchedNodes: [] });

const LIBRARY = 'library:';
// This file first, then the libraries added to it: the order matches are preferred in.
export async function designSystems(): Promise<DesignSystem[]> {
  const list: DesignSystem[] = [];
  const local = await figma.variables.getLocalVariablesAsync(), styles = await figma.getLocalTextStylesAsync();
  if (local.length || styles.length) list.push({ id: 'file', name: 'This file' });
  try {
    const names = new Set((await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()).map(c => c.libraryName));
    for (const name of [...names].sort()) list.push({ id: LIBRARY + name, name });
  } catch { /* Libraries need the teamlibrary permission and a saved file. */ }
  return list;
}
// This file always comes first; libraries keep the order they were given in.
const systemIds = (ids: string | string[]) => [...new Set((Array.isArray(ids) ? ids : [ids]).filter(id => id === 'file' || id.startsWith(LIBRARY)))].sort((a, b) => +(b === 'file') - +(a === 'file'));
const nameOf = (id: string) => id === 'file' ? 'this file' : id.slice(LIBRARY.length);
const listed = (names: string[]) => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];

async function variablesOf(id: string, firstOnly = false): Promise<Variable[]> {
  if (id === 'file') return figma.variables.getLocalVariablesAsync();
  if (!id.startsWith(LIBRARY)) return [];
  const name = id.slice(LIBRARY.length), result: Variable[] = [];
  for (const collection of (await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()).filter(c => c.libraryName === name)) {
    for (const v of await figma.teamLibrary.getVariablesInLibraryCollectionAsync(collection.key)) {
      if (v.resolvedType !== 'COLOR' && v.resolvedType !== 'FLOAT') continue;
      try { result.push(await figma.variables.importVariableByKeyAsync(v.key)); } catch { continue; /* A variable that can't be imported is left out. */ }
      if (firstOnly) break;
    }
  }
  return result;
}
// Every mode name across the systems; each system uses the one picked if it
// has a mode by that name, otherwise its own default.
export async function designSystemModes(ids: string | string[]): Promise<string[]> {
  const names = new Set<string>(), seen = new Set<string>();
  for (const id of systemIds(ids)) {
    // One variable per collection is enough to read its modes.
    for (const variable of await variablesOf(id, true)) {
      if (seen.has(variable.variableCollectionId)) continue;
      seen.add(variable.variableCollectionId);
      const collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId);
      collection?.modes.forEach(m => names.add(m.name));
    }
  }
  return [...names];
}

async function resolve(variable: Variable, mode: string, depth = 0): Promise<VariableValue | null> {
  const collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId);
  if (!collection) return null;
  const modeId = collection.modes.find(m => m.name === mode)?.modeId ?? collection.defaultModeId;
  const value = variable.valuesByMode[modeId];
  if (value && typeof value === 'object' && 'type' in value && value.type === 'VARIABLE_ALIAS') {
    const target = depth < 8 ? await figma.variables.getVariableByIdAsync(value.id) : null;
    return target ? resolve(target, mode, depth + 1) : null;
  }
  return value ?? null;
}
// OKLab, where a distance of about 0.02 is the smallest visible difference.
function oklab({ r, g, b }: RGB): [number, number, number] {
  const lin = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const VISIBLE = 0.02;

export async function loadTokens(ids: string | string[], mode: string): Promise<Tokens | null> {
  const list = systemIds(ids);
  if (!list.length) return null;
  const colors: ColorToken[] = [], numbers: NumberToken[] = [], seen = new Set<string>();
  for (const [rank, id] of list.entries()) {
    for (const variable of await variablesOf(id)) {
      if (seen.has(variable.id)) continue;
      seen.add(variable.id);
      const value = await resolve(variable, mode);
      if (variable.resolvedType === 'COLOR' && value && typeof value === 'object' && 'r' in value) colors.push({ variable, lab: oklab(value), alpha: 'a' in value ? value.a : 1, scopes: variable.scopes, rank });
      else if (variable.resolvedType === 'FLOAT' && typeof value === 'number') numbers.push({ variable, value, scopes: variable.scopes, rank });
    }
  }
  const textStyles = list.includes('file') ? await figma.getLocalTextStylesAsync() : [];
  return { name: listed(list.map(nameOf)), mode, colors, numbers, textStyles };
}

const allows = (scopes: VariableScope[], wanted: VariableScope[]) => scopes.includes('ALL_SCOPES') || scopes.some(s => wanted.includes(s));
function nearestColor(paint: SolidPaint, tokens: Tokens, wanted: VariableScope[]): Variable | null {
  const lab = oklab(paint.color), alpha = paint.opacity ?? 1;
  let best: ColorToken | null = null, distance = VISIBLE;
  // Tokens come in the systems' order: once one system has a match, later ones don't compete.
  for (const token of tokens.colors) {
    if (best && token.rank > best.rank) break;
    if (!allows(token.scopes, wanted) || Math.abs(token.alpha - alpha) > 0.01) continue;
    const d = Math.hypot(lab[0] - token.lab[0], lab[1] - token.lab[1], lab[2] - token.lab[2]);
    if (d < distance) { distance = d; best = token; }
  }
  return best?.variable ?? null;
}
const hex = ({ r, g, b }: RGB) => '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
function bindPaints(paints: readonly Paint[], tokens: Tokens, wanted: VariableScope[], stats: BindStats, nodeId: string): Paint[] {
  return paints.map(paint => {
    if (paint.type !== 'SOLID') return paint;
    const variable = nearestColor(paint, tokens, wanted);
    if (!variable) { stats.unmatched.add(hex(paint.color)); if (!stats.unmatchedNodes.includes(nodeId)) stats.unmatchedNodes.push(nodeId); return paint; }
    stats.colors.add(hex(paint.color));
    return figma.variables.setBoundVariableForPaint(paint, 'color', variable);
  });
}
const exact = (tokens: Tokens, value: number, wanted: VariableScope[]) => tokens.numbers.find(t => allows(t.scopes, wanted) && Math.abs(t.value - value) < 0.01)?.variable ?? null;

export async function bindNode(node: SceneNode, tokens: Tokens, stats: BindStats): Promise<void> {
  if (node.type === 'TEXT') {
    for (const segment of node.getStyledTextSegments(['fills', 'fontSize', 'fontName'])) {
      const style = tokens.textStyles.find(s => s.fontName.family === segment.fontName.family && s.fontName.style === segment.fontName.style && Math.abs(s.fontSize - segment.fontSize) < 0.01);
      if (style) { await node.setRangeTextStyleIdAsync(segment.start, segment.end, style.id); stats.sizes.add(segment.fontSize); }
      else {
        const size = exact(tokens, segment.fontSize, ['FONT_SIZE']);
        if (size) { node.setRangeBoundVariable(segment.start, segment.end, 'fontSize', size); stats.sizes.add(segment.fontSize); }
      }
      node.setRangeFills(segment.start, segment.end, bindPaints(segment.fills, tokens, ['ALL_FILLS', 'TEXT_FILL'], stats, node.id));
    }
    return;
  }
  if (node.type !== 'VECTOR') return;
  if (Array.isArray(node.fills) && node.fills.length) node.fills = bindPaints(node.fills, tokens, ['ALL_FILLS', 'SHAPE_FILL'], stats, node.id);
  if (node.strokes.length) {
    node.strokes = bindPaints(node.strokes, tokens, ['STROKE_COLOR'], stats, node.id);
    const weight = typeof node.strokeWeight === 'number' ? exact(tokens, node.strokeWeight, ['STROKE_FLOAT']) : null;
    if (weight) { node.setBoundVariable('strokeWeight', weight); stats.strokes.add(node.strokeWeight as number); }
  }
}

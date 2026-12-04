// Binds imported layers to the checked design systems' number variables:
// padding and gaps take spacing variables, corners radius variables, and
// outline widths border-width variables. A number keeps its own value when the
// systems have no variable for that use. Colors are never bound: fills,
// outlines and text keep the PDF's colors, and text its font and size too.
// Several systems can be used at once: an exact match in an earlier one (this
// file first, then libraries) wins, otherwise the closest anywhere. Each
// collection with modes shows the mode that fits the page best, and the page
// is set to show it.
export type DesignSystem = { id: string; name: string };
type NumberToken = { variable: Variable; value: number; scopes: VariableScope[]; rank: number; component: boolean };
export type Tokens = { numbers: NumberToken[] };
type Ranked = { variable: Variable; rank: number };
// The systems checked, before any mode is picked.
export type System = { name: string; libraries: string[]; variables: Ranked[]; collections: Map<string, VariableCollection | null>; cache: Map<string, Tokens> };
type Kind = 'spacing' | 'radius' | 'border';
// numbers: bound; kept: kept because the systems have no variable for that
// use; larger: paddings and gaps kept because they are well past the largest
// spacing variable; modes: modes other than a collection's default that pages
// were set to.
export type BindStats = { numbers: number; kept: Record<Kind, number>; larger: number; frames: number; modes: Set<string> };
export const emptyStats = (): BindStats => ({ numbers: 0, kept: { spacing: 0, radius: 0, border: 0 }, larger: 0, frames: 0, modes: new Set() });

const LIBRARY = 'library:';
// This file first, then the libraries added to it: the order matches are
// preferred in. Only number variables bind, so a file without any isn't one.
export async function designSystems(): Promise<DesignSystem[]> {
  const list: DesignSystem[] = [];
  if ((await figma.variables.getLocalVariablesAsync('FLOAT')).length) list.push({ id: 'file', name: 'This file' });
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

async function variablesOf(id: string): Promise<Variable[]> {
  if (id === 'file') return figma.variables.getLocalVariablesAsync('FLOAT');
  if (!id.startsWith(LIBRARY)) return [];
  const name = id.slice(LIBRARY.length), result: Variable[] = [];
  for (const collection of (await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()).filter(c => c.libraryName === name)) {
    for (const v of await figma.teamLibrary.getVariablesInLibraryCollectionAsync(collection.key)) {
      if (v.resolvedType !== 'FLOAT') continue;
      try { result.push(await figma.variables.importVariableByKeyAsync(v.key)); } catch { continue; /* A variable that can't be imported is left out. */ }
    }
  }
  return result;
}

export async function loadSystem(ids: string | string[]): Promise<System | null> {
  const list = systemIds(ids);
  if (!list.length) return null;
  const variables: Ranked[] = [], seen = new Set<string>();
  for (const [rank, id] of list.entries()) {
    for (const variable of await variablesOf(id)) {
      if (seen.has(variable.id)) continue;
      seen.add(variable.id);
      variables.push({ variable, rank });
    }
  }
  return { name: listed(list.map(nameOf)), libraries: list.filter(id => id !== 'file').map(nameOf), variables, collections: new Map(), cache: new Map() };
}

async function collectionOf(system: System, id: string): Promise<VariableCollection | null> {
  if (!system.collections.has(id)) system.collections.set(id, await figma.variables.getVariableCollectionByIdAsync(id));
  return system.collections.get(id) ?? null;
}
// A variable's value with its collection in the picked mode, or in its default.
async function resolve(system: System, variable: Variable, modes: Map<string, string>, depth = 0): Promise<VariableValue | null> {
  const collection = await collectionOf(system, variable.variableCollectionId);
  if (!collection) return null;
  const value = variable.valuesByMode[modes.get(variable.variableCollectionId) ?? collection.defaultModeId];
  if (value && typeof value === 'object' && 'type' in value && value.type === 'VARIABLE_ALIAS') {
    const target = depth < 8 ? await figma.variables.getVariableByIdAsync(value.id) : null;
    return target ? resolve(system, target, modes, depth + 1) : null;
  }
  return value ?? null;
}
const hundredths = (v: number) => Math.round(v * 100) / 100;

// For each collection with modes, the mode where most of the page's sizes
// (paddings, gaps, radii, outline widths) are found as they are. A tie keeps
// the collection's default mode.
export async function pickModes(system: System, numbers: number[]): Promise<Map<string, string>> {
  const picked = new Map<string, string>(), sizes = [...new Set(numbers.map(hundredths))];
  for (const id of new Set(system.variables.map(v => v.variable.variableCollectionId))) {
    const collection = await collectionOf(system, id);
    if (!collection || collection.modes.length < 2) continue;
    const own = system.variables.filter(v => v.variable.variableCollectionId === id);
    const order = [...collection.modes].sort((a, b) => +(b.modeId === collection.defaultModeId) - +(a.modeId === collection.defaultModeId));
    let best = collection.defaultModeId, top = -1;
    for (const mode of order) {
      const modes = new Map(picked).set(id, mode.modeId), values = new Set<number>();
      for (const { variable } of own) {
        const value = await resolve(system, variable, modes);
        if (typeof value === 'number') values.add(hundredths(value));
      }
      const score = sizes.filter(n => values.has(n)).length;
      if (score > top) { top = score; best = mode.modeId; }
    }
    picked.set(id, best);
  }
  return picked;
}
// The picked modes, to set on the page so it shows the values that were matched.
export async function modesOf(system: System, picked: Map<string, string>): Promise<{ id: string; collection: VariableCollection; modeId: string; name: string; isDefault: boolean }[]> {
  const list = [];
  for (const [id, modeId] of picked) {
    const collection = await collectionOf(system, id);
    if (collection) list.push({ id, collection, modeId, name: collection.modes.find(m => m.modeId === modeId)?.name ?? '', isDefault: modeId === collection.defaultModeId });
  }
  return list;
}
// Every variable's value in the picked modes.
export async function tokensIn(system: System, picked: Map<string, string>): Promise<Tokens> {
  const key = JSON.stringify([...picked].sort()), cached = system.cache.get(key);
  if (cached) return cached;
  const tokens: Tokens = { numbers: [] };
  for (const { variable, rank } of system.variables) {
    const value = await resolve(system, variable, picked);
    if (variable.resolvedType === 'FLOAT' && typeof value === 'number') tokens.numbers.push({ variable, value, scopes: variable.scopes, rank, component: wordsOf(variable.name).some(w => COMPONENT.has(w)) });
  }
  system.cache.set(key, tokens);
  return tokens;
}

// Names with a component or a state in them are for that component only.
const COMPONENT = new Set(('component components button buttons btn cta link links input inputs field fields form checkbox radio toggle switch '
  + 'chip chips badge badges tab tabs tooltip tooltips menu menus dropdown select slider modal dialog nav navigation navbar avatar toast snackbar '
  + 'card cards interactive action actions control controls hover hovered pressed active focus focused disabled selected visited').split(' '));
const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// Variables meant for a number. A variable's scope says what it's for, and so
// does its name, as in "radius/md", "spacing/4" or "border/width". A variable
// scoped for this use comes first, unless its name says it's for another use
// its scope leaves out (a radius scoped to strokes by mistake). A variable
// named for this use but scoped for none of it, or hidden from every picker,
// is used only where nothing is scoped for it. A component's or a state's
// number (a button's padding, a focus ring's width) is never used.
type NumberScope = 'GAP' | 'CORNER_RADIUS' | 'STROKE_FLOAT';
const NAMED: Record<string, RegExp> = {
  GAP: /spac|gap|pad|margin|inset|gutter/i, CORNER_RADIUS: /radi|round|corner/i, STROKE_FLOAT: /border|stroke|outline/i,
  FONT_SIZE: /(font|text|type)[^a-z]?size|size[^a-z]?(font|text)/i, LINE_HEIGHT: /line[^a-z]?height|leading/i, LETTER_SPACING: /letter|tracking/i,
  PARAGRAPH_SPACING: /paragraph/i, FONT_WEIGHT: /weight/i,
};
// The use a name gives, the most particular first: a "border radius" is a radius.
const ORDER = ['CORNER_RADIUS', 'FONT_SIZE', 'LINE_HEIGHT', 'LETTER_SPACING', 'PARAGRAPH_SPACING', 'FONT_WEIGHT', 'STROKE_FLOAT', 'GAP'];
const namedFor = (name: string) => ORDER.find(use => NAMED[use].test(name) && !(use === 'GAP' && /font|line|letter|paragraph|text/i.test(name))) ?? null;
// 1: meant for this use. 2: only named for it. 0: not for it.
function meantFor(token: NumberToken, scope: NumberScope): 0 | 1 | 2 {
  if (token.component) return 0;
  const named = namedFor(token.variable.name), scopes = token.scopes as string[];
  if (scopes.includes(scope) && !(named && named !== scope && !scopes.includes(named))) return 1;
  if (named !== scope) return 0;
  return scopes.includes('ALL_SCOPES') ? 1 : 2;
}
// The variable for a number: an exact one, earliest system first, else the
// closest. A zero (no padding, square corners) only takes a zero. 'none' when
// no variable is meant for this use; 'larger' for a padding or gap more than a
// quarter past the largest spacing variable, as a page margin often is: the
// layout keeps its own value rather than shrink to the scale's end.
const BEYOND = 1.25;
function numberFor(tokens: Tokens, value: number, scope: NumberScope, pill = 0): Variable | 'none' | 'larger' | null {
  const meant = tokens.numbers.filter(t => meantFor(t, scope) === 1), list = meant.length ? meant : tokens.numbers.filter(t => meantFor(t, scope) === 2);
  if (!list.length) return 'none';
  const exact = list.find(t => Math.abs(t.value - value) < 0.01);
  if (exact) return exact.variable;
  if (Math.abs(value) < 0.01) return null;
  // A pill stays round with any radius of at least half its height.
  if (pill) { const round = list.filter(t => t.value >= pill - 0.5).sort((a, b) => a.value - b.value)[0]; if (round) return round.variable; }
  if (scope === 'GAP' && value > BEYOND * Math.max(...list.map(t => t.value))) return 'larger';
  return list.reduce((a, b) => Math.abs(b.value - value) < Math.abs(a.value - value) ? b : a).variable;
}
function bindNumber(node: SceneNode, fields: VariableBindableNodeField[], value: number, scope: NumberScope, kind: Kind, tokens: Tokens, stats: BindStats, pill = 0) {
  const found = numberFor(tokens, value, scope, pill);
  if (found === 'none') { if (Math.abs(value) > 0.01) stats.kept[kind]++; return; }
  if (found === 'larger') { stats.larger++; return; }
  if (!found) return;
  for (const field of fields) node.setBoundVariable(field, found);
  stats.numbers++;
}

// An outline's width, corners, and an auto-layout frame's padding and gaps.
// Colors stay the PDF's, and text is left as it is.
export function bindNode(node: SceneNode, tokens: Tokens, stats: BindStats): void {
  if (node.type !== 'VECTOR' && node.type !== 'RECTANGLE' && node.type !== 'FRAME') return;
  if (node.strokes.length && typeof node.strokeWeight === 'number') bindNumber(node, ['strokeWeight'], node.strokeWeight, 'STROKE_FLOAT', 'border', tokens, stats);
  if (node.type !== 'VECTOR') {
    // Each rounded corner takes a variable; corners of one size share it, and
    // square corners stay square. A corner rounded to half the height stays round.
    const half = Math.min(node.width, node.height) / 2, sizes = new Map<number, VariableBindableNodeField[]>();
    for (const field of ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'] as const) {
      const value = typeof node[field] === 'number' ? node[field] : typeof node.cornerRadius === 'number' ? node.cornerRadius : 0;
      if (value > 0.01) { const key = Math.round(value * 100) / 100; sizes.set(key, [...sizes.get(key) ?? [], field]); }
    }
    for (const [value, fields] of sizes) bindNumber(node, fields, value, 'CORNER_RADIUS', 'radius', tokens, stats, value >= half - 0.5 ? half : 0);
  }
  if (node.type === 'FRAME' && node.layoutMode !== 'NONE') {
    // Members spread to both ends have no gap of their own to bind.
    const fields = node.primaryAxisAlignItems === 'SPACE_BETWEEN' ? ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const : ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'itemSpacing'] as const;
    for (const field of fields) if (node[field] > 0.01) bindNumber(node, [field], node[field], 'GAP', 'spacing', tokens, stats);
  }
}

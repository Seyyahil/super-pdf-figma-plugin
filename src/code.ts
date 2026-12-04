import { buildPage, fontIndex, matchFont, replacementFont, type FontIndex, type Phase, type ScenePage } from './import/build';
import { designSystems, emptyStats, loadSystem, type BindStats, type System } from './import/tokens';

type ExportableNode = FrameNode | ComponentNode | InstanceNode;
function isExportable(node: BaseNode): node is ExportableNode {
  return node.type === 'FRAME' || node.type === 'COMPONENT' || node.type === 'INSTANCE';
}
const MAX_FRAMES = 300;
const MAX_FRAME_BYTES = 200 * 1024 * 1024;
let exporting = false;
let cancelled = false;
let acknowledge: (() => void) | null = null;
let refreshTransferTimeout: (() => void) | null = null;
let activeRequest: number | undefined;
let pendingIndex = -1;
let sessionPreferences: unknown;
let queuedExport: Message | null = null;
let closed = false;

function post(message: unknown) {
  if (!closed) figma.ui.postMessage(message);
}
function checkExport() {
  if (cancelled || closed) throw new Error('Cancelled');
}

figma.showUI(__html__, { width: 440, height: 740, themeColors: true });
// ID-less development imports cannot use Figma's relaunch or persistent storage APIs.
if (figma.pluginId) figma.root.setRelaunchData({ open: 'Compress frames to PDF or import a PDF' });

function frames(): ExportableNode[] {
  return figma.currentPage.selection.filter((node): node is ExportableNode => isExportable(node));
}

function selection() {
  const nodes = frames();
  post({ type: 'selection', frames: nodes.map(n => ({ id: n.id, name: n.name })), ignored: figma.currentPage.selection.length - nodes.length });
}
async function sendSelection() {
  try { selection(); }
  catch { post({ type: 'selection-error', message: 'Could not read your selection. Select the frames again.' }); }
}
// Import and Compress work on their own: Import selects what it made so you
// can see it, but Compress only follows the selections you make.
let importSelected = '';
const selectionKey = (nodes: readonly SceneNode[]) => nodes.map(n => n.id).sort().join(',');
function selectFromImport(nodes: SceneNode[]) {
  importSelected = selectionKey(nodes);
  figma.currentPage.selection = nodes;
  figma.viewport.scrollAndZoomIntoView(nodes);
}
type ImportOptions = { arrange?: string; designSystems?: string[]; replacements?: Record<string, string> };
const strings = (v: unknown, count = 50) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, count).map(x => x.slice(0, 200)) : [];
type Message = { type: string; ids?: string[]; requestId?: number; index?: number; preferences?: unknown; width?: number; height?: number; names?: string[]; id?: string; options?: ImportOptions; page?: ScenePage; n?: number; name?: string };

// Import: pages arrive one at a time and become frames beside the page's
// existing content, so nothing already on the canvas moves or is covered.
let fonts: FontIndex | null = null;
const loadFonts = async () => fonts ??= await fontIndex();
let importJob: { requestId: number; options: ImportOptions; system: System | null; stats: BindStats; frames: FrameNode[]; next: { x: number; y: number }; replaced: Map<string, string>; warnings: Record<string, number> } | null = null;
const fontNamesIn = (items: unknown[], names = new Set<string>()): Set<string> => {
  for (const item of items as { type: string; segments?: { font: string }[]; children?: unknown[] }[]) {
    item.segments?.forEach(s => names.add(s.font));
    if (item.children) fontNamesIn(item.children, names);
  }
  return names;
};
async function onImport(msg: Message) {
  if (msg.type === 'import-fonts') {
    const index = await loadFonts();
    const list = (msg.names ?? []).filter(n => typeof n === 'string').slice(0, 500).map(name => ({ name, found: matchFont(name, index) }));
    post({ type: 'import-fonts', fonts: list, families: [...index.families.keys()].sort((a, b) => a.localeCompare(b)) });
  } else if (msg.type === 'design-systems') {
    post({ type: 'design-systems', systems: await designSystems() });
  } else if (msg.type === 'import-start' && typeof msg.requestId === 'number') {
    const options = msg.options ?? {};
    const system = await loadSystem(strings(options.designSystems));
    const top = figma.currentPage.children, view = figma.viewport.bounds;
    const next = top.length ? { x: Math.max(...top.map(n => n.x + n.width)) + 200, y: Math.min(...top.map(n => n.y)) } : { x: Math.round(view.x + 100), y: Math.round(view.y + 100) };
    importJob = { requestId: msg.requestId, options, system, stats: emptyStats(), frames: [], next, replaced: new Map(), warnings: {} };
    post({ type: 'import-ready', requestId: msg.requestId });
  } else if (msg.type === 'import-page' && importJob && msg.requestId === importJob.requestId && msg.page) {
    const job = importJob, index = await loadFonts(), page = msg.page, map = new Map<string, FontName>();
    for (const name of fontNamesIn(page.nodes)) {
      const found = matchFont(name, index);
      if (found) { map.set(name, found); continue; }
      // A replacement picked for a family, as for a picture's text, covers each of its styles.
      const family = job.options.replacements?.[name] ?? job.options.replacements?.[name.split(/[-,]/)[0]] ?? 'Inter';
      map.set(name, replacementFont(name, index.families.has(family) ? family : 'Inter', index));
      job.replaced.set(name, index.families.has(family) ? family : 'Inter');
    }
    try {
      // While the page builds, the plugin window hears how far it has got.
      const progress = async (phase: Phase, done: number, total: number) => {
        post({ type: 'import-page-progress', requestId: job.requestId, index: msg.index, phase, done, total });
        await new Promise(resolve => setTimeout(resolve, 0));
      };
      // The frame takes the name the plugin window gives it: a page or artboard
      // number, or a Photoshop file's or artboard's own name.
      const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim().slice(0, 200) : `Page ${msg.n ?? job.frames.length + 1}`;
      const frame = await buildPage(page, name, job.next, { fonts: map, system: job.system, stats: job.stats, progress });
      job.frames.push(frame);
      for (const [k, v] of Object.entries(page.warnings ?? {})) job.warnings[k] = (job.warnings[k] ?? 0) + v;
      if (job.options.arrange === 'column') job.next = { x: job.next.x, y: frame.y + frame.height + 100 };
      else job.next = { x: frame.x + frame.width + 100, y: job.next.y };
      post({ type: 'import-page-done', requestId: job.requestId, index: msg.index });
    } catch (error) {
      post({ type: 'import-error', requestId: job.requestId, message: `${typeof msg.name === 'string' && msg.name ? msg.name : `Page ${msg.n}`} could not be imported: ${error instanceof Error ? error.message : String(error)}` });
    }
  } else if (msg.type === 'import-finish' && importJob && msg.requestId === importJob.requestId) {
    const job = importJob; importJob = null;
    if (job.frames.length) selectFromImport(job.frames);
    const stats = job.stats, system = job.system;
    post({ type: 'import-done', requestId: job.requestId, pages: job.frames.length, frames: stats.frames,
      system: system ? { name: system.name, modes: [...stats.modes] } : null,
      numbers: stats.numbers, kept: stats.kept, larger: stats.larger,
      replaced: [...job.replaced].map(([from, to]) => ({ from, to })), warnings: job.warnings });
  }
}
const IMPORT_MESSAGES = new Set(['import-fonts', 'design-systems', 'import-start', 'import-page', 'import-finish']);

async function onMessage(msg: Message) {
  if (closed || !msg || typeof msg !== 'object') return;
  if (IMPORT_MESSAGES.has(msg.type)) {
    try { await onImport(msg); }
    catch (error) { post({ type: 'import-error', requestId: msg.requestId, message: error instanceof Error ? error.message : String(error) }); }
    return;
  }
  if (msg.type === 'resize') {
    if (typeof msg.width === 'number' && Number.isFinite(msg.width) && typeof msg.height === 'number' && Number.isFinite(msg.height)) {
      figma.ui.resize(Math.max(360, Math.min(2400, Math.round(msg.width))), Math.max(400, Math.min(1600, Math.round(msg.height))));
    }
  } else if (msg.type === 'ready') {
    if (figma.pluginId) {
      try { sessionPreferences = await figma.clientStorage.getAsync('crisp-pdf-v1'); }
      catch { /* Optional preference storage must not block the panel or frame selection. */ }
    }
    post({ type: 'preferences', preferences: sessionPreferences });
    post({ type: 'command', mode: figma.command === 'import' ? 'import' : figma.command === 'compress' ? 'compress' : null });
    await sendSelection();
  } else if (msg.type === 'preferences' && msg.preferences && typeof msg.preferences === 'object') {
    const p = msg.preferences as { preset?: string; dpi?: unknown; quality?: unknown; filename?: string; mode?: string; importAs?: string; arrange?: string; designSystems?: unknown; replacements?: unknown };
    if (typeof p.filename === 'string') {
      const within = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined;
      const replacements: Record<string, string> = {};
      if (p.replacements && typeof p.replacements === 'object') for (const [k, v] of Object.entries(p.replacements).slice(0, 200)) if (typeof v === 'string') replacements[k.slice(0, 200)] = v.slice(0, 200);
      sessionPreferences = { preset: ['smallest','balanced','print','lossless'].includes(p.preset || '') ? p.preset : 'balanced', dpi: within(p.dpi, 72, 600), quality: within(p.quality, 40, 100), filename: p.filename.slice(0,100), mode: p.mode === 'import' ? 'import' : 'compress', importAs: p.importAs === 'images' ? 'images' : 'layers',
        arrange: p.arrange === 'column' ? 'column' : 'row', designSystems: Array.isArray(p.designSystems) ? strings(p.designSystems) : undefined, replacements };
      if (figma.pluginId) {
        try { await figma.clientStorage.setAsync('crisp-pdf-v1', sessionPreferences); }
        catch { /* Keep preferences for this session when persistent storage is unavailable. */ }
      }
    }
  } else if (msg.type === 'cancel') {
    if (queuedExport && (msg.requestId == null || msg.requestId === queuedExport.requestId)) queuedExport = null;
    if (msg.requestId == null || msg.requestId === activeRequest) { cancelled = true; acknowledge?.(); }
  }
  else if (msg.type === 'ack' && msg.requestId === activeRequest && msg.index === pendingIndex) { acknowledge?.(); }
  else if (msg.type === 'frame-processing' && msg.requestId === activeRequest && msg.index === pendingIndex) { refreshTransferTimeout?.(); }
  else if (msg.type === 'export') {
    if (exporting) {
      if (cancelled) {
        // Native export cannot be interrupted. Start the replacement once it finishes.
        queuedExport = msg;
        post({ type: 'export-waiting', requestId: msg.requestId });
      } else if (msg.requestId !== activeRequest) {
        post({ type: 'export-error', requestId: msg.requestId, message: 'A PDF export is already in progress.' });
      }
      return;
    }
    const requestId = msg.requestId;
    activeRequest = requestId;
    exporting = true; cancelled = false;
    try {
      const ids = msg.ids || [];
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FRAMES || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) throw new Error('Choose 1–300 unique frames.');
      const nodes: ExportableNode[] = [];
      for (const id of ids) {
        checkExport();
        const node = await figma.getNodeByIdAsync(id);
        checkExport();
        if (!node || !isExportable(node) || node.parent?.type === 'DOCUMENT') throw new Error('A selected frame is no longer available. Select the frames again.');
        let ancestor: BaseNode | null = node;
        while (ancestor && ancestor.type !== 'PAGE') ancestor = ancestor.parent;
        if (ancestor !== figma.currentPage) throw new Error('Export frames from the current page.');
        nodes.push(node);
      }
      for (let i = 0; i < nodes.length; i++) {
        checkExport();
        const node = nodes[i];
        post({ type: 'export-progress', requestId, index: i, count: nodes.length, name: node.name });
        // Each native export is one page. Export originals directly to preserve
        // their fonts, variables, dimensions and orientation without cloning.
        const bytes = await node.exportAsync({ format: 'PDF', contentsOnly: true, useAbsoluteBounds: true });
        checkExport();
        if (bytes.length > MAX_FRAME_BYTES) throw new Error(`“${node.name}” alone exceeds 200 MiB in Figma’s native PDF export. Reduce this frame’s source images and try again.`);
        await new Promise<void>((resolve, reject) => {
          pendingIndex = i;
          let timeout: ReturnType<typeof setTimeout>;
          const cleanup = () => { clearTimeout(timeout); acknowledge = null; refreshTransferTimeout = null; };
          refreshTransferTimeout = () => {
            clearTimeout(timeout);
            timeout = setTimeout(() => { cleanup(); reject(new Error('The PDF panel stopped responding. Reopen the plugin.')); }, 30000);
          };
          refreshTransferTimeout();
          acknowledge = () => { cleanup(); resolve(); };
          try { post({ type: 'frame-pdf', requestId, index: i, count: nodes.length, bytes }); }
          catch (error) { cleanup(); reject(error); }
        });
        checkExport();
      }
      post({ type: 'export-complete', requestId });
    } catch (error) {
      post({ type: 'export-error', requestId, message: error instanceof Error ? error.message : String(error) });
    } finally {
      exporting = false; acknowledge = null; activeRequest = undefined; pendingIndex = -1;
      const next = queuedExport; queuedExport = null;
      if (next && !closed) void onMessage(next);
    }
  }
}
figma.ui.onmessage = onMessage;
figma.on('close', () => {
  closed = true; cancelled = true; queuedExport = null; acknowledge?.();
});
figma.on('selectionchange', () => {
  if (importSelected && selectionKey(figma.currentPage.selection) === importSelected) return;
  importSelected = '';
  void sendSelection();
});
figma.on('currentpagechange', () => { importSelected = ''; void sendSelection(); });
// Figma queues this initial snapshot until the UI loads; no ready handshake is required.
void sendSelection();

// The Import screens: choose a file (PDF, Illustrator, Photoshop, EPS, PNG or JPG), pick
// pages and options, import page by page, then show what happened. Figma's
// side builds the layers.
import { closePdf, openPdf, readPage, readPageImage, renderThumbnail, savedWithoutPdf } from './read.js';
import { census, openPsd, psdFonts, psdThumbnail, readPsdImage, readPsdPage } from './psd.js';
import { detect } from './formats.js';
import { convertEps } from './eps.js';
import { restoreStrokes } from './eps-strokes.js';
import { openPicture, readPicturePage } from './image.js';
import { FONT } from './raster.js';
import { createFontPicker } from './font-picker.js';

const $ = id => document.getElementById(id);
const size = n => n < 1_000_000 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / 1_000_000).toFixed(1)} MB`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listed = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const cap = s => s[0].toUpperCase() + s.slice(1);
const ICON = {
  ok: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><path d="M6.5 1.5l5.2 9.5H1.3z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M6.5 5v2.6M6.5 9.1v.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  info: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><circle cx="6.5" cy="6.5" r="5" stroke="currentColor" stroke-width="1.2"/><path d="M6.5 6v3.2M6.5 4v.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  token: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><path d="M6.5 1.2l4.6 2.65v5.3L6.5 11.8 1.9 9.15v-5.3z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="6.5" cy="6.5" r="1.4" fill="currentColor"/></svg>',
  layout: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><rect x="1.5" y="2.5" width="10" height="8" rx="2" stroke="currentColor" stroke-width="1.2"/><path d="M4 6.5h5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  chevron: '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2.5 3.8L5 6.3l2.5-2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  spin: '<svg class="spinner" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><circle cx="6" cy="6" r="4.2" stroke="currentColor" stroke-width="1.4" stroke-dasharray="18 9"/></svg>',
  text: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M3 3.5h8M7 3.5v8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  shape: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2.5 11.5L7 2.5l4.5 9z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  pixel: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><rect x="2" y="2.5" width="10" height="9" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M2.5 10l3-3 2.5 2.5 1.5-1.5 2.5 2.5" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  group: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2 4h3.5l1 1.2H12v6.3H2z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
};
const CHECK = '<span class="check"><svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden="true"><path d="M1.5 4.2l1.7 1.6 3.3-3.6" stroke="#fff" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
// What Figma's side is doing with a page, and how much of the page's share
// of the bar each step starts at and takes: reading the page comes first.
const PHASES = { tokens: 'Matching tokens', layers: 'Building layers', layout: 'Making auto-layout frames', binding: 'Binding tokens' };
const SHARE = { reading: [0, 0.1], tokens: [0.1, 0.05], layers: [0.15, 0.65], layout: [0.8, 0.05], binding: [0.85, 0.15] };
const WARNINGS = {
  softMasks: 'Some transparency masks were left out, so a few soft edges may look different.',
  patterns: 'Some repeating patterns were filled with grey.',
  meshGradients: 'Some mesh gradients were filled with grey.',
  gradients: 'Some noise gradients were filled with one color.',
  type3Text: 'Some text drawn with custom glyph shapes was left out.',
  adjustments: 'Adjustment layers were left out, so some colors may look different.',
  effects: 'Some layer effects Figma doesn’t have, like bevels and gradient strokes, were left out.',
  blendModes: 'Some blend modes Figma doesn’t have now use Normal.',
  warpedText: 'Warped and vertical text became pictures.',
  largeImages: 'Some pictures were larger than Figma allows, so they were scaled down.',
};
// How each kind of file is shown: its badge, the app it comes from, and what
// one of its pages is called.
const KINDS = {
  pdf: { badge: 'PDF', app: '', unit: 'page' },
  ai: { badge: 'AI', app: 'Illustrator', unit: 'artboard' },
  psd: { badge: 'PSD', app: 'Photoshop', unit: 'artboard' },
  eps: { badge: 'EPS', app: '', unit: 'page' },
  png: { badge: 'PNG', app: '', unit: 'picture' },
  jpg: { badge: 'JPG', app: '', unit: 'picture' },
};
const PICTURES = new Set(['png', 'jpg']);
// What reading a picture is doing.
const READING = { text: 'Finding text', shapes: 'Finding shapes and lines' };
const named = (name, message = name) => Object.assign(new Error(message), { name });

export function createImportUI({ post, setBusy, savePrefs }) {
  let doc = null, file = null, selected = [], state = 'choose', job = 0, cancelled = false, busy = false, onProgress = null, hidden = false;
  let fontList = [], families = [], systems = null, prefs = { importAs: 'layers', arrange: 'row', designSystems: null, replacements: {} };
  const waiting = new Map(), picker = createFontPicker(() => families);
  const wait = (type, requestId) => new Promise((resolve, reject) => waiting.set(type + ':' + (requestId ?? ''), { resolve, reject }));

  // A Photoshop file without artboards is one design, counted in layers; a
  // picture is one design too.
  const picture = () => PICTURES.has(doc?.kind);
  const single = () => picture() || (doc?.kind === 'psd' && doc.pages.length === 1);
  // A picture always becomes layers: as one image, Figma places it itself.
  const asImages = () => prefs.importAs === 'images' && !picture();
  const unit = () => KINDS[doc?.kind]?.unit ?? 'page';
  const chosen = () => doc.pages.map((_, i) => i).filter(i => selected[i]);
  const layers = () => census(doc.psd, chosen(), hidden);
  const label = page => doc.kind === 'psd' || picture() ? page.name : `${cap(unit())} ${page.n}`;

  async function openDoc(kind, bytes, name) {
    if (PICTURES.has(kind)) {
      let pic;
      try { pic = await openPicture(bytes, kind, name); } catch (error) { throw named('PictureError', error?.message || String(error)); }
      // Its size in Figma follows the resolution its file gives.
      const page = { n: 1, name: pic.title, width: Math.round(pic.width / pic.scale), height: Math.round(pic.height / pic.scale) };
      const opened = { kind, picture: pic, pages: [page], close: () => pic.close(), frameName: () => pic.title, fonts: async () => [FONT], thumb: async () => pic.url(),
        read: async (n, images, say) => {
          const read = await readPicturePage(pic, pic.scale, say);
          opened.counts = { text: read.nodes.filter(n => n.type === 'text').length, shapes: read.nodes.filter(n => n.type === 'path').length, pictures: Object.keys(read.images).length };
          return read;
        } };
      return opened;
    }
    if (kind === 'psd') {
      // Reading a big Photoshop file holds up this window: the message goes first.
      await new Promise(resolve => setTimeout(resolve, 30));
      let psd;
      try { psd = openPsd(bytes, name); } catch (error) { throw named('PsdError', error?.message || String(error)); }
      return { kind, psd, pages: psd.pages, close() {}, frameName: n => psd.pages[n - 1].name,
        fonts: async indexes => psdFonts(psd, indexes, hidden), thumb: (n, width) => psdThumbnail(psd, n, width),
        read: (n, images) => images ? readPsdImage(psd, n) : readPsdPage(psd, n, { hidden }) };
    }
    let artboards = [], strokes = [];
    if (kind === 'eps') {
      // Ghostscript turns the EPS into a PDF, a page for each of Illustrator's
      // artboards, which opens like any other.
      dropMessage(`Converting ${name}…`, '', false); status(`Converting ${name} to PDF…`);
      try { ({ pdf: bytes, names: artboards, strokes } = await convertEps(bytes)); } catch (error) { throw named('EpsError', error?.message || String(error)); }
    }
    const pdf = await openPdf(bytes);
    if (kind === 'ai' && await savedWithoutPdf(pdf.doc)) { closePdf(pdf.doc); throw named('NoPdfCopy'); }
    // An EPS of one drawing takes the file's name; of several, their artboards'.
    const title = name.replace(/\.[^.]+$/, '') || 'EPS';
    return { kind, pages: pdf.pages, close: () => closePdf(pdf.doc), frameName: n => kind === 'eps' ? artboards[n - 1] ?? title : `${kind === 'ai' ? 'Artboard' : 'Page'} ${n}`,
      fonts: async indexes => { const lists = await pdf.fonts, names = new Set(); indexes.forEach(i => lists[i]?.forEach(n => names.add(n))); return [...names]; },
      thumb: (n, width) => renderThumbnail(pdf.doc, n, width),
      // An EPS's lines drawn as outlines become lines again.
      read: async (n, images) => images ? readPageImage(pdf.doc, n) : strokes[n - 1]?.length ? restoreStrokes(await readPage(pdf.doc, n), strokes[n - 1]) : readPage(pdf.doc, n) };
  }

  function show(next) {
    state = next;
    $('imp-choose').hidden = !(next === 'choose' || next === 'error' || next === 'reading');
    $('imp-ready').hidden = next !== 'ready';
    $('imp-progress').hidden = next !== 'importing';
    $('imp-done').hidden = next !== 'done';
    footer();
  }
  // The status line shows only when it has something to say.
  function status(text, tone = '') {
    const line = $('imp-status');
    line.textContent = text; line.hidden = !text;
    line.classList.toggle('error', tone === 'error'); line.classList.toggle('warn', tone === 'warn');
  }
  function footer() {
    const run = $('imp-run'), count = selected.filter(Boolean).length, images = asImages();
    run.disabled = false;
    if (state === 'ready') {
      if (!count) { run.textContent = 'Import'; run.disabled = true; status(`Select at least one ${unit()}.`); return; }
      if (doc.kind === 'psd' && !images) {
        const c = layers(), notes = [c.smart && 'Smart objects become images.', c.adjustment && 'Adjustment layers are left out.'].filter(Boolean);
        run.textContent = `Import ${plural(c.layers, 'layer')}`; run.disabled = !c.layers;
        status(notes.length ? `${plural(c.layers, 'layer')} ready. ${notes.join(' ')}` : '');
      } else {
        run.textContent = images && single() ? 'Import image' : picture() ? 'Import picture' : `Import ${plural(count, unit())}`;
        status('');
      }
    } else if (state === 'importing') { run.textContent = 'Cancel'; status('Importing. Keep this window open.'); }
    else if (state === 'done') { run.textContent = 'Import another file'; status('Done. Your file was not changed.'); }
    else { run.textContent = 'Import'; run.disabled = true; if (state === 'choose') status('Choose a file to import.'); }
  }
  function dropMessage(title, help, error) {
    $('imp-drop-title').textContent = title; $('imp-drop-title').classList.toggle('error-title', !!error);
    $('imp-drop-help').textContent = help; $('imp-drop-help').hidden = !help;
    $('imp-formats').hidden = !!error || help !== 'or';
    $('imp-drop-button').textContent = error ? 'Choose another file' : 'Choose file';
  }
  const resetDrop = () => dropMessage('Drop a file here', 'or', false);

  async function choose(picked) {
    if (busy || !picked) return;
    file = picked; job++;
    const current = job;
    dropMessage(`Reading ${picked.name}…`, '', false); show('reading'); status(`Reading ${picked.name}…`);
    let kind = 'unknown';
    try {
      const bytes = new Uint8Array(await picked.arrayBuffer());
      kind = detect(bytes, picked.name);
      const previous = doc;
      doc = null; previous?.close();
      if (current !== job) return;
      if (kind === 'ai-postscript') throw named('NoPdfCopy');
      if (kind === 'indesign') throw named('InDesign');
      if (kind === 'image' || kind === 'unknown') throw named('Unsupported');
      const opened = await openDoc(kind, bytes, picked.name);
      if (current !== job) { opened.close(); return; }
      doc = opened; selected = doc.pages.map(() => true); hidden = false;
      ready(); show('ready'); loadFonts(); loadSystems();
    } catch (error) {
      if (current !== job) return;
      console.error('DH Forge could not open', picked.name, error);
      const name = error?.name || '', details = error?.message || String(error);
      const [title, help] = name === 'PasswordException' ? [`${picked.name} is password-protected`, 'Remove the password in Preview or Acrobat, then choose the file again.']
        : name === 'NoPdfCopy' ? ['This Illustrator file has no PDF copy inside', 'In Illustrator, choose File › Save As, turn on Create PDF Compatible File, then choose the file again.']
        : name === 'InDesign' ? ['InDesign files can’t be read here', 'In InDesign, choose File › Export, then Adobe PDF (Print), and choose the PDF.']
        : name === 'Unsupported' ? ['DH Forge can’t open this kind of file', 'Choose a PDF, AI, PSD, EPS, PNG or JPG file.']
        : name === 'PictureError' ? ['This picture can’t be read', `Try saving it again as PNG or JPG. Details: ${details}`]
        : name === 'EpsError' ? ['This EPS file can’t be converted', `Try saving it again as EPS or PDF. Details: ${details}`]
        : name === 'PsdError' ? ['This Photoshop file can’t be read', `Try saving it again in Photoshop. Details: ${details}`]
        : name === 'InvalidPDFException' && kind === 'ai' ? ['This Illustrator file can’t be read', 'Save it again with Create PDF Compatible File on, then choose it again.']
        : name === 'InvalidPDFException' ? ['This PDF can’t be read', 'Try exporting it again, or choose a PDF, AI, PSD, EPS, PNG or JPG file.']
        : ['This file can’t be read', `Try exporting it again. Details: ${details}`];
      dropMessage(title, help, true); show('error'); status(title + '.', 'error');
    }
  }
  function ready() {
    const kind = KINDS[doc.kind], many = doc.pages.length > 1, page = doc.pages[0];
    $('imp-badge').textContent = $('imp-progress-badge').textContent = kind.badge;
    $('imp-name').textContent = file.name;
    const what = picture() ? `${doc.picture.width} × ${doc.picture.height} px` : doc.kind === 'psd' ? (many ? plural(doc.pages.length, 'artboard') : `${page.width} × ${page.height}`) : plural(doc.pages.length, unit());
    $('imp-meta').textContent = [kind.app, what, doc.kind === 'psd' && plural(census(doc.psd, chosen(), false).layers, 'layer'), size(file.size)].filter(Boolean).join(' · ');
    $('imp-pages-section').hidden = single();
    $('imp-pages-title').textContent = cap(unit()) + 's';
    $('imp-thumbs').setAttribute('aria-label', `${cap(unit())}s to import`);
    $('imp-preview-section').hidden = !single();
    $('imp-preview').removeAttribute('src');
    if (single()) doc.thumb(1, 816).then(url => { if (url && doc && single()) $('imp-preview').src = url; }).catch(() => {});
    $('imp-preview').alt = `Preview of ${file.name}`;
    $('imp-layers-section').hidden = doc.kind !== 'psd';
    $('imp-as-images').textContent = single() ? 'One image' : 'Images';
    $('imp-arrange-label').textContent = `Arrange ${unit()}s`;
    $('imp-hidden').checked = false;
    if (single()) $('imp-thumbs').replaceChildren(); else renderThumbs();
    options(); updatePages();
  }
  function renderThumbs() {
    const grid = $('imp-thumbs'); grid.replaceChildren();
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      const shown = doc, n = Number(entry.target.dataset.n);
      shown.thumb(n, 120).then(url => { if (doc === shown && url) entry.target.querySelector('.sheet').insertAdjacentHTML('afterbegin', `<img alt="" src="${url}">`); }).catch(() => {});
    }), { root: grid });
    doc.pages.forEach((page, i) => {
      const button = document.createElement('button');
      button.className = 'thumb'; button.dataset.n = page.n; button.setAttribute('aria-label', label(page));
      button.innerHTML = `<span class="sheet">${CHECK}</span><span class="num"></span>`;
      button.querySelector('.num').textContent = doc.kind === 'psd' ? page.name : page.n;
      button.onclick = () => { if (busy) return; selected[i] = !selected[i]; updatePages(); loadFonts(); };
      grid.append(button); observer.observe(button);
    });
  }
  function updatePages() {
    const count = selected.filter(Boolean).length;
    $('imp-count').textContent = `${count} of ${doc.pages.length}`;
    $('imp-all').textContent = count === doc.pages.length ? 'Select none' : 'Select all';
    [...$('imp-thumbs').children].forEach((b, i) => b.setAttribute('aria-pressed', String(!!selected[i])));
    if (doc.kind === 'psd') renderLayers();
    footer();
  }
  // What a Photoshop file's layers become in Figma, and its hidden layers.
  function renderLayers() {
    const c = layers(), rows = [['text', c.text, 'text layer', 'Editable text'], ['shape', c.shape, 'shape layer', 'Vectors'], ['pixel', c.pixel, 'pixel layer', 'Images'], ['group', c.group, 'group', 'Groups'], ['warn', c.adjustment, 'adjustment layer', 'Left out']];
    $('imp-layers').replaceChildren(...rows.filter(([, n]) => n).map(([icon, n, word, becomes]) => {
      const row = document.createElement('div'); row.className = 'layer-row';
      row.innerHTML = `<span class="icon-slot muted">${ICON[icon]}</span><span class="grow"></span><span class="muted small"></span>`;
      row.children[1].textContent = plural(n, word); row.children[2].textContent = becomes;
      return row;
    }));
    $('imp-hidden-row').hidden = !c.hidden;
    $('imp-hidden-label').textContent = `Include ${plural(c.hidden, 'hidden layer')}`;
  }
  async function loadFonts() {
    const shown = doc, names = await doc.fonts(chosen());
    if (doc !== shown) return;
    post({ type: 'import-fonts', names });
    const reply = await wait('import-fonts');
    fontList = reply.fonts; families = reply.families;
    renderFonts();
  }
  function renderFonts() {
    picker.close();
    const box = $('imp-fonts'), missing = fontList.filter(f => !f.found);
    $('imp-missing').textContent = missing.length && !picture() ? `${missing.length} missing` : '';
    $('imp-fonts-section').hidden = asImages() || !fontList.length;
    box.replaceChildren(...fontList.map(font => {
      const row = document.createElement('div'); row.className = 'font-row';
      if (font.found) row.innerHTML = `<span class="grow"></span><span class="ok">${ICON.ok}</span><span class="muted small">In Figma</span>`;
      else {
        const id = 'imp-replace-' + fontList.indexOf(font);
        // A picture's text has no font: it takes the one picked here.
        const text = font.name === FONT && picture();
        row.innerHTML = `${text ? '' : `<span class="warn icon-slot">${ICON.warn}</span>`}<span class="grow"></span><label class="muted small" for="${id}">Use</label><span class="font-pick"><input id="${id}">${ICON.chevron}</span>`;
        const input = row.querySelector('input'), saved = prefs.replacements[font.name];
        input.setAttribute('aria-label', text ? 'Font for the text in the picture' : `Use instead of ${font.name}`);
        picker.attach(input, families.includes(saved) ? saved : 'Inter', family => { prefs.replacements[font.name] = family; savePrefs(); });
      }
      row.querySelector('.grow').textContent = font.found ? `${font.found.family} ${font.found.style === 'Regular' ? '' : font.found.style}`.trim() : font.name === FONT && picture() ? 'Text in the picture' : font.name;
      return row;
    }));
  }
  // The checked design systems in list order (This file first), which is the
  // order a color that matches in two of them is taken from.
  function picked() { return (systems ?? []).filter(s => prefs.designSystems?.includes(s.id)).map(s => s.id); }
  async function loadSystems() {
    if (systems) return;
    post({ type: 'design-systems' });
    systems = (await wait('design-systems')).systems.filter(s => s.id !== 'none');
    if (!prefs.designSystems) prefs.designSystems = systems.length ? [systems[0].id] : [];
    renderSystems(); options(); footer();
  }
  function renderSystems() {
    const list = $('imp-system-list'), ids = picked();
    const row = (name, kind, checked) => {
      const label = document.createElement('label'), box = Object.assign(document.createElement('input'), { type: 'checkbox', checked });
      label.append(box, Object.assign(document.createElement('span'), { textContent: name }));
      if (kind) label.append(Object.assign(document.createElement('span'), { className: 'muted small', textContent: kind }));
      return [label, box];
    };
    const changed = () => { savePrefs(); systemValue(); footer(); };
    // None clears every pick; checking a system turns None off.
    const [noneRow, none] = row('None', '', !ids.length);
    const rows = systems.map(s => {
      const [label, box] = row(s.name, s.id === 'file' ? 'Local' : 'Library', ids.includes(s.id));
      box.value = s.id; box.dataset.system = '';
      box.onchange = () => { prefs.designSystems = [...list.querySelectorAll('input[data-system]:checked')].map(b => b.value); none.checked = !prefs.designSystems.length; changed(); };
      return label;
    });
    none.onchange = () => {
      if (!none.checked) { none.checked = !picked().length; return; }
      list.querySelectorAll('input[data-system]').forEach(b => { b.checked = false; });
      prefs.designSystems = []; changed();
    };
    list.replaceChildren(noneRow, Object.assign(document.createElement('hr'), { ariaHidden: 'true' }), ...rows);
    const note = document.createElement('p'); note.className = 'muted small';
    note.textContent = !systems.length ? 'This file and its added libraries have no number variables.' : systems.length > 1 ? 'Each value takes the closest token across every system checked. Where two match exactly, the one higher in this list is used.' : '';
    if (note.textContent) list.append(note);
    systemValue();
  }
  function systemValue() { $('imp-system-value').textContent = picked().map(id => systems.find(s => s.id === id).name).join(', ') || 'None'; }
  function systemList(open) {
    $('imp-system-list').hidden = !open; $('imp-system').setAttribute('aria-expanded', String(open));
    if (open) $('imp-system-list').querySelector('input')?.focus();
  }
  function options() {
    const images = asImages(), one = single();
    $('imp-as').value = prefs.importAs;
    $('imp-as-cell').hidden = picture(); $('imp-arrange').value = prefs.arrange;
    // One design has nothing to arrange: the design system sits beside Import as.
    $('imp-arrange-cell').hidden = one;
    $('imp-system-cell').classList.toggle('full', !one || picture());
    $('imp-system-cell').hidden = images;
    if (images) systemList(false);
    $('imp-images-note').hidden = !images;
    $('imp-images-note').textContent = one ? 'The design becomes one picture, exactly as Photoshop shows it. Nothing is editable.'
      : `Each ${unit()} becomes one picture. Fonts, colors and effects stay exactly as in the file, and nothing is editable.`;
    $('imp-fonts-section').hidden = images || !fontList.length;
  }

  async function run() {
    if (state === 'importing') { cancelled = true; status(`Stopping after this ${unit()}…`); return; }
    if (state === 'done') { file = null; resetDrop(); $('imp-file').value = ''; show('choose'); return; }
    if (state !== 'ready' || busy) return;
    const pages = doc.pages.filter((_, i) => selected[i]), current = ++job, requestId = current, shown = doc;
    busy = true; cancelled = false; setBusy(true);
    const images = asImages(), one = single(), total = one && !images && doc.kind === 'psd' ? layers().layers : 0;
    $('imp-progress-name').textContent = file.name;
    $('imp-progress-meta').textContent = picture() ? `Editable layers · ${doc.pages[0].width} × ${doc.pages[0].height}`
      : one ? `${images ? 'One image' : `${plural(total, 'layer')} · Editable layers`}`
      : `${pages.length} of ${plural(doc.pages.length, unit())} · ${images ? 'Images' : 'Editable layers'} · ${prefs.arrange === 'column' ? 'In a column' : 'Side by side'}`;
    show('importing');
    const done = [], bar = $('imp-bar');
    // The bar fills as pages build; its sweep keeps moving the whole time.
    const step = (i, text, part = 0) => {
      const value = Math.min(1, (i + part) / pages.length);
      $('imp-progress-phase').textContent = text;
      bar.firstElementChild.style.transform = `scaleX(${value})`;
      bar.setAttribute('aria-valuenow', String(Math.round(value * 100)));
    };
    // A new page redraws the list; steps within a page leave its spinner turning.
    const progress = (i, phase) => {
      $('imp-progress-title').textContent = one ? `Importing ${pages[0].name}` : `Importing ${unit()} ${Math.min(i + 1, pages.length)} of ${pages.length}`;
      step(i, phase);
      const row = (icon, name, note, now) => `<div class="page-row${note === 'Waiting' ? ' muted' : ''}"><span class="icon-slot${icon && !now ? ' ok' : ''}"${now ? ' style="color:var(--blue)"' : ''}>${icon}</span><span class="grow"${now ? ' style="font-weight:600"' : ''}>${name}</span><span class="${note === 'Waiting' ? 'small' : 'muted small'}">${note}</span></div>`;
      const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      const rows = pages.map((p, k) => k < i ? row(ICON.ok, esc(label(p)), 'Done') : k === i ? row(ICON.spin, esc(label(p)), 'In progress', true) : '');
      const rest = pages.slice(i + 1);
      if (rest.length) rows.push(row('', rest.length === 1 ? esc(label(rest[0])) : doc.kind === 'psd' ? `${rest.length} more artboards` : `${cap(unit())}s ${rest[0].n}–${rest[rest.length - 1].n}`, 'Waiting'));
      $('imp-pages-list').innerHTML = rows.slice(-6).join('');
    };
    onProgress = msg => {
      if (msg.requestId !== requestId || !PHASES[msg.phase]) return;
      const [start, share] = SHARE[msg.phase], counted = msg.total > 0;
      step(msg.index, counted ? `${PHASES[msg.phase]} · ${msg.done} of ${msg.total}` : PHASES[msg.phase], start + share * (counted ? Math.min(1, msg.done / msg.total) : 0));
    };
    bar.classList.add('busy');
    progress(0, images || !picked().length ? 'Starting' : 'Loading design system');
    try {
      post({ type: 'import-start', requestId, options: { arrange: prefs.arrange, designSystems: images ? [] : picked(), replacements: prefs.replacements } });
      await wait('import-ready', requestId);
      for (let i = 0; i < pages.length && !cancelled; i++) {
        progress(i, picture() ? READING.text : doc.kind === 'psd' ? 'Reading layers' : `Reading ${unit()}`);
        const page = await shown.read(pages[i].n, images, phase => step(i, READING[phase] ?? READING.text, SHARE.reading[1] * (phase === 'shapes' ? 0.8 : 0)));
        step(i, images ? 'Placing picture' : PHASES.layers, SHARE.reading[1]);
        post({ type: 'import-page', requestId, index: i, n: pages[i].n, name: shown.frameName(pages[i].n), page });
        await wait('import-page-done', requestId);
        done.push(pages[i].n);
      }
      step(done.length, 'Finishing');
      post({ type: 'import-finish', requestId });
      const summary = await wait('import-done', requestId);
      finished(summary, undefined, total);
    } catch (error) {
      post({ type: 'import-finish', requestId });
      try { finished(await wait('import-done', requestId), error.message, total); } catch { show('ready'); status(error.message, 'error'); }
    } finally { busy = false; onProgress = null; bar.classList.remove('busy'); setBusy(false); }
  }
  function finished(summary, error, total) {
    const one = single(), noun = unit(), names = { pdf: 'page number', ai: 'artboard number' }[doc.kind];
    const read = picture() && doc.counts;
    $('imp-done-title').textContent = !summary.pages ? 'Nothing imported' : picture() ? (read ? 'Picture imported as layers' : 'Picture imported') : one && total ? `${plural(total, 'layer')} imported` : `${plural(summary.pages, noun)} imported`;
    $('imp-done-text').textContent = !summary.pages ? ''
      : read ? `From ${file.name}. It sits beside your view and is selected: a frame named after the file. Its text, flat areas and lines are editable; photos and detailed parts stay pictures.`
      : picture() ? `From ${file.name}. It sits beside your view and is selected.`
      : one ? `From ${file.name}. It sits beside your view and is selected: a frame named after the file, with its layers named as in Photoshop.`
      : doc.kind === 'eps' && summary.pages === 1 && doc.pages.length === 1 ? `From ${file.name}. It sits beside your view and is selected: a frame named after the file, with its layers inside.`
      : `From ${file.name}. The ${noun}s sit beside your view and are selected. Each ${noun} is a frame named after its ${names ?? 'artboard'}, with its layers inside.`;
    const notes = [];
    const note = (icon, cls, html) => notes.push(`<div><span class="icon-slot ${cls}" style="margin-top:2px">${icon}</span><div class="grow">${html}</div></div>`);
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    if (summary.system) {
      const s = summary, name = esc(s.system.name), them = (n, one, many) => n === 1 ? one : many;
      const line = s.numbers ? `${them(s.numbers, '1 spacing, radius or border width value uses', `${s.numbers} spacing, radius and border width values use`)} tokens from ${name}.` : `Nothing could use tokens from ${name}.`;
      const modes = (s.system.modes ?? []).map(esc);
      const more = modes.length ? `Uses ${listed(modes)} ${modes.length === 1 ? 'mode, which fits' : 'modes, which fit'} this ${doc.kind === 'pdf' ? 'PDF' : 'file'} best.` : '';
      note(ICON.token, 'ok', `<div>${line}</div>${more ? `<div class="muted" style="margin-top:2px">${more}</div>` : ''}`);
      const kept = [['spacing', 'spacing', n => them(n, 'padding or gap', 'paddings and gaps')], ['radius', 'corner radius', n => them(n, 'corner radius', 'corner radii')], ['border', 'border width', n => them(n, 'border width', 'border widths')]];
      for (const [key, what, noun] of kept) if (s.kept?.[key]) note(ICON.info, 'muted', `No ${what} tokens in ${name}, so ${s.kept[key]} ${noun(s.kept[key])} kept ${them(s.kept[key], 'its value', 'their values')}.`);
      if (s.larger) note(ICON.info, 'muted', `${s.larger} ${them(s.larger, 'padding or gap is', 'paddings and gaps are')} much larger than any spacing token in ${name}, so ${them(s.larger, 'it kept its value', 'they kept their values')}.`);
    }
    if (summary.frames) note(ICON.layout, 'ok', summary.frames === 1 ? '1 box became an auto-layout frame.' : `${summary.frames} boxes became auto-layout frames.`);
    if (read) {
      const made = [read.text && plural(read.text, 'text layer'), read.shapes && plural(read.shapes, 'shape'), read.pictures && plural(read.pictures, 'picture')].filter(Boolean);
      if (made.length) note(ICON.ok, 'ok', `Made ${listed(made)}.`);
      // Text read from pixels can be wrong, and its font is a stand-in.
      const fonts = [...new Set(summary.replaced.filter(r => r.from.startsWith(FONT + '-')).map(r => r.to))];
      if (read.text) note(ICON.info, 'muted', `Text was read from the picture${fonts.length ? ` and set in ${listed(fonts.map(esc))}` : ''}. Check it against the picture: a few letters may be wrong.`);
    }
    for (const { from, to } of summary.replaced) if (!from.startsWith(FONT + '-')) note(ICON.warn, 'warn', `${esc(from)} now uses ${esc(to)}, so line breaks may differ.`);
    for (const [key, count] of Object.entries(summary.warnings || {})) if (count && WARNINGS[key]) note(ICON.info, 'muted', WARNINGS[key]);
    if (cancelled) note(ICON.info, 'muted', `Import was cancelled. The ${noun}s above are on the canvas.`);
    if (error) note(ICON.warn, 'error', esc(error));
    $('imp-notes').innerHTML = notes.join('');
    show('done');
  }

  $('imp-file').onchange = () => choose($('imp-file').files[0]);
  $('imp-change').onclick = () => { if (!busy) $('imp-file').click(); };
  const zone = $('imp-drop');
  zone.ondragover = e => { e.preventDefault(); zone.classList.add('over'); };
  zone.ondragleave = () => zone.classList.remove('over');
  zone.ondrop = e => { e.preventDefault(); zone.classList.remove('over'); choose(e.dataTransfer.files[0]); };
  $('imp-all').onclick = () => { if (busy) return; const all = selected.every(Boolean); selected = selected.map(() => !all); updatePages(); loadFonts(); };
  $('imp-hidden').onchange = () => { if (busy) return; hidden = $('imp-hidden').checked; updatePages(); loadFonts(); };
  $('imp-as').onchange = () => { prefs.importAs = $('imp-as').value === 'images' ? 'images' : 'layers'; options(); footer(); savePrefs(); };
  $('imp-arrange').onchange = () => { prefs.arrange = $('imp-arrange').value === 'column' ? 'column' : 'row'; savePrefs(); };
  const pick = $('imp-system-pick');
  $('imp-system').onclick = () => { if (systems) systemList($('imp-system-list').hidden); };
  pick.onkeydown = e => { if (e.key === 'Escape' && !$('imp-system-list').hidden) { e.preventDefault(); e.stopPropagation(); systemList(false); $('imp-system').focus(); } };
  pick.addEventListener('focusout', e => { if (e.relatedTarget && !pick.contains(e.relatedTarget)) systemList(false); });
  document.addEventListener('mousedown', e => { if (!pick.contains(e.target)) systemList(false); });
  $('imp-run').onclick = run;
  show('choose');

  return {
    onMessage(msg) {
      if (msg.type === 'import-page-progress') { onProgress?.(msg); return; }
      const key = msg.type + ':' + (msg.requestId ?? ''), waiter = waiting.get(key) ?? waiting.get(msg.type + ':');
      if (msg.type === 'import-error') {
        for (const [k, w] of waiting) if (k.endsWith(':' + (msg.requestId ?? ''))) { waiting.delete(k); w.reject(new Error(msg.message)); }
        return;
      }
      if (!waiter) return;
      waiting.delete(waiting.has(key) ? key : msg.type + ':');
      waiter.resolve(msg);
    },
    opened() { if (doc && state === 'ready') loadSystems(); },
    get prefs() { return { importAs: prefs.importAs, arrange: prefs.arrange, designSystems: prefs.designSystems ?? undefined, replacements: prefs.replacements }; },
    applyPrefs(p) {
      if (busy) return;
      if (p.importAs === 'images' || p.importAs === 'layers') prefs.importAs = p.importAs;
      if (p.arrange === 'row' || p.arrange === 'column') prefs.arrange = p.arrange;
      // Older versions saved one choice as designSystem; it becomes the first pick.
      if (Array.isArray(p.designSystems)) prefs.designSystems = p.designSystems.filter(id => typeof id === 'string');
      else if (typeof p.designSystem === 'string') prefs.designSystems = p.designSystem === 'none' ? [] : [p.designSystem];
      if (systems) renderSystems();
      if (p.replacements && typeof p.replacements === 'object') prefs.replacements = { ...p.replacements };
      if (doc) options();
      footer();
    },
    get busy() { return busy; },
  };
}

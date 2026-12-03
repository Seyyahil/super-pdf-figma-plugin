// The Import PDF screens: choose a file, pick pages and options, import page
// by page, then show what happened. Figma's side builds the layers.
import { closePdf, openPdf, readPage, readPageImage, renderThumbnail } from './read.js';
import { createFontPicker } from './font-picker.js';

const $ = id => document.getElementById(id);
const size = n => n < 1_000_000 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / 1_000_000).toFixed(1)} MB`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listed = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const ICON = {
  ok: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warn: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><path d="M6.5 1.5l5.2 9.5H1.3z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M6.5 5v2.6M6.5 9.1v.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  info: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><circle cx="6.5" cy="6.5" r="5" stroke="currentColor" stroke-width="1.2"/><path d="M6.5 6v3.2M6.5 4v.1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  token: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><path d="M6.5 1.2l4.6 2.65v5.3L6.5 11.8 1.9 9.15v-5.3z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="6.5" cy="6.5" r="1.4" fill="currentColor"/></svg>',
  layout: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"><rect x="1.5" y="2.5" width="10" height="8" rx="2" stroke="currentColor" stroke-width="1.2"/><path d="M4 6.5h5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
  chevron: '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2.5 3.8L5 6.3l2.5-2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  spin: '<svg class="spinner" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><circle cx="6" cy="6" r="4.2" stroke="currentColor" stroke-width="1.4" stroke-dasharray="18 9"/></svg>',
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
  type3Text: 'Some text drawn with custom glyph shapes was left out.',
};

export function createImportUI({ post, setBusy, savePrefs }) {
  let pdf = null, file = null, selected = [], state = 'choose', job = 0, cancelled = false, busy = false, onProgress = null;
  let fontList = [], families = [], systems = null, prefs = { importAs: 'layers', arrange: 'row', designSystems: null, replacements: {} };
  const waiting = new Map(), picker = createFontPicker(() => families);
  const wait = (type, requestId) => new Promise((resolve, reject) => waiting.set(type + ':' + (requestId ?? ''), { resolve, reject }));

  function show(next) {
    state = next;
    $('imp-choose').hidden = !(next === 'choose' || next === 'error' || next === 'reading');
    $('imp-ready').hidden = next !== 'ready';
    $('imp-progress').hidden = next !== 'importing';
    $('imp-done').hidden = next !== 'done';
    footer();
  }
  function status(text, error = false) { $('imp-status').textContent = text; $('imp-status').classList.toggle('error', error); }
  function footer() {
    const run = $('imp-run'), count = selected.filter(Boolean).length;
    run.disabled = false;
    if (state === 'ready') {
      run.textContent = count ? `Import ${plural(count, 'page')}` : 'Import PDF';
      run.disabled = !count;
      const names = picked().map(id => id === 'file' ? 'this file' : systems.find(s => s.id === id).name);
      status(!count ? 'Select at least one page.' : prefs.importAs === 'images' ? `${plural(count, 'page')} ready to import as pictures.`
        : `${plural(count, 'page')} ready. Boxes with text will become auto-layout frames.${names.length ? ` Spacing, corners and border widths will use tokens from ${listed(names)}. Colors and text stay as in the PDF.` : ''}`);
    } else if (state === 'importing') { run.textContent = 'Cancel'; status('Importing. Keep this window open.'); }
    else if (state === 'done') { run.textContent = 'Import another PDF'; status('Done. The PDF file was not changed.'); }
    else if (state === 'reading') { run.textContent = 'Import PDF'; run.disabled = true; }
    else { run.textContent = 'Import PDF'; run.disabled = true; if (state === 'choose') status('Choose a PDF to import.'); }
  }
  function dropMessage(title, help, error) {
    $('imp-drop-title').textContent = title; $('imp-drop-title').classList.toggle('error-title', !!error);
    $('imp-drop-help').textContent = help; $('imp-drop-button').textContent = error ? 'Choose another PDF' : 'Choose PDF';
  }

  async function choose(chosen) {
    if (busy || !chosen) return;
    file = chosen; job++;
    const current = job;
    dropMessage(`Reading ${chosen.name}…`, '', false); show('reading'); status(`Reading ${chosen.name}…`);
    try {
      const bytes = new Uint8Array(await chosen.arrayBuffer());
      const previous = pdf;
      pdf = null; closePdf(previous?.doc);
      const opened = await openPdf(bytes);
      if (current !== job) { closePdf(opened.doc); return; }
      pdf = opened; selected = pdf.pages.map(() => true);
      $('imp-name').textContent = chosen.name;
      $('imp-meta').textContent = `${plural(pdf.pages.length, 'page')} · ${size(chosen.size)}`;
      renderThumbs(); show('ready'); loadFonts(); loadSystems();
    } catch (error) {
      if (current !== job) return;
      console.error('Super PDF could not open', chosen.name, error);
      const name = error?.name || '';
      const [title, help] = name === 'PasswordException' ? [`${chosen.name} is password-protected`, 'Remove the password in Preview or Acrobat, then choose the file again.']
        : name === 'InvalidPDFException' ? ['This file isn’t a PDF', 'Choose a .pdf file.'] : ['This PDF can’t be read', `Try exporting it again. Details: ${error?.message || error}`];
      dropMessage(title, help, true); show('error'); status(title + '.', true);
    }
  }
  function renderThumbs() {
    const grid = $('imp-thumbs'); grid.replaceChildren();
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      const doc = pdf?.doc, n = Number(entry.target.dataset.n);
      renderThumbnail(doc, n, 120).then(url => { if (pdf?.doc === doc) entry.target.querySelector('.sheet').insertAdjacentHTML('afterbegin', `<img alt="" src="${url}">`); }).catch(() => {});
    }), { root: grid });
    pdf.pages.forEach((page, i) => {
      const button = document.createElement('button');
      button.className = 'thumb'; button.dataset.n = page.n; button.setAttribute('aria-label', `Page ${page.n}`);
      button.innerHTML = `<span class="sheet">${CHECK}</span><span class="num">${page.n}</span>`;
      button.onclick = () => { if (busy) return; selected[i] = !selected[i]; updatePages(); loadFonts(); };
      grid.append(button); observer.observe(button);
    });
    updatePages();
  }
  function updatePages() {
    const count = selected.filter(Boolean).length;
    $('imp-count').textContent = `${count} of ${pdf.pages.length}`;
    $('imp-all').textContent = count === pdf.pages.length ? 'Select none' : 'Select all';
    [...$('imp-thumbs').children].forEach((b, i) => b.setAttribute('aria-pressed', String(!!selected[i])));
    footer();
  }
  async function loadFonts() {
    const names = new Set(), lists = await pdf.fonts;
    pdf.pages.forEach((_, i) => { if (selected[i]) lists[i]?.forEach(n => names.add(n)); });
    post({ type: 'import-fonts', names: [...names] });
    const reply = await wait('import-fonts');
    fontList = reply.fonts; families = reply.families;
    renderFonts();
  }
  function renderFonts() {
    picker.close();
    const box = $('imp-fonts'), missing = fontList.filter(f => !f.found);
    $('imp-missing').textContent = missing.length ? `${missing.length} missing` : '';
    $('imp-fonts-section').hidden = prefs.importAs === 'images' || !fontList.length;
    box.replaceChildren(...fontList.map(font => {
      const row = document.createElement('div'); row.className = 'font-row';
      if (font.found) row.innerHTML = `<span class="grow"></span><span class="ok">${ICON.ok}</span><span class="muted small">In Figma</span>`;
      else {
        const id = 'imp-replace-' + fontList.indexOf(font);
        row.innerHTML = `<span class="warn icon-slot">${ICON.warn}</span><span class="grow"></span><label class="muted small" for="${id}">Use</label><span class="font-pick"><input id="${id}">${ICON.chevron}</span>`;
        const input = row.querySelector('input'), saved = prefs.replacements[font.name];
        input.setAttribute('aria-label', `Use instead of ${font.name}`);
        picker.attach(input, families.includes(saved) ? saved : 'Inter', family => { prefs.replacements[font.name] = family; savePrefs(); });
      }
      row.querySelector('.grow').textContent = font.found ? `${font.found.family} ${font.found.style === 'Regular' ? '' : font.found.style}`.trim() : font.name;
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
    const images = prefs.importAs === 'images';
    $('imp-as').value = prefs.importAs; $('imp-arrange').value = prefs.arrange;
    $('imp-system-cell').hidden = images;
    if (images) systemList(false);
    $('imp-images-note').hidden = !images;
    $('imp-fonts-section').hidden = images || !fontList.length;
  }

  async function run() {
    if (state === 'importing') { cancelled = true; status('Stopping after this page…'); return; }
    if (state === 'done') { file = null; dropMessage('Drop a PDF here', 'or', false); $('imp-file').value = ''; show('choose'); return; }
    if (state !== 'ready' || busy) return;
    const pages = pdf.pages.filter((_, i) => selected[i]), current = ++job, requestId = current;
    busy = true; cancelled = false; setBusy(true);
    const images = prefs.importAs === 'images';
    $('imp-progress-name').textContent = file.name;
    $('imp-progress-meta').textContent = `${pages.length} of ${plural(pdf.pages.length, 'page')} · ${images ? 'Images' : 'Editable layers'} · ${prefs.arrange === 'column' ? 'In a column' : 'Side by side'}`;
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
      $('imp-progress-title').textContent = `Importing page ${Math.min(i + 1, pages.length)} of ${pages.length}`;
      step(i, phase);
      const rows = pages.map((p, k) => k < i ? `<div class="page-row"><span class="ok icon-slot">${ICON.ok}</span><span class="grow">Page ${p.n}</span><span class="muted small">Done</span></div>`
        : k === i ? `<div class="page-row"><span class="icon-slot" style="color:var(--blue)">${ICON.spin}</span><span class="grow" style="font-weight:600">Page ${p.n}</span><span class="muted small">In progress</span></div>` : '');
      const rest = pages.slice(i + 1);
      if (rest.length) rows.push(`<div class="page-row muted"><span class="icon-slot"></span><span class="grow">${rest.length === 1 ? `Page ${rest[0].n}` : `Pages ${rest[0].n}–${rest[rest.length - 1].n}`}</span><span class="small">Waiting</span></div>`);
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
        progress(i, 'Reading page');
        const page = images ? await readPageImage(pdf.doc, pages[i].n) : await readPage(pdf.doc, pages[i].n);
        step(i, images ? 'Placing picture' : PHASES.layers, SHARE.reading[1]);
        post({ type: 'import-page', requestId, index: i, n: pages[i].n, page });
        await wait('import-page-done', requestId);
        done.push(pages[i].n);
      }
      step(done.length, 'Finishing');
      post({ type: 'import-finish', requestId });
      const summary = await wait('import-done', requestId);
      finished(summary);
    } catch (error) {
      post({ type: 'import-finish', requestId });
      try { finished(await wait('import-done', requestId), error.message); } catch { show('ready'); status(error.message, true); }
    } finally { busy = false; onProgress = null; bar.classList.remove('busy'); setBusy(false); }
  }
  function finished(summary, error) {
    $('imp-done-title').textContent = summary.pages ? `${plural(summary.pages, 'page')} imported` : 'No pages imported';
    $('imp-done-text').textContent = summary.pages ? `From ${file.name}. The pages sit beside your view and are selected. Each page is a frame named after its page number, with its layers inside.` : '';
    const notes = [];
    const note = (icon, cls, html) => notes.push(`<div><span class="icon-slot ${cls}" style="margin-top:2px">${icon}</span><div class="grow">${html}</div></div>`);
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    if (summary.system) {
      const s = summary, name = esc(s.system.name), them = (n, one, many) => n === 1 ? one : many;
      const line = s.numbers ? `${them(s.numbers, '1 spacing, radius or border width value uses', `${s.numbers} spacing, radius and border width values use`)} tokens from ${name}.` : `Nothing could use tokens from ${name}.`;
      const modes = (s.system.modes ?? []).map(esc);
      const more = modes.length ? `Uses ${listed(modes)} ${modes.length === 1 ? 'mode, which fits' : 'modes, which fit'} this PDF best.` : '';
      note(ICON.token, 'ok', `<div>${line}</div>${more ? `<div class="muted" style="margin-top:2px">${more}</div>` : ''}`);
      const kept = [['spacing', 'spacing', n => them(n, 'padding or gap', 'paddings and gaps')], ['radius', 'corner radius', n => them(n, 'corner radius', 'corner radii')], ['border', 'border width', n => them(n, 'border width', 'border widths')]];
      for (const [key, what, noun] of kept) if (s.kept?.[key]) note(ICON.info, 'muted', `No ${what} tokens in ${name}, so ${s.kept[key]} ${noun(s.kept[key])} kept ${them(s.kept[key], 'its value', 'their values')}.`);
    }
    if (summary.frames) note(ICON.layout, 'ok', summary.frames === 1 ? '1 box became an auto-layout frame.' : `${summary.frames} boxes became auto-layout frames.`);
    for (const { from, to } of summary.replaced) note(ICON.warn, 'warn', `${esc(from)} now uses ${esc(to)}, so line breaks may differ.`);
    for (const [key, count] of Object.entries(summary.warnings || {})) if (count && WARNINGS[key]) note(ICON.info, 'muted', WARNINGS[key]);
    if (cancelled) note(ICON.info, 'muted', 'Import was cancelled. The pages above are on the canvas.');
    if (error) note(ICON.warn, 'error', esc(error));
    $('imp-notes').innerHTML = notes.join('');
    show('done');
  }

  $('imp-file').onchange = () => choose($('imp-file').files[0]);
  $('imp-change').onclick = () => { if (!busy) $('imp-file').click(); };
  const drop = $('imp-drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); choose(e.dataTransfer.files[0]); };
  $('imp-all').onclick = () => { if (busy) return; const all = selected.every(Boolean); selected = selected.map(() => !all); updatePages(); loadFonts(); };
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
    opened() { if (pdf && state === 'ready') loadSystems(); },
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
      options(); footer();
    },
    get busy() { return busy; },
  };
}

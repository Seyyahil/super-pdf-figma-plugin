// The "Use" box for a missing font: a text box that opens a list of every font
// in Figma. Opening shows the whole list with the current font in view;
// typing narrows it, best matches first.

const TICK = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const compact = s => s.toLowerCase().replace(/[\s_-]+/g, '');
const escape = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Names that start with the text first, then names with a word that starts with
// it, then names that contain it anywhere, so "inter" lists SignPainter last.
export function rankFonts(families, query) {
  const q = query.trim().toLowerCase(), qc = compact(q);
  if (!qc) return families;
  const starts = [], words = [], contains = [];
  for (const family of families) {
    const name = family.toLowerCase(), key = compact(family);
    if (name.startsWith(q) || key.startsWith(qc)) starts.push(family);
    else if (name.includes(' ' + q) || name.includes('-' + q)) words.push(family);
    else if (key.includes(qc)) contains.push(family);
  }
  return [...starts, ...words, ...contains];
}

export function createFontPicker(getFamilies) {
  const list = document.createElement('ul');
  list.id = 'font-picker'; list.className = 'font-list'; list.hidden = true;
  list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Fonts in Figma');
  document.body.append(list);
  let current = null, items = [], active = -1;

  function render(query) {
    items = rankFonts(getFamilies(), query);
    active = query.trim() ? (items.length ? 0 : -1) : items.indexOf(current.value);
    list.innerHTML = items.length
      ? items.map((family, i) => `<li role="option" id="font-option-${i}" data-i="${i}" aria-selected="false"${family === current.value ? ' class="current"' : ''}><span class="tick">${TICK}</span><span>${escape(family)}</span></li>`).join('')
      : `<li class="empty" role="option" aria-disabled="true">No fonts match “${escape(query.trim())}”</li>`;
    place(); mark(); reveal(true);
  }
  // Below the box when the list fits there, otherwise above it.
  function place() {
    const box = current.input.getBoundingClientRect(), gap = 4, margin = 8;
    const below = innerHeight - box.bottom - gap - margin, above = box.top - gap - margin;
    const wanted = Math.min(list.scrollHeight, 264), down = below >= wanted || below >= above;
    const width = Math.min(Math.max(box.width, 240), innerWidth - margin * 2);
    list.style.maxHeight = Math.max(80, Math.min(264, down ? below : above)) + 'px';
    list.style.width = width + 'px';
    list.style.left = Math.max(margin, Math.min(box.right - width, innerWidth - width - margin)) + 'px';
    list.style.top = down ? box.bottom + gap + 'px' : 'auto';
    list.style.bottom = down ? 'auto' : innerHeight - box.top + gap + 'px';
  }
  function mark() {
    list.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    const option = active >= 0 ? list.children[active] : null;
    option?.setAttribute('aria-selected', 'true');
    if (option) current.input.setAttribute('aria-activedescendant', option.id);
    else current.input.removeAttribute('aria-activedescendant');
  }
  function reveal(center) {
    const option = active >= 0 ? list.children[active] : null;
    if (!option) { list.scrollTop = 0; return; }
    const top = option.offsetTop, bottom = top + option.offsetHeight;
    if (center) list.scrollTop = top - (list.clientHeight - option.offsetHeight) / 2;
    else if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }
  function open(entry, query = '') {
    if (current && current !== entry) close();
    current = entry; list.hidden = false;
    entry.input.setAttribute('aria-expanded', 'true');
    render(query);
  }
  function close() {
    if (!current) return;
    current.input.setAttribute('aria-expanded', 'false');
    current.input.removeAttribute('aria-activedescendant');
    list.hidden = true; list.replaceChildren();
    current = null; items = []; active = -1;
  }
  function choose(entry, family) {
    if (current === entry) close();
    entry.input.value = family;
    if (family !== entry.value) { entry.value = family; entry.onPick(family); }
  }
  function move(by) {
    if (!items.length) return;
    const from = active < 0 ? (by > 0 ? -1 : items.length) : active;
    active = Math.max(0, Math.min(items.length - 1, from + by));
    mark(); reveal(false);
  }
  // Leaving the box keeps an exact font name that was typed, otherwise the last choice.
  function settle(entry) {
    const typed = entry.input.value.trim().toLowerCase();
    choose(entry, getFamilies().find(f => f.toLowerCase() === typed) ?? entry.value);
  }

  list.addEventListener('mousedown', e => e.preventDefault()); // keeps the text box focused
  list.addEventListener('click', e => { const option = e.target.closest('li[data-i]'); if (option && current) choose(current, items[Number(option.dataset.i)]); });
  list.addEventListener('mousemove', e => { const option = e.target.closest('li[data-i]'); if (option && Number(option.dataset.i) !== active) { active = Number(option.dataset.i); mark(); } });
  addEventListener('resize', () => { if (current) place(); });
  document.addEventListener('scroll', e => { if (current && e.target !== list) place(); }, true);

  return {
    attach(input, value, onPick) {
      const entry = { input, value, onPick };
      input.value = value;
      for (const [name, v] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': list.id, autocomplete: 'off', spellcheck: 'false' })) input.setAttribute(name, v);
      const openAll = () => { open(entry); input.select(); };
      input.addEventListener('click', () => { if (current !== entry) openAll(); });
      input.addEventListener('input', () => current === entry ? render(input.value) : open(entry, input.value));
      input.addEventListener('blur', () => settle(entry));
      input.addEventListener('keydown', e => {
        const isOpen = current === entry;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (isOpen) move(e.key === 'ArrowDown' ? 1 : -1); else openAll(); }
        else if ((e.key === 'PageDown' || e.key === 'PageUp') && isOpen) { e.preventDefault(); move(e.key === 'PageDown' ? 8 : -8); }
        else if (e.key === 'Enter') { e.preventDefault(); if (!isOpen) openAll(); else if (active >= 0) choose(entry, items[active]); }
        else if (e.key === 'Escape' && isOpen) { e.preventDefault(); e.stopPropagation(); close(); input.value = entry.value; input.select(); }
      });
    },
    close,
  };
}

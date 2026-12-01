// ===== Blocks and macros for the editable Preview =====
// block grip + menu, selecting and deleting any block, drag to reorder, "/" menu, Status and Expand macros, full-width toggle

// ---------- the grip (⋮⋮), selection and the block menu ----------
blkHandle = el('button', 'blkhandle hidden', '⋮⋮');
blkHandle.type = 'button'; blkHandle.title = 'Click for options. Drag to move this block.'; blkHandle.setAttribute('contenteditable', 'false'); blkHandle.draggable = true;
dropLine = el('div', 'dropline hidden'); dropLine.setAttribute('contenteditable', 'false');
let hoverBlk = null;
const selBlocks = new Set();
function placeHandle(b) { blkHandle.style.top = b.offsetTop + 4 + 'px'; blkHandle.style.left = Math.max(2, b.offsetLeft - 28) + 'px'; blkHandle.classList.remove('hidden'); }
function clearBlockSel() { selBlocks.forEach((b) => b.classList.remove('blksel')); selBlocks.clear(); }
function selectBlock(b, additive) {
  if (!additive) { const had = selBlocks.has(b) && selBlocks.size === 1; clearBlockSel(); if (had) return; }
  if (selBlocks.has(b)) { selBlocks.delete(b); b.classList.remove('blksel'); } else { selBlocks.add(b); b.classList.add('blksel'); }
}
renderHooks.push(() => selBlocks.clear());

previewEl.addEventListener('mousemove', (e) => {
  if (!ed || e.target === blkHandle || dragSet) return;
  const b = e.target.closest && e.target.closest('.blk');
  if (b && b.dataset.i !== 'new' && !b.classList.contains('expand-end') && !b.classList.contains('xhide')) { hoverBlk = b; placeHandle(b); }
});
previewEl.addEventListener('mouseleave', () => { if (ctx.classList.contains('hidden') && !dragSet) blkHandle.classList.add('hidden'); });
blkHandle.addEventListener('click', (e) => {
  if (!hoverBlk || !ed) return;
  selectBlock(hoverBlk, e.metaKey || e.ctrlKey);
  const r = blkHandle.getBoundingClientRect();
  openBlockMenu(hoverBlk, r.right + 6, r.top);
});
// click a read-only block (divider, HTML, expand header) to select it
previewEl.addEventListener('click', (e) => {
  if (!ed) return;
  const b = e.target.closest && e.target.closest('.blk.static:not(.expand-end), .blk.expand-head');
  if (!b || e.target.closest('.xtitle, .xtoggle')) return;
  selectBlock(b, e.metaKey || e.ctrlKey);
});
previewEl.addEventListener('mousedown', (e) => {
  if (!ed || e.target === blkHandle) return;
  const b = e.target.closest && e.target.closest('.blk');
  if (!(e.metaKey || e.ctrlKey) && !(b && selBlocks.has(b))) clearBlockSel();
});
// Delete / Backspace removes the selected blocks (when you are not typing in one)
document.addEventListener('keydown', (e) => {
  if (!ed || !selBlocks.size) return;
  if (e.key === 'Escape') { clearBlockSel(); return; }
  if (e.key !== 'Delete' && e.key !== 'Backspace') return;
  const a = document.activeElement;
  if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
  e.preventDefault(); opDeleteMany([...selBlocks]);
});

function openBlockMenu(blk, x, y) {
  if (!ed || !blk) return;
  const i = partIndex(blk), p = ed.parts[i]; if (!p) return;
  const many = selBlocks.size > 1 && selBlocks.has(blk);
  if (many) return showMenu(x, y, [[`Delete ${selBlocks.size} blocks`, '', () => opDeleteMany([...selBlocks]), false, true], 'sep', ['Clear selection', null, () => clearBlockSel()]]);
  const kind = classify(p), type = p.type, convertible = !kind && ['paragraph', 'heading', 'list', 'blockquote', 'code'].includes(type);
  const items = [
    ['Delete ' + nameOf(i) + (kind === 'expand-open' ? ' and its content' : ''), '', () => opDelete(blk), false, true],
  ];
  if (kind === 'expand-open') items.push(['Remove expand, keep content', null, () => opUnwrap(blk)]);
  items.push(['Move up', null, () => opMove(blk, -1)], ['Move down', null, () => opMove(blk, 1)], ['Duplicate', null, () => opDuplicate(blk)], 'sep');
  if (convertible) items.push({ head: 'Turn into' },
    ['Paragraph', null, () => opConvert(blk, 'paragraph')], ['Heading 1', null, () => opConvert(blk, 'h1')], ['Heading 2', null, () => opConvert(blk, 'h2')], ['Heading 3', null, () => opConvert(blk, 'h3')],
    ['Bulleted list', null, () => opConvert(blk, 'bullet')], ['Numbered list', null, () => opConvert(blk, 'number')], ['Task list', null, () => opConvert(blk, 'task')],
    ['Quote', null, () => opConvert(blk, 'quote')], ['Code block', null, () => opConvert(blk, 'code')], 'sep');
  items.push({ head: 'Add below' },
    ['Paragraph', null, () => opInsert(blk, 'paragraph')], ['Heading', null, () => opInsert(blk, 'heading')], ['Task list', null, () => opInsert(blk, 'task')], ['Table', null, () => opInsert(blk, 'table')],
    ['Expand', null, () => opInsert(blk, 'expand')], ['Code block', null, () => opInsert(blk, 'code')], ['Divider', null, () => opInsert(blk, 'divider')]);
  showMenu(x, y, items);
}

// ---------- drag a block (or a selection) to a new place ----------
let dragSet = null;
const relY = (r) => { const p = previewEl.getBoundingClientRect(); return { top: r.top - p.top + previewEl.scrollTop, bottom: r.bottom - p.top + previewEl.scrollTop, left: r.left - p.left + previewEl.scrollLeft, width: r.width }; };
blkHandle.addEventListener('dragstart', (e) => {
  if (!hoverBlk || !ed) { e.preventDefault(); return; }
  dragSet = selBlocks.has(hoverBlk) && selBlocks.size > 1 ? [...selBlocks] : [hoverBlk];
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'second-brain-block');
  try { e.dataTransfer.setDragImage(hoverBlk, 18, 12); } catch {}
  dragSet.forEach((b) => b.classList.add('dragging')); closeCtx();
});
function dropTarget(y) {
  const vis = ed.blocks.filter((b) => !b.classList.contains('xhide'));
  for (const b of vis) { const r = b.getBoundingClientRect(); if (y < r.top + r.height / 2) return { blk: b, before: true }; }
  return { blk: vis[vis.length - 1], before: false };
}
function endDrag() { if (dragSet) dragSet.forEach((b) => b.classList.remove('dragging')); dragSet = null; dropLine.classList.add('hidden'); }
blkHandle.addEventListener('dragend', endDrag);
previewEl.addEventListener('dragover', (e) => {
  if (!dragSet || !ed) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  const pr = previewEl.getBoundingClientRect();
  if (e.clientY < pr.top + 40) previewEl.scrollTop -= 14; else if (e.clientY > pr.bottom - 40) previewEl.scrollTop += 14;
  const t = dropTarget(e.clientY); if (!t.blk) return;
  const r = relY(t.blk.getBoundingClientRect());
  Object.assign(dropLine.style, { top: (t.before ? r.top - 2 : r.bottom - 1) + 'px', left: r.left + 'px', width: r.width + 'px' });
  dropLine.classList.remove('hidden');
});
previewEl.addEventListener('drop', (e) => {
  if (!dragSet || !ed) return;
  e.preventDefault();
  const t = dropTarget(e.clientY), moving = dragSet; endDrag();
  if (t.blk) moveBlocksTo(moving, t);
});
function moveBlocksTo(blocks, target) {
  const all = blocks.filter((b) => b.dataset.i !== 'new').map(partIndex).sort((a, b) => a - b).map((i) => unitRange(i));
  const ranges = all.filter((r, k) => !all.some((o, j) => j !== k && o[0] <= r[0] && o[1] >= r[1] && (o[0] < r[0] || o[1] > r[1])));
  const ti = partIndex(target.blk), pos = target.before ? ti : simpleRange(ti)[1];
  if (!ranges.length || ranges.some(([s, e]) => pos > s && pos < e)) return; // can't drop a block inside itself
  structural('', () => {
    const chunks = [];
    for (const [s, e] of [...ranges].reverse()) chunks.unshift(ed.parts.splice(s, e - s));
    const gone = ranges.filter(([s, e]) => e <= pos).reduce((n, [s, e]) => n + (e - s), 0);
    ed.parts.splice(pos - gone, 0, ...chunks.flat());
  }, null);
}

// ---------- Expand macro (Confluence-style accordion) ----------
previewEl.addEventListener('click', (e) => {
  const tg = e.target.closest && e.target.closest('.xtoggle'); if (!tg || !ed) return;
  const head = tg.closest('.blk'), ord = Number(head.dataset.ord), folded = !head.classList.contains('collapsed');
  head.classList.toggle('collapsed', folded); tg.textContent = folded ? '▸' : '▾';
  folded ? collapsedHeads.add(ord) : collapsedHeads.delete(ord);
  // unfolding must not reveal content of an inner expand that is still folded
  ed.blocks.filter((b) => b.classList.contains('expand-head')).forEach((h) => h._members.forEach((m) => m.classList.remove('xhide')));
  ed.blocks.filter((b) => b.classList.contains('expand-head') && b.classList.contains('collapsed')).forEach((h) => h._members.forEach((m) => m.classList.add('xhide')));
});
previewEl.addEventListener('keydown', (e) => {
  const t = e.target.closest && e.target.closest('.xtitle'); if (!t || e.key !== 'Enter') return;
  e.preventDefault(); // the title is one line: Enter goes on to the first block inside
  const head = t.closest('.blk'), nxt = ed.blocks[ed.blocks.indexOf(head) + 1];
  if (nxt && nxt.isContentEditable) { nxt.focus(); caretIn(nxt); }
});

// ---------- Status macro (Confluence-style lozenge) ----------
const STATUS_NAMES = { grey: 'Grey', purple: 'Purple', blue: 'Blue', red: 'Red', yellow: 'Yellow', green: 'Green' };
function makeStatus(text = 'STATUS', color = 'grey', subtle = false) {
  const s = document.createElement('span'); s.className = 'status' + (subtle ? ' subtle' : ''); s.dataset.status = color; if (subtle) s.dataset.subtle = '1';
  s.setAttribute('contenteditable', 'false'); s.textContent = text; return s;
}
const statusPop = el('div', 'statuspop hidden'); statusPop.setAttribute('contenteditable', 'false');
const spText = document.createElement('input'); spText.placeholder = 'Status text'; spText.maxLength = 30; spText.spellcheck = false;
const spColors = el('div', 'spcolors');
for (const c of Object.keys(STATUS_NAMES)) { const b = el('button', 'spdot'); b.type = 'button'; b.dataset.c = c; b.title = STATUS_NAMES[c]; b.append(makeStatus('', c)); spColors.append(b); }
const spSub = document.createElement('input'); spSub.type = 'checkbox';
const spSubL = el('label', 'spsub'); spSubL.append(spSub, document.createTextNode(' Subtle'));
const spRemove = el('button', 'sprm', 'Remove'); spRemove.type = 'button';
statusPop.append(spText, spColors, spSubL, spRemove); document.body.append(statusPop);
let spChip = null;
function chipChanged() { const blk = spChip && spChip.closest('.blk'); if (blk) blk.dispatchEvent(new Event('input', { bubbles: true })); }
function openStatusPop(chip, focusText) {
  spChip = chip;
  spText.value = chip.textContent === 'STATUS' && focusText ? '' : chip.textContent;
  spSub.checked = chip.classList.contains('subtle');
  spColors.querySelectorAll('.spdot').forEach((d) => d.classList.toggle('on', d.dataset.c === chip.dataset.status));
  statusPop.classList.remove('hidden');
  const r = chip.getBoundingClientRect();
  statusPop.style.left = Math.max(8, Math.min(r.left, innerWidth - statusPop.offsetWidth - 8)) + 'px';
  statusPop.style.top = Math.min(r.bottom + 6, innerHeight - statusPop.offsetHeight - 8) + 'px';
  spText.focus(); spText.select();
}
function closeStatusPop() { if (statusPop.classList.contains('hidden')) return; statusPop.classList.add('hidden'); if (spChip && !spChip.textContent.trim()) { spChip.textContent = 'STATUS'; chipChanged(); } spChip = null; }
spText.addEventListener('input', () => { if (spChip) { spChip.textContent = spText.value; chipChanged(); } });
spText.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); const c = spChip; closeStatusPop(); if (c && c.isConnected) { const b = c.closest('.blk'); b && b.focus(); const r = document.createRange(), nx = c.nextSibling; if (nx && nx.nodeType === 3 && /^[\s\u00a0]/.test(nx.textContent)) r.setStart(nx, 1); else r.setStartAfter(c); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } } });
spColors.addEventListener('click', (e) => { const d = e.target.closest('.spdot'); if (!d || !spChip) return; spChip.dataset.status = d.dataset.c; spColors.querySelectorAll('.spdot').forEach((x) => x.classList.toggle('on', x === d)); chipChanged(); });
spSub.addEventListener('change', () => { if (!spChip) return; spChip.classList.toggle('subtle', spSub.checked); spSub.checked ? spChip.dataset.subtle = '1' : spChip.removeAttribute('data-subtle'); chipChanged(); });
spRemove.addEventListener('click', () => { const c = spChip; spChip = null; statusPop.classList.add('hidden'); if (c) { const b = c.closest('.blk'); c.remove(); b && b.dispatchEvent(new Event('input', { bubbles: true })); } });
document.addEventListener('mousedown', (e) => { if (!statusPop.classList.contains('hidden') && !statusPop.contains(e.target) && !(e.target.closest && e.target.closest('.status'))) closeStatusPop(); }, true);
previewEl.addEventListener('click', (e) => { const chip = e.target.closest && e.target.closest('.status'); if (chip && ed) { e.preventDefault(); openStatusPop(chip); } });

// ---------- the "/" menu ----------
const SLASH_ITEMS = [
  { id: 'text', label: 'Text', hint: 'Plain paragraph', icon: '¶', kw: 'paragraph plain' },
  { id: 'h1', label: 'Heading 1', hint: 'Large section heading', icon: 'H1', kw: 'h1 title header' },
  { id: 'h2', label: 'Heading 2', hint: 'Medium heading', icon: 'H2', kw: 'h2 subtitle header' },
  { id: 'h3', label: 'Heading 3', hint: 'Small heading', icon: 'H3', kw: 'h3 header' },
  { id: 'bullet', label: 'Bulleted list', hint: 'Simple list of items', icon: '•', kw: 'ul unordered' },
  { id: 'number', label: 'Numbered list', hint: 'Items in order', icon: '1.', kw: 'ol ordered' },
  { id: 'task', label: 'Task list', hint: 'Action items with checkboxes', icon: '☑', kw: 'todo action checkbox' },
  { id: 'quote', label: 'Quote', hint: 'Call out a quotation', icon: '❝', kw: 'blockquote' },
  { id: 'code', label: 'Code block', hint: 'Monospaced code', icon: '</>', kw: 'snippet' },
  { id: 'divider', label: 'Divider', hint: 'A horizontal line', icon: '―', kw: 'hr line rule separator' },
  { id: 'table', label: 'Table', hint: 'Rows and columns', icon: '▦', kw: 'grid' },
  { id: 'expand', label: 'Expand', hint: 'Collapsible section (accordion)', icon: '▸', kw: 'accordion collapse details toggle' },
  { id: 'status', label: 'Status', hint: 'Coloured status lozenge', icon: '●', kw: 'lozenge label badge macro' },
  { id: 'file', label: 'Link to a file', hint: 'Refer to another note by its ID', icon: '[[ ]]', kw: 'reference id note mention' },
  { id: 'link', label: 'Link', hint: 'A web address', icon: '↗', kw: 'url hyperlink web' },
];
const CELL_OK = ['bullet', 'number', 'task', 'quote', 'expand', 'status', 'file', 'link']; // what makes sense inside a table cell
const slashMenu = el('div', 'slashmenu hidden'); slashMenu.setAttribute('contenteditable', 'false'); document.body.append(slashMenu);
let slash = null; // { node, start, shown, on }
function slashQuery() {
  const s = getSelection();
  if (!slash || !s.rangeCount || s.anchorNode !== slash.node || s.anchorOffset <= slash.start) return null;
  const t = slash.node.textContent;
  if (t[slash.start] !== '/') return null;
  const q = t.slice(slash.start + 1, s.anchorOffset);
  return /\n/.test(q) || q.length > 24 ? null : q;
}
function drawSlash() {
  const q = slashQuery();
  if (q === null) return closeSlash();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const inCell = !!(slash.node.parentElement && slash.node.parentElement.closest('td,th'));
  slash.shown = SLASH_ITEMS.filter((it) => (!inCell || CELL_OK.includes(it.id)) && terms.every((t) => (it.label + ' ' + it.kw).toLowerCase().includes(t)));
  if (!slash.shown.length) { if (q.length > 6) return closeSlash(); slashMenu.replaceChildren(el('div', 'slnone', 'No match')); }
  else {
    slash.on = Math.min(slash.on, slash.shown.length - 1);
    slashMenu.replaceChildren(...slash.shown.map((it, k) => {
      const row = el('div', 'slrow' + (k === slash.on ? ' on' : '')); row.append(el('b', '', it.icon), el('span', 'sltxt', it.label), el('small', '', it.hint));
      row.onmousedown = (e) => { e.preventDefault(); runSlash(it); };
      row.onmouseenter = () => { slash.on = k; [...slashMenu.children].forEach((c, j) => c.classList.toggle('on', j === k)); };
      return row;
    }));
  }
  const s = getSelection(), rg = s.getRangeAt(0).cloneRange(); rg.collapse(true);
  const r = (rg.getClientRects()[0]) || slash.node.parentElement.getBoundingClientRect();
  slashMenu.classList.remove('hidden');
  slashMenu.style.left = Math.max(8, Math.min(r.left, innerWidth - slashMenu.offsetWidth - 8)) + 'px';
  const below = r.bottom + 6, h = slashMenu.offsetHeight;
  slashMenu.style.top = (below + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : below) + 'px';
  slashMenu.querySelector('.slrow.on') && slashMenu.querySelector('.slrow.on').scrollIntoView({ block: 'nearest' });
}
function closeSlash() { slash = null; slashMenu.classList.add('hidden'); }
previewEl.addEventListener('input', (e) => {
  if (!ed) return;
  if (!slash) {
    if (e.inputType !== 'insertText' || e.data !== '/') return;
    const blk = activeBlk(); if (!blk) return;
    const s = getSelection(), n = s.anchorNode;
    if (!n || n.nodeType !== 3) return;
    const o = s.anchorOffset, before = n.textContent[o - 2];
    if (o >= 2 && before && !/[\s ]/.test(before)) return; // only at the start of a line or after a space
    slash = { node: n, start: o - 1, shown: [], on: 0 };
  }
  drawSlash();
}, true);
previewEl.addEventListener('keydown', (e) => {
  if (!slash) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); if (slash.shown.length) { slash.on = (slash.on + (e.key === 'ArrowDown' ? 1 : slash.shown.length - 1)) % slash.shown.length; drawSlash(); } }
  else if (e.key === 'Enter' || e.key === 'Tab') { if (slash.shown.length) { e.preventDefault(); e.stopPropagation(); runSlash(slash.shown[slash.on]); } else closeSlash(); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSlash(); }
}, true);
previewEl.addEventListener('focusout', (e) => { if (slash && !slashMenu.contains(e.relatedTarget)) setTimeout(() => { if (slash && !getSelection().anchorNode) closeSlash(); }, 0); });
document.addEventListener('mousedown', (e) => { if (slash && !slashMenu.contains(e.target)) closeSlash(); }, true);
addEventListener('resize', closeSlash);

TEMPLATES.h1 = '# Heading'; TEMPLATES.h2 = '## Heading'; TEMPLATES.h3 = '### Heading'; TEMPLATES.number = '1. Item';
TEMPLATES.expand = '<details>\n<summary>Expand</summary>\n\nContent\n\n</details>';

async function runSlash(item) {
  const s = getSelection(), node = slash.node, start = slash.start, end = s.anchorOffset;
  const blk = node.parentElement.closest('.blk');
  const rg = document.createRange(); rg.setStart(node, start); rg.setEnd(node, Math.max(end, start + 1)); rg.deleteContents();
  closeSlash();
  const caret = getSelection().getRangeAt(0).cloneRange();
  const fire = () => blk.dispatchEvent(new Event('input', { bubbles: true }));
  const cellEl = node.parentElement && node.parentElement.closest('td,th');
  if (cellEl && ['bullet', 'number', 'task', 'quote', 'expand'].includes(item.id)) { blk.focus(); getSelection().removeAllRanges(); getSelection().addRange(caret); return cellInsertCmd(item.id); }
  const empty = !blk.querySelector('li,table,pre,img,hr,.status,a') && blk.textContent.replace(/ /g, '').trim() === '' ;
  const dom = { text: () => document.execCommand('formatBlock', false, 'p'), h1: () => document.execCommand('formatBlock', false, 'h1'), h2: () => document.execCommand('formatBlock', false, 'h2'), h3: () => document.execCommand('formatBlock', false, 'h3'),
    bullet: () => document.execCommand('insertUnorderedList'), number: () => document.execCommand('insertOrderedList'), quote: () => document.execCommand('formatBlock', false, 'blockquote'),
    task: () => { document.execCommand('insertUnorderedList'); const li = selectionLi(); if (li) { ensureCheckbox(li); const r = document.createRange(); r.setStartAfter(li.querySelector('input')); r.collapse(true); const g = getSelection(); g.removeAllRanges(); g.addRange(r); } } };
  const model = { code: 'code', divider: 'divider', table: 'table', expand: 'expand' };
  if (item.id === 'status') {
    const chip = makeStatus('STATUS', 'grey'); caret.insertNode(chip);
    const sp = document.createTextNode(' '); chip.after(sp);
    const r = document.createRange(); r.setStartAfter(sp); r.collapse(true); const g = getSelection(); g.removeAllRanges(); g.addRange(r);
    fire(); openStatusPop(chip, true); return;
  }
  if (item.id === 'file') { blk.focus(); const g = getSelection(); g.removeAllRanges(); g.addRange(caret); return insertRefPreview(false); }
  if (item.id === 'link') {
    const url = await ask({ title: 'Insert link', help: 'Web address (https://…)', ok: 'Insert' });
    blk.focus(); const g = getSelection(); g.removeAllRanges(); g.addRange(caret);
    if (url) { const safe = escHtml(url).replace(/"/g, '&quot;'); document.execCommand('insertHTML', false, `<a href="${safe}">${escHtml(url)}</a>&nbsp;`); fire(); }
    return;
  }
  if (dom[item.id] && empty) { blk.focus(); emptyBlock(blk); dom[item.id](); fire(); return; }
  // everything else is a block of its own: it replaces an empty line, or goes below the one you are in
  const kind = model[item.id] || ({ text: 'paragraph', h1: 'h1', h2: 'h2', h3: 'h3', bullet: 'bullet', number: 'number', quote: 'quote', task: 'task' })[item.id];
  if (empty && blk.dataset.i !== 'new') {
    const i = partIndex(blk), ord = ordOf(blk);
    structural('', () => { const p = ed.parts[i]; p.raw = TEMPLATES[kind] + (p.tail ? p.tail : '\n\n'); p.tok = null; p.type = 'new'; }, { ordinal: ord, selectAll: kind !== 'table', end: false });
  } else opInsert(blk, kind);
}

// ---------- full width ----------
let wide = true; try { wide = localStorage.getItem('previewWide') !== '0'; } catch {}
const wideBtn = el('button', '', ''); wideBtn.type = 'button'; wideBtn.title = 'Switch between full width and a narrow reading column';
function applyWide() { previewEl.classList.toggle('narrow', !wide); wideBtn.textContent = wide ? '↔ Full width' : '↔ Narrow'; try { localStorage.setItem('previewWide', wide ? '1' : '0'); } catch {} requestAnimationFrame(() => { drawCellSel(); updateTblBar(); }); }
wideBtn.addEventListener('mousedown', (e) => e.preventDefault());
wideBtn.addEventListener('click', () => { wide = !wide; applyWide(); });
const fb = $('#fmtbar'); fb.insertBefore(wideBtn, fb.querySelector('.spacer'));
applyWide();

// ---------- lists, quotes and Expand inside a table cell ----------
// A Markdown (GFM) table cell is one line of text, so the table becomes an HTML table the moment a cell holds more than that.
function cellInsertCmd(kind) {
  const x = caretCell(); if (!x) return;
  const { blk, cell } = x;
  if (blk.dataset.kind !== 'htmltable') toHtmlTable(blk);
  blk.focus();
  if (!cell.textContent.trim() && !cell.querySelector('ul,ol,blockquote,details')) { cell.innerHTML = '<br>'; caretIn(cell); }
  if (kind === 'bullet') document.execCommand('insertUnorderedList');
  else if (kind === 'number') document.execCommand('insertOrderedList');
  else if (kind === 'quote') document.execCommand('formatBlock', false, 'blockquote');
  else if (kind === 'task') { document.execCommand('insertUnorderedList'); const li = selectionLi(); if (li) ensureCheckbox(li); }
  else if (kind === 'expand') {
    // built by hand (the browser's insertHTML drops <summary>): after the paragraph/list the caret is in, or at the caret
    const d = document.createElement('details'); d.setAttribute('open', '');
    const s = document.createElement('summary'); s.textContent = 'Expand';
    const p = document.createElement('p'); p.textContent = 'Content';
    d.append(s, p);
    const sel = getSelection(), n = sel.rangeCount ? sel.anchorNode : null;
    const host = n && (n.nodeType === 3 ? n.parentElement : n).closest('p,li,blockquote,details,td,th');
    if (host && host !== cell && host.closest('td,th') === cell && host.tagName !== 'DETAILS') host.after(d);
    else if (!cell.textContent.trim()) { cell.replaceChildren(d); }
    else cell.append(d);
    if (![...cell.childNodes].some((c) => c !== d && c.textContent.trim() === '' && c.nodeName === 'P') && d.nextSibling === null) { const tail = document.createElement('p'); tail.innerHTML = '<br>'; d.after(tail); }
    const r = document.createRange(); r.selectNodeContents(s); sel.removeAllRanges(); sel.addRange(r);
  }
  if (kind !== 'expand') { // keep typing at the end of what is already in the cell
    const sel = getSelection(), n = sel.anchorNode, host = n && (n.nodeType === 3 ? n.parentElement : n).closest('li,blockquote');
    if (host) { const r = document.createRange(); r.selectNodeContents(host); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
  }
  blk.dispatchEvent(new Event('input', { bubbles: true }));
  commitTable(blk);
}

// ===== Table tools for the editable Preview =====
// Plain Markdown tables (GFM) can hold rows and columns but not merged cells or custom sizes. The moment a table needs those it is
// stored as a standard HTML <table> in the note (every Markdown viewer shows it); "Simple table" turns it back when it can.

// ---------- HTML tables: load safely, save tidily ----------
const TBL_TAGS = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'CAPTION', 'COLGROUP', 'COL', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'CODE', 'A', 'SPAN', 'SUP', 'SUB', 'P', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'DETAILS', 'SUMMARY', 'INPUT']);
const TBL_ATTRS = { '*': ['colspan', 'rowspan', 'align', 'valign', 'title', 'style', 'width'], A: ['href'], SPAN: ['data-status', 'data-subtle'], DETAILS: ['open', 'data-sb-open'], INPUT: ['type', 'checked'] };
function sanitizeTableHtml(raw) {
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const table = doc.querySelector('table'); if (!table) return '';
  const clean = (n) => {
    for (const ch of [...n.childNodes]) {
      if (ch.nodeType === 8) { ch.remove(); continue; }
      if (ch.nodeType !== 1) continue;
      clean(ch);
      if (!TBL_TAGS.has(ch.tagName)) { ch.replaceWith(...ch.childNodes); continue; }
      const keep = new Set([...TBL_ATTRS['*'], ...(TBL_ATTRS[ch.tagName] || [])]);
      for (const a of [...ch.attributes]) if (!keep.has(a.name)) ch.removeAttribute(a.name);
      if (ch.tagName === 'A' && !/^(https?:|mailto:|#|\/|[\w.\-\/%]+$)/i.test(ch.getAttribute('href') || '')) ch.removeAttribute('href');
      const st = ch.getAttribute('style');
      if (st != null) { const ok = st.split(';').filter((s) => /^\s*(width|height|min-width|text-align)\s*:\s*[\d.]+(px|%|em)?\s*$|^\s*text-align\s*:\s*\w+\s*$/i.test(s)).join(';'); ok ? ch.setAttribute('style', ok) : ch.removeAttribute('style'); }
    }
  };
  clean(table);
  // only checkboxes may stay; Expand sections stay open while editing (their saved state is remembered)
  table.querySelectorAll('input').forEach((i) => { if (i.getAttribute('type') !== 'checkbox') i.remove(); });
  table.querySelectorAll('details').forEach((d) => { if (d.hasAttribute('open')) d.setAttribute('data-sb-open', '1'); d.setAttribute('open', ''); });
  table.querySelectorAll('span[data-status]').forEach((s) => { s.classList.add('status'); if (s.hasAttribute('data-subtle')) { s.classList.add('subtle'); s.setAttribute('data-subtle', '1'); } s.setAttribute('contenteditable', 'false'); });
  table.querySelectorAll('td,th').forEach((c) => { if (!c.childNodes.length) c.innerHTML = '<br>'; });
  return table.outerHTML;
}
function serializeHtmlTable(blk) {
  const t = blk.querySelector('table').cloneNode(true);
  t.querySelectorAll('[contenteditable],[spellcheck]').forEach((e) => { e.removeAttribute('contenteditable'); e.removeAttribute('spellcheck'); });
  t.querySelectorAll('a.ref').forEach((a) => a.replaceWith(document.createTextNode(`[[${a.getAttribute('data-ref')}]]`)));
  t.querySelectorAll('span.status').forEach((s) => { const c = s.getAttribute('data-status'), sub = s.getAttribute('data-subtle'); [...s.attributes].forEach((a) => s.removeAttribute(a.name)); s.setAttribute('data-status', c); if (sub) s.setAttribute('data-subtle', ''); });
  t.querySelectorAll('input[type=checkbox]').forEach((i) => { i.toggleAttribute('checked', i.checked); [...i.attributes].forEach((a) => { if (a.name !== 'type' && a.name !== 'checked') i.removeAttribute(a.name); }); });
  t.querySelectorAll('details').forEach((d) => { const keep = d.getAttribute('data-sb-open'); d.removeAttribute('data-sb-open'); keep ? d.setAttribute('open', '') : d.removeAttribute('open'); });
  t.querySelectorAll('td div, th div').forEach((d) => { const p = document.createElement('p'); p.innerHTML = d.innerHTML; d.replaceWith(p); });
  t.querySelectorAll('td p, th p').forEach((p) => { if (!p.textContent.trim() && !p.querySelector('img,input,span.status')) p.remove(); }); // empty paragraphs are only there to hold the caret
  t.querySelectorAll('td,th').forEach((c) => {
    let h = c.innerHTML.replace(/(<br\s*\/?>\s*)+$/i, '').replace(/\s*\n\s*/g, ' ');
    c.innerHTML = h.trim() === '' ? '' : h;
  });
  t.querySelectorAll('[class]').forEach((e) => { if (!e.classList.length || e.tagName !== 'SPAN') e.removeAttribute('class'); });
  [t, ...t.querySelectorAll('[style]')].forEach((e) => { const s = (e.getAttribute('style') || '').replace(/\s*:\s*/g, ':').replace(/\s*;\s*/g, ';').replace(/;$/, '').trim(); s ? e.setAttribute('style', s) : e.removeAttribute('style'); });
  const row = (tr) => `<tr${tr.getAttribute('style') ? ` style="${tr.getAttribute('style')}"` : ''}>${[...tr.children].map((c) => c.outerHTML.replace(/\n+/g, ' ')).join('')}</tr>`;
  const out = [`<table${t.getAttribute('style') ? ` style="${t.getAttribute('style')}"` : ''}>`];
  for (const ch of t.children) {
    const tag = ch.tagName.toLowerCase();
    if (tag === 'colgroup') out.push(`<colgroup>${[...ch.children].map((c) => c.outerHTML).join('')}</colgroup>`);
    else if (tag === 'caption') out.push(ch.outerHTML.replace(/\n+/g, ' '));
    else if (tag === 'tr') out.push(row(ch));
    else { out.push(`<${tag}>`); for (const tr of ch.children) out.push(row(tr)); out.push(`</${tag}>`); }
  }
  out.push('</table>');
  return out.join('\n');
}

// a Markdown table becomes an HTML table the moment it needs more than Markdown can say
function toHtmlTable(blk) {
  if (blk.dataset.kind === 'htmltable') return;
  blk.dataset.kind = 'htmltable'; blk.dataset.orig = ''; // force the next commit to write HTML
}
function commitTable(blk) { blk.dispatchEvent(new Event('input', { bubbles: true })); commitBlock(blk); drawCellSel(); updateTblBar(); }

// ---------- the grid: every logical row/column position -> the cell that covers it ----------
function gridOf(table) {
  const grid = [], cells = [], nrows = table.rows.length;
  [...table.rows].forEach((tr, r) => {
    grid[r] = grid[r] || [];
    let c = 0;
    for (const cell of tr.cells) {
      while (grid[r][c]) c++;
      const rs = Math.min(Math.max(1, cell.rowSpan || 1), nrows - r), cs = Math.max(1, cell.colSpan || 1);
      const info = { cell, r, c, rs, cs };
      cells.push(info);
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) (grid[r + i] = grid[r + i] || [])[c + j] = info;
      c += cs;
    }
  });
  return { grid, cells, nrows, ncols: Math.max(0, ...grid.map((g) => g.length)), info: (cell) => cells.find((x) => x.cell === cell) };
}
const cellTag = (tr) => (tr && tr.parentNode && tr.parentNode.tagName === 'THEAD' ? 'th' : 'td');
const blankCell = (tag, like) => { const c = document.createElement(tag); if (like && like.getAttribute('align')) c.setAttribute('align', like.getAttribute('align')); c.innerHTML = '<br>'; return c; };
const headRows = (table) => (table.tHead ? table.tHead.rows.length : 0);

function insertRow(table, at) {
  const G = gridOf(table), tr = document.createElement('tr'), crossed = new Set();
  const ref = table.rows[at];
  const tag = ref ? cellTag(ref) : 'td';
  for (let c = 0; c < G.ncols; c++) {
    const above = at > 0 && G.grid[at - 1] ? G.grid[at - 1][c] : null, below = G.grid[at] ? G.grid[at][c] : null;
    if (above && below && above === below) { if (!crossed.has(above)) { crossed.add(above); above.cell.rowSpan = above.rs + 1; } continue; }
    const like = (below && below.r === at ? below.cell : null) || (above ? above.cell : null);
    tr.append(blankCell(tag, like));
  }
  if (ref) ref.parentNode.insertBefore(tr, ref);
  else (table.tBodies[table.tBodies.length - 1] || table.appendChild(document.createElement('tbody'))).appendChild(tr);
  return tr;
}
function deleteRow(table, r) {
  const G = gridOf(table), tr = table.rows[r], next = table.rows[r + 1];
  for (const x of G.cells) if (x.r < r && x.r + x.rs > r) x.cell.rowSpan = x.rs - 1 || 1;
  const nextCells = G.cells.filter((y) => y.r === r + 1).sort((a, b) => a.c - b.c);
  for (const x of G.cells.filter((y) => y.r === r && y.rs > 1)) {
    x.cell.rowSpan = x.rs - 1;
    const before = nextCells.find((y) => y.c > x.c);
    if (next) next.insertBefore(x.cell, before ? before.cell : null);
  }
  tr.remove();
  for (const s of [table.tBodies[0]]) if (s && !s.rows.length && table.tBodies.length > 1) s.remove();
}
function insertCol(table, at) {
  const G = gridOf(table), done = new Set();
  [...table.rows].forEach((tr, r) => {
    const left = at > 0 ? G.grid[r][at - 1] : null, right = G.grid[r][at];
    if (left && right && left === right) { if (!done.has(left)) { done.add(left); left.cell.colSpan = left.cs + 1; } return; }
    const like = (left && left.r === r ? left.cell : null) || (right && right.r === r ? right.cell : null) || (left ? left.cell : null);
    const own = G.cells.filter((x) => x.r === r).sort((a, b) => a.c - b.c), ref = own.find((x) => x.c >= at);
    tr.insertBefore(blankCell(cellTag(tr), like), ref ? ref.cell : null);
  });
  const cg = table.querySelector('colgroup'); if (cg) cg.insertBefore(document.createElement('col'), cg.children[at] || null);
}
function deleteCol(table, c) {
  const G = gridOf(table);
  for (const x of G.cells) if (x.c <= c && c < x.c + x.cs) { if (x.cs > 1) x.cell.colSpan = x.cs - 1; else x.cell.remove(); }
  const col = table.querySelectorAll('colgroup > col')[c]; if (col) col.remove();
}
// grow a corner-to-corner selection until it only contains whole cells
function rectOf(table, a, b) {
  const G = gridOf(table), A = G.info(a), B = G.info(b); if (!A || !B) return null;
  let r1 = Math.min(A.r, B.r), c1 = Math.min(A.c, B.c), r2 = Math.max(A.r + A.rs - 1, B.r + B.rs - 1), c2 = Math.max(A.c + A.cs - 1, B.c + B.cs - 1), grew = true;
  while (grew) {
    grew = false;
    for (const x of G.cells) {
      const hit = x.r <= r2 && x.r + x.rs - 1 >= r1 && x.c <= c2 && x.c + x.cs - 1 >= c1;
      if (hit && (x.r < r1 || x.c < c1 || x.r + x.rs - 1 > r2 || x.c + x.cs - 1 > c2)) { r1 = Math.min(r1, x.r); c1 = Math.min(c1, x.c); r2 = Math.max(r2, x.r + x.rs - 1); c2 = Math.max(c2, x.c + x.cs - 1); grew = true; }
    }
  }
  return { r1, c1, r2, c2, G };
}
function mergeRect(table, R) {
  const { r1, c1, r2, c2, G } = R;
  const inside = G.cells.filter((x) => x.r >= r1 && x.r + x.rs - 1 <= r2 && x.c >= c1 && x.c + x.cs - 1 <= c2);
  const first = G.grid[r1][c1];
  const texts = inside.filter((x) => x !== first && x.cell.textContent.trim()).map((x) => x.cell.innerHTML.replace(/(<br\s*\/?>\s*)+$/i, ''));
  if (texts.length) {
    const parts = [first.cell.textContent.trim() ? first.cell.innerHTML.replace(/(<br\s*\/?>\s*)+$/i, '') : '', ...texts].filter(Boolean);
    // line break between inline texts; blocks (lists, quotes, expands, paragraphs) already start on their own line
    first.cell.innerHTML = parts.reduce((s, p) => (s === '' ? p : s + (/<\/(ul|ol|blockquote|details|p)>$/i.test(s) || /^<(ul|ol|blockquote|details|p)[\s>]/i.test(p) ? '' : '<br>') + p), '');
  }
  inside.forEach((x) => { if (x !== first) x.cell.remove(); });
  const cs = c2 - c1 + 1, rs = r2 - r1 + 1;
  cs > 1 ? first.cell.setAttribute('colspan', cs) : first.cell.removeAttribute('colspan');
  rs > 1 ? first.cell.setAttribute('rowspan', rs) : first.cell.removeAttribute('rowspan');
  return first.cell;
}
function splitCell(table, cell) {
  const G = gridOf(table), x = G.info(cell); if (!x || (x.rs === 1 && x.cs === 1)) return false;
  cell.removeAttribute('colspan'); cell.removeAttribute('rowspan');
  for (let i = 0; i < x.rs; i++) for (let j = 0; j < x.cs; j++) {
    if (!i && !j) continue;
    const r = x.r + i, c = x.c + j, tr = table.rows[r];
    const own = G.cells.filter((y) => y.r === r && y.cell !== cell).sort((a, b) => a.c - b.c), ref = own.find((y) => y.c > c);
    tr.insertBefore(blankCell(cellTag(tr), cell), ref ? ref.cell : null);
  }
  return true;
}

// ---------- the table toolbar ----------
tblBar = el('div', 'tblbar hidden'); tblBar.setAttribute('contenteditable', 'false');
const TB_BUTTONS = [
  ['+ Row above', 'Insert a row above this one', 'rowAbove'], ['+ Row below', 'Insert a row below this one', 'rowBelow'], ['− Row', 'Delete this row', 'delRow'], '|',
  ['+ Col left', 'Insert a column to the left', 'colLeft'], ['+ Col right', 'Insert a column to the right', 'colRight'], ['− Col', 'Delete this column', 'delCol'], '|',
  ['Merge', 'Merge the selected cells. Drag across cells, or Shift+click, to select them.', 'merge'], ['Split', 'Split a merged cell back into separate cells', 'split'], '|',
  ['Simple table', 'Back to a plain Markdown table (only possible with no merged cells)', 'simple'], ['Delete table', 'Delete the whole table', 'delTable', true],
];
const tbBtn = {};
for (const it of TB_BUTTONS) {
  if (it === '|') { tblBar.append(el('span', 'vsep')); continue; }
  const [label, title, op, danger] = it;
  const b = el('button', danger ? 'danger' : '', label); b.type = 'button'; b.title = title; b.dataset.op = op; tbBtn[op] = b;
  b.addEventListener('mousedown', (e) => e.preventDefault()); b.addEventListener('click', () => tblOp(op)); tblBar.append(b);
}
cellOverlay = el('div', 'cellsel hidden'); cellOverlay.setAttribute('contenteditable', 'false');

let cellSel = null; // { blk, table, a, b, R } - a rectangle of selected cells
function caretCell() {
  const s = getSelection(), n = s && s.anchorNode; if (!n || !ed) return null;
  const cell = (n.nodeType === 3 ? n.parentElement : n).closest?.('#preview td, #preview th'); if (!cell) return null;
  const table = cell.closest('table'); return { cell, table, blk: table.closest('.blk') };
}
function ctxCell() {
  if (cellSel && cellSel.blk.isConnected && cellSel.table.isConnected) { const tl = cellSel.R.G.grid[cellSel.R.r1][cellSel.R.c1]; return { cell: tl.cell, table: cellSel.table, blk: cellSel.blk, multi: true }; }
  cellSel = null;
  return caretCell();
}
const relBox = (r) => { const p = previewEl.getBoundingClientRect(); return { left: r.left - p.left + previewEl.scrollLeft, top: r.top - p.top + previewEl.scrollTop, width: r.width, height: r.height }; };
function drawCellSel() {
  if (!cellSel || !cellSel.table.isConnected) { cellOverlay.classList.add('hidden'); return; }
  const { R, table } = cellSel, G = gridOf(table); R.G = G;
  const rs = G.cells.filter((x) => x.r >= R.r1 && x.r + x.rs - 1 <= R.r2 && x.c >= R.c1 && x.c + x.cs - 1 <= R.c2).map((x) => x.cell.getBoundingClientRect());
  if (!rs.length) { cellOverlay.classList.add('hidden'); return; }
  const l = Math.min(...rs.map((r) => r.left)), t = Math.min(...rs.map((r) => r.top)), rr = Math.max(...rs.map((r) => r.right)), b = Math.max(...rs.map((r) => r.bottom));
  const bx = relBox({ left: l, top: t, width: rr - l, height: b - t });
  Object.assign(cellOverlay.style, { left: bx.left + 'px', top: bx.top + 'px', width: bx.width + 'px', height: bx.height + 'px' });
  cellOverlay.classList.remove('hidden');
}
function setCellSel(a, b) {
  const table = a.closest('table'), blk = table.closest('.blk'), R = rectOf(table, a, b);
  if (!R) return;
  cellSel = { blk, table, a, b, R };
  drawCellSel(); updateTblBar();
}
function clearCellSel() { cellSel = null; cellOverlay.classList.add('hidden'); }
renderHooks.push(() => { cellSel = null; cellOverlay.classList.add('hidden'); });

function updateTblBar() {
  const x = ctxCell();
  if (!x) { if (!tblBar.contains(document.activeElement)) tblBar.classList.add('hidden'); return; }
  const b = x.blk;
  tblBar.classList.remove('hidden');
  const G = gridOf(x.table), info = G.info(x.cell), html = b.dataset.kind === 'htmltable';
  tbBtn.merge.disabled = !(cellSel && (cellSel.R.r1 !== cellSel.R.r2 || cellSel.R.c1 !== cellSel.R.c2));
  tbBtn.split.disabled = !(info && (info.rs > 1 || info.cs > 1));
  tbBtn.simple.classList.toggle('hidden', !html);
  let top = b.offsetTop - tblBar.offsetHeight - 6; if (top < 4) top = b.offsetTop + b.offsetHeight + 6;
  tblBar.style.top = top + 'px'; tblBar.style.left = Math.max(2, b.offsetLeft) + 'px';
}
// (the cell selection is cleared by clicking elsewhere or typing, never by the browser's own selection events)
document.addEventListener('selectionchange', () => { if (!ed) return; updateTblBar(); });

// ---------- operations ----------
function focusCell(cell) { if (!cell) return; caretIn(cell); }
function tblOp(op) {
  const x = ctxCell(); if (!x) return;
  const { table, cell, blk } = x, G = gridOf(table), info = G.info(cell); if (!info) return;
  const hr = headRows(table);
  const finish = (focus) => { clearCellSel(); commitTable(blk); focusCell(focus); };
  if (op === 'delTable') return opDelete(blk);
  if (op === 'simple') return opSimpleTable(blk);
  if (op === 'rowAbove') { if (info.r < hr) return toast('The header stays on top: add rows below it', true); const tr = insertRow(table, info.r); return finish(tr.cells[Math.min(info.c, tr.cells.length - 1)]); }
  if (op === 'rowBelow') { const tr = insertRow(table, info.r + info.rs); return finish(tr.cells[Math.min(info.c, tr.cells.length - 1)]); }
  if (op === 'delRow') {
    if (info.r < hr) return toast("The header row can't be deleted. Use Delete table to remove the whole table.", true);
    if (G.nrows - hr <= 1 && info.r >= hr && !hr) return opDelete(blk);
    const keep = (table.rows[info.r + 1] || table.rows[info.r - 1]).cells[0]; deleteRow(table, info.r); return finish(keep);
  }
  if (op === 'colLeft' || op === 'colRight') {
    const at = op === 'colLeft' ? info.c : info.c + info.cs; insertCol(table, at);
    const G2 = gridOf(table); return finish((G2.grid[info.r][at] || {}).cell);
  }
  if (op === 'delCol') {
    if (G.ncols <= 1) return opDelete(blk);
    const keepC = info.c > 0 ? info.c - 1 : 1; deleteCol(table, info.c); const G2 = gridOf(table);
    return finish((G2.grid[info.r] && G2.grid[info.r][Math.min(keepC, G2.ncols - 1)] || {}).cell);
  }
  if (op === 'merge') {
    if (!cellSel) return toast('Select two or more cells first: drag across them, or Shift+click', true);
    toHtmlTable(blk); const first = mergeRect(table, cellSel.R); return finish(first);
  }
  if (op === 'split') { toHtmlTable(blk); if (splitCell(table, cell)) finish(cell); }
}
function opSimpleTable(blk) {
  const t = blk.querySelector('table');
  if ([...t.querySelectorAll('td,th')].some((c) => c.colSpan > 1 || c.rowSpan > 1)) return toast('Split the merged cells first: a Markdown table cannot merge cells', true);
  const clone = t.cloneNode(true);
  clone.querySelectorAll('colgroup,col').forEach((e) => e.remove()); clone.querySelectorAll('[style]').forEach((e) => e.removeAttribute('style'));
  if (!clone.tHead) { const h = document.createElement('thead'), first = clone.rows[0]; if (first) { [...first.cells].forEach((c) => { const th = document.createElement('th'); th.innerHTML = c.innerHTML; first.replaceChild(th, c); }); h.append(first); clone.prepend(h); } }
  const md = htmlToMd(clone.outerHTML), i = partIndex(blk), ord = ordOf(blk);
  structural('Converted to a simple Markdown table.', () => { const p = ed.parts[i]; p.raw = (p.lead || '') + md + (p.tail !== undefined ? p.tail : '\n\n'); p.type = 'table'; p.tok = null; }, { ordinal: ord });
}

// ---------- selecting cells (drag across, or Shift+click) ----------
let dragAnchor = null, dragMoved = false;
previewEl.addEventListener('mousedown', (e) => {
  if (!ed || e.button !== 0 || (e.target.closest && e.target.closest('.tblbar'))) return; // the toolbar's own buttons must not end the selection
  const cell = e.target.closest && e.target.closest('td,th');
  if (!cell || edge) { if (!edge) clearCellSel(); return; }
  if (e.shiftKey && (cellSel || caretCell())) { const from = cellSel ? cellSel.a : caretCell().cell; if (from.closest('table') === cell.closest('table')) { e.preventDefault(); setCellSel(from, cell); getSelection().removeAllRanges(); return; } }
  clearCellSel(); dragAnchor = cell; dragMoved = false;
});
previewEl.addEventListener('mousemove', (e) => {
  if (!dragAnchor || !(e.buttons & 1) || resizing) return;
  const cell = e.target.closest && e.target.closest('td,th');
  if (!cell || cell.closest('table') !== dragAnchor.closest('table')) return;
  if (cell === dragAnchor && !dragMoved) return;
  dragMoved = true; previewEl.classList.add('cellselecting');
  setCellSel(dragAnchor, cell); getSelection().removeAllRanges();
});
document.addEventListener('mouseup', () => { dragAnchor = null; previewEl.classList.remove('cellselecting'); if (cellSel) { getSelection().removeAllRanges(); updateTblBar(); } });
// typing or navigating with the keyboard ends a cell selection
previewEl.addEventListener('keydown', (e) => {
  if (!cellSel || e.metaKey || e.ctrlKey || e.key === 'Shift' || e.key === 'Delete' || e.key === 'Backspace') return;
  if (e.key.length === 1 || /^(Enter|Tab|Arrow\w+|Escape)$/.test(e.key)) { const tl = cellSel.R.G.grid[cellSel.R.r1][cellSel.R.c1]; clearCellSel(); if (tl) caretIn(tl.cell); if (e.key.length !== 1) e.preventDefault(); }
}, true);
// Delete / Backspace on a selected range empties those cells
previewEl.addEventListener('keydown', (e) => {
  if (!cellSel || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
  e.preventDefault();
  const { R, table, blk } = cellSel;
  for (const x of gridOf(table).cells) if (x.r >= R.r1 && x.r + x.rs - 1 <= R.r2 && x.c >= R.c1 && x.c + x.cs - 1 <= R.c2) x.cell.innerHTML = '<br>';
  commitTable(blk);
}, true);

// ---------- Tab / Enter move between cells ----------
previewEl.addEventListener('keydown', (e) => {
  if (!ed || cellSel) return;
  const x = caretCell(); if (!x) return;
  if (e.key === 'Tab') {
    e.preventDefault();
    const cells = [...x.table.querySelectorAll('th,td')], k = cells.indexOf(x.cell) + (e.shiftKey ? -1 : 1);
    if (k >= 0 && k < cells.length) caretIn(cells[k]); else if (k >= cells.length) tblOp('rowBelow');
  } else if (e.key === 'Enter' && !e.shiftKey) {
    if (x.blk.dataset.kind === 'htmltable' || selectionLi() || (getSelection().anchorNode && (getSelection().anchorNode.nodeType === 3 ? getSelection().anchorNode.parentElement : getSelection().anchorNode).closest('blockquote,summary'))) return; // rich cell: a normal new line / list item
    e.preventDefault(); // a plain Markdown table cell holds one line
    const G = gridOf(x.table), info = G.info(x.cell), below = G.grid[info.r + info.rs] && G.grid[info.r + info.rs][info.c];
    if (below) caretIn(below.cell); else tblOp('rowBelow');
  }
});

// ---------- resizing: drag a column or row border ----------
let edge = null, resizing = null;
previewEl.addEventListener('mousemove', (e) => {
  if (!ed) return;
  if (resizing) return dragResize(e);
  if (dragAnchor && (e.buttons & 1)) return;
  const cell = e.target.closest && e.target.closest('td,th');
  if (!cell) { edge = null; previewEl.classList.remove('rz-col', 'rz-row'); return; }
  const r = cell.getBoundingClientRect();
  const col = Math.abs(e.clientX - r.right) <= 4, row = !col && Math.abs(e.clientY - r.bottom) <= 4;
  edge = col ? { kind: 'col', cell } : row ? { kind: 'row', cell } : null;
  previewEl.classList.toggle('rz-col', col); previewEl.classList.toggle('rz-row', row);
});
previewEl.addEventListener('mousedown', (e) => {
  if (!ed || !edge || e.button !== 0) return;
  e.preventDefault();
  const table = edge.cell.closest('table'), blk = table.closest('.blk'), G = gridOf(table), info = G.info(edge.cell);
  clearCellSel();
  if (edge.kind === 'col') {
    const ci = info.c + info.cs - 1;
    // make sure every column has an explicit width to start from
    let cg = table.querySelector('colgroup');
    if (!cg || cg.children.length !== G.ncols) {
      cg && cg.remove(); cg = document.createElement('colgroup');
      for (let c = 0; c < G.ncols; c++) { const col = document.createElement('col'); const one = G.cells.find((x) => x.c === c && x.cs === 1); const w = one ? one.cell.getBoundingClientRect().width : table.getBoundingClientRect().width / G.ncols; col.style.width = Math.round(w) + 'px'; cg.append(col); }
      table.prepend(cg);
    }
    const col = cg.children[ci];
    resizing = { kind: 'col', table, blk, col, start: e.clientX, size: parseFloat(col.style.width) || col.getBoundingClientRect().width, moved: false };
  } else {
    const tr = table.rows[info.r + info.rs - 1];
    resizing = { kind: 'row', table, blk, tr, start: e.clientY, size: tr.getBoundingClientRect().height, moved: false };
  }
  previewEl.classList.add('resizing');
});
function dragResize(e) {
  const z = resizing;
  if (z.kind === 'col') {
    const w = Math.max(40, Math.round(z.size + e.clientX - z.start)); if (Math.abs(e.clientX - z.start) > 2) z.moved = true;
    z.col.style.width = w + 'px';
    const total = [...z.table.querySelectorAll('colgroup > col')].reduce((s, c) => s + (parseFloat(c.style.width) || 0), 0);
    z.table.style.width = Math.round(total) + 'px';
  } else {
    const h = Math.max(24, Math.round(z.size + e.clientY - z.start)); if (Math.abs(e.clientY - z.start) > 2) z.moved = true;
    z.tr.style.height = h + 'px';
  }
  updateTblBar();
}
document.addEventListener('mouseup', () => {
  if (!resizing) return;
  const z = resizing; resizing = null; previewEl.classList.remove('resizing');
  if (z.moved) { toHtmlTable(z.blk); commitTable(z.blk); }
});

// the Expand sections inside cells are edited in place: clicking the title must not fold them
previewEl.addEventListener('click', (e) => { const s = e.target.closest && e.target.closest('td summary, th summary'); if (s) e.preventDefault(); });

// ---------- right-click menu on a cell ----------
previewEl.addEventListener('contextmenu', (e) => {
  if (!ed) return;
  const cell = e.target.closest && e.target.closest('td,th'); if (!cell) return;
  e.preventDefault();
  const inSel = cellSel && cellSel.table === cell.closest('table') && (() => { const G = gridOf(cellSel.table), i = G.info(cell); return i && i.r >= cellSel.R.r1 && i.r + i.rs - 1 <= cellSel.R.r2 && i.c >= cellSel.R.c1 && i.c + i.cs - 1 <= cellSel.R.c2; })();
  if (!inSel) { clearCellSel(); caretIn(cell); }
  const table = cell.closest('table'), G = gridOf(table), info = G.info(cell);
  const right = G.grid[info.r][info.c + info.cs], below = G.grid[info.r + info.rs] && G.grid[info.r + info.rs][info.c];
  const mergeWith = (other) => { setCellSel(cell, other.cell); tblOp('merge'); };
  const items = [];
  if (cellSel && (cellSel.R.r1 !== cellSel.R.r2 || cellSel.R.c1 !== cellSel.R.c2)) items.push(['Merge selected cells', null, () => tblOp('merge')]);
  items.push(['Merge with the cell on the right', null, () => mergeWith(right), !right], ['Merge with the cell below', null, () => mergeWith(below), !below], ['Split cell', null, () => tblOp('split'), !(info.rs > 1 || info.cs > 1)], 'sep',
    { head: 'Put in this cell' },
    ['Bulleted list', null, () => cellInsertCmd('bullet')], ['Numbered list', null, () => cellInsertCmd('number')], ['Task list', null, () => cellInsertCmd('task')], ['Quote', null, () => cellInsertCmd('quote')], ['Expand', null, () => cellInsertCmd('expand')], 'sep',
    ['Insert row above', null, () => tblOp('rowAbove')], ['Insert row below', null, () => tblOp('rowBelow')], ['Delete row', null, () => tblOp('delRow')], 'sep',
    ['Insert column left', null, () => tblOp('colLeft')], ['Insert column right', null, () => tblOp('colRight')], ['Delete column', null, () => tblOp('delCol')], 'sep',
    ['Delete table', '', () => tblOp('delTable'), false, true]);
  showMenu(e.clientX, e.clientY, items);
});

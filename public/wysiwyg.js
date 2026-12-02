// ===== Editable Preview: block-level WYSIWYG for Markdown =====
// The document is split into top-level Markdown blocks (marked's lexer). Each block is
// rendered and made editable on its own. When a block changes it is converted back to
// Markdown with Turndown and ONLY that block's source text is replaced, so everything you
// did not touch (comments, spacing, odd formatting) stays byte-for-byte identical.

const MK = window.marked;
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// [[EC-03]] references become a chip (an <a class="ref">) that turns back into [[EC-03]] on save.
MK.use({ extensions: [{
  name: 'ref', level: 'inline',
  start(src) { const i = src.indexOf('[['); return i < 0 ? undefined : i; },
  tokenizer(src) { const m = /^\[\[([A-Z][A-Z0-9]{1,5}-\d+)\]\]/.exec(src); if (m) return { type: 'ref', raw: m[0], id: m[1] }; },
  renderer(t) { return `<a class="ref" data-ref="${t.id}" href="#ref=${t.id}" contenteditable="false">${t.id}</a>`; },
}, {
  // Confluence-style status lozenge, stored as plain HTML so any Markdown viewer still shows the word: <span data-status="green">DONE</span>
  name: 'status', level: 'inline',
  start(src) { const i = src.indexOf('<span data-status'); return i < 0 ? undefined : i; },
  tokenizer(src) { const m = /^<span data-status="(grey|purple|blue|red|yellow|green)"( data-subtle(?:="[^"]*")?)?>([^<]*)<\/span>/.exec(src); if (m) return { type: 'status', raw: m[0], color: m[1], subtle: !!m[2], text: m[3].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') }; },
  renderer(t) { return `<span class="status${t.subtle ? ' subtle' : ''}" data-status="${t.color}"${t.subtle ? ' data-subtle="1"' : ''} contenteditable="false">${escHtml(t.text)}</span>`; },
}] });

// (marked ignores globally registered extensions when options are passed explicitly, so hand them in)
const refOpts = { extensions: MK.defaults.extensions };

// Raw HTML in notes is shown as text, never executed.
const safeRenderer = new MK.Renderer();
safeRenderer.html = (t) => escHtml(t.text || t.raw || '');

const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*', strongDelimiter: '**', hr: '---' });
td.use(turndownPluginGfm.gfm);
// Turndown escapes far too much (every underscore!). Escape only what changes meaning.
td.escape = (s) => s
  .replace(/^(\s*)([-+]) /gm, '$1\\$2 ')
  .replace(/^(\s*)(#{1,6}) /gm, '$1\\$2 ')
  .replace(/^(\s*)(\d+)\. /gm, '$1$2\\. ')
  .replace(/^>/gm, '\\>')
  .replace(/\*/g, '\\*')
  .replace(/`/g, '\\`')
  .replace(/</g, '\\<')
  .replace(/(^|[\s(])_/g, '$1\\_')
  .replace(/_($|[\s).,;:!?])/g, '\\_$1');
// a <br> that only holds an empty line open (end of a block, or an empty table cell) is not a line break
td.addRule('cellBr', { filter: (n) => n.nodeName === 'BR' && (!n.nextSibling || !!(n.closest && n.closest('td,th'))), replacement: () => '' });
// Turndown writes list items as "-   item"; keep the usual "- item", "1. item" and "- [x] item"
td.addRule('listItem', { filter: 'li', replacement: (content, node, options) => {
  content = content.replace(/^\n+/, '').replace(/\n+$/, '\n').replace(/\n/gm, '\n    ').replace(/^\[([ xX])\]\s+/, '[$1] ');
  let prefix = options.bulletListMarker + ' ';
  const parent = node.parentNode;
  if (parent.nodeName === 'OL') { const start = parent.getAttribute('start'); const idx = Array.prototype.indexOf.call(parent.children, node); prefix = (start ? Number(start) + idx : idx + 1) + '. '; }
  return prefix + content + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
} });
td.addRule('status', { filter: (n) => n.nodeName === 'SPAN' && n.classList.contains('status'), replacement: (c, n) => `<span data-status="${n.getAttribute('data-status') || 'grey'}"${n.getAttribute('data-subtle') ? ' data-subtle' : ''}>${escHtml(n.textContent.replace(/\s+/g, ' ').trim() || 'STATUS')}</span>` });
td.addRule('ref', { filter: (n) => n.nodeName === 'A' && n.classList.contains('ref'), replacement: (c, n) => `[[${n.getAttribute('data-ref')}]]` });
td.addRule('img', { filter: 'img', replacement: (c, n) => `![${n.getAttribute('alt') || ''}](${n.getAttribute('data-src') || n.getAttribute('src') || ''})` });

let ed = null; // current editing session { ..., needRebuild }
const STATIC_TYPES = new Set(['html', 'def', 'hr']);

function lexDoc(md) { const toks = MK.lexer(md, { gfm: true, ...refOpts }); return toks; }

function mountEditable(container, md, filePath) {
  flushEditable();
  ed = null;
  container.replaceChildren();
  const toks = lexDoc(md);
  if (toks.map((t) => t.raw).join('') !== md) {
    // Cannot round-trip safely: show read-only.
    const note = el('div', 'ro-note', 'This file has formatting the visual editor cannot safely round-trip, so Preview is read-only here. Use Edit for the raw text.');
    const body = el('div'); body.innerHTML = MK.parse(md, { gfm: true, renderer: safeRenderer, ...refOpts }); decorateRefs(body);
    container.append(note, body);
    return;
  }
  const dir = filePath && filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/') + 1) : '';
  ed = { container, dir, filePath, parts: [], blocks: [], timer: null, links: toks.links };
  for (const t of toks) ed.parts.push({ raw: t.raw, type: t.type, tok: t, tail: (t.raw.match(/\n*$/) || [''])[0] });
  renderBlocks();
}

// Which kind of special HTML block is this? (Everything else that is HTML stays a read-only chip.)
//   expand-open  <details><summary>Title</summary>          (the blocks that follow, up to expand-close, are its content)
//   expand-close </details>
//   htmltable    <table>…</table>  (merged cells, resized columns)
function classify(p) {
  if (p.type !== 'html') return null;
  const t = p.raw.trim();
  if (/^<details(\s[^>]*)?>\s*<summary[^>]*>[\s\S]*?<\/summary>$/i.test(t)) return 'expand-open';
  if (/^<\/details>$/i.test(t)) return 'expand-close';
  if (/^<table[\s>][\s\S]*<\/table>$/i.test(t) && !/\n[ \t]*\n/.test(t)) return 'htmltable';
  return null;
}
const summaryTitle = (raw) => { const m = raw.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i); return m ? m[1].replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim() : 'Expand'; };
const collapsedHeads = new Set(); // which expand macros are folded in the editor (not saved in the note)

function renderBlocks() {
  const { container, parts } = ed;
  const scroll = container.scrollTop;
  container.replaceChildren();
  ed.blocks = [];
  let depth = 0, headOrd = 0;
  const stack = [];
  parts.forEach((p, i) => {
    if (p.type === 'space') return;
    const kind = classify(p);
    const blk = el('div', 'blk');
    blk.dataset.i = i;
    if (kind === 'expand-close') {
      depth = Math.max(0, depth - 1);
      const fr = stack.pop();
      blk.classList.add('static', 'expand-end'); blk.contentEditable = 'false'; blk.dataset.kind = kind; blk.dataset.depth = depth;
      if (depth > 0) blk.classList.add('in-expand');
      if (fr) fr.head._members.push(blk);
      stack.forEach((f) => f.head._members.push(blk));
    } else if (kind === 'expand-open') {
      blk.classList.add('expand-head'); blk.dataset.kind = kind; blk.dataset.depth = depth; blk.contentEditable = 'false';
      if (depth > 0) blk.classList.add('in-expand');
      const tg = el('button', 'xtoggle', '▾'); tg.type = 'button'; tg.title = 'Fold or unfold in the editor';
      const tt = el('span', 'xtitle', summaryTitle(p.raw)); tt.contentEditable = 'true'; tt.spellcheck = true; tt.dataset.placeholder = 'Expand title';
      blk.append(tg, tt);
      blk._members = []; stack.forEach((f) => f.head._members.push(blk));
      stack.push({ head: blk }); depth++;
      blk.dataset.ord = headOrd;
      if (collapsedHeads.has(headOrd)) { blk.classList.add('collapsed'); tg.textContent = '▸'; }
      headOrd++;
    } else if (STATIC_TYPES.has(p.type) && kind !== 'htmltable') {
      blk.classList.add('static'); blk.contentEditable = 'false';
      if (p.type === 'hr') blk.append(document.createElement('hr'));
      else { const c = el('code', '', p.raw.trim().replace(/\s+/g, ' ').slice(0, 160)); blk.title = 'Hidden/HTML content. Select it with the grip to delete it, or edit it in raw (Edit) mode.'; blk.append(c); }
    } else {
      if (kind === 'htmltable') { blk.innerHTML = sanitizeTableHtml(p.raw); blk.dataset.kind = 'htmltable'; }
      else {
        const sub = [p.tok]; sub.links = ed.links;
        blk.innerHTML = MK.parser(sub, { gfm: true, renderer: safeRenderer, ...refOpts });
        fixImages(blk); decorateRefs(blk);
        blk.querySelectorAll('input[type=checkbox]').forEach((c) => c.removeAttribute('disabled'));
        if (blk.querySelector('table')) blk.dataset.kind = 'gfmtable';
      }
      blk.contentEditable = 'true'; blk.spellcheck = true;
      blk.dataset.orig = blk.innerHTML;
    }
    if (kind !== 'expand-open' && kind !== 'expand-close' && stack.length) { blk.classList.add('in-expand'); blk.dataset.depth = depth; stack.forEach((f) => f.head._members.push(blk)); }
    container.append(blk); ed.blocks.push(blk);
  });
  // folded expand macros hide their content
  ed.blocks.filter((b) => b.classList.contains('expand-head') && b.classList.contains('collapsed')).forEach((h) => h._members.forEach((m) => m.classList.add('xhide')));
  // a blank block at the end to type new content into
  const nb = el('div', 'blk newblk'); nb.contentEditable = 'true'; nb.dataset.i = 'new'; nb.dataset.orig = ''; nb.setAttribute('data-placeholder', 'Click here to add a new paragraph… or type / for blocks and macros');
  container.append(nb);
  container.append(...[blkHandle, tblBar, dropLine, cellOverlay].filter(Boolean));
  container.scrollTop = scroll;
  applyPendingFocus();
  renderHooks.forEach((f) => f());
}

function fixImages(root) {
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (/^(https?:|data:|\/)/i.test(src)) continue;
    img.setAttribute('data-src', src);
    try { img.src = window.sbView(brain, decodeURIComponent(new URL(src, 'http://x/' + ed.dir).pathname.slice(1))); } catch {}
  }
}

const htmlToMd = (html) => td.turndown(html).replace(/ /g, ' ').replace(/\n{3,}/g, '\n\n').trim();
const joinParts = () => ed.parts.map((p) => p.raw).join('');

function commitBlock(blk) {
  if (!ed || !blk || !blk.isConnected || blk.classList.contains('static')) return false; // (a stale block from before a redraw must never write)
  if (blk.dataset.kind === 'expand-open') return commitExpandTitle(blk);
  const isNew = blk.dataset.i === 'new';
  if (blk.innerHTML === blk.dataset.orig) return false;
  const html = blk.dataset.kind === 'htmltable';
  const md = html ? serializeHtmlTable(blk) : htmlToMd(blk.innerHTML);
  if (isNew) {
    if (!md) return false;
    const cur_ = joinParts();
    const sep = cur_.length === 0 ? '' : cur_.endsWith('\n\n') ? '' : cur_.endsWith('\n') ? '\n' : '\n\n';
    ed.parts.push({ raw: sep + md + '\n', type: 'paragraph', tok: null, lead: sep, tail: '\n' });
    blk.dataset.i = String(ed.parts.length - 1); blk.classList.remove('newblk'); blk.dataset.orig = blk.innerHTML;
    sync(); ed.needRebuild = true; return 'structure';
  }
  const i = Number(blk.dataset.i), p = ed.parts[i];
  // keep exactly the block's own trailing newlines (the blank line may be a separate token). Remembered on the part so
  // a block that is emptied and then typed into again does not lose its blank line.
  if (p.tail === undefined) p.tail = (p.raw.match(/\n*$/) || [''])[0];
  p.raw = md ? (p.lead || '') + md + p.tail : '';
  if (html && md) { p.type = 'html'; p.tok = null; }
  blk.dataset.orig = blk.innerHTML;
  sync();
  // did this block turn into several (or none)? then the layout must be rebuilt
  const n = lexDoc(joinParts()).filter((t) => t.type !== 'space').length;
  if (n !== ed.parts.filter((x) => x.type !== 'space' && x.raw !== '').length) { ed.needRebuild = true; return 'structure'; }
  return 'text';
}

function commitExpandTitle(blk) {
  const p = ed.parts[Number(blk.dataset.i)]; if (!p) return false;
  const title = blk.querySelector('.xtitle').textContent.replace(/\s+/g, ' ').trim();
  if (title === summaryTitle(p.raw)) return false;
  const safe = escHtml(title || 'Expand');
  p.raw = p.raw.replace(/(<summary[^>]*>)[\s\S]*?(<\/summary>)/i, (m, a, b) => a + safe + b);
  sync(); return 'text';
}

function sync() {
  const md = joinParts();
  $('#editor').value = md;
  dirty = true; setSaved('unsaved'); counts();
}

// Re-lex from the current text and rebuild (used when block structure changed)
function rebuild() {
  const md = joinParts();
  const container = ed.container, filePath = ed.filePath;
  ed = null; mountEditable(container, md, filePath);
}

function flushEditable() {
  if (!ed) return;
  clearTimeout(ed.timer);
  const active = ed.container.querySelector('.blk:focus') || document.activeElement?.closest?.('.blk');
  if (active) commitBlock(active);
  if (ed.needRebuild) rebuild();
}

// ----- events (delegated) -----
const previewEl = $('#preview');
previewEl.addEventListener('input', (e) => {
  if (!ed) return;
  const blk = e.target.closest('.blk'); if (!blk) return;
  clearTimeout(ed.timer);
  ed.timer = setTimeout(() => commitBlock(blk), 350); // keep text in sync without rebuilding while typing
  if (blk.classList.contains('newblk')) blk.classList.add('typing');
});
previewEl.addEventListener('focusout', (e) => {
  if (!ed) return;
  const blk = e.target.closest?.('.blk'); if (!blk) return;
  clearTimeout(ed.timer);
  commitBlock(blk);
  if (ed.needRebuild) setTimeout(() => { if (ed && ed.needRebuild) rebuild(); }, 0);
});
previewEl.addEventListener('paste', (e) => {
  if (!e.target.closest('.blk')) return;
  e.preventDefault();
  const t = (e.clipboardData || window.clipboardData).getData('text/plain');
  document.execCommand('insertText', false, t);
});
previewEl.addEventListener('change', (e) => {
  // task-list checkboxes: reflect state in the markup so it is detected as a change
  if (e.target.matches('input[type=checkbox]')) { e.target.toggleAttribute('checked', e.target.checked); const blk = e.target.closest('.blk'); blk && commitBlock(blk); }
});
previewEl.addEventListener('click', (e) => { const a = e.target.closest('a'); if (!a) return; e.preventDefault(); if (a.dataset.ref) openRef(a.dataset.ref); }); // links must not navigate away from the editor; a [[ID]] chip opens its file
previewEl.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.activeElement?.blur?.();
});
try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {}

// ----- formatting toolbar -----
const fmtBar = $('#fmtbar');
let savedRange = null;
const activeBlk = () => { const s = getSelection(); const n = s && s.anchorNode; return n && (n.nodeType === 3 ? n.parentElement : n).closest?.('#preview .blk[contenteditable=true]'); };
function runFmt(cmd, arg) {
  const blk = activeBlk(); if (!blk) { toast('Click into a paragraph first', true); return; }
  const inCell = typeof caretCell === 'function' && caretCell();
  if (inCell) {
    if (cmd === 'formatBlock' && /^h\d$/.test(arg)) { toast("Headings can't go inside a table cell", true); return; }
    // lists, quotes and tasks need an HTML table: a Markdown table cell holds one line of text
    if (['insertUnorderedList', 'insertOrderedList', 'task'].includes(cmd) || (cmd === 'formatBlock' && arg === 'blockquote')) toHtmlTable(inCell.blk);
  }
  if (cmd === 'code') { const t = String(getSelection()); if (!t) return; document.execCommand('insertHTML', false, `<code>${escHtml(t)}</code>`); }
  else if (cmd === 'hr') { insertAfter(blk, '---'); return; }
  else if (cmd === 'ref') { insertRefPreview(false); return; }
  else if (cmd === 'task') { toggleTaskList(); return; }
  else if (cmd === 'slash') { document.execCommand('insertText', false, '/'); return; }
  else if (cmd === 'table') { opInsert(blk, 'table'); return; }
  else if (cmd === 'delblock') { opDelete(blk); return; }
  else document.execCommand(cmd, false, arg);
  blk.dispatchEvent(new Event('input', { bubbles: true }));
}
function insertAfter(blk, text) {
  if (blk.dataset.i === 'new') return;
  commitBlock(blk);
  const i = Number(blk.dataset.i), p = ed.parts[i];
  if (!p.raw.endsWith('\n\n')) p.raw += p.raw.endsWith('\n') ? '\n' : '\n\n';
  ed.parts.splice(i + 1, 0, { raw: text + '\n\n', type: 'paragraph', tok: null });
  sync(); rebuild();
}
fmtBar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // keep text selection
fmtBar.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-cmd]'); if (!b) return;
  const cmd = b.dataset.cmd;
  if (cmd === 'link') {
    const s = getSelection(); if (!s.rangeCount || !activeBlk()) { toast('Select some text first', true); return; }
    savedRange = s.getRangeAt(0).cloneRange();
    const url = await ask({ title: 'Insert link', help: 'Web address or a path to another note.', ok: 'Insert' });
    if (!url) return;
    const s2 = getSelection(); s2.removeAllRanges(); s2.addRange(savedRange);
    runFmt('createLink', url); return;
  }
  runFmt(cmd, b.dataset.arg);
});

// typing [[ opens the file picker
previewEl.addEventListener('input', (e) => {
  if (!ed || e.inputType !== 'insertText' || e.data !== '[') return;
  const s = getSelection(), n = s && s.anchorNode;
  if (n && n.nodeType === 3 && n.textContent.slice(Math.max(0, s.anchorOffset - 2), s.anchorOffset) === '[[' && activeBlk()) insertRefPreview(true);
});
async function insertRefPreview(typedBrackets) {
  const sel = getSelection(); if (!sel.rangeCount) return;
  const blk = activeBlk(), r = sel.getRangeAt(0).cloneRange();
  if (!blk) return;
  const id = await pickRef();
  blk.focus(); sel.removeAllRanges(); sel.addRange(r);
  if (!id) return;
  if (typedBrackets) { const n = r.startContainer; if (n.nodeType === 3 && r.startOffset >= 2) { r.setStart(n, r.startOffset - 2); sel.removeAllRanges(); sel.addRange(r); } }
  document.execCommand('insertText', false, `[[${id}]]`);
  if (ed) ed.needRebuild = true; // shown as a chip once you click away
  blk.dispatchEvent(new Event('input', { bubbles: true }));
}

// =====================================================================================
// Advanced editing: block menu, table tools, task lists, markdown shortcuts, undo
// Structural changes (delete / move / duplicate / convert / insert) work on the Markdown text and then redraw, so
// everything you did not touch stays byte-for-byte identical. Table row/column edits change the table in place.
// =====================================================================================
let pendingFocus = null; // { ordinal, selectAll, end } applied after the next redraw
function applyPendingFocus() {
  const pf = pendingFocus; pendingFocus = null;
  if (!pf || !ed) return;
  let blk = ed.blocks[Math.min(Math.max(pf.ordinal, 0), ed.blocks.length - 1)];
  if (blk && blk.classList.contains('expand-head')) blk = blk.querySelector('.xtitle');
  if (!blk || !blk.isContentEditable) return;
  blk.focus();
  const r = document.createRange(); r.selectNodeContents(blk);
  if (!pf.selectAll) r.collapse(pf.end === false);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  blk.scrollIntoView({ block: 'nearest' });
}

// every block but the last needs a blank line after it; the last ends with one newline
function fixSeams() {
  ed.parts = ed.parts.filter((p) => p.raw !== '');
  while (ed.parts.length && ed.parts[ed.parts.length - 1].type === 'space') ed.parts.pop(); // no blank lines left at the end
  const live = ed.parts;
  for (let n = 0; n < live.length; n++) {
    const p = live[n]; if (p.type === 'space') continue;
    const next = live[n + 1];
    if (!next) { p.raw = p.raw.replace(/\n{2,}$/, '\n'); if (!p.raw.endsWith('\n')) p.raw += '\n'; p.tail = (p.raw.match(/\n*$/) || [''])[0]; continue; }
    const nl = (p.raw.match(/\n*$/)[0].length) + (next.type === 'space' ? next.raw.match(/^\n*/)[0].length : 0);
    if (nl < 2) p.raw += '\n'.repeat(2 - nl);
    p.tail = (p.raw.match(/\n*$/) || [''])[0];
  }
}

// run a structural change: make the model current, change it, redraw, offer Undo
function structural(label, fn, focus) {
  if (!ed) return;
  clearTimeout(ed.timer);
  const active = ed.container.querySelector('.blk:focus') || document.activeElement?.closest?.('.blk');
  if (active) commitBlock(active);
  const before = joinParts();
  fn();
  fixSeams();
  pendingFocus = focus || null;
  sync(); rebuild();
  if (label) undoToast(label, before);
}
function restoreDoc(md) {
  if (!ed) return;
  const c = ed.container, fp = ed.filePath;
  $('#editor').value = md; dirty = true; setSaved('unsaved'); counts();
  ed = null; mountEditable(c, md, fp);
}
function undoToast(label, before) {
  const t = el('div', 'toast'); t.append(document.createTextNode(label));
  const b = el('button', '', 'Undo'); b.type = 'button';
  b.onclick = () => { restoreDoc(before); t.remove(); };
  t.append(b); $('#toasts').append(t); setTimeout(() => t.remove(), 8000);
}

const BLOCK_NAME = { paragraph: 'paragraph', heading: 'heading', list: 'list', table: 'table', code: 'code block', blockquote: 'quote', hr: 'divider', html: 'HTML block', def: 'definition' };
const nameOf = (i) => { const k = classify(ed.parts[i]); return k === 'expand-open' ? 'expand' : k === 'expand-close' ? 'expand end marker' : k === 'htmltable' ? 'table' : BLOCK_NAME[ed.parts[i].type] || 'block'; };
const ordOf = (blk) => ed.blocks.indexOf(blk);
const partIndex = (blk) => Number(blk.dataset.i);
// the parts that belong together: a block and the blank line after it, or a whole expand macro with everything inside it
function unitRange(i) {
  const parts = ed.parts;
  if (classify(parts[i]) === 'expand-open') {
    let d = 0;
    for (let k = i; k < parts.length; k++) {
      const c = classify(parts[k]);
      if (c === 'expand-open') d++;
      else if (c === 'expand-close' && --d === 0) return [i, k + 1 + (parts[k + 1] && parts[k + 1].type === 'space' ? 1 : 0)];
    }
    return [i, parts.length];
  }
  return [i, i + 1 + (parts[i + 1] && parts[i + 1].type === 'space' ? 1 : 0)];
}
const simpleRange = (i) => [i, i + 1 + (ed.parts[i + 1] && ed.parts[i + 1].type === 'space' ? 1 : 0)];
const afterBlock = (i) => unitRange(i)[1];
// move parts[s:e] so they start at index `to` (an index in the current array, outside s..e)
function moveRange(s, e, to) { const chunk = ed.parts.splice(s, e - s); if (to > s) to -= e - s; ed.parts.splice(to, 0, ...chunk); }
function liveIndexes() { return ed.parts.map((p, k) => k).filter((k) => ed.parts[k].type !== 'space' && ed.parts[k].raw !== ''); }

function opDelete(blk) {
  if (!ed || blk.dataset.i === 'new') return;
  const i = partIndex(blk), ord = ordOf(blk), name = nameOf(i);
  const [s, e] = unitRange(i);
  structural(`Deleted the ${name}.`, () => { ed.parts.splice(s, e - s); }, { ordinal: ord });
}
// delete several selected blocks at once
function opDeleteMany(blks) {
  if (!ed) return;
  const idx = [...new Set(blks.filter((b) => b.dataset.i !== 'new').map(partIndex))].sort((a, b) => b - a);
  if (!idx.length) return;
  const ord = Math.min(...blks.map(ordOf));
  structural(idx.length === 1 ? `Deleted the ${nameOf(idx[0])}.` : `Deleted ${idx.length} blocks.`, () => { for (const i of idx) { if (!ed.parts[i]) continue; const [s, e] = unitRange(i); ed.parts.splice(s, e - s); } }, { ordinal: ord });
}
// remove an expand macro but keep what is inside it
function opUnwrap(blk) {
  if (!ed) return;
  const i = partIndex(blk), [s, e] = unitRange(i), ord = ordOf(blk);
  let close = e - 1; while (close > s && classify(ed.parts[close]) !== 'expand-close') close--;
  structural('Removed the expand, kept its content.', () => { ed.parts.splice(close, close + 1 < ed.parts.length && ed.parts[close + 1].type === 'space' ? 2 : 1); ed.parts.splice(s, 1 + (ed.parts[s + 1] && ed.parts[s + 1].type === 'space' ? 1 : 0)); }, { ordinal: ord });
}
function opMove(blk, dir) {
  if (!ed || blk.dataset.i === 'new') return;
  const i = partIndex(blk), ord = ordOf(blk), [s, e] = unitRange(i);
  const live = liveIndexes();
  let to;
  if (dir < 0) {
    const prev = live[live.indexOf(i) - 1]; if (prev === undefined) return;
    to = prev;
    if (classify(ed.parts[prev]) === 'expand-close') { // hop over the whole macro above
      let d = 0; for (let k = prev; k >= 0; k--) { const c = classify(ed.parts[k]); if (c === 'expand-close') d++; else if (c === 'expand-open' && --d === 0) { to = k; break; } }
    }
  } else {
    const nxt = live.find((k) => k >= e); if (nxt === undefined) return;
    to = unitRange(nxt)[1];
    if (classify(ed.parts[nxt]) === 'expand-close') to = simpleRange(nxt)[1]; // step out of the macro
  }
  structural('', () => { moveRange(s, e, to); }, { ordinal: ord + dir, end: false });
}
function opDuplicate(blk) {
  if (!ed || blk.dataset.i === 'new') return;
  const i = partIndex(blk), ord = ordOf(blk), [s, e] = unitRange(i);
  structural('Duplicated the block.', () => {
    const copy = ed.parts.slice(s, e).map((p) => ({ raw: p.raw, type: p.type, tok: null }));
    const last = copy.filter((p) => p.type !== 'space').pop(); if (last) last.raw = last.raw.replace(/\n*$/, '') + '\n\n';
    ed.parts.splice(e, 0, ...copy);
  }, { ordinal: ord + (e - s > 2 ? ed.blocks.filter((b) => partIndex(b) >= s && partIndex(b) < e).length : 1), end: false });
}
const TEMPLATES = {
  paragraph: 'New paragraph',
  heading: '## Heading',
  bullet: '- Item',
  task: '- [ ] Task',
  table: '| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |',
  code: '```\n\n```',
  quote: '> Quote',
  divider: '---',
};
function opInsert(blk, kind) {
  if (!ed) return;
  const isNew = !blk || blk.dataset.i === 'new';
  const i = isNew ? ed.parts.length - 1 : partIndex(blk), ord = isNew ? ed.blocks.length - 1 : ordOf(blk);
  structural(`Added a ${kind === 'task' ? 'task list' : kind}.`, () => { ed.parts.splice(isNew ? ed.parts.length : afterBlock(i), 0, { raw: TEMPLATES[kind] + '\n\n', type: 'new', tok: null }); },
    { ordinal: ord + 1, selectAll: ['paragraph', 'heading', 'task', 'bullet', 'quote', 'h1', 'h2', 'h3', 'number', 'expand'].includes(kind), end: false });
}

// the plain text lines of a block, so it can be turned into another kind of block
function blockLines(p) {
  const raw = p.raw.replace(/\n+$/, '');
  switch (p.type) {
    case 'heading': return [raw.replace(/^#{1,6}\s+/, '').replace(/\s+#+\s*$/, '')];
    case 'paragraph': return raw.split('\n').map((l) => l.trim());
    case 'list': return raw.split('\n').filter((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, ''));
    case 'blockquote': return raw.split('\n').map((l) => l.replace(/^\s*>\s?/, '')).filter((l) => l.trim());
    case 'code': return (p.tok && p.tok.text != null ? p.tok.text : raw.replace(/^```.*\n|\n```$/g, '')).split('\n');
    default: return null;
  }
}
function opConvert(blk, kind) {
  if (!ed || blk.dataset.i === 'new') return;
  const i = partIndex(blk), ord = ordOf(blk), p = ed.parts[i];
  const lines = blockLines(p); if (!lines) return toast("That kind of block can't be converted", true);
  const checked = p.type === 'list' ? p.raw.split('\n').filter((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l)).map((l) => /\[[xX]\]/.test(l.slice(0, 12))) : [];
  const text = lines.filter((l, k) => l !== '' || lines.length === 1);
  let md;
  if (kind === 'paragraph') md = text.join(p.type === 'paragraph' ? '\n' : '\n\n');
  else if (/^h[1-3]$/.test(kind)) md = '#'.repeat(+kind[1]) + ' ' + (text[0] || '') + (text.length > 1 ? '\n\n' + text.slice(1).join('\n\n') : '');
  else if (kind === 'bullet') md = text.map((l) => '- ' + l).join('\n');
  else if (kind === 'number') md = text.map((l, k) => `${k + 1}. ${l}`).join('\n');
  else if (kind === 'task') md = text.map((l, k) => `- [${checked[k] ? 'x' : ' '}] ${l}`).join('\n');
  else if (kind === 'quote') md = text.map((l) => '> ' + l).join('\n');
  else if (kind === 'code') md = '```\n' + text.join('\n') + '\n```';
  structural('', () => { p.raw = md + (p.tail !== undefined ? p.tail : '\n\n'); p.tok = null; }, { ordinal: ord });
}

// The grip / block menu (macros.js) and the table tools (tables.js) are loaded after this file and fill these in.
var blkHandle = null, tblBar = null, dropLine = null, cellOverlay = null;
const renderHooks = []; // called after every redraw of the blocks
function caretIn(cell) { if (!cell) return; const r = document.createRange(); r.selectNodeContents(cell); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }

// ----- task lists -----
function ensureCheckbox(li) {
  if (li.querySelector(':scope > input[type=checkbox]')) return;
  const c = document.createElement('input'); c.type = 'checkbox';
  li.insertBefore(document.createTextNode(' '), li.firstChild); li.insertBefore(c, li.firstChild);
}
function selectionLi() { const s = getSelection(), n = s && s.anchorNode; return n ? (n.nodeType === 3 ? n.parentElement : n).closest?.('li') : null; }
function toggleTaskList() {
  const blk = activeBlk(); if (!blk) return toast('Click into a paragraph first', true);
  let li = selectionLi() || (blk.querySelector('ul,ol') && blk.querySelector('li')); // caret may sit at the edge of the block
  if (!li) { document.execCommand('insertUnorderedList'); li = selectionLi(); }
  if (!li) return;
  const list = li.parentElement;
  if (list.querySelector(':scope > li > input[type=checkbox]')) list.querySelectorAll(':scope > li > input[type=checkbox]').forEach((c) => c.remove()); // back to a plain list
  else [...list.children].forEach((l) => l.tagName === 'LI' && ensureCheckbox(l));
  blk.dispatchEvent(new Event('input', { bubbles: true }));
}
// Enter in a task list: the new item gets a checkbox; Enter on an empty item leaves the list
previewEl.addEventListener('keydown', (e) => {
  if (!ed || e.key !== 'Enter' || e.shiftKey) return;
  const li = selectionLi(); if (!li) return;
  const box = li.querySelector(':scope > input[type=checkbox]'); if (!box) return;
  const text = [...li.childNodes].filter((n) => n !== box).map((n) => n.textContent).join('').replace(/[\s ]/g, '');
  if (!text) box.remove(); // empty item: let the browser end the list
});
previewEl.addEventListener('input', (e) => {
  if (!ed || e.inputType !== 'insertParagraph') return;
  const li = selectionLi(); if (!li || !li.parentElement) return;
  const list = li.parentElement;
  if (list.querySelector(':scope > li > input[type=checkbox]') && !li.querySelector(':scope > input[type=checkbox]')) { ensureCheckbox(li); const r = document.createRange(); r.setStartAfter(li.querySelector('input')); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
});

// ----- markdown shortcuts: type "## ", "- ", "1. ", "> ", "[] " at the start of an empty line; "```" or "---" then Enter -----
function emptyBlock(blk) { blk.innerHTML = '<br>'; const r = document.createRange(); r.selectNodeContents(blk); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
previewEl.addEventListener('input', (e) => {
  if (!ed || e.inputType !== 'insertText' || e.data !== ' ') return;
  const blk = activeBlk(); if (!blk || blk.querySelector('li,table,pre,blockquote,h1,h2,h3,h4,h5,h6')) return;
  const t = blk.textContent.replace(/\u00a0/g, ' ');
  const fire = () => blk.dispatchEvent(new Event('input', { bubbles: true }));
  let m, apply = null;
  if ((m = t.match(/^(#{1,3}) $/))) apply = () => { emptyBlock(blk); document.execCommand('formatBlock', false, 'h' + m[1].length); };
  else if (/^[-*+] $/.test(t)) apply = () => { emptyBlock(blk); document.execCommand('insertUnorderedList'); };
  else if (/^\d+[.)] $/.test(t)) apply = () => { emptyBlock(blk); document.execCommand('insertOrderedList'); };
  else if (/^> $/.test(t)) apply = () => { emptyBlock(blk); document.execCommand('formatBlock', false, 'blockquote'); };
  else if ((m = t.match(/^(?:[-*+] )?\[( |x|X)?\] $/))) apply = () => {
    emptyBlock(blk); document.execCommand('insertUnorderedList');
    const li = selectionLi();
    if (li) { ensureCheckbox(li); if (m[1] && m[1].toLowerCase() === 'x') li.querySelector('input').checked = true; const r = document.createRange(); r.setStartAfter(li.querySelector('input')); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  };
  // run after the browser has finished handling this keystroke (editing commands do nothing from inside an input event)
  if (apply) setTimeout(() => { if (blk.textContent.replace(/\u00a0/g, ' ') !== t) return; apply(); fire(); }, 0);
});
previewEl.addEventListener('keydown', (e) => {
  if (!ed || e.key !== 'Enter' || e.shiftKey) return;
  const blk = activeBlk(); if (!blk || blk.querySelector('li,table,pre')) return;
  const t = blk.textContent.trim();
  if (t === '```') { e.preventDefault(); blk.innerHTML = '<pre><code><br></code></pre>'; caretIn(blk.querySelector('code')); blk.dispatchEvent(new Event('input', { bubbles: true })); }
  else if (t === '---' && blk.dataset.i !== 'new') { e.preventDefault(); const i = partIndex(blk), ord = ordOf(blk); structural('', () => { const p = ed.parts[i]; p.raw = '---' + (p.tail !== undefined ? p.tail : '\n\n'); p.tok = null; p.type = 'hr'; }, { ordinal: ord + 1 }); }
});

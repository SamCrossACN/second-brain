// The editable Preview: one continuous ProseMirror document (the engine Confluence is built on).
import { EditorState, Plugin, PluginKey, TextSelection, NodeSelection, Selection } from 'prosemirror-state';
import { EditorView, Decoration, DecorationSet } from 'prosemirror-view';
import { history, undo, redo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { baseKeymap, toggleMark, setBlockType, wrapIn, lift, chainCommands, exitCode } from 'prosemirror-commands';
import { inputRules, wrappingInputRule, textblockTypeInputRule, InputRule, undoInputRule } from 'prosemirror-inputrules';
import { wrapInList, splitListItem, liftListItem, sinkListItem } from 'prosemirror-schema-list';
import { tableEditing, columnResizing, goToNextCell, addRowBefore, addRowAfter, deleteRow, addColumnBefore, addColumnAfter, deleteColumn, deleteTable, mergeCells, splitCell, toggleHeader, setCellAttr, isInTable, selectedRect, CellSelection, TableMap } from 'prosemirror-tables';
import { dropCursor } from 'prosemirror-dropcursor';
import { gapCursor } from 'prosemirror-gapcursor';
import { DOMSerializer, DOMParser as PMDOMParser, Slice, Fragment } from 'prosemirror-model';
import { marked } from 'marked';
import { schema, STATUS_COLORS } from './schema.js';
import { parseMarkdown, markdownToFragment, applyRich } from './md-parse.js';
import { serializeDoc, fragmentToMarkdown, richOf, hasLegacyHtml } from './md-serialize.js';

const nt = schema.nodes, mt = schema.marks;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const CONTAINERS = new Set(['doc', 'table_cell', 'table_header', 'blockquote']);

// ---------- helpers ----------
function findAncestor($pos, pred) { for (let d = $pos.depth; d > 0; d--) if (pred($pos.node(d))) return d; return 0; }
const listDepth = ($p) => findAncestor($p, (n) => n.type === nt.bullet_list || n.type === nt.ordered_list);
const cellDepth = ($p) => findAncestor($p, (n) => n.type === nt.table_cell || n.type === nt.table_header);
// the block the cursor is in, as a direct child of a container (page, table cell, quote)
function blockDepthAt($p) { for (let d = $p.depth; d >= 1; d--) if (CONTAINERS.has($p.node(d - 1).type.name)) return d; return 0; }

// ---------- commands ----------
const liftOutOfLists = (view) => { let guard = 8; while (guard-- && listDepth(view.state.selection.$from)) { if (!liftListItem(nt.list_item)(view.state, view.dispatch)) break; } };
function blockCmd(type, attrs) {
  return (state, dispatch, view) => {
    if (!dispatch) return setBlockType(type, attrs)(state);
    if (view) liftOutOfLists(view);
    return setBlockType(type, attrs)(view ? view.state : state, dispatch);
  };
}
function toggleList(kind) {
  return (state, dispatch) => {
    const $f = state.selection.$from, d = listDepth($f), want = kind === 'ordered' ? nt.ordered_list : nt.bullet_list;
    if (d) {
      const list = $f.node(d), pos = $f.before(d), isTask = list.firstChild.attrs.checked !== null;
      if (list.type === want && (kind === 'task') === isTask) return liftListItem(nt.list_item)(state, dispatch);
      if (!dispatch) return true;
      const tr = state.tr.setNodeMarkup(pos, want, want === nt.ordered_list ? { order: 1 } : null);
      list.forEach((it, off) => tr.setNodeMarkup(pos + 1 + off, null, { ...it.attrs, checked: kind === 'task' ? (it.attrs.checked === null ? false : it.attrs.checked) : null }));
      dispatch(tr); return true;
    }
    return wrapInList(want)(state, dispatch && ((tr) => {
      if (kind === 'task') { const $s = tr.selection.$from, dd = listDepth($s); if (dd) { const list = $s.node(dd), lp = $s.before(dd); list.forEach((it, off) => tr.setNodeMarkup(lp + 1 + off, null, { ...it.attrs, checked: false })); } }
      dispatch(tr.scrollIntoView());
    }));
  };
}
function toggleQuote(state, dispatch) {
  const d = findAncestor(state.selection.$from, (n) => n.type === nt.blockquote);
  return d ? lift(state, dispatch) : wrapIn(nt.blockquote)(state, dispatch);
}
const para = (text) => nt.paragraph.create(null, text ? schema.text(text) : null);
function makeTable(rows = 3, cols = 3) {
  const cell = (h) => (h ? nt.table_header : nt.table_cell).createAndFill();
  const r = [nt.table_row.create(null, Array.from({ length: cols }, () => cell(true)))];
  for (let i = 1; i < rows; i++) r.push(nt.table_row.create(null, Array.from({ length: cols }, () => cell(false))));
  return nt.table.create(null, r);
}
// put a new block where the cursor is: it replaces an empty line, otherwise goes below the current block
function placeBlock(view, node, opts = {}) {
  const { state } = view, $f = state.selection.$from, d = blockDepthAt($f);
  if (!d) return false;
  const parent = $f.node(d - 1), start = $f.before(d), end = $f.after(d);
  const isEmptyPara = $f.parent.type === nt.paragraph && $f.parent.content.size === 0 && $f.depth === d;
  const tr = state.tr;
  let at;
  if (isEmptyPara) { tr.replaceWith(start, end, node); at = start; } else { tr.insert(end, node); at = end; }
  // always leave a line to click into after a block that cannot hold a cursor below it
  const after = at + node.nodeSize;
  const resolved = tr.doc.resolve(after);
  if (!tr.doc.nodeAt(after) && !['paragraph', 'heading'].includes(node.type.name)) tr.insert(after, para(''));
  if (opts.select === 'node') tr.setSelection(NodeSelection.create(tr.doc, at));
  else tr.setSelection(Selection.near(tr.doc.resolve(at + 1), 1));
  view.dispatch(tr.scrollIntoView()); view.focus();
  return true;
}

// ---------- node views ----------
class ListItemView {
  constructor(node, view, getPos) {
    this.view = view; this.getPos = getPos; this.node = node;
    this.dom = el('li'); this.contentDOM = el('div', 'li-body');
    this.cb = null; this.dom.append(this.contentDOM); this.sync();
  }
  sync() {
    const c = this.node.attrs.checked;
    this.dom.className = c === null ? '' : 'task' + (c ? ' done' : '');
    if (c === null) { if (this.cb) { this.cb.remove(); this.cb = null; } return; }
    if (!this.cb) {
      this.cb = el('input'); this.cb.type = 'checkbox'; this.cb.contentEditable = 'false';
      this.cb.addEventListener('mousedown', (e) => e.preventDefault());
      this.cb.addEventListener('change', () => { const pos = this.getPos(); this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, null, { ...this.node.attrs, checked: this.cb.checked })); });
      this.dom.insertBefore(this.cb, this.contentDOM);
    }
    this.cb.checked = !!c;
  }
  update(node) { if (node.type !== this.node.type) return false; this.node = node; this.sync(); return true; }
  stopEvent(e) { return !!this.cb && e.target === this.cb; }
  ignoreMutation(m) { return m.target === this.cb || (m.type === 'attributes' && m.target === this.dom) || (m.type === 'childList' && m.target === this.dom); }
}
function statusView(hooks) {
  return (node) => {
    const dom = el('span', 'status' + (node.attrs.subtle ? ' subtle' : ''), node.attrs.text);
    dom.dataset.status = node.attrs.color; dom.contentEditable = 'false';
    return { dom };
  };
}
function placeholderView() {
  return (node) => { const dom = el('span', 'ph', node.attrs.text); dom.contentEditable = 'false'; dom.title = 'Placeholder: click to rename'; return { dom }; };
}
function refView(hooks) {
  return (node) => {
    const dom = el('span', 'ref'); dom.contentEditable = 'false';
    const info = hooks.refInfo && hooks.refInfo(node.attrs.id);
    dom.textContent = info ? `${info.alias || node.attrs.id} · ${info.title}` : node.attrs.id;
    dom.classList.toggle('broken', !info); dom.classList.toggle('deleted', !!(info && info.deleted));
    dom.title = info ? info.path + (info.deleted ? ' (deleted)' : '') + '  ·  click to open' : 'No file has this ID';
    return { dom };
  };
}
function imageView(hooks) {
  return (node) => { const dom = el('img'); dom.src = hooks.imgUrl ? hooks.imgUrl(node.attrs.src) : node.attrs.src; dom.alt = node.attrs.alt; dom.dataset.src = node.attrs.src; if (node.attrs.title) dom.title = node.attrs.title; return { dom }; };
}
const htmlBlockView = () => (node) => { const dom = el('div', 'html-block'); dom.contentEditable = 'false'; dom.title = 'Content the editor cannot show. Click to select it; Delete removes it; edit it in the Edit tab.'; dom.append(el('code', '', node.attrs.raw.replace(/\s+/g, ' ').slice(0, 200))); return { dom }; };

// ---------- input rules (Markdown typing shortcuts) ----------
function markRule(re, type, hasPrefix) {
  return new InputRule(re, (state, match, start, end) => {
    const tr = state.tr, inner = match[hasPrefix ? 2 : 1], prefix = hasPrefix ? match[1] : '';
    const nodes = []; if (prefix) nodes.push(schema.text(prefix)); nodes.push(schema.text(inner, [type.create()]));
    tr.replaceWith(start, end, nodes);
    tr.removeStoredMark(type);
    return tr;
  });
}
function buildInputRules() {
  const task = new InputRule(/^\s*(?:[-*+]\s)?\[( |x|X)?\]\s$/, (state, match, start, end) => {
    const tr = state.tr.delete(start, end), $s = tr.selection.$from;
    const range = $s.blockRange(); if (!range) return null;
    tr.wrap(range, [{ type: nt.bullet_list }, { type: nt.list_item, attrs: { checked: /x/i.test(match[1] || '') } }]);
    return tr;
  });
  return inputRules({ rules: [
    textblockTypeInputRule(/^(#{1,6})\s$/, nt.heading, (m) => ({ level: m[1].length })),
    task,
    wrappingInputRule(/^\s*([-+*])\s$/, nt.bullet_list),
    wrappingInputRule(/^(\d+)\.\s$/, nt.ordered_list, (m) => ({ order: +m[1] }), (m, node) => node.childCount + node.attrs.order === +m[1]),
    wrappingInputRule(/^\s*>\s$/, nt.blockquote),
    textblockTypeInputRule(/^```([\w+-]*)\s$/, nt.code_block, (m) => ({ lang: m[1] || '' })),
    new InputRule(/\{\{([^{}\n]+)\}\}$/, (state, match, start, end) => { const t = match[1].trim(); if (!t) return null; return state.tr.replaceWith(start, end, nt.placeholder.create({ text: t })); }),
    new InputRule(/^(?:---|___)$/, (state, match, start, end) => { const $s = state.doc.resolve(start); if ($s.parent.type !== nt.paragraph) return null; return state.tr.replaceWith($s.before(), $s.after(), nt.horizontal_rule.create()); }),
    markRule(/\*\*([^*\s][^*]*?)\*\*$/, mt.strong, false),
    markRule(/(^|[^*\w])\*([^*\s][^*]*?)\*$/, mt.em, true),
    markRule(/`([^`]+)`$/, mt.code, false),
    markRule(/~~([^~\s][^~]*?)~~$/, mt.strike, false),
  ] });
}

// ---------- clipboard: Confluence-shaped HTML on copy ----------
// Confluence only knows six lozenge colours; the extra ones map to the nearest
const STATUS_CONF = { grey: 'neutral', purple: 'purple', blue: 'blue', cyan: 'blue', mint: 'green', green: 'green', yellow: 'yellow', orange: 'yellow', red: 'red', pink: 'red' };
function confluenceSerializer(hooks) {
  const sp = (n) => schema.nodes[n].spec.toDOM;
  const nodes = {
    paragraph: () => ['p', 0], heading: sp('heading'), blockquote: () => ['blockquote', 0],
    code_block: (n) => ['pre', n.attrs.lang ? { 'data-language': n.attrs.lang } : {}, ['code', n.attrs.lang ? { class: 'language-' + n.attrs.lang } : {}, 0]],
    horizontal_rule: () => ['hr'],
    bullet_list: (n) => ['ul', n.firstChild && n.firstChild.attrs.checked !== null ? { 'data-node-type': 'actionList' } : {}, 0],
    ordered_list: sp('ordered_list'),
    list_item: (n) => ['li', n.attrs.checked === null ? {} : { 'data-node-type': 'actionItem', 'data-state': n.attrs.checked ? 'DONE' : 'TODO' }, 0],
    table: sp('table'), table_row: sp('table_row'), table_cell: sp('table_cell'), table_header: sp('table_header'),
    html_block: () => ['span', ''],
    text: (n) => n.text, hard_break: () => ['br'],
    image: (n) => ['img', { src: n.attrs.src, alt: n.attrs.alt }],
    status: (n) => ['span', { 'data-node-type': 'status', 'data-color': STATUS_CONF[n.attrs.color] || 'neutral', 'data-style': n.attrs.subtle ? 'subtle' : '' }, n.attrs.text],
    placeholder: (n) => ['span', {}, `{{${n.attrs.text}}}`],
    ref: (n) => { const i = hooks.refInfo && hooks.refInfo(n.attrs.id); return ['span', { 'data-ref': n.attrs.id }, i ? i.title : n.attrs.id]; },
  };
  const marks = { link: (m) => ['a', { href: m.attrs.href, ...(m.attrs.title ? { title: m.attrs.title } : {}) }, 0], em: () => ['em', 0], strong: () => ['strong', 0], strike: () => ['del', 0], code: () => ['code', 0] };
  return new DOMSerializer(nodes, marks);
}
// HTML that came from Confluence (or from our own copy) back into our nodes
function transformPastedHTML(html) {
  if (!/data-node-type|data-status/.test(html)) return html;
  const doc = new window.DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('span[data-node-type="status"]').forEach((s) => {
    const rev = { neutral: 'grey' }; const c = s.getAttribute('data-color') || 'neutral';
    s.setAttribute('data-status', STATUS_COLORS.includes(rev[c] || c) ? (rev[c] || c) : 'grey'); if (s.getAttribute('data-style') === 'subtle') s.setAttribute('data-subtle', '');
  });
  doc.querySelectorAll('ul[data-node-type="actionList"] > li, ul[data-node-type="taskList"] > li').forEach((li) => { const cb = doc.createElement('input'); cb.type = 'checkbox'; if (/DONE/i.test(li.getAttribute('data-state') || '')) cb.setAttribute('checked', ''); li.prepend(cb); });
  return doc.body.innerHTML;
}
const MD_HINT = /^(#{1,6} |\s*[-*+] |\s*\d+[.)] |>|```|\|.+\||---$)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|`[^`]+`/m;

// ---------- find & replace ----------
const findKey = new PluginKey('find');
function findMatches(doc, q, cs) {
  const out = []; if (!q) return out; const needle = cs ? q : q.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = ''; node.forEach((child) => { text += child.isText ? child.text : '\uFFFC'; }); // atoms keep their length but never match
    const hay = cs ? text : text.toLowerCase(); let i = 0;
    while ((i = hay.indexOf(needle, i)) >= 0) { out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length }); i += Math.max(1, needle.length); }
    return false;
  });
  return out;
}
function findPlugin(hooks) {
  return new Plugin({
    key: findKey,
    state: {
      init: () => ({ q: '', cs: false, matches: [], cur: 0 }),
      apply(tr, st, _old, newState) {
        const meta = tr.getMeta(findKey); let s = st;
        if (meta) s = { ...st, ...meta };
        if ((meta && ('q' in meta || 'cs' in meta)) || (tr.docChanged && s.q)) { const matches = findMatches(newState.doc, s.q, s.cs); s = { ...s, matches, cur: Math.max(0, Math.min(s.cur, matches.length - 1)) }; }
        return s;
      },
    },
    props: {
      decorations(state) {
        const s = findKey.getState(state); if (!s.matches.length) return null;
        return DecorationSet.create(state.doc, s.matches.slice(0, 3000).map((m, i) => Decoration.inline(m.from, m.to, { class: i === s.cur ? 'find-hit find-cur' : 'find-hit' })));
      },
    },
    view() { return { update(v, prev) { const a = findKey.getState(v.state), b = findKey.getState(prev); if (a !== b && hooks.onFind) hooks.onFind({ count: a.matches.length, index: a.cur }); } }; },
  });
}

// ---------- the editor ----------
export function mount(container, md, hooks = {}) {
  container.replaceChildren();
  const parsed = applyRich(parseMarkdown(md), hooks.rich);
  if (!parsed) {
    const note = el('div', 'ro-note', 'This file has formatting the visual editor cannot safely round-trip, so Preview is read-only here. Use Edit for the raw text.');
    const body = el('div', 'md'); body.innerHTML = marked.parse(md);
    container.append(note, body);
    return { view: null, getMarkdown: () => md, getRich: () => (hooks.rich || null), plainMarkdown: () => md, destroy() { container.replaceChildren(); }, focus() {}, setWide() {}, copyForConfluence: async () => false, selectedText: () => '', find: { set: () => ({ count: 0, index: 0 }), step: () => ({ count: 0, index: 0 }), replace: () => ({ count: 0, index: 0 }), replaceAll: () => 0, clear() {} } };
  }
  const ctx = { orig: parsed.orig, lead: parsed.lead, tailGap: parsed.tailGap };
  const confSer = confluenceSerializer(hooks);
  let view, timer = null, popover = null, destroyed = false;
  const ui = { closers: [] };
  const getMarkdown = () => serializeDoc(view.state.doc, ctx);
  const getRich = () => richOf(view.state.doc, ctx);

  // ---- keymap ----
  const inTaskItem = (state) => { const d = findAncestor(state.selection.$from, (n) => n.type === nt.list_item); return d && state.selection.$from.node(d).attrs.checked !== null; };
  const enter = (state, dispatch) => (inTaskItem(state) ? splitListItem(nt.list_item, { checked: false })(state, dispatch) : splitListItem(nt.list_item)(state, dispatch));
  const tab = (dir) => (state, dispatch, v) => {
    if (isInTable(state)) {
      if (goToNextCell(dir)(state, dispatch)) return true;
      if (dir === 1 && dispatch) { addRowAfter(state, (tr) => { v.dispatch(tr); goToNextCell(1)(v.state, v.dispatch); }); return true; }
      return true;
    }
    return (dir === 1 ? sinkListItem(nt.list_item) : liftListItem(nt.list_item))(state, dispatch);
  };
  const hardBreak = (state, dispatch) => { if (dispatch) dispatch(state.tr.replaceSelectionWith(nt.hard_break.create()).scrollIntoView()); return true; };
  const keys = keymap({
    'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo,
    'Mod-b': toggleMark(mt.strong), 'Mod-i': toggleMark(mt.em), 'Mod-e': toggleMark(mt.code), 'Shift-Mod-x': toggleMark(mt.strike),
    'Mod-k': () => { insertRef(); return true; },
    Enter: enter, 'Shift-Enter': chainCommands(exitCode, hardBreak), 'Mod-Enter': exitCode,
    Tab: tab(1), 'Shift-Tab': tab(-1),
    Backspace: undoInputRule,
    'Mod-Alt-0': (st, d, v) => run('paragraph'), 'Mod-Alt-1': () => run('h1'), 'Mod-Alt-2': () => run('h2'), 'Mod-Alt-3': () => run('h3'),
    'Mod-Alt-4': () => run('h4'), 'Mod-Alt-5': () => run('h5'), 'Mod-Alt-6': () => run('h6'),
    'Shift-Mod-7': () => run('ordered'), 'Shift-Mod-8': () => run('bullet'), 'Shift-Mod-9': () => run('task'),
    'Shift-Mod-b': () => run('quote'), 'Mod-Alt-c': () => run('codeblock'),
    'Shift-Mod-s': toggleMark(mt.strike),
    'Shift-Mod-l': () => run('alignLeft'), 'Shift-Mod-e': () => run('alignCenter'), 'Shift-Mod-r': () => run('alignRight'),
    'Shift-Mod-p': () => run('placeholder'), 'Mod-Alt-s': () => run('status'),
    'Mod-Alt-t': () => run('table'), 'Mod-Alt-h': () => run('hr'),
  });

  // ---- inserting things ----
  const insertRef = async () => {
    if (!hooks.pickRef) return; const id = await hooks.pickRef(); view.focus(); if (!id) return;
    view.dispatch(view.state.tr.replaceSelectionWith(nt.ref.create({ id })).insertText(' ').scrollIntoView());
  };
  const insertStatus = () => {
    const sel = view.state.selection;
    if (sel.node && sel.node.type === nt.status) { const p = sel.from; closeStatus(); view.dispatch(view.state.tr.replaceWith(p, p + 1, schema.text(sel.node.attrs.text)).scrollIntoView()); view.focus(); return; } // button on a selected status turns it back into text
    if (!sel.empty && !(sel instanceof CellSelection)) {
      const { $from, $to } = sel;
      if (!$from.parent.inlineContent || $from.parent !== $to.parent || $from.parent.type.spec.code) { hooks.toast && hooks.toast('Select text inside one paragraph to turn it into a status', true); return; }
      const text = view.state.doc.textBetween(sel.from, sel.to, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
      if (!text) return;
      const from = sel.from, tr = view.state.tr.replaceSelectionWith(nt.status.create({ color: 'grey', text }), false);
      view.dispatch(tr.scrollIntoView()); view.focus();
      const node = view.state.doc.nodeAt(from); if (node && node.type === nt.status) openStatus(from);
      return;
    }
    const tr = view.state.tr.replaceSelectionWith(nt.status.create({ color: 'grey', text: 'STATUS' }));
    const pos = tr.selection.from - 1; tr.insertText(' '); view.dispatch(tr); view.focus();
    const node = view.state.doc.nodeAt(pos); if (node && node.type === nt.status) openStatus(pos);
  };
  const insertLink = async () => {
    const { from, to, empty } = view.state.selection;
    const url = hooks.ask ? await hooks.ask({ title: 'Insert link', help: 'Web address (https://…) or a path to another note.', ok: 'Insert' }) : null;
    view.focus(); if (!url) return;
    const link = mt.link.create({ href: url });
    if (empty) view.dispatch(view.state.tr.replaceSelectionWith(schema.text(url, [link]), false).scrollIntoView());
    else view.dispatch(view.state.tr.addMark(from, to, link));
  };
  // paragraphs and headings can be aligned (not inside lists: Markdown has no way to keep it there)
  const alignTargets = (state) => {
    const out = [], seen = new Set();
    for (const r of state.selection.ranges) {
      state.doc.nodesBetween(r.$from.pos, r.$to.pos, (node, pos) => {
        if (node.type === nt.paragraph || node.type === nt.heading) { if (seen.has(pos)) return false; seen.add(pos); const $p = state.doc.resolve(pos); let inList = false; for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === nt.list_item) inList = true; if (!inList) out.push([node, pos]); return false; }
      });
    }
    return out;
  };
  function setAlign(a) { return (state, dispatch) => { const t = alignTargets(state); if (!t.length) return false; if (dispatch) { const tr = state.tr; for (const [n, pos] of t) tr.setNodeMarkup(pos, null, { ...n.attrs, align: a }); dispatch(tr); } return true; }; }
  // placeholders inside the current selection (a chip, a text range, or selected table cells)
  const selectedPlaceholders = (state) => {
    const sel = state.selection, out = [];
    const scan = (from, to) => state.doc.nodesBetween(from, to, (n, pos) => { if (n.type === nt.placeholder) out.push([n, pos]); return true; });
    if (sel instanceof CellSelection) sel.forEachCell((cell, pos) => scan(pos, pos + cell.nodeSize)); else scan(sel.from, sel.to);
    return out;
  };
  const placeholdersToText = (list) => {
    const tr = view.state.tr; for (const [n, pos] of [...list].reverse()) tr.replaceWith(pos, pos + n.nodeSize, schema.text(n.attrs.text));
    view.dispatch(tr.scrollIntoView()); view.focus();
  };
  const insertPlaceholder = () => {
    const sel = view.state.selection;
    const existing = selectedPlaceholders(view.state);
    if (existing.length) { closeStatus(); placeholdersToText(existing); return; } // pressing the button on a placeholder turns it back into text
    if (sel instanceof CellSelection) { // whole cells selected: each cell's text becomes one placeholder
      const cells = []; sel.forEachCell((cell, pos) => cells.push([cell, pos]));
      const tr = view.state.tr; let n = 0;
      for (const [cell, pos] of cells.reverse()) {
        const text = cell.textBetween(0, cell.content.size, ' ', ' ').replace(/[{}\n]/g, ' ').replace(/\s+/g, ' ').trim(); if (!text) continue;
        const align = cell.firstChild && cell.firstChild.type === nt.paragraph ? cell.firstChild.attrs.align : null;
        tr.replaceWith(pos + 1, pos + cell.nodeSize - 1, nt.paragraph.create({ align }, nt.placeholder.create({ text }))); n++;
      }
      if (!n) { hooks.toast && hooks.toast('The selected cells have no text to turn into placeholders', true); return; }
      view.dispatch(tr.scrollIntoView()); view.focus(); return;
    }
    if (!sel.empty) {
      const { $from, $to } = sel;
      if (!$from.parent.inlineContent || $from.parent !== $to.parent || $from.parent.type.spec.code) { hooks.toast && hooks.toast('Select text inside one paragraph to turn it into a placeholder', true); return; }
      const text = view.state.doc.textBetween(sel.from, sel.to, ' ').replace(/[{}\n]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!text) return;
      const tr = view.state.tr.replaceSelectionWith(nt.placeholder.create({ text }), false);
      tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(sel.to)), 1)); view.dispatch(tr.scrollIntoView()); view.focus();
      return;
    }
    const tr = view.state.tr.replaceSelectionWith(nt.placeholder.create({ text: 'Placeholder' }));
    const pos = tr.selection.from - 1; tr.insertText(' '); view.dispatch(tr); view.focus();
    const node = view.state.doc.nodeAt(pos); if (node && node.type === nt.placeholder) openPlaceholder(pos);
  };
  const cmds = {
    bold: toggleMark(mt.strong), italic: toggleMark(mt.em), strike: toggleMark(mt.strike), code: toggleMark(mt.code),
    paragraph: blockCmd(nt.paragraph), h1: blockCmd(nt.heading, { level: 1 }), h2: blockCmd(nt.heading, { level: 2 }), h3: blockCmd(nt.heading, { level: 3 }),
    bullet: toggleList('bullet'), ordered: toggleList('ordered'), task: toggleList('task'), quote: toggleQuote, codeblock: blockCmd(nt.code_block),
    h4: blockCmd(nt.heading, { level: 4 }), h5: blockCmd(nt.heading, { level: 5 }), h6: blockCmd(nt.heading, { level: 6 }),
    alignLeft: setAlign(null), alignCenter: setAlign('center'), alignRight: setAlign('right'),
    undo, redo,
  };
  const run = (name) => {
    view.focus();
    const f = cmds[name]; if (f) return f(view.state, view.dispatch, view);
    if (name === 'link') return insertLink();
    if (name === 'ref') return insertRef();
    if (name === 'status') return insertStatus();
    if (name === 'placeholder') return insertPlaceholder();
    if (name === 'table') { if (cellDepth(view.state.selection.$from)) { hooks.toast && hooks.toast("A table can't go inside a table cell", true); return; } return placeBlock(view, makeTable()); }
    if (name === 'hr') return placeBlock(view, nt.horizontal_rule.create());
  };

  // ---- the state ----
  const state = EditorState.create({
    doc: parsed.doc,
    plugins: [
      slashPlugin(), // first, so its arrow/Enter/Escape keys win while the menu is open
      buildInputRules(), keys, keymap(baseKeymap),
      history({ newGroupDelay: 600 }),
      columnResizing({ cellMinWidth: 56, handleWidth: 5 }), tableEditing(),
      // tables with more than 6 columns stay readable and scroll sideways instead of squeezing
      new Plugin({ view(view) { const fit = (v) => v.dom.querySelectorAll('table').forEach((t) => { const n = t.querySelector('tr') ? t.querySelector('tr').children.length : 0; const cols = t.querySelectorAll(':scope > colgroup > col').length || n; const c = Math.max(n, cols); if (c > 6) { t.style.minWidth = (c / 6 * 100) + '%'; t.dataset.wide = '1'; } else if (t.dataset.wide) { delete t.dataset.wide; t.style.minWidth = ''; } }); setTimeout(() => fit(view), 0); return { update: fit }; } }),
      findPlugin(hooks), gapCursor(), dropCursor({ color: '#3b5bdb', width: 3 }),
      // keep a line to click into after a table / divider at the end of the page
      new Plugin({ appendTransaction(trs, old, st) { const last = st.doc.lastChild; if (last && !['paragraph', 'heading', 'bullet_list', 'ordered_list', 'blockquote'].includes(last.type.name)) return st.tr.insert(st.doc.content.size, para('')); return null; } }),
      // a hint on the empty line you are in
      new Plugin({ props: { decorations(st) { const { $from, empty } = st.selection; if (!empty || $from.parent.type !== nt.paragraph || $from.parent.content.size) return null; if ($from.depth > 1 && !['table_cell', 'table_header', 'blockquote'].includes($from.node($from.depth - 1).type.name)) return null; return DecorationSet.create(st.doc, [Decoration.node($from.before(), $from.after(), { class: 'empty-line', 'data-placeholder': 'Type / for blocks and macros' })]); } } }),
      gripPlugin(), insertLinesPlugin(), autoScrollPlugin(), tablePlugin(), toolbarPlugin(), rowResizePlugin(),
    ],
  });

  // ---- slash menu ----
  function slashPlugin() {
    const ITEMS = [
      { id: 'text', label: 'Text', hint: 'Plain paragraph', icon: '¶', kw: 'paragraph plain', run: () => run('paragraph') },
      { id: 'h1', label: 'Heading 1', hint: 'Large section heading', icon: 'H1', kw: 'h1 title header', run: () => run('h1') },
      { id: 'h2', label: 'Heading 2', hint: 'Medium heading', icon: 'H2', kw: 'h2 subtitle header', run: () => run('h2') },
      { id: 'h3', label: 'Heading 3', hint: 'Small heading', icon: 'H3', kw: 'h3 header', run: () => run('h3') },
      { id: 'bullet', label: 'Bulleted list', hint: 'Simple list of items', icon: '•', kw: 'ul unordered', run: () => run('bullet') },
      { id: 'number', label: 'Numbered list', hint: 'Items in order', icon: '1.', kw: 'ol ordered', run: () => run('ordered') },
      { id: 'task', label: 'Task list', hint: 'Action items with checkboxes', icon: '☑', kw: 'todo action checkbox', run: () => run('task') },
      { id: 'quote', label: 'Quote', hint: 'Call out a quotation', icon: '❝', kw: 'blockquote', run: () => run('quote') },
      { id: 'code', label: 'Code block', hint: 'Monospaced code', icon: '</>', kw: 'snippet', run: () => run('codeblock') },
      { id: 'divider', label: 'Divider', hint: 'A horizontal line', icon: '―', kw: 'hr line rule separator', run: () => run('hr') },
      { id: 'table', label: 'Table', hint: 'Rows and columns', icon: '▦', kw: 'grid', run: () => run('table') },
      { id: 'placeholder', label: 'Placeholder', hint: 'A value to fill in, e.g. {{Client name}}', icon: '{ }', kw: 'template variable field fill blank', run: () => run('placeholder') },
      { id: 'status', label: 'Status', hint: 'Coloured status lozenge', icon: '●', kw: 'lozenge label badge macro', run: () => run('status') },
      { id: 'file', label: 'Link to a file', hint: 'Refer to another note by its ID', icon: '[[ ]]', kw: 'reference id note mention', run: () => run('ref') },
      { id: 'link', label: 'Link', hint: 'A web address', icon: '↗', kw: 'url hyperlink web', run: () => run('link') },
    ];
    const NOT_IN_CELL = new Set(['h1', 'h2', 'h3', 'code', 'divider', 'table', 'text']);
    const menu = el('div', 'slashmenu hidden'); document.body.append(menu); ui.closers.push(() => menu.remove());
    let session = null, on = 0, shown = [], dismissed = -1;
    const close = () => { session = null; menu.classList.add('hidden'); };
    const draw = (view) => {
      const inCell = cellDepth(view.state.selection.$from) > 0;
      const terms = session.query.toLowerCase().split(/\s+/).filter(Boolean);
      shown = ITEMS.filter((it) => (!inCell || !NOT_IN_CELL.has(it.id)) && terms.every((t) => (it.label + ' ' + it.kw).toLowerCase().includes(t)));
      if (!shown.length && session.query.length > 5) return close();
      on = Math.min(on, Math.max(0, shown.length - 1));
      menu.replaceChildren(...(shown.length ? shown.map((it, k) => { const r = el('div', 'slrow' + (k === on ? ' on' : '')); r.append(el('b', '', it.icon), el('span', 'sltxt', it.label), el('small', '', it.hint)); r.onmousedown = (e) => { e.preventDefault(); choose(view, it); }; r.onmouseenter = () => { on = k; [...menu.children].forEach((c, j) => c.classList.toggle('on', j === k)); }; return r; }) : [el('div', 'slnone', 'No match')]));
      const c = view.coordsAtPos(view.state.selection.head);
      menu.classList.remove('hidden');
      menu.style.left = Math.max(8, Math.min(c.left, innerWidth - menu.offsetWidth - 8)) + 'px';
      const below = c.bottom + 6, h = menu.offsetHeight;
      menu.style.top = (below + h > innerHeight - 8 ? Math.max(8, c.top - h - 6) : below) + 'px';
      const cur = menu.querySelector('.slrow.on'); if (cur) cur.scrollIntoView({ block: 'nearest' });
    };
    const choose = (view, item) => {
      const from = session.from, to = view.state.selection.head; close();
      view.dispatch(view.state.tr.delete(from, to)); view.focus(); item.run();
    };
    return new Plugin({
      key: new PluginKey('slash'),
      props: {
        handleKeyDown(view, e) {
          if (!session) return false;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (shown.length) { on = (on + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length; draw(view); } return true; }
          if (e.key === 'Enter' || e.key === 'Tab') { if (shown.length) { choose(view, shown[on]); return true; } close(); return false; }
          if (e.key === 'Escape') { dismissed = session.from; close(); return true; }
          return false;
        },
        handleDOMEvents: { blur: () => { setTimeout(() => { if (session && !menu.matches(':hover')) close(); }, 120); return false; } },
      },
      view() {
        ui.closers.push(close);
        return {
          update(view, prev) {
            const sel = view.state.selection;
            if (!sel.empty) return close();
            const $h = sel.$head;
            if (!$h.parent.isTextblock || $h.parent.type.spec.code) return close();
            const before = $h.parent.textBetween(0, $h.parentOffset, null, '￼');
            const m = /(^|\s)\/([^\s/]*)$/.exec(before);
            if (!m) return close();
            const from = $h.start() + m.index + m[1].length;
            if (dismissed === from) return;
            if (!session && prev.doc === view.state.doc) return; // only open while typing, not when the cursor just lands on some "/x"
            if (!session) on = 0;
            session = { from, query: m[2] }; draw(view);
          },
          destroy: close,
        };
      },
    });
  }

  // ---- block grip: menu, select, drag ----
  function gripPlugin() {
    let grip, hoverPos = null, menuOpen = false;
    const blockAt = (view, e) => {
      const hit = view.posAtCoords({ left: e.clientX, top: e.clientY }); if (!hit) return null;
      const doc = view.state.doc, $p = doc.resolve(hit.pos);
      for (let d = $p.depth; d >= 1; d--) if (CONTAINERS.has($p.node(d - 1).type.name)) { if ($p.node(d - 1).type.name === 'blockquote' || $p.node(d - 1).type.name.startsWith('table_')) continue; return $p.before(d); }
      if (hit.inside >= 0) { const n = doc.nodeAt(hit.inside); if (n && n.isBlock) return hit.inside; }
      return null;
    };
    const place = (view, pos) => {
      const dom = view.nodeDOM(pos); if (!dom || !dom.getBoundingClientRect) return;
      const r = dom.getBoundingClientRect(), c = container.getBoundingClientRect();
      grip.style.top = r.top - c.top + container.scrollTop + 3 + 'px'; grip.style.left = Math.max(2, r.left - c.left + container.scrollLeft - 26) + 'px'; grip.classList.remove('hidden');
    };
    const nodeBlock = (view, pos) => view.state.doc.nodeAt(pos);
    const items = (view, pos) => {
      const node = nodeBlock(view, pos); if (!node) return [];
      const name = node.type.name, convertible = ['paragraph', 'heading', 'bullet_list', 'ordered_list', 'blockquote', 'code_block'].includes(name);
      const sel = () => { view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 1), 1))); };
      const turn = (cmd) => () => { sel(); run(cmd); };
      const below = (kind) => () => { const end = pos + node.nodeSize; const n = kind === 'paragraph' ? para('') : kind === 'heading' ? nt.heading.create({ level: 2 }, schema.text('Heading')) : kind === 'task' ? nt.bullet_list.create(null, nt.list_item.create({ checked: false }, para(''))) : kind === 'table' ? makeTable() : kind === 'code' ? nt.code_block.create() : nt.horizontal_rule.create(); const tr = view.state.tr.insert(end, n); tr.setSelection(Selection.near(tr.doc.resolve(end + 1), 1)); view.dispatch(tr.scrollIntoView()); view.focus(); };
      const move = (dir) => () => {
        const $p = view.state.doc.resolve(pos), parent = $p.parent, idx = $p.index();
        const sib = dir < 0 ? idx > 0 && parent.child(idx - 1) : idx < parent.childCount - 1 && parent.child(idx + 1);
        if (!sib) return;
        const tr = view.state.tr;
        if (dir < 0) { tr.delete(pos, pos + node.nodeSize); tr.insert(pos - sib.nodeSize, node); tr.setSelection(NodeSelection.create(tr.doc, pos - sib.nodeSize)); }
        else { tr.delete(pos, pos + node.nodeSize); tr.insert(pos + sib.nodeSize, node); tr.setSelection(NodeSelection.create(tr.doc, pos + sib.nodeSize)); }
        view.dispatch(tr.scrollIntoView());
      };
      const out = [
        ['Delete ' + ({ paragraph: 'paragraph', heading: 'heading', bullet_list: 'list', ordered_list: 'list', blockquote: 'quote', code_block: 'code block', table: 'table', horizontal_rule: 'divider', html_block: 'HTML block' }[name] || 'block'), '', () => { view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize).scrollIntoView()); view.focus(); }, false, true],
      ];
      out.push(['Move up', null, move(-1)], ['Move down', null, move(1)], ['Duplicate', null, () => { view.dispatch(view.state.tr.insert(pos + node.nodeSize, node.copy(node.content)).scrollIntoView()); }], 'sep');
      if (convertible) out.push({ head: 'Turn into' }, ['Paragraph', null, turn('paragraph')], ['Heading 1', null, turn('h1')], ['Heading 2', null, turn('h2')], ['Heading 3', null, turn('h3')], ['Bulleted list', null, turn('bullet')], ['Numbered list', null, turn('ordered')], ['Task list', null, turn('task')], ['Quote', null, turn('quote')], ['Code block', null, turn('codeblock')], 'sep');
      out.push({ head: 'Add below' }, ['Paragraph', null, below('paragraph')], ['Heading', null, below('heading')], ['Task list', null, below('task')], ['Table', null, below('table')], ['Code block', null, below('code')], ['Divider', null, below('divider')]);
      return out;
    };
    return new Plugin({
      props: {
        handleDOMEvents: {
          mousemove(view, e) { if (menuOpen || view.dragging) return false; const p = blockAt(view, e); if (p != null) { hoverPos = p; place(view, p); } return false; },
          mouseleave() { if (!menuOpen) setTimeout(() => { if (!menuOpen && grip && !grip.matches(':hover')) grip.classList.add('hidden'); }, 150); return false; },
        },
      },
      view(view) {
        grip = el('button', 'blkhandle hidden', '⋮⋮'); grip.type = 'button'; grip.draggable = true; grip.title = 'Click for options. Drag to move this block.'; grip.contentEditable = 'false';
        container.append(grip); ui.closers.push(() => grip.remove());
        grip.addEventListener('click', () => {
          if (hoverPos == null || !hooks.showMenu) return;
          const node = view.state.doc.nodeAt(hoverPos); if (node && node.type.spec.selectable !== false) { try { view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, hoverPos))); } catch {} }
          const r = grip.getBoundingClientRect(); menuOpen = true; hooks.showMenu(r.right + 6, r.top, items(view, hoverPos)); document.addEventListener('mousedown', () => { menuOpen = false; }, { once: true, capture: true });
        });
        grip.addEventListener('dragstart', (e) => {
          if (hoverPos == null) { e.preventDefault(); return; }
          const sel = NodeSelection.create(view.state.doc, hoverPos);
          view.dispatch(view.state.tr.setSelection(sel));
          const slice = sel.content();
          view.dragging = { slice, move: true };
          e.dataTransfer.clearData(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', fragmentToMarkdown(slice.content));
          const dom = view.nodeDOM(hoverPos); if (dom) { try { e.dataTransfer.setDragImage(dom, 12, 12); } catch {} }
          if (hooks.closeMenu) hooks.closeMenu();
        });
        grip.addEventListener('dragend', () => { view.dragging = null; });
        return { update() {}, destroy() { grip.remove(); } };
      },
    });
  }

  // ---- tables: toolbar, right-click menu ----
  function tablePlugin() {
    let bar, ops, toggle, open = false, buttons = {};
    const OPS = [
      ['Header row', 'Show the first row as a header', 'hdrRow', toggleHeader('row')], ['Header column', 'Show the first column as a header', 'hdrCol', toggleHeader('column')], '|',
      ['+ Row above', 'Insert a row above', 'rowBefore', addRowBefore], ['+ Row below', 'Insert a row below', 'rowAfter', addRowAfter], ['− Row', 'Delete this row', 'delRow', deleteRow], '|',
      ['+ Col left', 'Insert a column to the left', 'colBefore', addColumnBefore], ['+ Col right', 'Insert a column to the right', 'colAfter', addColumnAfter], ['− Col', 'Delete this column', 'delCol', deleteColumn], '|',
      ['Merge', 'Merge the selected cells (drag across cells, or Shift+click)', 'merge', mergeCells], ['Split', 'Split a merged cell', 'split', splitCell], '|',
      ['Cell colour', 'Set the background colour of the selected cells', 'color', (state, dispatch) => { if (!isInTable(state)) return false; if (dispatch) openPalette(); return true; }], '|',
      ['Delete table', 'Delete the whole table', 'delTable', deleteTable],
    ];
    const PALETTE = [['No colour', null], ['Header colour', '#eaf0ff'], ['Grey', '#f4f5f7'], ['Red', '#ffebe6'], ['Yellow', '#fffae6'], ['Green', '#e3fcef'], ['Blue', '#deebff'], ['Purple', '#eae6ff'], ['Teal', '#e6fcff'], ['Dark grey', '#c1c7d0'], ['Dark red', '#ffbdad'], ['Dark yellow', '#ffe380'], ['Dark green', '#abf5d1'], ['Dark blue', '#b3d4ff'], ['Dark purple', '#c0b6f2'], ['Dark teal', '#b3f5ff']];
    const openPalette = () => {
      closeStatus();
      const pop = el('div', 'colorpop'); pop.contentEditable = 'false';
      const now = (() => { const rc = selectedRect(view.state); const n = rc.table.nodeAt(rc.map.map[rc.top * rc.map.width + rc.left]); return n ? n.attrs.bg : null; })();
      for (const [name, hex] of PALETTE) {
        const b = el('button', 'cdot' + (hex === now ? ' on' : '')); b.type = 'button'; b.title = name; if (hex) b.style.background = hex; else b.classList.add('none');
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => { setCellAttr('bg', hex)(view.state, view.dispatch); closeStatus(); view.focus(); });
        pop.append(b);
      }
      document.body.append(pop); popover = pop;
      const r = (buttons.color || bar).getBoundingClientRect();
      pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px'; pop.style.top = Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8) + 'px';
      setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
    };
    const guard = (op, cmd) => (state, dispatch) => cmd(state, dispatch);
    const headerOn = (state, kind) => {
      if (!isInTable(state)) return false;
      const { map, table } = selectedRect(state);
      const at = kind === 'row' ? [...Array(map.width).keys()].map((c) => map.map[c]) : [...Array(map.height).keys()].map((r) => map.map[r * map.width]);
      return at.length > 0 && at.every((p) => table.nodeAt(p).type === nt.table_header);
    };
    // The bar is fixed to the editor pane: above the table when there is room, otherwise pinned to the top of the pane for as long
    // as any part of a tall table is in view, so the table options never scroll out of reach.
    const position = (view) => {
      if (!isInTable(view.state)) { open = false; ops.classList.add('hidden'); toggle.classList.remove('on'); return bar.classList.add('hidden'); }
      ops.classList.toggle('hidden', !open); toggle.classList.toggle('on', open);
      const rect = selectedRect(view.state), dom = view.nodeDOM(rect.tableStart - 1);
      if (!dom) return bar.classList.add('hidden');
      const c = container.getBoundingClientRect(); bar.style.maxWidth = Math.max(240, c.width - 24) + 'px';
      bar.classList.remove('hidden');
      const r = dom.getBoundingClientRect(), h = bar.offsetHeight || 32, w = bar.offsetWidth || 400;
      if (r.bottom < c.top + h || r.top > c.bottom - 8) return bar.classList.add('hidden');
      let top = r.top - h - 6; if (top < c.top + 4) top = c.top + 4;
      top = Math.min(top, r.bottom - h - 4); top = Math.max(top, c.top + 4);
      let left = Math.max(c.left + 4, r.left); left = Math.min(left, Math.max(c.left + 4, c.right - w - 12));
      bar.style.top = top + 'px'; bar.style.left = left + 'px';
      for (const [, , op, cmd] of OPS.filter((o) => o !== '|')) {
        buttons[op].disabled = !guard(op, cmd)(view.state);
        if (op === 'hdrRow' || op === 'hdrCol') { const on = headerOn(view.state, op === 'hdrRow' ? 'row' : 'column'); buttons[op].classList.toggle('on', on); buttons[op].setAttribute('aria-pressed', on); }
      }
    };
    const cellItems = (view) => {
      const st = view.state, can = (op) => { const o = OPS.find((x) => x[2] === op); return guard(op, o[3])(st); };
      const go = (op) => () => { const o = OPS.find((x) => x[2] === op); guard(op, o[3])(view.state, view.dispatch); view.focus(); };
      return [
        [open ? 'Hide table options' : 'Show table options', null, () => { open = !open; position(view); }], 'sep',
        [(headerOn(st, 'row') ? '✓ ' : '') + 'Header row', null, go('hdrRow')], [(headerOn(st, 'column') ? '✓ ' : '') + 'Header column', null, go('hdrCol')], 'sep',
        ['Cell colour…', null, go('color')], ['Merge selected cells', null, go('merge'), !can('merge')], ['Split cell', null, go('split'), !can('split')], 'sep',
        { head: 'Put in this cell' }, ['Bulleted list', null, () => run('bullet')], ['Numbered list', null, () => run('ordered')], ['Task list', null, () => run('task')], ['Quote', null, () => run('quote')], 'sep',
        ['Insert row above', null, go('rowBefore'), !can('rowBefore')], ['Insert row below', null, go('rowAfter')], ['Delete row', null, go('delRow'), !can('delRow')], 'sep',
        ['Insert column left', null, go('colBefore')], ['Insert column right', null, go('colAfter')], ['Delete column', null, go('delCol')], 'sep',
        ['Delete table', '', go('delTable'), false, true],
      ];
    };
    return new Plugin({
      props: {
        handleDOMEvents: {
          contextmenu(view, e) {
            const hit = view.posAtCoords({ left: e.clientX, top: e.clientY }); if (!hit) return false;
            const $p = view.state.doc.resolve(hit.pos); if (!cellDepth($p)) return false;
            if (!(view.state.selection instanceof CellSelection)) view.dispatch(view.state.tr.setSelection(TextSelection.near($p)));
            e.preventDefault(); if (hooks.showMenu) hooks.showMenu(e.clientX, e.clientY, cellItems(view)); return true;
          },
        },
      },
      view(view) {
        bar = el('div', 'tblbar hidden'); bar.contentEditable = 'false'; container.append(bar); ui.closers.push(() => bar.remove());
        toggle = el('button', 'tbltoggle', '⚙ Table options'); toggle.type = 'button'; toggle.title = 'Show or hide the table editing options';
        toggle.addEventListener('mousedown', (e) => e.preventDefault()); toggle.addEventListener('click', () => { open = !open; position(view); view.focus(); });
        ops = el('div', 'tblops hidden'); bar.append(toggle, ops);
        for (const it of OPS) {
          if (it === '|') { ops.append(el('span', 'vsep')); continue; }
          const [label, title, op, cmd] = it; const b = el('button', op === 'delTable' ? 'danger' : '', label); b.type = 'button'; b.title = title; buttons[op] = b;
          b.addEventListener('mousedown', (e) => e.preventDefault());
          b.addEventListener('click', () => { guard(op, cmd)(view.state, view.dispatch); view.focus(); });
          ops.append(b);
        }
        const again = () => position(view); container.addEventListener('scroll', again, { passive: true }); window.addEventListener('resize', again);
        return { update(v) { position(v); }, destroy() { bar.remove(); container.removeEventListener('scroll', again); window.removeEventListener('resize', again); } };
      },
    });
  }

  // ---- drag a row border to set its height ----
  function rowResizePlugin() {
    let drag = null;
    const rowAt = (view, e) => {
      const td = e.target.closest && e.target.closest('td,th'); if (!td) return null;
      const r = td.getBoundingClientRect();
      if (Math.abs(e.clientY - r.bottom) > 4 || Math.abs(e.clientX - r.right) < 7) return null;
      return td.closest('tr');
    };
    return new Plugin({
      props: {
        handleDOMEvents: {
          mousemove(view, e) { if (drag) return false; container.classList.toggle('rz-row', !!rowAt(view, e)); return false; },
          mousedown(view, e) {
            const tr = rowAt(view, e); if (!tr) return false;
            e.preventDefault();
            const pos = view.posAtDOM(tr, 0) - 1; const startH = tr.getBoundingClientRect().height, y0 = e.clientY;
            drag = { tr, pos, startH, y0, h: startH };
            const move = (ev) => { drag.h = Math.max(24, Math.round(startH + ev.clientY - y0)); tr.style.height = drag.h + 'px'; };
            const up = () => {
              document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
              const d = drag; drag = null; container.classList.remove('rz-row');
              if (Math.abs(d.h - d.startH) < 3) return;
              const node = view.state.doc.nodeAt(d.pos);
              if (node && node.type === nt.table_row) view.dispatch(view.state.tr.setNodeMarkup(d.pos, null, { ...node.attrs, height: d.h }));
            };
            document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
            return true;
          },
        },
      },
    });
  }


  // ---- keep scrolling while you drag a selection (text or table cells) toward the edge of the page ----
  function autoScrollPlugin() {
    return new Plugin({
      view(v) {
        const scroller = (() => { for (let n = v.dom.parentElement; n; n = n.parentElement) { const o = getComputedStyle(n).overflowY; if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n; } return document.scrollingElement; })();
        let down = false, x = 0, y = 0, raf = 0;
        const rect = () => (scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect());
        const tick = () => {
          raf = 0; if (!down || destroyed) return;
          const r = rect(), zone = 56; let dy = 0;
          if (y > r.bottom - zone) dy = Math.min(1.6, (y - (r.bottom - zone)) / zone) * 22;
          else if (y < r.top + zone) dy = -Math.min(1.6, ((r.top + zone) - y) / zone) * 22;
          if (dy) {
            const before = scroller.scrollTop; scroller.scrollTop += dy;
            if (scroller.scrollTop !== before) { // the page moved under a still mouse: tell the editor the pointer is now over new content
              const cy = Math.max(r.top + 3, Math.min(r.bottom - 3, y)), t = document.elementFromPoint(x, cy) || v.dom;
              const ev = new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window, clientX: x, clientY: cy, buttons: 1, button: 0 }); ev.sbAuto = true; t.dispatchEvent(ev);
            }
          }
          raf = requestAnimationFrame(tick);
        };
        const md = (e) => { if (e.button !== 0) return; down = true; x = e.clientX; y = e.clientY; if (!raf) raf = requestAnimationFrame(tick); };
        const mm = (e) => { if (!down) return; if (!e.buttons) { down = false; return; } if (!e.sbAuto) { x = e.clientX; y = e.clientY; } };
        const mu = () => { down = false; };
        v.dom.addEventListener('mousedown', md); document.addEventListener('mousemove', mm); document.addEventListener('mouseup', mu);
        return { destroy() { down = false; if (raf) cancelAnimationFrame(raf); v.dom.removeEventListener('mousedown', md); document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); } };
      },
    });
  }

  // ---- table margins: Confluence-style "+" to add a row/column at a border, and bars to select a whole row/column ----
  function insertLinesPlugin() {
    return new Plugin({
      view(v) {
        const dot = el('button', 'tinsert hidden', '+'); dot.type = 'button'; dot.contentEditable = 'false';
        const line = el('div', 'tinsert-line hidden');
        const rowH = el('div', 'tsel tsel-row hidden'), colH = el('div', 'tsel tsel-col hidden');
        rowH.title = 'Select this row'; colH.title = 'Select this column';
        document.body.append(line, dot, rowH, colH); ui.closers.push(() => { dot.remove(); line.remove(); rowH.remove(); colH.remove(); });
        let target = null, hit = null;
        const hide = () => { target = null; hit = null; for (const n of [dot, line, rowH, colH]) n.classList.add('hidden'); };
        const tablePosOf = (tbl) => { try { const p = v.posAtDOM(tbl, 0); const $p = v.state.doc.resolve(p); for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === nt.table) return { node: $p.node(d), pos: $p.before(d) }; } catch {} return null; };
        const colEdges = (tbl) => { const r = tbl.getBoundingClientRect(); const out = [r.left]; for (const c of tbl.rows[0].cells) { const cr = c.getBoundingClientRect(), n = c.colSpan || 1; for (let k = 1; k <= n; k++) out.push(cr.left + cr.width * k / n); } return out; };
        const move = (e) => {
          if (destroyed || e.buttons) return hide();
          if (e.target === dot || e.target === rowH || e.target === colH) return;
          const cr = container.getBoundingClientRect(); let best = null;
          const x = e.clientX, y = e.clientY;
          if (x < cr.left || x > cr.right || y < cr.top || y > cr.bottom) return hide();
          for (const wrap of v.dom.querySelectorAll(':scope > .tableWrapper')) {
            const tbl = wrap.querySelector('table'); if (!tbl || !tbl.rows.length) continue;
            const r = tbl.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), right = Math.min(r.right, wr.right);
            if (x < r.left - 32 || x > right + 4 || y < r.top - 32 || y > r.bottom + 4) continue;
            const rows = [...tbl.rows], rb = rows.map((tr) => tr.getBoundingClientRect());
            let ri = rb.findIndex((q) => y >= q.top && y < q.bottom); if (ri < 0) ri = y < r.top ? 0 : rows.length - 1;
            const ce = colEdges(tbl); let ci = ce.findIndex((ex, k) => k < ce.length - 1 && x >= ex && x < ce[k + 1]); if (ci < 0) ci = x < r.left ? 0 : ce.length - 2;
            best = { tbl, r, rb, ce, ri, ci, right };
            best.inRows = x <= r.left + 6 && y >= r.top - 4 && y <= r.bottom + 4;
            best.inCols = y <= r.top + 6 && x >= r.left - 4 && x <= right + 4;
            break;
          }
          if (!best) return hide();
          const { tbl, r, rb, ce, ri, ci, right } = best; hit = { tbl, ri, ci };
          // select-bars for the row / column under the pointer
          // bars are clipped to the editor's visible area so they never float over the toolbar
          const clip = (a, b, lo, hi) => { const A = Math.max(a, lo), B = Math.min(b, hi); return B - A >= 6 ? [A, B - A] : null; };
          const rv = clip(rb[ri].top + 2, rb[ri].bottom - 2, cr.top + 2, cr.bottom - 2), cv = clip(ce[ci] + 2, Math.min(ce[ci + 1], right) - 2, cr.left + 2, cr.right - 2);
          rowH.classList.toggle('hidden', !rv || r.left - 9 < cr.left); colH.classList.toggle('hidden', !cv || r.top - 9 < cr.top);
          if (rv) Object.assign(rowH.style, { left: (r.left - 9) + 'px', top: rv[0] + 'px', height: rv[1] + 'px' });
          if (cv) Object.assign(colH.style, { left: cv[0] + 'px', top: (r.top - 9) + 'px', width: cv[1] + 'px' });
          // the "+" only when the pointer is in the margin beside a row border / above a column border
          target = null; dot.classList.add('hidden'); line.classList.add('hidden');
          if (best.inRows && x < r.left - 6) {
            const edges = [r.top, ...rb.map((q) => q.bottom)]; let i = 0; edges.forEach((ey, k) => { if (Math.abs(ey - y) < Math.abs(edges[i] - y)) i = k; });
            if (edges[i] - 9 >= cr.top && edges[i] + 9 <= cr.bottom && r.left - 30 >= cr.left && !(i === 0 && [...tbl.rows[0].cells].every((c) => c.tagName === 'TH'))) {
              target = { kind: 'row', tbl, i }; dot.classList.remove('hidden'); line.classList.remove('hidden');
              dot.style.left = (r.left - 30) + 'px'; dot.style.top = (edges[i] - 9) + 'px';
              Object.assign(line.style, { left: r.left + 'px', top: (edges[i] - 1) + 'px', width: r.width + 'px', height: '2px' });
            }
          } else if (best.inCols && y < r.top - 6 && r.top - 30 >= cr.top) {
            let i = 0; ce.forEach((ex, k) => { if (Math.abs(ex - x) < Math.abs(ce[i] - x)) i = k; });
            target = { kind: 'col', tbl, i }; dot.classList.remove('hidden'); line.classList.remove('hidden');
            dot.style.left = (ce[i] - 9) + 'px'; dot.style.top = (r.top - 30) + 'px';
            Object.assign(line.style, { left: (ce[i] - 1) + 'px', top: r.top + 'px', width: '2px', height: r.height + 'px' });
          }
        };
        const add = () => {
          if (!target) return; const { kind, i, tbl } = target; const tp = tablePosOf(tbl); hide(); if (!tp) return;
          const map = TableMap.get(tp.node), start = tp.pos + 1;
          let cellPos, cmd;
          if (kind === 'row') { const before = i < map.height, row = before ? i : map.height - 1; cellPos = start + map.map[row * map.width]; cmd = before ? addRowBefore : addRowAfter; }
          else { const before = i < map.width, col = before ? i : map.width - 1; cellPos = start + map.map[col]; cmd = before ? addColumnBefore : addColumnAfter; }
          v.focus(); v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.doc.resolve(cellPos + 1))));
          cmd(v.state, v.dispatch);
        };
        const pick = (kind) => () => {
          if (!hit) return; const tp = tablePosOf(hit.tbl); if (!tp) return; const map = TableMap.get(tp.node), start = tp.pos + 1;
          const idx = kind === 'row' ? Math.min(hit.ri, map.height - 1) : Math.min(hit.ci, map.width - 1);
          const cellPos = kind === 'row' ? start + map.map[idx * map.width] : start + map.map[idx];
          const $c = v.state.doc.resolve(cellPos);
          v.focus(); v.dispatch(v.state.tr.setSelection(kind === 'row' ? CellSelection.rowSelection($c) : CellSelection.colSelection($c)));
        };
        for (const n of [dot, rowH, colH]) n.addEventListener('mousedown', (e) => e.preventDefault());
        dot.addEventListener('click', add); rowH.addEventListener('click', pick('row')); colH.addEventListener('click', pick('col'));
        document.addEventListener('mousemove', move); ui.closers.push(() => document.removeEventListener('mousemove', move));
        const leave = () => setTimeout(() => { if (![dot, rowH, colH].some((n) => n.matches(':hover'))) hide(); }, 60); container.addEventListener('mouseleave', leave);
        return { update() { if (hit && !hit.tbl.isConnected) hide(); }, destroy() { document.removeEventListener('mousemove', move); dot.remove(); line.remove(); rowH.remove(); colH.remove(); } };
      },
    });
  }

  // ---- formatting toolbar (in the app's #fmtbar) ----
  function toolbarPlugin() {
    const bar = hooks.toolbar; let btns = [], dds = []; const MARK_OF = { bold: 'strong', italic: 'em', strike: 'strike', code: 'code' };
    const svg = (inner) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
    const dot = (y) => `<circle cx="3" cy="${y}" r="1.1" fill="currentColor" stroke="none"/>`, num = (y, n) => `<text x="1" y="${y}" font-size="5.5" font-weight="700" fill="currentColor" stroke="none">${n}</text>`;
    const IC = {
      paragraph: svg('<path d="M10 2.5v11M12.5 2.5v11M10 2.5H7a3 3 0 000 6h3"/>'),
      h1: '<b class="gl">H1</b>', h2: '<b class="gl">H2</b>', h3: '<b class="gl">H3</b>', h4: '<b class="gl">H4</b>', h5: '<b class="gl">H5</b>', h6: '<b class="gl">H6</b>',
      left: svg('<path d="M2 3.5h12M2 6.8h7.5M2 10.1h12M2 13.4h7.5"/>'), center: svg('<path d="M2 3.5h12M4.2 6.8h7.6M2 10.1h12M4.2 13.4h7.6"/>'), right: svg('<path d="M2 3.5h12M6.5 6.8h7.5M2 10.1h12M6.5 13.4h7.5"/>'),
      bullet: svg(dot(4) + dot(8) + dot(12) + '<path d="M6.5 4H14M6.5 8H14M6.5 12H14"/>'),
      ordered: svg(num(5.5, 1) + num(9.5, 2) + num(13.5, 3) + '<path d="M6.5 4H14M6.5 8H14M6.5 12H14"/>'),
      task: svg('<rect x="1.8" y="2.4" width="4.4" height="4.4" rx="1"/><path d="M2.8 4.7l1 1 1.6-1.9"/><rect x="1.8" y="9.2" width="4.4" height="4.4" rx="1"/><path d="M8.5 4.6H14M8.5 11.4H14"/>'),
      none: svg('<path d="M2 3.5h12M2 6.8h12M2 10.1h12M2 13.4h12" opacity=".5"/>'),
    };
    const blockLabel = ($from) => { const n = $from.parent; if (n.type === nt.heading) return 'Heading ' + n.attrs.level; if (n.type === nt.code_block) return 'Code'; return 'Normal text'; };
    const listKind = ($from) => { const d = listDepth($from); if (!d) return null; const l = $from.node(d); return l.type === nt.ordered_list ? 'ordered' : l.firstChild.attrs.checked !== null ? 'task' : 'bullet'; };
    const alignNow = (state) => { const t = alignTargets(state); return t.length ? (t[0][0].attrs.align || 'left') : null; };
    const defs = [
      ['B', 'Bold (⌘B)', 'bold'], ['I', 'Italic (⌘I)', 'italic'], ['S', 'Strikethrough', 'strike'], ['</>', 'Inline code (⌘E)', 'code'], ['Link', 'Link', 'link'], '|',
      { dd: 'text', title: 'Text style', label: 'Normal text', items: (st) => { const cur = blockLabel(st.selection.$from); return [['Normal text', 'paragraph'], ['Heading 1', 'h1'], ['Heading 2', 'h2'], ['Heading 3', 'h3'], ['Heading 4', 'h4'], ['Heading 5', 'h5'], ['Heading 6', 'h6']].map(([l, c]) => [l, l === cur ? '✓' : null, () => run(c), false, false, IC[c]]); } },
      { dd: 'align', title: 'Text alignment', label: '≡', items: (st) => { const cur = alignNow(st), off = !cur; return [['Align left', 'left', 'alignLeft'], ['Align centre', 'center', 'alignCenter'], ['Align right', 'right', 'alignRight']].map(([l, k, c]) => [l, k === cur ? '✓' : null, () => run(c), off, false, IC[k]]); } },
      ['@bullet', 'Bulleted list (⇧⌘8)', 'bullet'], ['@ordered', 'Numbered list (⇧⌘7)', 'ordered'], ['@task', 'Task list (⇧⌘9)', 'task'],
      ['❝', 'Quote', 'quote'], ['▤ Code', 'Code block', 'codeblock'], '|',
      ['▦ Table', 'Insert a table', 'table'], ['● Status', 'Insert a Status lozenge, or turn the selected text into one (select a status and press again to turn it back into text)', 'status'], ['{{ }}', 'Make the selected text (or cells) a placeholder, or turn a selected placeholder back into text', 'placeholder'], ['[[ ]]', 'Link to a file by ID (⌘K)', 'ref'], ['―', 'Divider', 'hr'], '|',
      ['↶', 'Undo (⌘Z)', 'undo'], ['↷', 'Redo (⇧⌘Z)', 'redo'],
    ];
    return new Plugin({
      view(view) {
        if (!bar) return {};
        bar.querySelectorAll('[data-ed]').forEach((n) => n.remove());
        const frag = document.createDocumentFragment();
        const paintDd = ({ b, d }, state) => {
          const $f = state.selection.$from; let icon, text = '', on = false;
          if (d.dd === 'text') { text = blockLabel($f); on = text !== 'Normal text'; icon = IC.paragraph; }
          else if (d.dd === 'list') { const k = listKind($f); icon = IC[k || 'bullet']; on = !!k; }
          else { const a = alignNow(state); icon = IC[a || 'left']; on = a === 'center' || a === 'right'; b.disabled = !a; }
          b.innerHTML = icon + (text ? `<span>${text}</span>` : '') + '<span class="car">▾</span>'; b.classList.toggle('on', on);
        };
        for (const d of defs) {
          if (d === '|') { const s = el('span', 'vsep'); s.dataset.ed = '1'; frag.append(s); continue; }
          if (d.dd) {
            const b = el('button', 'dd', ''); b.type = 'button'; b.title = d.title; b.dataset.ed = '1';
            b.addEventListener('mousedown', (e) => e.preventDefault());
            b.addEventListener('click', () => { if (!hooks.showMenu) return; const r = b.getBoundingClientRect(); hooks.showMenu(r.left, r.bottom + 4, d.items(view.state)); });
            const entry = { b, d }; paintDd(entry, view.state); frag.append(b); dds.push(entry); continue;
          }
          const [label, title, name] = d; const markName = MARK_OF[name]; const b = el('button', label[0] === '@' ? 'ic' : '', label[0] === '@' ? '' : label); if (label[0] === '@') b.innerHTML = IC[label.slice(1)]; b.type = 'button'; b.title = title; b.dataset.ed = '1';
          b.addEventListener('mousedown', (e) => e.preventDefault()); b.addEventListener('click', () => run(name));
          if (name === 'bold') b.style.fontWeight = '700'; if (name === 'italic') b.style.fontStyle = 'italic'; if (name === 'strike') b.style.textDecoration = 'line-through';
          frag.append(b); btns.push({ b, name, markName });
        }
        bar.prepend(frag);
        return {
          update(v) {
            const { from, $from, to, empty } = v.state.selection;
            for (const dd of dds) paintDd(dd, v.state);
            for (const { b, name, markName } of btns) {
              let on = false;
              if (markName) on = empty ? !!(v.state.storedMarks || $from.marks()).some((m) => m.type === mt[markName]) : v.state.doc.rangeHasMark(from, to, mt[markName]);
              else if (name === 'status') on = !!(v.state.selection.node && v.state.selection.node.type === nt.status);
              else if (name === 'placeholder') on = selectedPlaceholders(v.state).length > 0;
              else if (name === 'bullet' || name === 'ordered' || name === 'task') on = listKind($from) === name;
              else if (name === 'quote') on = !!findAncestor($from, (n) => n.type === nt.blockquote);
              else if (name === 'codeblock') on = $from.parent.type === nt.code_block;
              b.classList.toggle('on', on);
            }
          },
          destroy() { bar.querySelectorAll('[data-ed]').forEach((n) => n.remove()); },
        };
      },
    });
  }

  // ---- status popover ----
  function openStatus(pos) {
    closeStatus();
    const node = view.state.doc.nodeAt(pos); if (!node || node.type !== nt.status) return;
    const pop = el('div', 'statuspop'); pop.contentEditable = 'false';
    const text = el('input'); text.value = node.attrs.text === 'STATUS' ? '' : node.attrs.text; text.placeholder = 'Status text'; text.maxLength = 30; text.spellcheck = false;
    const colors = el('div', 'spcolors');
    const sub = el('input'); sub.type = 'checkbox'; sub.checked = node.attrs.subtle;
    const set = (attrs) => { const n = view.state.doc.nodeAt(pos); if (!n || n.type !== nt.status) return closeStatus(); view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...n.attrs, ...attrs })); };
    for (const c of STATUS_COLORS) {
      const b = el('button', 'spdot'); b.type = 'button'; b.title = c[0].toUpperCase() + c.slice(1); const chip = el('span', 'status'); chip.dataset.status = c; b.append(chip);
      if (c === node.attrs.color) b.classList.add('on');
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => { colors.querySelectorAll('.spdot').forEach((x) => x.classList.toggle('on', x === b)); set({ color: c }); });
      colors.append(b);
    }
    const subL = el('label', 'spsub'); subL.append(sub, document.createTextNode(' Subtle'));
    const rm = el('button', 'sprm', 'Remove'); rm.type = 'button';
    pop.append(text, colors, subL, rm); document.body.append(pop); popover = pop;
    const dom = view.nodeDOM(pos), r = dom.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px'; pop.style.top = Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8) + 'px';
    text.addEventListener('input', () => set({ text: text.value || 'STATUS' }));
    sub.addEventListener('change', () => set({ subtle: sub.checked }));
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); closeStatus(); view.focus(); const n = view.state.doc.nodeAt(pos); if (n) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 1), 1))); } });
    rm.addEventListener('click', () => { const n = view.state.doc.nodeAt(pos); closeStatus(); if (n) view.dispatch(view.state.tr.delete(pos, pos + n.nodeSize)); view.focus(); });
    text.focus(); text.select();
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
  }
  function openPlaceholder(pos) {
    closeStatus();
    const node = view.state.doc.nodeAt(pos); if (!node || node.type !== nt.placeholder) return;
    const pop = el('div', 'statuspop'); pop.contentEditable = 'false';
    const text = el('input'); text.value = node.attrs.text === 'Placeholder' ? '' : node.attrs.text; text.placeholder = 'What goes here? e.g. Client name'; text.spellcheck = false;
    const rm = el('button', 'sprm', 'Remove'); rm.type = 'button';
    const toText = el('button', 'sprm sprc', 'Convert to text'); toText.type = 'button';
    pop.append(text, toText, rm); document.body.append(pop); popover = pop;
    const r = view.nodeDOM(pos).getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px'; pop.style.top = Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8) + 'px';
    text.addEventListener('input', () => { const n = view.state.doc.nodeAt(pos); if (!n || n.type !== nt.placeholder) return closeStatus(); view.dispatch(view.state.tr.setNodeMarkup(pos, null, { text: text.value.replace(/[{}\n]/g, '') || 'Placeholder' })); });
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); closeStatus(); view.focus(); const n = view.state.doc.nodeAt(pos); if (n) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + n.nodeSize), 1))); } });
    rm.addEventListener('click', () => { const n = view.state.doc.nodeAt(pos); closeStatus(); if (n) view.dispatch(view.state.tr.delete(pos, pos + n.nodeSize)); view.focus(); });
    toText.addEventListener('click', () => { const n = view.state.doc.nodeAt(pos); closeStatus(); if (n && n.type === nt.placeholder) placeholdersToText([[n, pos]]); });
    text.focus(); text.select();
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
  }
  const outside = (e) => { if (popover && !popover.contains(e.target) && !(e.target.closest && e.target.closest('.status, .ph'))) closeStatus(); };
  function closeStatus() { if (popover) { popover.remove(); popover = null; document.removeEventListener('mousedown', outside, true); } }

  // ---- the view ----
  const emit = () => { timer = null; if (!destroyed && hooks.onChange) hooks.onChange(getMarkdown(), getRich()); };
  view = new EditorView(container, {
    state,
    nodeViews: { list_item: (n, v, g) => new ListItemView(n, v, g), placeholder: placeholderView(), status: statusView(hooks), ref: refView(hooks), image: imageView(hooks), html_block: htmlBlockView() },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr);
      view.updateState(next);
      if (tr.docChanged) { if (timer) clearTimeout(timer); timer = setTimeout(emit, 120); }
    },
    handleClickOn(v, pos, node, nodePos, event, direct) {
      if (node.type === nt.status) { openStatus(nodePos); return true; }
      if (node.type === nt.placeholder) { view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, nodePos))); openPlaceholder(nodePos); return true; }
      if (node.type === nt.ref) { if (hooks.openRef) hooks.openRef(node.attrs.id); return true; }
      return false;
    },
    handleKeyDown(v, e) { if (e.key === 'Escape') { if (hooks.closeMenu) hooks.closeMenu(); closeStatus(); } return false; },
    clipboardTextSerializer: (slice) => fragmentToMarkdown(slice.content),
    clipboardSerializer: confSer,
    transformPastedHTML,
    handlePaste(v, event) {
      const cd = event.clipboardData; if (!cd) return false;
      const html = cd.getData('text/html'), text = cd.getData('text/plain');
      if (html || !text || !MD_HINT.test(text)) return false;
      const frag = markdownToFragment(text); if (!frag) return false;
      v.dispatch(v.state.tr.replaceSelection(new Slice(frag, frag.childCount > 1 || (frag.firstChild && !frag.firstChild.isTextblock) ? 0 : 1, frag.childCount > 1 || (frag.firstChild && !frag.firstChild.isTextblock) ? 0 : 1)).scrollIntoView());
      return true;
    },
    attributes: { spellcheck: 'true' },
  });
  container.classList.add('sb-editor');
  // a note this app saved earlier with HTML in it is rewritten as plain Markdown (its formatting moves to the sidecar)
  if (hasLegacyHtml(view.state.doc, ctx)) setTimeout(() => { if (!destroyed && hooks.onChange) hooks.onChange(getMarkdown(), getRich()); }, 0);

  // ---- Copy for Confluence ----
  const confluenceHtml = (fragment) => { const div = document.createElement('div'); div.append(confSer.serializeFragment(fragment, { document })); return div.innerHTML; };
  const plainMarkdown = () => { const sel = view.state.selection; return sel.empty ? getMarkdown() : fragmentToMarkdown(sel.content().content); };
  async function copyForConfluence() {
    let html, text;
    try {
      const sel = view.state.selection, frag = sel.empty ? view.state.doc.content : sel.content().content;
      html = confluenceHtml(frag); text = fragmentToMarkdown(frag);
    } catch (e) { console.error('Copy for Confluence: building the HTML failed', e); return false; }
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
      return true;
    } catch (e) { console.warn('Copy for Confluence: clipboard API refused, trying the copy command', e); }
    // fallback: put the HTML on the clipboard through a real copy event (works when the async clipboard API is refused)
    try {
      let done = false;
      const h = (ev) => { ev.clipboardData.setData('text/html', html); ev.clipboardData.setData('text/plain', text); ev.preventDefault(); done = true; };
      document.addEventListener('copy', h, true);
      const ok = document.execCommand('copy'); document.removeEventListener('copy', h, true);
      return !!(ok && done);
    } catch (e) { console.error('Copy for Confluence: fallback failed', e); return false; }
  }
  // ---- find & replace API used by the app's find bar ----
  const fstate = () => findKey.getState(view.state), fres = () => { const f = fstate(); return { count: f.matches.length, index: f.cur }; };
  const reveal = () => {
    const f = fstate(), m = f.matches[f.cur]; if (!m) return;
    try { const c = view.coordsAtPos(m.from), pr = container.getBoundingClientRect(); if (c.top < pr.top + 60 || c.bottom > pr.bottom - 60) container.scrollTop += c.top - pr.top - pr.height / 3; } catch {}
  };
  const find = {
    set(q, cs) {
      const st = view.state, matches = findMatches(st.doc, q, cs); let cur = matches.findIndex((m) => m.from >= st.selection.from); if (cur < 0) cur = 0;
      view.dispatch(st.tr.setMeta(findKey, { q, cs, cur })); reveal(); return fres();
    },
    step(dir) { const f = fstate(), n = f.matches.length; if (!n) return fres(); view.dispatch(view.state.tr.setMeta(findKey, { cur: (f.cur + dir + n) % n })); reveal(); return fres(); },
    replace(text) {
      const f = fstate(), m = f.matches[f.cur]; if (!m) return fres();
      view.dispatch(view.state.tr.insertText(text, m.from, m.to).setMeta(findKey, { cur: f.cur })); reveal(); return fres();
    },
    replaceAll(text) {
      const f = fstate(), n = f.matches.length; if (!n) return 0;
      const tr = view.state.tr; for (const m of [...f.matches].reverse()) tr.insertText(text, m.from, m.to);
      view.dispatch(tr); return n;
    },
    clear() { view.dispatch(view.state.tr.setMeta(findKey, { q: '', cs: false, cur: 0 })); },
  };
  const selectedText = () => { const { from, to, empty } = view.state.selection; if (empty || to - from > 120) return ''; const t = view.state.doc.textBetween(from, to, ' ', ' '); return /\n/.test(t) ? '' : t; };
  return {
    find, selectedText,
    view, getMarkdown, getRich, plainMarkdown, flush() { if (timer) { clearTimeout(timer); emit(); } },
    setWide(w) { container.classList.toggle('narrow', !w); },
    focus() { view.focus(); },
    copyForConfluence,
    destroy() { destroyed = true; if (timer) clearTimeout(timer); closeStatus(); ui.closers.forEach((f) => { try { f(); } catch {} }); view.destroy(); container.classList.remove('sb-editor'); },
  };
}

// Markdown text -> what Confluence should receive when pasting (used when copying from the raw Edit tab)
export function markdownToConfluence(md, hooks = {}) {
  const frag = markdownToFragment(md); if (!frag) return null;
  const div = document.createElement('div'); div.append(confluenceSerializer(hooks).serializeFragment(frag, { document }));
  return div.innerHTML;
}

// Markdown -> ProseMirror document, using marked's lexer.
// Every top-level block remembers its original text (WeakMap: node -> { src, gap }). If a block is not touched the serializer writes
// that text back exactly, so opening a note and editing one paragraph changes nothing else in the file.
import { marked } from 'marked';
import { Mark } from 'prosemirror-model';
import { DOMParser as PMDOMParser } from 'prosemirror-model';
import { schema, STATUS_COLORS, hashText } from './schema.js';

// inline extensions: [[EC-03]] and <span data-status="green">DONE</span>
marked.use({ extensions: [
  { name: 'ref', level: 'inline', start(src) { const i = src.indexOf('[['); return i < 0 ? undefined : i; }, tokenizer(src) { const m = /^\[\[([A-Z][A-Z0-9]{1,5}-\d+)\]\]/.exec(src); if (m) return { type: 'ref', raw: m[0], id: m[1] }; } },
  { name: 'placeholder', level: 'inline', start(src) { const i = src.indexOf('{{'); return i < 0 ? undefined : i; }, tokenizer(src) { const m = /^\{\{([^{}\n]+)\}\}/.exec(src); if (m && m[1].trim()) return { type: 'placeholder', raw: m[0], text: m[1].trim() }; } },
  { name: 'status', level: 'inline', start(src) { const i = src.indexOf('<span data-status'); return i < 0 ? undefined : i; },
    tokenizer(src) { const m = /^<span data-status="(grey|blue|cyan|mint|green|yellow|orange|red|pink|purple)"( data-subtle(?:="[^"]*")?)?>([^<]*)<\/span>/.exec(src); if (m) return { type: 'status', raw: m[0], color: m[1], subtle: !!m[2], text: decode(m[3]) }; } },
] });

const decode = (s) => String(s == null ? '' : s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

// ----- special HTML blocks -----
export function classify(raw) {
  const t = raw.trim();
  if (/^<(p|h[1-6])\s+align="(?:left|center|right)">[\s\S]*<\/\1>$/i.test(t) && !/\n[ \t]*\n/.test(t) && !/<\/?(p|h[1-6]|div|ul|ol|li|table|blockquote|pre)[\s>]/i.test(t.replace(/^<[^>]+>|<\/[^>]+>$/g, ''))) return 'alignblock';
  if (/^<table[\s>][\s\S]*<\/table>$/i.test(t) && !/\n[ \t]*\n/.test(t)) return 'htmltable';
  return null;
}

// ----- inline -----
const mk = (name, attrs) => schema.marks[name].create(attrs);
function pushText(out, text, marks) {
  text = String(text).replace(/\s*\n\s*/g, ' ');
  if (!text) return;
  out.push(schema.text(text, Mark.setFrom(marks)));
}
export function inlines(tokens, marks = []) {
  const out = [];
  for (const t of tokens || []) {
    switch (t.type) {
      case 'text': if (t.tokens && t.tokens.length) out.push(...inlines(t.tokens, marks)); else pushText(out, t.raw != null ? t.raw : decode(t.text), marks); break;
      case 'escape': pushText(out, decode(t.text), marks); break;
      case 'strong': out.push(...inlines(t.tokens, [...marks, mk('strong')])); break;
      case 'em': out.push(...inlines(t.tokens, [...marks, mk('em')])); break;
      case 'del': out.push(...inlines(t.tokens, [...marks, mk('strike')])); break;
      case 'codespan': pushText(out, decode(t.text), [...marks.filter((m) => m.type.name === 'link'), mk('code')]); break;
      case 'br': out.push(schema.node('hard_break')); break;
      case 'link': out.push(...inlines(t.tokens, [...marks, mk('link', { href: t.href, title: t.title || null })])); break;
      case 'image': out.push(schema.node('image', { src: t.href, alt: decode(t.text || ''), title: t.title || null })); break;
      case 'html': if (/^<br\s*\/?>$/i.test(t.raw.trim())) out.push(schema.node('hard_break')); else pushText(out, t.raw, marks); break;
      case 'status': out.push(schema.node('status', { color: STATUS_COLORS.includes(t.color) ? t.color : 'grey', text: t.text || 'STATUS', subtle: !!t.subtle })); break;
      case 'placeholder': out.push(schema.node('placeholder', { text: t.text })); break;
      case 'ref': out.push(schema.node('ref', { id: t.id })); break;
      default: pushText(out, t.raw || t.text || '', marks);
    }
  }
  return out;
}
const para = (tokens) => schema.node('paragraph', null, inlines(tokens));

// ----- blocks -----
function listNode(t) {
  const items = t.items.map((it) => {
    const blocks = blocksOf(it.tokens);
    if (!blocks.length || blocks[0].type.name !== 'paragraph') blocks.unshift(schema.node('paragraph'));
    return schema.node('list_item', { checked: it.task ? !!it.checked : null }, blocks);
  });
  return t.ordered ? schema.node('ordered_list', { order: t.start === '' || t.start == null ? 1 : +t.start }, items) : schema.node('bullet_list', null, items);
}
function tableNode(t) {
  const cell = (c, header, align) => schema.node(header ? 'table_header' : 'table_cell', { align: align || null }, [para(c.tokens)]);
  const rows = [schema.node('table_row', null, t.header.map((c, i) => cell(c, true, t.align[i])))];
  for (const r of t.rows) rows.push(schema.node('table_row', null, r.map((c, i) => cell(c, false, t.align[i]))));
  return schema.node('table', null, rows);
}
// <table> from the note (merged cells, widths, rich cells)
export function htmlTableNode(raw) {
  const doc = new window.DOMParser().parseFromString(raw, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed').forEach((e) => e.remove());
  const table = doc.querySelector('table'); if (!table) return null;
  // column widths from <colgroup> go onto the cells of that column
  const widths = [...table.querySelectorAll(':scope > colgroup > col')].map((c) => parseFloat((c.style && c.style.width) || c.getAttribute('width') || '') || 0);
  if (widths.some(Boolean)) {
    const occupied = [];
    [...table.rows].forEach((tr, r) => {
      occupied[r] = occupied[r] || []; let c = 0;
      for (const cell of tr.cells) {
        while (occupied[r][c]) c++;
        const cs = Math.max(1, +cell.getAttribute('colspan') || 1), rs = Math.max(1, +cell.getAttribute('rowspan') || 1);
        for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) (occupied[r + i] = occupied[r + i] || [])[c + j] = true;
        const w = []; for (let j = 0; j < cs; j++) w.push(Math.round(widths[c + j] || 0));
        if (w.every(Boolean)) cell.setAttribute('data-colwidth', w.join(','));
        c += cs;
      }
    });
  }
  const wrap = doc.createElement('div'); wrap.append(table);
  const parsed = PMDOMParser.fromSchema(schema).parse(wrap);
  let found = null; parsed.forEach((n) => { if (n.type.name === 'table') found = n; });
  return found;
}
// <p align="center">…</p> / <h2 align="right">…</h2>
function alignedNode(raw) {
  const m = /^<(p|h([1-6]))\s+align="(left|center|right)">([\s\S]*)<\/\1>$/i.exec(raw.trim()); if (!m) return null;
  const wrap = document.createElement('div'); wrap.innerHTML = m[4];
  const top = m[2] ? schema.nodes.heading.create({ level: +m[2], align: m[3] === 'left' ? null : m[3] }) : schema.nodes.paragraph.create({ align: m[3] === 'left' ? null : m[3] });
  return PMDOMParser.fromSchema(schema).parse(wrap, { topNode: top, preserveWhitespace: false });
}
function blockNode(t) {
  switch (t.type) {
    case 'heading': return schema.node('heading', { level: Math.min(6, t.depth) }, inlines(t.tokens));
    case 'paragraph': case 'text': return para(t.tokens || [{ type: 'text', raw: t.raw, text: t.text }]);
    case 'code': return schema.node('code_block', { lang: (t.lang || '').trim().split(/\s+/)[0] }, t.text ? [schema.text(t.text)] : []);
    case 'blockquote': { const b = blocksOf(t.tokens); return schema.node('blockquote', null, b.length ? b : [schema.node('paragraph')]); }
    case 'list': return listNode(t);
    case 'hr': return schema.node('horizontal_rule');
    case 'table': return tableNode(t);
    case 'html': { const k = classify(t.raw); if (k === 'htmltable') { const n = htmlTableNode(t.raw); if (n) return n; } if (k === 'alignblock') { const n = alignedNode(t.raw); if (n) return n; } return schema.node('html_block', { raw: t.raw.replace(/\n+$/, '') }); }
    case 'space': return null;
    default: return schema.node('html_block', { raw: (t.raw || '').replace(/\n+$/, '') });
  }
}
function blocksOf(tokens) { const out = []; for (const t of tokens || []) { const n = blockNode(t); if (n) out.push(n); } return out; }

// top-level: a sequence of {tok, src, gap}
function build(items, st) {
  const out = [];
  for (const it of items) {
    const n = blockNode(it.tok); if (!n) continue;
    st.orig.set(n, { src: it.src, gap: it.gap });
    out.push(n);
  }
  for (let k = 0; k < out.length; k++) { const o = st.orig.get(out[k]); if (o) o.next = out[k + 1] || null; } // who followed whom in the file
  return { nodes: out };
}

// -> { doc, orig, lead, tailGap } or null when the file cannot be read back exactly (then the editor stays read-only)
// marked drops some text from its token list (link reference definitions). Put it back as raw tokens so nothing is lost.
function recover(toks, md) {
  let cur = 0; const out = [];
  const stray = (text) => { if (!text) return; out.push(text.trim() ? { type: 'def', raw: text } : { type: 'space', raw: text }); };
  for (const t of toks) {
    const idx = md.indexOf(t.raw, cur);
    if (idx < 0) return null;
    stray(md.slice(cur, idx)); out.push(t); cur = idx + t.raw.length;
  }
  stray(md.slice(cur));
  return out;
}
export function parseMarkdown(md) {
  let toks = marked.lexer(md);
  if (toks.map((t) => t.raw).join('') !== md) { toks = recover(toks, md); if (!toks) return null; }
  let lead = ''; const items = [];
  for (const t of toks) {
    if (t.type === 'space') { if (items.length) items[items.length - 1].gap += t.raw; else lead += t.raw; continue; }
    const nl = t.raw.match(/\n*$/)[0];
    items.push({ tok: t, src: t.raw.slice(0, t.raw.length - nl.length), gap: nl });
  }
  const st = { i: 0, orig: new WeakMap() };
  const { nodes } = build(items, st);
  const last = items.length ? items[items.length - 1].gap : '\n';
  const doc = schema.node('doc', null, nodes.length ? nodes : [schema.node('paragraph')]);
  return { doc, orig: st.orig, lead, tailGap: last };
}
// for paste: Markdown text -> nodes (no exact-text bookkeeping needed)
export function markdownToFragment(md) { const r = parseMarkdown(md.replace(/\r\n/g, '\n').replace(/^\n+/, '') + '\n'); return r ? r.doc.content : null; }

// Put the rich formatting from the sidecar back onto the plain-Markdown document.
// A block is matched by the fingerprint of its text (so it survives other parts of the file being edited, even by Claude);
// if its own text changed, only formatting that does not depend on the text (alignment, table layout and colours) is carried over.
export function applyRich(parsed, rich) {
  if (!parsed || !rich || !Array.isArray(rich.blocks) || !rich.blocks.length) return parsed;
  const nodes = []; parsed.doc.forEach((n) => nodes.push(n));
  const hashes = nodes.map((n) => { const o = parsed.orig.get(n); return o ? hashText(o.src) : null; });
  const used = new Set();
  const same = (a, b) => a.type === b.type && (a.type.name !== 'heading' || a.attrs.level === b.attrs.level);
  const dims = (t) => { const r = []; t.forEach((row) => r.push(row.childCount)); return r.join(','); };
  const simpleSpans = (t) => { let ok = true; t.descendants((x) => { if ((x.attrs.colspan || 1) > 1 || (x.attrs.rowspan || 1) > 1) ok = false; return x.type.name === 'table' || x.type.name === 'table_row'; }); return ok; };
  for (const e of rich.blocks) {
    let rn; try { rn = schema.nodeFromJSON(e.json); rn.check(); } catch { continue; }
    let j = -1;
    if (hashes[e.i] === e.h && !used.has(e.i)) j = e.i;
    else { let best = Infinity; hashes.forEach((h, k) => { if (h === e.h && !used.has(k) && Math.abs(k - e.i) < best) { best = Math.abs(k - e.i); j = k; } }); }
    let node = null, at = j;
    if (j >= 0) node = rn;
    else if (e.i < nodes.length && !used.has(e.i)) { // the text changed: keep what does not depend on it
      const old = nodes[e.i]; at = e.i;
      if ((old.type.name === 'paragraph' || old.type.name === 'heading') && same(old, rn)) node = old.type.create({ ...old.attrs, align: rn.attrs.align }, old.content);
      else if (old.type.name === 'table' && rn.type.name === 'table' && dims(old) === dims(rn) && simpleSpans(rn)) {
        const rows = []; old.forEach((row, _o, ri) => { const cells = []; row.forEach((cell, _p, ci) => { const src = rn.child(ri).child(ci); cells.push(src.type.create({ ...src.attrs }, cell.content)); }); rows.push(rn.child(ri).type.create({ ...rn.child(ri).attrs }, cells)); });
        node = rn.type.create(rn.attrs, rows);
      }
    }
    if (!node || at < 0) continue;
    const o = parsed.orig.get(nodes[at]); if (o) parsed.orig.set(node, { ...o });
    nodes[at] = node; used.add(at);
  }
  for (let k = 0; k < nodes.length; k++) { const o = parsed.orig.get(nodes[k]); if (o) o.next = nodes[k + 1] || null; }
  return { ...parsed, doc: schema.node('doc', null, nodes.length ? nodes : [schema.node('paragraph')]) };
}

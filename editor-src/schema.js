// The document model of the editor. One continuous ProseMirror document (like Confluence): paragraphs, headings,
// lists (with task items), quotes, code, tables that can merge cells and hold any block, Status lozenges, placeholders.
import { Schema } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';

export const STATUS_COLORS = ['grey', 'blue', 'cyan', 'mint', 'green', 'yellow', 'orange', 'red', 'pink', 'purple'];
// cell background colours are kept as #rrggbb
export const hexOf = (v) => {
  v = String(v || '').trim().toLowerCase(); if (!v || v === 'transparent') return null;
  let m = /^#([0-9a-f]{6})$/.exec(v); if (m) return '#' + m[1];
  if ((m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v))) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
  if ((m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v))) return '#' + [m[1], m[2], m[3]].map((n) => Math.min(255, +n).toString(16).padStart(2, '0')).join('');
  return null;
};
// text alignment on paragraphs and headings: null = left
const alignOf = (dom) => { const a = String(dom.getAttribute('align') || (dom.style && dom.style.textAlign) || '').toLowerCase(); return a === 'center' || a === 'right' ? a : null; };
const alignDOM = (a) => (a ? { style: 'text-align:' + a, 'data-align': a } : {});
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const tn = tableNodes({
  tableGroup: 'block',
  cellContent: 'block+',
  cellAttributes: {
    bg: { default: null, getFromDOM: (dom) => hexOf(dom.getAttribute('data-cell-background') || dom.getAttribute('data-bg') || (dom.style && dom.style.backgroundColor)), setDOMAttr: (v, attrs) => { if (v) { attrs['data-bg'] = v; attrs['data-cell-background'] = v; attrs.style = (attrs.style ? attrs.style + ';' : '') + 'background-color:' + v; } } },
    align: { default: null, getFromDOM: (dom) => dom.getAttribute('align') || (dom.style && dom.style.textAlign) || null, setDOMAttr: (v, attrs) => { if (v) attrs.align = v; } },
  },
});
// rows can be resized in height
tn.table_row = {
  content: '(table_cell | table_header)*',
  attrs: { height: { default: null } },
  tableRole: 'row',
  parseDOM: [{ tag: 'tr', getAttrs: (dom) => { const h = dom.style && dom.style.height ? parseFloat(dom.style.height) : parseFloat(dom.getAttribute('data-height') || ''); return { height: h > 0 ? Math.round(h) : null }; } }],
  toDOM: (n) => ['tr', n.attrs.height ? { style: `height:${n.attrs.height}px` } : {}, 0],
};

export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { attrs: { align: { default: null } }, content: 'inline*', group: 'block', parseDOM: [{ tag: 'p', getAttrs: (dom) => ({ align: alignOf(dom) }) }], toDOM: (n) => ['p', alignDOM(n.attrs.align), 0] },
    heading: {
      attrs: { level: { default: 1 }, align: { default: null } }, content: 'inline*', group: 'block', defining: true,
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: 'h' + level, getAttrs: (dom) => ({ level, align: alignOf(dom) }) })),
      toDOM: (n) => ['h' + n.attrs.level, alignDOM(n.attrs.align), 0],
    },
    blockquote: { content: 'block+', group: 'block', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
    code_block: {
      attrs: { lang: { default: '' } }, content: 'text*', marks: '', group: 'block', code: true, defining: true,
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full', getAttrs: (dom) => { const c = dom.firstChild; const m = c && c.className && /language-([\w+-]+)/.exec(c.className); return { lang: dom.getAttribute('data-lang') || (m ? m[1] : '') }; } }],
      toDOM: (n) => ['pre', { 'data-lang': n.attrs.lang }, ['code', 0]],
    },
    horizontal_rule: { group: 'block', parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr'] },
    bullet_list: { content: 'list_item+', group: 'block', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
    ordered_list: {
      attrs: { order: { default: 1 } }, content: 'list_item+', group: 'block',
      parseDOM: [{ tag: 'ol', getAttrs: (dom) => ({ order: dom.hasAttribute('start') ? +dom.getAttribute('start') : 1 }) }],
      toDOM: (n) => (n.attrs.order === 1 ? ['ol', 0] : ['ol', { start: n.attrs.order }, 0]),
    },
    // checked: null = ordinary item, false/true = a task (action item)
    list_item: {
      attrs: { checked: { default: null } }, content: 'paragraph block*', defining: true,
      parseDOM: [{ tag: 'li', getAttrs: (dom) => { const cb = dom.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]'); return { checked: cb ? !!(cb.checked || cb.hasAttribute('checked')) : (dom.getAttribute('data-task') ? dom.getAttribute('data-task') === 'done' : null) }; } }],
      toDOM: (n) => ['li', n.attrs.checked === null ? {} : { 'data-task': n.attrs.checked ? 'done' : 'todo' }, 0],
    },
    ...tn,
    // anything the editor does not understand is kept verbatim (shown as a grey chip, can be selected and deleted)
    html_block: {
      attrs: { raw: { default: '' } }, group: 'block', atom: true, selectable: true, draggable: true,
      parseDOM: [],
      toDOM: (n) => ['div', { class: 'html-block' }, ['code', n.attrs.raw.replace(/\s+/g, ' ').slice(0, 160)]],
    },
    text: { group: 'inline' },
    hard_break: { inline: true, group: 'inline', selectable: false, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },
    image: {
      inline: true, group: 'inline', draggable: true, atom: true,
      attrs: { src: {}, alt: { default: '' }, title: { default: null } },
      parseDOM: [{ tag: 'img[src]', getAttrs: (dom) => ({ src: dom.getAttribute('data-src') || dom.getAttribute('src'), alt: dom.getAttribute('alt') || '', title: dom.getAttribute('title') }) }],
      toDOM: (n) => ['img', { src: n.attrs.src, alt: n.attrs.alt, title: n.attrs.title }],
    },
    // Confluence-style Status lozenge, stored as <span data-status="green">DONE</span>
    status: {
      inline: true, group: 'inline', atom: true, selectable: true,
      attrs: { color: { default: 'grey' }, text: { default: 'STATUS' }, subtle: { default: false } },
      parseDOM: [{ tag: 'span[data-status]', getAttrs: (dom) => ({ color: STATUS_COLORS.includes(dom.getAttribute('data-status')) ? dom.getAttribute('data-status') : 'grey', text: dom.textContent.trim() || 'STATUS', subtle: dom.hasAttribute('data-subtle') }) }],
      toDOM: (n) => ['span', { 'data-status': n.attrs.color, ...(n.attrs.subtle ? { 'data-subtle': '' } : {}) }, n.attrs.text],
    },
    // {{Client name}}: a placeholder value to be filled in (used in templates)
    placeholder: {
      inline: true, group: 'inline', atom: true, selectable: true,
      attrs: { text: { default: 'Placeholder' } },
      parseDOM: [{ tag: 'span[data-placeholder]', getAttrs: (dom) => ({ text: dom.getAttribute('data-placeholder') || dom.textContent.replace(/^\{\{|\}\}$/g, '') || 'Placeholder' }) }],
      toDOM: (n) => ['span', { 'data-placeholder': n.attrs.text }, `{{${n.attrs.text}}}`],
    },
    // [[EC-03]]: a reference to another file by its ID
    ref: {
      inline: true, group: 'inline', atom: true, selectable: true,
      attrs: { id: {} },
      parseDOM: [{ tag: 'span[data-ref]', getAttrs: (dom) => ({ id: dom.getAttribute('data-ref') }) }],
      toDOM: (n) => ['span', { 'data-ref': n.attrs.id }, `[[${n.attrs.id}]]`],
    },
  },
  marks: {
    link: { attrs: { href: {}, title: { default: null } }, inclusive: false, parseDOM: [{ tag: 'a[href]', getAttrs: (dom) => ({ href: dom.getAttribute('href'), title: dom.getAttribute('title') }) }], toDOM: (m) => ['a', { href: m.attrs.href, title: m.attrs.title }, 0] },
    em: { parseDOM: [{ tag: 'i' }, { tag: 'em' }, { style: 'font-style=italic' }], toDOM: () => ['em', 0] },
    strong: { parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: (n) => n.style.fontWeight !== 'normal' && null }, { style: 'font-weight=400', clearMark: (m) => m.type.name === 'strong' }, { style: 'font-weight', getAttrs: (v) => /^(bold(er)?|[5-9]\d{2,})$/.test(v) && null }], toDOM: () => ['strong', 0] },
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }, { style: 'text-decoration=line-through' }], toDOM: () => ['s', 0] },
    code: { parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
  },
});

export { esc };

// short fingerprint of a block's Markdown text, used to find a block again in the formatting sidecar
export function hashText(s) {
  let h1 = 0xdeadbeef ^ 0, h2 = 0x41c6ce57 ^ 0;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

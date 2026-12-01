// ProseMirror document -> Markdown (and HTML for tables / for Confluence).
//   serializeDoc():  exact round trip: untouched blocks are written back with their original text
//   toHtml():        HTML for the saved note (mode 'store') or shaped for Confluence's editor to read on paste (mode 'confluence')
import { TableMap } from 'prosemirror-tables';
import { esc, hashText } from './schema.js';

const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
const STATUS_CONF = { grey: 'neutral', purple: 'purple', blue: 'blue', red: 'red', yellow: 'yellow', green: 'green' };

// ---------- inline Markdown ----------
const PRIO = { link: 0, strong: 1, em: 2, strike: 3, code: 4 };
function escapeText(s, inCell) {
  let o = s.replace(/\\/g, '\\\\').replace(/\*/g, '\\*').replace(/`/g, '\\`').replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/</g, '\\<').replace(/~~/g, '\\~\\~');
  o = o.replace(/(^|[^\w])_/g, '$1\\_').replace(/_(?=[^\w]|$)/g, '\\_');
  if (inCell) o = o.replace(/\|/g, '\\|');
  return o;
}
function marksFor(node) {
  const ms = node.marks.slice().sort((a, b) => PRIO[a.type.name] - PRIO[b.type.name]);
  return ms.some((m) => m.type.name === 'code') ? ms.filter((m) => m.type.name === 'link' || m.type.name === 'code') : ms;
}
function closeOf(m) {
  switch (m.type.name) {
    case 'strong': return '**'; case 'em': return '*'; case 'strike': return '~~'; case 'code': return m._fence;
    case 'link': return `](${String(m.attrs.href || '').replace(/ /g, '%20')}${m.attrs.title ? ` "${m.attrs.title.replace(/"/g, '&quot;')}"` : ''})`;
    default: return '';
  }
}
export function inlineMd(parent, inCell) {
  let out = ''; const stack = [];
  const closeTo = (k) => {
    while (stack.length > k) {
      const top = stack.pop(), close = closeOf(top.mark, '');
      if (top.mark.type.name === 'link') out += close;
      else { const ws = out.match(/\s*$/)[0]; out = out.slice(0, out.length - ws.length) + close + ws; }
    }
  };
  parent.forEach((child) => {
    const ms = child.isText ? marksFor(child) : [];
    let k = 0; while (k < stack.length && k < ms.length && stack[k].mark.eq(ms[k])) k++;
    closeTo(k);
    let text;
    if (child.isText) text = child.text;
    else if (child.type.name === 'hard_break') text = null;
    else text = null;
    if (child.isText) {
      const lead = ms.length > k && !ms.slice(k).some((m) => m.type.name === 'link') ? (text.match(/^\s*/)[0]) : '';
      if (lead) { out += lead; text = text.slice(lead.length); }
      for (const m of ms.slice(k)) {
        let open = { strong: '**', em: '*', strike: '~~', link: '[' }[m.type.name];
        if (m.type.name === 'code') { const run = (text.match(/`+/g) || []).reduce((a, b) => Math.max(a, b.length), 0); const f = '`'.repeat(run + 1); m._fence = f; open = f + (/^`|`$/.test(text) ? ' ' : ''); }
        out += open; stack.push({ mark: m });
      }
      const isCode = ms.some((m) => m.type.name === 'code');
      out += isCode ? (/^`|`$/.test(text) ? text + ' ' : text) : escapeText(text, inCell);
    } else {
      switch (child.type.name) {
        case 'hard_break': out += inCell ? '<br>' : '  \n'; break;
        case 'status': out += `**${escapeText(child.attrs.text, inCell)}**`; break; // plain Markdown; the colour lives in the formatting sidecar
        case 'placeholder': out += `{{${child.attrs.text}}}`; break;
        case 'ref': out += `[[${child.attrs.id}]]`; break;
        case 'image': out += `![${child.attrs.alt.replace(/[\[\]]/g, '')}](${child.attrs.src.replace(/ /g, '%20')}${child.attrs.title ? ` "${child.attrs.title}"` : ''})`; break;
        default: out += child.textContent;
      }
    }
  });
  closeTo(0);
  return out;
}

// ---------- block Markdown ----------
const indentLines = (s, pad) => s.replace(/\n(?=[^\n])/g, '\n' + pad);
function listMd(node, ctx) {
  const ordered = node.type.name === 'ordered_list'; const items = [];
  node.forEach((it) => items.push(it));
  const loose = items.some((it) => { let blocks = 0; it.forEach((b) => { if (b.type.name !== 'bullet_list' && b.type.name !== 'ordered_list') blocks++; }); return blocks > 1; });
  return items.map((it, i) => {
    const marker = ordered ? `${node.attrs.order + i}. ` : '- ';
    const task = it.attrs.checked === null ? '' : it.attrs.checked ? '[x] ' : '[ ] ';
    const parts = []; it.forEach((b) => parts.push(blockMd(b, ctx)));
    return marker + task + indentLines(parts.join(loose ? '\n\n' : '\n'), ' '.repeat(marker.length));
  }).join(loose ? '\n\n' : '\n');
}
function simpleTable(node) {
  const rows = []; node.forEach((r) => rows.push(r));
  if (!rows.length) return false;
  const width = rows[0].childCount;
  for (let r = 0; r < rows.length; r++) {
    if (rows[r].attrs.height || rows[r].childCount !== width) return false;
    for (let c = 0; c < rows[r].childCount; c++) {
      const cell = rows[r].child(c), a = cell.attrs;
      if (a.colspan > 1 || a.rowspan > 1 || a.bg || (a.colwidth && a.colwidth.length)) return false;
      if ((r === 0) !== (cell.type.name === 'table_header')) return false;
      if (cell.childCount !== 1 || cell.firstChild.type.name !== 'paragraph' || cell.firstChild.attrs.align) return false;
      let ok = true; cell.firstChild.forEach((n) => { if (n.type.name === 'hard_break' && false) ok = false; });
      if (!ok) return false;
    }
  }
  return true;
}
function tableMd(node, ctx) {
  if (!simpleTable(node)) return flatTableMd(node);
  const rows = []; node.forEach((r) => rows.push(r));
  const line = (r) => '| ' + [...Array(r.childCount).keys()].map((c) => inlineMd(r.child(c).firstChild, true).replace(/\n/g, ' ') || ' ').join(' | ') + ' |';
  const sep = '| ' + [...Array(rows[0].childCount).keys()].map((c) => ({ left: ':---', center: ':---:', right: '---:' })[rows[0].child(c).attrs.align] || '---').join(' | ') + ' |';
  return [line(rows[0]), sep, ...rows.slice(1).map(line)].join('\n');
}
// a table with merged cells, colours, widths, a header column… still has to be a plain pipe table in the .md file:
// merged cells keep their text in the top-left cell, rich cells are flattened. The real table is kept in the sidecar.
function flatTableMd(node) {
  const map = TableMap.get(node), grid = [];
  for (let r = 0; r < map.height; r++) {
    const row = [];
    for (let c = 0; c < map.width; c++) {
      const pos = map.map[r * map.width + c], rect = map.findCell(pos);
      if (rect.top !== r || rect.left !== c) { row.push(' '); continue; }
      const cell = node.nodeAt(pos), parts = [];
      cell.forEach((b) => { const t = b.type.name === 'paragraph' ? inlineMd(b, true).replace(/<br>/g, ' ') : b.textContent; if (t.trim()) parts.push(t.replace(/\n/g, ' ').trim()); });
      row.push(parts.join(' ') || ' ');
    }
    grid.push(row);
  }
  const alignOf = (r, c) => { const cell = node.nodeAt(map.map[r * map.width + c]); return cell.attrs.align || (cell.firstChild && cell.firstChild.attrs && cell.firstChild.attrs.align) || null; };
  const line = (cells) => '| ' + cells.join(' | ') + ' |';
  const sep = line([...Array(map.width).keys()].map((c) => ({ left: ':---', center: ':---:', right: '---:' })[alignOf(0, c)] || '---'));
  return [line(grid[0]), sep, ...grid.slice(1).map(line)].join('\n');
}
// does this block carry formatting that plain Markdown cannot hold? (then it is also written to the formatting sidecar)
export function isRich(node) {
  let rich = false;
  node.descendants((n) => {
    if (rich) return false;
    const t = n.type.name;
    if (t === 'status') rich = true;
    else if ((t === 'paragraph' || t === 'heading') && n.attrs.align) rich = true;
    else if (t === 'table') { if (!simpleTable(n)) rich = true; else n.descendants((x) => { if (x.type.name === 'hard_break') rich = true; }); }
    return !rich;
  });
  return rich || (node.type.name === 'table' && !simpleTable(node)) || ((node.type.name === 'paragraph' || node.type.name === 'heading') && !!node.attrs.align);
}
// Markdown that this app wrote earlier as HTML (tables, aligned paragraphs, status spans) is rewritten as plain Markdown when it is next saved
const wasHtml = (node, o) => !!o && node.type.name !== 'html_block' && /^</.test(o.src);
export function needsRewrite(node, ctx) { const o = ctx && ctx.orig && ctx.orig.get(node); return isRich(node) || wasHtml(node, o) || (!!o && /<span data-status/.test(o.src)); }
export function blockMd(node, ctx) {
  switch (node.type.name) {
    case 'paragraph': { const t = inlineMd(node); return t.replace(/^(#{1,6}\s|>|[-+*]\s|\d+[.)]\s)/, (m) => '\\' + m).replace(/^(={3,}|-{3,})$/, (m) => '\\' + m); }
    case 'heading': return '#'.repeat(node.attrs.level) + ' ' + inlineMd(node).replace(/\n/g, ' ');
    case 'blockquote': return blocksMd(node.content, ctx).split('\n').map((l) => (l ? '> ' + l : '>')).join('\n');
    case 'code_block': { const run = (node.textContent.match(/`+/g) || []).reduce((a, b) => Math.max(a, b.length), 0); const f = '`'.repeat(Math.max(3, run + 1)); return `${f}${node.attrs.lang || ''}\n${node.textContent}${node.textContent ? '\n' : '\n'}${f}`; }
    case 'horizontal_rule': return '---';
    case 'bullet_list': case 'ordered_list': return listMd(node, ctx);
    case 'table': return tableMd(node, ctx);
    case 'html_block': return node.attrs.raw;
    default: return node.textContent;
  }
}
// the original text between two blocks is kept when it is still valid for the blocks that now follow each other
const INTERRUPTS = new Set(['bullet_list', 'ordered_list', 'heading', 'blockquote', 'code_block', 'horizontal_rule']);
function gapFor(node, ctx, next) {
  const o = ctx && ctx.orig && ctx.orig.get(node);
  const g = o ? o.gap : null;
  if (!g) return '\n\n';
  if (/\n\s*\n/.test(g)) return g;
  const a = node.type.name;
  const ok = !next || (o && o.next === next) || (a === 'paragraph' && INTERRUPTS.has(next.type.name)) || a === 'heading' || a === 'code_block' || a === 'horizontal_rule';
  return ok ? g : '\n\n';
}
function textFor(node, ctx) { const o = ctx && ctx.orig && ctx.orig.get(node); return o && !needsRewrite(node, ctx) ? o.src : blockMd(node, ctx); }
// Markdown cannot hold an empty paragraph (the editor keeps one for you to click into), so they are not written
const kept = (fragment, ctx) => { const out = []; fragment.forEach((n) => { if (!(n.type.name === 'paragraph' && n.content.size === 0 && !(ctx && ctx.orig && ctx.orig.has(n)))) out.push(n); }); return out; };
// a run of blocks separated by their original gaps (at least one blank line)
export function blocksMd(fragment, ctx) {
  let out = ''; const k = kept(fragment, ctx), n = k.length;
  k.forEach((node, i) => { out += textFor(node, ctx) + (i < n - 1 ? gapFor(node, ctx, k[i + 1]) : ''); });
  return out;
}
// the whole document
export function serializeDoc(doc, ctx) {
  let out = ctx.lead || ''; const k = kept(doc.content, ctx), n = k.length;
  k.forEach((node, i) => {
    out += textFor(node, ctx);
    out += i < n - 1 ? gapFor(node, ctx, k[i + 1]) : (ctx.tailGap != null ? ctx.tailGap : '\n');
  });
  if (!out.endsWith('\n') && ctx.tailGap !== '') out += '\n';
  return out;
}
// for clipboard text
export function fragmentToMarkdown(fragment) { return blocksMd(fragment, null); }

// ---------- HTML ----------
export function inlineHtml(parent, mode, hooks) {
  let out = '';
  parent.forEach((child) => {
    if (child.isText) {
      let h = esc(child.text);
      for (const m of child.marks.slice().sort((a, b) => PRIO[b.type.name] - PRIO[a.type.name])) {
        const t = m.type.name;
        h = t === 'strong' ? `<strong>${h}</strong>` : t === 'em' ? `<em>${h}</em>` : t === 'strike' ? `<del>${h}</del>` : t === 'code' ? `<code>${h}</code>` : `<a href="${escAttr(m.attrs.href)}"${m.attrs.title ? ` title="${escAttr(m.attrs.title)}"` : ''}>${h}</a>`;
      }
      out += h;
    } else {
      switch (child.type.name) {
        case 'hard_break': out += '<br>'; break;
        case 'status': out += mode === 'confluence'
          ? `<span data-node-type="status" data-color="${STATUS_CONF[child.attrs.color] || 'neutral'}" data-style="${child.attrs.subtle ? 'subtle' : ''}">${esc(child.attrs.text)}</span>`
          : `<span data-status="${child.attrs.color}"${child.attrs.subtle ? ' data-subtle' : ''}>${esc(child.attrs.text)}</span>`; break;
        case 'placeholder': out += mode === 'confluence' ? esc(`{{${child.attrs.text}}}`) : `<span data-placeholder="${escAttr(child.attrs.text)}">${esc(`{{${child.attrs.text}}}`)}</span>`; break;
        case 'ref': { const t = hooks && hooks.refTitle ? hooks.refTitle(child.attrs.id) : null; out += mode === 'confluence' ? esc(t || child.attrs.id) : `<span data-ref="${escAttr(child.attrs.id)}">[[${esc(child.attrs.id)}]]</span>`; break; }
        case 'image': out += `<img src="${escAttr(child.attrs.src)}" alt="${escAttr(child.attrs.alt)}">`; break;
        default: out += esc(child.textContent);
      }
    }
  });
  return out;
}
export function blockHtml(node, mode, hooks) {
  const name = node.type.name, kids = () => { let s = ''; node.forEach((c) => { s += blockHtml(c, mode, hooks); }); return s; };
  switch (name) {
    case 'paragraph': return `<p${node.attrs.align ? ` align="${node.attrs.align}"` : ''}>${inlineHtml(node, mode, hooks)}</p>`;
    case 'heading': return `<h${node.attrs.level}${node.attrs.align ? ` align="${node.attrs.align}"` : ''}>${inlineHtml(node, mode, hooks)}</h${node.attrs.level}>`;
    case 'blockquote': return `<blockquote>${kids()}</blockquote>`;
    case 'code_block': return `<pre${node.attrs.lang ? ` data-language="${escAttr(node.attrs.lang)}"` : ''}><code${node.attrs.lang ? ` class="language-${escAttr(node.attrs.lang)}"` : ''}>${esc(node.textContent)}</code></pre>`;
    case 'horizontal_rule': return '<hr>';
    case 'bullet_list': case 'ordered_list': {
      const tag = name === 'bullet_list' ? 'ul' : 'ol', task = node.firstChild && node.firstChild.attrs.checked !== null;
      let items = ''; node.forEach((it) => {
        const c = it.attrs.checked;
        if (c === null) items += `<li>${blockHtmlInline(it, mode, hooks)}</li>`;
        else if (mode === 'confluence') items += `<li data-node-type="actionItem" data-state="${c ? 'DONE' : 'TODO'}">${blockHtmlInline(it, mode, hooks)}</li>`;
        else items += `<li><input type="checkbox"${c ? ' checked' : ''}> ${blockHtmlInline(it, mode, hooks)}</li>`;
      });
      return `<${tag}${task && mode === 'confluence' ? ' data-node-type="actionList"' : ''}${tag === 'ol' && node.attrs.order !== 1 ? ` start="${node.attrs.order}"` : ''}>${items}</${tag}>`;
    }
    case 'table': return tableHtml(node, mode, hooks);
    case 'html_block': return mode === 'confluence' ? '' : node.attrs.raw;
    default: return `<p>${esc(node.textContent)}</p>`;
  }
}
// list items: a lone paragraph is written without <p>
function blockHtmlInline(item, mode, hooks) {
  let s = ''; let i = 0;
  item.forEach((c) => { s += (i === 0 && c.type.name === 'paragraph') ? inlineHtml(c, mode, hooks) : blockHtml(c, mode, hooks); i++; });
  return s;
}
export function fragmentHtml(fragment, mode, hooks) { let s = ''; fragment.forEach((n) => { s += blockHtml(n, mode, hooks); }); return s; }

export function tableHtml(node, mode, hooks) {
  const map = TableMap.get(node), widths = new Array(map.width).fill(0);
  const rowsN = []; node.forEach((r) => rowsN.push(r));
  // column widths from the cells that carry them
  for (let r = 0; r < map.height; r++) for (let c = 0; c < map.width; c++) {
    const pos = map.map[r * map.width + c], cell = node.nodeAt(pos); if (!cell) continue;
    const w = cell.attrs.colwidth; if (!w) continue;
    const start = map.colCount(pos); const j = c - start; if (w[j]) widths[c] = w[j];
  }
  const sized = widths.every(Boolean);
  const lines = [`<table${sized ? ` style="width:${widths.reduce((a, b) => a + b, 0)}px"` : ''}>`];
  if (widths.some(Boolean)) lines.push('<colgroup>' + widths.map((w) => (w ? `<col style="width:${w}px"${mode === 'confluence' ? ` width="${w}"` : ''}>` : '<col>')).join('') + '</colgroup>');
  const rowHtml = (r) => {
    let s = `<tr${r.attrs.height ? ` style="height:${r.attrs.height}px"` : ''}>`;
    r.forEach((cell) => {
      const a = cell.attrs, tag = cell.type.name === 'table_header' ? 'th' : 'td';
      const cw = a.colwidth && a.colwidth.every(Boolean) ? ` data-colwidth="${a.colwidth.join(',')}"` : '';
      let inner = '';
      if (cell.childCount === 1 && cell.firstChild.type.name === 'paragraph' && !cell.firstChild.attrs.align) inner = inlineHtml(cell.firstChild, mode, hooks);
      else cell.forEach((b) => { inner += blockHtml(b, mode, hooks); });
      s += `<${tag}${a.colspan > 1 ? ` colspan="${a.colspan}"` : ''}${a.rowspan > 1 ? ` rowspan="${a.rowspan}"` : ''}${a.align ? ` align="${a.align}"` : ''}${/^#[0-9a-f]{6}$/i.test(a.bg || '') ? ` style="background-color:${a.bg}"${mode === 'confluence' ? ` data-cell-background="${a.bg}"` : ''}` : ''}${cw}>${inner.replace(/\n\s*\n+/g, '\n')}</${tag}>`;
    });
    return s + '</tr>';
  };
  const head = rowsN.length && [...Array(rowsN[0].childCount).keys()].every((c) => rowsN[0].child(c).type.name === 'table_header');
  if (head) { lines.push('<thead>', rowHtml(rowsN[0]), '</thead>'); if (rowsN.length > 1) lines.push('<tbody>', ...rowsN.slice(1).map(rowHtml), '</tbody>'); }
  else lines.push('<tbody>', ...rowsN.map(rowHtml), '</tbody>');
  lines.push('</table>');
  return lines.join('\n');
}

// everything the .md file cannot say: the real node of each rich top-level block, found again later by its position and a fingerprint of its text
export function richOf(doc, ctx) {
  const blocks = []; const k = kept(doc.content, ctx);
  k.forEach((node, i) => { if (isRich(node)) blocks.push({ i, h: hashText(textFor(node, ctx)), json: node.toJSON() }); });
  return blocks.length ? { v: 1, blocks } : null;
}
// does this document still hold anything written the old way (HTML) in the file?
export function hasLegacyHtml(doc, ctx) {
  let found = false; doc.forEach((n) => { const o = ctx.orig.get(n); if (o && (wasHtml(n, o) || /<span data-status|<p align|<h[1-6] align/.test(o.src))) found = true; });
  return found;
}

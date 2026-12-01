import fs from 'fs'; import path from 'path';
import { parseMarkdown } from './md-parse.js';
import { serializeDoc } from './md-serialize.js';
const root = process.argv[2]; let n = 0, ok = 0, bad = [], unread = [], skipped = 0;
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.') || e.name === 'Index' || e.name === '_build') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.md$/i.test(e.name)) test(p); } })(root);
function test(p) {
  const md = fs.readFileSync(p, 'utf8'); n++;
  let r; try { r = parseMarkdown(md); } catch (e) { skipped++; unread.push(path.relative(root, p) + ' (' + e.message.slice(0, 40) + ')'); return; }
  if (!r) { unread.push(path.relative(root, p)); return; }
  const out = serializeDoc(r.doc, r);
  if (out === md) ok++; else bad.push(path.relative(root, p));
}
console.log(`files ${n}: exact ${ok}, different ${bad.length}, unreadable/skipped ${unread.length}`);
bad.slice(0, 8).forEach((b) => console.log(' DIFF', b)); unread.slice(0, 8).forEach((b) => console.log(' UNREAD', b));
for (const rel of bad.slice(0, 4)) {
  const md = fs.readFileSync(path.join(root, rel), 'utf8'), r = parseMarkdown(md), out = serializeDoc(r.doc, r);
  let i = 0; while (i < md.length && md[i] === out[i]) i++;
  console.log('\n' + rel + ' differs at', i, 'of', md.length, '\n  orig:', JSON.stringify(md.slice(Math.max(0, i - 30), i + 50)), '\n  ours:', JSON.stringify(out.slice(Math.max(0, i - 30), i + 50)));
}

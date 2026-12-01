import { parseMarkdown } from './md-parse.js';
import { serializeDoc, blockMd } from './md-serialize.js';
import { schema } from './schema.js';
const samples = {
  basic: '# Title\n\nA paragraph with **bold**, *em*, `code` and a [link](http://x.y "t").\n\nSecond  \nline break.\n\n- one\n- two\n  - nested\n\n1. a\n2. b\n\n- [ ] todo\n- [x] done\n\n> quote\n> more\n\n```js\nlet x = 1;\n```\n\n---\n\n| A | B |\n| --- | :-: |\n| 1 | 2 |\n\nLast.\n',
  gaps: '# T\n\n\n\nThree blank lines above.\n\n\nTwo here.\n',
  noTrailing: 'No trailing newline',
  lead: '\n\n# After blank lines\n\ntext\n',
  macros: 'Status <span data-status="green">DONE</span> and ref [[EC-03]].\n\n<details>\n<summary>Why</summary>\n\nInside.\n\n- a\n- b\n\n</details>\n\nAfter.\n',
  refdef: '[ref]: http://example.com\n\nText with [ref].\n',
  html: '<div class="x">raw html</div>\n\nText\n',
};
let bad = 0;
for (const [name, md] of Object.entries(samples)) {
  const p = parseMarkdown(md);
  if (!p) { console.log('FAIL (unreadable)', name); bad++; continue; }
  const out = serializeDoc(p.doc, p);
  const ok = out === md; if (!ok) bad++;
  console.log(ok ? 'ok  ' : 'DIFF', name, ok ? '' : '\n' + JSON.stringify(md) + '\n' + JSON.stringify(out));
}
// editing a block: change one paragraph, everything else byte-identical
{
  const md = samples.basic, p = parseMarkdown(md);
  const para = p.doc.child(1);
  const edited = para.type.create(null, schema.text('Changed *text*? snake_case, 2*3 and [x]'));
  const doc = p.doc.copy(p.doc.content.replaceChild ? p.doc.content.replaceChild(1, edited) : p.doc.content);
  const out = serializeDoc(doc, p);
  console.log('edited paragraph ->', JSON.stringify(out.split('\n\n')[1]), '| rest identical:', out.replace(/^# Title\n\n[^\n]*\n\n/, '') === md.replace(/^# Title\n\n[^\n]*\n\n/, ''));
}
console.log(bad ? bad + ' problems' : 'ALL ROUND TRIPS EXACT');

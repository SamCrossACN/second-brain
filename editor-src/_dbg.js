import { parseMarkdown } from './md-parse.js'; import { serializeDoc } from './md-serialize.js'; import { marked } from 'marked';
const md='**Success measures:**\n* \n\n### 1.2 Next\n';
console.log(JSON.stringify(marked.lexer(md).map(t=>[t.type,t.raw])));
const r=parseMarkdown(md); console.log(r.doc.content.content.map(n=>n.type.name), JSON.stringify(serializeDoc(r.doc,r)));

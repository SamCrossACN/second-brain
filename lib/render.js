// Markdown -> styled standalone HTML page.
const { marked } = require('marked');

const CSS = `
:root{--ink:#1f2933;--muted:#52606d;--line:#d9e2ec;--bg:#f7f9fb;--card:#fff;--accent:#1f5fa8;--accent-soft:#e6eef8}
@media (prefers-color-scheme:dark){:root{--ink:#e4e7eb;--muted:#9aa5b1;--line:#3e4c59;--bg:#14181d;--card:#1c222a;--accent:#6aa9ee;--accent-soft:#1e2d42}}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);background:var(--bg);line-height:1.6;font-size:15px}
.page{max-width:1000px;margin:0 auto;padding:40px 32px 64px}
header{border-bottom:3px solid var(--accent);padding-bottom:16px;margin-bottom:24px}
.eyebrow{text-transform:uppercase;letter-spacing:.08em;font-size:12px;color:var(--accent);font-weight:600}
.content{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 32px 24px}
h1{font-size:28px;margin:6px 0 0;line-height:1.25}
.content h1{display:none}
h2{font-size:21px;margin:36px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h3{font-size:16px;margin:24px 0 8px}
h4{font-size:13px;margin:18px 0 6px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
p{margin:0 0 12px}ul,ol{margin:0 0 12px;padding-left:24px}li{margin-bottom:4px}
a{color:var(--accent)}
code{background:var(--accent-soft);padding:1px 5px;border-radius:4px;font-size:.9em}
pre{background:var(--accent-soft);padding:14px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
table{border-collapse:collapse;width:100%;margin:0 0 16px;font-size:14px;display:block;overflow-x:auto}
th,td{border:1px solid var(--line);padding:8px 10px;text-align:left;vertical-align:top}
th{background:var(--accent-soft)}
blockquote{margin:0 0 12px;padding:4px 16px;border-left:4px solid var(--accent);color:var(--muted)}
img{max-width:100%}
hr{border:0;border-top:1px solid var(--line);margin:24px 0}
.mermaid{background:var(--card);text-align:center}
details{border:1px solid var(--line);border-radius:8px;margin:0 0 12px;background:var(--card)}details>summary{cursor:pointer;font-weight:600;padding:8px 12px;background:var(--accent-soft);border-radius:8px}details[open]>summary{border-radius:8px 8px 0 0}details>*:not(summary){margin-left:12px;margin-right:12px}details>summary+*{margin-top:10px}
span[data-status]{display:inline-block;font:700 11px/1.6 inherit;text-transform:uppercase;letter-spacing:.02em;padding:0 5px;border-radius:3px;background:#dfe1e6;color:#42526e;white-space:nowrap}
span[data-status=purple]{background:#eae6ff;color:#403294}span[data-status=blue]{background:#deebff;color:#0747a6}span[data-status=red]{background:#ffebe6;color:#bf2600}span[data-status=yellow]{background:#fff0b3;color:#172b4d}span[data-status=green]{background:#e3fcef;color:#006644}
span[data-status][data-subtle]{background:transparent;box-shadow:inset 0 0 0 1px currentColor}
.ref{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85em;background:var(--accent-soft);border:1px solid var(--line);border-radius:5px;padding:1px 6px;white-space:nowrap}
.ref.broken{border-style:dashed;color:#b42318}.ref.deleted{text-decoration:line-through;opacity:.7}
@media print{body{background:#fff}.content{border:0;padding:0}}
`;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function titleOf(md, fallback) {
  const m = md.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : fallback;
}

// [[EC-03]] references. mode "html": a labelled chip (built documents); mode "chat": a link the app turns into a chip.
const REF = /(```[\s\S]*?```|`[^`\n]*`)|\[\[([A-Z][A-Z0-9]{1,5}-\d+)\]\]/g;
function expandRefs(md, table, mode) {
  return md.replace(REF, (m0, code, id) => {
    if (code) return code;
    if (mode === 'chat') return `[${id}](#ref=${id})`;
    const t = table && table[id];
    const label = t ? `${esc(t.alias || id)} · ${esc(t.title)}` : id;
    return `<span class="${!t ? 'ref broken' : t.deleted ? 'ref deleted' : 'ref'}" title="${t ? esc(t.path) : 'No file has this ID'}">${label}</span>`;
  });
}

// safe: show raw HTML in notes as text (used for in-app previews). Built output pages keep it.
function body(md, { safe = false } = {}) {
  if (safe) md = expandRefs(md, null, 'chat');
  const renderer = new marked.Renderer();
  if (safe) renderer.html = (t) => esc(t.text || t.raw || '');
  const code = renderer.code.bind(renderer);
  renderer.code = (token) => (token.lang === 'mermaid' ? `<pre class="mermaid">${esc(token.text)}</pre>` : code(token));
  return marked.parse(md, { gfm: true, renderer });
}

function renderPage(md, fallbackTitle = 'Document', { refs = null } = {}) {
  md = expandRefs(md, refs, 'html');
  const title = titleOf(md, fallbackTitle);
  const hasMermaid = /```mermaid/.test(md);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><div class="page"><header><div class="eyebrow">Second Brain</div><h1>${esc(title)}</h1></header>
<div class="content">${body(md)}</div></div>
${hasMermaid ? '<script type="module">import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11.4.0/dist/mermaid.esm.min.mjs";mermaid.initialize({startOnLoad:true});</script>' : ''}
</body></html>`;
}

module.exports = { renderPage, body };

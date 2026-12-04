// Builds the browser edition into web/: a static folder you can host anywhere (or serve locally) with no install on the user's computer.
//   node scripts/build-web.js        then:  npx serve web   (or any static host; use https or localhost)
const esbuild = require('esbuild'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.join(root, 'web'), shims = path.join(root, 'web-src/shims');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// 1. the server code + browser shell, as one script
const ALIAS = { fs: 'fs.js', path: 'path.js', os: 'misc.js#os', crypto: 'misc.js#crypto', child_process: 'misc.js#child_process', http: 'misc.js#http' };
const plugin = {
  name: 'sb-web',
  setup(b) {
    b.onResolve({ filter: /^(fs|path|os|crypto|child_process|http)$/ }, (a) => {
      const [file, key] = ALIAS[a.path].split('#');
      return key ? { path: path.join(shims, file) + '#' + key, namespace: 'sb-pick', pluginData: key } : { path: path.join(shims, file) };
    });
    b.onLoad({ filter: /.*/, namespace: 'sb-pick' }, (a) => ({ contents: `module.exports = require(${JSON.stringify(a.path.split('#')[0])}).${a.pluginData};`, resolveDir: shims, loader: 'js' }));
    b.onResolve({ filter: /^\.\/lib\/(speech|video|extract)$|^\.\/(speech|video|extract)$/ }, (a) => ({ path: path.join(shims, a.path.split('/').pop() + '.js') }));
  },
};
esbuild.build({
  stdin: { contents: `window.SBWeb = require('./web-src/entry.js');`, resolveDir: root, loader: 'js' },
  bundle: true, minify: !process.env.WEB_DEV, format: 'iife', platform: 'browser', target: ['chrome109'], outfile: path.join(out, 'shell.js'), logLevel: 'warning',
  plugins: [plugin],
  define: { __dirname: '"/app"', global: 'globalThis', 'process.env.SB_WEB': '"1"' },
  inject: [path.join(shims, 'process.js'), path.join(shims, 'buffer-global.js')],
}).then(finish).catch((e) => { console.error(e.message); process.exit(1); });

function finish() {
  // 2. the UI: same files as the desktop app
  const skip = new Set(['store.js', 'index.html', 'editor.bundle.js.fetch']);
  const copy = (src, dst) => { for (const e of fs.readdirSync(src, { withFileTypes: true })) { if (skip.has(e.name) && src === path.join(root, 'public')) continue; const a = path.join(src, e.name), b = path.join(dst, e.name); e.isDirectory() ? (fs.mkdirSync(b, { recursive: true }), copy(a, b)) : fs.copyFileSync(a, b); } };
  copy(path.join(root, 'public'), out);
  const nm = (p) => path.join(root, 'node_modules', p);
  fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });
  fs.copyFileSync(nm('marked/lib/marked.umd.js'), path.join(out, 'vendor/marked.js'));
  fs.copyFileSync(nm('turndown/lib/turndown.browser.umd.js'), path.join(out, 'vendor/turndown.js'));
  fs.copyFileSync(nm('turndown-plugin-gfm/dist/turndown-plugin-gfm.js'), path.join(out, 'vendor/turndown-gfm.js'));
  // paths that were absolute on the local server become relative, so the folder works under any address
  const app = path.join(out, 'app.js');
  fs.writeFileSync(app, fs.readFileSync(app, 'utf8').replace(/'\/vendor\/drawio\//g, "'vendor/drawio/").replace(/'\/vendor\/drawio'/g, "'vendor/drawio'").replace(/DRAWIO_SERVER_URL: location\.origin \+ '\/'/g, 'DRAWIO_SERVER_URL: new URL(".", document.baseURI).href').replace(/DRAWIO_BASE_URL: location\.origin/g, 'DRAWIO_BASE_URL: new URL(".", document.baseURI).href.replace(/\\/$/, "")'));
  // 3. settings and UI preferences are kept in this browser; there is no server to ask
  fs.writeFileSync(path.join(out, 'store.js'), `// UI choices (open brain, panel sizes, display settings). Kept in this browser and mirrored to the in-page config for settings the server code reads.
window.store = (() => {
  let data = {};
  try { const f = JSON.parse(localStorage.getItem('sb-config-files') || '{}'); data = (JSON.parse(f['/.config/config.json'] || '{}').ui) || {}; } catch {}
  let queue = {}, timer = null;
  const flush = () => { timer = null; const body = JSON.stringify(queue); queue = {}; try { fetch('/api/ui-state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }); } catch {} };
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem(k, v) { v = String(v); if (data[k] === v) return; data[k] = v; queue[k] = v; if (!timer) timer = setTimeout(flush, 250); },
    removeItem(k) { if (!(k in data)) return; delete data[k]; queue[k] = null; if (!timer) timer = setTimeout(flush, 250); },
  };
})();
`);
  // 4. the page: same markup, relative links, scripts loaded after the folder is open
  let html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  html = html.replace(/(href|src)="\/(?!\/)/g, '$1="').replace(/<script src="(?:vendor\/[^"]+|store\.js|editor\.bundle\.js|app\.js|tree\.js|assistant\.js|jira\.js|knowledge\.js)"><\/script>\s*/g, '');
  html = html.replace('Your own key stays on this Mac, and', 'Your own key is stored in this browser only, and')
    .replace('<div class="label" style="margin-top:18px">Speech recognition</div>', '<div class="label hidden">Speech recognition</div>')
    .replace(/<p class="muted">Turns meeting recordings[^<]*<\/p>/, '')
    .replace('<div id="speechList" class="speech-list"></div>', '<div id="speechList" class="speech-list hidden"></div>');
  html = html.replace('</body>', `<script src="shell.js"></script>
<script>SBWeb.start(['vendor/marked.js','vendor/turndown.js','vendor/turndown-gfm.js','store.js','editor.bundle.js','app.js','tree.js','assistant.js','jira.js','knowledge.js']).catch(function(e){document.body.insertAdjacentHTML('beforeend','<pre style="padding:20px;color:#b42318">'+String(e&&e.stack||e).replace(/</g,'&lt;')+'</pre>')});</script>
</body>`);
  fs.writeFileSync(path.join(out, 'index.html'), html);
  const size = (p) => (fs.statSync(path.join(out, p)).size / 1024).toFixed(0) + ' KB';
  console.log('web build:', 'shell.js', size('shell.js'), '→', out);
}

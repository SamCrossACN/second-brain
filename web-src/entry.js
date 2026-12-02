// Second Brain, browser edition. Runs the same server code (server.js + lib/*) inside the page:
//  - the brains folder is read into memory and saved back through the File System Access API (disk.js);
//  - calls the UI makes to "/api/..." are answered here instead of by a server;
//  - HTML pages in the brain are served to the preview frame through a service worker (or a blob URL if that is unavailable).
const server = require('../server.js');
const disk = require('./disk');
const B = server.B;
const enc = new TextEncoder();
const e = encodeURIComponent;

// ---------- request adapter: fake Node req/res around server.handle ----------
function makeReq(method, url, headers, body) {
  const h = {}, pipes = [];
  const req = {
    method, url, headers: { host: 'localhost', ...(headers || {}) },
    on(ev, f) { (h[ev] = h[ev] || []).push(f); return req; },
    pipe(out) { pipes.push(out); return out; },
    destroy() {},
  };
  req.deliver = () => {
    if (body != null && (typeof body === 'string' ? body.length : body.length)) { (h.data || []).forEach((f) => f(body)); pipes.forEach((p) => p.write(body)); }
    pipes.forEach((p) => p.end());
    (h.end || []).forEach((f) => f());
  };
  return req;
}
async function bodyOf(init) {
  const b = init && init.body;
  if (b == null) return null;
  if (typeof b === 'string') return b;
  if (b instanceof Blob) return new Uint8Array(await b.arrayBuffer());
  if (b instanceof ArrayBuffer) return new Uint8Array(b);
  return b;
}
function apiFetch(urlStr, init = {}) {
  const url = new URL(urlStr, location.href);
  return new Promise(async (resolve, reject) => {
    const body = await bodyOf(init);
    const h = {}; let ctrl, closed = false;
    const stream = new ReadableStream({ start(c) { ctrl = c; }, cancel() { fireClose(); } });
    const fireClose = () => { if (closed) return; closed = true; (h.close || []).forEach((f) => { try { f(); } catch {} }); };
    const res = {
      headersSent: false,
      writeHead(status, headers) { res.headersSent = true; resolve(new Response(stream, { status, headers })); },
      write(c) { if (!closed) { try { ctrl.enqueue(typeof c === 'string' ? enc.encode(c) : c); } catch {} } return true; },
      end(c) { if (c != null) res.write(c); if (!closed) { closed = true; try { ctrl.close(); } catch {} } },
      on(ev, f) { (h[ev] = h[ev] || []).push(f); return res; },
    };
    if (init.signal) {
      const abort = () => { fireClose(); try { ctrl && ctrl.error(new DOMException('Aborted', 'AbortError')); } catch {} if (!res.headersSent) reject(new DOMException('Aborted', 'AbortError')); };
      if (init.signal.aborted) return abort();
      init.signal.addEventListener('abort', abort, { once: true });
    }
    const req = makeReq((init.method || 'GET').toUpperCase(), url.pathname + url.search, init.headers && { ...init.headers }, body);
    server.handle(req, res).catch((err) => {
      if (res.headersSent) return res.end();
      const msg = JSON.stringify({ error: err.message });
      res.writeHead(err.status || 500, { 'Content-Type': 'application/json' }); res.end(msg);
    });
    setTimeout(() => req.deliver(), 0);
  });
}
// synchronous variant for GETs that never wait (used for /view/...)
function callSync(pathAndQuery) {
  const out = { status: 0, headers: {}, chunks: [] };
  const res = { headersSent: false, writeHead(s, hd) { out.status = s; out.headers = hd || {}; res.headersSent = true; }, write(c) { out.chunks.push(c); }, end(c) { if (c != null) out.chunks.push(c); }, on() { return res; } };
  server.handle(makeReq('GET', pathAndQuery), res).catch(() => {});
  if (!out.status) { out.status = 404; out.headers = { 'Content-Type': 'text/plain' }; out.chunks = [enc.encode('Not found')]; }
  return out;
}
const toBlob = (out) => new Blob(out.chunks.map((c) => (typeof c === 'string' ? enc.encode(c) : c)), { type: out.headers['Content-Type'] || 'application/octet-stream' });

// ---------- intercept the UI's calls ----------
let reloadSoon = false;
async function pickFolder() {
  const dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'second-brain' });
  await disk.flush();
  await disk.rememberHandle(dir);
  await disk.loadFolder(dir);
  return dir;
}
function installFetch() {
  const real = window.fetch.bind(window);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (input, init) => {
    const u = typeof input === 'string' ? input : input && input.url;
    let p; try { const full = new URL(u, location.href); if (full.origin !== location.origin) return real(input, init); p = full.pathname; } catch { return real(input, init); } // other sites (Jira, the relay, AI providers) go over the network untouched
    if (!p.startsWith('/api/') && !p.includes('/api/')) return real(input, init);
    const api = p.slice(p.indexOf('/api/'));
    const url = 'http://localhost' + api + (new URL(u, location.href).search); // any base works: nothing goes over the network (a file:// page has no usable origin)
    if (api === '/api/settings/choose') {
      try { await pickFolder(); reloadSoon = true; setTimeout(() => location.reload(), 400); return json({ path: B.settings().root }); } catch (err) { return json({ path: null }); }
    }
    if (api === '/api/settings/root') return json({ ...B.settings(), moved: [] });
    if (api === '/api/settings' && (!init || !init.method || init.method === 'GET')) { const st = B.settings(); return json({ ...st, root: disk.getRootName() ? `${disk.getRootName()} (chosen in this browser)` : st.root, isDefault: false }); }
    if (api === '/api/llm' && (!init || !init.method || init.method === 'GET')) {
      // Claude Code is a program on a Mac; the browser edition only offers the key-based providers
      const st = await (await apiFetch(url, init)).json();
      st.providers = st.providers.filter((q) => q.id !== 'claude-code'); st.claudeCodeFound = false;
      if (!st.providers.some((q) => q.id === st.active)) st.active = 'anthropic';
      return json(st);
    }
    if (api === '/api/speech') return json({ engine: '', engines: [] });
    if (api.startsWith('/api/speech/')) return json({ ok: false, reason: 'Transcription is not available in the browser version.' });
    const r = await apiFetch(url, init || (typeof input !== 'string' ? { method: input.method } : {}));
    return r;
  };
}

// ---------- preview frame / images ----------
// A sandboxed preview frame (no same-origin access, so a generated page can never read your settings or keys) cannot use a service
// worker, so pages are handed to it as blob URLs. Links between pages of a site are caught inside the page and passed back here.
const NAV = `<script>document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.getAttribute('href');if(!h||/^(https?:|mailto:|tel:|javascript:|#|\\/\\/)/i.test(h)||a.target==='_blank')return;e.preventDefault();parent.postMessage({sbNav:h,from:__SB_FROM__},'*')},true)<\/script>`;
const blobs = new Map(); let lastBrain = '';
function viewUrl(brain, rel) {
  lastBrain = brain;
  const tail = `${e(brain)}/${String(rel).split('/').map(e).join('/')}`;
  const out = callSync('/view/' + tail);
  const type = out.headers['Content-Type'] || 'application/octet-stream';
  const key = tail + '|' + type;
  let chunks = out.chunks;
  if (/text\/html/.test(type)) {
    const html = chunks.map((c) => (typeof c === 'string' ? c : new TextDecoder().decode(c))).join('');
    const tag = NAV.replace('__SB_FROM__', JSON.stringify(String(rel)));
    chunks = [/<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => tag + '</body>') : html + tag];
  }
  const old = blobs.get(key); if (old) URL.revokeObjectURL(old);
  const url = URL.createObjectURL(new Blob(chunks.map((c) => (typeof c === 'string' ? enc.encode(c) : c)), { type }));
  blobs.set(key, url);
  return url;
}
function installView() {
  window.sbView = (brain, rel) => viewUrl(brain, rel);
  addEventListener('message', (ev) => {
    const d = ev.data; const frame = document.getElementById('htmlFrame');
    if (!d || typeof d.sbNav !== 'string' || !frame || ev.source !== frame.contentWindow) return;
    const brain = lastBrain;
    try {
      const target = new URL(d.sbNav, 'http://x/' + String(d.from)); const rel = decodeURIComponent(target.pathname.slice(1));
      frame.src = viewUrl(brain, rel) + target.hash;
    } catch {}
  });
}

// ---------- the little shell: folder prompt and save status ----------
const css = `
#sbw{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:var(--bg,#f6f6f4);color:var(--fg,#1d1d1f);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
#sbw .card{max-width:480px;margin:24px;padding:28px 30px;border-radius:14px;background:#fff;box-shadow:0 8px 40px rgba(0,0,0,.12)}
#sbw h1{font-size:22px;margin:0 0 8px}#sbw p{margin:8px 0;color:#444}#sbw small{color:#777}
#sbw button{font:inherit;padding:9px 16px;border-radius:8px;border:1px solid #c8c8c8;background:#fff;cursor:pointer;margin:10px 8px 0 0}
#sbw button.primary{background:#2563eb;border-color:#2563eb;color:#fff}
#sbw .err{color:#b42318}
#sbpill{position:fixed;left:12px;bottom:12px;z-index:9999;font:12px -apple-system,Segoe UI,sans-serif;padding:4px 10px;border-radius:999px;background:#eef2ff;color:#334;box-shadow:0 1px 4px rgba(0,0,0,.2);display:none;cursor:default}
#sbpill.bad{background:#fee4e2;color:#912018;max-width:60vw}`;
function overlay() {
  const st = document.createElement('style'); st.textContent = css; document.head.append(st);
  const o = document.createElement('div'); o.id = 'sbw'; document.body.append(o);
  return { set(html) { o.innerHTML = `<div class="card">${html}</div>`; return o; }, remove() { o.remove(); }, el: o };
}
function pill() {
  const el = document.createElement('div'); el.id = 'sbpill'; document.body.append(el);
  disk.status.listeners.add(({ pending, error }) => {
    if (error) { el.className = 'bad'; el.style.display = 'block'; el.textContent = error; el.title = 'Your changes are kept here and will be saved to the folder as soon as this works.'; }
    else if (pending) { el.className = ''; el.style.display = 'block'; el.textContent = 'Saving to folder…'; }
    else { el.className = ''; el.textContent = 'Saved to folder'; el.style.display = 'block'; setTimeout(() => { if (!disk.status.pending && !disk.status.error) el.style.display = 'none'; }, 1500); }
  });
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function chooseFolder() {
  const ov = overlay();
  if (!window.showDirectoryPicker) {
    ov.set('<h1>Second Brain</h1><p class="err">This browser cannot open folders on your computer.</p><p>Open this page in <b>Microsoft Edge</b> or <b>Google Chrome</b> (version 109 or later).</p>');
    return new Promise(() => {});
  }
  const saved = await disk.savedHandle();
  return new Promise((resolve) => {
    const load = async (dir) => {
      ov.set(`<h1>Opening “${esc(dir.name)}”…</h1><p id="sbprog">Reading your files into the browser.</p><small>Nothing is uploaded. Everything stays on this computer.</small>`);
      const read = () => disk.loadFolder(dir, (n) => { const p = document.getElementById('sbprog'); if (p) p.textContent = `Read ${n} files…`; });
      try { try { await read(); } catch { await new Promise((r) => setTimeout(r, 600)); await read(); } ov.remove(); resolve(); } // one retry: a sync client (OneDrive) can be replacing a file at that instant
      catch (err) { show('The folder could not be read: ' + err.message); }
    };
    const show = (problem) => {
      ov.set(`<h1>Second Brain</h1>
        <p>Choose the folder that holds your brains (the folder that contains <i>Coles</i>, <i>Demo</i>, …), or a single brain folder. Your notes are read from, and saved to, that folder. Nothing is uploaded. (Chrome and Edge do not allow a top-level folder such as Documents or Desktop: choose a folder inside it.)</p>
        ${problem ? `<p class="err">${esc(problem)}</p>` : ''}
        ${saved ? `<button class="primary" id="sbreopen">Reopen “${esc(saved.name)}”</button><button id="sbpick">Choose a different folder</button>` : '<button class="primary" id="sbpick">Choose folder</button>'}
        <p><small>Works in Microsoft Edge and Google Chrome. Your browser will ask you to allow access to the folder.</small></p>`);
      const re = document.getElementById('sbreopen');
      if (re) re.onclick = async () => { try { if (await disk.permission(saved, true)) return load(saved); show('Access to the folder was not allowed.'); } catch (err) { show(err.message); } };
      document.getElementById('sbpick').onclick = async () => { try { const dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'second-brain' }); await disk.rememberHandle(dir); load(dir); } catch (err) { if (err.name !== 'AbortError') show(err.message); } };
    };
    show('');
  });
}

// Added all at once with async=false: they download together but run in order, like plain <script> tags (app.js needs tree.js right away).
function loadScripts(list) {
  return new Promise((resolve, reject) => {
    let left = list.length;
    for (const src of list) { const s = document.createElement('script'); s.src = src; s.async = false; s.onload = () => { if (!--left) resolve(); }; s.onerror = () => reject(new Error('Could not load ' + src)); document.body.append(s); }
  });
}

async function start(scripts) {
  await chooseFolder();
  installFetch(); installView(); pill();
  window.sbWeb = { edition: 'browser', pickFolder };
  await loadScripts(scripts);
}

module.exports = { start };

// Connects the in-memory file system to a real folder on the user's computer (File System Access API):
//  - loadFolder(): reads the whole folder into memory once;
//  - every later change in memory is written back to the folder by a small queue.
const fs = require('./shims/fs');
const path = require('./shims/path');
const W = fs.__web;

const MOUNT = '/brains';
const CONFIG = '/.config';
const LAZY_OVER = 32 * 1024 * 1024; // bigger files are not held in memory (they cannot be opened here, but they are kept and shown in the tree)
const SKIP = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.sb-write-test']);

let rootHandle = null, rootName = '', singleBrain = null;
const status = { pending: 0, error: null, listeners: new Set() };
const emit = () => status.listeners.forEach((f) => { try { f({ pending: status.pending, error: status.error }); } catch {} });

// ---------- remember the chosen folder between visits ----------
const idb = () => new Promise((res, rej) => { const r = indexedDB.open('second-brain-web', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function kv(mode, key, val) {
  const db = await idb();
  return new Promise((res, rej) => { const tx = db.transaction('kv', mode === 'get' ? 'readonly' : 'readwrite'); const st = tx.objectStore('kv'); const q = mode === 'get' ? st.get(key) : st.put(val, key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
const savedHandle = () => kv('get', 'root').catch(() => null);
const rememberHandle = (h) => kv('put', 'root', h).catch(() => {});

async function permission(h, ask) {
  const o = { mode: 'readwrite' };
  if ((await h.queryPermission(o)) === 'granted') return true;
  return ask ? (await h.requestPermission(o)) === 'granted' : false;
}

// ---------- config (settings + API keys) lives in this browser's localStorage ----------
const LS = 'sb-config-files';
function restoreConfig() {
  try {
    const o = JSON.parse(localStorage.getItem(LS) || '{}');
    for (const [p, txt] of Object.entries(o)) { W.load(path.dirname(p), { dir: true }); W.load(p, { data: new TextEncoder().encode(txt), mtime: Date.now() }); }
  } catch {}
}
let cfgTimer = null;
function persistConfig() {
  clearTimeout(cfgTimer);
  cfgTimer = setTimeout(() => {
    const o = {}; W.walkFiles(CONFIG, (p, n) => { if (n.data) o[p] = new TextDecoder().decode(n.data); });
    try { localStorage.setItem(LS, JSON.stringify(o)); } catch (e) { status.error = 'Could not save settings in this browser: ' + e.message; emit(); }
  }, 50);
}

// ---------- reading the folder ----------
async function loadFolder(dir, onProgress) {
  W.reset();
  W.load(MOUNT, { dir: true });
  rootHandle = dir; rootName = dir.name; singleBrain = null;
  // If the chosen folder is itself one brain (has Documents/ + Assistant/, Notes/ or Project Overview.md), mount it as a brain inside the brains folder.
  const names = []; for await (const [n, h] of dir.entries()) names.push([n, h.kind]);
  const looksLikeBrain = names.some(([n]) => n === 'Project Overview.md' || n === 'Project_Overview.md') || (names.some(([n, k]) => n === 'Notes' && k === 'directory') && names.some(([n, k]) => n === 'Outputs' && k === 'directory'))
    || (names.some(([n, k]) => n === 'Documents' && k === 'directory') && names.some(([n, k]) => n === 'Assistant' && k === 'directory'));
  if (looksLikeBrain) singleBrain = dir.name.replace(/[^A-Za-z0-9 _.-]/g, '_').replace(/^[^A-Za-z0-9]+/, '') || 'Brain';
  const base = singleBrain ? `${MOUNT}/${singleBrain}` : MOUNT;
  if (singleBrain) W.load(base, { dir: true });
  const jobs = []; let count = 0;
  const walk = async (h, vp) => {
    for await (const [name, child] of h.entries()) {
      if (SKIP.has(name)) continue;
      const p = vp + '/' + name;
      if (child.kind === 'directory') { W.load(p, { dir: true }); jobs.push(() => walk(child, p)); }
      else jobs.push(async () => {
        const f = await child.getFile();
        if (f.size > LAZY_OVER) W.load(p, { size: f.size, mtime: f.lastModified, lazy: () => child.getFile() });
        else W.load(p, { data: new Uint8Array(await f.arrayBuffer()), mtime: f.lastModified });
        if (++count % 25 === 0 && onProgress) onProgress(count);
      });
    }
  };
  jobs.push(() => walk(dir, base));
  // directories discover more jobs while running, so keep pools alive until the queue is drained
  let active = 0;
  await new Promise((resolve) => {
    const pump = () => {
      while (active < 12 && jobs.length) { const j = jobs.shift(); active++; Promise.resolve().then(j).catch((e) => console.warn('skipped', e)).finally(() => { active--; pump(); }); }
      if (!active && !jobs.length) resolve();
    };
    pump();
  });
  restoreConfig();
  if (onProgress) onProgress(count);
  return { name: dir.name, single: singleBrain, files: count };
}

// ---------- writing back ----------
const ops = []; let timer = null, running = false;
const vpDir = (p) => path.dirname(p);
async function dirAt(vp, create) {
  let h = rootHandle;
  const rel = path.relative(MOUNT, vp).split('/').filter(Boolean);
  if (singleBrain) { if (rel[0] !== singleBrain) throw new Error('Outside the chosen folder'); rel.shift(); }
  for (const s of rel) h = await h.getDirectoryHandle(s, { create });
  return h;
}
async function doWrite(p) {
  const n = W.find(p); if (!n || n.t !== 'f') return;
  const bytes = n.data || (await W.bytes(p)); if (!bytes) return;
  const d = await dirAt(vpDir(p), true), fh = await d.getFileHandle(path.basename(p), { create: true });
  const w = await fh.createWritable(); await w.write(bytes); await w.close();
}
async function doRemove(p) {
  let d; try { d = await dirAt(vpDir(p), false); } catch { return; }
  try { await d.removeEntry(path.basename(p), { recursive: true }); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
}
async function copyTree(p) {
  const n = W.find(p); if (!n) return;
  if (n.t === 'd') { await dirAt(p, true); for (const k of [...n.kids.keys()]) await copyTree(p + '/' + k); } else await doWrite(p);
}
async function run() {
  if (running) return; running = true;
  try {
    while (ops.length) {
      const op = ops[0];
      try {
        if (op.k === 'w') await doWrite(op.p);
        else if (op.k === 'd') await dirAt(op.p, true);
        else if (op.k === 'r') await doRemove(op.p);
        else if (op.k === 'm') { await copyTree(op.b); await doRemove(op.a); }
        else if (op.k === 'c') await copyTree(op.b);
        ops.shift(); status.pending = ops.length; status.error = null; emit();
      } catch (e) {
        status.error = `Could not save ${path.basename(op.p || op.b)}: ${e.name === 'NotAllowedError' ? 'permission to the folder was lost. Reload the page and allow access again.' : e.message}`;
        emit(); running = false; timer = setTimeout(run, 5000); return; // keep the queue and retry
      }
    }
  } finally { running = false; }
}
function enqueue(op, dedupe) {
  if (dedupe && ops.some((o, i) => i > 0 && o.k === 'w' && o.p === op.p && !ops.slice(i + 1).some((x) => x.k !== 'w'))) return;
  ops.push(op); status.pending = ops.length; emit();
  clearTimeout(timer); timer = setTimeout(run, 250);
}
const isDisk = (p) => p === MOUNT || p.startsWith(MOUNT + '/');
W.hooks.onWrite = (p) => { if (p.startsWith(CONFIG)) persistConfig(); else if (isDisk(p) && rootHandle) enqueue({ k: 'w', p }, true); };
W.hooks.onMkdir = (p) => { if (p.startsWith(CONFIG)) return; if (isDisk(p) && rootHandle && p !== MOUNT) enqueue({ k: 'd', p }); };
W.hooks.onRemove = (p) => { if (p.startsWith(CONFIG)) persistConfig(); else if (isDisk(p) && rootHandle) enqueue({ k: 'r', p }); };
W.hooks.onRename = (a, b) => { if (isDisk(a) && rootHandle) enqueue({ k: 'm', a, b }); };
W.hooks.onCopy = (a, b) => { if (isDisk(b) && rootHandle) enqueue({ k: 'c', a, b }); };

// flush everything now (used before the page closes / when the user switches folder)
async function flush() { clearTimeout(timer); await run(); }
addEventListener('beforeunload', (e) => { if (ops.length) { e.preventDefault(); e.returnValue = ''; } });

module.exports = { MOUNT, loadFolder, flush, status, savedHandle, rememberHandle, permission, persistConfig, getRootName: () => rootName };

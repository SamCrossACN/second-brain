// In-memory file system with the synchronous subset of Node's `fs` that the server code uses.
// The picked brains folder is loaded into memory once (see ../disk.js) and every change is written back to the real
// folder through the File System Access API (a queue in disk.js). Paths under /.config live in localStorage.
const path = require('./path');
const { Buffer } = require('./buffer');

const enc = new TextEncoder(), dec = new TextDecoder();
let INO = 1000;
const mkdirNode = (mtime = Date.now()) => ({ t: 'd', kids: new Map(), mtime, birth: mtime, ino: ++INO });
const mkfileNode = (data, mtime = Date.now()) => ({ t: 'f', data, size: data ? data.length : 0, mtime, birth: mtime, ino: ++INO, lazy: null });
let root = mkdirNode();

const listeners = { change: [] };
const hooks = { onWrite: null, onMkdir: null, onRemove: null, onRename: null, onCopy: null };

function err(code, msg, p) { const e = new Error(`${code}: ${msg}, '${p}'`); e.code = code; return e; }
const parts = (p) => path.resolve(String(p)).split('/').filter(Boolean);
function find(p) { let n = root; for (const s of parts(p)) { if (n.t !== 'd') return null; n = n.kids.get(s); if (!n) return null; } return n; }
function parentOf(p, create) {
  const ps = parts(p); const name = ps.pop(); let n = root, cur = '';
  for (const s of ps) {
    cur += '/' + s; let k = n.kids.get(s);
    if (!k) { if (!create) throw err('ENOENT', 'no such file or directory', p); k = mkdirNode(); n.kids.set(s, k); hooks.onMkdir && hooks.onMkdir(cur); }
    if (k.t !== 'd') throw err('ENOTDIR', 'not a directory', p);
    n = k;
  }
  return { dir: n, name };
}
const toBytes = (data) => (typeof data === 'string' ? enc.encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data));
const stat = (n) => ({ isDirectory: () => n.t === 'd', isFile: () => n.t === 'f', size: n.t === 'f' ? n.size : 0, mtimeMs: n.mtime, ctimeMs: n.mtime, birthtimeMs: n.birth, ino: n.ino });

const fs = {
  existsSync: (p) => !!find(p),
  statSync(p) { const n = find(p); if (!n) throw err('ENOENT', 'no such file or directory, stat', p); return stat(n); },
  readdirSync(p, opts) {
    const n = find(p); if (!n) throw err('ENOENT', 'no such file or directory, scandir', p); if (n.t !== 'd') throw err('ENOTDIR', 'not a directory, scandir', p);
    const names = [...n.kids.keys()].sort();
    if (opts && opts.withFileTypes) return names.map((name) => { const k = n.kids.get(name); return { name, isDirectory: () => k.t === 'd', isFile: () => k.t === 'f' }; });
    return names;
  },
  readFileSync(p, encoding) {
    const n = find(p); if (!n) throw err('ENOENT', 'no such file or directory, open', p); if (n.t !== 'f') throw err('EISDIR', 'illegal operation on a directory, read', p);
    if (!n.data) throw err('EFBIG', 'this file is too large to open in the browser version', p);
    const e = typeof encoding === 'string' ? encoding : encoding && encoding.encoding;
    return e ? dec.decode(n.data) : Buffer.from(n.data);
  },
  writeFileSync(p, data) {
    const bytes = toBytes(data), { dir, name } = parentOf(p, false);
    const ex = dir.kids.get(name);
    if (ex && ex.t === 'd') throw err('EISDIR', 'illegal operation on a directory, open', p);
    const now = Date.now();
    if (ex) { ex.data = bytes; ex.size = bytes.length; ex.mtime = now; ex.lazy = null; } else dir.kids.set(name, mkfileNode(bytes, now));
    dir.mtime = now;
    hooks.onWrite && hooks.onWrite(path.resolve(p));
  },
  mkdirSync(p, opts) {
    const full = path.resolve(p), ex = find(full);
    if (ex) { if (opts && opts.recursive && ex.t === 'd') return; throw err('EEXIST', 'file already exists, mkdir', p); }
    if (!(opts && opts.recursive)) { const { dir } = parentOf(full, false); dir.kids.set(path.basename(full), mkdirNode()); hooks.onMkdir && hooks.onMkdir(full); return; }
    const ps = parts(full); let n = root, cur = '';
    for (const s of ps) { cur += '/' + s; let k = n.kids.get(s); if (!k) { k = mkdirNode(); n.kids.set(s, k); hooks.onMkdir && hooks.onMkdir(cur); } else if (k.t !== 'd') throw err('ENOTDIR', 'not a directory, mkdir', p); n = k; }
  },
  rmSync(p, opts = {}) {
    const full = path.resolve(p), n = find(full);
    if (!n) { if (opts.force) return; throw err('ENOENT', 'no such file or directory, rm', p); }
    if (n.t === 'd' && n.kids.size && !opts.recursive) throw err('ERR_FS_EISDIR', 'Path is a directory, rm', p);
    const { dir, name } = parentOf(full, false); dir.kids.delete(name); dir.mtime = Date.now();
    hooks.onRemove && hooks.onRemove(full);
  },
  unlinkSync(p) { const n = find(p); if (!n) throw err('ENOENT', 'no such file or directory, unlink', p); fs.rmSync(p, { recursive: false }); },
  rmdirSync(p) { const n = find(p); if (!n) throw err('ENOENT', 'no such file or directory, rmdir', p); if (n.kids.size) throw err('ENOTEMPTY', 'directory not empty, rmdir', p); fs.rmSync(p, { recursive: true }); },
  renameSync(a, b) {
    const from = path.resolve(a), to = path.resolve(b), n = find(from);
    if (!n) throw err('ENOENT', 'no such file or directory, rename', a);
    const { dir: fd, name: fname } = parentOf(from, false), { dir: td, name: tname } = parentOf(to, false);
    if (td.kids.has(tname)) { const ex = td.kids.get(tname); if (ex.t === 'd' && ex.kids.size) throw err('ENOTEMPTY', 'directory not empty, rename', b); }
    fd.kids.delete(fname); td.kids.set(tname, n); fd.mtime = td.mtime = Date.now();
    hooks.onRename && hooks.onRename(from, to);
  },
  cpSync(a, b) {
    const from = path.resolve(a), to = path.resolve(b), n = find(from);
    if (!n) throw err('ENOENT', 'no such file or directory, cp', a);
    const clone = (x) => { if (x.t === 'f') { const c = mkfileNode(x.data, x.mtime); c.size = x.size; c.lazy = x.lazy; c.src = x.src || x; return c; } const d = mkdirNode(x.mtime); for (const [k, v] of x.kids) d.kids.set(k, clone(v)); return d; };
    const { dir } = parentOf(to, true); dir.kids.set(path.basename(to), clone(n)); dir.mtime = Date.now();
    hooks.onCopy && hooks.onCopy(from, to);
  },
  copyFileSync(a, b) { fs.cpSync(a, b); },
  chmodSync() {},
  // enough of a stream for `request.pipe(out)`: collects chunks, writes the file when it ends
  createWriteStream(p) {
    const chunks = []; const h = {};
    const out = {
      write(c) { chunks.push(toBytes(c)); return true; },
      end(c) { if (c) chunks.push(toBytes(c)); try { fs.writeFileSync(p, Buffer.concat(chunks)); (h.finish || []).forEach((f) => f()); } catch (e) { (h.error || []).forEach((f) => f(e)); } },
      on(ev, f) { (h[ev] = h[ev] || []).push(f); return out; },
      destroy() {},
    };
    return out;
  },
};

// ---- helpers used by the disk layer and the web shell (not part of Node's fs) ----
const web = {
  hooks,
  reset() { root = mkdirNode(); },
  find, stat, parts,
  // create/replace a node while loading from disk, without telling the write-back queue
  load(p, spec) {
    const ps = parts(p); const name = ps.pop(); let n = root;
    for (const s of ps) { let k = n.kids.get(s); if (!k) { k = mkdirNode(); n.kids.set(s, k); } n = k; }
    if (spec.dir) { if (!n.kids.has(name)) n.kids.set(name, mkdirNode(spec.mtime)); return n.kids.get(name); }
    const f = mkfileNode(spec.data || null, spec.mtime); f.size = spec.size != null ? spec.size : f.size; f.lazy = spec.lazy || null; n.kids.set(name, f); return f;
  },
  walkFiles(p, cb) { const go = (n, cur) => { if (n.t === 'f') cb(cur, n); else for (const [k, v] of n.kids) go(v, cur === '/' ? '/' + k : cur + '/' + k); }; const n = find(p); if (n) go(n, path.resolve(p)); },
  async bytes(p) { const n = find(p); if (!n || n.t !== 'f') return null; if (n.data) return n.data; const src = n.src || n; if (src.lazy) { const f = await src.lazy(); return new Uint8Array(await f.arrayBuffer()); } return null; },
  mkfileNode,
};

module.exports = fs;
module.exports.__web = web;

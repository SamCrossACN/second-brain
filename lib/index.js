// The brain's file index: every folder has a short code ("EC") and every file in it gets an ID
// ("EC-01", "EC-02", ...). The registry (.brain-index.json) is the source of truth, so IDs stay
// stable; Index/Files.csv and Index/Folders.csv are regenerated from it for Excel / dashboards.
//
// sync() reconciles the registry with what is really on disk, so it picks up files created, moved
// or deleted by the app, by Claude, or by hand in Finder.
const fs = require('fs');
const path = require('path');

const REG = '.brain-index.json';
const TOP = ['Notes', 'Templates', 'Meetings', 'Outputs'];
const DEFAULT_CODES = { '': 'PRJ', Notes: 'NOT', Templates: 'TPL', Meetings: 'MTG', Outputs: 'OUT', Brain: 'BRN', Assistant: 'AST', Jira: 'JRA' };
// The index is kept in Documents/Index but covers the whole brain: these sibling folders of Documents are indexed
// too, with paths such as "Brain/Notes/x.md" (paths of Documents files stay relative to Documents).
const EXTRA = ['Brain', 'Assistant', 'Jira'];
const isExtra = (rel) => EXTRA.includes(String(rel).split('/')[0]);
const hasExtras = (dir) => path.basename(dir) === 'Documents';
// where a registry path really lives on disk
const absOf = (dir, rel) => (isExtra(rel) && hasExtras(dir) ? path.join(path.dirname(dir), rel) : path.join(dir, rel));
const STOP = new Set(['and', 'of', 'the', 'a', 'an', 'for', 'to', 'in', 'on', 'with', 'at', 'by']);
const SKIP_DIRS = new Set(['__pycache__', 'node_modules', '.git', 'dist', 'build']);
const REF_RE = /\[\[([A-Z][A-Z0-9]{1,5}-\d+)\]\]/g;
const pending = []; // [oldId, newId] pairs produced by moves/renumbering; the caller rewrites [[references]] to match
const takeChanges = () => pending.splice(0, pending.length);
const num = (n) => String(n).padStart(2, '0');
const validCode = (c) => typeof c === 'string' && /^[A-Z][A-Z0-9]{1,5}$/.test(c);
const folderOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const baseOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

// "Event Collection" -> EC, "Kafka" -> KAF, "APIM Endpoint" -> AE, "03. Event Collection" -> EC
function derivePrefix(name) {
  const words = String(name).replace(/^[\d\s._-]+/, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const sig = words.filter((w) => !STOP.has(w.toLowerCase()));
  const use = sig.length ? sig : words;
  if (!use.length) return 'GEN';
  let c;
  if (use.length === 1) { const w = use[0]; c = (/^[A-Z0-9]+$/.test(w) ? w.slice(0, 5) : w.slice(0, 3)).toUpperCase(); }
  else c = use.map((w) => w[0]).join('').slice(0, 5).toUpperCase();
  if (!/^[A-Z]/.test(c)) c = 'X' + c;
  if (c.length < 2) c = (use[0].slice(0, 2) || 'XX').toUpperCase();
  return validCode(c) ? c : 'GEN';
}

function load(dir) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(dir, REG), 'utf8'));
    if (r && r.folders && r.files) { r.gone = r.gone || []; return r; }
  } catch {}
  return { version: 1, folders: {}, files: {}, gone: [] };
}

function scan(dir) {
  const dirs = [{ rel: '', ino: 0 }], files = [];
  const walk = (abs, rel) => {
    let ents; try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? rel + '/' + e.name : e.name, full = path.join(abs, e.name);
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (st.isDirectory()) {
        if (rel === '' && !TOP.includes(e.name)) continue;
        if (e.name.endsWith('.frames')) continue; // extracted video frames belong to their video
        if (SKIP_DIRS.has(e.name) || e.name.startsWith('_')) continue; // caches and generated build folders are not content
        dirs.push({ rel: r, ino: st.ino });
        if (rel && /^Outputs(\/|$)/.test(rel) && fs.existsSync(path.join(full, 'index.html'))) continue; // a web build inside Outputs: its many files are not individual notes, so they get no IDs
        walk(full, r);
      } else if (!e.name.endsWith('.extracted.txt') && !/\.(pyc|pyo|tmp|lock)$/i.test(e.name)) {
        files.push({ rel: r, ino: st.ino, size: st.size, mtime: st.mtimeMs, created: st.birthtimeMs || st.ctimeMs });
      }
    }
  };
  walk(dir, '');
  if (hasExtras(dir)) for (const x of EXTRA) { const abs = path.join(path.dirname(dir), x); let st; try { st = fs.statSync(abs); } catch { continue; } if (st.isDirectory()) { dirs.push({ rel: x, ino: st.ino }); walk(abs, x); } }
  // a rendered .html is part of the .md it came from, not a separate item
  const all = new Set(files.map((f) => f.rel));
  return { dirs, files: files.filter((f) => !(/\.html$/i.test(f.rel) && all.has(f.rel.replace(/\.html$/i, '.md')))) };
}

// title (first "# " heading) and the [[IDs]] a note refers to
const readMd = (abs) => {
  try {
    const t = fs.readFileSync(abs, 'utf8').slice(0, 2 * 1024 * 1024);
    const m = t.match(/^#\s+(.+)$/m), refs = new Set();
    for (const x of t.matchAll(REF_RE)) refs.add(x[1]);
    return { title: m ? m[1].trim() : '', refs: [...refs] };
  } catch { return { title: '', refs: [] }; }
};

function uniqueCode(reg, want, self) {
  const taken = new Set(Object.entries(reg.folders).filter(([r]) => r !== self).map(([, f]) => f.code));
  if (!taken.has(want)) return want;
  for (let i = 2; i < 1000; i++) { const c = want.slice(0, Math.max(2, 6 - String(i).length)) + i; if (!taken.has(c)) return c; }
  return want;
}
function ensureFolder(reg, rel) {
  if (reg.folders[rel]) { delete reg.folders[rel].gone; return reg.folders[rel]; }
  const want = DEFAULT_CODES[rel] || derivePrefix(baseOf(rel));
  return (reg.folders[rel] = { code: uniqueCode(reg, want, rel), next: 1, ino: 0 });
}
function nextId(reg, folderRel) { const f = ensureFolder(reg, folderRel); return `${f.code}-${num(f.next++)}`; }

// rename/move a folder (or a file) key and everything beneath it, keeping codes and IDs
function remap(reg, from, to) {
  const re = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : null);
  for (const key of ['folders', 'files']) {
    const next = {};
    for (const [p, v] of Object.entries(reg[key])) { const n = re(p); next[n || p] = v; }
    reg[key] = next;
  }
}
// a file moved: same folder -> keep its ID; different folder -> new ID from that folder, old one kept as an alias
function moveFile(reg, from, to) {
  const e = reg.files[from]; if (!e) return;
  delete reg.files[from];
  if (folderOf(from) !== folderOf(to)) { const old = e.id; (e.aliases = e.aliases || []).push(old); e.id = nextId(reg, folderOf(to)); pending.push([old, e.id]); }
  reg.files[to] = e;
}

// Files and folders that live in other top-level folders (e.g. "Solution Hub"). Something that moved there from
// the indexed folders has left the index on purpose: it is not "deleted".
function scanOutside(dir) {
  const keys = new Set(), dirs = new Set();
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return { keys, dirs }; }
  let budget = 50000;
  const go = (abs) => {
    let es; try { es = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (budget-- <= 0 || e.name.startsWith('.')) continue;
      const full = path.join(abs, e.name); let st; try { st = fs.statSync(full); } catch { continue; }
      if (st.isDirectory()) { dirs.add(st.ino); go(full); } else keys.add(`${st.ino}:${st.size}:${Math.round(st.mtimeMs)}`);
    }
  };
  for (const e of ents) if (e.isDirectory() && !e.name.startsWith('.') && !TOP.includes(e.name) && e.name !== 'Index') { try { dirs.add(fs.statSync(path.join(dir, e.name)).ino); } catch {} go(path.join(dir, e.name)); }
  return { keys, dirs };
}

function sync(dir, reg = load(dir)) {
  const sc = scan(dir), now = Date.now();
  const curDirs = new Map(sc.dirs.map((d) => [d.rel, d]));
  let outside = null;

  // --- documents moved into the Brain folder: keep their folder codes and IDs ---
  if (hasExtras(dir)) {
    const cands = Object.keys(reg.folders).filter((r) => r !== '' && !isExtra(r) && (reg.folders[r].gone || !curDirs.has(r)) && curDirs.has('Brain/' + r) && !reg.folders['Brain/' + r]).sort((a, b) => a.split('/').length - b.split('/').length);
    for (const r of cands) { if (!reg.folders[r] || reg.folders['Brain/' + r]) continue; remap(reg, r, 'Brain/' + r); delete reg.folders['Brain/' + r].gone; }
    const curFiles = new Set(sc.files.map((f) => f.rel));
    // deleted entries whose file now sits under Brain/ come back with their old ID (or a new one, the old kept as an alias)
    reg.gone = reg.gone.filter((g) => {
      const to = 'Brain/' + g.path;
      if (isExtra(g.path) || !curFiles.has(to) || reg.files[to]) return true;
      const code = (reg.folders[folderOf(to)] || {}).code, e = { id: g.id, aliases: g.aliases || [], created: g.created, title: g.title };
      if (code && g.id.split('-')[0] !== code) { e.aliases = [...e.aliases, g.id]; e.id = nextId(reg, folderOf(to)); pending.push([g.id, e.id]); }
      reg.files[to] = e; return false;
    });
  }

  // --- folders: renamed by hand, vanished, new ---
  const missing = Object.keys(reg.folders).filter((r) => r !== '' && !reg.folders[r].gone && !curDirs.has(r)).sort((a, b) => a.split('/').length - b.split('/').length);
  for (const r of missing) {
    if (!reg.folders[r]) continue; // already moved along with its parent
    const ino = reg.folders[r].ino;
    const hit = ino && sc.dirs.find((d) => d.ino === ino && !reg.folders[d.rel]);
    if (hit) remap(reg, r, hit.rel);
    else { outside = outside || scanOutside(dir); if (ino && outside.dirs.has(ino)) delete reg.folders[r]; else reg.folders[r].gone = now; }
  }
  for (const d of sc.dirs) { const f = ensureFolder(reg, d.rel); f.ino = d.ino; }

  // --- files ---
  const cur = new Map(sc.files.map((f) => [f.rel, f]));
  const gonePaths = Object.keys(reg.files).filter((p) => !cur.has(p));
  const byKey = new Map();
  for (const p of gonePaths) { const e = reg.files[p]; if (e.ino) byKey.set(`${e.ino}:${e.size}:${Math.round(e.mtime)}`, p); }
  const added = sc.files.filter((f) => !reg.files[f.rel]).sort((a, b) => natural(folderOf(a.rel), folderOf(b.rel)) || natural(baseOf(a.rel), baseOf(b.rel)));
  const moved = new Set();
  if (hasExtras(dir)) for (const f of added) { const from = f.rel.startsWith('Brain/') && reg.files[f.rel.slice(6)] && !cur.has(f.rel.slice(6)) ? f.rel.slice(6) : null; if (from && !moved.has(from)) { moved.add(from); moveFile(reg, from, f.rel); } }
  for (const f of added) {
    if (reg.files[f.rel]) continue;
    const from = byKey.get(`${f.ino}:${f.size}:${Math.round(f.mtime)}`);
    if (from && !moved.has(from)) { moved.add(from); moveFile(reg, from, f.rel); }
    else reg.files[f.rel] = { id: nextId(reg, folderOf(f.rel)), aliases: [], created: f.created };
  }
  for (const p of gonePaths) {
    if (moved.has(p) || !reg.files[p]) continue;
    const e = reg.files[p];
    outside = outside || scanOutside(dir);
    if (e.ino && outside.keys.has(`${e.ino}:${e.size}:${Math.round(e.mtime)}`)) { delete reg.files[p]; continue; } // moved out of the index, not deleted
    reg.gone.push({ id: e.id, path: p, title: e.title || '', aliases: e.aliases || [], created: e.created, deleted: now });
    delete reg.files[p];
  }
  for (const f of sc.files) {
    const e = reg.files[f.rel]; if (!e) continue;
    const key = `${f.size}:${Math.round(f.mtime)}`;
    if ((e.key !== key || e.refs === undefined) && /\.(md|markdown)$/i.test(f.rel)) { const info = readMd(absOf(dir, f.rel)); e.title = info.title; e.refs = info.refs; }
    Object.assign(e, { ino: f.ino, size: f.size, mtime: f.mtime, key, created: e.created || f.created });
  }
  save(dir, reg, name(dir));
  return reg;
}
const name = (dir) => path.basename(dir);

// ---- references: [[EC-03]] ----
// every ID anyone could still be using -> where it points now
function refTable(reg) {
  const m = {};
  for (const [p, e] of Object.entries(reg.files)) {
    const info = { path: p, title: e.title || baseOf(p).replace(/\.[^.]+$/, '') };
    for (const a of e.aliases || []) m[a] = { ...info, alias: e.id };
  }
  for (const [p, e] of Object.entries(reg.files)) m[e.id] = { path: p, title: e.title || baseOf(p).replace(/\.[^.]+$/, '') };
  for (const g of reg.gone) if (!m[g.id]) m[g.id] = { path: g.path, title: g.title || baseOf(g.path), deleted: true };
  return m;
}
// target path -> notes that refer to it
function backlinks(reg) {
  const t = refTable(reg), out = {};
  for (const [p, e] of Object.entries(reg.files)) for (const r of e.refs || []) { const x = t[r]; if (x && !x.deleted && x.path !== p) (out[x.path] = out[x.path] || []).push(p); }
  return out;
}

// ---- output ----
const cell = (v) => { const s = String(v == null ? '' : v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const stamp = (ms) => { if (!ms) return ''; const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const rows = (arr) => '﻿' + arr.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

function put(file, text) { try { if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return; } catch {} fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

function save(dir, reg, brainName) {
  const idKey = (id) => { const m = id.match(/^([A-Z0-9]+)-(\d+)$/); return m ? [m[1], +m[2]] : [id, 0]; };
  const active = Object.entries(reg.files).map(([p, e]) => ({ p, e })).sort((a, b) => { const x = idKey(a.e.id), y = idKey(b.e.id); return x[0] === y[0] ? x[1] - y[1] : natural(x[0], y[0]); });
  const files = [['ID', 'Name', 'Title', 'Type', 'Folder code', 'Folder', 'Path', 'Size (bytes)', 'Created', 'Modified', 'Status', 'Previous IDs']];
  for (const { p, e } of active) files.push([e.id, baseOf(p), e.title || '', (path.extname(p).slice(1) || '').toLowerCase(), (reg.folders[folderOf(p)] || {}).code || '', folderOf(p) || '(brain root)', p, e.size, stamp(e.created), stamp(e.mtime), 'active', (e.aliases || []).join(' ')]);
  for (const g of reg.gone) files.push([g.id, baseOf(g.path), g.title || '', (path.extname(g.path).slice(1) || '').toLowerCase(), g.id.split('-')[0], folderOf(g.path) || '(brain root)', g.path, '', stamp(g.created), '', `deleted ${stamp(g.deleted)}`, (g.aliases || []).join(' ')]);
  const count = {};
  for (const { p } of active) count[folderOf(p)] = (count[folderOf(p)] || 0) + 1;
  const folders = [['Code', 'Name', 'Path', 'Files', 'Next number', 'Status']];
  for (const [r, f] of Object.entries(reg.folders).sort((a, b) => natural(a[0], b[0]))) folders.push([f.code, r ? baseOf(r) : brainName, r || '(brain root)', count[r] || 0, f.next, f.gone ? 'deleted' : 'active']);
  const tbl = refTable(reg), links = [['From ID', 'From', 'From title', 'To ID (as written)', 'To ID (now)', 'To', 'To title', 'Status']];
  for (const { p, e } of active) for (const r of e.refs || []) {
    const x = tbl[r];
    links.push([e.id, p, e.title || '', r, x ? (x.alias || r) : '', x ? x.path : '', x ? x.title : '', !x ? 'broken' : x.deleted ? 'deleted' : x.alias ? 'old ID (still resolves)' : 'ok']);
  }
  put(path.join(dir, REG), JSON.stringify(reg, null, 1));
  put(path.join(dir, 'Index', 'Links.csv'), rows(links));
  put(path.join(dir, 'Index', 'Files.csv'), rows(files));
  put(path.join(dir, 'Index', 'Folders.csv'), rows(folders));
}

// ---- operations the app calls ----
// After the app moves/renames something on disk: keep IDs for renames, re-ID files that changed folder.
function moved(dir, from, to) {
  const reg = load(dir);
  if (reg.folders[from]) remap(reg, from, to);
  else if (reg.files[from]) { ensureFolder(reg, folderOf(to)); moveFile(reg, from, to); }
  return sync(dir, reg);
}
// Many renames at once (applied in order), then a single sync.
function movedMany(dir, pairs) {
  const reg = load(dir); // the registry as it was BEFORE the renames
  for (const [from, to] of pairs) {
    if (reg.folders[from]) remap(reg, from, to);
    else if (reg.files[from]) { ensureFolder(reg, folderOf(to)); moveFile(reg, from, to); }
  }
  return sync(dir, reg);
}
// The user picked their own code for a folder. Files directly in it are renumbered from 01.
function setPrefix(dir, folderRel, code) {
  const c = String(code || '').trim().toUpperCase();
  if (!validCode(c)) throw Object.assign(new Error('A code is 2-6 letters or digits and starts with a letter, e.g. EC'), { status: 400 });
  const reg = sync(dir);
  const f = reg.folders[folderRel];
  if (!f) throw Object.assign(new Error('Folder not found'), { status: 404 });
  if (Object.entries(reg.folders).some(([r, x]) => r !== folderRel && x.code === c)) throw Object.assign(new Error(`The code ${c} is already used by another folder`), { status: 409 });
  if (f.code === c) return reg;
  f.code = c; f.next = 1;
  const mine = Object.entries(reg.files).filter(([p]) => folderOf(p) === folderRel).sort((a, b) => (a[1].created || 0) - (b[1].created || 0) || natural(a[0], b[0]));
  for (const [, e] of mine) { const old = e.id; (e.aliases = e.aliases || []).push(old); e.id = `${c}-${num(f.next++)}`; pending.push([old, e.id]); }
  for (const g of reg.gone) if (g.id.startsWith(f.code + '-')) { /* retired IDs stay as they are */ }
  save(dir, reg, name(dir));
  return reg;
}

module.exports = { absOf, REF_RE, takeChanges, refTable, backlinks, sync, load, moved, movedMany, setPrefix, derivePrefix, validCode, folderOf };

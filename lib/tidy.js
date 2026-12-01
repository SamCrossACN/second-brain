// Remove leading number prefixes from folder and file names ("03. Event Collection" -> "Event Collection",
// "01 Adobe SDK Audit.md" -> "Adobe SDK Audit.md"), fixing every link that pointed at them.
//
// plan()  : what would change (nothing is touched)
// apply() : backs the brain up, renames (deepest first), keeps file IDs, then rewrites links in notes
const fs = require('fs');
const os = require('os');
const path = require('path');
const Idx = require('./index');

const TOP = ['Notes', 'Templates', 'Meetings', 'Outputs'];
const posix = path.posix;
// 1-3 digits then a separator then something: "01 X", "03. X", "00_X". Years (2024 Plan) are left alone.
const PREFIX = /^\d{1,3}[.\s_-]+(?=\S)/;
const SKIP_DIR = (n) => n.startsWith('.') || n.startsWith('_') || n === '__pycache__' || n === 'node_modules';

function stripName(name, isFile) {
  if (!isFile) return name.replace(PREFIX, '');
  const ext = path.extname(name), stem = ext ? name.slice(0, -ext.length) : name;
  // "01 Foo.html 2.html" style names: only the leading prefix matters
  const s = stem.replace(PREFIX, '');
  return s === stem ? name : s + ext;
}

function walk(dir) {
  const items = []; // { rel, isDir }
  const go = (abs, rel) => {
    let ents; try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        if (e.name.endsWith('.frames')) continue;
        if (rel !== '' && SKIP_DIR(e.name)) continue;
        if (rel === '' && !TOP.includes(e.name)) continue;
        items.push({ rel: r, isDir: true }); go(path.join(abs, e.name), r);
      } else if (rel !== '' && !e.name.endsWith('.extracted.txt')) items.push({ rel: r, isDir: false });
    }
  };
  go(dir, '');
  return items;
}

function plan(dir) {
  const items = walk(dir);
  const existing = new Set(items.map((i) => i.rel.toLowerCase()));
  const byParent = new Map();
  for (const it of items) {
    const parent = posix.dirname(it.rel) === '.' ? '' : posix.dirname(it.rel);
    const base = posix.basename(it.rel);
    const nn = stripName(base, !it.isDir);
    it.newName = nn;
    (byParent.get(parent) || byParent.set(parent, []).get(parent)).push(it);
  }
  const renames = [], skipped = [];
  for (const [, sibs] of byParent) {
    const taken = new Map(); // lower-case final name -> count
    for (const s of sibs) { const f = (s.newName !== posix.basename(s.rel) ? s.newName : posix.basename(s.rel)).toLowerCase(); taken.set(f, (taken.get(f) || 0) + 1); }
    for (const s of sibs) {
      const base = posix.basename(s.rel);
      if (s.newName === base) continue;
      if (!s.newName.trim()) { skipped.push({ path: s.rel, reason: 'nothing left after removing the prefix' }); continue; }
      if (taken.get(s.newName.toLowerCase()) > 1) { skipped.push({ path: s.rel, reason: `"${s.newName}" would clash with another item in the same folder` }); continue; }
      renames.push({ from: s.rel, name: s.newName, isDir: s.isDir });
    }
  }
  // deepest first, so a folder is renamed after everything inside it
  renames.sort((a, b) => b.from.split('/').length - a.from.split('/').length || a.from.localeCompare(b.from));
  const names = new Map(renames.map((r) => [r.from, r.name]));
  const mapPath = (p) => { const segs = p.split('/'), out = []; for (let i = 0; i < segs.length; i++) out.push(names.get(segs.slice(0, i + 1).join('/')) || segs[i]); return out.join('/'); };
  return { items, renames, skipped, mapPath, names, existing };
}

function backup(dir) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const dest = path.join(os.homedir(), 'SecondBrain-backups', `${path.basename(dir)}-${stamp}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(dir, dest, { recursive: true });
  return dest;
}

const enc = (s) => s.replace(/ /g, '%20');
function rewriteText(text, fileOld, fileNew, P, oldSet, pairs) {
  const baseOld = posix.dirname(fileOld) === '.' ? '' : posix.dirname(fileOld);
  const baseNew = posix.dirname(fileNew) === '.' ? '' : posix.dirname(fileNew);
  const fixUrl = (raw) => {
    let wrapped = false, u = raw;
    if (u.startsWith('<') && u.endsWith('>')) { wrapped = true; u = u.slice(1, -1); }
    if (!u || /^[a-z][a-z0-9+.-]*:/i.test(u) || u[0] === '#' || u[0] === '/' || u.startsWith('[[')) return raw;
    const h = u.search(/[#?]/), tail = h >= 0 ? u.slice(h) : '', pth = h >= 0 ? u.slice(0, h) : u;
    let dec = pth; try { dec = decodeURI(pth); } catch {}
    const target = posix.normalize(posix.join(baseOld, dec));
    if (target.startsWith('..') || !oldSet.has(target)) return raw; // outside the brain, or already broken: leave it
    const rel = posix.relative(baseNew, P.mapPath(target));
    if (rel === dec) return raw;
    const out = (pth.includes('%20') ? enc(rel) : rel) + tail;
    return wrapped ? `<${out}>` : out;
  };
  // [text](url "title")  and  [ref]: url
  let t = text.replace(/(\]\()([^)\n]+)(\))/g, (m0, a, inner, c) => {
    const mm = inner.match(/^(<[^>]*>|.*?)((?:\s+"[^"]*")?)$/);
    return a + fixUrl(mm[1].trim()) + (mm[2] || '') + c;
  });
  t = t.replace(/^(\s*\[[^\]]+\]:\s*)(\S+)/gm, (m0, a, u) => a + fixUrl(u));
  // plain mentions of brain paths ("Notes/Workstreams/03. Event Collection/...")
  for (const [o, n] of pairs) if (t.includes(o)) t = t.split(o).join(n);
  return t;
}

function mdFiles(items, dir) {
  const out = items.filter((i) => !i.isDir && /\.(md|markdown)$/i.test(i.rel)).map((i) => i.rel);
  if (fs.existsSync(path.join(dir, 'Project Overview.md'))) out.push('Project Overview.md');
  return out;
}

// dryRun: just report. Otherwise: back up, rename, update the index, fix links.
function tidy(dir, { apply = false } = {}) {
  const P = plan(dir);
  const report = { renames: P.renames.length, skipped: P.skipped, sample: P.renames.slice(0, 12).map((r) => `${r.from}  →  ${r.name}`), backup: null, linksFixed: 0, failed: [] };
  if (!apply || !P.renames.length) return report;

  report.backup = backup(dir);
  Idx.sync(dir); // IDs are assigned from the old order (01, 02, ...) before the names change
  const pairs = [], done = new Map();
  for (const r of P.renames) {
    const parent = posix.dirname(r.from) === '.' ? '' : posix.dirname(r.from);
    const to = parent ? `${parent}/${r.name}` : r.name;
    try {
      fs.renameSync(path.join(dir, r.from), path.join(dir, to));
      for (const suf of ['.extracted.txt', '.frames']) { const a = path.join(dir, r.from + suf); if (fs.existsSync(a)) fs.renameSync(a, path.join(dir, to + suf)); }
      pairs.push([r.from, to]); done.set(r.from, r.name);
    } catch (e) { report.failed.push(`${r.from}: ${e.message}`); }
  }
  Idx.movedMany(dir, pairs); // renames keep their IDs and folder codes

  // links: resolve every link from the file's OLD location, point it at the NEW one
  const names = done;
  const mapPath = (p) => { const segs = p.split('/'), out = []; for (let i = 0; i < segs.length; i++) out.push(names.get(segs.slice(0, i + 1).join('/')) || segs[i]); return out.join('/'); };
  const PP = { mapPath };
  const oldSet = new Set(P.items.map((i) => i.rel)); oldSet.add('Project Overview.md');
  const pathPairs = [...done.keys()].map((o) => [o, mapPath(o)]).filter(([o, n]) => o !== n).sort((a, b) => b[0].length - a[0].length);
  for (const f of mdFiles(P.items, dir)) {
    const nf = mapPath(f), abs = path.join(dir, nf);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8'), next = rewriteText(text, f, nf, PP, oldSet, pathPairs);
    if (next !== text) { fs.writeFileSync(abs, next); report.linksFixed++; }
  }
  Idx.sync(dir);
  return report;
}

module.exports = { tidy, plan, stripName };

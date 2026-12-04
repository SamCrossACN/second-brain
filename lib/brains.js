// Brain filesystem helpers: structure, safe paths, tree listing.
const fs = require('fs');
const path = require('path');
const os = require('os');

// Where brains live. Priority: BRAINS_DIR env (locked) > saved setting > default.
const CONFIG_DIR = process.env.SB_CONFIG_DIR || path.join(os.homedir(), '.second-brain');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const DEFAULT_ROOT = path.resolve(process.env.SB_DEFAULT_BRAINS || path.join(__dirname, '..', 'brains'));
const LOCKED = !!process.env.BRAINS_DIR;
const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; } };
const writeConfig = (c) => { fs.mkdirSync(CONFIG_DIR, { recursive: true }); fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2)); };
let ROOT = path.resolve(LOCKED ? process.env.BRAINS_DIR : readConfig().brainsDir || DEFAULT_ROOT);

const OVERVIEW = 'Project Overview.md';
const LEGACY_OVERVIEW = 'Project_Overview.md'; // older brains: migrated automatically
const WRITABLE_TOP = [OVERVIEW, LEGACY_OVERVIEW, 'Notes', 'Templates', 'Meetings', 'Outputs', 'Documents', 'Output'];
// The fixed skeleton of every brain: cannot be renamed, moved or deleted.
const PROTECTED = [OVERVIEW, 'Notes', 'Templates', 'Meetings', 'Outputs', 'Assistant', 'Assistant/Meetings', 'Assistant/Reports', 'Brain'];
const isProtected = (rel) => { const r = String(rel).split(path.sep).join('/').replace(/^\/+|\/+$/g, ''); return PROTECTED.includes(r) || r === 'Index' || r.startsWith('Index/'); };

const OVERVIEW_STARTER = (name) => `# ${name}: Project Overview

## Purpose

<!-- What is this project and why does it exist? -->

## Key Facts

- **Client / owner:**
- **Timeline:**
- **Key stakeholders:**

## Scope

## Notes for Claude

<!-- Anything Claude should always know when writing notes for this project (terminology, naming conventions, what to avoid). -->
`;

const TEMPLATE_STARTER = `# [Document Title]

| | |
|---|---|
| **Version** | 0.1 |
| **Status** | Draft |
| **Last updated** | YYYY-MM-DD |

## 1. Summary

<!-- Instruction to Claude: summarise from the notes. -->

## 2. Details

## 3. Open Questions
`;

function ensureRoot() {
  fs.mkdirSync(ROOT, { recursive: true });
}

function validName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(name) && !name.includes('..');
}

// A brain is a folder with two halves: Documents/ (Notes, Templates, Meetings, Outputs, Project Overview.md: the Documents tab)
// and Assistant/ (Meetings, Reports and the Assistant's own data: the Assistant tab).
// brainDir() is the Documents half, so everything that works on notes uses it unchanged; brainRoot() is the whole brain.
function brainRoot(name) {
  if (!validName(name)) throw httpError(400, 'Invalid brain name');
  return path.join(ROOT, name);
}
function brainDir(name) {
  const root = brainRoot(name);
  ensureLayout(root);
  return path.join(root, 'Documents');
}
const jiraDir = (name) => path.join(brainRoot(name), 'Jira'); // the Jira tab's pulled boards: written only by the Jira connection
// The Brain tab: the reference documents and knowledge of the project (specs, contracts, architecture, policies ...). The AI reads it
// in every task; only the Brain tab changes it.
const knowledgeDir = (name) => { const root = brainRoot(name); ensureLayout(root); return path.join(root, 'Brain'); };
function hasKnowledge(name) {
  const walk = (d, depth) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return false; } return es.some((e) => !e.name.startsWith('.') && (e.isDirectory() ? depth < 6 && walk(path.join(d, e.name), depth + 1) : true)); };
  try { return walk(knowledgeDir(name), 0); } catch { return false; }
}
function knowledgeTree(name) {
  const base = knowledgeDir(name);
  const go = (dir) => {
    let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    const names = new Set(es.map((e) => e.name)), out = [];
    for (const e of es) {
      if (e.name.startsWith('.') || e.name.endsWith('.extracted.txt') || e.name.endsWith('.frames')) continue;
      const full = path.join(dir, e.name), rel = 'Brain/' + path.relative(base, full).split(path.sep).join('/');
      if (e.isDirectory()) out.push({ type: 'dir', name: e.name, path: rel, children: go(full) });
      else { let st = { size: 0, mtimeMs: 0 }; try { st = fs.statSync(full); } catch {} out.push({ type: 'file', name: e.name, path: rel, size: st.size, mtime: st.mtimeMs, extracted: names.has(e.name + '.extracted.txt') }); }
    }
    return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
  };
  return go(base);
}
const assistantDir = (name) => { const root = brainRoot(name); ensureLayout(root); return path.join(root, 'Assistant'); };
const ASSISTANT_TOP = ['Meetings', 'Reports'];

// Older brains kept Notes, Templates, Meetings, Outputs ... directly in the brain folder. The first time one is opened,
// everything is moved (renamed, never copied or deleted) into Documents/, and what the Assistant created moves into Assistant/.
const laid = new Set();
const KEEP_AT_ROOT = new Set(['Documents', 'Assistant', 'Jira', 'Brain', '.git', '.gitignore', '.DS_Store', 'Thumbs.db', 'desktop.ini']);
function ensureLayout(root) {
  if (laid.has(root)) return;
  if (!fs.existsSync(root)) return; // not a brain (yet): decide again next time
  const docs = path.join(root, 'Documents'), asst = path.join(root, 'Assistant');
  const mv = (a, b) => { try { if (fs.existsSync(a) && !fs.existsSync(b)) { fs.mkdirSync(path.dirname(b), { recursive: true }); fs.renameSync(a, b); return true; } } catch (e) { console.warn('layout: could not move', a, e.message); } return false; };
  let names = []; try { names = fs.readdirSync(root); } catch {}
  // the oldest layout called the outputs folder "Documents": give it its real name first
  if (names.includes('Documents') && names.includes('Notes') && !fs.existsSync(path.join(docs, 'Notes'))) {
    if (!names.includes('Outputs')) mv(docs, path.join(root, 'Outputs')); else mv(docs, path.join(root, 'Outputs', 'Old Documents'));
    names = fs.readdirSync(root);
  }
  const legacy = names.filter((n) => !KEEP_AT_ROOT.has(n));
  fs.mkdirSync(docs, { recursive: true });
  for (const n of legacy) mv(path.join(root, n), path.join(docs, n));
  fs.mkdirSync(path.join(asst, 'Meetings'), { recursive: true });
  fs.mkdirSync(path.join(asst, 'Reports'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Brain'), { recursive: true });
  // Jira pulled into Notes/Jira by an earlier version belongs in the Jira folder of the brain, not in Documents
  const oldJira = path.join(docs, 'Notes', 'Jira');
  if (!mv(oldJira, path.join(root, 'Jira'))) { // a Jira folder already exists (a newer pull): bring each old board folder across without overwriting anything
    try {
      for (const e of fs.existsSync(oldJira) ? fs.readdirSync(oldJira, { withFileTypes: true }) : []) {
        let name = e.name, i = 1; while (fs.existsSync(path.join(root, 'Jira', name))) name = `${e.name} (older copy${i > 1 ? ' ' + i : ''})`, i++;
        mv(path.join(oldJira, e.name), path.join(root, 'Jira', name));
      }
      if (fs.existsSync(oldJira) && !fs.readdirSync(oldJira).length) fs.rmdirSync(oldJira);
    } catch (e) { console.warn('layout: could not merge Jira', e.message); }
  }
  // what the Assistant created belongs in Assistant/
  mv(path.join(docs, '.assistant.json'), path.join(asst, '.assistant.json'));
  try {
    const st = JSON.parse(fs.readFileSync(path.join(asst, '.assistant.json'), 'utf8'));
    const stems = (st.series || []).map((x) => cleanName(x && x.name).toLowerCase()).filter(Boolean);
    const dated = /^(.*) (\d{4}-\d{2}-\d{2})(?: \(\d+\))?$/;
    const mdir = path.join(docs, 'Meetings');
    for (const e of fs.existsSync(mdir) ? fs.readdirSync(mdir, { withFileTypes: true }) : []) {
      const m = e.isDirectory() && e.name.match(dated);
      if (m && stems.includes(m[1].toLowerCase())) mv(path.join(mdir, e.name), path.join(asst, 'Meetings', e.name));
    }
  } catch {}
  const odir = path.join(docs, 'Outputs');
  for (const e of fs.existsSync(odir) ? fs.readdirSync(odir, { withFileTypes: true }) : []) {
    if (e.isDirectory() && /^Daily Report \d{4}-\d{2}-\d{2}( \(\d+\))?$/.test(e.name)) mv(path.join(odir, e.name), path.join(asst, 'Reports', e.name));
  }
  laid.add(root);
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function ensureStructure(dir, name) {
  fs.mkdirSync(path.join(dir, 'Notes'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Templates'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Meetings'), { recursive: true });
  // earlier versions called this folder "Output" and then "Documents": rename it in place (contents kept)
  const outs = path.join(dir, 'Outputs');
  for (const old of ['Documents', 'Output']) { const o = path.join(dir, old); if (fs.existsSync(o) && !fs.existsSync(outs)) fs.renameSync(o, outs); }
  fs.mkdirSync(outs, { recursive: true });
  migrateOutputs(dir);
  const ov = path.join(dir, OVERVIEW), legacy = path.join(dir, LEGACY_OVERVIEW);
  if (!fs.existsSync(ov)) {
    // keep an existing overview: rename the old file rather than starting a blank one
    if (fs.existsSync(legacy)) fs.renameSync(legacy, ov); else fs.writeFileSync(ov, OVERVIEW_STARTER(name));
  }
}

// A readable file/folder name that is unique inside `dirFull` ("Name", then "Name (2)", ...).
function cleanName(raw) { return String(raw || '').replace(/\.md$/i, '').replace(/[\\/:\0]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 100); }
function uniqueName(dirFull, base, ext = '') {
  let n = base, i = 1;
  while (fs.existsSync(path.join(dirFull, n + ext))) n = `${base} (${++i})`;
  return n;
}
// An older brain kept Outputs/Markdown and Outputs/HTML: flatten them into plain "Name.md" + "Name.html".
function migrateOutputs(dir) {
  const out = path.join(dir, 'Outputs'), mdDir = path.join(out, 'Markdown'), htmlDir = path.join(out, 'HTML');
  if (!fs.existsSync(mdDir) && !fs.existsSync(htmlDir)) return;
  const walk = (d, rel = '') => !fs.existsSync(d) ? [] : fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name), path.join(rel, e.name)) : e.name.endsWith('.md') ? [path.join(rel, e.name)] : []);
  for (const f of walk(mdDir)) {
    const base = uniqueName(out, path.basename(f, '.md').replace(/_/g, ' ').trim() || 'Document', '.md');
    fs.renameSync(path.join(mdDir, f), path.join(out, base + '.md'));
    const h = path.join(htmlDir, f.replace(/\.md$/i, '.html'));
    if (fs.existsSync(h)) fs.renameSync(h, path.join(out, base + '.html'));
  }
  // drop the old folders only when nothing else of the user's is left in them
  const prune = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) prune(path.join(d, e.name)); if (!fs.readdirSync(d).length) fs.rmdirSync(d); };
  prune(mdDir); prune(htmlDir);
}

// ---- meetings: Meetings/<Name>/ holds recordings + transcripts and "<Name>.md" (the notes) ----
const KINDS = {
  transcript: ['txt', 'vtt', 'srt', 'md', 'docx', 'doc', 'rtf', 'odt', 'pdf'],
  video: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm'],
  audio: ['m4a', 'mp3', 'wav', 'aac', 'flac', 'ogg', 'opus', 'caf'],
};
const kindOf = (name) => { const e = path.extname(name).slice(1).toLowerCase(); return Object.keys(KINDS).find((k) => KINDS[k].includes(e)) || 'other'; };
function createMeeting(brain, rawName) {
  const name = cleanName(rawName);
  if (!name) throw httpError(400, 'A name must be provided');
  const root = safePath(brain, 'Meetings', { write: true });
  fs.mkdirSync(root, { recursive: true });
  const label = uniqueName(root, name);
  fs.mkdirSync(path.join(root, label));
  return { folder: `Meetings/${label}`, label };
}
function listMeetings(brain) {
  const root = safePath(brain, 'Meetings');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((d) => {
      const dirRel = `Meetings/${d.name}`, notesName = d.name + '.md';
      const entries = fs.readdirSync(path.join(root, d.name), { withFileTypes: true }).filter((e) => !e.isDirectory() && !e.name.startsWith('.') && !e.name.endsWith('.extracted.txt'));
      const files = entries.filter((e) => e.name !== notesName).map((e) => {
        const st = fs.statSync(path.join(root, d.name, e.name));
        return { name: e.name, path: `${dirRel}/${e.name}`, size: st.size, kind: kindOf(e.name) };
      });
      const hasNotes = entries.some((e) => e.name === notesName);
      return { folder: dirRel, label: d.name, name: d.name, created: fs.statSync(path.join(root, d.name)).birthtimeMs, files, notes: hasNotes ? `${dirRel}/${notesName}` : null };
    });
}

// ---- the file index (folder codes + file IDs) ----
const Idx = require('./index');
// A file that gets a new ID (moved to another folder, folder code changed) must not break the notes that
// refer to it: rewrite their [[OLD]] to [[NEW]]. Old IDs also keep resolving through the index.
function afterIndex(dir, reg) {
  const changes = Idx.takeChanges();
  if (!changes.length) return reg;
  const map = Object.fromEntries(changes);
  const files = Object.keys(reg.files).filter((p) => /\.(md|markdown)$/i.test(p));
  let touched = 0;
  for (const p of files) {
    const abs = path.join(dir, p);
    let t; try { t = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const n = t.replace(Idx.REF_RE, (m0, id) => (map[id] ? `[[${map[id]}]]` : m0));
    if (n !== t) { fs.writeFileSync(abs, n); touched++; }
  }
  return touched ? Idx.sync(dir) : reg;
}
const syncIndex = (brain) => { const dir = brainDir(brain); return afterIndex(dir, Idx.sync(dir)); };
let idxTimer = {};
// edits to an existing file only change its modified time: batch those so we don't rewrite the CSVs on every autosave
function scheduleIndex(brain) { clearTimeout(idxTimer[brain]); idxTimer[brain] = setTimeout(() => { try { syncIndex(brain); } catch {} }, 3000); }
const indexMoved = (brain, from, to) => { const dir = brainDir(brain); return afterIndex(dir, Idx.moved(dir, from, to)); };
function setPrefix(brain, folder, code) {
  const rel = String(folder || '').replace(/^\/+|\/+$/g, '');
  safePath(brain, rel);
  const dir = brainDir(brain);
  afterIndex(dir, Idx.setPrefix(dir, rel, code));
  return { code: Idx.load(dir).folders[rel].code };
}
// ID -> { path, title } for [[references]] (also old IDs), used when rendering notes
const refTable = (brain) => Idx.refTable(syncIndex(brain));
function indexSummary(brain) {
  const reg = syncIndex(brain);
  return { folders: Object.fromEntries(Object.entries(reg.folders).map(([p, f]) => [p, { code: f.code, next: f.next, deleted: !!f.gone }])), files: Object.fromEntries(Object.entries(reg.files).map(([p, e]) => [p, { id: e.id, aliases: e.aliases || [] }])) };
}

function listBrains() {
  ensureRoot();
  return fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));
}

function createBrain(name) {
  const root = brainRoot(name);
  if (fs.existsSync(root)) throw httpError(409, 'A brain with that name already exists');
  fs.mkdirSync(root, { recursive: true });
  const dir = brainDir(name);
  ensureStructure(dir, name);
  fs.writeFileSync(path.join(dir, 'Templates', 'Document_Template.md'), TEMPLATE_STARTER);
  Idx.sync(dir);
  return name;
}

// Resolve a brain-relative path and make sure it cannot escape the brain,
// and (for writes) only touches the sanctioned top-level locations.
function safePath(brain, rel, { write = false } = {}) {
  const root = brainRoot(brain);
  if (!fs.existsSync(root)) throw httpError(404, 'Brain not found');
  if (typeof rel !== 'string' || rel.includes('\0')) throw httpError(400, 'Invalid path');
  // paths starting with Assistant/ belong to the Assistant tab; everything else is relative to Documents/
  const first = rel.replace(/^\/+/, '').split('/')[0];
  if (first === 'Assistant') {
    const base = assistantDir(brain), full = path.resolve(root, rel);
    if (full !== base && !full.startsWith(base + path.sep)) throw httpError(400, 'Path escapes brain');
    const top = path.relative(base, full).split(path.sep)[0];
    if (write && !ASSISTANT_TOP.includes(top)) throw httpError(403, 'Cannot write there');
    return full;
  }
  if (first === 'Brain') { // the Brain tab's reference documents: the user can add, edit and delete them
    const base = knowledgeDir(brain), full = path.resolve(root, rel);
    if (full !== base && !full.startsWith(base + path.sep)) throw httpError(400, 'Path escapes brain');
    return full;
  }
  if (first === 'Jira') { // pulled Jira boards: readable (dashboards, tickets), never written through the file API
    const base = jiraDir(brain), full = path.resolve(root, rel);
    if (full !== base && !full.startsWith(base + path.sep)) throw httpError(400, 'Path escapes brain');
    if (write) throw httpError(403, 'Jira data is updated by pulling the board');
    return full;
  }
  const base = brainDir(brain);
  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) throw httpError(400, 'Path escapes brain');
  const top = path.relative(base, full).split(path.sep)[0];
  if (write && top === 'Index') throw httpError(403, 'The index is generated automatically and cannot be edited, moved or deleted');
  if (write && !WRITABLE_TOP.includes(top) && !customSection(base, top)) throw httpError(403, 'Cannot write there');
  return full;
}

// any other folder already sitting in the brain root (e.g. "Solution Hub") is a pinned section: editable, but outside the index
const STANDARD = ['Notes', 'Templates', 'Meetings', 'Outputs', 'Index', 'Assistant', 'Jira', 'Brain'];
function customSection(base, top) {
  if (!top || top.startsWith('.') || STANDARD.includes(top)) return false;
  try { return fs.statSync(path.join(base, top)).isDirectory(); } catch { return false; }
}
// A web build (a folder holding an index.html, e.g. "Outputs/Solution Hub") that lives inside Outputs is also pinned at the top of the file tree.
function siteFolders(base) {
  const out = [];
  const go = (abs, rel, depth) => {
    let es; try { es = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('_') || e.name.endsWith('.frames')) continue;
      const r = rel + '/' + e.name, full = path.join(abs, e.name);
      if (fs.existsSync(path.join(full, 'index.html'))) out.push(r); // its own sub-folders belong to the site
      else if (depth < 3) go(full, r, depth + 1);
    }
  };
  go(path.join(base, 'Outputs'), 'Outputs', 1);
  return out;
}
function tree(dir, base = dir) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (d.isDirectory()) out.push({ type: 'dir', name: d.name, path: rel, children: tree(full, base) });
    else out.push({ type: 'file', name: d.name, path: rel });
  }
  return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
}

function brainTree(name) {
  const dir = brainDir(name);
  if (!fs.existsSync(dir)) throw httpError(404, 'Brain not found');
  ensureStructure(dir, name);
  const reg = afterIndex(dir, Idx.sync(dir));
  const all = tree(dir);
  // attach folder codes and file IDs so the explorer can show them
  const mark = (nodes) => { for (const n of nodes) { if (n.type === 'dir') { const f = reg.folders[n.path]; if (f) n.code = f.code; mark(n.children); } else { const e = reg.files[n.path]; if (e) { n.id = e.id; if (e.title) n.title = e.title; } } } };
  mark(all);
  const pick = (n) => (all.find((x) => x.name === n) || { children: [] }).children || [];
  return {
    all,
    overview: OVERVIEW,
    overviewId: (reg.files[OVERVIEW] || {}).id || null,
    rootCode: (reg.folders[''] || {}).code || null,
    sections: [...all.filter((n) => n.type === 'dir' && customSection(dir, n.name)).map((n) => n.path), ...siteFolders(dir)],
    refs: Idx.refTable(reg),
    backlinks: Idx.backlinks(reg),
    notes: pick('Notes'),
    templates: pick('Templates'),
  };
}

function settings() {
  return { root: ROOT, defaultRoot: DEFAULT_ROOT, isDefault: ROOT === DEFAULT_ROOT, locked: LOCKED, brains: listBrains().length };
}

// Switch the base folder, optionally moving the existing brains into it.
function changeRoot(target, move) {
  if (LOCKED) throw httpError(409, 'The brains folder is fixed by the BRAINS_DIR environment variable.');
  if (typeof target !== 'string' || !path.isAbsolute(target)) throw httpError(400, 'Choose a full folder path.');
  const next = path.resolve(target);
  if (next === ROOT) throw httpError(400, 'That is already the brains folder.');
  if (next === path.parse(next).root) throw httpError(400, 'Choose a folder, not the disk root.');
  const inside = (a, b) => { const r = path.relative(a, b); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
  if (inside(ROOT, next)) throw httpError(400, 'The new folder cannot be inside the current brains folder.');
  if (inside(next, ROOT)) throw httpError(400, 'The new folder cannot contain the current brains folder.');
  try {
    fs.mkdirSync(next, { recursive: true });
    const probe = path.join(next, '.sb-write-test');
    fs.writeFileSync(probe, ''); fs.unlinkSync(probe);
  } catch (e) { throw httpError(400, `Cannot write to that folder: ${e.message}`); }
  const moved = [];
  if (move) {
    const names = listBrains();
    const clash = names.filter((n) => fs.existsSync(path.join(next, n)));
    if (clash.length) throw httpError(409, `The new folder already contains: ${clash.join(', ')}. Rename them or pick another folder.`);
    for (const n of names) {
      const from = path.join(ROOT, n), to = path.join(next, n);
      try { fs.renameSync(from, to); }
      catch (e) { if (e.code !== 'EXDEV') throw e; fs.cpSync(from, to, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); }
      // Chat history is tied to the old folder path, so start fresh there.
      try { fs.unlinkSync(path.join(to, '.brain-session.json')); } catch {}
      moved.push(n);
    }
  }
  ROOT = next;
  writeConfig({ ...readConfig(), brainsDir: next });
  return { ...settings(), moved };
}

// UI preferences (open brain, panel sizes, display settings...) live in the app's config file rather than the browser's
// localStorage: the desktop app uses a different port every launch, so localStorage would start empty each time.
const uiState = () => { const u = readConfig().ui; return u && typeof u === 'object' ? u : {}; };
const llmConfig = () => { const l = readConfig().llm; return l && typeof l === 'object' ? l : {}; };
function setLlmConfig(l) { const c = readConfig(); c.llm = l; writeConfig(c); try { fs.chmodSync(CONFIG_FILE, 0o600); } catch {} } // holds API keys: readable only by this user
// Jira connections, one per brain. They hold an API token, so they live in the app's config file (owner-only), never in the brain folder.
const jiraConfig = (brain) => { const j = readConfig().jira; return (j && typeof j === 'object' && j[brain]) || null; };
function setJiraConfig(brain, v) { const c = readConfig(); c.jira = c.jira && typeof c.jira === 'object' ? c.jira : {}; c.jira[brain] = v; writeConfig(c); try { fs.chmodSync(CONFIG_FILE, 0o600); } catch {} }
function setUiState(patch) {
  const c = readConfig(), ui = c.ui && typeof c.ui === 'object' ? c.ui : {};
  for (const [k, v] of Object.entries(patch || {})) { if (typeof k !== 'string' || k.length > 200) continue; if (v === null) delete ui[k]; else if (typeof v === 'string' && v.length < 20000) ui[k] = v; }
  c.ui = ui; writeConfig(c); return ui;
}

module.exports = { jiraConfig, setJiraConfig, uiState, setUiState, llmConfig, setLlmConfig, isProtected, get ROOT() { return ROOT; }, settings, changeRoot, DEFAULT_ROOT, ensureRoot, listBrains, createBrain, brainDir, brainRoot, knowledgeDir, hasKnowledge, knowledgeTree, jiraDir, assistantDir, ensureLayout, safePath, brainTree, ensureStructure, listMeetings, createMeeting, cleanName, uniqueName, syncIndex, scheduleIndex, indexMoved, setPrefix, refTable, indexSummary, isSection: (brain, name) => customSection(brainDir(brain), name) || siteFolders(brainDir(brain)).includes(name), httpError, validName };

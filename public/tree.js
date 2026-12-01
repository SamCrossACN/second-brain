// ---- display preferences (this Mac only), edited in Settings ----
const prefs = (() => { const d = { hideFolderCodes: false, hideFileIds: false }; try { return { ...d, ...JSON.parse(store.getItem('prefs') || '{}') }; } catch { return d; } })();
function setPref(k, v) { prefs[k] = v; try { store.setItem('prefs', JSON.stringify(prefs)); } catch {} }
// ===== Explorer: a VS Code-style file tree =====
// Single tree rooted at the brain. Click/keyboard navigation, multi-select,
// inline rename + create, context menu, cut/copy/paste, drag and drop.

const PROTECTED_PATHS = ['Project Overview.md', 'Notes', 'Templates', 'Meetings', 'Outputs', 'Index'];
const DEFAULT_OPEN = ['Notes', 'Templates', 'Meetings', 'Outputs'];
const IS_MAC = /Mac/i.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

const isProt = (p) => PROTECTED_PATHS.includes(p) || p.startsWith('Index/');
const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const join = (a, b) => (a ? a + '/' + b : b);

const treeEl = $('#tree');
let treeData = [];
const byPath = new Map();
let expanded = new Set(DEFAULT_OPEN);
let sel = new Set();
let anchor = null;
let focusPath = null;
let clip = null; // { paths, cut }
let editing = null; // { kind: 'rename'|'file'|'folder', path?, parent? }
let filterText = '';
let rows = [];
let loadedFor = null;
let dragPaths = null;
let redrawing = false;
let typeBuf = '', typeTimer = null;

// ---------- data ----------
const persistExpanded = () => { try { store.setItem('expanded:' + brain, JSON.stringify([...expanded])); } catch {} };
function loadExpanded() { try { const v = JSON.parse(store.getItem('expanded:' + brain)); expanded = new Set(Array.isArray(v) ? v : DEFAULT_OPEN); } catch { expanded = new Set(DEFAULT_OPEN); } }
function index(list) { for (const n of list) { byPath.set(n.path, n); if (n.type === 'dir') index(n.children); } }
const childrenOf = (p) => (p === '' ? treeData : (byPath.get(p) || { children: [] }).children);

async function refreshTree() {
  if (!brain) return;
  tree = await api(`/api/brains/${enc(brain)}/tree`);
  treeData = tree.all;
  byPath.clear(); index(treeData);
  if (loadedFor !== brain) { loadedFor = brain; loadExpanded(); sel.clear(); anchor = focusPath = null; clip = null; editing = null; }
  for (const p of [...sel]) if (!byPath.has(p)) sel.delete(p);
  if (focusPath && !byPath.has(focusPath)) focusPath = null;
  $('#expTitle').textContent = brain;
  drawTree();
}
function clearTree() { treeData = []; byPath.clear(); sel.clear(); loadedFor = null; treeEl.replaceChildren(); $('#expTitle').textContent = 'Explorer'; }

function matches(n) { return n.type === 'file' ? n.path.toLowerCase().includes(filterText) || (n.id || '').toLowerCase().includes(filterText) : (n.code || '').toLowerCase() === filterText || n.children.some(matches); }

// ---------- rendering ----------
function drawTree() {
  if (!brain) return;
  rows = [];
  const frag = document.createDocumentFragment();
  const walk = (list, depth, out) => {
    for (const n of list) {
      if (filterText && !matches(n)) continue;
      rows.push({ n, depth });
      out.append(editing && editing.kind === 'rename' && editing.path === n.path ? editRow(n, depth) : makeRow(n, depth));
      if (n.type === 'dir' && (filterText || expanded.has(n.path))) {
        if (editing && editing.kind !== 'rename' && editing.parent === n.path) out.append(editRow(null, depth + 1));
        walk(n.children, depth + 1, out);
      }
    }
  };
  // the index is app-managed: it stays on disk (Claude reads it) but is not shown here
  const roots = treeData.filter((n) => !(n.type === 'dir' && n.path === 'Index'));
  // extra top-level folders (e.g. "Solution Hub") are pinned above everything else, each in its own card
  // web builds inside Outputs (a folder with an index.html) are pinned too; they also stay in Outputs where they live
  const sites = []; const findSites = (list) => { for (const n of list) if (n.type === 'dir') { if (isSection(n)) sites.push(n); else findSites(n.children); } };
  const outputs = roots.find((n) => n.type === 'dir' && n.path === 'Outputs'); if (outputs) findSites(outputs.children);
  const pinned = [...roots.filter(isSection), ...sites], rest = roots.filter((n) => !isSection(n));
  // a pinned web build is ONE item that opens its index.html (its files stay browsable in the folder under Outputs / the brain)
  for (const n of pinned) { const card = el('div', 'vipcard'); if (isSingle(n)) { rows.push({ n, depth: 0 }); card.append(makeRow(n, 0)); } else walk([n], 0, card); if (card.childNodes.length) frag.append(card); }
  walk(rest, 0, frag);
  if (!rows.length) frag.append(el('div', 'empty', filterText ? 'No matches' : 'This brain is empty'));
  redrawing = true;
  treeEl.replaceChildren(frag);
  setTimeout(() => (redrawing = false), 0);
  const inp = treeEl.querySelector('.trow.editing input');
  if (inp) { inp.focus(); const v = inp.value, dot = v.lastIndexOf('.'); inp.setSelectionRange(0, editing.kind === 'rename' && dot > 0 ? dot : v.length); }
  else ensureVisible();
}

const hasIndex = (n) => n.children.some((c) => c.type === 'file' && c.name === 'index.html');
const isSingle = (n) => isSection(n) && hasIndex(n);
const isSection = (n) => n.type === 'dir' && ((tree && tree.sections) || []).includes(n.path);
function makeRow(n, depth) {
  const r = el('div', 'trow ' + n.type);
  r.dataset.path = n.path; r.title = n.path; r.setAttribute('role', 'treeitem');
  r.style.paddingLeft = 6 + depth * 14 + 'px';
  const single = depth === 0 && n.type === 'dir' && isSingle(n);
  const open = !single && n.type === 'dir' && (filterText || expanded.has(n.path));
  if (single) { r.classList.add('pinsite'); r.title = `Open ${n.name}/index.html`; r.append(icon('i-star')); r.querySelector('svg').style.marginLeft = '6px'; r.classList.add('vip'); }
  else if (n.type === 'dir') {
    r.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) r.classList.add('open');
    const ch = icon('i-chev'); ch.classList.add('chev');
    if (depth === 0 && isSection(n)) r.classList.add('vip');
    r.append(ch, icon(r.classList.contains('vip') ? 'i-star' : 'i-folder'));
  } else {
    r.append(el('span', 'sp')); const ic = icon('i-file'); ic.classList.add('ic'); r.append(ic);
  }
  r.append(el('span', 'nm', n.name));
  const tag = n.type === 'dir' ? n.code : n.id, shown = n.type === 'dir' ? !prefs.hideFolderCodes : !prefs.hideFileIds;
  if (tag && !shown) r.title = `${n.path}  ·  ${n.type === 'dir' ? 'folder code' : 'ID'} ${tag}`;
  if (tag && shown) { r.append(el('span', 'idb', tag)); r.title = `${n.path}  ·  ${n.type === 'dir' ? 'folder code' : 'ID'} ${tag}`; }
  if (sel.has(n.path)) r.classList.add('sel');
  if (focusPath === n.path) r.classList.add('focus');
  if (cur && (cur.path === n.path || (single && cur.path === n.path + '/index.html'))) r.classList.add('openfile');
  if (clip && clip.cut && clip.paths.includes(n.path)) r.classList.add('cut');
  r.draggable = !isProt(n.path) && !r.classList.contains('vip');
  if (r.classList.contains('vip') && n.children.some((c) => c.type === 'file' && c.name === 'index.html')) {
    const hasBuild = (n.children.find((c) => c.type === 'dir' && c.name === '_build') || { children: [] }).children.some((c) => c.name === 'build.py');
    const ob = el('button', 'vipopen', 'Open'); ob.type = 'button'; ob.title = `Open ${n.name}/index.html`;
    ob.onclick = (e) => { e.stopPropagation(); openFile(join(n.path, 'index.html')); };
    ob.onmousedown = (e) => e.stopPropagation();
    const rb = el('button', 'vipopen vipbuild'); rb.append(icon('i-refresh'), el('span', 'lbl', 'Rebuild'));
    rb.setAttribute('aria-label', 'Rebuild'); rb.type = 'button'; rb.title = `Rebuild ${n.name} from your notes (runs ${n.name}/_build/build.py)`;
    rb.onclick = (e) => { e.stopPropagation(); rebuildSection(n, rb); };
    rb.onmousedown = (e) => e.stopPropagation();
    if (hasBuild) r.append(rb);
    r.append(ob);
  }
  return r;
}

function editRow(n, depth) {
  const kind = n ? n.type : editing.kind === 'folder' ? 'dir' : 'file';
  const r = el('div', 'trow editing ' + kind);
  r.style.paddingLeft = 6 + depth * 14 + 'px';
  if (kind === 'dir') { r.append(el('span', 'sp')); r.append(icon('i-folder')); } else { r.append(el('span', 'sp')); const ic = icon('i-file'); ic.classList.add('ic'); r.append(ic); }
  const inp = document.createElement('input');
  inp.value = n ? n.name : '';
  inp.placeholder = kind === 'dir' ? 'Folder name' : 'File name (.md is added if no extension)';
  inp.spellcheck = false; inp.autocomplete = 'off';
  let err = null, busy = false;
  const showErr = (m) => { err?.remove(); err = el('div', 'rerr', m); r.append(err); inp.classList.add('err'); inp.focus(); };
  const commit = async () => {
    if (busy) return; busy = true;
    const msg = await commitEdit(inp.value);
    busy = false;
    if (msg) showErr(msg);
  };
  inp.oninput = () => { err?.remove(); err = null; inp.classList.remove('err'); };
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
  };
  inp.onblur = () => setTimeout(() => {
    if (redrawing || !editing || !inp.isConnected || busy) return;
    if (err || !inp.value.trim() || (n && inp.value.trim() === n.name)) cancelEdit(); else commit();
  }, 0);
  r.append(inp);
  return r;
}

function ensureVisible() { if (!focusPath) return; const r = treeEl.querySelector(`.trow[data-path="${CSS.escape(focusPath)}"]`); if (r) r.scrollIntoView({ block: 'nearest' }); }
const rowEl = (p) => treeEl.querySelector(`.trow[data-path="${CSS.escape(p)}"]`);

// Called by app.js whenever a file is opened: reveal + select it (VS Code "auto reveal").
function markActive() {
  if (!cur || !byPath.has(cur.path)) { drawTree(); return; }
  // A pinned web build is one item: opening its index.html must not expand folders or move the selection into them.
  const site = byPath.get(parentOf(cur.path) || '');
  if (site && cur.path.endsWith('/index.html') && site.type === 'dir' && isSingle(site)) {
    if (!sel.has(site.path) && !sel.has(cur.path)) { sel = new Set([site.path]); anchor = focusPath = site.path; }
    drawTree(); return;
  }
  if (!filterText) { let a = parentOf(cur.path); while (a) { expanded.add(a); a = parentOf(a); } persistExpanded(); }
  if (!sel.has(cur.path)) { sel = new Set([cur.path]); anchor = focusPath = cur.path; }
  drawTree();
}

// ---------- selection / expand ----------
function toggleDir(p, force) {
  const open = force != null ? force : !expanded.has(p);
  open ? expanded.add(p) : expanded.delete(p);
  persistExpanded(); drawTree();
}
function rangeSelect(to) {
  const ps = rows.map((r) => r.n.path);
  const a = ps.indexOf(anchor), b = ps.indexOf(to);
  if (a < 0 || b < 0) { sel = new Set([to]); return; }
  sel = new Set(ps.slice(Math.min(a, b), Math.max(a, b) + 1));
}
function setFocus(p, { extend } = {}) {
  if (!p) return;
  if (extend && anchor) rangeSelect(p); else { sel = new Set([p]); anchor = p; }
  focusPath = p; drawTree();
}

treeEl.addEventListener('mousedown', (e) => { if (e.target.closest('.trow.editing')) return; if (!e.target.closest('.trow')) treeEl.focus(); });
treeEl.addEventListener('click', async (e) => {
  const row = e.target.closest('.trow');
  if (!row || row.classList.contains('editing')) return;
  const p = row.dataset.path, n = byPath.get(p);
  if (!n) return;
  closeCtx();
  if (row.classList.contains('pinsite')) { focusPath = p; sel = new Set([p]); anchor = p; await openFile(join(p, 'index.html')); return; }
  focusPath = p;
  if (e.shiftKey && anchor) { rangeSelect(p); drawTree(); return; }
  if (e.metaKey || e.ctrlKey) { sel.has(p) ? sel.delete(p) : sel.add(p); anchor = p; drawTree(); return; }
  sel = new Set([p]); anchor = p;
  if (n.type === 'dir') toggleDir(p); else { drawTree(); await openFile(p); }
});
treeEl.addEventListener('click', (e) => { if (!e.target.closest('.trow')) { sel.clear(); drawTree(); } });

// ---------- keyboard ----------
treeEl.addEventListener('keydown', async (e) => {
  if (editing) return;
  const mod = e.metaKey || e.ctrlKey;
  const idx = rows.findIndex((r) => r.n.path === focusPath);
  const cur_ = idx >= 0 ? rows[idx] : null;
  const go = (i, ext) => { const r = rows[Math.max(0, Math.min(rows.length - 1, i))]; if (r) setFocus(r.n.path, { extend: ext }); };
  let handled = true;
  switch (e.key) {
    case 'ArrowDown': mod && IS_MAC ? (cur_ && (cur_.n.type === 'file' ? openFile(cur_.n.path) : toggleDir(cur_.n.path, true))) : go(idx < 0 ? 0 : idx + 1, e.shiftKey); break;
    case 'ArrowUp': mod && IS_MAC ? (cur_ && focusParent(cur_.n.path)) : go(idx < 0 ? 0 : idx - 1, e.shiftKey); break;
    case 'ArrowRight':
      if (cur_ && cur_.n.type === 'dir') { if (!expanded.has(cur_.n.path) && !filterText) toggleDir(cur_.n.path, true); else if (cur_.n.children.length) go(idx + 1); }
      break;
    case 'ArrowLeft':
      if (cur_) { if (cur_.n.type === 'dir' && expanded.has(cur_.n.path) && !filterText) toggleDir(cur_.n.path, false); else focusParent(cur_.n.path); }
      break;
    case 'Home': go(0, e.shiftKey); break;
    case 'End': go(rows.length - 1, e.shiftKey); break;
    case ' ': if (cur_ && rowEl(cur_.n.path) && rowEl(cur_.n.path).classList.contains('pinsite')) openFile(join(cur_.n.path, 'index.html')); else if (cur_) { cur_.n.type === 'dir' ? toggleDir(cur_.n.path) : openFile(cur_.n.path); } break;
    case 'Enter': if (cur_) { if (IS_MAC) startRename(cur_.n.path); else cur_.n.type === 'dir' ? toggleDir(cur_.n.path) : openFile(cur_.n.path); } break;
    case 'F2': if (cur_) startRename(cur_.n.path); break;
    case 'Delete': deleteSelection(); break;
    case 'Backspace': if (mod) deleteSelection(); else handled = false; break;
    case 'Escape': if (clip) { clip = null; drawTree(); } else if (sel.size > 1) { sel = new Set([focusPath]); drawTree(); } else handled = false; break;
    case 'ContextMenu': if (cur_) { const r = rowEl(cur_.n.path).getBoundingClientRect(); openCtx(r.left + 24, r.bottom, cur_.n.path); } break;
    default:
      if (mod && e.key.toLowerCase() === 'c') copySel(false);
      else if (mod && e.key.toLowerCase() === 'x') copySel(true);
      else if (mod && e.key.toLowerCase() === 'v') pasteInto(dirForTarget(focusPath));
      else if (mod && e.key.toLowerCase() === 'a') { sel = new Set(rows.map((r) => r.n.path)); drawTree(); }
      else if (e.key.length === 1 && !mod && !e.altKey) typeahead(e.key);
      else handled = false;
  }
  if (e.key === 'F10' && e.shiftKey && cur_) { handled = true; const r = rowEl(cur_.n.path).getBoundingClientRect(); openCtx(r.left + 24, r.bottom, cur_.n.path); }
  if (handled) e.preventDefault();
});
function focusParent(p) { const par = parentOf(p); if (par && byPath.has(par)) setFocus(par); }
function typeahead(ch) {
  typeBuf += ch.toLowerCase(); clearTimeout(typeTimer); typeTimer = setTimeout(() => (typeBuf = ''), 700);
  const start = Math.max(0, rows.findIndex((r) => r.n.path === focusPath));
  const order = [...rows.slice(typeBuf.length > 1 ? start : start + 1), ...rows.slice(0, start + 1)];
  const hit = order.find((r) => r.n.name.toLowerCase().startsWith(typeBuf));
  if (hit) setFocus(hit.n.path);
}

// ---------- inline create / rename ----------
function dirForTarget(p) { if (!p || !byPath.has(p)) return 'Notes'; const n = byPath.get(p); return n.type === 'dir' ? p : parentOf(p); }
function startNew(kind, parent) {
  if (!brain) return;
  parent = parent || dirForTarget(focusPath);
  if (filterText) { $('#filter').value = ''; filterText = ''; }
  let a = parent; while (a) { expanded.add(a); a = parentOf(a); }
  persistExpanded();
  editing = { kind, parent };
  drawTree();
}
function startRename(p) {
  if (isProt(p)) { toast('That is part of the brain\'s fixed structure and cannot be renamed', true); return; }
  editing = { kind: 'rename', path: p }; drawTree();
}
function cancelEdit() { editing = null; drawTree(); treeEl.focus({ preventScroll: true }); }

function badName(seg) {
  if (!seg || !seg.trim()) return 'A name must be provided.';
  if (seg === '.' || seg === '..' || seg.startsWith('.')) return 'Names cannot start with a dot.';
  if (/[\\\0:]/.test(seg)) return 'The name contains characters that are not allowed.';
  if (seg.length > 120) return 'That name is too long.';
  return null;
}
async function commitEdit(raw) {
  let name = raw.trim();
  const e = editing;
  try {
    if (e.kind === 'rename') {
      if (!name || name === baseOf(e.path)) { cancelEdit(); return null; }
      if (name.includes('/')) return 'Names cannot contain a /.';
      const bad = badName(name); if (bad) return bad;
      const par = parentOf(e.path), to = join(par, name);
      if ([...byPath.keys()].some((k) => k.toLowerCase() === to.toLowerCase() && k !== e.path)) return `A file or folder named "${name}" already exists here.`;
      await api(`/api/brains/${enc(brain)}/move`, { method: 'POST', body: { from: e.path, to } });
      remapAll(e.path, to); editing = null; await refreshTree(); setFocus(to);
      return null;
    }
    if (!name) { cancelEdit(); return null; }
    name = name.replace(/^\/+|\/+$/g, '');
    for (const seg of name.split('/')) { const bad = badName(seg); if (bad) return bad; }
    const isFile = e.kind === 'file';
    if (isFile && !/\.[A-Za-z0-9]+$/.test(name)) name += '.md';
    const full = join(e.parent, name);
    if ([...byPath.keys()].some((k) => k.toLowerCase() === full.toLowerCase())) return `A file or folder named "${baseOf(full)}" already exists here.`;
    if (isFile) await api(`/api/brains/${enc(brain)}/file?path=${enc(full)}`, { method: 'POST', body: { content: /\.md$/i.test(full) ? `# ${baseOf(full).replace(/\.md$/i, '').replace(/_/g, ' ')}\n\n` : '' } });
    else { const r = await api(`/api/brains/${enc(brain)}/folder`, { method: 'POST', body: { path: full } }); if (r && r.code) toast(`Folder code ${r.code}. Right-click the folder → Set Code Prefix to change it.`); }
    let a = parentOf(full); while (a) { expanded.add(a); a = parentOf(a); } if (!isFile) expanded.add(full);
    persistExpanded(); editing = null; await refreshTree(); setFocus(full);
    if (isFile) await openFile(full);
    return null;
  } catch (err) { return err.message; }
}

// keep open file / expanded folders / selection pointing at the right place after a move
function remapAll(from, to) {
  const m = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
  expanded = new Set([...expanded].map(m)); persistExpanded();
  sel = new Set([...sel].map(m)); anchor = anchor && m(anchor); focusPath = focusPath && m(focusPath);
  if (clip) clip.paths = clip.paths.map(m);
  if (cur) { const np = m(cur.path); if (np !== cur.path) { cur.path = np; setCrumbs(np); } }
}

// ---------- delete ----------
async function deleteSelection() {
  const paths = [...sel].filter((p) => !isProt(p) && byPath.has(p));
  // don't delete a child and its parent separately
  const top = paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(q + '/')));
  if (!top.length) { if (sel.size) toast('That is part of the brain\'s fixed structure and cannot be deleted', true); return; }
  const one = top.length === 1;
  const n = one ? byPath.get(top[0]) : null;
  const count = (x) => (x.type === 'dir' ? 1 + x.children.reduce((s, c) => s + count(c), 0) : 1);
  const total = top.reduce((s, p) => s + count(byPath.get(p)), 0);
  const ok = await confirmBox({
    title: one ? `Delete ${n.name}?` : `Delete ${top.length} items?`,
    text: one && n.type === 'dir' ? `This permanently deletes the folder and the ${total - 1} item${total - 1 === 1 ? '' : 's'} inside it. This cannot be undone.` : 'This permanently deletes the selected files. This cannot be undone.',
  });
  if (!ok) return;
  let failed = 0;
  for (const p of top) {
    try {
      await api(`/api/brains/${enc(brain)}/file?path=${enc(p)}`, { method: 'DELETE' });
      expanded.delete(p);
      if (cur && (cur.path === p || cur.path.startsWith(p + '/'))) { dirty = false; cur = null; await openFile('Project Overview.md', true); }
    } catch (e) { failed++; toast(e.message, true); }
  }
  persistExpanded(); sel.clear();
  await refreshTree();
  if (!failed) toast(one ? `Deleted ${n.name}` : `Deleted ${top.length} items`);
}

// ---------- clipboard ----------
function copySel(cut) {
  let paths = [...sel].filter((p) => byPath.has(p));
  paths = paths.filter((p) => !isProt(p));
  if (!paths.length) { toast('Nothing to ' + (cut ? 'cut' : 'copy') + ' here', true); return; }
  clip = { paths, cut }; drawTree();
}
function uniqueName(parent, name, isDir) {
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  let i = 1, cand;
  do { cand = `${stem} copy${i > 1 ? ' ' + i : ''}${ext}`; i++; } while (byPath.has(join(parent, cand)));
  return cand;
}
async function pasteInto(target) {
  if (!clip || !clip.paths.length) { return; }
  const out = [];
  for (const p of clip.paths) {
    const n = byPath.get(p); if (!n) continue;
    let dest = join(target, baseOf(p));
    try {
      if (clip.cut) {
        if (parentOf(p) === target) continue;
        await api(`/api/brains/${enc(brain)}/move`, { method: 'POST', body: { from: p, to: dest } });
        remapAll(p, dest);
      } else {
        if (byPath.has(dest)) dest = join(target, uniqueName(target, baseOf(p), n.type === 'dir'));
        await api(`/api/brains/${enc(brain)}/copy`, { method: 'POST', body: { from: p, to: dest } });
      }
      out.push(dest);
    } catch (e) { toast(e.message, true); }
  }
  if (clip.cut) clip = null;
  let a = target; while (a) { expanded.add(a); a = parentOf(a); } persistExpanded();
  await refreshTree();
  if (out.length) { sel = new Set(out); anchor = focusPath = out[0]; drawTree(); }
}

// ---------- context menu ----------
const ctx = $('#ctx');
function closeCtx() { ctx.classList.add('hidden'); ctx.replaceChildren(); }
function openCtx(x, y, p) {
  if (p && !sel.has(p)) { sel = new Set([p]); anchor = focusPath = p; drawTree(); } else if (p) focusPath = p;
  const paths = [...sel], single = paths.length === 1, n = p ? byPath.get(p) : null;
  const anyProt = paths.some(isProt);
  const target = dirForTarget(p);
  const items = [];
  if (!p) items.push(['Remove Number Prefixes from Names…', null, () => tidyNames()], 'sep');
  if (!p || (single && n.type === 'dir')) { items.push(['New File…', null, () => startNew('file', target)], ['New Folder…', null, () => startNew('folder', target)], 'sep'); }
  if (single && n && n.type === 'file') items.push(['Open', null, () => openFile(p)], ['Copy ID' + (n.id ? ' (' + n.id + ')' : ''), null, () => { navigator.clipboard.writeText(n.id || ''); toast('Copied ' + n.id); }, !n.id], 'sep');
  if (single && n && n.type === 'dir' && n.code) items.push(['Set Code Prefix…' + (n.code ? ' (' + n.code + ')' : ''), null, () => setPrefix(p)], 'sep');
  items.push(['Cut', MOD + 'X', () => copySel(true), !p || anyProt], ['Copy', MOD + 'C', () => copySel(false), !p || anyProt], ['Paste', MOD + 'V', () => pasteInto(target), !clip], 'sep');
  items.push(['Rename…', IS_MAC ? '↩' : 'F2', () => startRename(p), !p || !single || anyProt], ['Delete', IS_MAC ? '⌘⌫' : 'Del', () => deleteSelection(), !p || anyProt]);
  if (p && single) {
    items.push('sep', ['Copy Path', null, async () => { const { root } = await api('/api/settings'); navigator.clipboard.writeText(`${root}/${brain}/${p}`); toast('Path copied'); }], ['Copy Relative Path', null, () => { navigator.clipboard.writeText(p); toast('Path copied'); }]);
    if (window.sbDesktop) items.push(['Reveal in Finder', null, async () => { const { root } = await api('/api/settings'); window.sbDesktop.reveal(`${root}/${brain}/${p}`); }]);
  }
  ctx.replaceChildren();
  for (const it of items) {
    if (it === 'sep') { ctx.append(document.createElement('hr')); continue; }
    const [label, key, fn, dis] = it;
    const b = el('button'); b.type = 'button'; b.disabled = !!dis; b.append(el('span', '', label)); if (key) b.append(el('kbd', '', key));
    b.onclick = () => { closeCtx(); fn(); };
    ctx.append(b);
  }
  ctx.classList.remove('hidden');
  const w = ctx.offsetWidth, h = ctx.offsetHeight;
  ctx.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + 'px';
  ctx.style.top = Math.max(4, Math.min(y, innerHeight - h - 4)) + 'px';
}
treeEl.addEventListener('contextmenu', (e) => { e.preventDefault(); const row = e.target.closest('.trow'); if (row && row.classList.contains('editing')) return; openCtx(e.clientX, e.clientY, row ? row.dataset.path : null); });
addEventListener('mousedown', (e) => { if (!ctx.contains(e.target)) closeCtx(); }, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtx(); }, true);
addEventListener('blur', closeCtx); addEventListener('resize', closeCtx); treeEl.addEventListener('scroll', closeCtx);

// ---------- drag and drop (move; hold Option/Alt to copy) ----------
const DND = 'application/x-secondbrain-paths';
let dropRow = null;
function clearDrop() { dropRow?.classList.remove('drop'); dropRow = null; }
function dropTargetOf(row) { if (!row || row.classList.contains('editing')) return null; const n = byPath.get(row.dataset.path); return n ? (n.type === 'dir' ? n.path : parentOf(n.path)) : null; }
function validTarget(t) { return !!t && dragPaths && dragPaths.every((p) => t !== p && !t.startsWith(p + '/')); }
treeEl.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.trow'); if (!row || isProt(row.dataset.path)) { e.preventDefault(); return; }
  const p = row.dataset.path;
  if (!sel.has(p)) { sel = new Set([p]); anchor = focusPath = p; drawTree(); }
  dragPaths = [...sel].filter((q) => !isProt(q));
  e.dataTransfer.setData(DND, JSON.stringify(dragPaths));
  e.dataTransfer.effectAllowed = 'copyMove';
  if (dragPaths.length > 1) { const g = el('div', 'toast', `${dragPaths.length} items`); g.style.cssText = 'position:fixed;top:-100px'; document.body.append(g); e.dataTransfer.setDragImage(g, 0, 0); setTimeout(() => g.remove(), 0); }
});
treeEl.addEventListener('dragover', (e) => {
  if (!dragPaths) return;
  const t = dropTargetOf(e.target.closest('.trow'));
  clearDrop();
  if (!validTarget(t)) { e.dataTransfer.dropEffect = 'none'; return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
  dropRow = rowEl(t); dropRow?.classList.add('drop');
});
treeEl.addEventListener('dragleave', (e) => { if (!treeEl.contains(e.relatedTarget)) clearDrop(); });
treeEl.addEventListener('dragend', () => { dragPaths = null; clearDrop(); });
treeEl.addEventListener('drop', async (e) => {
  if (!dragPaths) return;
  e.preventDefault();
  const t = dropTargetOf(e.target.closest('.trow')); const paths = dragPaths, copy = e.altKey;
  const ok = validTarget(t);
  dragPaths = null; clearDrop();
  if (!ok) return;
  const out = [];
  for (const p of paths) {
    const n = byPath.get(p); if (!n) continue;
    let dest = join(t, baseOf(p));
    try {
      if (copy) {
        if (byPath.has(dest)) dest = join(t, uniqueName(t, baseOf(p), n.type === 'dir'));
        await api(`/api/brains/${enc(brain)}/copy`, { method: 'POST', body: { from: p, to: dest } });
      } else {
        if (parentOf(p) === t) continue;
        await api(`/api/brains/${enc(brain)}/move`, { method: 'POST', body: { from: p, to: dest } });
        remapAll(p, dest);
      }
      out.push(dest);
    } catch (err) { toast(err.message, true); }
  }
  let a = t; while (a) { expanded.add(a); a = parentOf(a); } persistExpanded();
  await refreshTree();
  if (out.length) { sel = new Set(out); anchor = focusPath = out[0]; drawTree(); }
});

// ---------- explorer toolbar + filter ----------
$('#tbNewFile').onclick = () => startNew('file');
$('#tbNewFolder').onclick = () => startNew('folder');
$('#tbRefresh').onclick = async () => { await refreshTree(); toast('Refreshed'); };
$('#tbCollapse').onclick = () => { expanded.clear(); persistExpanded(); drawTree(); };
$('#filter').oninput = (e) => { filterText = e.target.value.trim().toLowerCase(); drawTree(); };
$('#filter').onkeydown = (e) => { if (e.key === 'Escape') { e.target.value = ''; filterText = ''; drawTree(); } else if (e.key === 'ArrowDown') { e.preventDefault(); treeEl.focus(); if (!focusPath && rows[0]) setFocus(rows[0].n.path); } };

// ---------- folder code prefix ----------
async function setPrefix(p) {
  const n = byPath.get(p); if (!n) return;
  const code = await ask({ title: `Code for "${n.name}"`, help: 'The letters in front of every file ID in this folder, e.g. EC gives EC-01, EC-02. Use 2-6 letters or digits, starting with a letter. Files directly in this folder are renumbered from 01; their old IDs are kept as "previous IDs".', value: n.code || '', ok: 'Set code' });
  if (!code || code.toUpperCase() === n.code) return;
  try { const r = await api(`/api/brains/${enc(brain)}/index/prefix`, { method: 'POST', body: { folder: p, code } }); await refreshTree(); toast(`Folder code is now ${r.code}`); } catch (e) { toast(e.message, true); }
}

// a small popup menu next to something (reuses the context menu).
// items: [label, key, fn, disabled, danger] | 'sep' | { head: 'Section title' }
function showMenu(x, y, items) {
  ctx.replaceChildren();
  for (const it of items) {
    if (it === 'sep') { ctx.append(document.createElement('hr')); continue; }
    if (it && it.head) { ctx.append(el('div', 'menuh', it.head)); continue; }
    const [label, key, fn, dis, danger, icon] = it;
    const b = el('button', danger ? 'danger' : ''); b.type = 'button'; b.disabled = !!dis;
    if (icon) { const l = el('span', 'ml'); const i = el('span', 'mi'); i.innerHTML = icon; l.append(i, el('span', '', label)); b.append(l); } else b.append(el('span', '', label));
    if (key) b.append(el('kbd', '', key));
    b.onclick = () => { closeCtx(); fn(); }; ctx.append(b);
  }
  ctx.classList.remove('hidden');
  ctx.style.left = Math.max(4, Math.min(x, innerWidth - ctx.offsetWidth - 4)) + 'px';
  ctx.style.top = Math.max(4, Math.min(y, innerHeight - ctx.offsetHeight - 4)) + 'px';
}
function findNode(p) { return byPath.get(p); }

// ---------- remove "01 " style prefixes from names ----------
async function tidyNames() {
  if (!brain) return;
  try {
    const dry = await api(`/api/brains/${enc(brain)}/tidy-names`, { method: 'POST', body: { apply: false } });
    if (!dry.renames) { toast('No numbered names found'); return; }
    const ok = await confirmBox({ title: `Remove number prefixes from ${dry.renames} names?`, text: `For example:\n${dry.sample.slice(0, 4).join('\n')}\n\nA full backup of this brain is saved first, links between notes are updated, and file IDs are kept.${dry.skipped.length ? `\n${dry.skipped.length} item(s) will be skipped because the new name would clash.` : ''}`, ok: 'Rename', danger: false });
    if (!ok) return;
    toast('Renaming…');
    const r = await api(`/api/brains/${enc(brain)}/tidy-names`, { method: 'POST', body: { apply: true } });
    await loadBrains(brain);
    toast(`Renamed ${r.renames - r.failed.length} items. Backup: ${r.backup}`);
  } catch (e) { toast(e.message, true); }
}

// ---------- rebuild a pinned section (runs its _build/build.py) ----------
async function rebuildSection(n, btn) {
  if (btn.disabled) return;
  const lbl = btn.querySelector('.lbl'), label = lbl.textContent; btn.disabled = true; btn.classList.add('busy'); lbl.textContent = 'Building…';
  try {
    const r = await api(`/api/brains/${enc(brain)}/section-build`, { method: 'POST', body: { section: n.path } });
    if (!r.ok) { await confirmBox({ title: `${n.name} could not be rebuilt`, text: r.output || 'The build failed.', ok: 'Close', danger: false }); return; }
    const m = (r.summary || '').match(/components \d+, tasks \d+/);
    toast(`${n.name} rebuilt in ${r.seconds}s${m ? ' (' + m[0] + ')' : ''}`);
    await refreshTree();
    // an open page of the site: show the new version
    if (cur && cur.path.startsWith(n.path + '/') && cur.kind === 'frame') { const f = $('#htmlFrame'); f.src = `/view/${enc(brain)}/${cur.path.split('/').map(enc).join('/')}?r=${Date.now()}`; }
  } catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; btn.classList.remove('busy'); lbl.textContent = label; }
}

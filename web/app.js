const $ = (s) => document.querySelector(s);
const enc = encodeURIComponent;
const api = async (url, opts = {}) => {
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};
const icon = (id) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#' + id); s.append(u); return s; };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

if (new URLSearchParams(location.search).get('app') === 'desktop') document.documentElement.classList.add('desktop');
let brain = store.getItem('brain') || '';
let cur = null;
let dirty = false;
let mode = store.getItem('mode') || 'edit';
let tree = null;

// ---------- toasts & dialogs ----------
function toast(msg, err) { const t = el('div', 'toast' + (err ? ' err' : ''), msg); $('#toasts').append(t); setTimeout(() => t.remove(), err ? 6000 : 2800); }
function ask({ title, help, value = '', ok = 'Create' }) {
  return new Promise((res) => {
    const d = $('#askDlg');
    $('#askTitle').textContent = title; $('#askHelp').textContent = help || ''; $('#askInput').value = value; $('#askOk').textContent = ok;
    let out = null;
    d.onclose = () => res(out);
    $('#askForm').onsubmit = (e) => { e.preventDefault(); out = $('#askInput').value.trim() || null; d.close(); };
    $('#askCancel').onclick = () => d.close();
    d.showModal(); $('#askInput').focus(); $('#askInput').select();
  });
}
function confirmBox({ title, text, ok = 'Delete', danger = true }) {
  return new Promise((res) => {
    const d = $('#confirmDlg'); let out = false;
    $('#confirmTitle').textContent = title; $('#confirmText').textContent = text; $('#confirmOk').textContent = ok;
    $('#confirmOk').style.background = danger ? 'var(--danger)' : ''; $('#confirmOk').style.borderColor = danger ? 'var(--danger)' : '';
    d.onclose = () => res(out);
    $('#confirmForm').onsubmit = (e) => { e.preventDefault(); out = true; d.close(); };
    $('#confirmCancel').onclick = () => d.close();
    d.showModal();
  });
}

// ---------- brains ----------
async function loadBrains(select) {
  const { brains } = await api('/api/brains');
  const sel = $('#brainSelect');
  sel.innerHTML = '';
  for (const b of brains) sel.add(new Option(b, b));
  const none = !brains.length;
  $('#welcome').classList.toggle('hidden', !none);
  for (const id of ['#buildBtn', '#meetBtn', '#msg', '#sendBtn']) $(id).disabled = none;
  if (none) { brain = ''; cur = null; clearTree(); $('#editor').value = ''; setCrumbs(null); clearChat(); return; }
  brain = select && brains.includes(select) ? select : brains.includes(brain) ? brain : brains[0];
  sel.value = brain;
  store.setItem('brain', brain);
  cur = null;
  await refreshTree();
  clearChat();
  await openFile('Project Overview.md', true);
}
$('#brainSelect').onchange = async (e) => { if (!(await guard())) { e.target.value = brain; return; } dirty = false; brain = e.target.value; store.setItem('brain', brain); cur = null; await refreshTree(); clearChat(); openFile('Project Overview.md', true); };
async function newBrain() {
  if (!(await guard())) return;
  const name = await ask({ title: 'New brain', help: 'One brain per project. Letters, numbers, spaces, - and _ only.' });
  if (!name) return;
  try { await api('/api/brains', { method: 'POST', body: { name } }); dirty = false; await loadBrains(name); toast(`Created ${name}`); } catch (e) { toast(e.message, true); }
}
$('#newBrain').onclick = newBrain; $('#welcomeNew').onclick = newBrain;

// (file explorer lives in tree.js)

// ---------- editor ----------
async function guard() {
  if (!dirty) return true;
  if (cur && cur.kind === 'text') await save(); // changes are saved automatically, so switching never loses work
  return !dirty || confirmBox({ title: 'Discard unsaved changes?', text: `${cur ? cur.path : 'This file'} could not be saved.`, ok: 'Discard' });
}
function setCrumbs(path) {
  const c = $('#crumbs'); c.innerHTML = '';
  if (!path) { c.append(el('span', 'muted', 'No file open')); return; }
  const parts = path.split('/');
  parts.forEach((p, i) => { if (i) c.append(el('i', '', '/')); c.append(i === parts.length - 1 ? el('b', '', p) : el('span', '', p)); });
  const id = typeof byPath !== 'undefined' && byPath.get(path) && byPath.get(path).id;
  const bl = typeof tree !== 'undefined' && tree && tree.backlinks && tree.backlinks[path];
  if (id) { const b = el('button', 'idb copy', id); b.type = 'button'; b.title = 'File ID. Click to copy.'; b.onclick = () => { navigator.clipboard.writeText(id); toast('Copied ' + id); }; c.append(b); }
  if (bl && bl.length) { const b = el('button', 'idb bl', '↩ ' + bl.length); b.type = 'button'; b.title = `Referenced by ${bl.length} note${bl.length > 1 ? 's' : ''}. Click to see them.`; b.onclick = (e) => { const r = b.getBoundingClientRect(); showMenu(r.left, r.bottom + 4, bl.map((p) => [(((tree.all && findNode(p)) || {}).id ? findNode(p).id + '  ' : '') + p.split('/').pop(), null, () => openFile(p)])); }; c.append(b); }
}
function counts() { const t = $('#editor').value; const w = (t.match(/\S+/g) || []).length; $('#counts').textContent = cur && cur.kind === 'text' ? `${w} words · ${t.length} chars` : ''; }
function setSaved(s) { if (s === 'unsaved') scheduleSave(); const e = $('#saveState'); e.className = s === 'saved' ? 'ok' : s === 'unsaved' ? 'dirty' : ''; e.textContent = s === 'saved' ? 'Saved' : s === 'unsaved' ? 'Unsaved changes' : s; }
async function openFile(path, force) {
  if (!brain) return;
  if (!force && !(await guard())) return;
  dirty = false;
  $('#binary')?.remove();
  const ext = path.split('.').pop().toLowerCase();
  cur = { path };
  setCrumbs(path); setSaved('');
  const TEXT = ['md', 'txt', 'csv', 'json', 'yml', 'yaml', 'xml', 'log', 'tsv', 'js', 'ts', 'py', 'sql', 'html'];
  if (['drawio', 'dio'].includes(ext)) {
    cur.kind = 'drawio';
    show('drawio');
    showDiagram(path);
  } else if (ext !== 'html' && !['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'pdf'].includes(ext) && !TEXT.includes(ext) && !path.endsWith('.extracted.txt')) {
    cur.kind = 'binary';
    $('#binary')?.remove();
    const b = el('div'); b.id = 'binary'; b.append(el('div', '', `${path.split('/').pop()} is a binary file (${ext || 'unknown type'}). Claude reads it through its extracted text or frames, listed next to it in the Attachments folder.`));
    $('#stage').append(b);
    show('binary');
  } else if (ext === 'html' || ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'pdf'].includes(ext)) {
    cur.kind = 'frame';
    // HTML pages run scripts, so give them an isolated origin (they cannot reach the app's data)
    if (ext === 'html') $('#htmlFrame').setAttribute('sandbox', 'allow-scripts allow-popups'); else $('#htmlFrame').removeAttribute('sandbox');
    $('#htmlFrame').src = window.sbView(brain, path);
    show('frame');
  } else {
    cur.kind = 'text';
    $('#editor').readOnly = path.startsWith('Index/'); // generated by the app
    try { const f = await api(`/api/brains/${enc(brain)}/file?path=${enc(path)}`); $('#editor').value = f.content; cur.rich = f.rich || null; cur.richDirty = false; } catch (e) { $('#editor').value = ''; cur.rich = null; toast(e.message, true); }
    show(mode === 'preview' && path.endsWith('.md') ? 'preview' : 'edit');
  }
  $('#delBtn').disabled = path === 'Project Overview.md';
  counts(); markActive(); drawCtx();
}
function show(which) {
  $('#binary')?.classList.toggle('hidden', which !== 'binary');
  const text = cur && cur.kind === 'text';
  $('#editor').classList.toggle('hidden', which !== 'edit');
  $('#preview').classList.toggle('hidden', which !== 'preview');
  $('#htmlFrame').classList.toggle('hidden', which !== 'frame');
  $('#diagram').classList.toggle('hidden', which !== 'drawio');
  $('#fmtbar').classList.toggle('hidden', which !== 'preview');
  $('#modeEdit').classList.toggle('active', which === 'edit');
  $('#modePreview').classList.toggle('active', which === 'preview');
  $('#modeEdit').disabled = $('#modePreview').disabled = $('#saveBtn').disabled = !text;
  $('#buildNoteBtn').classList.toggle('hidden', !(text && /^(Notes|Meetings)\/.+\.md$/i.test(cur.path)));
  if (which === 'preview') renderPreview(); else { destroyEditor(); refreshFind(which); }
  drawCtx();
}
// ---- the editable Preview (ProseMirror, bundled in editor.bundle.js) ----
let editor = null, wide = true;
try { wide = store.getItem('previewWide') !== '0'; } catch {}
function destroyEditor() { if (editor) { try { editor.destroy(); } catch {} editor = null; } }
function renderPreview() {
  destroyEditor();
  if (!window.SBEditor) { toast('The editor failed to load', true); return; }
  const dir = cur && cur.path.includes('/') ? cur.path.slice(0, cur.path.lastIndexOf('/') + 1) : '';
  editor = SBEditor.mount($('#preview'), $('#editor').value, {
    rich: cur && cur.rich, toolbar: $('#fmtbar'), refInfo, openRef, pickRef, ask, toast,
    showMenu: (x, y, items) => showMenu(x, y, items), closeMenu: () => closeCtx(),
    imgUrl: (src) => { if (/^(https?:|data:|\/)/i.test(src)) return src; try { return window.sbView(brain, decodeURIComponent(new URL(src, 'http://x/' + dir).pathname.slice(1))); } catch { return src; } },
    onFind: (r) => paintFind(r),
    onChange: (md, rich) => { $('#editor').value = md; if (cur) { cur.rich = rich || null; cur.richDirty = true; } dirty = true; setSaved('unsaved'); counts(); },
  });
  editor.setWide(wide);
  refreshFind();
}
const syncEditor = () => { if (editor && editor.flush) editor.flush(); }; // make sure the text box has the latest before saving
function applyWide() { $('#wideBtn').textContent = wide ? '↔ Full width' : '↔ Narrow'; if (editor) editor.setWide(wide); else $('#preview').classList.toggle('narrow', !wide); try { store.setItem('previewWide', wide ? '1' : '0'); } catch {} }
$('#wideBtn').onclick = () => { wide = !wide; applyWide(); };
applyWide();
// Copy for Confluence: rich HTML (Confluence reads this on paste) plus plain Markdown
async function copyForConfluence() {
  let ok = false;
  if (editor && editor.view) ok = await editor.copyForConfluence();
  else {
    const ta = $('#editor'), sel = ta.value.slice(ta.selectionStart, ta.selectionEnd), md = sel.trim() ? sel : ta.value;
    const html = SBEditor.markdownToConfluence(md, { refInfo });
    if (html) { try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([md], { type: 'text/plain' }) })]); ok = true; } catch {} }
  }
  toast(ok ? 'Copied. Paste it into Confluence.' : 'Could not copy', !ok);
}
// Copy Markdown: only plain text goes on the clipboard (the .md file is plain Markdown too)
async function copyMarkdown() {
  let md;
  if (editor && editor.view) md = editor.plainMarkdown();
  else { const ta = $('#editor'), sel = ta.value.slice(ta.selectionStart, ta.selectionEnd); md = sel.trim() ? sel : ta.value; }
  let ok = false;
  try { await navigator.clipboard.writeText(md); ok = true; } catch {
    try { const h = (ev) => { ev.clipboardData.setData('text/plain', md); ev.preventDefault(); ok = true; }; document.addEventListener('copy', h, true); document.execCommand('copy'); document.removeEventListener('copy', h, true); } catch {}
  }
  toast(ok ? 'Copied as Markdown' : 'Could not copy', !ok);
}
$('#copyMd').onclick = copyMarkdown; $('#copyMd').addEventListener('mousedown', (e) => e.preventDefault());
$('#copyConf').onclick = copyForConfluence;
$('#copyConf').addEventListener('mousedown', (e) => e.preventDefault());
// copying from the raw Edit tab also puts Confluence-ready content on the clipboard
$('#editor').addEventListener('copy', (e) => {
  const ta = e.target, sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
  if (!sel.trim() || !window.SBEditor) return;
  const html = SBEditor.markdownToConfluence(sel, { refInfo });
  if (html) { e.clipboardData.setData('text/html', html); e.clipboardData.setData('text/plain', sel); e.preventDefault(); }
});
$('#modeEdit').onclick = () => { syncEditor(); mode = 'edit'; store.setItem('mode', mode); show('edit'); };
$('#modePreview').onclick = () => { mode = 'preview'; store.setItem('mode', mode); show('preview'); };
$('#editor').oninput = () => { if ($('#editor').readOnly) return; dirty = true; setSaved('unsaved'); counts(); };
$('#editor').onkeydown = (e) => { if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); } };
// ---- autosave: edits are written to disk shortly after you stop typing (and on blur, file switch, quit) ----
let saveTimer = null, autoPaused = 0;
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { if (dirty) save(true); }, 1200); }
async function save(auto) {
  if (!cur || cur.kind !== 'text') return;
  clearTimeout(saveTimer);
  if (auto === true && autoPaused) return; // paused while Claude is editing, resumed afterwards
  syncEditor();
  const path = cur.path, content = $('#editor').value, sendRich = !!cur.richDirty, rich = cur.rich || null;
  setSaved('Saving…');
  try {
    await api(`/api/brains/${enc(brain)}/file?path=${enc(path)}`, { method: 'PUT', body: sendRich ? { content, rich } : { content } });
    if (cur && cur.path === path && cur.rich === rich) cur.richDirty = false;
    if (cur && cur.path === path && $('#editor').value === content) { dirty = false; setSaved('saved'); } else if (dirty) scheduleSave();
    if (auto !== true) await refreshTree();
  } catch (e) { setSaved('Not saved'); toast(`Could not save ${path.split('/').pop()}: ${e.message}`, true); }
}
function pauseAuto(on) { autoPaused += on ? 1 : -1; if (!autoPaused && dirty) scheduleSave(); }
$('#saveBtn').onclick = () => save();
$('#saveBtn').title = 'Save now (⌘S). Changes are also saved automatically.';
$('#editor').addEventListener('blur', () => { if (dirty) save(true); });
$('#preview').addEventListener('focusout', () => setTimeout(() => { if (dirty) save(true); }, 400));
addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); } });
addEventListener('visibilitychange', () => { if (document.hidden && dirty) save(true); });
addEventListener('beforeunload', (e) => {
  if (!dirty || !cur || cur.kind !== 'text') return;
  const body = JSON.stringify(cur.richDirty ? { content: $('#editor').value, rich: cur.rich || null } : { content: $('#editor').value });
  if (body.length > 60000) { e.preventDefault(); return; } // too big to send while closing: ask the user to stay
  try { fetch(`/api/brains/${enc(brain)}/file?path=${enc(cur.path)}`, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body }); } catch {}
});
$('#delBtn').onclick = async () => {
  if (!cur || !(await confirmBox({ title: `Delete ${cur.path.split('/').pop()}?`, text: 'This permanently deletes the file and cannot be undone.' }))) return;
  try { await api(`/api/brains/${enc(brain)}/file?path=${enc(cur.path)}`, { method: 'DELETE' }); dirty = false; await refreshTree(); toast('Deleted'); openFile('Project Overview.md', true); } catch (e) { toast(e.message, true); }
};
async function reloadIfClean() {
  await refreshTree();
  if (!cur || cur.kind !== 'text') return;
  let content, rich = null;
  try { ({ content, rich = null } = await api(`/api/brains/${enc(brain)}/file?path=${enc(cur.path)}`)); } catch { return; }
  if ($('#editor').value === content) { cur.rich = rich; return; }
  if (dirty && !(await confirmBox({ title: 'Claude changed this file', text: 'You also have edits here that were not saved yet. Load Claude\'s version? Cancel keeps your version, which then overwrites Claude\'s change.', ok: 'Load Claude\'s version', danger: false }))) return;
  dirty = false; setSaved('saved'); $('#editor').value = content; cur.rich = rich; cur.richDirty = false; counts(); if (mode === 'preview') renderPreview();
}
// while Claude is working, show its edits to the open file as they land (only when you have nothing unsaved)
let liveTimer = null;
function liveReload() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(async () => {
    if (!cur || cur.kind !== 'text' || dirty) return;
    try { const { content, rich = null } = await api(`/api/brains/${enc(brain)}/file?path=${enc(cur.path)}`); if (!dirty && $('#editor').value !== content) { $('#editor').value = content; cur.rich = rich; cur.richDirty = false; counts(); if (mode === 'preview') renderPreview(); } } catch {}
  }, 900);
}

// ---------- SSE ----------
async function stream(url, body, onEvent) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || r.statusText); }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { const c = buf.slice(0, i); buf = buf.slice(i + 2); if (c.startsWith('data: ')) { try { onEvent(JSON.parse(c.slice(6))); } catch {} } }
  }
}

// ---------- chat ----------
const log = $('#log');
const SUGGEST = ['Summarise what you know about this project', 'Record meeting notes: ', 'What are the open questions and risks?'];
function clearChat() {
  $('#chatBrain').textContent = brain ? '· ' + brain : '';
  log.innerHTML = '';
  const intro = el('div', 'intro');
  intro.append(el('h3', '', brain ? 'Your notes, in conversation' : 'Create a brain to begin'), el('p', '', brain ? 'Tell me things to remember and I will file them in Notes. Ask me anything and I will answer from them.' : ''));
  if (brain) { const s = el('div', 'sugg'); for (const t of SUGGEST) { const b = el('button', '', t); b.type = 'button'; b.onclick = () => { $('#msg').value = t; $('#msg').focus(); autosize(); }; s.append(b); } intro.append(s); }
  log.append(intro);
}
function scroll() { log.scrollTop = log.scrollHeight; }
function userMsg(text, atts = [], ctxFile = '') {
  log.querySelector('.intro')?.remove();
  const d = el('div', 'msg user');
  if (text) d.append(document.createTextNode(text));
  if (atts.length) { const w = el('div', 'atts'); for (const a of atts) { const c = el('span', 'att'); c.append(icon('i-clip'), el('span', '', a.name)); w.append(c); } d.append(w); }
  if (ctxFile) { const c = el('div', 'ctxchip'); c.append(icon('i-file'), el('span', '', ctxFile.split('/').pop())); c.title = ctxFile; d.append(c); }
  log.append(d); scroll();
}

// ---------- open-file context ----------
// Like the VS Code extension: the file you have open is offered to Claude as the thing you are talking about.
let ctxDismissed = '';
const ctxOk = () => cur && cur.kind === 'text' && cur.path !== ctxDismissed && /\.(md|markdown|txt)$/i.test(cur.path);
function drawCtx() {
  const bar = $('#ctxBar'); bar.replaceChildren();
  const on = !!ctxOk();
  bar.classList.toggle('hidden', !on);
  $('#msg').placeholder = on ? 'Ask for changes to this document, or anything else…' : 'Tell Claude something to remember, or ask about your notes…';
  if (!on) return;
  const nid = byPath.get(cur.path) && byPath.get(cur.path).id;
  const c = el('div', 'ctxchip'); c.title = cur.path + (nid ? ' (' + nid + ')' : '') + ' is open. Claude will treat it as the document you mean. Click ✕ to leave it out.';
  const x = el('button'); x.type = 'button'; x.title = 'Don\'t use this file'; x.append(icon('i-x')); x.onclick = () => { ctxDismissed = cur.path; drawCtx(); $('#msg').focus(); };
  c.append(icon('i-file'), el('span', '', (nid ? nid + ' · ' : '') + cur.path.split('/').pop()), x); bar.append(c);
}

// ---------- attachments ----------
let pending = [];
const MAX_BYTES = 60 * 1024 * 1024;
const fmt = (n) => (n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
function drawAttach() {
  const bar = $('#attachBar'); bar.innerHTML = '';
  bar.classList.toggle('hidden', !pending.length);
  pending.forEach((a, i) => {
    const c = el('span', 'att ' + (a.state === 'up' ? 'up' : a.state === 'fail' ? 'fail' : ''));
    c.append(icon('i-clip'), el('span', '', a.name), el('small', '', a.state === 'up' ? 'uploading…' : a.state === 'fail' ? 'failed' : fmt(a.size)));
    const x = el('button'); x.type = 'button'; x.title = 'Remove'; x.append(icon('i-x')); x.onclick = () => { pending.splice(i, 1); drawAttach(); };
    c.append(x); bar.append(c);
  });
}
const toB64 = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(file); });
async function addFiles(files) {
  if (!brain) return;
  for (const f of files) {
    if (f.size > MAX_BYTES) { toast(`${f.name} is larger than 60 MB`, true); continue; }
    const a = { name: f.name || 'pasted-file', size: f.size, state: 'up' };
    pending.push(a); drawAttach();
    try {
      const r = await api(`/api/brains/${enc(brain)}/upload`, { method: 'POST', body: { name: a.name, data: await toB64(f) } });
      Object.assign(a, r, { state: 'ok' });
    } catch (e) { a.state = 'fail'; toast(`${a.name}: ${e.message}`, true); }
    drawAttach();
  }
  refreshTree();
}
$('#attachBtn').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
$('#msg').addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs.map((f) => (f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${Date.now()}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type })))); } });
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
const meetOpen = () => $('#meetDlg').open;
addEventListener('dragenter', (e) => { if (!meetOpen() && hasFiles(e)) { dragDepth++; $('#dropHint').classList.remove('hidden'); } });
addEventListener('dragleave', (e) => { if (!meetOpen() && hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; $('#dropHint').classList.add('hidden'); } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => { if (!hasFiles(e)) return; if (meetOpen()) { e.preventDefault(); return; } e.preventDefault(); dragDepth = 0; $('#dropHint').classList.add('hidden'); addFiles([...e.dataTransfer.files]); });
function chip(name, input) {
  const i = input || {};
  const label = { Write: 'Writing', Edit: 'Updating', Read: 'Reading', Glob: 'Listing files', Grep: 'Searching' }[name] || name;
  const target = (i.file_path ? i.file_path.split('/').slice(-3).join('/') : i.pattern || '');
  const c = el('div', 'chip' + (name === 'Write' || name === 'Edit' ? ' write' : ''));
  c.append(icon(name === 'Write' || name === 'Edit' ? 'i-file' : 'i-search'), el('span', '', `${label} ${target}`.trim()));
  log.append(c); scroll();
}
function makeBot() {
  const d = el('div', 'msg bot md'); let raw = '', t = null;
  const render = async () => { t = null; try { d.innerHTML = (await api('/api/render', { method: 'POST', body: { markdown: raw } })).html; decorateRefs(d); scroll(); } catch { d.textContent = raw; } };
  return { node: d, add(s) { raw += s; if (!t) t = setTimeout(render, 160); }, done() { clearTimeout(t); return render(); } };
}
let busy = false;
function autosize() { const m = $('#msg'); m.style.height = 'auto'; m.style.height = Math.min(m.scrollHeight, 160) + 'px'; }
async function send() {
  const text = $('#msg').value.trim();
  if ((!text && !pending.length) || busy || !brain) return;
  if (pending.some((a) => a.state === 'up')) return toast('Still uploading attachments…');
  const atts = pending.filter((a) => a.state === 'ok');
  const file = ctxOk() ? cur.path : '';
  if (file && dirty) await save(); // Claude reads the file from disk
  busy = true; pauseAuto(true); $('#sendBtn').disabled = true; $('#msg').value = ''; autosize();
  userMsg(text, atts, file); pending = []; drawAttach();
  const typing = el('div', 'typing'); typing.append(el('i'), el('i'), el('i')); log.append(typing); scroll();
  let bot = null, wrote = false;
  const closeBot = () => { if (bot) { bot.done(); bot = null; } };
  try {
    await stream(`/api/brains/${enc(brain)}/chat`, { message: text, file, syncOutputs: $('#syncOuts').checked, attachments: atts.map((a) => ({ path: a.path, extracted: a.extracted })) }, (e) => {
      if (e.type === 'text') { if (!bot) { bot = makeBot(); log.insertBefore(bot.node, typing); } bot.add(e.text); }
      else if (e.type === 'break') closeBot();
      else if (e.type === 'tool') { closeBot(); log.insertBefore((chip(e.name, e.input), log.lastChild), typing); if (e.name === 'Write' || e.name === 'Edit') { wrote = true; if (cur && e.input && String(e.input.file_path || '').endsWith('/' + cur.path)) liveReload(); } }
      else if (e.type === 'error' || (e.type === 'result' && e.isError)) { closeBot(); const d = el('div', 'msg err', e.message || e.text || 'Claude reported an error'); log.insertBefore(d, typing); }
    });
  } catch (e) { const d = el('div', 'msg err', e.message); log.insertBefore(d, typing); }
  closeBot(); typing.remove();
  busy = false; $('#sendBtn').disabled = false;
  if (wrote) await reloadIfClean();
  pauseAuto(false);
  $('#msg').focus();
}
try { $('#syncOuts').checked = store.getItem('syncOuts') !== '0'; } catch {}
$('#syncOuts').onchange = (e) => { try { store.setItem('syncOuts', e.target.checked ? '1' : '0'); } catch {} };
$('#chatForm').onsubmit = (e) => { e.preventDefault(); send(); };
$('#msg').oninput = autosize;
$('#msg').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
$('#resetChat').onclick = async () => { if (!brain) return; await api(`/api/brains/${enc(brain)}/reset-chat`, { method: 'POST' }); clearChat(); toast('Started a new conversation'); };
$('#toggleChat').onclick = () => $('#app').classList.toggle('no-chat');

// ---------- build ----------
const dlg = $('#buildDlg');
function templateFiles(nodes, out = []) { for (const n of nodes) n.type === 'dir' ? templateFiles(n.children, out) : n.name.endsWith('.md') && out.push(n.path); return out; }
let buildRef = '';
function openBuild(ref) {
  if (!brain) return;
  buildRef = ref || '';
  const sel = $('#buildTpl'); sel.replaceChildren(new Option('No template (free-form)', ''));
  for (const f of templateFiles(tree.templates)) sel.add(new Option(f.replace('Templates/', ''), f));
  $('#buildRef').classList.toggle('hidden', !buildRef); $('#buildRefPath').textContent = buildRef;
  $('#buildName').value = buildRef ? buildRef.split('/').pop().replace(/\.md$/i, '').replace(/^\d+ /, '') : '';
  $('#buildExtra').value = '';
  $('#buildLog').classList.add('hidden'); $('#buildLog').textContent = '';
  dlg.showModal(); $(buildRef ? '#buildExtra' : '#buildName').focus();
}
$('#buildBtn').onclick = () => openBuild('');
$('#buildNoteBtn').onclick = async () => { if (!cur || cur.kind !== 'text') return; if (dirty) await save(); openBuild(cur.path); };
$('#buildRefClear').onclick = () => { buildRef = ''; $('#buildRef').classList.add('hidden'); };
$('#buildCancel').onclick = () => dlg.close();
function logLine(t) { const b = $('#buildLog'); b.classList.remove('hidden'); b.append(document.createTextNode(t + '\n')); b.scrollTop = b.scrollHeight; }
function logLink(label, path) { const b = $('#buildLog'); const a = el('a', '', label); a.href = '#'; a.onclick = (e) => { e.preventDefault(); dlg.close(); openFile(path); }; b.append(a, '\n'); }
$('#buildForm').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('#buildName').value.trim(), template = $('#buildTpl').value, instructions = $('#buildExtra').value.trim();
  if (!name) { $('#buildName').focus(); return toast('Give the document a name', true); }
  if (!template && !instructions && !buildRef) { $('#buildExtra').focus(); return toast('Choose a template or describe what the document should contain', true); }
  $('#buildGo').disabled = true; $('#buildLog').textContent = '';
  try {
    await stream(`/api/brains/${enc(brain)}/build`, { name, template, instructions, reference: buildRef }, (ev) => {
      if (ev.type === 'stage') logLine('▶ ' + ev.message);
      else if (ev.type === 'tool') logLine('   ' + ev.name + ' ' + ((ev.input && (ev.input.file_path || ev.input.pattern)) || '').split('/').slice(-3).join('/'));
      else if (ev.type === 'error') logLine('✖ ' + ev.message);
      else if (ev.type === 'done') { logLine(ev.ok ? '✔ Document built. Open it:' : '⚠ Finished with problems'); [...ev.markdown, ...ev.html].forEach((p) => logLink('  ' + p, p)); }
    });
  } catch (err) { logLine('✖ ' + err.message); }
  $('#buildGo').disabled = false;
  await refreshTree();
};
$('#rerenderBtn').onclick = async () => {
  try { const { files } = await api(`/api/brains/${enc(brain)}/render-html`, { method: 'POST', body: {} }); logLine(`Rendered ${files.length} page(s).`); files.forEach((p) => logLink('  ' + p, p)); await refreshTree(); } catch (e) { logLine('✖ ' + e.message); }
};

fetch('/api/status').then((r) => r.json()).then((s) => { if (!s.ai) toast((s.aiMessage || 'No AI is connected.') + ' Chat and Build are disabled until you connect one in Settings.', true); });
// start once every script (tree.js, wysiwyg.js, tables.js, macros.js) has loaded
if (document.readyState === 'loading') addEventListener('DOMContentLoaded', () => loadBrains()); else loadBrains();


// ---------- settings ----------
let settingsState = null, newRoot = null;
async function loadSettings() {
  settingsState = await api('/api/settings');
  $('#setRoot').textContent = settingsState.root;
  const n = settingsState.brains;
  $('#setMeta').textContent = settingsState.locked
    ? 'Fixed by the BRAINS_DIR environment variable, so it cannot be changed here.'
    : `${n} brain${n === 1 ? '' : 's'} here${settingsState.isDefault ? ' · default location' : ''}`;
  $('#setChange').disabled = settingsState.locked;
  $('#setReset').classList.toggle('hidden', settingsState.isDefault || settingsState.locked);
  $('#setReveal').classList.toggle('hidden', !window.sbDesktop);
  $('#setPlan').classList.add('hidden'); $('#setClose').classList.remove('hidden');
}
// ---- instructions + whether documents may use Notes (the server reads these every time it generates) ----
const loadInstr = () => { $('#prefInstr').value = store.getItem('customInstructions') || ''; $('#prefRefNotes').checked = store.getItem('refNotes') !== '0'; };
$('#prefInstr').addEventListener('input', () => { const v = $('#prefInstr').value; if (v.trim()) store.setItem('customInstructions', v); else store.removeItem('customInstructions'); });
$('#prefRefNotes').onchange = (e) => store.setItem('refNotes', e.target.checked ? '1' : '0');
// ---- Connect to LLM ----
let llm = null;
const llmEl = (id) => $('#' + id);
async function loadLlm(keep) {
  try { llm = await api('/api/llm'); } catch (e) { llmEl('llmMsg').textContent = e.message; return; }
  const sel = llmEl('llmProvider'), want = keep || sel.value || llm.active;
  sel.replaceChildren(...llm.providers.map((p) => { const o = el('option', '', p.name + (p.id === llm.active ? '  ✓ in use' : p.configured && p.id !== 'claude-code' ? '  (key saved)' : '')); o.value = p.id; return o; }));
  sel.value = llm.providers.some((p) => p.id === want) ? want : llm.active;
  const act = llm.providers.find((p) => p.id === llm.active);
  llmEl('llmNow').textContent = 'Currently using: ' + (act ? act.name : 'Claude Code') + (act && !act.configured ? ' (not set up)' : '');
  drawLlm();
}
function drawLlm() {
  const p = llm.providers.find((x) => x.id === llmEl('llmProvider').value); if (!p) return;
  llmEl('llmNote').textContent = p.note;
  llmEl('llmFields').replaceChildren(...p.fields.map((f) => {
    const w = el('label', 'llm-f'); const i = document.createElement('input'); i.type = f.secret ? 'password' : 'text'; i.dataset.f = f.name; i.autocomplete = 'off'; i.spellcheck = false;
    i.value = f.secret ? '' : p.values[f.name] || ''; i.placeholder = f.secret && p.saved[f.name] ? '•••••••• saved. Type to replace' : f.placeholder || f.def || '';
    w.append(el('span', '', f.label), i); return w;
  }));
  const has = p.fields.some((f) => f.secret && p.saved[f.name]) || (p.id !== 'claude-code' && p.configured);
  llmEl('llmClear').classList.toggle('hidden', !has || p.id === 'claude-code');
  llmEl('llmSave').textContent = p.id === 'claude-code' ? 'Use Claude Code' : 'Save and use';
  llmEl('llmTest').classList.toggle('hidden', false); llmEl('llmMsg').textContent = '';
}
const llmValues = () => Object.fromEntries([...llmEl('llmFields').querySelectorAll('input')].map((i) => [i.dataset.f, i.value]));
llmEl('llmProvider').onchange = drawLlm;
llmEl('llmTest').onclick = async () => {
  const id = llmEl('llmProvider').value, m = llmEl('llmMsg'); m.className = 'muted small-note'; m.textContent = 'Testing…';
  try { const r = await api('/api/llm/test', { method: 'POST', body: { id, values: llmValues() } }); m.textContent = (r.ok ? '✓ ' : '✕ ') + r.message; m.classList.toggle('bad', !r.ok); m.classList.toggle('good', !!r.ok); } catch (e) { m.textContent = '✕ ' + e.message; m.classList.add('bad'); }
};
llmEl('llmSave').onclick = async () => {
  const id = llmEl('llmProvider').value, m = llmEl('llmMsg'); m.className = 'muted small-note'; m.textContent = 'Checking…';
  try {
    const t = await api('/api/llm/test', { method: 'POST', body: { id, values: llmValues() } });
    if (!t.ok) { m.textContent = '✕ Not saved: ' + t.message; m.classList.add('bad'); return; }
    await api('/api/llm/save', { method: 'POST', body: { id, values: llmValues(), active: true } });
    await loadLlm(id); llmEl('llmMsg').textContent = '✓ Connected. The AI will use this from now on.'; llmEl('llmMsg').classList.add('good');
    fetch('/api/status').then((r) => r.json()).then((s) => { if (!s.ai) toast(s.aiMessage || 'No AI is connected.', true); });
  } catch (e) { m.textContent = '✕ ' + e.message; m.classList.add('bad'); }
};
llmEl('llmClear').onclick = async () => {
  const id = llmEl('llmProvider').value; const p = llm.providers.find((x) => x.id === id);
  if (!(await confirmBox({ title: `Remove ${p.name}?`, text: 'Its saved key is deleted from this Mac' + (llm.active === id ? ', and the app goes back to Claude Code.' : '.'), ok: 'Remove' }))) return;
  try { await api('/api/llm/save', { method: 'POST', body: { id, clear: true } }); await loadLlm(id); } catch (e) { toast(e.message, true); }
};
const syncPref = () => { $('#prefFolderCodes').checked = !prefs.hideFolderCodes; $('#prefFileIds').checked = !prefs.hideFileIds; $('#prefSync').checked = $('#syncOuts').checked; };
$('#prefFolderCodes').onchange = (e) => { setPref('hideFolderCodes', !e.target.checked); drawTree(); };
$('#prefFileIds').onchange = (e) => { setPref('hideFileIds', !e.target.checked); drawTree(); };
$('#prefSync').onchange = (e) => { $('#syncOuts').checked = e.target.checked; $('#syncOuts').onchange({ target: e.target }); };
// ---- speech engine ----
let speechBusy = false;
async function loadSpeech() {
  let r; try { r = await api('/api/speech'); } catch { return; }
  const box = $('#speechList'); box.replaceChildren();
  for (const e of r.engines) {
    const row = el('label', 'speech-opt' + (e.id === r.engine ? ' on' : ''));
    const radio = el('input'); radio.type = 'radio'; radio.name = 'speechEngine'; radio.checked = e.id === r.engine; radio.disabled = !e.available || speechBusy;
    const body = el('div', 'so-body'); body.append(el('b', '', e.name), el('small', '', e.desc));
    const state = el('span', 'so-state' + (e.ready ? ' ok' : ''), !e.available ? 'Not in this build' : e.ready ? (e.id === 'apple' ? 'Built in' : 'Ready') : 'Download needed (' + e.size + ')');
    row.append(radio, body, state);
    if (e.available && !e.ready) { const b = el('button', 'btn', speechBusy ? 'Downloading…' : 'Download'); b.type = 'button'; b.disabled = speechBusy; b.onclick = (ev) => { ev.preventDefault(); chooseSpeech(e, true); }; row.append(b); }
    radio.onchange = () => chooseSpeech(e, false);
    box.append(row);
  }
}
async function chooseSpeech(e, downloadOnly) {
  if (speechBusy) return;
  if (!e.ready && e.available) {
    const ok = await confirmBox({ title: `Download ${e.name}?`, text: `This downloads about ${e.size} once from Hugging Face and prepares it for this Mac, which can take a few minutes. Your audio never leaves the Mac. Until it is ready, Apple Speech is used.`, ok: 'Download', danger: false });
    if (!ok) { loadSpeech(); return; }
  }
  try { await api('/api/speech/engine', { method: 'POST', body: { engine: e.id } }); store.setItem('speechEngine', e.id); } catch (x) { toast(x.message, true); return loadSpeech(); }
  if (!e.ready && e.available) {
    speechBusy = true; loadSpeech(); toast(`Downloading ${e.name}… this can take a few minutes`);
    let r; try { r = await api('/api/speech/prepare', { method: 'POST', body: { engine: e.id } }); } catch (x) { r = { ok: false, reason: x.message }; }
    speechBusy = false; toast(r.ok ? `${e.name} is ready` : `Could not set up ${e.name}: ${r.reason}`, !r.ok);
  }
  loadSpeech();
}
$('#settingsBtn').onclick = async () => { try { syncPref(); loadInstr(); loadLlm(); loadSpeech(); await loadSettings(); $('#settingsDlg').showModal(); } catch (e) { toast(e.message, true); } };
$('#setDone').onclick = () => $('#settingsDlg').close();
$('#setCancel').onclick = () => { newRoot = null; $('#setPlan').classList.add('hidden'); $('#setClose').classList.remove('hidden'); };
$('#setReveal').onclick = () => window.sbDesktop && window.sbDesktop.reveal(settingsState.root);
async function pickFolder() {
  if (window.sbDesktop) return window.sbDesktop.chooseFolder(settingsState.root);
  const typed = (await api('/api/settings/choose', { method: 'POST', body: {} })).path;
  return typed;
}
function stage(path, reset) {
  newRoot = reset ? null : path;
  $('#setNew').textContent = path;
  const n = settingsState.brains;
  $('#mvCount').textContent = n ? `Moves ${n} brain${n === 1 ? '' : 's'} (all notes, templates, outputs and attachments). Chat history starts fresh.` : 'There are no brains to move yet.';
  document.querySelector('input[name=mv][value=move]').checked = true;
  $('#setPlan').dataset.reset = reset ? '1' : '';
  $('#setPlan').classList.remove('hidden'); $('#setClose').classList.add('hidden');
}
$('#setChange').onclick = async () => { try { const p = await pickFolder(); if (p) stage(p, false); } catch (e) { toast(e.message, true); } };
$('#setReset').onclick = () => stage(settingsState.defaultRoot, true);
$('#settingsForm').onsubmit = async (e) => {
  e.preventDefault();
  if (dirty && !(await guard())) return;
  const move = document.querySelector('input[name=mv]:checked').value === 'move';
  const reset = $('#setPlan').dataset.reset === '1';
  $('#setApply').disabled = true;
  try {
    const r = await api('/api/settings/root', { method: 'POST', body: { path: newRoot, move, reset } });
    dirty = false; $('#settingsDlg').close();
    toast(r.moved.length ? `Moved ${r.moved.length} brain${r.moved.length === 1 ? '' : 's'} to the new folder` : 'Brains folder changed');
    brain = ''; await loadBrains();
  } catch (err) { toast(err.message, true); }
  $('#setApply').disabled = false;
};


// ---------- draw.io diagrams (official viewer bundled in /vendor/drawio) ----------
let drawioLoading = null;
function loadDrawio() {
  if (window.GraphViewer) return Promise.resolve();
  if (!drawioLoading) drawioLoading = new Promise((res, rej) => {
    // everything the viewer may fetch is bundled, so nothing leaves this machine
    Object.assign(window, { STYLE_PATH: 'vendor/drawio/styles', SHAPES_PATH: 'vendor/drawio/shapes', STENCIL_PATH: 'vendor/drawio/stencils', PROXY_URL: 'vendor/drawio/no-proxy', DRAW_MATH_URL: 'vendor/drawio/math/es5', DRAWIO_BASE_URL: new URL(".", document.baseURI).href.replace(/\/$/, ""), DRAWIO_SERVER_URL: new URL(".", document.baseURI).href, IMAGE_PATH: 'vendor/drawio/images', RESOURCES_PATH: 'vendor/drawio/resources' });
    const sc = document.createElement('script');
    sc.src = 'vendor/drawio/viewer-static.min.js'; sc.onload = res; sc.onerror = () => rej(new Error('Could not load the draw.io viewer'));
    document.head.append(sc);
  });
  return drawioLoading;
}
async function showDiagram(path) {
  const host = $('#diagramHost'), msg = $('#diagramMsg');
  $('#diagramName').textContent = path.split('/').pop();
  host.replaceChildren(); msg.classList.add('hidden');
  const openBtn = $('#diagramOpen');
  openBtn.classList.toggle('hidden', !window.sbDesktop);
  openBtn.onclick = async () => { const { root } = await api('/api/settings'); window.sbDesktop.reveal(`${root}/${brain}/${path}`); };
  try {
    const [{ content }] = await Promise.all([api(`/api/brains/${enc(brain)}/file?path=${enc(path)}`), loadDrawio()]);
    if (cur && cur.path !== path) return; // user moved on
    if (!/<mxfile|<mxGraphModel|<diagram/.test(content)) throw new Error('This does not look like a draw.io file');
    const d = document.createElement('div');
    d.className = 'mxgraph';
    d.style.maxWidth = '100%';
    d.setAttribute('data-mxgraph', JSON.stringify({ highlight: '#2f5bea', nav: true, resize: true, 'auto-fit': true, toolbar: 'pages zoom layers lightbox', xml: content }));
    host.append(d);
    window.GraphViewer.createViewerForElement(d);
  } catch (e) { msg.textContent = e.message; msg.classList.remove('hidden'); }
}


// ---------- resizable file tree ----------
(function () {
  const app = $('#app'), split = $('#sbSplit');
  const MIN = 170, DEF = 272;
  const maxW = () => Math.max(MIN + 60, Math.min(720, innerWidth - 560));
  const clamp = (w) => Math.round(Math.max(MIN, Math.min(maxW(), w)));
  let w = DEF;
  try { w = clamp(parseInt(store.getItem('sidebarWidth'), 10) || DEF); } catch {}
  const apply = (v, save) => { w = clamp(v); app.style.setProperty('--sbw', w + 'px'); split.setAttribute('aria-valuenow', w); if (save) try { store.setItem('sidebarWidth', w); } catch {} };
  apply(w);
  split.setAttribute('aria-valuemin', MIN);
  split.onpointerdown = (e) => {
    e.preventDefault(); try { split.setPointerCapture(e.pointerId); } catch {}
    document.body.classList.add('resizing'); split.classList.add('drag');
    const x0 = e.clientX, w0 = w;
    split.onpointermove = (m) => apply(w0 + m.clientX - x0);
    split.onpointerup = split.onpointercancel = () => { split.onpointermove = split.onpointerup = split.onpointercancel = null; document.body.classList.remove('resizing'); split.classList.remove('drag'); apply(w, true); };
  };
  split.ondblclick = () => apply(DEF, true);
  split.onkeydown = (e) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === 'ArrowLeft') apply(w - step, true); else if (e.key === 'ArrowRight') apply(w + step, true);
    else if (e.key === 'Home') apply(MIN, true); else if (e.key === 'End') apply(maxW(), true); else return;
    e.preventDefault();
  };
  addEventListener('resize', () => apply(w));
})();

// ---------- meetings ----------
const meetDlg = $('#meetDlg');
let staged = [], meetBusy = false;
const mlog = (t) => { const b = $('#meetLog'); b.classList.remove('hidden'); b.append(document.createTextNode(t + '\n')); b.scrollTop = b.scrollHeight; };
const mlink = (label, path) => { const b = $('#meetLog'); const a = el('a', '', label); a.href = '#'; a.onclick = (e) => { e.preventDefault(); meetDlg.close(); openFile(path); }; b.append(a, '\n'); };
function drawStaged() {
  const box = $('#meetStaged'); box.replaceChildren();
  staged.forEach((f, i) => { const d = el('div'); const x = el('button', '', '✕'); x.type = 'button'; x.title = 'Remove'; x.onclick = () => { staged.splice(i, 1); drawStaged(); }; d.append(el('span', '', f.name), el('small', '', fmt(f.size)), x); box.append(d); });
}
async function loadMeetings() {
  const list = $('#meetList'); list.replaceChildren();
  const { meetings } = await api(`/api/brains/${enc(brain)}/meetings`);
  if (!meetings.length) list.append(el('div', 'none', 'No meetings yet. Add one below.'));
  for (const m of meetings) {
    const row = el('div', 'mtg'), top = el('div', 'top');
    const st = el('span', 'st' + (m.notes ? ' ok' : ''), m.notes ? 'Notes ready' : m.files.length ? 'No notes yet' : 'Empty');
    top.append(el('span', 'nm', m.label), st);
    const fl = el('div', 'fl');
    for (const f of m.files) fl.append(el('span', '', `${{ transcript: 'Transcript', video: 'Video', audio: 'Audio', other: 'File' }[f.kind]} · ${f.name}`));
    const acts = el('div', 'macts');
    const btn = (label, fn, cls = '') => { const b = el('button', 'btn small ' + cls, label); b.type = 'button'; b.onclick = fn; acts.append(b); return b; };
    if (m.notes) btn('Open notes', () => { meetDlg.close(); openFile(m.notes); });
    btn('Add files', () => { $('#meetAddFiles').dataset.folder = m.folder; $('#meetAddFiles').click(); });
    if (m.files.length) btn(m.notes ? 'Update notes' : 'Write notes', () => generateNotes(m.folder), m.notes ? '' : 'primary');
    btn('Delete', async () => { if (await confirmBox({ title: `Delete ${m.label}?`, text: 'This permanently deletes the meeting folder, its uploads and its notes.' })) { await api(`/api/brains/${enc(brain)}/file?path=${enc(m.folder)}`, { method: 'DELETE' }); await loadMeetings(); refreshTree(); } });
    row.append(top, fl, acts); list.append(row);
  }
}
async function uploadTo(folder, files) {
  for (const f of files) {
    mlog(`Uploading ${f.name} (${fmt(f.size)})…` + (/\.(m4a|mp3|wav|aac|flac|caf|aiff?|mp4|mov|m4v|avi|mkv|webm)$/i.test(f.name) ? ' then transcribing, this can take a few minutes' : ''));
    const r = await fetch(`/api/brains/${enc(brain)}/meetings/file?folder=${enc(folder)}&name=${enc(f.name)}`, { method: 'PUT', body: f });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(`${f.name}: ${j.error || r.statusText}`); }
  }
}
async function generateNotes(folder) {
  if (meetBusy) return;
  meetBusy = true; pauseAuto(true); $('#meetGo').disabled = true;
  mlog('Claude is reading the meeting and writing the notes…');
  let wrote = false;
  try {
    await stream(`/api/brains/${enc(brain)}/meetings/notes`, { folder, updateNotes: $('#meetUpd').checked }, (e) => {
      if (e.type === 'tool') { mlog('  ' + e.name + ' ' + ((e.input && (e.input.file_path || e.input.pattern)) || '').split('/').slice(-3).join('/')); if (e.name === 'Write' || e.name === 'Edit') wrote = true; }
      else if (e.type === 'error' || (e.type === 'result' && e.isError)) mlog('✖ ' + (e.message || e.text || 'Claude reported an error'));
    });
    const { meetings } = await api(`/api/brains/${enc(brain)}/meetings`);
    const m = meetings.find((x) => x.folder === folder);
    if (m && m.notes) { mlog('✔ Notes written. Open:'); mlink('  ' + m.notes, m.notes); } else mlog('⚠ No notes were produced.');
  } catch (e) { mlog('✖ ' + e.message); }
  meetBusy = false; $('#meetGo').disabled = false;
  await loadMeetings(); await refreshTree(); if (wrote) await reloadIfClean();
  pauseAuto(false);
}
function stage(files) { for (const f of files) staged.push(f); drawStaged(); }
$('#meetBtn').onclick = async () => {
  if (!brain) return;
  drawStaged(); $('#meetLog').textContent = ''; $('#meetLog').classList.add('hidden');
  try { await loadMeetings(); meetDlg.showModal(); } catch (e) { toast(e.message, true); }
};
$('#meetClose').onclick = () => meetDlg.close();
$('#meetPick').onclick = () => $('#meetFiles').click();
$('#meetFiles').onchange = (e) => { stage([...e.target.files]); e.target.value = ''; };
const drop = $('#meetDrop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove('over'); stage([...e.dataTransfer.files]); });
$('#meetAddFiles').onchange = async (e) => {
  const folder = e.target.dataset.folder, files = [...e.target.files]; e.target.value = '';
  if (!files.length || meetBusy) return;
  meetBusy = true; $('#meetGo').disabled = true;
  try { await uploadTo(folder, files); mlog('✔ Uploaded.'); } catch (err) { mlog('✖ ' + err.message); }
  meetBusy = false; $('#meetGo').disabled = false;
  await loadMeetings(); refreshTree();
};
$('#meetForm').onsubmit = async (e) => {
  e.preventDefault();
  if (meetBusy) return;
  if (!staged.length) return toast('Add at least one transcript or recording', true);
  const name = $('#meetName').value.trim() || staged[0].name.replace(/\.[^.]+$/, '');
  meetBusy = true; $('#meetGo').disabled = true; $('#meetLog').textContent = '';
  let folder = null;
  try {
    ({ folder } = await api(`/api/brains/${enc(brain)}/meetings`, { method: 'POST', body: { name } }));
    await uploadTo(folder, staged);
    mlog('✔ Uploaded.');
    staged = []; drawStaged(); $('#meetName').value = '';
  } catch (err) { mlog('✖ ' + err.message); }
  meetBusy = false; $('#meetGo').disabled = false;
  await loadMeetings(); refreshTree();
  if (folder && $('#meetGen').checked && !$('#meetLog').textContent.includes('✖')) await generateNotes(folder);
};

// ---------- recording ----------
// Records the microphone, downsamples to 16 kHz mono and saves a WAV (the format the on-device transcriber reads).
let recSess = null;
const fmtT = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
function wavFile(chunks, rate, name) {
  const n = chunks.reduce((t, c) => t + c.length, 0), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44; for (const c of chunks) { new Int16Array(buf, o, c.length).set(c); o += c.length * 2; }
  return new File([buf], name, { type: 'audio/wav' });
}
async function startRec() {
  let stream;
  if (window.sbDesktop && window.sbDesktop.micAccess && !(await window.sbDesktop.micAccess())) { toast('Microphone access is off. Allow Second Brain in System Settings → Privacy & Security → Microphone.', true); return; }
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { toast('Could not use the microphone. Allow it in System Settings → Privacy & Security → Microphone.', true); return; }
  const ctx = new AudioContext(), src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(4096, 1, 1);
  const RATE = 16000, ratio = ctx.sampleRate / RATE, chunks = [];
  let acc = 0, n = 0, phase = 0;
  proc.onaudioprocess = (e) => {
    const d = e.inputBuffer.getChannelData(0), out = new Int16Array(Math.ceil(d.length / ratio) + 1);
    let k = 0;
    for (let i = 0; i < d.length; i++) { acc += d[i]; n++; phase += 1; if (phase >= ratio) { phase -= ratio; const x = Math.max(-1, Math.min(1, acc / n)); out[k++] = x < 0 ? x * 0x8000 : x * 0x7fff; acc = 0; n = 0; } }
    chunks.push(out.subarray(0, k));
  };
  src.connect(proc); proc.connect(ctx.destination);
  const t0 = Date.now();
  const tick = setInterval(() => { const t = fmtT(Math.floor((Date.now() - t0) / 1000)); $('#recTime').textContent = t; $('#recBtnLabel').textContent = `Stop recording · ${t}`; }, 500);
  recSess = { stream, ctx, src, proc, chunks, tick, t0, RATE };
  $('#recBtn').classList.add('recording'); $('#recBtnLabel').textContent = 'Stop recording · 0:00'; $('#recPill').classList.remove('hidden'); $('#recTime').textContent = '0:00';
  $('#recHint').textContent = 'Recording from your microphone. You can close this window and keep working.';
}
async function stopRec() {
  const r = recSess; if (!r) return;
  recSess = null; clearInterval(r.tick);
  r.proc.disconnect(); r.src.disconnect(); r.stream.getTracks().forEach((t) => t.stop()); await r.ctx.close();
  $('#recBtn').classList.remove('recording'); $('#recBtnLabel').textContent = 'Record a meeting'; $('#recPill').classList.add('hidden');
  const secs = Math.round((Date.now() - r.t0) / 1000);
  if (!r.chunks.length || secs < 1) { $('#recHint').textContent = 'Nothing was recorded.'; return; }
  const d = new Date(), p = (x) => String(x).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  stage([wavFile(r.chunks, r.RATE, `Recording ${stamp} ${p(d.getHours())}-${p(d.getMinutes())}.wav`)]);
  if (!$('#meetName').value.trim()) $('#meetName').value = `Meeting ${stamp}`;
  $('#recHint').textContent = `Recorded ${fmtT(secs)}. Click Upload to save it and write the notes.`;
  if (!meetDlg.open) { await $('#meetBtn').onclick(); }
}
$('#recBtn').onclick = () => (recSess ? stopRec() : startRec());
$('#recPill').onclick = () => { if (!meetDlg.open) meetDlg.showModal(); };
addEventListener('beforeunload', (e) => { if (recSess) e.preventDefault(); });

// ---------- [[ID]] references ----------
const refInfo = (id) => ((tree && tree.refs) || {})[id];
function openRef(id) {
  const i = refInfo(id);
  if (!i) return toast(`No file has the ID ${id}`, true);
  if (i.deleted) return toast(`${id} (${i.title}) was deleted`, true);
  if (/^Brain\//.test(i.path) && window.sbOpenBrain) return window.sbOpenBrain(i.path);
  openFile(i.path);
}
// turn <a data-ref> / <a href="#ref=ID"> into a labelled chip
function decorateRefs(root) {
  for (const a of root.querySelectorAll('a[data-ref], a[href^="#ref="]')) {
    const id = a.dataset.ref || a.getAttribute('href').slice(5), i = refInfo(id);
    a.classList.add('ref'); a.dataset.ref = id;
    a.classList.toggle('broken', !i); a.classList.toggle('deleted', !!(i && i.deleted));
    a.textContent = i ? `${i.alias || id} · ${i.title}` : id;
    a.title = i ? `${i.path}${i.alias ? `  (old ID ${id})` : ''}${i.deleted ? '  (deleted)' : ''}` : 'No file has this ID';
    a.setAttribute('contenteditable', 'false');
  }
}
$('#log').addEventListener('click', (e) => { const a = e.target.closest('a[data-ref]'); if (a) { e.preventDefault(); openRef(a.dataset.ref); } });

// file picker (type [[ in a note, or press ⌘K)
function pickRef() {
  return new Promise((res) => {
    const d = $('#refDlg'), q = $('#refQ'), list = $('#refList');
    const all = []; (function go(ns) { for (const n of ns) n.type === 'dir' ? go(n.children) : n.id && !n.path.startsWith('Index/') && (!cur || n.path !== cur.path) && all.push(n); })((tree && tree.all) || []);
    let shown = [], on = 0, out = null;
    const draw = () => {
      const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = all.filter((n) => { const h = `${n.id} ${n.name} ${n.title || ''} ${n.path}`.toLowerCase(); return terms.every((t) => h.includes(t)); }).slice(0, 60);
      on = Math.min(on, Math.max(0, shown.length - 1)); list.replaceChildren();
      if (!shown.length) list.append(el('div', 'none', all.length ? 'No matching files' : 'No files yet'));
      shown.forEach((n, i) => { const r = el('div', 'refrow' + (i === on ? ' on' : '')); r.append(el('b', '', n.id), el('span', '', n.title || n.name), el('small', '', n.path)); r.onclick = () => { out = n.id; d.close(); }; r.onmouseenter = () => { on = i; [...list.children].forEach((c, j) => c.classList.toggle('on', j === i)); }; list.append(r); });
      list.children[on] && list.children[on].scrollIntoView({ block: 'nearest' });
    };
    q.value = ''; on = 0; draw();
    q.oninput = () => { on = 0; draw(); };
    q.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); on = Math.min(shown.length - 1, on + 1); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); on = Math.max(0, on - 1); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (shown[on]) { out = shown[on].id; d.close(); } }
    };
    $('#refCancel').onclick = () => d.close();
    d.onclose = () => res(out);
    d.showModal(); q.focus();
  });
}
$('#editor').addEventListener('input', async (e) => {
  const ta = e.target; if (ta.readOnly || e.inputType !== 'insertText' || e.data !== '[') return;
  const pos = ta.selectionStart; if (ta.value.slice(pos - 2, pos) !== '[[') return;
  const id = await pickRef(); ta.focus();
  if (id) { ta.setRangeText(`[[${id}]]`, pos - 2, pos, 'end'); ta.dispatchEvent(new Event('input')); }
});
addEventListener('keydown', async (e) => {
  if (!((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || !cur || cur.kind !== 'text') return;
  const ta = $('#editor');
  if (document.activeElement === ta && !ta.readOnly) {
    e.preventDefault();
    const s = ta.selectionStart, en = ta.selectionEnd, id = await pickRef(); ta.focus();
    if (id) { ta.setRangeText(`[[${id}]]`, s, en, 'end'); ta.dispatchEvent(new Event('input')); }
  }
});


// ---------- Find & Replace (⌘F) ----------
const fb = { bar: $('#findbar'), q: $('#findQ'), r: $('#replQ'), count: $('#findCount'), cs: false };
let tm = [], ti = 0; // matches in the Edit text box: [start, end]
const taMatches = (q) => {
  const v = $('#editor').value, hay = fb.cs ? v : v.toLowerCase(), nd = fb.cs ? q : q.toLowerCase(), out = [];
  if (!q) return out; let i = 0; while ((i = hay.indexOf(nd, i)) >= 0) { out.push([i, i + nd.length]); i += Math.max(1, nd.length); } return out;
};
function taReveal() {
  const ta = $('#editor'), m = tm[ti]; if (!m) return;
  ta.setSelectionRange(m[0], m[1]);
  const cs = getComputedStyle(ta), d = document.createElement('div');
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingLeft', 'paddingRight', 'paddingBottom', 'borderLeftWidth', 'borderRightWidth', 'borderTopWidth', 'borderBottomWidth', 'tabSize']) d.style[p] = cs[p];
  d.style.cssText += ';position:absolute;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:border-box;border-style:solid;border-color:transparent;width:' + ta.offsetWidth + 'px';
  d.textContent = ta.value.slice(0, m[0]); const mark = document.createElement('span'); mark.textContent = '\u200b'; d.append(mark); document.body.append(d);
  const y = mark.offsetTop; d.remove(); ta.scrollTop = Math.max(0, y - ta.clientHeight / 3);
}
const taRes = () => ({ count: tm.length, index: ti });
const taFind = {
  set(q) { const ta = $('#editor'); tm = taMatches(q); ti = Math.max(0, tm.findIndex((m) => m[0] >= ta.selectionStart)); taReveal(); return taRes(); },
  step(d) { if (tm.length) { ti = (ti + d + tm.length) % tm.length; taReveal(); } return taRes(); },
  replace(t) {
    const ta = $('#editor'), m = tm[ti]; if (!m) return taRes();
    ta.setRangeText(t, m[0], m[1], 'end'); ta.dispatchEvent(new Event('input'));
    tm = taMatches(fb.q.value); ti = tm.findIndex((x) => x[0] >= ta.selectionEnd); if (ti < 0) ti = 0; taReveal(); return taRes();
  },
  replaceAll(t) {
    const ta = $('#editor'), n = taMatches(fb.q.value).length; if (!n) return 0;
    const re = new RegExp(fb.q.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), fb.cs ? 'g' : 'gi');
    ta.value = ta.value.replace(re, () => t); ta.dispatchEvent(new Event('input')); tm = []; return n;
  },
  clear() { tm = []; },
};
const finder = () => (mode === 'preview' && editor && editor.find ? editor.find : taFind);
function paintFind(r) {
  if (fb.bar.classList.contains('hidden')) return;
  const q = fb.q.value, none = q && !r.count;
  fb.count.textContent = !q ? '' : r.count ? `${r.index + 1} of ${r.count}` : 'No results';
  fb.q.classList.toggle('none', !!none);
  $('#findPrev').disabled = $('#findNext').disabled = $('#replOne').disabled = $('#replAll').disabled = !r.count;
}
const runFind = () => paintFind(finder().set(fb.q.value, fb.cs));
function openFind(withReplace) {
  if (!cur || cur.kind !== 'text' || !['edit', 'preview'].includes(mode)) return;
  const sel = mode === 'preview' && editor ? editor.selectedText() : (() => { const ta = $('#editor'); const t = ta.value.slice(ta.selectionStart, ta.selectionEnd); return t.length <= 120 && !/\n/.test(t) ? t : ''; })();
  fb.bar.classList.remove('hidden'); if (withReplace) fb.bar.classList.add('rep');
  $('#findRepToggle').textContent = fb.bar.classList.contains('rep') ? '▾' : '▸';
  if (sel) fb.q.value = sel;
  fb.q.focus(); fb.q.select(); runFind();
}
function closeFind(quiet) {
  if (fb.bar.classList.contains('hidden')) return;
  try { finder().clear(); } catch {} tm = [];
  fb.bar.classList.add('hidden');
  if (!quiet) { if (mode === 'preview' && editor) editor.focus(); else $('#editor').focus(); }
}
function refreshFind(which) {
  if (fb.bar.classList.contains('hidden')) return;
  if (!cur || cur.kind !== 'text' || (which && !['edit', 'preview'].includes(which))) return closeFind(true);
  runFind();
}
fb.q.oninput = runFind;
fb.q.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); paintFind(finder().step(e.shiftKey ? -1 : 1)); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); } };
fb.r.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); paintFind(finder().replace(fb.r.value)); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); } };
$('#findNext').onclick = () => paintFind(finder().step(1));
$('#findPrev').onclick = () => paintFind(finder().step(-1));
$('#findClose').onclick = () => closeFind();
$('#findCase').onclick = (e) => { fb.cs = !fb.cs; e.currentTarget.classList.toggle('on', fb.cs); runFind(); };
$('#findRepToggle').onclick = () => { fb.bar.classList.toggle('rep'); $('#findRepToggle').textContent = fb.bar.classList.contains('rep') ? '▾' : '▸'; if (fb.bar.classList.contains('rep')) fb.r.focus(); };
$('#replOne').onclick = () => paintFind(finder().replace(fb.r.value));
$('#replAll').onclick = () => { const n = finder().replaceAll(fb.r.value); toast(n ? `Replaced ${n} occurrence${n === 1 ? '' : 's'}` : 'Nothing to replace'); runFind(); };
addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { e.preventDefault(); openFind(e.shiftKey); }
  else if (k === 'g' && !fb.bar.classList.contains('hidden')) { e.preventDefault(); paintFind(finder().step(e.shiftKey ? -1 : 1)); }
});

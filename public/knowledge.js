// The Brain tab: where the project's reference documents and knowledge are kept (Brain/ in the brain folder).
// Everything here is read by the AI in chat, documents, meeting talking points and reports. Loaded after assistant.js (view switcher).
(() => {
  const $k = (id) => document.getElementById(id);
  const root = $k('knowledge'), V = window.sbViews, main = $k('knMain'), treeEl = $k('knTree');
  const TEXT = /\.(md|markdown|txt|csv|tsv|json|ya?ml|xml|log|html?|js|py|sql|ini|toml)$/i, IMG = /\.(png|jpe?g|gif|webp|svg)$/i;
  let T = [], ids = {}, sel = '', filter = '', open = new Set(), loaded = '', dirty = false, preview = false, busy = false;
  try { open = new Set(JSON.parse(store.getItem('knOpen') || '[]')); } catch {}
  const kurl = (s = '') => `/api/brains/${enc(brain)}/knowledge${s}`;
  const furl = (p) => `/api/brains/${enc(brain)}/file?path=${enc(p)}`;
  const saveOpen = () => store.setItem('knOpen', JSON.stringify([...open]));
  const parentOf = (p) => p.split('/').slice(0, -1).join('/') || 'Brain';
  const find = (p, nodes = T) => { for (const n of nodes) { if (n.path === p) return n; if (n.children) { const r = find(p, n.children); if (r) return r; } } return null; };
  const count = (nodes) => nodes.reduce((n, x) => n + (x.type === 'dir' ? count(x.children) : 1), 0);
  const targetFolder = () => { const n = find(sel); return !n ? 'Brain' : n.type === 'dir' ? n.path : parentOf(n.path); };
  const mdHtml = async (md) => { try { return (await api('/api/render', { method: 'POST', body: { markdown: md } })).html; } catch { return '<pre>' + md.replace(/</g, '&lt;') + '</pre>'; } };
  const sizeOf = (n) => (n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n ? Math.max(1, Math.round(n / 1e3)) + ' KB' : '');
  const guard = async () => !dirty || (await confirmBox({ title: 'Discard your changes?', text: 'This document has changes that are not saved.', ok: 'Discard' }));

  // ---------- the file tree ----------
  async function load(keep) {
    if (!brain) { T = []; treeEl.replaceChildren(el('div', 'muted', 'Create or choose a brain first.')); main.replaceChildren(); return; }
    try { const r = await api(kurl()); T = r.tree; ids = r.ids || {}; loaded = brain; } catch (e) { toast(e.message, true); return; }
    drawTree(); if (!keep) drawMain();
  }
  function drawTree() {
    treeEl.replaceChildren();
    const q = filter.trim().toLowerCase();
    const matches = (n) => !q || n.name.toLowerCase().includes(q) || (n.children || []).some(matches);
    const walk = (nodes, host) => {
      for (const n of nodes) {
        if (!matches(n)) continue;
        const row = el('div', 'kn-row' + (n.path === sel ? ' on' : '')), isOpen = !!q || open.has(n.path);
        row.append(el('span', 'tw', n.type === 'dir' ? (isOpen ? '▾' : '▸') : ''), el('span', 'nm', (n.type === 'dir' ? '📁 ' : '') + n.name));
        if (n.type === 'file') row.append(el('small', '', (ids[n.path] ? ids[n.path] + ' · ' : '') + sizeOf(n.size)));
        const ra = el('span', 'ra');
        const mk = (t, title, fn) => { const b = el('button', '', t); b.type = 'button'; b.title = title; b.onclick = (e) => { e.stopPropagation(); fn(); }; ra.append(b); };
        mk('✎', 'Rename', () => rename(n)); mk('✕', 'Delete', () => remove(n));
        row.append(ra);
        row.onclick = async () => { if (n.type === 'dir') { if (open.has(n.path)) open.delete(n.path); else open.add(n.path); saveOpen(); sel = n.path; drawTree(); drawMain(); } else { if (!(await guard())) return; sel = n.path; drawTree(); drawMain(); } };
        host.append(row);
        if (n.type === 'dir' && isOpen) { const kids = el('div', 'kn-kids'); walk(n.children, kids); host.append(kids); }
      }
    };
    walk(T, treeEl);
    if (!T.length) treeEl.append(el('div', 'muted', 'Nothing here yet. Upload your reference documents, or write a note.'));
  }

  // ---------- adding, renaming, deleting ----------
  async function upload(files) {
    if (busy || !files.length) return; busy = true;
    const folder = targetFolder(); let last = '', n = 0;
    for (const f of files) {
      toast(`Uploading ${f.name} (${n + 1} of ${files.length})…`);
      try { const r = await fetch(kurl(`/file?folder=${enc(folder)}&name=${enc(f.name)}`), { method: 'PUT', body: f }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.statusText); last = j.path; n++; }
      catch (e) { toast(`${f.name}: ${e.message}`, true); }
    }
    busy = false;
    if (folder !== 'Brain') open.add(folder); saveOpen();
    await load(true); if (last) { sel = last; drawTree(); drawMain(); }
    if (n) toast(`${n} document${n === 1 ? '' : 's'} added to the Brain`);
  }
  async function newNote() {
    const name = await ask({ title: 'New note', help: `A Markdown note in ${targetFolder()}. Write anything the AI should know.`, ok: 'Create' });
    if (!name) return;
    const clean = name.replace(/\.md$/i, '').replace(/[\\/:\0]+/g, ' ').trim(); if (!clean) return;
    const p = `${targetFolder()}/${clean}.md`;
    try { await api(furl(p), { method: 'POST', body: { content: `# ${clean}\n\n` } }); const f = targetFolder(); if (f !== 'Brain') open.add(f); saveOpen(); await load(true); sel = p; drawTree(); preview = false; drawMain(); } catch (e) { toast(e.message, true); }
  }
  async function newFolder() {
    const name = await ask({ title: 'New folder', help: `Created in ${targetFolder()}.`, ok: 'Create' });
    if (!name) return;
    const clean = name.replace(/[\\/:\0]+/g, ' ').trim(); if (!clean) return;
    try { const p = `${targetFolder()}/${clean}`; await api(`/api/brains/${enc(brain)}/folder`, { method: 'POST', body: { path: p } }); open.add(p); saveOpen(); await load(true); sel = p; drawTree(); drawMain(); } catch (e) { toast(e.message, true); }
  }
  async function rename(n) {
    const name = await ask({ title: 'Rename', value: n.name, ok: 'Rename' });
    if (!name || name === n.name) return;
    const clean = name.replace(/[\\/:\0]+/g, ' ').trim(); if (!clean) return;
    const to = `${parentOf(n.path)}/${clean}`;
    try { await api(`/api/brains/${enc(brain)}/move`, { method: 'POST', body: { from: n.path, to } }); if (sel === n.path || sel.startsWith(n.path + '/')) sel = to + sel.slice(n.path.length); await load(true); drawTree(); drawMain(); } catch (e) { toast(e.message, true); }
  }
  async function remove(n) {
    if (!(await confirmBox({ title: `Delete ${n.name}?`, text: n.type === 'dir' ? 'The folder and everything in it is deleted for good.' : 'The document is deleted for good.' }))) return;
    try { await api(furl(n.path), { method: 'DELETE' }); if (sel === n.path || sel.startsWith(n.path + '/')) { sel = ''; dirty = false; } await load(true); drawTree(); drawMain(); } catch (e) { toast(e.message, true); }
  }

  // ---------- the viewer (right side) ----------
  async function drawMain() {
    main.replaceChildren(); dirty = false;
    const total = count(T), n = find(sel);
    if (!n || n.type === 'dir') {
      const box = el('div', 'kn-empty');
      box.append(el('h3', '', total ? `${total} document${total === 1 ? '' : 's'} in this Brain` : 'Your project knowledge goes here'),
        el('p', '', total ? (n ? 'Choose a document on the left to read or edit it, or drop files to add them to this folder.' : 'Choose a document on the left to read or edit it.') : 'Add the documents the AI should always know about: specifications, architecture, contracts, policies, glossaries, earlier decisions. Upload PDFs, Word files, spreadsheets, text and images, or write notes. The AI reads them when it chats, builds documents, prepares talking points and writes reports.'));
      main.append(box); return;
    }
    const head = el('div', 'kn-head'), title = el('div'); title.append(el('h3', '', n.name), el('small', '', `${ids[n.path] ? ids[n.path] + ' · ' : ''}${n.path.replace(/^Brain\//, '')} · ${sizeOf(n.size)}`));
    const acts = el('div', 'macts'); head.append(title, el('span', 'spacer'), acts); main.append(head);
    const body = el('div', 'kn-body'); main.append(body);
    const dl = el('a', 'btn small', 'Download'); dl.href = window.sbView(brain, n.path); dl.download = n.name; dl.target = '_blank'; dl.rel = 'noopener';
    const del = el('button', 'btn small ghost danger', 'Delete'); del.type = 'button'; del.onclick = () => remove(n);
    if (TEXT.test(n.name)) {
      let content = ''; try { content = (await api(furl(n.path))).content; } catch (e) { body.append(el('div', 'kn-empty', e.message)); return; }
      const ta = document.createElement('textarea'); ta.value = content; ta.spellcheck = false;
      const saveB = el('button', 'btn small primary', 'Save'); saveB.type = 'button'; saveB.disabled = true;
      const doSave = async () => { try { await api(furl(n.path), { method: 'PUT', body: { content: ta.value } }); dirty = false; saveB.disabled = true; saveB.textContent = 'Saved'; await load(true); } catch (e) { toast(e.message, true); } };
      ta.oninput = () => { dirty = true; saveB.disabled = false; saveB.textContent = 'Save'; };
      ta.onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); doSave(); } };
      saveB.onclick = doSave;
      const isMd = /\.(md|markdown)$/i.test(n.name);
      const tog = el('button', 'btn small', preview ? 'Edit' : 'Preview'); tog.type = 'button';
      const show = async () => {
        body.replaceChildren();
        if (preview && isMd) { const a = el('article', 'md'); a.innerHTML = await mdHtml(ta.value); body.append(a); } else body.append(ta);
        tog.textContent = preview ? 'Edit' : 'Preview';
      };
      tog.onclick = () => { preview = !preview; show(); };
      if (isMd) acts.append(tog);
      acts.append(saveB, dl, del); await show();
    } else if (/\.pdf$/i.test(n.name)) {
      const f = document.createElement('iframe'); f.title = n.name; f.src = window.sbView(brain, n.path); acts.append(dl, del); body.append(f);
      if (n.extracted) head.append(el('small', '', 'The AI reads the extracted text of this PDF'));
    } else if (IMG.test(n.name)) {
      const i = document.createElement('img'); i.alt = n.name; i.src = window.sbView(brain, n.path); acts.append(dl, del); body.append(i);
    } else {
      acts.append(dl, del);
      let txt = ''; if (n.extracted) { try { txt = (await api(furl(n.path + '.extracted.txt'))).content; } catch {} }
      if (txt) { head.append(el('small', '', 'Showing the text the AI reads from this file')); const pre = document.createElement('pre'); pre.textContent = txt.slice(0, 200000); body.append(pre); }
      else body.append(el('div', 'kn-empty', 'This file is stored in the Brain, but no text could be read from it, so the AI cannot use its content. Add a text or PDF version, or write the key points as a note.'));
    }
  }

  // a [[ID]] that points into the Brain opens it here
  window.sbOpenBrain = async (path) => { if (V.cur !== 'brain') V.show('brain'); sel = path; for (let p = parentOf(path); p.includes('/'); p = parentOf(p)) open.add(p); saveOpen(); await load(true); drawTree(); drawMain(); };

  // ---------- wiring ----------
  V.reg.brain = { open() { $('#app').classList.add('kn-on'); root.classList.remove('hidden'); load(); }, close() { $('#app').classList.remove('kn-on'); root.classList.add('hidden'); } };
  $('#actBrain').onclick = async () => { if (V.cur === 'brain') return; if (!(await guard())) return; V.show('brain'); };
  $k('knUpload').onclick = () => $k('knFiles').click();
  $k('knFiles').onchange = (e) => { const fs = [...e.target.files]; e.target.value = ''; upload(fs); };
  $k('knNote').onclick = newNote; $k('knFolder').onclick = newFolder;
  $k('knFilter').oninput = (e) => { filter = e.target.value; drawTree(); };
  for (const zone of [$k('knSide'), main]) {
    zone.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); $k('knDrop').classList.add('over'); } });
    zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) $k('knDrop').classList.remove('over'); });
    zone.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); $k('knDrop').classList.remove('over'); upload([...e.dataTransfer.files]); } });
  }
  $('#brainSelect').addEventListener('change', () => { T = []; sel = ''; dirty = false; if (V.cur === 'brain') setTimeout(() => load(), 200); });
  addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
})();

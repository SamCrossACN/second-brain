// Jira as a source: connection settings, board list and pulling (see lib/jira.js). Loaded after app.js.
(() => {
  const $j = (id) => document.getElementById(id);
  const root = $j('jira'), V = window.sbViews;
  let C = null, busy = false, autoFailed = false;
  const jurl = (s = '') => `/api/brains/${enc(brain)}/jira${s}`;
  const ago = (ms) => { if (!ms) return 'never pulled'; const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'pulled just now' : m < 60 ? `pulled ${m} min ago` : m < 1440 ? `pulled ${Math.round(m / 60)} h ago` : `pulled ${Math.round(m / 1440)} days ago`; };
  const log = (t) => { const b = $j('jiraLog'); b.classList.remove('hidden'); b.append(document.createTextNode(t + '\n')); b.scrollTop = b.scrollHeight; };
  const helpText = () => ($j('jiraType').value === 'dc'
    ? 'In Jira: your profile → Personal Access Tokens → Create token. It only needs to read.'
    : 'Create a token at id.atlassian.com → Security → Create and manage API tokens. Use the email address of your Atlassian account.');
  const form = () => ({ type: $j('jiraType').value, baseUrl: $j('jiraUrl').value.trim(), email: $j('jiraEmail').value.trim(), token: $j('jiraToken').value, relay: $j('jiraRelay').value.trim(), auto: Number($j('jiraAuto').value), days: Number($j('jiraDays').value) });
  function drawForm() {
    $j('jiraType').value = C.type; $j('jiraUrl').value = C.baseUrl; $j('jiraEmail').value = C.email; $j('jiraToken').value = '';
    $j('jiraToken').placeholder = C.hasToken ? 'Token saved. Type to replace it' : ($j('jiraType').value === 'dc' ? 'Personal access token' : 'API token');
    $j('jiraEmail').classList.toggle('hidden', C.type === 'dc'); $j('jiraHelp').textContent = helpText();
    $j('jiraAuto').value = String(C.auto); $j('jiraDays').value = String(C.days); $j('jiraWeb').classList.toggle('hidden', !C.web); $j('jiraRelay').classList.toggle('hidden', !C.web); $j('jiraRelay').value = C.relay || ''; $j('jiraRelayCmd').textContent = `node scripts/jira-relay.js ${C.baseUrl || 'https://yourcompany.atlassian.net'}`;
    drawBoards();
  }
  function drawBoards() {
    const box = $j('jiraBoards'); box.replaceChildren();
    if (!C.boards.length) box.append(el('div', 'muted', 'No boards yet. Find one below.'));
    for (const b of C.boards) {
      const st = C.status[b.id] || {}, row = el('div', 'jira-b');
      const name = el('div', 'nm', b.name || `Board ${b.id}`); name.append(el('br'), el('small', '', `${st.count ? st.count + ' tickets, ' : ''}${ago(st.lastSync)}`));
      const mk = (label, fn, cls = '') => { const x = el('button', 'btn small ' + cls, label); x.type = 'button'; x.onclick = fn; return x; };
      row.append(name);
      if (st.count) row.append(mk('Open', () => { V.show('docs'); openFile(`${st.folder}/Board.md`).catch?.(() => {}); }));
      row.append(mk('Pull', () => pull(b.id)), mk('Remove', async () => { C.boards = C.boards.filter((x) => x.id !== b.id); await persist(); drawBoards(); }, 'ghost'));
      box.append(row);
    }
  }
  async function load() { C = await api(jurl()); drawForm(); }
  async function persist(extra = {}) { C = await api(jurl(), { method: 'PUT', body: { ...form(), boards: C.boards, ...extra } }); }

  async function find() {
    const q = $j('jiraFind').value.trim(), out = $j('jiraFound'); out.replaceChildren();
    if (!q) return;
    try {
      await persist();
      const id = (q.match(/(?:rapidView=|boards\/)(\d+)/) || q.match(/^(\d+)$/) || [])[1];
      const boards = id ? [{ id: Number(id), name: '', type: '', project: '' }] : (await api(jurl('/boards'), { method: 'POST', body: { q } })).boards;
      if (!boards.length) out.append(el('div', 'muted', 'No board with that name.'));
      for (const b of boards) {
        const row = el('div', 'jira-f'), have = C.boards.some((x) => x.id === b.id);
        row.append(el('span', 'nm', `${b.name || 'Board ' + b.id}${b.project ? ' · ' + b.project : ''}${b.type ? ' · ' + b.type : ''}`));
        const add = el('button', 'btn small', have ? 'Added' : 'Add'); add.type = 'button'; add.disabled = have;
        add.onclick = async () => { C.boards.push({ id: b.id, name: b.name, jql: '' }); await persist(); drawBoards(); add.textContent = 'Added'; add.disabled = true; };
        row.append(add); out.append(row);
      }
    } catch (e) { out.append(el('div', 'muted', e.message)); }
  }

  async function pull(boardId = 0, full = false, quiet = false) {
    if (busy) return; busy = true;
    $j('jiraPull').disabled = $j('jiraFull').disabled = true;
    if (!quiet) { $j('jiraLog').replaceChildren(); }
    let done = null;
    try {
      if (!quiet) await persist();
      await stream(jurl('/sync'), { boardId, full }, (e) => { if (e.type === 'stage' && !quiet) log(e.message); if (e.type === 'error' && !quiet) log('Error: ' + e.message); if (e.type === 'error' && quiet) { toast('Jira: ' + e.message + ' Automatic pulls are paused until you reload.', true); autoFailed = true; } if (e.type === 'done') done = e; });
      if (done && done.ok) {
        const r = done.results, w = r.reduce((n, x) => n + x.written, 0);
        if (!quiet) log(`Done. ${r.map((x) => `${x.board}: ${x.tickets} tickets, ${x.written} new or changed`).join('; ')}.`);
        else if (w) toast(`Jira: ${w} ticket${w === 1 ? '' : 's'} updated`);
        await refreshTree(); if (typeof reloadIfClean === 'function') await reloadIfClean();
      }
      if (!quiet) await load();
    } catch (e) { if (!quiet) log('Error: ' + e.message); else { toast('Jira: ' + e.message + ' Automatic pulls are paused until you reload.', true); autoFailed = true; } }
    finally { busy = false; $j('jiraPull').disabled = $j('jiraFull').disabled = false; }
  }

  // the page is drawn when the Jira tab opens (and again when the brain changes)
  async function open() { if (!brain) { $j('jiraBoards').replaceChildren(el('div', 'muted', 'Create or choose a brain first.')); return; } try { await load(); $j('jiraFound').replaceChildren(); $j('jiraTestMsg').textContent = ''; } catch (e) { toast(e.message, true); } }
  V.reg.jira = { open() { $('#app').classList.add('jira-on'); root.classList.remove('hidden'); open(); }, close() { $('#app').classList.remove('jira-on'); root.classList.add('hidden'); } };
  $('#actJira').onclick = () => V.show('jira');
  $('#brainSelect').addEventListener('change', () => { C = null; if (V.cur === 'jira') setTimeout(open, 200); });
  // settings are saved as soon as a field changes
  for (const id of ['jiraType', 'jiraUrl', 'jiraEmail', 'jiraToken', 'jiraRelay', 'jiraAuto', 'jiraDays']) $j(id).addEventListener('change', async () => { if (!C) return; try { await persist(); const t = $j('jiraToken'); if (t.value) { t.value = ''; t.placeholder = 'Token saved. Type to replace it'; } } catch (e) { toast(e.message, true); } });
  $j('jiraType').onchange = () => { C.type = $j('jiraType').value; $j('jiraEmail').classList.toggle('hidden', C.type === 'dc'); $j('jiraHelp').textContent = helpText(); };
  $j('jiraFindBtn').onclick = find;
  $j('jiraFind').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } };
  $j('jiraPull').onclick = () => pull(0, false);
  $j('jiraFull').onclick = () => pull(0, true);
  $j('jiraTest').onclick = async () => {
    const m = $j('jiraTestMsg'); m.textContent = 'Testing…';
    try { const r = await api(jurl('/test'), { method: 'POST', body: form() }); m.textContent = r.ok ? `Connected as ${r.user}` : r.message; } catch (e) { m.textContent = e.message; }
  };

  // ---------- automatic pulls while the app is open ----------
  async function tick() {
    if (busy || !brain || V.cur === 'jira') return;
    try {
      const s = await api(jurl());
      if (autoFailed || !s.auto || !s.boards.length || !s.hasToken) return;
      const last = Math.min(...s.boards.map((b) => (s.status[b.id] || {}).lastSync || 0));
      if (Date.now() - last >= s.auto * 60000) { await pull(0, false, true); }
    } catch {}
  }
  setTimeout(tick, 12000); setInterval(tick, 60000);
  if (window.sbRestoreView) setTimeout(window.sbRestoreView, 400);
})();

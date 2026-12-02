// The Jira tab: connection settings, boards, and what was pulled (HTML dashboard, tickets, activity). See lib/jira.js.
// Loaded after app.js and assistant.js (which provides the view switcher, window.sbViews).
(() => {
  const $j = (id) => document.getElementById(id);
  const root = $j('jira'), V = window.sbViews, main = $j('jiraMain');
  let C = null, busy = false, autoFailed = false, selId = Number(store.getItem('jiraBoard')) || 0, D = null, tab = store.getItem('jiraTab') || 'dashboard', pick = '', filt = { q: '', status: '', who: '' };
  const jurl = (s = '') => `/api/brains/${enc(brain)}/jira${s}`;
  const CATC = { new: '#8a94a6', indeterminate: '#3b6fd4', done: '#2e9d6b' };
  const ago = (ms) => { if (!ms) return 'never pulled'; const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'pulled just now' : m < 60 ? `pulled ${m} min ago` : m < 1440 ? `pulled ${Math.round(m / 60)} h ago` : `pulled ${Math.round(m / 1440)} days ago`; };
  const when = (ms) => { if (!ms) return ''; const d = Math.round((Date.now() - ms) / 86400000); return d < 1 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
  const log = (t) => { const b = $j('jiraLog'); b.classList.remove('hidden'); b.append(document.createTextNode(t + '\n')); b.scrollTop = b.scrollHeight; };
  const renderMd = async (md) => { try { return (await api('/api/render', { method: 'POST', body: { markdown: md } })).html; } catch { return '<pre>' + md.replace(/</g, '&lt;') + '</pre>'; } };
  const helpText = () => ($j('jiraType').value === 'dc'
    ? 'In Jira: your profile → Personal Access Tokens → Create token. It only needs to read.'
    : 'Create a token at id.atlassian.com → Security → Create and manage API tokens. Use the email address of your Atlassian account.');
  const form = () => ({ type: $j('jiraType').value, baseUrl: $j('jiraUrl').value.trim(), email: $j('jiraEmail').value.trim(), token: $j('jiraToken').value, relay: $j('jiraRelay').value.trim(), auto: Number($j('jiraAuto').value), days: Number($j('jiraDays').value) });

  // ---------- settings and boards (left column) ----------
  function drawForm() {
    $j('jiraType').value = C.type; $j('jiraUrl').value = C.baseUrl; $j('jiraEmail').value = C.email; $j('jiraToken').value = '';
    $j('jiraToken').placeholder = C.hasToken ? 'Token saved. Type to replace it' : ($j('jiraType').value === 'dc' ? 'Personal access token' : 'API token');
    $j('jiraEmail').classList.toggle('hidden', C.type === 'dc'); $j('jiraHelp').textContent = helpText();
    $j('jiraAuto').value = String(C.auto); $j('jiraDays').value = String(C.days);
    $j('jiraWeb').classList.toggle('hidden', !C.web); $j('jiraRelay').classList.toggle('hidden', !C.web); $j('jiraRelay').value = C.relay || '';
    $j('jiraRelayCmd').textContent = `node scripts/jira-relay.js ${C.baseUrl || 'https://yourcompany.atlassian.net'}`;
    if (!C.baseUrl || !C.hasToken) $j('jiraConn').open = true; // not connected yet: show the connection fields
    drawBoards();
  }
  function drawBoards() {
    const box = $j('jiraBoards'); box.replaceChildren();
    if (!C.boards.length) box.append(el('div', 'muted', C.baseUrl && C.hasToken ? 'No boards yet. Find one below.' : 'Enter your connection under "Connection and options", then find a board.'));
    for (const b of C.boards) {
      const st = C.status[b.id] || {}, row = el('div', 'jira-b' + (b.id === selId ? ' on' : ''));
      const name = el('div', 'nm', b.name || `Board ${b.id}`); name.append(el('br'), el('small', '', `${st.count ? st.count + ' tickets, ' : ''}${ago(st.lastSync)}`));
      const mk = (label, fn, cls = '') => { const x = el('button', 'btn small ' + cls, label); x.type = 'button'; x.onclick = (e) => { e.stopPropagation(); fn(); }; return x; };
      row.onclick = () => select(b.id);
      row.append(name, mk('Pull', () => pull(b.id)), mk('Remove', async () => { C.boards = C.boards.filter((x) => x.id !== b.id); if (selId === b.id) { selId = 0; D = null; } await persist(); drawBoards(); drawMain(); }, 'ghost'));
      box.append(row);
    }
  }
  async function load() { C = await api(jurl()); if (!C.boards.some((b) => b.id === selId)) selId = C.boards.length ? C.boards[0].id : 0; drawForm(); await drawMain(); }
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
        add.onclick = async () => { C.boards.push({ id: b.id, name: b.name, jql: '' }); selId = selId || b.id; await persist(); drawBoards(); add.textContent = 'Added'; add.disabled = true; };
        row.append(add); out.append(row);
      }
    } catch (e) { out.append(el('div', 'muted', e.message)); }
  }

  // ---------- what was pulled (right side) ----------
  async function select(id) { selId = id; store.setItem('jiraBoard', String(id)); pick = ''; filt = { q: '', status: '', who: '' }; drawBoards(); await drawMain(); }
  async function drawMain() {
    main.replaceChildren(); D = null;
    const b = C && C.boards.find((x) => x.id === selId);
    if (!b) { main.append(el('div', 'jm-empty', C && C.boards.length ? 'Choose a board on the left.' : 'Connect to Jira, find a board and pull it. Its dashboard, tickets and activity appear here.')); return; }
    try { D = await api(jurl(`/board?id=${b.id}`)); } catch (e) { main.append(el('div', 'jm-empty', e.message)); return; }
    const head = el('div', 'jm-head'), t = el('div'); t.append(el('h3', '', D.name), el('small', '', D.tickets.length ? `${D.tickets.length} tickets · ${ago(D.lastSync)}` : 'Not pulled yet'));
    const tabs = el('div', 'as-tabs');
    for (const [id, label] of [['dashboard', 'Dashboard'], ['tickets', 'Tickets'], ['activity', 'Activity']]) { const x = el('button', 'as-tab' + (tab === id ? ' on' : ''), label); x.type = 'button'; x.onclick = () => { tab = id; store.setItem('jiraTab', id); drawMain(); }; tabs.append(x); }
    const pl = el('button', 'btn small primary', 'Pull this board'); pl.type = 'button'; pl.onclick = () => pull(b.id);
    head.append(t, tabs, el('span', 'spacer'), pl); main.append(head);
    const body = el('div', 'jm-body'); main.append(body);
    if (!D.tickets.length) { body.append(el('div', 'jm-empty', 'Nothing has been pulled for this board yet. Press "Pull this board".')); return; }
    if (tab === 'dashboard') drawDashboard(body); else if (tab === 'tickets') drawTickets(body); else drawActivity(body);
  }
  function drawDashboard(body) {
    if (!D.hasDashboard) { body.append(el('div', 'jm-empty', 'The dashboard is built when the board is pulled. Press "Pull this board".')); return; }
    const f = document.createElement('iframe'); f.className = 'jm-frame'; f.title = 'Jira dashboard';
    f.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox'); // a static page: no scripts, no access to the app
    f.src = window.sbView(brain, `${D.folder}/Dashboard.html`, D.lastSync);
    body.append(f);
  }
  async function drawActivity(body) {
    const d = el('article', 'md jm-doc'); body.append(d);
    try { const { content } = await api(`/api/brains/${enc(brain)}/file?path=${enc(D.folder + '/Activity.md')}`); d.innerHTML = await renderMd(content); } catch (e) { d.textContent = e.message; }
  }
  function drawTickets(body) {
    const wrap = el('div', 'jm-tk'), list = el('div', 'jm-list'), detail = el('div', 'jm-detail');
    const f = el('div', 'jm-filter'), q = document.createElement('input'); q.placeholder = 'Filter tickets'; q.value = filt.q;
    const opts = (vals, all) => { const s = document.createElement('select'); s.append(new Option(all, '')); for (const v of vals) s.add(new Option(v, v)); return s; };
    const st = opts([...new Set(D.tickets.map((t) => t.status))].sort(), 'Any status'), who = opts([...new Set(D.tickets.map((t) => t.assignee || 'Unassigned'))].sort(), 'Anyone');
    st.value = filt.status; who.value = filt.who;
    const rows = el('div', 'jm-rows');
    const draw = () => {
      filt = { q: q.value, status: st.value, who: who.value };
      const needle = q.value.toLowerCase();
      const items = D.tickets.filter((t) => (!needle || (t.key + ' ' + t.summary).toLowerCase().includes(needle)) && (!st.value || t.status === st.value) && (!who.value || (t.assignee || 'Unassigned') === who.value)).sort((a, c) => c.updated - a.updated);
      rows.replaceChildren();
      if (!items.length) rows.append(el('div', 'jm-empty', 'No tickets match.'));
      for (const t of items.slice(0, 500)) {
        const r = el('div', 'jm-row' + (t.key === pick ? ' on' : '')), m = el('div', 'm');
        const dot = el('span', 'jm-dot'); dot.style.background = CATC[t.cat] || '#b08a2e';
        m.append(dot, el('span', '', t.status), el('span', '', '· ' + (t.assignee || 'Unassigned')), el('span', '', '· ' + when(t.updated)));
        r.append(el('span', 'k', t.key), el('span', 's', t.summary), m);
        r.onclick = () => { pick = t.key; draw(); show(t); };
        rows.append(r);
      }
    };
    const show = async (t) => {
      detail.replaceChildren(el('div', 'muted', 'Loading…'));
      try {
        const { content } = await api(`/api/brains/${enc(brain)}/file?path=${enc(D.folder + '/' + t.key + '.md')}`);
        const article = el('article', 'md'); article.innerHTML = await renderMd(content);
        const open = el('a', '', 'Open in Jira'); open.href = t.url; open.target = '_blank'; open.rel = 'noopener'; open.className = 'btn small'; open.style.marginBottom = '12px'; open.style.display = 'inline-block';
        detail.replaceChildren(open, article);
      } catch (e) { detail.replaceChildren(el('div', 'muted', e.message)); }
    };
    for (const x of [q, st, who]) x.addEventListener(x === q ? 'input' : 'change', draw);
    f.append(q, st, who); list.append(f, rows); wrap.append(list, detail); body.append(wrap);
    draw();
    const t0 = D.tickets.find((t) => t.key === pick); if (t0) show(t0); else detail.append(el('div', 'jm-empty', 'Choose a ticket to read it.'));
  }

  // ---------- pulling ----------
  async function pull(boardId = 0, full = false, quiet = false) {
    if (busy) return; busy = true;
    $j('jiraPull').disabled = $j('jiraFull').disabled = true; $j('jiraStatus').textContent = 'Pulling…';
    if (!quiet) $j('jiraLog').replaceChildren();
    let done = null;
    try {
      if (!quiet) await persist();
      await stream(jurl('/sync'), { boardId, full }, (e) => { if (e.type === 'stage' && !quiet) log(e.message); if (e.type === 'error' && !quiet) log('Error: ' + e.message); if (e.type === 'error' && quiet) { toast('Jira: ' + e.message + ' Automatic pulls are paused until you reload.', true); autoFailed = true; } if (e.type === 'done') done = e; });
      if (done && done.ok) {
        const r = done.results, w = r.reduce((n, x) => n + x.written, 0);
        if (!quiet) log(`Done. ${r.map((x) => `${x.board}: ${x.tickets} tickets, ${x.written} new or changed`).join('; ')}.`);
        else if (w) toast(`Jira: ${w} ticket${w === 1 ? '' : 's'} updated`);
      }
      if (V.cur === 'jira') await load(); else if (done && done.ok) C = null;
    } catch (e) { if (!quiet) log('Error: ' + e.message); else { toast('Jira: ' + e.message + ' Automatic pulls are paused until you reload.', true); autoFailed = true; } }
    finally { busy = false; $j('jiraPull').disabled = $j('jiraFull').disabled = false; $j('jiraStatus').textContent = ''; }
  }

  async function open() { if (!brain) { main.replaceChildren(el('div', 'jm-empty', 'Create or choose a brain first.')); return; } try { await load(); $j('jiraFound').replaceChildren(); $j('jiraTestMsg').textContent = ''; } catch (e) { toast(e.message, true); } }
  V.reg.jira = { open() { $('#app').classList.add('jira-on'); root.classList.remove('hidden'); open(); }, close() { $('#app').classList.remove('jira-on'); root.classList.add('hidden'); } };
  $('#actJira').onclick = () => V.show('jira');
  $('#brainSelect').addEventListener('change', () => { C = null; D = null; selId = 0; if (V.cur === 'jira') setTimeout(open, 200); });
  // settings are saved as soon as a field changes
  for (const id of ['jiraType', 'jiraUrl', 'jiraEmail', 'jiraToken', 'jiraRelay', 'jiraAuto', 'jiraDays']) $j(id).addEventListener('change', async () => { if (!C) return; try { await persist(); const t = $j('jiraToken'); if (t.value) { t.value = ''; t.placeholder = 'Token saved. Type to replace it'; } } catch (e) { toast(e.message, true); } });
  $j('jiraType').addEventListener('change', () => { $j('jiraEmail').classList.toggle('hidden', $j('jiraType').value === 'dc'); $j('jiraHelp').textContent = helpText(); });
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
      if (Date.now() - last >= s.auto * 60000) await pull(0, false, true);
    } catch {}
  }
  setTimeout(tick, 12000); setInterval(tick, 60000);
  if (window.sbRestoreView) setTimeout(window.sbRestoreView, 400);
})();

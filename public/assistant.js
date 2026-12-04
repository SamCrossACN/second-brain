// The Assistant section: recurring meetings (agenda -> talking points, transcript -> notes), a task list, and a daily report.
// Loaded after app.js and tree.js, so it can use their helpers (api, stream, el, icon, toast, openFile, refreshTree ...).
(() => {
  const root = $('#assistant');
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const TABS = [['meetings', 'Meetings'], ['planner', 'Planner'], ['tasks', 'Tasks'], ['report', 'Daily report']];
  let S = null, tab = store.getItem('asTab') || 'meetings', loadedBrain = '', sel = null, editing = null, busy = false, saveTimer = null;

  // ---------- dates ----------
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const todayStr = () => ymd(new Date());
  const pretty = (s, long) => parse(s).toLocaleDateString(undefined, long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' });
  const clock = (t) => { const [h, m] = t.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
  const monday = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  const weeksBetween = (a, b) => Math.round((monday(b) - monday(a)) / 6048e5);
  function occurs(series, dateStr) {
    const d = parse(dateStr);
    if (!series.days.includes(d.getDay())) return false;
    const every = series.every || 1; if (every === 1) return true;
    const w = weeksBetween(series.start ? parse(series.start) : new Date(), d);
    return ((w % every) + every) % every === 0;
  }
  function upcoming(from = -7, to = 14) {
    const t = todayStr(), out = [];
    for (let i = from; i <= to; i++) { const date = addDays(t, i); for (const s of S.series) if (occurs(s, date)) out.push({ s, date }); }
    return out.sort((a, b) => (a.date + a.s.time).localeCompare(b.date + b.s.time));
  }

  // ---------- state ----------
  const url = (sub = '') => `/api/brains/${enc(brain)}/assistant${sub}`;
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(async () => { try { await api(url(), { method: 'PUT', body: S }); } /* keep the objects the page is showing: replacing S would orphan the open rows */ catch (e) { toast('Could not save: ' + e.message, true); } }, 300); }
  async function load() {
    if (!brain) { S = null; return; }
    S = await api(url()); loadedBrain = brain;
  }
  const uid = (p) => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

  // ---------- small ui helpers ----------
  const h = (tag, cls, text) => el(tag, cls, text);
  const btn = (label, fn, cls = '', title = '') => { const b = h('button', 'btn small ' + cls, label); b.type = 'button'; if (title) b.title = title; b.onclick = fn; return b; };
  const field = (label, input, hint) => { const w = h('label', 'as-f'); w.append(h('span', 'as-fl', label), input); if (hint) w.append(h('small', 'muted', hint)); return w; };
  const input = (value, ph, type = 'text') => { const i = document.createElement('input'); i.type = type; i.value = value || ''; i.placeholder = ph || ''; i.autocomplete = 'off'; i.spellcheck = false; return i; };
  const area = (value, ph, rows = 5) => { const t = document.createElement('textarea'); t.value = value || ''; t.placeholder = ph || ''; t.rows = rows; return t; };
  const logBox = () => { const l = h('div', 'as-log hidden'); l.add = (t) => { l.classList.remove('hidden'); l.append(document.createTextNode(t + '\n')); l.scrollTop = l.scrollHeight; }; return l; };
  async function renderMd(md) { try { return (await api('/api/render', { method: 'POST', body: { markdown: md } })).html; } catch { return '<pre>' + md.replace(/</g, '&lt;') + '</pre>'; } }
  async function readFile(p) { return (await api(`/api/brains/${enc(brain)}/file?path=${enc(p)}`)).content; }
  function runEvents(log) {
    return (e) => {
      if (e.type === 'stage') log.add(e.message);
      else if (e.type === 'tool') log.add('  ' + e.name + ' ' + ((e.input && (e.input.file_path || e.input.pattern)) || '').split('/').slice(-3).join('/'));
      else if (e.type === 'error' || (e.type === 'result' && e.isError)) log.add('✖ ' + (e.message || e.text || 'The AI reported an error'));
    };
  }
  async function copyRich(html, plain) {
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([plain], { type: 'text/plain' }) })]); return true; } catch {}
    const d = h('div'); d.innerHTML = html; d.style.cssText = 'position:fixed;left:-9999px;top:0'; document.body.append(d);
    const r = document.createRange(); r.selectNodeContents(d); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    let ok = false; try { ok = document.execCommand('copy'); } catch {} s.removeAllRanges(); d.remove(); return ok;
  }
  const emailHtml = (inner) => `<div style="font-family:Calibri,Segoe UI,Arial,sans-serif;font-size:11pt;line-height:1.45;color:#222">${inner}</div>`;

  // ---------- shell ----------
  function shell() {
    root.replaceChildren();
    const head = h('div', 'as-head');
    head.append(h('h2', '', 'Assistant'));
    const tabs = h('div', 'as-tabs', '');
    for (const [id, label] of TABS) { const b = h('button', 'as-tab' + (tab === id ? ' on' : ''), label); b.type = 'button'; b.onclick = () => { tab = id; store.setItem('asTab', id); sel = null; editing = null; draw(); }; tabs.append(b); }
    head.append(tabs, h('span', 'spacer'));
    const me = h('button', 'btn small ghost', S && S.profile.name ? 'You: ' + S.profile.name : 'Set your name'); me.type = 'button'; me.title = 'The assistant writes talking points and reports as you';
    me.onclick = async () => {
      const name = await ask({ title: 'Your name', help: 'Used to write talking points and daily reports as you, and to pick out your action items.', value: S.profile.name, ok: 'Save' });
      if (name == null) return; S.profile.name = name;
      const role = await ask({ title: 'Your role', help: 'Optional, e.g. "Delivery lead". Press Save with it empty to skip.', value: S.profile.role, ok: 'Save' });
      S.profile.role = role || ''; save(); me.textContent = 'You: ' + S.profile.name;
    };
    head.append(me);
    const body = h('div', 'as-body'); body.id = 'asBody';
    root.append(head, body);
    return body;
  }
  async function draw() {
    if (!brain) { root.replaceChildren(h('div', 'as-empty', 'Create or choose a brain first.')); return; }
    if (!S || loadedBrain !== brain) { try { await load(); } catch (e) { root.replaceChildren(h('div', 'as-empty', e.message)); return; } }
    const body = shell();
    ({ meetings: drawMeetings, planner: drawPlanner, tasks: drawTasks, report: drawReport })[tab](body);
  }
  // The activity bar switches between views (Documents, Assistant, Jira). Each view registers how to open and close itself.
  const V = window.sbViews = window.sbViews || { cur: 'docs', reg: {}, show(name) {
    if (!V.reg[name] || V.cur === name) return;
    const prev = V.reg[V.cur]; if (prev && prev.close) prev.close();
    V.cur = name; const next = V.reg[name]; if (next.open) next.open();
    for (const k of Object.keys(V.reg)) { const b = document.getElementById('act' + k[0].toUpperCase() + k.slice(1)); if (b) b.classList.toggle('on', k === name); }
    store.setItem('view', name);
  } };
  V.reg.docs = { open() { if (typeof refreshTree === 'function') refreshTree(); }, close() {} };
  V.reg.asst = { open() { $('#app').classList.add('asst-on'); root.classList.remove('hidden'); $('#actAsst').classList.remove('badge'); draw(); }, close() { $('#app').classList.remove('asst-on'); root.classList.add('hidden'); } };
  const setOpen = (on) => V.show(on ? 'asst' : 'docs'); // used by links inside the Assistant that jump to a file
  $('#actDocs').onclick = () => V.show('docs');
  $('#actAsst').onclick = () => V.show('asst');
  $('#brainSelect').addEventListener('change', () => { S = null; sel = null; editing = null; if (!root.classList.contains('hidden')) setTimeout(draw, 200); });
  // Jira (jira.js) registers after this file, so the saved view is restored from there
  window.sbRestoreView = () => { const v = store.getItem('view') || (store.getItem('asOpen') === '1' ? 'asst' : 'docs'); if (v !== 'docs') V.show(v); };

  // =====================================================================================
  // Meetings
  // =====================================================================================
  function drawMeetings(body) {
    const wrap = h('div', 'as-cols'), left = h('div', 'as-col as-list'), right = h('div', 'as-col as-detail');
    wrap.append(left, right); body.append(wrap);

    const t = todayStr(), items = upcoming();
    left.append(h('div', 'as-h', 'Meetings'));
    if (!S.series.length) left.append(h('div', 'as-none', 'Add a recurring meeting with its day, time and agenda. The assistant will prepare your talking points and turn transcripts into notes.'));
    const days = new Map();
    for (const it of items) { if (!days.has(it.date)) days.set(it.date, []); days.get(it.date).push(it); }
    for (const [date, list] of days) {
      const g = h('div', 'as-day'), label = date === t ? 'Today' : date === addDays(t, 1) ? 'Tomorrow' : date === addDays(t, -1) ? 'Yesterday' : pretty(date);
      g.append(h('div', 'as-dayh' + (date === t ? ' today' : date < t ? ' past' : ''), label + (label === pretty(date) ? '' : ' · ' + pretty(date))));
      for (const it of list) {
        const on = sel && sel.seriesId === it.s.id && sel.date === it.date;
        const row = h('button', 'as-occ' + (on ? ' on' : ''), ''); row.type = 'button';
        row.append(h('span', 'tm', clock(it.s.time)), h('span', 'nm', it.s.name));
        row.onclick = () => { sel = { seriesId: it.s.id, date: it.date }; editing = null; draw(); };
        g.append(row);
      }
      left.append(g);
    }
    const mh = h('div', 'as-h row', ''); mh.append(h('span', '', 'Recurring meetings'), h('span', 'spacer'), btn('+ Add', () => { editing = { new: true, s: { id: uid('m'), name: '', days: [1], time: '09:00', duration: 30, every: 1, start: t, attendees: '', agenda: '', instructions: '' } }; sel = null; draw(); }, 'primary'));
    left.append(mh);
    for (const s of S.series) {
      const r = h('div', 'as-ser');
      r.append(h('div', 'nm', s.name), h('div', 'mu', `${s.days.map((d) => DAY_NAMES[d]).join(', ') || 'No day'} · ${clock(s.time)}${s.every > 1 ? ` · every ${s.every} weeks` : ''}`));
      const a = h('div', 'as-ra'); a.append(btn('Edit', () => { editing = { s: JSON.parse(JSON.stringify(s)) }; sel = null; draw(); }, 'ghost'),
        btn('Delete', async () => { if (!(await confirmBox({ title: `Delete ${s.name}?`, text: 'This removes the recurring meeting from the Assistant. Notes and files already in your Meetings folder are kept.' }))) return; S.series = S.series.filter((x) => x.id !== s.id); if (sel && sel.seriesId === s.id) sel = null; save(); draw(); }, 'ghost danger'));
      r.append(a); left.append(r);
    }
    left.append(h('div', 'as-sep'));
    left.append(btn('One-off meeting? Upload a transcript…', () => $('#meetBtn').click(), 'ghost'));

    if (editing) drawSeriesForm(right);
    else if (sel && S.series.find((s) => s.id === sel.seriesId)) drawOccurrence(right);
    else right.append(h('div', 'as-none big', S.series.length ? 'Choose a meeting on the left to prepare talking points before it, or to upload the transcript or recording after it.' : 'Add your first recurring meeting to get started.'));
  }

  function drawSeriesForm(right) {
    const { s } = editing;
    right.append(h('div', 'as-h', editing.new ? 'New recurring meeting' : 'Edit meeting'));
    const name = input(s.name, 'e.g. Weekly project sync'), time = input(s.time, '', 'time'), dur = input(s.duration || '', 'minutes', 'number');
    const days = h('div', 'as-days');
    DAY_NAMES.forEach((n, i) => { const b = h('button', 'as-dow' + (s.days.includes(i) ? ' on' : ''), n); b.type = 'button'; b.onclick = () => { s.days = s.days.includes(i) ? s.days.filter((x) => x !== i) : [...s.days, i]; b.classList.toggle('on'); }; days.append(b); });
    const every = document.createElement('select'); for (const [v, l] of [[1, 'Every week'], [2, 'Every 2 weeks'], [4, 'Every 4 weeks']]) { const o = h('option', '', l); o.value = v; every.append(o); } every.value = s.every || 1;
    const start = input(s.start, '', 'date');
    const who = area(s.attendees, 'Names of the people who usually attend', 2), agenda = area(s.agenda, 'The standing agenda, one item per line. Add anything specific for the next meeting too.', 9);
    const ins = area(s.instructions, 'e.g. One section per attendee. Start with a 3-line summary. Put decisions I need at the top. Keep each point to one line. Use a table for the risks.', 5);
    right.append(field('Name', name), field('Days', days));
    const row = h('div', 'as-row2'); row.append(field('Time', time), field('Length (minutes)', dur), field('Repeats', every), field('Counting from', start, 'Matters for fortnightly or 4-weekly meetings')); right.append(row);
    right.append(field('Attendees', who), field('Agenda', agenda, 'The assistant turns this into talking points, using your notes and the last meetings.'), field('How I want the talking points structured', ins, 'Optional. Your instructions replace the default layout for this meeting. Leave empty to use the standard one.'));
    const acts = h('div', 'as-acts');
    acts.append(btn('Cancel', () => { editing = null; draw(); }), h('span', 'spacer'), btn('Save meeting', () => {
      if (!name.value.trim()) return toast('Give the meeting a name', true);
      if (!s.days.length) return toast('Choose at least one day', true);
      Object.assign(s, { name: name.value.trim(), time: time.value || '09:00', duration: Number(dur.value) || 0, every: Number(every.value), start: start.value || todayStr(), attendees: who.value, agenda: agenda.value, instructions: ins.value });
      const i = S.series.findIndex((x) => x.id === s.id); if (i >= 0) S.series[i] = s; else S.series.push(s);
      editing = null; save(); draw();
    }, 'primary'));
    right.append(acts);
  }

  async function drawOccurrence(right) {
    const s = S.series.find((x) => x.id === sel.seriesId), date = sel.date;
    right.append(h('div', 'as-title', s.name), h('div', 'as-sub', `${pretty(date, true)} · ${clock(s.time)}${s.duration ? ' · ' + s.duration + ' min' : ''}`));
    if (s.attendees) right.append(h('div', 'as-sub', 'With ' + s.attendees));
    const holder = h('div', 'as-occbody'); right.append(holder);
    let occ = { exists: false, files: [], notes: null, talking: null };
    try { occ = await api(url(`/occurrence?seriesId=${enc(s.id)}&date=${enc(date)}`)); } catch (e) { holder.append(h('div', 'as-none', e.message)); return; }
    if (!sel || sel.seriesId !== s.id || sel.date !== date) return; // user moved on while loading

    // ---- before: talking points ----
    const before = h('div', 'as-card');
    before.append(h('div', 'as-h', 'Before the meeting: talking points'));
    if (s.instructions && s.instructions.trim()) before.append(h('div', 'as-sub', 'Using your own structure for these talking points. Edit the meeting to change it.'));
    if (!s.agenda.trim()) before.append(h('div', 'as-warn', 'This meeting has no agenda yet. The assistant will work from earlier meetings and your notes. Edit the meeting to add one for better results.'));
    const out = h('div', 'as-md hidden'), tlog = logBox();
    const show = async (p) => { out.classList.remove('hidden'); out.innerHTML = await renderMd(await readFile(p)); };
    const bar = h('div', 'as-acts');
    const gen = btn(occ.talking ? 'Regenerate talking points' : 'Prepare talking points', async () => {
      if (busy) return; busy = true; gen.disabled = true; pauseAuto(true); tlog.textContent = ''; tlog.add('The assistant is reading your notes and earlier meetings…');
      let done = null;
      try { await stream(url('/talking-points'), { seriesId: s.id, date }, (e) => { runEvents(tlog)(e); if (e.type === 'done') done = e; }); } catch (e) { tlog.add('✖ ' + e.message); }
      busy = false; gen.disabled = false; pauseAuto(false);
      if (done && done.ok && done.path) { tlog.add('✔ Saved to ' + done.path); await show(done.path); occ.talking = done.path; gen.textContent = 'Regenerate talking points'; addOpen(); await refreshTree(); }
      else if (done) tlog.add('⚠ No talking points were produced.');
    }, 'primary');
    bar.append(gen);
    const addOpen = () => { bar.querySelector('.open-tp')?.remove(); if (occ.talking) { const o = btn('Open file', () => { setOpen(false); openFile(occ.talking); }); o.classList.add('open-tp'); bar.append(o); const c = btn('Copy', async () => { const md = await readFile(occ.talking); const html = await renderMd(md); toast((await copyRich(emailHtml(html), md)) ? 'Copied' : 'Could not copy', false); }); c.classList.add('open-tp'); bar.append(c); } };
    addOpen(); before.append(bar, tlog, out);
    if (occ.talking) show(occ.talking).catch(() => {});
    holder.append(before);

    // ---- after: transcript / recording -> notes ----
    const after = h('div', 'as-card');
    after.append(h('div', 'as-h', 'After the meeting: notes'));
    const st = h('div', 'as-sub', occ.notes ? 'Meeting notes are ready.' : occ.files.filter((f) => f !== 'Talking points.md').length ? 'Files uploaded, no notes yet.' : 'Upload the transcript and/or recording and the assistant will write the meeting notes.');
    after.append(st);
    const files = occ.files.filter((f) => f !== 'Talking points.md' && f !== `${occ.label}.md`);
    if (files.length) { const fl = h('div', 'as-files'); for (const f of files) fl.append(h('span', '', f)); after.append(fl); }
    let staged = [];
    const stagedBox = h('div', 'as-files');
    const drawStagedList = () => { stagedBox.replaceChildren(); staged.forEach((f, i) => { const sp = h('span', 'new', f.name); const x = h('button', '', '✕'); x.type = 'button'; x.onclick = () => { staged.splice(i, 1); drawStagedList(); }; sp.append(x); stagedBox.append(sp); }); };
    const picker = document.createElement('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true; picker.onchange = () => { staged.push(...picker.files); picker.value = ''; drawStagedList(); };
    const dz = h('div', 'as-drop'); dz.append(h('span', '', 'Drop transcript or recording files here, or '), btn('Choose files…', () => picker.click()), picker);
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); }); dz.addEventListener('dragleave', () => dz.classList.remove('over'));
    dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('over'); staged.push(...e.dataTransfer.files); drawStagedList(); });
    const upd = document.createElement('input'); upd.type = 'checkbox'; const updL = h('label', 'check'); updL.append(upd, h('span', '', 'Also record decisions and actions in my project notes'));
    const alog = logBox(), acts = h('div', 'as-acts');
    const go = btn(occ.notes ? 'Upload and update notes' : 'Upload and write notes', async () => {
      if (busy) return;
      if (!staged.length && !files.length) return toast('Add a transcript or recording first', true);
      busy = true; go.disabled = true; pauseAuto(true); alog.textContent = '';
      let folder = occ.folder, wrote = false;
      try {
        ({ folder } = await api(url('/occurrence'), { method: 'POST', body: { seriesId: s.id, date } }));
        for (const f of staged) {
          alog.add(`Uploading ${f.name} (${fmt(f.size)})…` + (/\.(m4a|mp3|wav|aac|flac|caf|aiff?|mp4|mov|m4v|avi|mkv|webm)$/i.test(f.name) ? ' then transcribing, this can take a few minutes' : ''));
          const r = await fetch(`/api/brains/${enc(brain)}/meetings/file?folder=${enc(folder)}&name=${enc(f.name)}`, { method: 'PUT', body: f });
          if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(`${f.name}: ${j.error || r.statusText}`); }
        }
        staged = []; drawStagedList();
        alog.add('The assistant is reading the meeting and writing the notes…');
        const instructions = `This is the "${s.name}" meeting on ${date}.${s.agenda.trim() ? `\nThe agenda was:\n${s.agenda.trim()}\nOrganise the discussion points under the agenda items where they fit.` : ''}${s.attendees ? `\nUsual attendees: ${s.attendees}.` : ''}\nIf "Talking points.md" is in the folder it is the user's own preparation before the meeting, not a record of what was said: use it only to understand the agenda and never present it as discussed.`;
        await stream(`/api/brains/${enc(brain)}/meetings/notes`, { folder, instructions, updateNotes: upd.checked }, (e) => { runEvents(alog)(e); if (e.type === 'tool' && (e.name === 'Write' || e.name === 'Edit')) wrote = true; });
        alog.add('✔ Done.');
      } catch (e) { alog.add('✖ ' + e.message); }
      busy = false; go.disabled = false; pauseAuto(false);
      await refreshTree(); if (wrote) await reloadIfClean(); if (sel && sel.seriesId === s.id && sel.date === date) draw();
    }, 'primary');
    acts.append(go);
    if (occ.notes) {
      acts.append(btn('Open notes', () => { setOpen(false); openFile(occ.notes); }));
      acts.append(btn('Add action items to my tasks', () => extract(occ.folder, after), '', 'Reads the notes and lists the action items so you can pick which become tasks'));
    }
    after.append(dz, stagedBox, updL, acts, alog);
    holder.append(after);
  }

  // action items from a meeting -> tasks
  async function extract(folder, host) {
    if (busy) return; busy = true;
    host.querySelector('.as-pick')?.remove();
    const pick = h('div', 'as-pick'); pick.append(h('div', 'as-sub', 'Reading the meeting for action items…')); host.append(pick);
    pauseAuto(true);
    let items = [];
    try { items = (await api(url('/extract-tasks'), { method: 'POST', body: { folder } })).items; } catch (e) { pick.replaceChildren(h('div', 'as-warn', e.message)); busy = false; pauseAuto(false); return; }
    busy = false; pauseAuto(false);
    pick.replaceChildren();
    if (!items.length) { pick.append(h('div', 'as-sub', 'No action items were found in this meeting.')); return; }
    pick.append(h('div', 'as-sub', 'Choose the action items to add to your tasks:'));
    const boxes = items.map((it) => {
      const l = h('label', 'check as-item'), c = document.createElement('input'); c.type = 'checkbox'; c.checked = !!it.mine;
      l.append(c, h('span', '', `${it.title}${it.owner ? ` — ${it.owner}` : ''}${it.due ? ` (due ${pretty(it.due)})` : ''}`)); pick.append(l); return c;
    });
    pick.append(btn('Add selected to tasks', () => {
      let n = 0; items.forEach((it, i) => { if (boxes[i].checked) { S.tasks.unshift({ id: uid('t'), title: it.title, notes: it.owner && !it.mine ? 'Owner: ' + it.owner : '', due: it.due, priority: it.priority, status: 'todo', created: new Date().toISOString(), doneAt: '', source: folder }); n++; } });
      if (n) { save(); toast(`${n} task${n === 1 ? '' : 's'} added`); } pick.remove();
    }, 'primary'));
  }

  // =====================================================================================
  // Tasks
  // =====================================================================================
  let showDone = false, openTask = null;
  function drawTasks(body) {
    const wrap = h('div', 'as-single'); body.append(wrap);
    const add = h('form', 'as-add'), title = input('', 'Add a task and press Enter'), due = input('', '', 'date'), pr = document.createElement('select');
    for (const [v, l] of [['normal', 'Normal'], ['high', 'High priority'], ['low', 'Low']]) { const o = h('option', '', l); o.value = v; pr.append(o); }
    due.title = 'Due date (optional)';
    const go = h('button', 'btn primary small', 'Add'); go.type = 'submit'; add.append(title, due, pr, go);
    add.onsubmit = (e) => { e.preventDefault(); const t = title.value.trim(); if (!t) return; S.tasks.unshift({ id: uid('t'), title: t, notes: '', due: due.value, priority: pr.value, status: 'todo', created: new Date().toISOString(), doneAt: '', source: '' }); title.value = ''; due.value = ''; pr.value = 'normal'; save(); draw(); setTimeout(() => $('#asBody .as-add input')?.focus(), 30); };
    wrap.append(add);

    const t = todayStr(), open = S.tasks.filter((x) => x.status !== 'done'), done = S.tasks.filter((x) => x.status === 'done');
    const rank = { high: 0, normal: 1, low: 2 };
    const byDue = (a, b) => (a.due || '9999').localeCompare(b.due || '9999') || rank[a.priority] - rank[b.priority];
    const groups = [['Overdue', open.filter((x) => x.due && x.due < t), 'bad'], ['Today', open.filter((x) => x.due === t)], ['Next 7 days', open.filter((x) => x.due > t && x.due <= addDays(t, 7))], ['Later', open.filter((x) => x.due > addDays(t, 7))], ['No date', open.filter((x) => !x.due)]];
    if (!open.length) wrap.append(h('div', 'as-none', 'Nothing to do. Add a task above, or pull action items out of a meeting.'));
    for (const [label, list, cls] of groups) {
      if (!list.length) continue;
      wrap.append(h('div', 'as-h ' + (cls || ''), `${label} · ${list.length}`));
      for (const task of list.sort(byDue)) wrap.append(taskRow(task));
    }
    if (done.length) {
      const dh = h('button', 'as-h as-toggle', `${showDone ? '▾' : '▸'} Completed · ${done.length}`); dh.type = 'button'; dh.onclick = () => { showDone = !showDone; draw(); }; wrap.append(dh);
      if (showDone) { for (const task of done.sort((a, b) => b.doneAt.localeCompare(a.doneAt)).slice(0, 100)) wrap.append(taskRow(task)); wrap.append(btn('Clear completed', async () => { if (await confirmBox({ title: 'Clear completed tasks?', text: 'They are removed from the list.', ok: 'Clear' })) { S.tasks = S.tasks.filter((x) => x.status !== 'done'); save(); draw(); } }, 'ghost')); }
    }
  }
  function taskRow(task) {
    const t = todayStr(), row = h('div', 'as-task' + (task.status === 'done' ? ' done' : '') + (task.priority === 'high' ? ' hi' : ''));
    const c = document.createElement('input'); c.type = 'checkbox'; c.checked = task.status === 'done';
    c.onchange = () => { task.status = c.checked ? 'done' : 'todo'; task.doneAt = c.checked ? new Date().toISOString() : ''; save(); draw(); };
    const main = h('div', 'mn'); main.append(h('span', 'tt', task.title));
    const meta = h('div', 'mt');
    if (task.due) meta.append(h('span', 'chip' + (task.status !== 'done' && task.due < t ? ' bad' : task.due === t ? ' today' : ''), (task.due === t ? 'Today' : pretty(task.due))));
    if (task.priority === 'high') meta.append(h('span', 'chip hi', 'High'));
    if (task.notes) meta.append(h('span', 'nt', task.notes));
    if (task.source) { const s = h('button', 'chip src', task.source.replace(/^(Assistant\/)?Meetings\//, '')); s.type = 'button'; s.title = 'Open this meeting'; s.onclick = () => { const label = task.source.split('/').pop(); setOpen(false); openFile(`${task.source}/${label}.md`).catch?.(() => {}); }; meta.append(s); }
    if (meta.childNodes.length) main.append(meta);
    const acts = h('div', 'as-ra'); acts.append(btn('Edit', () => { openTask = openTask === task.id ? null : task.id; draw(); }, 'ghost'), btn('✕', async () => { S.tasks = S.tasks.filter((x) => x.id !== task.id); save(); draw(); }, 'ghost danger', 'Delete task'));
    row.append(c, main, acts);
    if (openTask === task.id) {
      const ed = h('div', 'as-edit'), ti = input(task.title), du = input(task.due, '', 'date'), no = area(task.notes, 'Notes', 2), pr = document.createElement('select');
      for (const [v, l] of [['normal', 'Normal'], ['high', 'High priority'], ['low', 'Low']]) { const o = h('option', '', l); o.value = v; pr.append(o); } pr.value = task.priority;
      const r2 = h('div', 'as-row2'); r2.append(field('Due', du), field('Priority', pr));
      ed.append(field('Task', ti), r2, field('Notes', no), btn('Save', () => { Object.assign(task, { title: ti.value.trim() || task.title, due: du.value, priority: pr.value, notes: no.value }); openTask = null; save(); draw(); }, 'primary'));
      const wrap = h('div', 'as-taskwrap'); wrap.append(row, ed); return wrap;
    }
    return row;
  }

  // =====================================================================================
  // Planner: goals for a week or a sprint, their progress, and the Jira tickets behind them. The talking points use all of it.
  // =====================================================================================
  let plMode = store.getItem('plMode') === 'sprint' ? 'sprint' : 'week', plWeek = null, plSprint = store.getItem('plSprint') || '', plNewSprint = false;
  const STATUS = [['todo', 'Not started'], ['doing', 'In progress'], ['blocked', 'Blocked'], ['done', 'Done']];
  const CATCOL = { new: '#8a94a6', indeterminate: '#3b6fd4', done: '#2e9d6b' };
  const mondayStr = (d) => ymd(monday(typeof d === 'string' ? parse(d) : d));
  const range = (a, b) => { const x = parse(a), y = parse(b), o = { day: 'numeric', month: 'short' }; return `${x.toLocaleDateString(undefined, o)} – ${y.toLocaleDateString(undefined, { ...o, year: 'numeric' })}`; };
  const tkDone = (t) => !!(t && (t.done || t.cat === 'done'));
  // progress of a goal: its own number, or the share of linked tickets that are done when "follow tickets" is on
  const goalPct = (g, live) => { const ts = g.jira.map((k) => live[k]).filter(Boolean); if (g.auto && ts.length) return Math.round((ts.filter(tkDone).length / ts.length) * 100); return g.status === 'done' ? 100 : g.progress; };
  const newGoal = (title) => ({ id: uid('g'), title, notes: '', status: 'todo', progress: 0, auto: false, jira: [] });

  async function drawPlanner(body) {
    const P = S.planner || (S.planner = { weeks: {}, sprints: [] });
    if (!plWeek) plWeek = mondayStr(new Date());
    const wrap = h('div', 'as-single'); body.append(wrap);
    // which list of goals are we editing?
    let goals, period, title;
    if (plMode === 'week') {
      goals = P.weeks[plWeek] || (P.weeks[plWeek] = []);
      title = `Week of ${range(plWeek, addDays(plWeek, 6))}`; period = { start: plWeek, end: addDays(plWeek, 6) };
    } else {
      const sorted = [...P.sprints].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
      const today = todayStr();
      let sp = P.sprints.find((x) => x.id === plSprint) || sorted.find((x) => x.start <= today && today <= x.end) || sorted[0];
      if (sp) { plSprint = sp.id; goals = sp.goals; title = sp.name; period = { start: sp.start, end: sp.end }; } else goals = null;
    }
    const top = h('div', 'as-pl-top');
    const modes = h('div', 'as-tabs');
    for (const [id, label] of [['week', 'Week'], ['sprint', 'Sprint']]) { const b = h('button', 'as-tab' + (plMode === id ? ' on' : ''), label); b.type = 'button'; b.onclick = () => { plMode = id; store.setItem('plMode', id); draw(); }; modes.append(b); }
    top.append(modes);
    if (plMode === 'week') {
      const nav = h('div', 'as-pl-nav');
      nav.append(btn('‹', () => { plWeek = addDays(plWeek, -7); draw(); }, 'ghost', 'Previous week'), h('strong', '', title), btn('›', () => { plWeek = addDays(plWeek, 7); draw(); }, 'ghost', 'Next week'));
      if (plWeek !== mondayStr(new Date())) nav.append(btn('This week', () => { plWeek = mondayStr(new Date()); draw(); }, 'ghost'));
      top.append(nav);
    } else {
      const sel = document.createElement('select');
      for (const sp of [...P.sprints].sort((a, b) => (b.start || '').localeCompare(a.start || ''))) { const o = h('option', '', `${sp.name}${sp.start ? ' (' + range(sp.start, sp.end || sp.start) + ')' : ''}`); o.value = sp.id; sel.append(o); }
      sel.value = plSprint; sel.onchange = () => { plSprint = sel.value; store.setItem('plSprint', plSprint); draw(); };
      top.append(sel, btn('New sprint', () => { plNewSprint = !plNewSprint; draw(); }, plNewSprint ? '' : 'primary'));
    }
    wrap.append(top);

    // new sprint form
    if (plMode === 'sprint' && (plNewSprint || !P.sprints.length)) {
      const card = h('div', 'as-card'), last = [...P.sprints].sort((a, b) => (b.end || '').localeCompare(a.end || ''))[0];
      const start = last && last.end ? mondayStr(addDays(last.end, 1)) : mondayStr(new Date());
      const name = input(`Sprint ${P.sprints.length + 1}`), a = input(start, '', 'date'), b = input(addDays(start, 13), '', 'date');
      const row = h('div', 'as-row2'); row.append(field('Name', name), field('Starts', a), field('Ends', b));
      card.append(h('div', 'as-h', 'New sprint'), row, btn('Create sprint', () => {
        if (!a.value || !b.value || b.value < a.value) { toast('Check the start and end dates', true); return; }
        const sp = { id: uid('s'), name: name.value.trim() || 'Sprint', start: a.value, end: b.value, goals: [] };
        // carry the previous sprint's unfinished goals forward so nothing is lost between sprints
        P.sprints.push(sp); plSprint = sp.id; plNewSprint = false; store.setItem('plSprint', sp.id); save(); draw();
      }, 'primary'));
      wrap.append(card);
      if (!goals) return;
    }
    if (!goals) return;

    // sprint name and dates are editable in place
    if (plMode === 'sprint') {
      const sp = P.sprints.find((x) => x.id === plSprint), row = h('div', 'as-row2 as-pl-sp');
      const n = input(sp.name), a = input(sp.start, '', 'date'), b = input(sp.end, '', 'date');
      for (const [i, k] of [[n, 'name'], [a, 'start'], [b, 'end']]) i.onchange = () => { if (k === 'name') sp.name = i.value.trim() || sp.name; else if (i.value) sp[k] = i.value; save(); if (k !== 'name') draw(); };
      row.append(field('Sprint', n), field('Starts', a), field('Ends', b), btn('Delete sprint', async () => { if (!(await confirmBox({ title: `Delete ${sp.name}?`, text: 'Its goals are deleted too.' }))) return; P.sprints = P.sprints.filter((x) => x.id !== sp.id); plSprint = ''; save(); draw(); }, 'ghost danger'));
      wrap.append(row);
    }

    // live Jira status of every linked ticket (one request), and whether Jira is connected at all
    let live = {}, jiraOn = false;
    const keys = [...new Set(goals.flatMap((g) => g.jira))];
    try { const r = await api(url('/tickets' + (keys.length ? '?keys=' + enc(keys.join(',')) : '?q='))); jiraOn = r.connected; if (keys.length) live = r.tickets; } catch {}
    if (!jiraOn && keys.length) { try { jiraOn = (await api(url('/tickets?q='))).connected; } catch {} }

    const overall = h('div', 'as-pl-sum'), bar = h('div', 'as-bar'), fill = h('i'); bar.append(fill);
    const summarize = () => {
      const pcts = goals.map((g) => goalPct(g, live)), avg = pcts.length ? Math.round(pcts.reduce((x, y) => x + y, 0) / pcts.length) : 0;
      fill.style.width = avg + '%';
      overall.replaceChildren(h('span', '', goals.length ? `${goals.filter((g) => g.status === 'done' || goalPct(g, live) === 100).length} of ${goals.length} goals done · ${avg}% overall` : 'No goals yet.'), bar);
      if (period && period.start && period.end && goals.length) { const t = todayStr(); if (t >= period.start && t <= period.end) { const len = (parse(period.end) - parse(period.start)) / 864e5 + 1, at = (parse(t) - parse(period.start)) / 864e5 + 1; overall.append(h('small', 'muted', `Day ${Math.round(at)} of ${Math.round(len)} (${Math.round((at / len) * 100)}% of the time)`)); } }
    };
    wrap.append(overall);

    const list = h('div', 'as-pl-goals'); wrap.append(list);
    const add = h('form', 'as-add'), gt = input('', `Add a goal for ${plMode === 'week' ? 'this week' : 'this sprint'} and press Enter`), go = h('button', 'btn primary small', 'Add'); go.type = 'submit'; add.style.display = 'flex'; add.style.gap = '8px'; add.append(gt, go);
    add.onsubmit = (e) => { e.preventDefault(); const t = gt.value.trim(); if (!t) return; goals.push(newGoal(t)); save(); draw(); };
    wrap.insertBefore(add, list);
    if (!goals.length) {
      const prev = plMode === 'week' ? (P.weeks[addDays(plWeek, -7)] || []) : (() => { const s = [...P.sprints].filter((x) => x.id !== plSprint && x.end < (period.start || '9999')).sort((a, b) => b.end.localeCompare(a.end))[0]; return s ? s.goals : []; })();
      const open = prev.filter((g) => g.status !== 'done' && goalPct(g, {}) < 100);
      list.append(h('div', 'as-none', `Nothing planned yet. Add the goals you want to reach ${plMode === 'week' ? 'this week' : 'in this sprint'}, update their progress as you go, and link them to Jira tickets. The meeting talking points use them as context.`));
      if (open.length) list.append(btn(`Carry over ${open.length} unfinished goal${open.length === 1 ? '' : 's'} from the ${plMode === 'week' ? 'week' : 'sprint'} before`, () => { for (const g of open) goals.push({ ...newGoal(g.title), notes: g.notes, jira: [...g.jira], auto: g.auto, progress: 0 }); save(); draw(); }));
    }
    for (const g of goals) list.append(goalCard(g, goals, live, jiraOn, summarize));
    summarize();
  }

  function goalCard(g, goals, live, jiraOn, summarize) {
    const card = h('div', 'as-goal ' + g.status), head = h('div', 'as-goal-h');
    const title = input(g.title); title.className = 'as-goal-t';
    title.onchange = () => { g.title = title.value.trim() || g.title; save(); };
    const st = document.createElement('select'); st.className = 'as-goal-s';
    for (const [v, l] of STATUS) { const o = h('option', '', l); o.value = v; st.append(o); } st.value = g.status;
    const pct = h('span', 'as-goal-p'), range = document.createElement('input'); range.type = 'range'; range.min = 0; range.max = 100; range.step = 5; range.className = 'as-goal-r';
    const paint = () => { const p = goalPct(g, live); pct.textContent = p + '%'; range.value = p; range.disabled = g.auto && g.jira.some((k) => live[k]); card.className = 'as-goal ' + g.status; card.style.setProperty('--p', p + '%'); };
    st.onchange = () => { g.status = st.value; if (g.status === 'done') g.progress = 100; else if (g.status === 'todo' && !g.progress) g.progress = 0; else if (g.status === 'doing' && g.progress === 0) g.progress = 10; paint(); save(); summarize(); };
    range.oninput = () => { g.progress = Number(range.value); if (g.progress === 100) { g.status = 'done'; st.value = 'done'; } else if (g.progress > 0 && g.status === 'todo') { g.status = 'doing'; st.value = 'doing'; } else if (g.status === 'done' && g.progress < 100) { g.status = 'doing'; st.value = 'doing'; } paint(); save(); summarize(); };
    const del = btn('✕', async () => { if (!(await confirmBox({ title: 'Delete this goal?', text: g.title }))) return; goals.splice(goals.indexOf(g), 1); save(); draw(); }, 'ghost', 'Delete goal');
    head.append(title, st, del);
    const prog = h('div', 'as-goal-pr'); prog.append(range, pct);
    const notes = area(g.notes, 'Notes: what "done" looks like, blockers, who is involved', 2); notes.className = 'as-goal-n'; notes.onchange = () => { g.notes = notes.value; save(); };
    card.append(head, prog, notes);

    // linked Jira tickets
    const jr = h('div', 'as-goal-j');
    const chips = h('div', 'as-chips');
    const drawChips = () => {
      chips.replaceChildren();
      for (const k of g.jira) {
        const t = live[k], c = h('span', 'as-tk'); const dot = h('i'); dot.style.background = t ? CATCOL[t.cat] || '#b08a2e' : '#c9ced6';
        c.title = t ? `${k}: ${t.summary}\n${t.status}${t.assignee ? ' · ' + t.assignee : ''}` : `${k} is not on a board that has been pulled`;
        c.append(dot, h('b', '', k), h('span', '', t ? t.status : 'not pulled'));
        const x = h('button', '', '✕'); x.type = 'button'; x.title = 'Unlink'; x.onclick = () => { g.jira = g.jira.filter((y) => y !== k); save(); draw(); };
        c.append(x); chips.append(c);
      }
    };
    drawChips(); jr.append(chips);
    if (jiraOn) {
      const linkBtn = btn('Link Jira ticket', () => {
        linkBtn.classList.add('hidden'); const box = h('div', 'as-pick'), q = input('', 'Search by key, summary or person'), res = h('div', 'as-pick-r'); box.append(q, res);
        let timer = null;
        const search = async () => {
          try {
            const r = (await api(url('/tickets?q=' + enc(q.value)))).tickets; res.replaceChildren();
            if (!r.length) res.append(h('div', 'as-none', 'No tickets found. Pull the board on the Jira tab first.'));
            for (const t of r) { if (g.jira.includes(t.key)) continue; const b = h('button', 'as-pick-i', ''); b.type = 'button'; const dot = h('i'); dot.style.background = CATCOL[t.cat] || '#b08a2e'; b.append(dot, h('b', '', t.key), h('span', '', t.summary), h('small', '', t.status)); b.onclick = () => { g.jira.push(t.key); live[t.key] = t; save(); draw(); }; res.append(b); }
          } catch (e) { res.replaceChildren(h('div', 'as-warn', e.message)); }
        };
        q.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 200); };
        box.append(btn('Cancel', () => { box.remove(); linkBtn.classList.remove('hidden'); }, 'ghost'));
        jr.append(box); q.focus(); search();
      });
      jr.append(linkBtn);
      if (g.jira.length) {
        const l = h('label', 'check as-goal-a'), c = document.createElement('input'); c.type = 'checkbox'; c.checked = g.auto;
        const have = g.jira.map((k) => live[k]).filter(Boolean);
        l.append(c, h('span', '', `Follow the tickets: progress is the share that are done (${have.filter(tkDone).length} of ${have.length})`));
        c.onchange = () => { g.auto = c.checked; paint(); save(); summarize(); }; jr.append(l);
      }
    } else if (!g.jira.length) jr.append(h('small', 'muted', 'Connect Jira (Jira tab) and pull a board to link tickets to this goal.'));
    card.append(jr); paint();
    return card;
  }

  // =====================================================================================
  // Daily report
  // =====================================================================================
  let reportOut = null;
  async function drawReport(body) {
    const wrap = h('div', 'as-cols'), left = h('div', 'as-col as-list'), right = h('div', 'as-col as-detail'); wrap.append(left, right); body.append(wrap);
    left.append(h('div', 'as-h', 'Daily report'));
    left.append(h('div', 'as-sub', 'Writes today\'s report from your meetings, notes, documents, Jira activity and tasks, ready to send to your stakeholders.'));
    const instr = area(S.report.instructions, 'Anything to always do, e.g. "Keep it to five bullets. Put risks first. Australian spelling."', 4);
    // standing instructions are saved as you type; the schedule below is saved the same way and is never overwritten here
    instr.onchange = () => { S.report.instructions = instr.value; save(); };
    left.append(field('Instructions', instr, 'Kept for next time.'));
    left.append(scheduleCard());
    const rlog = logBox(), go = btn('Write today\'s report', async () => {
      if (busy) return; busy = true; go.disabled = true; pauseAuto(true); rlog.textContent = '';
      S.report.instructions = instr.value; save();
      reportOut = null; right.replaceChildren(); rlog.add('The assistant is reading the day\'s meetings, notes, documents and Jira activity…');
      let done = null;
      try { await stream(url('/daily-report'), { date: todayStr(), instructions: instr.value }, (e) => { runEvents(rlog)(e); if (e.type === 'done') done = e; }); } catch (e) { rlog.add('✖ ' + e.message); }
      busy = false; go.disabled = false; pauseAuto(false);
      if (done && done.ok && done.path) { reportOut = done.path; await refreshTree(); }
      draw();
    }, 'primary');
    left.append(h('div', 'as-acts'), go, rlog);
    if (busy) rlog.add('A report is being written…');

    // right: the finished report, then earlier reports
    if (reportOut) await showReport(right, reportOut, true);
    else {
      let prior = [];
      try { prior = (await api(`/api/brains/${enc(brain)}/assistant/reports`)).reports.map((r) => r.name); } catch {}
      right.append(h('div', 'as-h', 'Earlier reports'));
      if (!prior.length) right.append(h('div', 'as-none big', 'Your reports will appear here. Write your first one.'));
      for (const n of prior.slice(0, 30)) { const b = h('button', 'as-occ', ''); b.type = 'button'; b.append(h('span', 'nm', n.replace(/^Daily Report /, ''))); b.onclick = async () => { reportOut = `Assistant/Reports/${n}/${n}.md`; draw(); }; right.append(b); }
    }
  }
  async function showReport(right, p, fresh) {
    let md = ''; try { md = await readFile(p); } catch (e) { right.append(h('div', 'as-warn', 'Could not open ' + p)); return; }
    const html = await renderMd(md);
    const bar = h('div', 'as-acts');
    bar.append(btn('Copy for email', async () => toast((await copyRich(emailHtml(html), md)) ? 'Copied. Paste into your email.' : 'Could not copy', false), 'primary'),
      btn('Copy Markdown', async () => { try { await navigator.clipboard.writeText(md); toast('Markdown copied'); } catch { toast('Could not copy', true); } }),
      btn('Edit file', () => { setOpen(false); openFile(p); }), h('span', 'spacer'), btn('Close', () => { reportOut = null; draw(); }, 'ghost'));
    right.append(h('div', 'as-sub', fresh ? '✔ Saved to ' + p : p), bar);
    const view = h('div', 'as-md as-paper'); view.innerHTML = html; right.append(view);
  }

  // ---------- scheduled daily report ----------
  // While the app is open (any section, any brain) a timer checks each brain's schedule. At the set time on a chosen day the report for
  // that day is written automatically. If the app was closed at that time, it is written when you next open the app that day.
  function scheduleCard() {
    const sc = S.report.schedule, card = h('div', 'as-card as-sched');
    const on = document.createElement('input'); on.type = 'checkbox'; on.checked = sc.enabled;
    const head = h('label', 'check'); head.append(on, h('span', '', 'Write the report automatically'));
    const time = input(sc.time, '', 'time'); time.disabled = !sc.enabled;
    const days = h('div', 'as-days');
    DAY_NAMES.forEach((n, i) => { const b = h('button', 'as-dow' + (sc.days.includes(i) ? ' on' : ''), n); b.type = 'button'; b.onclick = () => { sc.days = sc.days.includes(i) ? sc.days.filter((x) => x !== i) : [...sc.days, i].sort(); b.classList.toggle('on'); changed(); }; days.append(b); });
    const note = h('div', 'as-sub');
    const text = () => {
      if (!sc.enabled) return 'Off. Turn it on to have the report written for you at a set time.';
      const last = sc.lastRun ? ` Last run: ${pretty(sc.lastRun)}${sc.lastStatus ? ' (' + sc.lastStatus + ')' : ''}.` : '';
      return `Runs at ${clock(sc.time)} on ${sc.days.length ? sc.days.map((d) => DAY_NAMES[d]).join(', ') : 'no days'} for this brain, using your instructions above. It only runs while Second Brain is open; if it was closed at that time the report is written when you next open it that day.${last}`;
    };
    note.textContent = text();
    const changed = () => {
      sc.enabled = on.checked; sc.time = time.value || '16:30'; time.disabled = !sc.enabled;
      // switching it on (or moving the time) after today's time has passed starts from tomorrow instead of firing straight away
      const now = new Date(), today = ymd(now);
      if (sc.enabled && sc.days.includes(now.getDay()) && `${pad(now.getHours())}:${pad(now.getMinutes())}` >= sc.time && sc.lastRun !== today) { sc.lastRun = today; sc.lastStatus = 'starts next scheduled day'; }
      note.textContent = text(); save(); sched.cache.set(brain, JSON.parse(JSON.stringify(sc))); };
    on.onchange = changed; time.onchange = changed;
    card.append(h('div', 'as-h', 'Schedule'), head, field('Time', time), field('On', days), note);
    return card;
  }
  const sched = { cache: new Map(), fetched: 0, running: false };
  async function refreshSchedules() {
    sched.fetched = Date.now();
    let names = []; try { names = (await api('/api/brains')).brains; } catch { return; }
    sched.cache.clear();
    for (const n of names) { try { const st = await api(`/api/brains/${enc(n)}/assistant`); sched.cache.set(n, st.report.schedule); } catch {} }
    if (S && loadedBrain === brain) sched.cache.set(brain, S.report.schedule);
  }
  async function runScheduled(name, today) {
    sched.running = true;
    const here = name === brain;
    let st; try { st = await api(`/api/brains/${enc(name)}/assistant`); } catch { sched.running = false; return; }
    let done = null, err = '';
    if (here) pauseAuto(true);
    try { await stream(`/api/brains/${enc(name)}/assistant/daily-report`, { date: today, instructions: st.report.instructions }, (e) => { if (e.type === 'done') done = e; else if (e.type === 'error') err = e.message; }); }
    catch (e) { err = e.message; }
    if (here) pauseAuto(false);
    const ok = !!(done && done.ok && done.path);
    st.report.schedule.lastRun = today; st.report.schedule.lastStatus = ok ? 'written automatically' : 'failed: ' + (err || 'no report was produced').slice(0, 120);
    try { await api(`/api/brains/${enc(name)}/assistant`, { method: 'PUT', body: st }); } catch {}
    sched.cache.set(name, st.report.schedule);
    if (here && S && loadedBrain === name) { S.report.schedule = st.report.schedule; if (ok) reportOut = done.path; await refreshTree(); }
    sched.running = false;
    if (ok) { toast(`Daily report for ${name} is ready (${pretty(today)})`); $('#actAsst').classList.add('badge'); }
    else toast(`Scheduled daily report for ${name} failed: ${err || 'no report was produced'}`, true);
    if (!root.classList.contains('hidden') && tab === 'report') draw();
  }
  async function tick() {
    if (sched.running || busy) return;
    try {
      if (Date.now() - sched.fetched > 300000) await refreshSchedules();
      const now = new Date(), today = ymd(now), hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      for (const [name, sc] of sched.cache) {
        if (!sc || !sc.enabled || sc.lastRun === today || !sc.days.includes(now.getDay()) || hm < sc.time) continue;
        await runScheduled(name, today); break;
      }
    } catch {}
  }
  setTimeout(tick, 8000); setInterval(tick, 30000);

  window.sbAssistant = { open: () => setOpen(true) };
})();

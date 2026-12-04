// Jira as a source for the brain. Pulls the tickets of one or more boards (status, assignee, description, comments and the
// full change history) into the brain's own Jira/<Board>/ folder (next to Documents/ and Assistant/, so nothing lands in the
// Documents tab). The Jira tab shows it; the Assistant's talking points and daily report read it:
//   <KEY>.md        one page per ticket
//   Board.md        the board at a glance: counts by status and assignee, overdue, recent movement
//   Activity.md     what happened lately: status moves, assignments, new tickets, comments (newest first)
//   Dashboard.html  a self-contained HTML dashboard of the board, rebuilt on every pull
// Connection details (including the API token) live in the app's own config file, never inside the brain folder.
// Reading only: nothing is ever written back to Jira.
const fs = require('fs');
const path = require('path');
const B = require('./brains');

const ROOT_REL = 'Jira';
const STATE = '.jira-sync.json';
const DAY = 86400000;

const str = (v, n) => String(v == null ? '' : v).replace(/\u0000/g, '').slice(0, n);
const toBase = (u) => {
  let s = String(u || '').trim();
  if (s && !/^https?:\/\//i.test(s)) s = 'https://' + s;
  try { const x = new URL(s); let p = x.pathname.replace(/\/(secure|browse|projects|jira\/software|issues|plugins|rest)\b.*$/i, '').replace(/\/+$/, ''); return x.origin + p; } catch { return ''; }
};
const boardId = (v) => { const m = String(v == null ? '' : v).match(/(?:rapidView=|boards\/|^)(\d+)/); return m ? Number(m[1]) : 0; };

function clean(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    baseUrl: toBase(o.baseUrl),
    type: o.type === 'dc' ? 'dc' : 'cloud', // cloud: email + API token; dc: Jira Server / Data Center personal access token
    email: str(o.email, 200).trim(),
    token: str(o.token, 600).trim(),
    boards: (Array.isArray(o.boards) ? o.boards : []).slice(0, 20).map((b) => ({ id: boardId(b.id), name: str(b.name, 100).trim(), jql: str(b.jql, 1000).trim() })).filter((b) => b.id),
    relay: toBase(o.relay), // browser edition only: address of scripts/jira-relay.js
    auto: [0, 15, 30, 60, 120, 240].includes(Number(o.auto)) ? Number(o.auto) : 0, // minutes between automatic pulls while the app is open
    days: Math.max(1, Math.min(90, Number(o.days) || 14)), // how far back the Activity page goes
  };
}
const load = (brain) => clean((B.jiraConfig(brain) || {}));
const publicState = (brain) => {
  const c = load(brain), st = {};
  for (const b of c.boards) { const s = readState(brain, b); st[b.id] = { lastSync: s.lastSync || 0, count: Object.keys(s.tickets || {}).length, folder: folderOf(b) }; }
  return { baseUrl: c.baseUrl, relay: c.relay, type: c.type, email: c.email, hasToken: !!c.token, boards: c.boards, auto: c.auto, days: c.days, status: st, web: !!process.env.SB_WEB };
};
function save(brain, patch) {
  const cur = load(brain), p = patch && typeof patch === 'object' ? patch : {};
  const next = clean({ ...cur, ...p, token: typeof p.token === 'string' && p.token.trim() ? p.token : cur.token });
  B.setJiraConfig(brain, next);
  return publicState(brain);
}

// ---------- talking to Jira ----------
async function call(c, pathAndQuery, tries = 3) {
  if (!c.baseUrl) throw B.httpError(400, 'Enter your Jira address first, for example https://yourcompany.atlassian.net');
  if (!c.token) throw B.httpError(400, 'Enter your Jira API token first.');
  const auth = c.type === 'dc' ? 'Bearer ' + c.token : 'Basic ' + Buffer.from(c.email + ':' + c.token).toString('base64');
  let r;
  const via = process.env.SB_WEB && c.relay ? c.relay : c.baseUrl; // a browser cannot call Jira itself: it goes through the relay
  try { r = await fetch(via + pathAndQuery, { headers: { Authorization: auth, Accept: 'application/json' }, signal: AbortSignal.timeout(45000) }); }
  catch (e) {
    if (process.env.SB_WEB) throw B.httpError(502, c.relay ? `Could not reach the relay at ${c.relay}. Is "node scripts/jira-relay.js ${c.baseUrl}" still running?` : 'This browser could not call Jira directly (Jira does not allow web pages to). Start the relay on this computer (node scripts/jira-relay.js <your Jira address>) and enter its address as "Relay address".');
    throw B.httpError(502, `Could not reach ${c.baseUrl}: ${e.cause && e.cause.code ? e.cause.code : e.message}`);
  }
  if (r.status === 429 && tries > 1) { await new Promise((ok) => setTimeout(ok, Math.min(30, Number(r.headers.get('retry-after')) || 5) * 1000)); return call(c, pathAndQuery, tries - 1); }
  if (r.status === 401) throw B.httpError(401, c.type === 'dc' ? 'Jira did not accept that token. Check the personal access token.' : 'Jira did not accept that email and token. Check the email address and API token.');
  if (r.status === 403) throw B.httpError(403, 'Your Jira account is not allowed to see that (or the site asked for a captcha after failed sign-ins). Check the permissions on the board.');
  if (r.status === 404) throw B.httpError(404, 'Jira could not find that. Check the address and the board number.');
  if (!r.ok) { let m = ''; try { const j = await r.json(); m = (j.errorMessages || []).join(' ') || j.message || ''; } catch {} throw B.httpError(502, `Jira answered ${r.status}${m ? ': ' + m : ''}`); }
  return r.json();
}
const enc = encodeURIComponent;
async function test(brain, override) {
  const c = clean({ ...load(brain), ...(override || {}), token: (override && override.token) || load(brain).token });
  const me = await call(c, '/rest/api/2/myself');
  return { ok: true, user: me.displayName || me.name || me.emailAddress || 'connected' };
}
async function findBoards(brain, q) {
  const c = load(brain), out = [];
  for (let at = 0; at < 200; at += 50) {
    const r = await call(c, `/rest/agile/1.0/board?maxResults=50&startAt=${at}${q ? '&name=' + enc(q) : ''}`);
    out.push(...(r.values || []).map((b) => ({ id: b.id, name: b.name, type: b.type, project: b.location && b.location.projectName || '' })));
    if (r.isLast !== false || !(r.values || []).length) break;
  }
  return out;
}

// ---------- turning Jira data into notes ----------
const FIELDS = 'summary,status,assignee,reporter,priority,issuetype,labels,created,updated,description,comment,resolution,resolutiondate,duedate,parent,sprint,closedSprints,fixVersions,components';
const person = (u) => (u ? u.displayName || u.name || u.emailAddress || '' : '');
const cell = (v) => String(v == null || v === '' ? '–' : v).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const pad = (n) => String(n).padStart(2, '0');
const stamp = (v) => { const d = new Date(v); return isNaN(d) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayOf = (v) => stamp(v).slice(0, 10);
const safeName = (s) => B.cleanName(String(s || 'Board').replace(/[^\w .()&-]/g, ' ')) || 'Board';
const folderOf = (b) => `${ROOT_REL}/${safeName(b.name || 'Board ' + b.id)}`;

function eventsOf(issue) {
  const f = issue.fields || {}, key = issue.key, ev = [];
  ev.push({ t: new Date(f.created).getTime(), key, who: person(f.reporter), kind: 'created', text: `created the ticket "${str(f.summary, 160)}"` });
  for (const h of (issue.changelog && issue.changelog.histories) || []) {
    const t = new Date(h.created).getTime(), who = person(h.author);
    for (const it of h.items || []) {
      const field = it.field, from = it.fromString, to = it.toString;
      if (/^(status)$/i.test(field)) ev.push({ t, key, who, kind: 'status', from, to, text: `moved from ${from || '–'} to ${to || '–'}` });
      else if (/^assignee$/i.test(field)) ev.push({ t, key, who, kind: 'assignee', text: `assigned to ${to || 'nobody'}${from ? ` (was ${from})` : ''}` });
      else if (/^(priority|resolution|sprint|fix version|duedate|due date|labels|summary|issuetype|component|parent|epic link)$/i.test(field)) ev.push({ t, key, who, kind: 'field', text: `changed ${field}: ${from || '–'} → ${to || '–'}` });
    }
  }
  return ev;
}
const MAXEV = 400; // events kept per ticket in the sync state

function ticketPage(c, issue, comments, events) {
  const f = issue.fields || {}, url = `${c.baseUrl}/browse/${issue.key}`;
  const sprint = [].concat(f.sprint || [], f.closedSprints || []).map((s) => s.name).filter(Boolean).join(', ');
  const rows = [
    ['Status', f.status && f.status.name], ['Type', f.issuetype && f.issuetype.name], ['Priority', f.priority && f.priority.name],
    ['Assignee', person(f.assignee) || 'Unassigned'], ['Reporter', person(f.reporter)], ['Due', f.duedate], ['Resolution', f.resolution && f.resolution.name],
    ['Sprint', sprint], ['Epic / parent', f.parent && `${f.parent.key}: ${f.parent.fields && f.parent.fields.summary || ''}`],
    ['Labels', (f.labels || []).join(', ')], ['Components', (f.components || []).map((x) => x.name).join(', ')], ['Fix versions', (f.fixVersions || []).map((x) => x.name).join(', ')],
    ['Created', stamp(f.created)], ['Updated', stamp(f.updated)], ['Resolved', f.resolutiondate && stamp(f.resolutiondate)],
  ];
  const moves = events.filter((e) => e.kind === 'status').sort((a, b) => a.t - b.t);
  let out = `# ${issue.key}: ${f.summary || ''}\n\n> Source: Jira, [${issue.key}](${url}). This page is rewritten every time the board is pulled, so make changes in Jira, not here.\n\n| | |\n|---|---|\n${rows.map(([k, v]) => `| **${k}** | ${cell(v)} |`).join('\n')}\n\n## Description\n\n${(f.description || '').trim() || '_No description._'}\n`;
  out += `\n## Comments (${comments.length})\n\n${comments.length ? comments.map((m) => `**${person(m.author)}**, ${stamp(m.created)}${m.updated && m.updated !== m.created ? ' (edited)' : ''}\n\n${String(m.body || '').trim()}\n`).join('\n') : '_No comments._\n'}`;
  out += `\n## Status movement\n\n${moves.length ? moves.map((e) => `- ${stamp(e.t)}: ${e.from || '–'} → ${e.to || '–'} (${e.who || 'unknown'})`).join('\n') : '_No status changes yet._'}\n`;
  const rest = events.filter((e) => e.kind !== 'status').sort((a, b) => a.t - b.t);
  if (rest.length) out += `\n## Other changes\n\n${rest.map((e) => `- ${stamp(e.t)}: ${e.who || 'someone'} ${e.text}`).join('\n')}\n`;
  return out;
}

function boardPage(c, b, st) {
  const ts = Object.entries(st.tickets || {}).map(([key, t]) => ({ key, ...t })), now = Date.now(), today = dayOf(now);
  const done = (t) => t.done, open = ts.filter((t) => !done(t));
  const count = (arr, f) => { const m = new Map(); for (const t of arr) { const k = f(t) || '–'; m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b2) => b2[1] - a[1]); };
  const tbl = (head, rows) => `| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((r) => '| ' + r.map(cell).join(' | ') + ' |').join('\n')}`;
  const link = (t) => `${t.key}: ${t.summary}`;
  const overdue = open.filter((t) => t.due && t.due < today).sort((a, b2) => a.due.localeCompare(b2.due));
  const recent = ts.filter((t) => now - t.updated < 3 * DAY).sort((a, b2) => b2.updated - a.updated).slice(0, 25);
  return `# ${b.name || 'Board ' + b.id}: Jira board

> Source: Jira board ${b.id} on ${c.baseUrl}. Pulled ${stamp(st.lastSync)}. Rewritten every pull.

${ts.length} tickets in total, ${open.length} not done.

## By status

${tbl(['Status', 'Tickets'], count(ts, (t) => t.status))}

## Open work by assignee

${open.length ? tbl(['Assignee', 'Open tickets'], count(open, (t) => t.assignee || 'Unassigned')) : '_Nothing open._'}

## Overdue

${overdue.length ? overdue.map((t) => `- ${link(t)} (${t.status}, due ${t.due}, ${t.assignee || 'unassigned'})`).join('\n') : '_Nothing is overdue._'}

## Changed in the last 3 days

${recent.length ? recent.map((t) => `- ${link(t)}: ${t.status}, ${t.assignee || 'unassigned'} (updated ${stamp(t.updated)})`).join('\n') : '_No changes._'}

See Activity.md for the detail of what moved, and Dashboard.html for the charts.
`;
}

function activityPage(c, b, st, days) {
  const from = Date.now() - days * DAY, ev = [];
  for (const [key, list] of Object.entries(st.events || {})) for (const e of list) if (e.t >= from) ev.push({ ...e, key });
  ev.sort((a, b2) => b2.t - a.t);
  const sum = (key) => (st.tickets[key] || {}).summary || '';
  let out = `# ${b.name || 'Board ' + b.id}: Jira activity, last ${days} days\n\n> Source: Jira board ${b.id}. Pulled ${stamp(st.lastSync)}. Rewritten every pull.\n\n`;
  if (!ev.length) return out + '_Nothing happened in this period._\n';
  let day = '';
  for (const e of ev) {
    const d = dayOf(e.t); if (d !== day) { day = d; out += `\n## ${d}\n\n`; }
    out += `- ${stamp(e.t).slice(11)} **${e.key}** ${sum(e.key) ? '(' + sum(e.key) + ') ' : ''}${e.who || 'someone'} ${e.text}\n`;
  }
  return out;
}

// ---------- the HTML dashboard ----------
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const CAT = { new: ['To do', '#8a94a6'], indeterminate: ['In progress', '#3b6fd4'], done: ['Done', '#2e9d6b'], '': ['Other', '#b08a2e'] };
const catOf = (t) => (t.cat === 'new' || t.cat === 'indeterminate' || t.cat === 'done' ? t.cat : t.done ? 'done' : '');

function dashboardPage(c, b, st) {
  const ts = Object.entries(st.tickets || {}).map(([key, t]) => ({ key, ...t })), now = Date.now(), today = dayOf(now), week = now - 7 * DAY;
  const open = ts.filter((t) => !t.done), name = b.name || 'Board ' + b.id;
  const overdue = open.filter((t) => t.due && t.due < today).sort((x, y) => x.due.localeCompare(y.due));
  const unassigned = open.filter((t) => !t.assignee);
  const created7 = ts.filter((t) => t.created >= week).length, resolved7 = ts.filter((t) => t.resolved >= week).length, updated7 = ts.filter((t) => t.updated >= week).length;
  const link = (key) => `<a href="${esc(c.baseUrl)}/browse/${esc(key)}" target="_blank" rel="noopener">${esc(key)}</a>`;
  const days = (ms) => Math.max(0, Math.round((now - ms) / DAY));
  const tally = (arr, f) => { const m = new Map(); for (const t of arr) { const k = f(t) || '–'; m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((x, y) => y[1] - x[1]); };
  const bars = (rows, max) => { const m = max || Math.max(1, ...rows.map((r) => r.n)); return rows.map((r) => `<div class="br"><span class="bl" title="${esc(r.label)}">${esc(r.label)}</span><span class="bt"><i style="width:${Math.max(2, (r.n / m) * 100)}%;background:${r.color || 'var(--accent)'}"></i></span><b>${r.n}</b></div>`).join('') || '<p class="none">Nothing to show.</p>'; };

  // status: one stacked bar, grouped by status category
  const statuses = new Map();
  for (const t of ts) { const k = t.status || '–', e = statuses.get(k) || { n: 0, cat: catOf(t) }; e.n++; statuses.set(k, e); }
  const order = ['new', 'indeterminate', '', 'done'];
  const stList = [...statuses.entries()].sort((x, y) => order.indexOf(x[1].cat) - order.indexOf(y[1].cat) || y[1].n - x[1].n);
  const stBar = ts.length ? `<div class="stack">${stList.map(([k, e]) => `<i style="flex:${e.n};background:${CAT[e.cat][1]}" title="${esc(k)}: ${e.n}"></i>`).join('')}</div>
    <ul class="legend">${stList.map(([k, e]) => `<li><span class="dot" style="background:${CAT[e.cat][1]}"></span>${esc(k)} <b>${e.n}</b></li>`).join('')}</ul>` : '<p class="none">No tickets yet.</p>';

  // workload: open tickets per person, split by category
  const people = tally(open, (t) => t.assignee || 'Unassigned').slice(0, 12), pmax = Math.max(1, ...people.map((x) => x[1]));
  const work = people.map(([who]) => { const mine = open.filter((t) => (t.assignee || 'Unassigned') === who), n = mine.length;
    const seg = ['new', 'indeterminate', ''].map((k) => { const x = mine.filter((t) => catOf(t) === k).length; return x ? `<i style="width:${(x / pmax) * 100}%;background:${CAT[k][1]}" title="${CAT[k][0]}: ${x}"></i>` : ''; }).join('');
    return `<div class="br"><span class="bl" title="${esc(who)}">${esc(who)}</span><span class="bt">${seg}</span><b>${n}</b></div>`; }).join('') || '<p class="none">Nothing is open.</p>';

  // flow: tickets created and resolved in each of the last 8 weeks
  const weeks = []; for (let i = 7; i >= 0; i--) { const to = now - i * 7 * DAY, from = to - 7 * DAY; weeks.push({ to, c: ts.filter((t) => t.created > from && t.created <= to).length, r: ts.filter((t) => t.resolved > from && t.resolved <= to).length }); }
  const fmax = Math.max(1, ...weeks.flatMap((w) => [w.c, w.r])), W = 520, H = 170, bw = 18, gap = (W - 40) / weeks.length;
  const flow = `<svg viewBox="0 0 ${W} ${H + 30}" role="img" aria-label="Tickets created and resolved per week">${[0, 0.5, 1].map((f) => `<line x1="30" x2="${W}" y1="${H - f * (H - 14)}" y2="${H - f * (H - 14)}" class="grid"/><text x="26" y="${H - f * (H - 14) + 4}" class="axis" text-anchor="end">${Math.round(fmax * f)}</text>`).join('')}
    ${weeks.map((w, i) => { const x = 36 + i * gap, hc = (w.c / fmax) * (H - 14), hr = (w.r / fmax) * (H - 14);
      return `<rect x="${x}" y="${H - hc}" width="${bw}" height="${hc}" rx="2" fill="#3b6fd4"><title>${w.c} created</title></rect><rect x="${x + bw + 2}" y="${H - hr}" width="${bw}" height="${hr}" rx="2" fill="#2e9d6b"><title>${w.r} resolved</title></rect><text x="${x + bw}" y="${H + 16}" class="axis" text-anchor="middle">${esc(dayOf(w.to).slice(5))}</text>`; }).join('')}</svg>
    <ul class="legend"><li><span class="dot" style="background:#3b6fd4"></span>Created</li><li><span class="dot" style="background:#2e9d6b"></span>Resolved</li><li class="muted">Weeks ending on the date shown</li></ul>`;

  const table = (rows, head, none) => rows.length ? `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>` : `<p class="none">${none}</p>`;
  const sum = (t) => esc(t.summary);
  const aging = table(open.filter((t) => t.created).sort((x, y) => x.created - y.created).slice(0, 10).map((t) => [link(t.key), sum(t), esc(t.status), esc(t.assignee || 'Unassigned'), days(t.created) + ' d']), ['Ticket', 'Summary', 'Status', 'Assignee', 'Age'], 'Nothing is open.');
  const stale = table(open.filter((t) => now - t.updated > 14 * DAY).sort((x, y) => x.updated - y.updated).slice(0, 10).map((t) => [link(t.key), sum(t), esc(t.status), esc(t.assignee || 'Unassigned'), days(t.updated) + ' d']), ['Ticket', 'Summary', 'Status', 'Assignee', 'Quiet for'], 'Nothing has gone quiet for more than 14 days.');
  const late = table(overdue.slice(0, 15).map((t) => [link(t.key), sum(t), esc(t.status), esc(t.assignee || 'Unassigned'), esc(t.due)]), ['Ticket', 'Summary', 'Status', 'Assignee', 'Was due'], 'Nothing is overdue.');
  const moved = []; for (const [key, list] of Object.entries(st.events || {})) for (const e of list) if (e.kind === 'status' && e.t >= week) moved.push({ ...e, key });
  moved.sort((x, y) => y.t - x.t);
  const moves = table(moved.slice(0, 15).map((e) => [esc(stamp(e.t)), link(e.key), esc((st.tickets[e.key] || {}).summary || ''), `${esc(e.from || '–')} → ${esc(e.to || '–')}`, esc(e.who || '')]), ['When', 'Ticket', 'Summary', 'Moved', 'By'], 'No ticket changed status in the last 7 days.');
  const kpi = (n, label, cls = '') => `<div class="kpi ${cls}"><b>${n}</b><span>${label}</span></div>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(name)}: Jira dashboard</title><style>
:root{--bg:#f5f6f8;--panel:#fff;--ink:#17202b;--muted:#667085;--line:#e3e6ea;--accent:#3b6fd4;--bad:#c0392b}
@media (prefers-color-scheme:dark){:root{--bg:#12161c;--panel:#1b2129;--ink:#e8ecf1;--muted:#98a2b3;--line:#2b333d;--accent:#6c97ee;--bad:#ef6f5e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1180px;margin:0 auto;padding:24px 20px 48px}h1{margin:0;font-size:22px}header p{margin:4px 0 18px;color:var(--muted)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:14px}.kpi{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px}.kpi b{display:block;font-size:26px;line-height:1.1}.kpi span{color:var(--muted);font-size:12px}.kpi.bad b{color:var(--bad)}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:14px}section{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-bottom:14px;min-width:0}section h2{margin:0 0 10px;font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.stack{display:flex;height:22px;border-radius:6px;overflow:hidden;gap:2px}.stack i{display:block;min-width:3px}.legend{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:6px 16px;font-size:13px}.legend .muted{color:var(--muted)}.dot{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px}
.br{display:grid;grid-template-columns:130px 1fr 34px;align-items:center;gap:8px;margin:5px 0}.bl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}.bt{display:flex;height:14px;background:var(--bg);border-radius:4px;overflow:hidden}.bt i{display:block;height:100%}.br b{text-align:right}
table{width:100%;border-collapse:collapse;font-size:13px}th{text-align:left;color:var(--muted);font-weight:600;padding:4px 8px 6px 0;border-bottom:1px solid var(--line)}td{padding:6px 8px 6px 0;border-bottom:1px solid var(--line);vertical-align:top}tr:last-child td{border:0}.none{color:var(--muted);margin:0}
svg{width:100%;height:auto;display:block}.grid{stroke:var(--line);stroke-width:1}.axis{fill:var(--muted);font-size:10px}
</style></head><body><main>
<header><h1>${esc(name)}</h1><p>Jira board ${b.id} · ${esc(c.baseUrl.replace(/^https?:\/\//, ''))} · pulled ${esc(stamp(st.lastSync))}</p></header>
<div class="kpis">${kpi(ts.length, 'Tickets')}${kpi(open.length, 'Open')}${kpi(ts.length - open.length, 'Done')}${kpi(overdue.length, 'Overdue', overdue.length ? 'bad' : '')}${kpi(unassigned.length, 'Open, unassigned')}${kpi(created7, 'Created, 7 days')}${kpi(resolved7, 'Resolved, 7 days')}${kpi(updated7, 'Updated, 7 days')}</div>
<section><h2>Status</h2>${stBar}</section>
<div class="grid2"><section><h2>Open work by person</h2>${work}<ul class="legend">${['new', 'indeterminate', ''].map((k) => `<li><span class="dot" style="background:${CAT[k][1]}"></span>${CAT[k][0]}</li>`).join('')}</ul></section>
<section><h2>Created and resolved, last 8 weeks</h2>${flow}</section></div>
<div class="grid2"><section><h2>Open by type</h2>${bars(tally(open, (t) => t.type).slice(0, 8).map(([label, n]) => ({ label, n })))}</section>
<section><h2>Open by priority</h2>${bars(tally(open, (t) => t.priority).slice(0, 8).map(([label, n]) => ({ label, n, color: /highest|blocker|critical/i.test(label) ? '#c0392b' : /high|major/i.test(label) ? '#e08a2e' : undefined })))}</section></div>
<section><h2>Moved in the last 7 days</h2>${moves}</section>
<section><h2>Overdue</h2>${late}</section>
<div class="grid2"><section><h2>Oldest open tickets</h2>${aging}</section><section><h2>Gone quiet</h2>${stale}</section></div>
</main></body></html>`;
}

// ---------- state kept beside the notes ----------
function readState(brain, b) {
  try { return JSON.parse(fs.readFileSync(path.join(B.jiraDir(brain), safeName(b.name || 'Board ' + b.id), STATE), 'utf8')); } catch { return { lastSync: 0, tickets: {}, events: {} }; }
}
function writeFileIfChanged(file, text) {
  let old = null; try { old = fs.readFileSync(file, 'utf8'); } catch {}
  if (old === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return true;
}

// Pull one board. onStage(message) reports progress.
async function syncBoard(brain, c, b, { full = false, onStage = () => {} } = {}) {
  const dir = path.join(B.jiraDir(brain), safeName(b.name || 'Board ' + b.id));
  let st = full ? { lastSync: 0, tickets: {}, events: {} } : readState(brain, b);
  if (!full && Object.values(st.tickets || {}).some((t) => t.created == null)) st = { lastSync: 0, tickets: {}, events: {} }; // pulled by an older version: read everything once so the dashboard has all it needs
  st.tickets = st.tickets || {}; st.events = st.events || {};
  const since = st.lastSync && !full ? st.lastSync - DAY : 0; // a day of overlap: Jira's clock and ours can differ
  const jql = [b.jql, since ? `updated >= "${stamp(since)}"` : ''].filter(Boolean).join(' AND ');
  const started = Date.now();
  let at = 0, total = null, made = 0, changed = 0, same = 0;
  onStage(`${b.name || 'Board ' + b.id}: ${since ? 'asking Jira for tickets changed since ' + stamp(since) : 'pulling every ticket'}`);
  for (;;) {
    const r = await call(c, `/rest/agile/1.0/board/${b.id}/issue?startAt=${at}&maxResults=50&expand=changelog&fields=${FIELDS}${jql ? '&jql=' + enc(jql) : ''}`);
    const issues = r.issues || []; total = r.total != null ? r.total : total;
    for (const issue of issues) {
      const f = issue.fields || {};
      let comments = (f.comment && f.comment.comments) || [];
      if (f.comment && f.comment.total > comments.length) { try { const x = await call(c, `/rest/api/2/issue/${issue.key}/comment?maxResults=1000`); comments = x.comments || comments; } catch {} }
      const ev = eventsOf(issue).concat(comments.map((m) => ({ t: new Date(m.created).getTime(), key: issue.key, who: person(m.author), kind: 'comment', text: `commented: "${str(String(m.body || '').replace(/\s+/g, ' ').trim(), 220)}"` })));
      ev.sort((a, b2) => b2.t - a.t);
      st.events[issue.key] = ev.slice(0, MAXEV);
      const cat = f.status && f.status.statusCategory && f.status.statusCategory.key || '';
      st.tickets[issue.key] = { summary: str(f.summary, 200), status: f.status && f.status.name || '', cat, done: cat === 'done' || !!f.resolutiondate, assignee: person(f.assignee), due: f.duedate || '', updated: new Date(f.updated).getTime(), created: new Date(f.created).getTime() || 0, resolved: f.resolutiondate ? new Date(f.resolutiondate).getTime() : 0, type: f.issuetype && f.issuetype.name || '', priority: f.priority && f.priority.name || '' };
      if (writeFileIfChanged(path.join(dir, issue.key + '.md'), ticketPage(c, issue, comments, st.events[issue.key]))) changed++; else same++;
      made++;
    }
    at += issues.length;
    onStage(`${b.name || 'Board ' + b.id}: ${at}${total ? ' of ' + total : ''} tickets read`);
    if (!issues.length || (total != null && at >= total) || at >= 5000) break;
  }
  st.lastSync = started;
  writeFileIfChanged(path.join(dir, 'Board.md'), boardPage(c, b, st));
  writeFileIfChanged(path.join(dir, 'Activity.md'), activityPage(c, b, st, c.days));
  writeFileIfChanged(path.join(dir, 'Dashboard.html'), dashboardPage(c, b, st));
  fs.writeFileSync(path.join(dir, STATE), JSON.stringify(st));
  return { board: b.name || 'Board ' + b.id, read: made, written: changed, unchanged: same, tickets: Object.keys(st.tickets).length, folder: folderOf(b) };
}

async function sync(brain, { boardId: only = 0, full = false, onStage = () => {} } = {}) {
  const c = load(brain);
  if (!c.boards.length) throw B.httpError(400, 'Add a board first.');
  const results = [];
  for (const b of c.boards.filter((x) => !only || x.id === only)) {
    // learn the board's name once so the folder reads well
    if (!b.name) { try { const r = await call(c, `/rest/agile/1.0/board/${b.id}`); b.name = r.name || ''; save(brain, { boards: c.boards }); } catch {} }
    results.push(await syncBoard(brain, c, b, { full, onStage }));
  }
  return results;
}

// What the Jira tab shows for one board: the tickets (from the sync state) and where its files are.
function boardData(brain, id) {
  const c = load(brain), b = c.boards.find((x) => x.id === Number(id));
  if (!b) throw B.httpError(404, 'That board is not in your list');
  const st = readState(brain, b);
  const tickets = Object.entries(st.tickets || {}).map(([key, t]) => ({ key, summary: t.summary, status: t.status, cat: t.cat || (t.done ? 'done' : ''), assignee: t.assignee, due: t.due, updated: t.updated, created: t.created || 0, type: t.type || '', priority: t.priority || '', url: `${c.baseUrl}/browse/${key}` }));
  return { id: b.id, name: b.name || 'Board ' + b.id, folder: folderOf(b), lastSync: st.lastSync || 0, tickets, hasDashboard: fs.existsSync(path.join(B.jiraDir(brain), safeName(b.name || 'Board ' + b.id), 'Dashboard.html')) };
}
// Ticket movements on one day across all boards, for the Assistant's daily report.
function dayEvents(brain, from, to) {
  const out = [];
  for (const b of load(brain).boards) {
    const st = readState(brain, b);
    for (const [key, list] of Object.entries(st.events || {})) for (const e of list) if (e.t >= from && e.t < to) out.push({ board: b.name || 'Board ' + b.id, key, summary: (st.tickets[key] || {}).summary || '', t: e.t, who: e.who, text: e.text });
  }
  return out.sort((a, b2) => a.t - b2.t);
}

// A short picture of each pulled board (for the daily report): size, open work, overdue, tickets per status.
function snapshots(brain) {
  const today = dayOf(Date.now()), out = [];
  for (const b of load(brain).boards) {
    const st = readState(brain, b), ts = Object.values(st.tickets || {});
    if (!ts.length) continue;
    const by = {}; for (const t of ts) by[t.status || '–'] = (by[t.status || '–'] || 0) + 1;
    out.push({ board: b.name || 'Board ' + b.id, folder: folderOf(b), total: ts.length, open: ts.filter((t) => !t.done).length, overdue: ts.filter((t) => !t.done && t.due && t.due < today).length, byStatus: by, lastSync: st.lastSync || 0 });
  }
  return out;
}

// Live status of tickets by key (from the last pull), for goals linked to tickets.
function lookup(brain, keys) {
  const want = new Set((keys || []).map(String)), out = {};
  if (!want.size) return out;
  for (const b of load(brain).boards) {
    const st = readState(brain, b);
    for (const [key, t] of Object.entries(st.tickets || {})) if (want.has(key) && !out[key]) out[key] = { key, summary: t.summary, status: t.status, cat: t.cat || (t.done ? 'done' : ''), done: !!t.done, assignee: t.assignee, due: t.due, board: b.name || 'Board ' + b.id, updated: t.updated };
  }
  return out;
}
// Find tickets across the pulled boards to link a goal to.
function searchTickets(brain, q) {
  const needle = String(q || '').trim().toLowerCase(), out = [];
  for (const b of load(brain).boards) {
    const st = readState(brain, b);
    for (const [key, t] of Object.entries(st.tickets || {})) {
      if (needle && !(key + ' ' + (t.summary || '') + ' ' + (t.assignee || '')).toLowerCase().includes(needle)) continue;
      out.push({ key, summary: t.summary, status: t.status, cat: t.cat || (t.done ? 'done' : ''), done: !!t.done, assignee: t.assignee, board: b.name || 'Board ' + b.id, updated: t.updated });
    }
  }
  return out.sort((a, b2) => (a.done - b2.done) || (b2.updated - a.updated)).slice(0, 40);
}
const connected = (brain) => { const c = load(brain); return !!(c.baseUrl && c.token && c.boards.length); };

module.exports = { lookup, searchTickets, connected, snapshots, load, save, publicState, test, findBoards, sync, boardData, dayEvents, clean, ROOT_REL };

// Jira as a source for the brain. Pulls the tickets of one or more boards (status, assignee, description, comments and the
// full change history) into ordinary Markdown notes under Documents/Notes/Jira/<Board>/, so they are indexed, can be cited
// as [[IDs]], and are read by chat, talking points and the daily report like any other note:
//   <KEY>.md      one page per ticket
//   Board.md      the board at a glance: counts by status and assignee, overdue, recent movement
//   Activity.md   what happened lately: status moves, assignments, new tickets, comments (newest first)
// Connection details (including the API token) live in the app's own config file, never inside the brain folder.
// Reading only: nothing is ever written back to Jira.
const fs = require('fs');
const path = require('path');
const B = require('./brains');

const ROOT_REL = 'Notes/Jira';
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

See Activity for the detail of what moved.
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

// ---------- state kept beside the notes ----------
function readState(brain, b) {
  try { return JSON.parse(fs.readFileSync(path.join(B.safePath(brain, folderOf(b)), STATE), 'utf8')); } catch { return { lastSync: 0, tickets: {}, events: {} }; }
}
function writeFileIfChanged(file, text) {
  let old = null; try { old = fs.readFileSync(file, 'utf8'); } catch {}
  if (old === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return true;
}

// Pull one board. onStage(message) reports progress.
async function syncBoard(brain, c, b, { full = false, onStage = () => {} } = {}) {
  const dir = B.safePath(brain, folderOf(b), { write: true });
  const st = full ? { lastSync: 0, tickets: {}, events: {} } : readState(brain, b);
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
      st.tickets[issue.key] = { summary: str(f.summary, 200), status: f.status && f.status.name || '', done: !!(f.status && f.status.statusCategory && f.status.statusCategory.key === 'done') || !!f.resolutiondate, assignee: person(f.assignee), due: f.duedate || '', updated: new Date(f.updated).getTime() };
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
  B.ensureStructure(B.brainDir(brain), brain);
  B.syncIndex(brain);
  return results;
}

module.exports = { load, save, publicState, test, findBoards, sync, clean, ROOT_REL };

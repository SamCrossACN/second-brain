// The Assistant: recurring meetings (agenda -> talking points, transcript -> notes), a task list and a daily report.
// What you type here (meeting series, tasks, report settings) is kept in a hidden file in the brain, ".assistant.json", so it
// travels with the brain and is never shown as a note. Everything the AI produces is an ordinary file in the brain's
// Assistant/ folder (the Documents tab has its own folders): talking points and meeting notes in
// Assistant/Meetings/<meeting> <date>/, daily reports in Assistant/Reports/Daily Report <date>/.
// The AI runs with the whole brain as its working folder, so the notes are reached as Documents/Notes/... and so on.
const fs = require('fs');
const path = require('path');
const B = require('./brains');
const Jira = require('./jira');

const FILE = '.assistant.json';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const str = (v, max) => String(v == null ? '' : v).replace(/\u0000/g, '').slice(0, max);
const uid = (p) => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const file = (brain) => path.join(B.assistantDir(brain), FILE);
const MEET = 'Assistant/Meetings', REPORTS = 'Assistant/Reports';
const SYSTEM_EXTRA = 'LAYOUT FOR THIS TASK: your working folder is the whole brain. The notes live in Documents/ (Documents/Project Overview.md, Documents/Notes/, Documents/Templates/, Documents/Meetings/, Documents/Outputs/, and the file index in Documents/Index/Files.csv). The Assistant keeps its own files in Assistant/Meetings/ (one folder per meeting date) and Assistant/Reports/ (daily reports). Jira boards that were pulled live in Jira/<board name>/ (one <KEY>.md page per ticket, Board.md, Activity.md): read them, never write them. Always use these full paths. Write only the file(s) the task names.';

const EMPTY = () => clean({});

// ---- planner: goals for a week or a sprint, with progress and optional Jira links ----
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const GOAL_STATUS = ['todo', 'doing', 'blocked', 'done'];
function cleanGoals(arr) {
  return (Array.isArray(arr) ? arr : []).slice(0, 60).map((g) => {
    const status = GOAL_STATUS.includes(g && g.status) ? g.status : 'todo';
    return {
      id: str(g && g.id, 40) || uid('g'), title: str(g && g.title, 300).trim() || 'Untitled goal', notes: str(g && g.notes, 2000), status,
      progress: status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(Number(g && g.progress) || 0))),
      auto: !!(g && g.auto), // progress follows the linked Jira tickets
      jira: [...new Set((Array.isArray(g && g.jira) ? g.jira : []).map((k) => String(k).toUpperCase().trim()).filter((k) => KEY.test(k)))].slice(0, 30),
    };
  });
}
function cleanPlanner(p) {
  const o = p && typeof p === 'object' ? p : {}, weeks = {};
  const keys = Object.keys(o.weeks && typeof o.weeks === 'object' ? o.weeks : {}).filter((k) => DATE.test(k)).sort().slice(-150);
  for (const k of keys) weeks[k] = cleanGoals(o.weeks[k]);
  const sprints = (Array.isArray(o.sprints) ? o.sprints : []).slice(0, 100).map((s) => ({
    id: str(s && s.id, 40) || uid('s'), name: str(s && s.name, 100).trim() || 'Sprint',
    start: DATE.test(s && s.start) ? s.start : '', end: DATE.test(s && s.end) ? s.end : '', goals: cleanGoals(s && s.goals),
  }));
  return { weeks, sprints };
}
const mondayOf = (date) => { const [y, m, d] = date.split('-').map(Number), x = new Date(y, m - 1, d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const dayDiff = (a, b) => Math.round((new Date(...b.split('-').map((n, i) => (i === 1 ? n - 1 : +n))) - new Date(...a.split('-').map((n, i) => (i === 1 ? n - 1 : +n)))) / 86400000);

// The goals that apply to a meeting date, written for the AI: this week's and the sprint that contains the date, with progress and
// the live status of any linked Jira tickets.
function plannerContext(brain, state, date) {
  const week = mondayOf(date), wGoals = (state.planner.weeks[week] || []);
  const sprint = state.planner.sprints.filter((s) => s.start && s.end && s.start <= date && date <= s.end).sort((a, b) => b.start.localeCompare(a.start))[0];
  if (!wGoals.length && !(sprint && sprint.goals.length)) return '';
  const keys = [...wGoals, ...(sprint ? sprint.goals : [])].flatMap((g) => g.jira);
  let live = {}; try { live = Jira.lookup(brain, keys); } catch {}
  const line = (g) => {
    const ts = g.jira.map((k) => live[k]).filter(Boolean);
    const pct = g.auto && g.jira.length && ts.length ? Math.round((ts.filter((t) => t.done).length / ts.length) * 100) : g.progress;
    const tk = g.jira.length ? `\n    Jira: ${g.jira.map((k) => (live[k] ? `${k} "${live[k].summary}" (${live[k].status}${live[k].assignee ? ', ' + live[k].assignee : ''}${live[k].due ? ', due ' + live[k].due : ''})` : `${k} (not on a pulled board)`)).join('; ')}` : '';
    return `  - ${g.title} [${g.status === 'doing' ? 'in progress' : g.status === 'todo' ? 'not started' : g.status}, ${pct}% complete]${g.notes ? ' — ' + g.notes.replace(/\s+/g, ' ').slice(0, 300) : ''}${tk}`;
  };
  let out = '';
  if (wGoals.length) { const dow = dayDiff(week, date) + 1; out += `This week (week of ${week}; the meeting is on day ${Math.min(7, Math.max(1, dow))} of 7):\n${wGoals.map(line).join('\n')}\n`; }
  if (sprint && sprint.goals.length) { const len = dayDiff(sprint.start, sprint.end) + 1, at = dayDiff(sprint.start, date) + 1; out += `${sprint.name} (${sprint.start} to ${sprint.end}; the meeting is on day ${at} of ${len}, ${Math.round((at / len) * 100)}% of the time elapsed):\n${sprint.goals.map(line).join('\n')}\n`; }
  return out;
}

function clean(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const out = { profile: {}, series: [], tasks: [], report: {}, planner: { weeks: {}, sprints: [] } };
  out.profile = { name: str(o.profile && o.profile.name, 80).trim(), role: str(o.profile && o.profile.role, 120).trim() };
  const r = o.report || {};
  const sc = r.schedule || {};
  out.report = {
    audience: str(r.audience, 300), recipients: str(r.recipients, 600), instructions: str(r.instructions, 4000),
    // the report is written automatically at this time on these days while the app is open
    schedule: { enabled: sc.enabled === true, time: TIME.test(sc.time) ? sc.time : '16:30', days: [...new Set((Array.isArray(sc.days) ? sc.days : [1, 2, 3, 4, 5]).map(Number).filter((d) => d >= 0 && d <= 6))].sort(), lastRun: DATE.test(sc.lastRun) ? sc.lastRun : '', lastStatus: str(sc.lastStatus, 300) },
  };
  out.series = (Array.isArray(o.series) ? o.series : []).slice(0, 200).map((s) => ({
    id: str(s.id, 40) || uid('m'),
    name: B.cleanName(str(s.name, 100)) || 'Meeting',
    days: [...new Set((Array.isArray(s.days) ? s.days : []).map(Number).filter((d) => d >= 0 && d <= 6))].sort(),
    time: TIME.test(s.time) ? s.time : '09:00',
    duration: Math.max(0, Math.min(600, Number(s.duration) || 0)),
    every: [1, 2, 4].includes(Number(s.every)) ? Number(s.every) : 1,
    start: DATE.test(s.start) ? s.start : '',
    attendees: str(s.attendees, 600),
    agenda: str(s.agenda, 8000),
    instructions: str(s.instructions, 4000), // how the user wants this meeting's talking points structured
  }));
  out.planner = cleanPlanner(o.planner);
  out.tasks = (Array.isArray(o.tasks) ? o.tasks : []).slice(0, 3000).map((t) => ({
    id: str(t.id, 40) || uid('t'),
    title: str(t.title, 300).trim() || 'Untitled task',
    notes: str(t.notes, 2000),
    due: DATE.test(t.due) ? t.due : '',
    priority: ['high', 'normal', 'low'].includes(t.priority) ? t.priority : 'normal',
    status: t.status === 'done' ? 'done' : 'todo',
    created: str(t.created, 40) || new Date().toISOString(),
    doneAt: t.status === 'done' ? str(t.doneAt, 40) || new Date().toISOString() : '',
    source: str(t.source, 300).replace(/^Meetings\//, 'Assistant/Meetings/'), // the meeting folder an action item came from
  }));
  return out;
}
function load(brain) {
  try { return clean(JSON.parse(fs.readFileSync(file(brain), 'utf8'))); } catch { return EMPTY(); }
}
function save(brain, state) {
  const c = clean(state);
  fs.writeFileSync(file(brain), JSON.stringify(c, null, 1));
  return c;
}

// ---- meeting occurrences: one folder in Meetings per date of a series ----
const findSeries = (state, id) => state.series.find((s) => s.id === id);
const occurrenceLabel = (series, date) => B.cleanName(`${series.name} ${date}`);
function occurrence(brain, series, date, create) {
  if (!DATE.test(date)) throw B.httpError(400, 'Bad date');
  const label = occurrenceLabel(series, date), rel = `${MEET}/${label}`;
  const full = B.safePath(brain, rel, { write: true });
  let exists = false; try { exists = fs.statSync(full).isDirectory(); } catch {}
  if (!exists && create) { fs.mkdirSync(full, { recursive: true }); exists = true; }
  const files = [];
  if (exists) for (const e of fs.readdirSync(full, { withFileTypes: true })) if (!e.isDirectory() && !e.name.startsWith('.') && !e.name.endsWith('.extracted.txt')) files.push(e.name);
  return { folder: rel, label, exists, files, notes: files.includes(label + '.md') ? `${rel}/${label}.md` : null, talking: files.includes('Talking points.md') ? `${rel}/Talking points.md` : null };
}
// the notes of earlier meetings of the same series, newest first
function earlier(brain, series, date, limit = 3) {
  const dir = B.safePath(brain, MEET), stem = B.cleanName(series.name).toLowerCase();
  let es = []; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
  return es.filter((e) => e.isDirectory() && e.name.toLowerCase().startsWith(stem + ' ') && e.name.slice(-10) < date && DATE.test(e.name.slice(-10)))
    .map((e) => e.name).sort().reverse().slice(0, limit)
    .map((n) => { const notes = `${MEET}/${n}/${n}.md`; return fs.existsSync(B.safePath(brain, notes)) ? notes : `${MEET}/${n}`; });
}

const who = (state) => (state.profile.name ? `The user is ${state.profile.name}${state.profile.role ? ', ' + state.profile.role : ''}. Write the talking points for them to speak from, in the first person where it helps ("I will…", "I need…").` : 'Write the talking points for the user to speak from.');
const taskLine = (t) => `- ${t.title}${t.due ? ` (due ${t.due})` : ''}${t.priority === 'high' ? ' [high priority]' : ''}${t.notes ? ': ' + t.notes.replace(/\s+/g, ' ').slice(0, 200) : ''}`;

function talkingPointsPrompt(brain, state, series, date, occ) {
  const prev = earlier(brain, series, date);
  const open = state.tasks.filter((t) => t.status !== 'done');
  const when = `${date} at ${series.time}`, custom = (series.instructions || '').trim();
  const planner = plannerContext(brain, state, date);
  return `TALKING POINTS TASK. Prepare the user for the meeting "${series.name}" on ${when}. ${who(state)}

Meeting details:
- Attendees: ${series.attendees || '(not given)'}
- Agenda (written by the user):
${series.agenda ? series.agenda.split('\n').map((l) => '  ' + l).join('\n') : '  (no agenda given: work out the likely topics from the earlier meetings and the notes)'}

${planner ? `The user's PLANNER: their goals for this week and sprint, with progress. These are KEY CONTEXT for the meeting:\n${planner}\nUse them: say which goals this meeting can move forward, where progress is behind the time that has passed, what is blocked and who could unblock it, and what to ask for. Name the goal when you refer to it. Do not repeat the whole list; pick what is relevant to this meeting's agenda and attendees.\n\n` : ''}Do this:
1. Read "Documents/Project Overview.md" for context (people, terminology, goals).
2. ${prev.length ? `Read the notes of the earlier meetings of this series, newest first: ${prev.map((p) => `"${p}"`).join(', ')}. Pick up decisions made, actions that were agreed and questions left open.` : 'There are no earlier notes for this series yet.'}
3. Use Glob and Grep to find notes under Documents/Notes/, Documents/Meetings/ and Assistant/Meetings/ that were changed recently or that mention the agenda topics, and read the ones that matter.
4. The user's open tasks (use the ones that relate to this meeting):
${open.length ? open.slice(0, 40).map(taskLine).join('\n') : '- (none)'}
4b. If the brain has Jira boards (folders under Jira/), read Jira/<board>/Board.md and Activity.md and the pages of tickets that relate to the agenda: use their status, blockers and recent movement.
5. Write the talking points to "${occ.folder}/Talking points.md" (use exactly this path). ${custom ? `The user has told you how they want THIS meeting's talking points structured and what they should contain. Follow their instructions below exactly; they replace the default layout. Start the file with the title line "# Talking points: ${series.name}, ${date}".\n<user_instructions>\n${custom}\n</user_instructions>\nStill keep each point short enough to say out loud, and cite the note a point comes from with its file ID in double square brackets, e.g. [[EC-03]] (IDs are in Documents/Index/Files.csv).` : `Structure: "# Talking points: ${series.name}, ${date}", then "## Purpose of the meeting" (one or two lines), then one "## <agenda item>" section per agenda item with: the current position in two or three bullets, what I need to say, decisions I need from the group, and questions to ask. Finish with "## Follow up from last time" (open actions and unresolved questions), "## My asks" and "## Risks and things to watch". Keep each bullet short enough to say out loud. Cite the note a point comes from with its file ID in double square brackets, e.g. [[EC-03]] (IDs are in Documents/Index/Files.csv).`}
6. Do not invent facts. Where the notes do not say, write "TBC: check before the meeting". Do not change anything except that one file.

When done, reply with two sentences: what you prepared and what you could not find.${series.agenda ? '' : '\nBecause no agenda was given, say so in your reply.'}`;
}

function extractTasksPrompt(state, folder) {
  return `ACTION ITEM TASK. Read the meeting notes in "${folder}" (the file named after the folder, ending .md). If there are no notes yet, read the transcripts there (a ".extracted.txt" sits beside Word files, PDFs, audio and video).
List the action items that came out of the meeting.${state.profile.name ? ` The user is ${state.profile.name}: set "mine" to true for items owned by them (or by "me", "I" or "we") and false for everyone else's.` : ' Set "mine" to true when the owner is not clearly someone else.'}
Reply with ONLY a JSON array, no other words and no code fence. Each item: {"title": string (short, starts with a verb), "owner": string, "due": "YYYY-MM-DD" or "" if no date was agreed, "priority": "high" | "normal" | "low", "mine": boolean}.
Use only what the meeting says. Do not invent actions. If there are none, reply [].
Do not create or modify any file.`;
}
// pull the JSON array out of the model's reply, however it was wrapped
function parseItems(text) {
  const t = String(text || '');
  const a = t.indexOf('['), b = t.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  let arr; try { arr = JSON.parse(t.slice(a, b + 1)); } catch { return []; }
  return (Array.isArray(arr) ? arr : []).slice(0, 60).map((x) => ({
    title: str(x && x.title, 300).trim(), owner: str(x && x.owner, 80), due: DATE.test(x && x.due) ? x.due : '',
    priority: ['high', 'normal', 'low'].includes(x && x.priority) ? x.priority : 'normal', mine: x && x.mine !== false,
  })).filter((x) => x.title);
}

// ---- what happened on a day (for the daily report) ----
function dayRange(date) {
  if (!DATE.test(date)) throw B.httpError(400, 'Bad date');
  const [y, m, d] = date.split('-').map(Number);
  return [new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime()];
}
function activity(brain, date) {
  const [from, to] = dayRange(date), root = B.brainDir(brain), aroot = B.assistantDir(brain);
  const inDay = (ms) => ms >= from && ms < to;
  const walk = (rel, cb, base = root) => {
    let es; try { es = fs.readdirSync(path.join(base, rel), { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.name.startsWith('.') || e.name.endsWith('.frames')) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(r, cb, base); else { let st; try { st = fs.statSync(path.join(base, r)); } catch { continue; } cb(r, st); }
    }
  };
  const meetings = new Map(), notes = [], documents = [];
  // meetings of the Assistant tab and of the Documents tab both count
  const addMeeting = (prefix) => (r, st) => {
    if (r.endsWith('.extracted.txt') || !inDay(st.mtimeMs)) return;
    const folder = r.split('/').slice(0, 2).join('/'), full = prefix + folder;
    const m = meetings.get(full) || { folder: full, files: [], notes: null };
    m.files.push(r.split('/').pop());
    if (r === `${folder}/${folder.split('/')[1]}.md`) m.notes = prefix + r;
    meetings.set(full, m);
  };
  walk('Meetings', addMeeting('Assistant/'), aroot);
  walk('Meetings', addMeeting('Documents/'));
  walk('Notes', (r, st) => { if (inDay(st.mtimeMs) && /\.(md|markdown|txt)$/i.test(r) && !r.startsWith('Notes/Attachments/')) notes.push(r); });
  walk('Outputs', (r, st) => { if (inDay(st.mtimeMs) && /\.md$/i.test(r)) documents.push(r); });
  try { if (inDay(fs.statSync(path.join(root, 'Project Overview.md')).mtimeMs)) notes.push('Project Overview.md'); } catch {}
  const state = load(brain);
  const dayStr = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  return {
    date, meetings: [...meetings.values()], notes, documents,
    jira: (() => { try { return Jira.dayEvents(brain, from, to); } catch { return []; } })(), // ticket movements on the pulled Jira boards
    jiraBoards: (() => { try { return Jira.snapshots(brain); } catch { return []; } })(),
    tasksDone: state.tasks.filter((t) => t.status === 'done' && dayStr(t.doneAt) === date),
    tasksOpen: state.tasks.filter((t) => t.status !== 'done'),
    tasksOverdue: state.tasks.filter((t) => t.status !== 'done' && t.due && t.due < date),
    tasksDueSoon: state.tasks.filter((t) => t.status !== 'done' && t.due && t.due >= date && t.due <= addDays(date, 7)),
  };
}
function addDays(date, n) { const [y, m, d] = date.split('-').map(Number); const x = new Date(y, m - 1, d + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; }

function dailyReportPrompt(state, act, outPath, { audience, instructions }) {
  const list = (a, f = (x) => '- ' + x) => (a.length ? a.map(f).join('\n') : '- (none)');
  const pretty = new Date(...act.date.split('-').map((n, i) => (i === 1 ? n - 1 : +n))).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `DAILY REPORT TASK. Write the daily report for ${pretty} (${act.date}) so the user can send it to their key stakeholders. ${state.profile.name ? `The user is ${state.profile.name}${state.profile.role ? ', ' + state.profile.role : ''}; write as them.` : ''}
Audience: ${audience || state.report.audience || 'key project stakeholders'}.${state.report.recipients ? ' Recipients: ' + state.report.recipients + '.' : ''}

What changed today (read these in full; they are the source of the report):
Meetings held or updated:
${list(act.meetings, (m) => `- ${m.folder}${m.notes ? ` (notes: ${m.notes})` : ' (no notes yet: read the transcript files in the folder)'}`)}
Notes created or updated:
${list(act.notes, (n) => '- Documents/' + n)}
Documents created or updated (in Documents/Outputs/):
${list(act.documents, (n) => '- Documents/' + n)}

Jira (the user's delivery boards; each ticket has a page in Jira/<board>/<KEY>.md and each board has Jira/<board>/Board.md and Activity.md):
Boards now:
${list(act.jiraBoards || [], (j) => `- ${j.board}: ${j.open} open of ${j.total}${j.overdue ? `, ${j.overdue} overdue` : ''} (${Object.entries(j.byStatus).map(([k, n]) => `${k} ${n}`).join(', ')})`)}
Ticket activity today (status moves, assignments, new tickets, comments):
${list(act.jira || [], (e) => `- [${e.board}] ${e.key} ${e.summary}: ${e.who || 'someone'} ${e.text}`)}

The user's task list:
Completed today:
${list(act.tasksDone, (t) => taskLine(t))}
Overdue:
${list(act.tasksOverdue, (t) => taskLine(t))}
Due in the next 7 days:
${list(act.tasksDueSoon, (t) => taskLine(t))}

Do this:
1. Read "Documents/Project Overview.md" for context. Then read every file listed above, and for each Jira ticket that had activity today read its page Jira/<board>/<KEY>.md (comments and description explain why it moved). Use Glob and Grep only if you need to check something they refer to.
2. Write the report to "${outPath}" (use exactly this path) as a short email-style Markdown document: "# Daily report: ${pretty}", then "## Summary" (three to five lines a busy reader can stop at), "## Progress today" (grouped by workstream or meeting, outcomes rather than activity), "## Decisions made", "## Risks, issues and blockers", "## Coming up" (next steps and what is due in the next 7 days), and "## Where I need help" (only if there is something). When there was Jira activity, work it into the report rather than listing it: tickets finished or moved forward go under Progress today (by workstream, naming the ticket keys), new or reopened tickets and anything blocked, overdue or stuck go under Risks, issues and blockers, and what is about to start goes under Coming up. Add one line of board position (for example open versus done, and how many are overdue) to the Summary only if it matters. Leave out any section that has nothing real to say.
3. Be concrete: names, numbers and dates from the sources. Do not invent facts or progress; if the sources do not say, leave it out. Keep it under one page. Plain, professional tone with no filler.
4. Do not mention the tool, files or file IDs in the text a stakeholder reads. Do not modify anything except that one file.
${instructions ? `\nExtra instructions from the user for this report:\n${String(instructions).slice(0, 4000)}\n` : ''}${state.report.instructions && state.report.instructions !== instructions ? `\nStanding preferences for daily reports:\n${state.report.instructions.slice(0, 4000)}\n` : ''}
When done, reply with one or two sentences saying what the report covers and anything that looked thin because the sources were thin.`;
}

module.exports = { plannerContext, mondayOf, SYSTEM_EXTRA, MEET, REPORTS, load, save, clean, findSeries, occurrence, talkingPointsPrompt, extractTasksPrompt, parseItems, activity, dailyReportPrompt, DATE };

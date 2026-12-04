// Second Brain server. Local only (127.0.0.1).
const http = require('http');
const fs = require('fs');
const path = require('path');
const B = require('./lib/brains');
const { renderPage, body } = require('./lib/render');
const claude = require('./lib/claude');
const llm = require('./lib/llm');
const { extractText } = require('./lib/extract');
const speech = require('./lib/speech');
const tidy = require('./lib/tidy');
const assistant = require('./lib/assistant');
const jira = require('./lib/jira');
const video = require('./lib/video');
const { execFile } = require('child_process');

const PORT = Number(process.env.PORT || 4317);
const HOST = '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');
const CLAUDE_BIN = claude.findClaude();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.md': 'text/plain; charset=utf-8', '.json': 'application/json', '.csv': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.xml': 'text/xml; charset=utf-8', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.drawio': 'text/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

// HTML pages are shown in a sandbox that cannot load their separate CSS / JS / image files from this server,
// so a multi-file site (like the Solution Hub) would show as unstyled text. Inline the page's own local files as it is served.
function inlineAssets(html, htmlFull, brain) {
  const dir = path.dirname(htmlFull);
  const local = (u, maxBytes) => {
    if (!u || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u)) return null;
    let rel; try { rel = decodeURIComponent(u.split(/[?#]/)[0]); } catch { return null; }
    const f = path.resolve(dir, rel);
    try { const d = B.brainDir(brain); B.safePath(brain, f.startsWith(d + path.sep) ? path.relative(d, f) : path.relative(B.brainRoot(brain), f)); const st = fs.statSync(f); return st.isFile() && st.size <= maxBytes ? f : null; } catch { return null; }
  };
  const attr = (tag, name) => { const m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i')); return m ? (m[1] !== undefined ? m[1] : m[2]) : null; };
  html = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) return tag;
    const f = local(attr(tag, 'href'), 3e6);
    return f ? `<style>${fs.readFileSync(f, 'utf8').replace(/<\/style/gi, '<\\/style')}</style>` : tag;
  });
  html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (tag, attrs) => {
    const src = attr(tag, 'src'); if (!src || /\btype\s*=\s*["']?module/i.test(attrs)) return tag;
    const f = local(src, 3e6);
    return f ? `<script>${fs.readFileSync(f, 'utf8').replace(/<\/script/gi, '<\\/script')}</script>` : tag;
  });
  const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
  html = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = attr(tag, 'src'), f = local(src, 1.5e6), type = f && IMG[path.extname(f).toLowerCase()];
    return type ? tag.replace(src, `data:${type};base64,${fs.readFileSync(f).toString('base64')}`) : tag;
  });
  return html;
}

// every AI task also gets the brain's reference knowledge (the Brain tab), read-only
const llmRun = (brain, opts) => llm.run({ ...opts, knowledgeDir: opts.noKnowledge ? null : (B.hasKnowledge(brain) ? B.knowledgeDir(brain) : null) });
const building = new Set();
const send = (res, status, data, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > 90e6) reject(B.httpError(413, 'Too large')); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(B.httpError(400, 'Bad JSON')); } });
  });
}

// ---- session ids persisted per brain (outside the visible brain folders) ----
const sessFile = (brain) => path.join(B.brainDir(brain), '.brain-session.json');
const getSession = (brain, key) => { try { return JSON.parse(fs.readFileSync(sessFile(brain), 'utf8'))[key]; } catch { return undefined; } };
function setSession(brain, key, id) {
  let o = {};
  try { o = JSON.parse(fs.readFileSync(sessFile(brain), 'utf8')); } catch {}
  if (id) o[key] = id; else delete o[key];
  fs.writeFileSync(sessFile(brain), JSON.stringify(o));
}

function sse(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  return (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

// Render each Outputs markdown file to an .html page right next to it (same name).
function renderOutputs(brain, only) {
  const outDir = B.safePath(brain, 'Outputs');
  fs.mkdirSync(outDir, { recursive: true });
  const walk = (d, rel = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.name.startsWith('.') ? [] : e.isDirectory() ? walk(path.join(d, e.name), path.join(rel, e.name)) : e.name.endsWith('.md') ? [path.join(rel, e.name)] : []);
  const files = (only && only.length ? only : walk(outDir)).filter((f) => fs.existsSync(path.join(outDir, f)));
  const made = [], refs = B.refTable(brain);
  for (const f of files) {
    const out = path.join(outDir, f.replace(/\.md$/i, '.html'));
    fs.writeFileSync(out, renderPage(fs.readFileSync(path.join(outDir, f), 'utf8'), path.basename(f, '.md').replace(/_/g, ' '), { refs }));
    made.push('Outputs/' + f.replace(/\.md$/i, '.html'));
  }
  return made;
}

// Render one markdown file to an .html page beside it (used for the Assistant's reports).
function renderBeside(brain, rel) {
  const md = B.safePath(brain, rel, { write: true });
  fs.writeFileSync(md.replace(/\.md$/i, '.html'), renderPage(fs.readFileSync(md, 'utf8'), path.basename(md, '.md').replace(/_/g, ' '), { refs: B.refTable(brain) }));
}

// Extract text / video frames / speech for an uploaded file. Returns the sidecar path (or null).
async function processUpload(brain, rel, full, ext) {
  const e = ext.slice(1).toLowerCase(), name = path.basename(rel);
  const noteFor = (t) => `_Automatic on-device transcription (${speech.ENGINES[(t && t.engine) || 'apple'].name}); it can contain mistakes, especially names and numbers.${t && t.fellBack ? ' The chosen speech engine is not set up yet, so Apple Speech was used.' : ''}_`;
  let text = null;
  if (video.VIDEO_EXT.includes(e)) {
    const rel2 = rel + '.frames';
    const info = video.extractFrames(full, B.safePath(brain, rel2, { write: true }));
    text = info ? video.describe(name, info, rel2) : `# Video: ${name}\n\nFrames could not be extracted on this machine (needs macOS with Xcode command line tools). The video file itself is saved but cannot be viewed by Claude.`;
    const t = await speech.transcribe(full, B.uiState().speechEngine || 'apple');
    text += t.ok ? `\n\n## Audio transcript\n\n${noteFor(t)}\n\n${t.text}\n` : `\n\n## Audio transcript\n\nNot available: ${t.reason}.\n`;
  } else if (speech.AUDIO_EXT.includes(e)) {
    const t = await speech.transcribe(full, B.uiState().speechEngine || 'apple');
    text = t.ok ? `# Transcript: ${name}\n\n${noteFor(t)}\n\n${t.text}\n` : `# Audio: ${name}\n\nThis recording could not be transcribed (${t.reason}). Say so in the notes and ask for a transcript.\n`;
  } else text = extractText(full, e);
  if (!text || !text.trim()) return null;
  const extracted = rel + '.extracted.txt';
  fs.writeFileSync(B.safePath(brain, extracted, { write: true }), text);
  return extracted;
}

const NOTE_RULE = '\n\n[Rules: new notes go in the best-fitting folder under Notes/ (create a new folder for a new topic) with a plain, descriptive file name, e.g. Notes/Event Collection/Risk Review.md. Never put codes or numbers in file or folder names: the app gives every file an ID such as EC-03 (see Index/Files.csv). Chat is for notes: do NOT create or edit anything in Outputs/ here. If the user wants a finished document, report or deliverable, tell them to use the Build Document button. Never edit anything in Index/.]';


// ---- keeping Outputs in step with the notes they came from ----
// An Output is "connected" to a note when it was built with that note as the key reference (.brain-outputs.json,
// keyed by file IDs so renames don't break it) or when it cites the note's ID as [[EC-03]].
const Idx = require('./lib/index');
const LINKS = '.brain-outputs.json';
// rich formatting of a note (the things plain Markdown cannot say) lives beside the brain in .rich/<path>.json
const richFile = (brain, rel) => path.join(B.brainDir(brain), '.rich', rel + '.json');
const richDir = (brain, rel) => path.join(B.brainDir(brain), '.rich', rel);
const rmRich = (brain, rel) => { try { fs.rmSync(richFile(brain, rel), { force: true }); fs.rmSync(richDir(brain, rel), { recursive: true, force: true }); } catch {} };
const readLinks = (brain) => { try { return JSON.parse(fs.readFileSync(path.join(B.brainDir(brain), LINKS), 'utf8')) || {}; } catch { return {}; } };
function recordOutputSource(brain, outPath, refPath) {
  const reg = B.syncIndex(brain), o = reg.files[outPath], r = reg.files[refPath];
  if (!o || !r) return;
  const links = readLinks(brain); links[o.id] = r.id;
  try { fs.writeFileSync(path.join(B.brainDir(brain), LINKS), JSON.stringify(links, null, 1)); } catch {}
}
function noteStamps(brain) {
  const root = B.brainDir(brain), out = {};
  const walk = (rel) => {
    let ents; try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.name.startsWith('.') || r === 'Notes/Attachments') continue;
      if (e.isDirectory()) walk(r);
      else if (/\.(md|markdown|txt)$/i.test(e.name)) { try { out[r] = fs.statSync(path.join(root, r)).mtimeMs; } catch {} }
    }
  };
  walk('Notes'); walk('Meetings');
  try { out['Project Overview.md'] = fs.statSync(path.join(root, 'Project Overview.md')).mtimeMs; } catch {}
  return out;
}
const changedNotes = (a, b) => Object.keys(b).filter((k) => a[k] !== b[k]);
function connectedOutputs(brain, notes) {
  const reg = B.syncIndex(brain), links = readLinks(brain), ids = new Set(), res = {};
  for (const n of notes) { const e = reg.files[n]; if (e) { ids.add(e.id); (e.aliases || []).forEach((a) => ids.add(a)); } }
  for (const [p, e] of Object.entries(reg.files)) {
    if (!/^Outputs\/.+\.md$/i.test(p)) continue;
    const via = notes.filter((n) => { const x = reg.files[n]; if (!x) return false; const mine = [x.id, ...(x.aliases || [])]; return mine.includes(links[e.id]) || (e.refs || []).some((r) => mine.includes(r)); });
    if (via.length) res[p] = via;
  }
  return res;
}
async function syncOutputs(res, brain, notes, outsMap) {
  const emit = (o) => { try { res.write(`data: ${JSON.stringify(o)}\n\n`); } catch {} };
  const outs = Object.keys(outsMap);
  emit({ type: 'break' });
  emit({ type: 'text', text: `Keeping connected documents in step: ${outs.map((o) => o.replace(/^Outputs\//, '')).join(', ')}` });
  emit({ type: 'break' });
  const prompt = `SYNC TASK. These notes were just changed: ${notes.map((n) => `"${n}"`).join(', ')}.
These documents in Outputs/ were built from them (or cite them), so they may now be out of date: ${outs.map((o) => `"${o}"`).join(', ')}.
For each document: read the changed notes, then edit the document IN PLACE with the Edit tool so it reflects the changes. Make the smallest changes that do the job; keep its structure, wording, tables, headings and [[ID]] citations; do not rewrite parts the changes don't affect and do not create new files. If a document is already up to date, leave it alone. Do not modify anything under Notes/, Meetings/ or Templates/, and touch no other file in Outputs/. Do not invent facts: use "TBC" where the notes don't say. Finish with one sentence per document saying what changed (or that nothing needed to).`;
  const onEvent = (e) => emit(e); onEvent.attach = () => {};
  try { await llmRun(brain, { bin: CLAUDE_BIN, cwd: B.brainDir(brain), prompt, onEvent }); } catch (e) { emit({ type: 'error', message: 'Could not update the connected documents: ' + e.message }); }
  try { renderOutputs(brain, outs.map((o) => o.slice('Outputs/'.length))); } catch {}
}

async function streamClaude(req, res, brain, prompt, sessionKey, systemExtra, opts = {}) {
  try { B.ensureStructure(B.brainDir(brain), brain); B.syncIndex(brain); } catch {}
  try { return await streamClaudeRun(req, res, brain, prompt, sessionKey, systemExtra, opts); }
  finally { try { B.syncIndex(brain); } catch {} } // pick up whatever Claude created, moved or deleted
}
async function streamClaudeRun(req, res, brain, prompt, sessionKey, systemExtra, opts = {}) {
  const emit = sse(res);
  const avail = llm.check(CLAUDE_BIN);
  if (!avail.ok) { emit({ type: 'error', message: avail.message }); return res.end(); }
  const cwd = opts.root ? B.brainRoot(brain) : B.brainDir(brain); // the Assistant works from the whole brain (Documents/ + Assistant/)
  B.ensureStructure(B.brainDir(brain), brain);
  let child;
  let finished = false;
  res.on('close', () => { if (!finished && child) child.kill(); });
  let failed = false;
  const onEvent = (e) => { if (e.type === 'result' && e.isError) failed = true; emit(e); };
  onEvent.attach = (c) => (child = c);
  try {
    const { sessionId } = await llmRun(brain, { bin: CLAUDE_BIN, cwd, prompt, sessionId: sessionKey ? getSession(brain, sessionKey) : undefined, systemExtra, onEvent });
    if (sessionKey && sessionId && !failed) setSession(brain, sessionKey, sessionId);
    finished = true;
    return true;
  } catch (e) {
    finished = true;
    emit({ type: 'error', message: e.message });
    return false;
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}`);
  const p = decodeURIComponent(url.pathname);

  // Only accept requests addressed to localhost (blocks DNS-rebinding).
  const host = (req.headers.host || '').split(':')[0];
  if (!['localhost', '127.0.0.1'].includes(host)) return send(res, 403, { error: 'Forbidden' });
  if (req.method !== 'GET' && req.headers.origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.origin)) return send(res, 403, { error: 'Forbidden' });

  if (p === '/api/speech' && req.method === 'GET') return send(res, 200, { engine: B.uiState().speechEngine || 'apple', engines: speech.status() });
  if (p === '/api/speech/engine' && req.method === 'POST') { const { engine } = await readBody(req); if (!speech.ENGINES[engine]) throw B.httpError(400, 'Unknown engine'); B.setUiState({ speechEngine: engine }); return send(res, 200, { ok: true }); }
  if (p === '/api/speech/prepare' && req.method === 'POST') { const { engine } = await readBody(req); if (!speech.ENGINES[engine]) throw B.httpError(400, 'Unknown engine'); return send(res, 200, await speech.prepare(engine)); }
  if (p === '/api/ui-state' && req.method === 'GET') return send(res, 200, B.uiState());
  if (p === '/api/ui-state' && req.method === 'POST') { const body = await readBody(req); return send(res, 200, { ok: !!B.setUiState(body) }); }
  if (p === '/api/settings' && req.method === 'GET') return send(res, 200, B.settings());
  if (p === '/api/settings/root' && req.method === 'POST') {
    const { path: target, move, reset } = await readBody(req);
    return send(res, 200, B.changeRoot(reset ? B.DEFAULT_ROOT : target, !!move));
  }
  if (p === '/api/settings/choose' && req.method === 'POST') {
    // Browser fallback: native macOS folder picker. (The desktop app uses its own.)
    const out = await new Promise((resolve) => execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose where your brains are stored")'], { timeout: 300000 }, (err, so) => resolve(err ? null : so.trim().replace(/\/$/, ''))));
    return send(res, 200, { path: out });
  }
  if (p === '/api/status') { const a = llm.check(CLAUDE_BIN); return send(res, 200, { claude: !!CLAUDE_BIN, ai: a.ok, aiMessage: a.message || null, root: B.ROOT }); }
  if (p === '/api/llm' && req.method === 'GET') return send(res, 200, llm.publicState(CLAUDE_BIN));
  if (p === '/api/llm/save' && req.method === 'POST') { const b = await readBody(req); llm.save({ id: b.id, values: b.values, active: b.active === true, clear: b.clear === true }); return send(res, 200, llm.publicState(CLAUDE_BIN)); }
  if (p === '/api/llm/test' && req.method === 'POST') { const b = await readBody(req); return send(res, 200, await llm.test(b.id, b.values || {}, CLAUDE_BIN)); }
  if (p === '/api/brains' && req.method === 'GET') return send(res, 200, { brains: B.listBrains() });
  if (p === '/api/brains' && req.method === 'POST') {
    const { name } = await readBody(req);
    return send(res, 200, { name: B.createBrain((name || '').trim()) });
  }
  if (p === '/api/render' && req.method === 'POST') {
    const { markdown } = await readBody(req);
    return send(res, 200, { html: body(markdown || '', { safe: true }) });
  }

  // Rebuild a pinned section (e.g. the Solution Hub) by running its _build/build.py
  const sb = p.match(/^\/api\/brains\/([^/]+)\/section-build$/);
  if (sb && req.method === 'POST') {
    const brain = sb[1], { section = '' } = await readBody(req);
    if (!B.isSection(brain, section)) throw B.httpError(400, 'That is not a section of this brain');
    const dir = path.join(B.brainDir(brain), section, '_build');
    if (!fs.existsSync(path.join(dir, 'build.py'))) throw B.httpError(404, 'This section has no _build/build.py');
    if (building.has(brain + '/' + section)) throw B.httpError(409, 'It is already being rebuilt');
    building.add(brain + '/' + section);
    const t0 = Date.now();
    try {
      const run = (bin) => new Promise((resolve) => execFile(bin, ['build.py'], { cwd: dir, timeout: 180000, maxBuffer: 10 * 1024 * 1024 }, (err, so, se) => resolve({ err, out: String(so || '') + String(se || '') })));
      let last = null;
      for (const bin of [process.env.PYTHON, 'python3', '/usr/local/bin/managed_python3', '/usr/bin/python3'].filter(Boolean)) {
        const r = await run(bin);
        if (r.err && /ENOENT|no developer tools|xcode-select/i.test(String(r.err.code) + r.out)) { last = r; continue; } // that Python is not usable, try the next
        const lines = r.out.trim().split('\n').filter(Boolean);
        if (r.err) return send(res, 200, { ok: false, output: lines.slice(-15).join('\n') || String(r.err.message) });
        return send(res, 200, { ok: true, seconds: Math.round((Date.now() - t0) / 100) / 10, summary: lines.filter((l) => /^Built /.test(l)).pop() || lines.pop() || 'Done', output: lines.slice(-6).join('\n') });
      }
      return send(res, 200, { ok: false, output: process.env.SB_WEB ? 'Rebuilding a section runs Python, which a web browser cannot do. Use the Mac app (or run build.py on a computer that has Python) to rebuild it.' : 'Python 3 was not found on this Mac. Install it (xcode-select --install) or set the PYTHON environment variable.' + (last ? '\n' + last.out.trim().slice(0, 300) : '') });
    } finally { building.delete(brain + '/' + section); }
  }

  // ---- Assistant: recurring meetings, tasks, daily report (see lib/assistant.js) ----
  const as = p.match(/^\/api\/brains\/([^/]+)\/assistant(?:\/([a-z-]+))?$/);
  if (as) {
    const brain = as[1], sub = as[2] || '';
    B.safePath(brain, '');
    if (!sub && req.method === 'GET') return send(res, 200, assistant.load(brain));
    if (!sub && req.method === 'PUT') return send(res, 200, assistant.save(brain, await readBody(req)));
    if (sub === 'activity' && req.method === 'GET') return send(res, 200, assistant.activity(brain, url.searchParams.get('date') || ''));
    if (sub === 'tickets' && req.method === 'GET') { // Jira tickets a planner goal can link to (from the boards already pulled)
      const keys = String(url.searchParams.get('keys') || '').split(',').map((k) => k.trim()).filter(Boolean).slice(0, 300);
      if (keys.length) return send(res, 200, { connected: jira.connected(brain), tickets: jira.lookup(brain, keys) });
      return send(res, 200, { connected: jira.connected(brain), tickets: jira.searchTickets(brain, url.searchParams.get('q') || '') });
    }
    if (sub === 'reports' && req.method === 'GET') {
      const dir = B.safePath(brain, assistant.REPORTS); let names = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && fs.existsSync(path.join(dir, e.name, e.name + '.md'))).map((e) => e.name).sort().reverse(); } catch {}
      return send(res, 200, { reports: names.map((n) => ({ name: n, path: `${assistant.REPORTS}/${n}/${n}.md` })) });
    }
    if (sub === 'occurrence') {
      const q = req.method === 'GET' ? { seriesId: url.searchParams.get('seriesId'), date: url.searchParams.get('date'), create: false } : { ...(await readBody(req)), create: true };
      const series = assistant.findSeries(assistant.load(brain), q.seriesId);
      if (!series) throw B.httpError(404, 'That meeting is not in your list');
      return send(res, 200, assistant.occurrence(brain, series, q.date, q.create));
    }
    if (sub === 'talking-points' && req.method === 'POST') {
      const { seriesId, date } = await readBody(req);
      const state = assistant.load(brain), series = assistant.findSeries(state, seriesId);
      if (!series) throw B.httpError(404, 'That meeting is not in your list');
      const occ = assistant.occurrence(brain, series, date, true);
      const emit = sse(res), sub2 = (e) => emit(e); sub2.attach = () => {};
      const a = llm.check(CLAUDE_BIN);
      if (!a.ok) { emit({ type: 'error', message: a.message }); emit({ type: 'done', ok: false }); return res.end(); }
      emit({ type: 'stage', message: `Preparing talking points for "${series.name}" on ${date}` });
      let ok = true;
      try { await llmRun(brain, { bin: CLAUDE_BIN, cwd: B.brainRoot(brain), systemExtra: assistant.SYSTEM_EXTRA, prompt: assistant.talkingPointsPrompt(brain, state, series, date, occ), onEvent: sub2 }); }
      catch (e) { ok = false; emit({ type: 'error', message: e.message }); }
      const o = assistant.occurrence(brain, series, date, false);
      emit({ type: 'done', ok: ok && !!o.talking, path: o.talking, folder: o.folder });
      return res.end();
    }
    if (sub === 'extract-tasks' && req.method === 'POST') {
      const { folder } = await readBody(req);
      if (typeof folder !== 'string' || !/^Assistant\/Meetings\/[^/]+$/.test(folder) || !fs.existsSync(B.safePath(brain, folder))) throw B.httpError(400, 'Meeting not found');
      const a = llm.check(CLAUDE_BIN); if (!a.ok) throw B.httpError(400, a.message);
      let text = '', final = '';
      const onEvent = (e) => { if (e.type === 'text') text += e.text; else if (e.type === 'result' && e.text) final = e.text; }; onEvent.attach = () => {};
      await llmRun(brain, { bin: CLAUDE_BIN, cwd: B.brainRoot(brain), systemExtra: assistant.SYSTEM_EXTRA, prompt: assistant.extractTasksPrompt(assistant.load(brain), folder), onEvent, rules: { denyWrite: true } });
      return send(res, 200, { items: assistant.parseItems(final || text) });
    }
    if (sub === 'daily-report' && req.method === 'POST') {
      const { date, audience = '', instructions = '' } = await readBody(req);
      const emit = sse(res), sub2 = (e) => emit(e); sub2.attach = () => {};
      const fail = (message) => { emit({ type: 'error', message }); emit({ type: 'done', ok: false }); return res.end(); };
      const a = llm.check(CLAUDE_BIN); if (!a.ok) return fail(a.message);
      if (B.uiState().refNotes === '0') return fail('The daily report is built from your notes and meetings, but "Reference Notes in Output content" is turned off in Settings. Turn it on to create a report.');
      // bring the Jira boards up to date first, so the report reflects today's tickets (best effort: the last pull is used if Jira cannot be reached)
      try {
        const jc = jira.load(brain);
        if (jc.boards.length && jc.token) {
          emit({ type: 'stage', message: 'Refreshing your Jira boards…' });
          await jira.sync(brain, { onStage: () => {} });
        }
      } catch (e) { emit({ type: 'stage', message: `Could not refresh Jira (${e.message}). Using the last pull.` }); }
      const state = assistant.load(brain), act = assistant.activity(brain, date);
      B.ensureStructure(B.brainDir(brain), brain);
      const outsDir = B.safePath(brain, assistant.REPORTS, { write: true });
      fs.mkdirSync(outsDir, { recursive: true });
      const base = B.cleanName(`Daily Report ${date}`); let label = base, n = 1;
      while (fs.existsSync(path.join(outsDir, label)) || fs.existsSync(path.join(outsDir, label + '.md'))) label = `${base} (${++n})`;
      const outDirRel = `${assistant.REPORTS}/${label}`, outPath = `${outDirRel}/${label}.md`;
      fs.mkdirSync(B.safePath(brain, outDirRel, { write: true }), { recursive: true });
      emit({ type: 'stage', message: `Writing the daily report for ${date}: ${act.meetings.length} meeting(s), ${act.notes.length} note(s), ${act.documents.length} document(s), ${(act.jira || []).length} Jira change(s), ${act.tasksDone.length} task(s) done` });
      let ok = true;
      try { await llmRun(brain, { bin: CLAUDE_BIN, cwd: B.brainRoot(brain), systemExtra: assistant.SYSTEM_EXTRA, prompt: assistant.dailyReportPrompt(state, act, outPath, { audience, instructions }), onEvent: sub2 }); }
      catch (e) { ok = false; emit({ type: 'error', message: e.message }); }
      if (!fs.existsSync(B.safePath(brain, outPath))) { ok = false; try { fs.rmdirSync(B.safePath(brain, outDirRel, { write: true })); } catch {} }
      if (ok) { try { renderBeside(brain, outPath); } catch {} }
      emit({ type: 'done', ok, path: ok ? outPath : null });
      return res.end();
    }
  }

  // ---- Jira: pull a board's tickets into notes (see lib/jira.js) ----
  const jm = p.match(/^\/api\/brains\/([^/]+)\/jira(?:\/(test|boards|sync|board))?$/);
  if (jm) {
    const brain = jm[1], sub = jm[2] || '';
    B.safePath(brain, '');
    if (!sub && req.method === 'GET') return send(res, 200, jira.publicState(brain));
    if (!sub && req.method === 'PUT') return send(res, 200, jira.save(brain, await readBody(req)));
    if (sub === 'test' && req.method === 'POST') { const b = await readBody(req); try { return send(res, 200, await jira.test(brain, b)); } catch (e) { return send(res, 200, { ok: false, message: e.message }); } }
    if (sub === 'board' && req.method === 'GET') return send(res, 200, jira.boardData(brain, url.searchParams.get('id')));
    if (sub === 'boards' && req.method === 'POST') { const { q = '' } = await readBody(req); return send(res, 200, { boards: await jira.findBoards(brain, String(q).slice(0, 100)) }); }
    if (sub === 'sync' && req.method === 'POST') {
      const { boardId = 0, full = false } = await readBody(req);
      const emit = sse(res);
      try {
        const results = await jira.sync(brain, { boardId: Number(boardId) || 0, full: !!full, onStage: (message) => emit({ type: 'stage', message }) });
        emit({ type: 'done', ok: true, results });
      } catch (e) { emit({ type: 'error', message: e.message }); emit({ type: 'done', ok: false }); }
      return res.end();
    }
  }

  // ---- Brain tab: the project's reference documents (Brain/ in the brain folder) ----
  const km = p.match(/^\/api\/brains\/([^/]+)\/knowledge(?:\/(file))?$/);
  if (km) {
    const brain = km[1];
    B.safePath(brain, '');
    if (!km[2] && req.method === 'GET') { const idx = B.indexSummary(brain).files, ids = {}; for (const k of Object.keys(idx)) if (k.startsWith('Brain/')) ids[k] = idx[k].id; return send(res, 200, { tree: B.knowledgeTree(brain), ids }); }
    if (km[2] === 'file' && req.method === 'PUT') {
      // a document uploaded as a raw body (they can be large); text is extracted beside it so the AI can read PDFs and Word files
      let folder = String(url.searchParams.get('folder') || 'Brain').replace(/\/+$/, '');
      if (!/^Brain(\/[^.][^/]*)*$/.test(folder) || folder.includes('..')) throw B.httpError(400, 'Choose a folder inside Brain');
      fs.mkdirSync(B.safePath(brain, folder, { write: true }), { recursive: true });
      const clean = path.basename(String(url.searchParams.get('name') || '')).replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
      const ext = path.extname(clean), stem = path.basename(clean, ext);
      let rel = `${folder}/${clean}`, n = 1;
      while (fs.existsSync(B.safePath(brain, rel, { write: true }))) rel = `${folder}/${stem} (${++n})${ext}`;
      const full = B.safePath(brain, rel, { write: true });
      let size = 0;
      const MAX = 2 * 1024 ** 3;
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(full);
        req.on('data', (c) => { size += c.length; if (size > MAX) { req.destroy(); out.destroy(); reject(B.httpError(413, 'File is larger than 2 GB')); } });
        req.on('error', reject); out.on('error', reject); out.on('finish', resolve);
        req.pipe(out);
      }).catch((e) => { try { fs.rmSync(full, { force: true }); } catch {} throw e; });
      let extracted = null;
      if (!/\.(md|markdown|txt|csv|json|ya?ml|xml|html?|tsv|log)$/i.test(clean)) { try { extracted = await processUpload(brain, rel, full, ext); } catch {} }
      B.syncIndex(brain);
      return send(res, 200, { path: rel, name: path.basename(rel), size, extracted });
    }
  }

  const tm = p.match(/^\/api\/brains\/([^/]+)\/tidy-names$/);
  if (tm && req.method === 'POST') {
    const { apply = false } = await readBody(req);
    const dir = B.brainDir(tm[1]);
    B.ensureStructure(dir, tm[1]);
    B.syncIndex(tm[1]);
    return send(res, 200, tidy.tidy(dir, { apply: !!apply }));
  }

  const im = p.match(/^\/api\/brains\/([^/]+)\/index(?:\/(prefix))?$/);
  if (im) {
    const brain = im[1];
    if (!im[2] && req.method === 'GET') return send(res, 200, B.indexSummary(brain));
    if (im[2] && req.method === 'POST') {
      const { folder = '', code } = await readBody(req);
      return send(res, 200, B.setPrefix(brain, folder, code));
    }
  }

  const mm = p.match(/^\/api\/brains\/([^/]+)\/meetings(?:\/(file|notes))?$/);
  if (mm) {
    const brain = mm[1], sub = mm[2];
    if (!sub && req.method === 'GET') { B.ensureStructure(B.brainDir(brain), brain); return send(res, 200, { meetings: B.listMeetings(brain) }); }
    if (!sub && req.method === 'POST') {
      const { name } = await readBody(req);
      B.ensureStructure(B.brainDir(brain), brain);
      const { folder, label } = B.createMeeting(brain, name);
      B.syncIndex(brain);
      return send(res, 200, { folder, label });
    }
    const okFolder = (f) => typeof f === 'string' && /^(Assistant\/)?Meetings\/[^/]+$/.test(f) && fs.existsSync(B.safePath(brain, f)) && fs.statSync(B.safePath(brain, f)).isDirectory();
    if (sub === 'file' && req.method === 'PUT') {
      // raw body streamed to disk: recordings can be large
      const folder = url.searchParams.get('folder');
      if (!okFolder(folder)) throw B.httpError(400, 'Choose a meeting first');
      const clean = path.basename(String(url.searchParams.get('name') || '')).replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
      const ext = path.extname(clean), stem = path.basename(clean, ext), label = path.basename(folder);
      let rel = `${folder}/${clean}`, n = 1;
      if (clean === label + '.md') rel = `${folder}/${stem} (source)${ext}`;
      while (fs.existsSync(B.safePath(brain, rel, { write: true }))) rel = `${folder}/${stem} (${++n})${ext}`;
      const full = B.safePath(brain, rel, { write: true });
      let size = 0;
      const MAX = 4 * 1024 ** 3;
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(full);
        req.on('data', (c) => { size += c.length; if (size > MAX) { req.destroy(); out.destroy(); reject(B.httpError(413, 'File is larger than 4 GB')); } });
        req.on('error', reject); out.on('error', reject); out.on('finish', resolve);
        req.pipe(out);
      }).catch((e) => { try { fs.rmSync(full, { force: true }); } catch {} throw e; });
      const extracted = await processUpload(brain, rel, full, ext);
      B.syncIndex(brain);
      return send(res, 200, { path: rel, name: path.basename(rel), extracted });
    }
    if (sub === 'notes' && req.method === 'POST') {
      const { folder, instructions = '', updateNotes = false } = await readBody(req);
      if (!okFolder(folder)) throw B.httpError(400, 'Meeting not found');
      const label = path.basename(folder), notes = `${folder}/${label}.md`;
      const exists = fs.existsSync(B.safePath(brain, notes));
      const asst = folder.startsWith('Assistant/'), P = asst ? 'Documents/' : ''; // Assistant meetings are worked on from the whole brain
      let prompt = `MEETING NOTES TASK. Write the meeting notes for "${folder}".

1. List every file in "${folder}" and read them all. Transcripts (.txt, .vtt, .srt, .md, .pdf) can be read directly. For Word/other documents and videos a ".extracted.txt" sits beside the original: read it (for videos it lists sampled frame images: read those too). Audio recordings (.m4a, .mp3, .wav ...) and videos are transcribed automatically on this Mac: read the ".extracted.txt" beside them (it can contain recognition mistakes, so cross-check names against "${P}Project Overview.md" and flag anything doubtful). If a recording has no transcript (it says it could not be transcribed), say so clearly in the notes instead of guessing, and do not treat an audio file you cannot read as content.
2. Read "${P}Project Overview.md" for context (names, roles, terminology).
3. ${exists ? `"${notes}" already exists: update it with anything new from the sources and keep any edits the user made.` : `Create "${notes}".`} Use this structure: "# <meeting name>" (without the number code), then Date, Attendees, Summary (3-5 lines), Key discussion points, Decisions, Action items (a table: Owner | Action | Due), Open questions, Sources (the file names). Use only what the sources say; write "TBC" where something is unknown. Do not invent attendees, dates or decisions.
4. Do not modify or delete the uploaded source files.${updateNotes ? `\n5. Then record the lasting facts, decisions and actions in the right notes under ${P}Notes/ (search first, prefer updating an existing note; use plain file names, no codes), and link back to the meeting notes.` : '\n5. Do not change anything outside this meeting folder.'}
${instructions ? `\nExtra instructions from the user:\n${String(instructions).slice(0, 4000)}\n` : ''}
When done, reply with two or three sentences: what you wrote and any gaps (for example "audio only, no transcript").`;
      if (updateNotes) prompt += NOTE_RULE;
      await streamClaude(req, res, brain, prompt, null, asst ? assistant.SYSTEM_EXTRA : undefined, { root: asst });
      return res.end();
    }
  }

  let m = p.match(/^\/api\/brains\/([^/]+)\/(tree|file|folder|move|copy|chat|reset-chat|build|render-html|upload)$/);
  if (m) {
    const brain = m[1];
    const action = m[2];
    if (action === 'tree') return send(res, 200, B.brainTree(brain));

    if (action === 'file') {
      const rel = url.searchParams.get('path') || '';
      if (req.method === 'GET') {
        const full = B.safePath(brain, rel);
        if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return send(res, 404, { error: 'Not found' });
        const ext = path.extname(full).toLowerCase();
        if (url.searchParams.get('raw')) return send(res, 200, fs.readFileSync(full), MIME[ext] || 'application/octet-stream');
        let rich = null; try { rich = JSON.parse(fs.readFileSync(richFile(brain, rel), 'utf8')); } catch {}
        return send(res, 200, { path: rel, content: fs.readFileSync(full, 'utf8'), rich });
      }
      const full = B.safePath(brain, rel, { write: true });
      if (req.method === 'PUT') {
        const { content, rich } = await readBody(req);
        const existed = fs.existsSync(full);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content ?? '');
        if (rich === null) rmRich(brain, rel); else if (rich && typeof rich === 'object') { const rf = richFile(brain, rel); fs.mkdirSync(path.dirname(rf), { recursive: true }); fs.writeFileSync(rf, JSON.stringify(rich)); }
        if (existed) B.scheduleIndex(brain); else B.syncIndex(brain);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST') {
        if (fs.existsSync(full)) throw B.httpError(409, 'File already exists');
        const { content } = await readBody(req);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content ?? '');
        B.syncIndex(brain);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'DELETE') {
        if (B.isProtected(rel)) throw B.httpError(400, 'That is part of the brain\'s fixed structure and cannot be deleted');
        if (!fs.existsSync(full)) throw B.httpError(404, 'Not found');
        fs.rmSync(full, { recursive: true });
        for (const suf of ['.extracted.txt', '.frames']) { try { fs.rmSync(full + suf, { recursive: true, force: true }); } catch {} }
        rmRich(brain, rel);
        B.syncIndex(brain);
        return send(res, 200, { ok: true });
      }
    }

    if (action === 'folder' && req.method === 'POST') {
      const { path: rel } = await readBody(req);
      fs.mkdirSync(B.safePath(brain, rel, { write: true }), { recursive: true });
      B.syncIndex(brain);
      return send(res, 200, { code: (B.indexSummary(brain).folders[rel] || {}).code });
    }

    if ((action === 'move' || action === 'copy') && req.method === 'POST') {
      const { from, to } = await readBody(req);
      const a = B.safePath(brain, from, { write: true }), b = B.safePath(brain, to, { write: true });
      if (action === 'move' && B.isProtected(from)) throw B.httpError(403, 'That is part of the brain\'s fixed structure and cannot be moved or renamed');
      if (B.isProtected(to)) throw B.httpError(409, 'That name is reserved');
      if (!fs.existsSync(a)) throw B.httpError(404, 'Source not found');
      if (fs.existsSync(b)) throw B.httpError(409, `"${path.basename(b)}" already exists there`);
      if (b === a || b.startsWith(a + path.sep)) throw B.httpError(400, 'Cannot put a folder inside itself');
      fs.mkdirSync(path.dirname(b), { recursive: true });
      const doIt = (x, y) => (action === 'move' ? fs.renameSync(x, y) : fs.cpSync(x, y, { recursive: true }));
      doIt(a, b);
      for (const [x, y] of [[richFile(brain, from), richFile(brain, to)], [richDir(brain, from), richDir(brain, to)]]) { try { if (fs.existsSync(x) && !fs.existsSync(y)) { fs.mkdirSync(path.dirname(y), { recursive: true }); if (action === 'move') fs.renameSync(x, y); else fs.cpSync(x, y, { recursive: true }); } } catch {} }
      // keep an attachment's extracted text / video frames next to it
      for (const suf of ['.extracted.txt', '.frames']) if (fs.existsSync(a + suf) && !fs.existsSync(b + suf)) doIt(a + suf, b + suf);
      if (action === 'move' && !/^(Brain|Assistant|Jira)\//.test(from + '') && !/^(Brain|Assistant|Jira)\//.test(to + '')) B.indexMoved(brain, from, to); else B.syncIndex(brain); // renames keep IDs, moves between folders get new ones
      return send(res, 200, { ok: true });
    }

    if (action === 'reset-chat' && req.method === 'POST') { setSession(brain, 'chat', null); return send(res, 200, { ok: true }); }

    if (action === 'chat' && req.method === 'POST') {
      const { message = '', attachments = [], file = '', syncOutputs: doSync = true } = await readBody(req);
      if (!message.trim() && !attachments.length) throw B.httpError(400, 'Empty message');
      let prompt = message.trim() || 'Please review the attached file(s) and update the notes with anything worth keeping.';
      if (attachments.length) {
        const lines = attachments.map((a) => {
          if (!/^Notes\/Attachments\/[^/]+$/.test(a.path || '')) throw B.httpError(400, 'Bad attachment');
          B.safePath(brain, a.path);
          return `- ${a.path}` + (a.extracted ? `  (extracted text / frame list: ${a.extracted})` : '');
        });
        prompt += `\n\n[The user attached ${attachments.length} file(s), saved in this brain. Read them with the Read tool before answering (images and PDFs can be read directly; for long PDFs read in page ranges). Analyse the content, update the relevant notes, and link to the attachment from the note, e.g. [name](Attachments/file.ext).]\n${lines.join('\n')}`;
      }
      let openFile = '';
      if (file && !/^Assistant\//.test(file)) {
        if (!/^(Project Overview\.md|(Notes|Meetings|Outputs|Templates)\/.+\.(md|markdown|txt))$/i.test(file) || !fs.existsSync(B.safePath(brain, file))) throw B.httpError(400, 'That file is not available');
        openFile = file;
        prompt += `\n\n[The user has "${file}" open in the editor. Treat it as the document they mean by "this", "it" or "here" unless they clearly mean something else. Read it first. When they ask for changes, edit THAT file in place with the Edit tool (smallest change that does the job, everything else untouched). Do not create a copy.]`;
      }
      prompt += NOTE_RULE;
      if (openFile.startsWith('Outputs/')) prompt += `\n[Exception to the Outputs/ rule above: "${openFile}" is the open document, so you MAY edit that one file in place. Touch nothing else in Outputs/.]`;
      const before = noteStamps(brain);
      const ok = await streamClaude(req, res, brain, prompt, 'chat');
      if (ok && doSync !== false && !openFile.startsWith('Outputs/')) {
        try {
          const changed = changedNotes(before, noteStamps(brain));
          const map = changed.length ? connectedOutputs(brain, changed) : {};
          if (Object.keys(map).length) await syncOutputs(res, brain, changed, map);
        } catch (e) { console.error('output sync:', e.message); }
      }
      if (/^Outputs\/.+\.md$/i.test(openFile)) { try { renderOutputs(brain, [openFile.slice('Outputs/'.length)]); } catch {} } // keep the HTML page in step
      return res.end();
    }

    if (action === 'upload' && req.method === 'POST') {
      const { name, data } = await readBody(req);
      if (!name || typeof data !== 'string') throw B.httpError(400, 'Bad upload');
      const clean = path.basename(String(name)).replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
      const ext = path.extname(clean), stem = path.basename(clean, ext);
      let rel = `Notes/Attachments/${clean}`, n = 1;
      while (fs.existsSync(B.safePath(brain, rel, { write: true }))) rel = `Notes/Attachments/${stem} (${++n})${ext}`;
      const full = B.safePath(brain, rel, { write: true });
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, Buffer.from(data, 'base64'));
      const extracted = await processUpload(brain, rel, full, ext);
      B.syncIndex(brain);
      return send(res, 200, { path: rel, name: path.basename(rel), extracted });
    }

    if (action === 'render-html' && req.method === 'POST') {
      const { files } = await readBody(req);
      const only = (Array.isArray(files) ? files : []).filter((f) => typeof f === 'string' && /^Outputs\//.test(f) && /\.md$/i.test(f)).map((f) => f.slice('Outputs/'.length));
      return send(res, 200, { files: renderOutputs(brain, only) });
    }

    if (action === 'build' && req.method === 'POST') {
      const { name = '', template = '', instructions = '', reference = '' } = await readBody(req);
      const docName = String(name).trim();
      if (!docName) throw B.httpError(400, 'Give the document a name');
      if (reference) { if (!/^(Notes|Meetings)\/.+\.md$/i.test(reference) || !fs.existsSync(B.safePath(brain, reference))) throw B.httpError(400, 'Key reference not found'); }
      if (!template && !reference && !String(instructions).trim()) throw B.httpError(400, 'Choose a template or describe what the document should contain');
      if (template) { if (!/^Templates\/[^/].*\.md$/.test(template)) throw B.httpError(400, 'Bad template'); B.safePath(brain, template); }
      B.ensureStructure(B.brainDir(brain), brain);
      const emit = sse(res);
      const outsDir = B.safePath(brain, 'Outputs', { write: true });
      fs.mkdirSync(outsDir, { recursive: true });
      // every document gets its own folder in Outputs (created first), and the .md and its .html page go inside it
      const base = B.cleanName(docName) || 'Document'; let label = base, n = 1;
      while (fs.existsSync(path.join(outsDir, label)) || fs.existsSync(path.join(outsDir, label + '.md'))) label = `${base} (${++n})`;
      const outDirRel = `Outputs/${label}`, outPath = `${outDirRel}/${label}.md`;
      fs.mkdirSync(B.safePath(brain, outDirRel, { write: true }), { recursive: true });
      emit({ type: 'stage', message: `Building "${docName}" → ${outPath}` });
      const user = String(instructions).trim().slice(0, 8000);
      const useNotes = B.uiState().refNotes !== '0'; // Settings → Reference Notes in Output content (read now, at build time)
      const common = `1. ${reference ? `The KEY REFERENCE for this document is "${reference}". Read it first and in full, treat it as the primary source and build the document around it. Use Project Overview.md and the other notes only for context and to fill gaps. ` : ''}Read "Project Overview.md" and every relevant file under Notes/ and Meetings/ (use Glob and Grep to find them all; read the ones that matter in full).
2. ${template ? `Read the template ${template}. Follow its structure, headings, tables and numbering exactly. Obey any instruction comments in it, and remove those <!-- comments --> from the output.` : `No template was chosen: design a clear, professional structure that suits the document (title, short summary up front, headed sections, tables where they help) following the user's instructions below.`}
3. Write the finished document to "${outPath}" (use exactly this path) with the title "${docName}". Use the notes only. Do not invent facts: where the notes don't cover something, write "TBC" and list it under open questions. Set date fields to today.
4. Placeholders: text written as {{Name}} (double curly braces) marks a value to fill in. Replace EVERY {{placeholder}} in the document with the real value from the notes (the text inside the braces says what belongs there). If the notes don't give it, write TBC instead. No {{…}} may remain in the finished document.
5. Prefer concise wording over copying notes wholesale. When a statement rests on a particular note, cite it with its file ID in double square brackets, e.g. [[EC-03]] (look IDs up in Index/Files.csv). The app turns these into labelled references.
6. Do not modify anything under Notes/, Meetings/ or Templates/.`;
      const prompt = `BUILD DOCUMENT TASK. This is the one task where you write into Outputs/. Compile the document "${docName}" from the project's notes.

${common}
${useNotes ? '' : `\nNOTES SETTING (this overrides items 1, 3 and 5 above): the user has turned OFF "Reference Notes in Output content". Do NOT read, search or cite anything under Notes/ or Meetings/${reference ? ` (the only exception is the key reference "${reference}", which you may read; still do not cite it with an [[ID]])` : ''}. Build the document only from Project Overview.md, the template and the user's instructions. Where those do not cover something, write "TBC". Do not add [[ID]] citations.\n`}
${user ? `\nInstructions from the user for this document:\n${user}\n` : ''}
When done, reply with one or two sentences summarising what you wrote and the main gaps.`;
      const sub = (e) => emit(e);
      sub.attach = () => {};
      let ok = true;
      try {
        const { code } = await llmRun(brain, { noKnowledge: !useNotes, bin: CLAUDE_BIN, cwd: B.brainDir(brain), prompt, onEvent: sub, rules: useNotes ? {} : { denyRead: ['Notes/', 'Meetings/'], allowRead: reference ? [reference] : [] } });
        if (!fs.existsSync(B.safePath(brain, outPath))) { ok = false; emit({ type: 'error', message: `No document was produced (exit ${code})` }); }
      } catch (e) { ok = false; emit({ type: 'error', message: e.message }); }
      if (!ok) { try { fs.rmdirSync(B.safePath(brain, outDirRel, { write: true })); } catch {} } // nothing was written: do not leave an empty folder behind
      if (ok) {
        emit({ type: 'stage', message: 'Rendering HTML page' });
        const files = renderOutputs(brain, [outPath.slice('Outputs/'.length)]);
        B.syncIndex(brain);
        if (reference) recordOutputSource(brain, outPath, reference);
        emit({ type: 'done', ok, markdown: [outPath], html: files });
      } else { emit({ type: 'done', ok: false, markdown: [], html: [] }); }
      return res.end();
    }
  }

  // View compiled/any brain file: /view/<brain>/<path>
  m = p.match(/^\/view\/([^/]+)\/(.+)$/);
  if (m) {
    const full = B.safePath(m[1], m[2]);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return send(res, 404, 'Not found', 'text/plain');
    if (path.extname(full).toLowerCase() === '.html') {
      try { return send(res, 200, inlineAssets(fs.readFileSync(full, 'utf8'), full, m[1]), MIME['.html']); } catch {}
    }
    return send(res, 200, fs.readFileSync(full), MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
  }

  // Third-party browser libs served from node_modules
  const LIBS = { '/vendor/marked.js': 'marked/lib/marked.umd.js', '/vendor/turndown.js': 'turndown/lib/turndown.browser.umd.js', '/vendor/turndown-gfm.js': 'turndown-plugin-gfm/dist/turndown-plugin-gfm.js' };
  if (LIBS[p]) return send(res, 200, fs.readFileSync(path.join(__dirname, 'node_modules', LIBS[p])), 'text/javascript');

  // Static UI
  const rel = p === '/' ? 'index.html' : p.slice(1);
  const full = path.resolve(PUBLIC, rel);
  if (full.startsWith(PUBLIC + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile())
    return send(res, 200, fs.readFileSync(full), MIME[path.extname(full)] || 'application/octet-stream');
  return send(res, 404, { error: 'Not found' });
}

function start(port = PORT) {
  B.ensureRoot();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) return res.end();
      send(res, e.status || 500, { error: e.message });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => resolve(server));
  });
}

module.exports = { start, handle, B, CLAUDE_BIN };

if (require.main === module) {
  start().then((s) => {
    console.log(`Second Brain: http://localhost:${s.address().port}`);
    console.log(`Brains folder: ${B.ROOT}`);
    console.log(`Claude: ${CLAUDE_BIN || 'NOT FOUND (chat/build disabled)'}`);
  });
}

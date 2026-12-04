// Which AI the app talks to. Default: Claude Code (the user's own Claude login). Colleagues can instead connect their own
// Claude API key, OpenAI (ChatGPT) key, Google Gemini key, an Azure OpenAI deployment, or any OpenAI-compatible endpoint.
// Every provider is driven the same way: the model gets a small set of file tools (Read, Write, Edit, Glob, Grep) that are
// limited to the open brain, and the events come out in the same shape as lib/claude.js so the rest of the app does not care.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const claude = require('./claude');
const B = require('./brains');

// ---------- the providers the settings screen offers ----------
const F = (name, label, extra = {}) => ({ name, label, ...extra });
const PROVIDERS = {
  'claude-code': { name: 'Claude Code (your Claude login)', note: 'Uses the Claude Code app already signed in on this Mac. No key needed. This is the default.', fields: [] },
  anthropic: { name: 'Claude API key', note: 'Create a key in the Anthropic Console (console.anthropic.com → API keys).', fields: [F('key', 'API key', { secret: true, placeholder: 'sk-ant-…' }), F('model', 'Model', { def: 'claude-sonnet-5-5' })] },
  openai: { name: 'OpenAI (ChatGPT) API key', note: 'A ChatGPT subscription is not an API key. Create one at platform.openai.com → API keys (billed separately).', fields: [F('key', 'API key', { secret: true, placeholder: 'sk-…' }), F('model', 'Model', { def: 'gpt-5' })] },
  gemini: { name: 'Google Gemini API key', note: 'Create a key in Google AI Studio (aistudio.google.com → Get API key).', fields: [F('key', 'API key', { secret: true, placeholder: 'AIza…' }), F('model', 'Model', { def: 'gemini-2.5-pro' })] },
  azure: { name: 'Azure OpenAI (Microsoft)', note: 'For organisations with Azure OpenAI / Microsoft Foundry. Microsoft 365 Copilot and GitHub Copilot chat cannot be connected with a key; Azure OpenAI is the Microsoft route.', fields: [F('endpoint', 'Endpoint', { placeholder: 'https://your-resource.openai.azure.com' }), F('deployment', 'Deployment name'), F('key', 'API key', { secret: true }), F('apiVersion', 'API version', { def: '2024-10-21' })] },
  custom: { name: 'Other (OpenAI-compatible)', note: 'Any service that speaks the OpenAI chat API: OpenRouter, Mistral, Groq, a company gateway, Ollama on your own machine…', fields: [F('baseUrl', 'Base URL', { placeholder: 'https://api.example.com/v1' }), F('key', 'API key (leave empty if none)', { secret: true }), F('model', 'Model')] },
};
const REQUIRED = { anthropic: ['key', 'model'], openai: ['key', 'model'], gemini: ['key', 'model'], azure: ['endpoint', 'deployment', 'key'], custom: ['baseUrl', 'model'] };
const SECRET = (id) => (PROVIDERS[id] ? PROVIDERS[id].fields.filter((f) => f.secret).map((f) => f.name) : []);

// ---------- saved connection (config file, readable only by the user) ----------
const cfg = () => { const c = B.llmConfig(); return { active: c.active || 'claude-code', providers: c.providers || {} }; };
function publicState(claudeBin) {
  const c = cfg();
  return {
    active: c.active, claudeCodeFound: !!claudeBin,
    providers: Object.entries(PROVIDERS).map(([id, p]) => {
      const v = c.providers[id] || {}, values = {}, saved = {};
      for (const f of p.fields) { if (f.secret) saved[f.name] = !!v[f.name]; else values[f.name] = v[f.name] != null ? v[f.name] : (f.def || ''); }
      const configured = id === 'claude-code' ? !!claudeBin : (REQUIRED[id] || []).every((n) => !!(v[n] || (p.fields.find((f) => f.name === n) || {}).def));
      return { id, name: p.name, note: p.note, fields: p.fields, values, saved, configured };
    }),
  };
}
function save({ id, values = {}, active, clear }) {
  if (!PROVIDERS[id]) throw B.httpError(400, 'Unknown provider');
  const c = cfg(), cur = c.providers[id] || {}, next = {};
  if (!clear) {
    for (const f of PROVIDERS[id].fields) {
      let v = values[f.name]; if (typeof v !== 'string') v = undefined;
      if (f.secret) next[f.name] = v ? v.trim() : cur[f.name] || ''; // empty = keep what is saved
      else next[f.name] = (v != null ? v : cur[f.name] != null ? cur[f.name] : f.def || '').trim();
    }
    c.providers[id] = next;
  } else delete c.providers[id];
  if (active === true && !clear) c.active = id; else if (clear && c.active === id) c.active = 'claude-code';
  B.setLlmConfig(c);
  return publicState();
}
const merged = (id, values = {}) => { // saved values with whatever the form currently holds on top
  const cur = (cfg().providers[id]) || {}, out = { ...cur };
  for (const f of (PROVIDERS[id] || { fields: [] }).fields) { const v = values[f.name]; if (typeof v === 'string' && (v.trim() || !f.secret)) out[f.name] = v.trim(); if (out[f.name] == null || out[f.name] === '') { if (f.def) out[f.name] = f.def; } }
  return out;
};

// ---------- tools the model can use (same names as Claude Code's, limited to one brain) ----------
const WRITE_TOP = new Set(['Project Overview.md', 'Notes', 'Templates', 'Meetings', 'Outputs']);
const BINARY = /\.(png|jpe?g|gif|webp|pdf|docx?|pptx?|xlsx?|zip|mp3|m4a|wav|mp4|mov|webm|ico|icns|dmg)$/i;
const TEXTY = /\.(md|markdown|txt|csv|json|html?|css|js|ya?ml|xml|py|tsv|log|vtt|srt)$/i;
const TOOLS = [
  { name: 'Read', description: 'Read a text file from the brain. Path is relative to the brain folder, for example "Notes/Risks.md".', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
  { name: 'Write', description: 'Create or overwrite a file with the given full content. Creates folders as needed.', parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] } },
  { name: 'Edit', description: 'Replace an exact piece of text in an existing file. old_string must match exactly once (or set replace_all).', parameters: { type: 'object', properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['file_path', 'old_string', 'new_string'] } },
  { name: 'Glob', description: 'List files matching a glob pattern such as "Notes/**/*.md".', parameters: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] } },
  { name: 'Grep', description: 'Search text files for a regular expression (case-insensitive). Optional "path" limits it to a folder or file.', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } },
];
function walk(root, start, out, limit = 4000) {
  let es; try { es = fs.readdirSync(start, { withFileTypes: true }); } catch { return; }
  for (const e of es) {
    if (out.length >= limit) return;
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name.endsWith('.frames')) continue;
    const full = path.join(start, e.name);
    if (e.isDirectory()) walk(root, full, out, limit); else out.push(path.relative(root, full).split(path.sep).join('/'));
  }
}
const globRe = (g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*') + '$');

function runTool(cwd, name, input, rules, extra) {
  const resolve = (p) => {
    // the Brain tab's reference folder is readable by its absolute path (never writable)
    if (extra && path.isAbsolute(String(p || ''))) { const f = path.resolve(String(p)); if (f === extra || f.startsWith(extra + path.sep)) { const rel = path.relative(extra, f).split(path.sep).join('/'); if (rel.split('/').some((s) => s.startsWith('.'))) throw new Error('Hidden files are not available.'); return { full: f, rel, root: extra, ext: true }; } }
    const full = path.resolve(cwd, String(p || '').replace(/^\.?\//, ''));
    if (full !== cwd && !full.startsWith(cwd + path.sep)) throw new Error('That path is outside this brain.');
    const rel = path.relative(cwd, full).split(path.sep).join('/');
    if (rel.split('/').some((s) => s.startsWith('.'))) throw new Error('Hidden files are not available.');
    return { full, rel, root: cwd };
  };
  const denied = (rel) => (rules.denyRead || []).some((d) => rel === d.replace(/\/$/, '') || rel.startsWith(d.replace(/\/?$/, '/'))) && !(rules.allowRead || []).includes(rel);
  try {
    if (name === 'Read') {
      const { full, rel, root, ext } = resolve(input.file_path);
      if (!ext && denied(rel)) return 'Error: the user turned off "Reference Notes in Output content", so notes cannot be read for this task.';
      if (!fs.existsSync(full)) return `Error: ${rel} does not exist.`;
      if (fs.statSync(full).isDirectory()) { const l = []; walk(root, full, l, 300); return (ext ? l.map((x) => path.join(root, x)) : l).join('\n') || '(empty folder)'; }
      if (BINARY.test(rel)) return `Error: ${rel} is a binary file and cannot be read. If it is an attachment, look for "${rel}.extracted.txt" beside it.`;
      const t = fs.readFileSync(full, 'utf8');
      return t.length > 150000 ? t.slice(0, 150000) + `\n\n[truncated: ${t.length - 150000} more characters]` : t || '(empty file)';
    }
    if (name === 'Write' || name === 'Edit') {
      const { full, rel, ext } = resolve(input.file_path);
      if (ext) return 'Error: the reference knowledge folder is read-only. Do not change it.';
      if (rules.denyWrite) return 'Error: this task is read-only; do not create or change files.';
      // the working folder is either Documents/ itself or the whole brain (Documents/ + Assistant/)
      const parts = rel.split('/'), rootMode = fs.existsSync(path.join(cwd, 'Assistant')) && fs.existsSync(path.join(cwd, 'Documents')), inAsst = parts[0] === 'Assistant', inner = parts[0] === 'Documents' ? parts.slice(1) : inAsst ? [] : parts, top = inner[0];
      if (rootMode && !['Documents', 'Assistant'].includes(parts[0])) return `Error: this brain has two folders, Documents/ and Assistant/. Use the full path, for example Documents/${rel}.`;
      const okAsst = inAsst && ['Meetings', 'Reports'].includes(parts[1]) && parts.length > 2;
      if (!okAsst && (!top || !WRITE_TOP.has(top) || top === 'Index')) return `Error: you may only write inside Project Overview.md, Notes/, Templates/, Meetings/ or Outputs/ of Documents, or Assistant/Meetings and Assistant/Reports (not ${rel}).`;
      if (name === 'Write') {
        if (typeof input.content !== 'string') return 'Error: content must be text.';
        fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, input.content);
        return `Wrote ${input.content.length} characters to ${rel}.`;
      }
      if (!fs.existsSync(full)) return `Error: ${rel} does not exist (use Write to create it).`;
      const t = fs.readFileSync(full, 'utf8'), a = String(input.old_string == null ? '' : input.old_string);
      if (!a) return 'Error: old_string is empty.';
      const n = t.split(a).length - 1;
      if (!n) return 'Error: old_string was not found. It must match the file exactly, including spaces and line breaks.';
      if (n > 1 && !input.replace_all) return `Error: old_string appears ${n} times. Include more surrounding text so it is unique, or set replace_all.`;
      fs.writeFileSync(full, input.replace_all ? t.split(a).join(String(input.new_string)) : t.replace(a, () => String(input.new_string)));
      return `Edited ${rel} (${input.replace_all ? n : 1} replacement${n > 1 && input.replace_all ? 's' : ''}).`;
    }
    if (name === 'Glob') {
      const pat = String(input.pattern || '**/*');
      if (extra && path.isAbsolute(pat) && (pat === extra || pat.startsWith(extra + path.sep))) { // searching the reference knowledge folder
        const all = []; walk(extra, extra, all); const re = globRe(path.relative(extra, pat).split(path.sep).join('/') || '**/*');
        return all.filter((f) => re.test(f)).slice(0, 300).map((f) => path.join(extra, f)).join('\n') || '(no files match)';
      }
      const all = []; walk(cwd, cwd, all); const re = globRe(pat.replace(/^\.?\//, ''));
      const hit = all.filter((f) => re.test(f) && !denied(f)).slice(0, 300);
      return hit.join('\n') || '(no files match)';
    }
    if (name === 'Grep') {
      let re; try { re = new RegExp(String(input.pattern), 'i'); } catch { return 'Error: that is not a valid regular expression.'; }
      const target = input.path ? resolve(input.path) : { full: cwd, root: cwd }, base = target.full, all = [], broot = target.root || cwd, shown = (r) => (target.ext ? path.join(broot, r) : r);
      if (fs.existsSync(base) && fs.statSync(base).isFile()) all.push(path.relative(broot, base).split(path.sep).join('/')); else walk(broot, base, all);
      const out = [];
      for (const rel of all) {
        if (out.length >= 80) break;
        if (!TEXTY.test(rel) || (!target.ext && denied(rel))) continue;
        let t; try { t = fs.readFileSync(path.join(broot, rel), 'utf8'); } catch { continue; }
        t.split('\n').forEach((line, i) => { if (out.length < 80 && re.test(line)) out.push(`${shown(rel)}:${i + 1}: ${line.trim().slice(0, 200)}`); });
      }
      return out.join('\n') || '(no matches)';
    }
    return `Error: unknown tool ${name}.`;
  } catch (e) { return 'Error: ' + e.message; }
}

// ---------- plumbing ----------
async function* sseData(resp) {
  const dec = new TextDecoder(); let buf = '';
  for await (const chunk of resp.body) {
    buf += dec.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
      if (data) yield data;
    }
  }
}
async function post(url, headers, body, signal) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal }); }
  catch (e) { if (signal && signal.aborted) throw new Error('Cancelled'); throw new Error(`Could not reach the AI service (${e.cause && e.cause.code ? e.cause.code : e.message}). Check the address and your network.${typeof process !== 'undefined' && process.env && process.env.SB_WEB ? ' In a browser this can also mean the service does not allow requests from web pages (CORS) or your company network blocks it.' : ''}`); }
  if (!r.ok) {
    const t = await r.text().catch(() => ''); let m = t;
    try { const j = JSON.parse(t); m = (j.error && (j.error.message || j.error)) || j.message || (Array.isArray(j) && j[0] && j[0].error && j[0].error.message) || t; } catch {}
    throw new Error(`${r.status === 401 || r.status === 403 ? 'The AI service rejected the key (' + r.status + '). ' : ''}${String(typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 400)}`);
  }
  return r;
}
const parseArgs = (s) => { if (s && typeof s === 'object') return s; try { return s ? JSON.parse(s) : {}; } catch { return null; } };

// ---------- the three wire formats ----------
const ADAPTERS = {
  anthropic: {
    start: (conf, system, history, prompt, tools) => ({ conf, system, tools, messages: [...history.map((h) => ({ role: h.role, content: h.text })), { role: 'user', content: prompt }] }),
    async step(st, onEvent, signal) {
      const base = (st.conf.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '');
      const body = { model: st.conf.model, max_tokens: 16000, system: st.system, messages: st.messages, stream: true };
      if (st.tools.length) body.tools = st.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
      const r = await post(base + '/v1/messages', { 'x-api-key': st.conf.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }, body, signal);
      const blocks = []; let stop = '';
      for await (const data of sseData(r)) {
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        if (ev.type === 'content_block_start') blocks[ev.index] = ev.content_block.type === 'tool_use' ? { type: 'tool_use', id: ev.content_block.id, name: ev.content_block.name, json: '' } : { type: 'text', text: '' };
        else if (ev.type === 'content_block_delta' && blocks[ev.index]) {
          const d = ev.delta;
          if (d.type === 'text_delta') { blocks[ev.index].text += d.text; onEvent({ type: 'text', text: d.text }); }
          else if (d.type === 'input_json_delta') blocks[ev.index].json += d.partial_json;
        } else if (ev.type === 'message_delta' && ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason;
        else if (ev.type === 'error') throw new Error((ev.error && ev.error.message) || 'The AI service reported an error');
      }
      const done = blocks.filter(Boolean);
      const calls = done.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: parseArgs(b.json || '{}') }));
      st.messages.push({ role: 'assistant', content: done.map((b) => (b.type === 'text' ? { type: 'text', text: b.text } : { type: 'tool_use', id: b.id, name: b.name, input: parseArgs(b.json || '{}') || {} })).filter((b) => b.type !== 'text' || b.text) });
      return { text: done.filter((b) => b.type === 'text').map((b) => b.text).join(''), calls, truncated: stop === 'max_tokens' };
    },
    addResults(st, calls, outs) { st.messages.push({ role: 'user', content: calls.map((c, i) => ({ type: 'tool_result', tool_use_id: c.id, content: outs[i] })) }); },
  },
  openai: { // OpenAI, Azure OpenAI and anything OpenAI-compatible
    start: (conf, system, history, prompt, tools, kind) => ({ conf, kind, tools, messages: [{ role: 'system', content: system }, ...history.map((h) => ({ role: h.role, content: h.text })), { role: 'user', content: prompt }] }),
    async step(st, onEvent, signal) {
      const c = st.conf; let url, headers;
      if (st.kind === 'azure') { url = `${c.endpoint.replace(/\/$/, '')}/openai/deployments/${encodeURIComponent(c.deployment)}/chat/completions?api-version=${encodeURIComponent(c.apiVersion || '2024-10-21')}`; headers = { 'api-key': c.key }; }
      else { url = `${(c.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`; headers = c.key ? { Authorization: 'Bearer ' + c.key } : {}; }
      const body = { messages: st.messages, stream: true };
      if (st.kind !== 'azure') body.model = c.model;
      if (st.tools.length) body.tools = st.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
      const r = await post(url, headers, body, signal);
      let text = ''; const tc = []; let finish = '';
      for await (const data of sseData(r)) {
        if (data === '[DONE]') break;
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        if (ev.error) throw new Error(ev.error.message || 'The AI service reported an error');
        const ch = ev.choices && ev.choices[0]; if (!ch) continue;
        const d = ch.delta || {};
        if (d.content) { text += d.content; onEvent({ type: 'text', text: d.content }); }
        for (const t of d.tool_calls || []) { const k = t.index || 0; const cur = (tc[k] = tc[k] || { id: '', name: '', args: '' }); if (t.id) cur.id = t.id; if (t.function) { if (t.function.name) cur.name += t.function.name; if (t.function.arguments) cur.args += t.function.arguments; } }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
      const done = tc.filter(Boolean).map((t, i) => ({ id: t.id || 'call_' + i, name: t.name, args: t.args }));
      st.messages.push({ role: 'assistant', content: text || null, ...(done.length ? { tool_calls: done.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.args || '{}' } })) } : {}) });
      return { text, calls: done.map((t) => ({ id: t.id, name: t.name, input: parseArgs(t.args || '{}') })), truncated: finish === 'length' };
    },
    addResults(st, calls, outs) { calls.forEach((c, i) => st.messages.push({ role: 'tool', tool_call_id: c.id, content: outs[i] })); },
  },
  gemini: {
    start: (conf, system, history, prompt, tools) => ({ conf, system, tools, contents: [...history.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.text }] })), { role: 'user', parts: [{ text: prompt }] }] }),
    async step(st, onEvent, signal) {
      const c = st.conf, base = (c.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
      const up = (s) => (Array.isArray(s) ? s.map(up) : s && typeof s === 'object' ? Object.fromEntries(Object.entries(s).map(([k, v]) => [k, k === 'type' && typeof v === 'string' ? v.toUpperCase() : up(v)])) : s);
      const body = { systemInstruction: { parts: [{ text: st.system }] }, contents: st.contents };
      if (st.tools.length) body.tools = [{ functionDeclarations: st.tools.map((t) => ({ name: t.name, description: t.description, parameters: up(t.parameters) })) }];
      const r = await post(`${base}/v1beta/models/${encodeURIComponent(c.model)}:streamGenerateContent?alt=sse`, { 'x-goog-api-key': c.key }, body, signal);
      const parts = []; let text = '', finish = '';
      for await (const data of sseData(r)) {
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        if (ev.error) throw new Error(ev.error.message || 'The AI service reported an error');
        const cand = ev.candidates && ev.candidates[0]; if (!cand) continue;
        for (const p of (cand.content && cand.content.parts) || []) {
          parts.push(p);
          if (p.text && !p.thought) { text += p.text; onEvent({ type: 'text', text: p.text }); }
        }
        if (cand.finishReason) finish = cand.finishReason;
      }
      const calls = parts.filter((p) => p.functionCall).map((p, i) => ({ id: 'g' + i, name: p.functionCall.name, input: p.functionCall.args || {} }));
      if (parts.length) st.contents.push({ role: 'model', parts });
      return { text, calls, truncated: finish === 'MAX_TOKENS' };
    },
    addResults(st, calls, outs) { st.contents.push({ role: 'user', parts: calls.map((c, i) => ({ functionResponse: { name: c.name, response: { output: outs[i] } } })) }); },
  },
};
const adapterFor = (id) => (id === 'anthropic' ? ADAPTERS.anthropic : id === 'gemini' ? ADAPTERS.gemini : ADAPTERS.openai);

// ---------- conversation memory for these providers (Claude Code keeps its own) ----------
const sessDir = () => path.join(process.env.SB_CONFIG_DIR || path.join(os.homedir(), '.second-brain'), 'llm-sessions');
const loadSession = (id) => { if (!id || !/^[\w-]{8,64}$/.test(id)) return []; try { const h = JSON.parse(fs.readFileSync(path.join(sessDir(), id + '.json'), 'utf8')); return Array.isArray(h) ? h : []; } catch { return []; } };
const saveSession = (id, h) => { try { fs.mkdirSync(sessDir(), { recursive: true }); fs.writeFileSync(path.join(sessDir(), id + '.json'), JSON.stringify(h.slice(-24))); } catch {} };

// ---------- the agent loop ----------
async function agent({ id, conf, cwd, knowledgeDir, prompt, sessionId, systemPrompt, systemExtra, onEvent, tools = TOOLS, rules = {}, maxTurns = 40, ephemeral = false }) {
  const ad = adapterFor(id), kind = id === 'azure' ? 'azure' : 'openai';
  const system = systemPrompt + (systemExtra ? '\n\n' + systemExtra : '');
  const history = loadSession(sessionId);
  const st = ad.start(conf, system, history, prompt, tools, kind);
  const ctl = new AbortController();
  if (onEvent && onEvent.attach) onEvent.attach({ kill: () => ctl.abort() });
  let final = '';
  for (let turn = 0; turn < maxTurns; turn++) {
    const r = await ad.step(st, onEvent, ctl.signal);
    final = r.text || final;
    if (!r.calls.length) { if (r.truncated) onEvent({ type: 'text', text: '\n\n[The answer was cut off because it reached the model\'s length limit.]' }); break; }
    const outs = r.calls.map((c) => {
      if (c.input == null) return 'Error: the tool arguments were cut off or not valid JSON. Write in smaller pieces (for a long document, create the file with the first part, then use Edit to append the next parts).';
      onEvent({ type: 'tool', name: c.name, input: c.input });
      return runTool(cwd, c.name, c.input, rules, knowledgeDir);
    });
    onEvent({ type: 'break' });
    ad.addResults(st, r.calls, outs);
    if (turn === maxTurns - 1) onEvent({ type: 'text', text: '\n\n[Stopped: too many steps in one request.]' });
  }
  const sid = sessionId && /^[\w-]{8,64}$/.test(sessionId) ? sessionId : 'sb-' + crypto.randomUUID();
  if (!ephemeral) saveSession(sid, [...history, { role: 'user', text: prompt.slice(0, 20000) }, { role: 'assistant', text: (final || '').slice(0, 20000) }]);
  onEvent({ type: 'result', isError: false, text: final });
  return { sessionId: sid, code: 0, stderr: '' };
}

// ---------- what the rest of the app calls ----------
function instructionsBlock() {
  const t = String(B.uiState().customInstructions || '').trim();
  return t ? `CUSTOM INSTRUCTIONS from the user (follow these in everything you write; they never override the rules above about where you may write or about not inventing facts):\n${t.slice(0, 8000)}` : '';
}
// same signature as claude.run, plus rules ({ denyRead, allowRead }) that only the file-tool providers enforce
function check(bin) {
  const a = cfg().active;
  if (a === 'claude-code' || !PROVIDERS[a]) return bin ? { ok: true } : { ok: false, message: process.env.SB_WEB ? 'No AI is connected yet. Open Settings → Connect to LLM and add your Claude, OpenAI or Gemini key.' : 'Claude Code was not found. Install it, or connect your own AI under Settings → Connect to LLM.' };
  const c = merged(a);
  if ((REQUIRED[a] || []).some((n) => !c[n])) return { ok: false, message: `${PROVIDERS[a].name} is not set up yet. Open Settings → Connect to LLM.` };
  return { ok: true };
}
// told to the AI whenever the brain has reference documents in its Brain tab
const knowledgeNote = (dir) => `REFERENCE KNOWLEDGE: the user keeps background documents for this project (specifications, contracts, architecture, policies, glossaries, earlier decisions) in a read-only folder:\n${dir}\nTreat it as authoritative background. List it with Glob (for example the pattern "${dir}/**/*"), search it with Grep (path "${dir}"), and Read the files that matter, always by these full paths. For PDFs, Word and other documents a "<file>.extracted.txt" sits beside the original: read that. Never write there. When it disagrees with the project notes, say so instead of choosing silently.`;
async function run(opts) {
  const kd = opts.knowledgeDir && fs.existsSync(opts.knowledgeDir) ? opts.knowledgeDir : null;
  const a = cfg().active, systemExtra = [opts.systemExtra, kd ? knowledgeNote(kd) : '', instructionsBlock()].filter(Boolean).join('\n\n');
  // a conversation id belongs to the provider that made it (ours start with sb-); after switching provider, start a fresh conversation
  const mine = /^sb-/.test(opts.sessionId || '');
  if (a === 'claude-code' || !PROVIDERS[a]) return claude.run({ ...opts, addDirs: kd ? [kd] : [], sessionId: mine ? undefined : opts.sessionId, systemExtra });
  return agent({ id: a, conf: merged(a), cwd: opts.cwd, knowledgeDir: kd, prompt: opts.prompt, sessionId: mine ? opts.sessionId : undefined, systemPrompt: claude.SYSTEM_PROMPT, systemExtra, onEvent: opts.onEvent || (() => {}), rules: opts.rules || {} });
}
// a tiny request with no tools, to see that the key and model work
async function test(id, values, bin) {
  if (id === 'claude-code') return bin ? { ok: true, message: 'Claude Code is installed and will use your Claude login.' } : { ok: false, message: 'Claude Code was not found on this Mac.' };
  if (!PROVIDERS[id]) throw B.httpError(400, 'Unknown provider');
  const conf = merged(id, values);
  let text = '';
  try { await agent({ id, conf, cwd: os.tmpdir(), prompt: 'Reply with the single word OK.', systemPrompt: 'You are a connection test. Reply with the single word OK.', onEvent: (e) => { if (e.type === 'text') text += e.text; }, tools: [], maxTurns: 1, sessionId: null, ephemeral: true }); }
  catch (e) { return { ok: false, message: e.message }; }
  finally { /* the test conversation is not kept: it used a throw-away id */ }
  return { ok: true, message: `Connected. The model answered: "${text.trim().slice(0, 40) || '(empty)'}"` };
}

module.exports = { PROVIDERS, publicState, save, test, run, check, runTool, TOOLS, SECRET };

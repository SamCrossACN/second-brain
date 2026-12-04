// Runs Claude Code headlessly inside a brain directory and streams events.
// Uses your existing Claude Code login, so no API key is required.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  try {
    return execFileSync('which', ['claude'], { encoding: 'utf8' }).trim();
  } catch {}
  const base = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code');
  try {
    const versions = fs.readdirSync(base).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      for (const h of fs.readdirSync(path.join(base, v))) {
        const bin = path.join(base, v, h, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (fs.existsSync(bin)) return bin;
      }
    }
  } catch {}
  for (const p of [path.join(os.homedir(), '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const SYSTEM_PROMPT = `You are the assistant inside a "Second Brain" app. Your working directory is one project's Brain.

Structure of this Brain:
- "Project Overview.md": the project's overview details (note the space in the name). Read it first to understand the project.
- Notes/: the running working notes (.md). Sub-folders group related notes. The user and you both read and write here. This is the complete store of the user's knowledge, so keep it accurate and organised.
- Templates/: pre-built Markdown template documents used by the build step. Do not change these unless asked.
- Meetings/: one folder per meeting, "Meetings/<Name>/", holding the uploaded transcripts and recordings plus the meeting notes "<Name>.md". Treat the uploads as read-only sources.
- Outputs/: finished documents built with the Build Document button, each in its own folder, as "Outputs/<Name>/<Name>.md" with a matching .html page beside it in that folder. Do not edit by hand unless asked.
- Index/Files.csv and Index/Folders.csv: the app's file index. Every folder has a short code (e.g. EC for "Event Collection") and every file has an ID made of that code and a number (EC-01, EC-02 ...). The app maintains it automatically: READ it, never edit it. When the user refers to a file by ID (e.g. "update EC-03"), look the ID up in Index/Files.csv (the Path column) to find the file. To refer to another file inside a note, write its ID in double square brackets, e.g. [[EC-03]], instead of a path or a link: the app shows it as a labelled link and keeps it correct when files move. Always look the ID up first; never invent one. Index/Links.csv lists which notes refer to which. When you mention a file it helps to give its ID too.

Rules:
- When the user shares information, decisions, questions or tasks, record them in the right note under Notes/ (create a new note if nothing fits). Prefer updating an existing note over duplicating it. Search before creating.
- NEW NOTES: put a new note in the best-fitting folder under Notes/ (create a new folder for a new topic, grouping related notes together) with a plain, descriptive file name such as Notes/Event Collection/Risk Review.md. NEVER put codes or numbers in file or folder names: the app assigns IDs itself (see Index/Files.csv).
- Use clear Markdown headings, tables and lists. Keep an "Open questions" section where relevant.
- Never invent facts. If something is unknown, say so or mark it TBC.
- Chat is for NOTES. Record everything in Notes/, and never create or edit files in Outputs/ in a normal chat, even if the user asks for a report or document: tell them to use the "Build Document" button (top right), which asks for a name and instructions. Only a "BUILD DOCUMENT TASK" message that gives you an exact output path may write into Outputs/, and so may a chat message that says the user has a specific file open and asks for changes to it (then edit that one file in place).
- Any other top-level folder in the brain, and any web build inside Outputs/ (a folder with an index.html, for example "Outputs/Solution Hub", a generated website), is reference material outside the file index: read it freely, but never change it unless the user explicitly asks.
- Only write inside "Project Overview.md", Notes/, Templates/, Meetings/ or Outputs/ (never Index/).
- After changing files, reply briefly: what you changed (file paths) and anything you need from the user.
- Attachments: the user can attach files (they land in Notes/Attachments/). Read each one, analyse it, and record the useful content in the right note, linking back to the attachment. Summarise and structure it; do not paste whole documents. For Word/PowerPoint/Excel files an extracted plain-text copy sits next to the original (<file>.extracted.txt): read that. For videos, a .extracted.txt lists sampled frame images (JPEGs) and the transcript of the audio track: read both. For audio recordings the .extracted.txt is an automatic on-device transcript (it may contain mistakes, so cross-check names and numbers); if it says it could not be transcribed, tell the user. Say clearly what you took from each attachment and anything you could not read.
- If the user only asks a question, answer from the notes and cite file paths. Don't write files for plain questions.`;

// opts: { bin, cwd, prompt, sessionId, onEvent, signal }
function run({ bin, cwd, prompt, sessionId, systemExtra, addDirs, onEvent }) {
  return new Promise((resolve, reject) => {
    const args = [
      '-p', prompt,
      '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-mode', 'acceptEdits',
      '--tools', 'Read,Write,Edit,Glob,Grep',
      ...((addDirs || []).flatMap((d) => ['--add-dir', d])),
      '--append-system-prompt', SYSTEM_PROMPT + (systemExtra ? '\n\n' + systemExtra : ''),
    ];
    if (sessionId) args.push('--resume', sessionId);
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let stderr = '';
    let sid = sessionId || null;
    let streamedText = false;
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.session_id) sid = ev.session_id;
        if (ev.type === 'stream_event') {
          const d2 = ev.event && ev.event.delta;
          if (d2 && d2.type === 'text_delta') { streamedText = true; onEvent({ type: 'text', text: d2.text }); }
          if (ev.event && ev.event.type === 'message_start') streamedText = false;
        } else if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
          for (const c of ev.message.content) {
            if (c.type === 'tool_use') onEvent({ type: 'tool', name: c.name, input: c.input });
            if (c.type === 'text' && !streamedText) onEvent({ type: 'text', text: c.text });
          }
          onEvent({ type: 'break' });
        } else if (ev.type === 'result') {
          onEvent({ type: 'result', isError: !!ev.is_error, text: ev.result });
        }
      }
    });
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && !sid) return reject(new Error(stderr.trim() || `claude exited with code ${code}`));
      resolve({ sessionId: sid, code, stderr });
    });
    run.lastChild = child;
    if (onEvent && onEvent.attach) onEvent.attach(child);
  });
}

module.exports = { findClaude, run, SYSTEM_PROMPT };

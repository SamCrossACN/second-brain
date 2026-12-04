# Second Brain

Chat with Claude to build and maintain Markdown notes per project, then compile them through templates into Markdown and HTML.

## Run

```bash
npm install
npm start      # http://localhost:4317
```

Chat and Build run the Claude Code CLI inside the selected brain's folder (your existing Claude login, no API key). If it isn't auto-detected, set `CLAUDE_BIN=/path/to/claude`. If you see an authentication error, run `claude auth login`.

Brains live in `./brains` (override with `BRAINS_DIR=/path`). Each brain:

```
<Brain>/
  Documents/                     the Documents tab
    Project Overview.md
    Notes/            working notes (you + Claude), any folders you like, plain names
    Templates/        Markdown templates used by Build Document
    Meetings/         one folder per meeting: uploaded transcripts/recordings plus the
                      generated notes (audio/video is transcribed on-device; needs macOS 26+;
                      the Meetings dialog can record from the mic)
    Outputs/          finished documents: "High Level Design.md" + ".html"
    Index/            Files.csv, Folders.csv and Links.csv: the index of the WHOLE brain (generated, read-only)
  Assistant/                     the Assistant tab
    Meetings/         one folder per recurring-meeting date: Talking points.md, transcripts, notes
    Reports/          daily reports, one folder per day
    .assistant.json   your meetings list, tasks and report settings
  Jira/                          the Jira tab (created when you pull a board)
  Brain/                         the Brain tab: your reference documents and knowledge
    <Board>/          one page per ticket (PROJ-12.md), Board.md, Activity.md and Dashboard.html
```

**Older brains are upgraded automatically.** A brain that keeps Notes, Meetings, Outputs and so on directly in its folder is
tidied the first time it is opened: everything is *moved* (not copied or deleted) into `Documents/`, and the meeting folders and daily
reports the Assistant had made move into `Assistant/Meetings` and `Assistant/Reports`. Paths in this README are relative to `Documents/`
unless they start with `Assistant/`.

### File index

Every folder has a short code and every file in it gets an ID made of that code and a number:
`Notes/Event Collection/` is `EC`, so its files are `EC-01`, `EC-02`, … The code is derived from the folder name
(or set it yourself: right-click a folder → *Set Code Prefix…*). IDs are never reused: a deleted file keeps its row
(status `deleted`), a file moved to another folder gets a new ID and keeps the old one under *Previous IDs*, and a
rename keeps its ID. The index updates automatically when anything is created, moved, renamed or deleted, whether
by you, by Claude, or in Finder. The index covers the whole brain: `Documents/`, `Brain/`, `Assistant/` and `Jira/` (paths of files outside Documents start with their folder, e.g. `Brain/Notes/x.md`). Moving a document from Documents into Brain keeps its folder code and ID, so `[[ID]]` links keep working (an ID that points into the Brain opens it in the Brain tab). `Index/Files.csv` and `Index/Folders.csv` open in Excel and are meant as the data
source for dashboards; the source of truth is the hidden `.brain-index.json`. 
#### Editing in Preview

Preview is a ProseMirror editor (one continuous document, like Confluence; bundled offline, built with `npm run build:editor`). It is editable. Hover a block and use the **⋮⋮** grip at its left: delete it, move it up or down, duplicate it, turn it
into another kind of block (heading, bulleted/numbered/task list, quote, code) or add a paragraph, heading, task list, table,
code block or divider below it. Deleting offers an **Undo** that restores the note exactly. Click into a table and press **⚙ Table options** (or right-click a cell → *Show table options*) to open the table
toolbar; it closes by itself when you click out of the table: turn **Header row** and **Header column** on or off independently (both, either or neither, like Confluence), add a
row above/below, add a column left/right, delete the row, the column or the whole table (Tab moves between cells and adds a row
at the end). **Cell colour** sets the background of the selected cells from a Confluence-style palette (also in the right-click menu; coloured
tables keep their layout in the formatting file, see *Notes stay plain Markdown*). The toolbar stays pinned to the top of the pane while you work in a long table. The toolbar has a **text style** dropdown (Normal text, Heading 1–6), an **alignment** dropdown (left / centre / right for paragraphs and headings, not inside lists) and a **list** dropdown (bulleted, numbered, task). Task lists: type `[] ` at the start of a line;
Enter adds the next item and Enter on an empty item leaves the list. Other shortcuts: `## ` heading, `- ` bullets, `1. `
numbered list, `> ` quote, `---` + Enter divider, ` ``` ` + Enter code block. Anything you don't touch stays exactly as written.

More in Preview: type **/** on an empty line (or after a space) for a menu of blocks and macros: headings, bulleted / numbered /
task lists, quote, code, divider, table, **Status**, **Placeholder**, link to a file, link. The preview is full width (toggle
*↔ Full width* in the toolbar). Click a block's grip to select it (⌘-click for several) and press Delete, or drag the grip to
reorder.

- **Placeholder** marks a value to fill in, mainly in templates. It shows as a yellow dashed chip and is saved as `{{Client name}}`
  (you can also just type `{{Client name}}`, or select existing text, or whole table cells, and press the `{{ }}` toolbar button to turn it into a placeholder; each selected cell's text becomes one placeholder). Click one to rename it, remove it, or turn it back into text (the popover's *Convert to text*, or press the `{{ }}` button again while the chip, or a selection containing placeholders or cells with them, is selected). Build Document replaces every `{{…}}` with the real
  value from your notes, or TBC when the notes don't say.
- **Status** (like Confluence's Status macro) is a coloured lozenge, saved in the note as plain bold text (`**DONE**`) with its colour in the formatting file (grey, purple,
  blue, red, yellow, green; *Subtle* gives the outlined style). Click one to change its text or colour, or remove it.
- **Tables:** drag across cells (or Shift+click, or right-click a cell → *Merge with the cell on the right / below*) and use **Merge**;
  **Split** undoes it. Right-click a cell for the full cell menu, including *Put in this cell*: a bulleted, numbered or task list or a
  quote (also available from the "/" menu while typing in a cell). Drag a column or row border to resize it.
  Plain Markdown tables cannot hold merged cells, sizes, or anything more than one line of text in a cell, so such a table is written to the note as a flattened plain pipe table and its real layout is kept in the formatting file; *Simple table*
  converts it back when nothing is merged.

#### Referencing files by ID

Write `[[EC-03]]` anywhere in a note to refer to that file. In Preview it shows as a chip with the file's title
(click it to open the file; a dashed red chip means no file has that ID). Type `[[` or press ⌘K to pick a file from a
list. References survive renames, and when a file moves to another folder (and so gets a new ID) every `[[old ID]]`
in your notes is rewritten to the new one. Old IDs keep resolving either way. Built documents show references as
labelled chips, and Claude cites the notes it used this way. The editor header shows `↩ N` when other notes refer to
the open file. `Index/Links.csv` lists every reference (from, to, status) for dashboards.

#### Removing number prefixes

Right-click empty space in the file tree → *Remove Number Prefixes from Names…* renames `03. Event Collection` to
`Event Collection`, `01 Adobe SDK Audit.md` to `Adobe SDK Audit.md`, and so on. It backs the brain up first (to
`~/SecondBrain-backups`), keeps file IDs and folder codes, and updates links between notes.

Ask Claude about a file by ID
("update EC-03") and it looks it up in the index.


Build Document: give the document a name and instructions (optionally pick a template) → Claude writes it from Overview + Notes + Meetings into `Outputs` (`.md` + `.html`). Chat only ever writes notes. "Re-render HTML only" skips Claude.

#### Pasting into Confluence

Use **Copy for Confluence** in the Preview toolbar: it puts rich HTML (headings, lists, task lists, tables with merged cells,
Status as a Confluence-style node, placeholders as `{{text}}`) and the plain Markdown on the clipboard. Selecting text in Preview and pressing ⌘C
does the same for the selection. The saved files stay Markdown. Verified here: the HTML and Markdown that reach the clipboard.
**Not verified:** pasting into a real Confluence site. The Status attribute names follow Atlassian's editor conventions
but are best effort, so if it pastes as plain text, tell me what it looked like and I'll adjust.

#### Connected Outputs

When Claude changes a note in chat, any Output that was built from that note (Build Document with the note as key reference)
or that cites it as `[[ID]]` is updated automatically with the smallest edits that reflect the change, and its HTML page is
re-rendered. Untick **Keep connected Outputs up to date** under the chat box to turn it off. Edits you make by hand in the
editor don't trigger this; only chat does. Links from Build Document are stored in the hidden `.brain-outputs.json`.

#### Settings

The gear icon opens Settings: the brains folder, whether to show **folder codes** and **file IDs** in the file tree (hiding them
doesn't change IDs or references; hover a row to see its ID), and **Keep connected Outputs up to date**. These choices (and the open brain, panel sizes, full width and expanded folders)
are saved in the app's config file, so they persist across restarts and updates.

#### Find and replace

⌘F opens a find bar in the open document (Preview or Edit): matches are highlighted with a count, Enter / ⌘G goes to the next
match, ⇧Enter / ⇧⌘G to the previous, **Aa** matches case, and the **▸** arrow (or ⇧⌘F) adds a Replace row with **Replace** and
**All**. Esc closes it. In Preview it searches ordinary text, including table cells; text inside placeholder, status and
file-link chips isn't searched. Replacements in Preview are undoable with ⌘Z and autosave like any other edit.

#### Speech engines (Settings → Speech recognition)

Meeting recordings and audio files are transcribed on this Mac with the engine you pick: **Apple Speech** (built in, nothing to
download), **Parakeet v3** (NVIDIA, about 0.5 GB) or **Whisper large-v3 turbo** (OpenAI, about 0.6 GB). The two downloadable ones
run through a small bundled helper (`speech-helper/`, built with `npm run build:speech`, uses the open-source WhisperKit and
FluidAudio libraries) and download their model once from Hugging Face into the app's data folder (`speech-models`). If the chosen
engine isn't set up yet, Apple Speech is used and the transcript says so. Every transcript names the engine that produced it.

## Keyboard shortcuts (Preview editor)

| Action | Shortcut |
|---|---|
| Bold / Italic / Inline code / Strikethrough | ⌘B / ⌘I / ⌘E / ⇧⌘S |
| Normal text / Heading 1–6 | ⌥⌘0 / ⌥⌘1 … ⌥⌘6 |
| Numbered / Bulleted / Task list | ⇧⌘7 / ⇧⌘8 / ⇧⌘9 |
| Quote / Code block | ⇧⌘B / ⌥⌘C |
| Align left / centre / right | ⇧⌘L / ⇧⌘E / ⇧⌘R |
| Placeholder / Status / Table / Divider | ⇧⌘P / ⌥⌘S / ⌥⌘T / ⌥⌘H |
| Link to a file by ID | ⌘K |
| Undo / Redo, Find | ⌘Z / ⇧⌘Z, ⌘F |

Markdown autocomplete also works as you type: `# `, `- `, `1. `, `> `, `[] `, ` ``` `, `---`, `**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, `{{placeholder}}`, and `/` for the insert menu. Tables with more than 6 columns scroll sideways.


## Notes stay plain Markdown

A `.md` file contains **only Markdown**: no HTML. The things Markdown cannot say (Status colours, text alignment, cell colours, header columns, merged
cells, column widths) are kept in a hidden file next to the brain: `<brain>/.rich/<same path as the note>.json`. The Preview editor reads both files and
shows the full formatting; every other tool (Claude, Teams, a text editor, GitHub) just sees clean Markdown.

- A Status is written as `**DONE**`; an aligned paragraph is a normal paragraph; a table with merged cells, colours or no header is written as a plain pipe
  table (merged cells keep their text in the top-left cell).
- The formatting finds its block again by position and a fingerprint of the block's text. If Claude or you edit *other* parts of the note, the formatting
  stays. If the *text of a formatted block* is changed outside the editor, alignment and table layout/colours are kept, but Status chips in that block turn
  into plain bold text.
- Moving, copying and deleting a note in the app moves, copies and deletes its formatting file too. Moving a file outside the app (Finder) leaves the
  formatting behind; the Markdown is unaffected.
- Notes saved by earlier versions with HTML in them are rewritten as plain Markdown (and their formatting moved to the sidecar) the first time you open them
  in Preview.
- **Copy Markdown** (Preview toolbar) puts only plain Markdown text on the clipboard, for Teams or anywhere else. **Copy for Confluence** still copies rich HTML.

## Jira as a source

The **Jira** tab (third icon in the bar on the left, beside Documents and Assistant) pulls the tickets of Jira boards into the brain. They live in their own
`Jira/` folder in the brain, next to `Documents/` and `Assistant/`, so nothing is added to the Documents tab. Nothing is ever written back to Jira.

- **Connect:** under *Connection and options* choose Jira Cloud (your Atlassian email + an API token from id.atlassian.com → Security) or Jira Server / Data
  Center (a personal access token), enter the address, and press **Test connection**. The token is kept in the app's own config file (owner-only), never inside
  the brain folder. Settings save as you change them.
- **Boards:** search by name, or paste a board number or address, and add as many boards as you like.
- **What you get per board** (in `Jira/<board>/`, shown on the tab): an **HTML dashboard** (`Dashboard.html`: totals, status breakdown, open work by person, tickets
  created and resolved per week, open tickets by type and priority, status moves in the last 7 days, overdue, oldest and gone-quiet tickets), a
  **Tickets** list you can filter and read (`PROJ-12.md`: status, assignee, dates, description, comments, status movement and other changes), and **Activity**
  (`Activity.md`: status moves, assignments, new tickets and comments, newest first). The dashboard is a single self-contained file you can also open in a browser or email.
- **Pull:** later pulls only fetch tickets changed since the last one and only rewrite pages whose content changed; the dashboard is rebuilt every pull. **Full re-pull**
  re-reads everything. Optionally pull automatically every 15 minutes to 4 hours while the app is open.
- **Used by the Assistant:** talking points read the board pages when they relate to the agenda. The daily report refreshes your boards first, then works the day's Jira activity (tickets moved, finished, new, blocked or overdue, with the comments behind them) into Progress, Risks and Coming up.
  Chat in the Documents tab does not read the Jira folder.
- **Older versions** put these pages in `Documents/Notes/Jira`; they are moved to `Jira/` automatically the first time the brain is opened.
- **Web edition:** Jira does not let web pages call it directly, so run the small relay on the same computer. It needs only Node.js (no `npm install`):
  `node scripts/jira-relay.js https://yourcompany.atlassian.net`, then enter `http://localhost:4318` as **Relay address** on the Jira tab and leave the relay
  running while you pull. It listens on that computer only, passes on read requests (`GET /rest/…`) to the one Jira site you name, and stores nothing. In
  the web edition the token is kept in this browser's storage. Automatic pulls work while the page is open (and pause after a failure until you reload).
- The Jira pages are overwritten on every pull: change things in Jira, not in these files.

## Web builds in Outputs (e.g. the Solution Hub)

Any folder inside `Outputs/` that has an `index.html` is treated as a web build (a generated website). It stays where it lives, in `Outputs/`, and is
**also pinned at the top of the file tree** in its own card with **Open** (shows `index.html`) and, if it has `_build/build.py`, **Rebuild**. Its many
files do not get file IDs or index entries. Plain document outputs (a folder `Name/` holding `Name.md` + `Name.html`) are not pinned. A folder at the top level of the brain
(the older way of keeping the Solution Hub) still works the same way.

## Settings: instructions and Connect to LLM

- **Instructions for the AI** (Settings): free text, like Claude's custom instructions. It is read fresh every time the AI writes: chat, Build Document,
  meeting summaries and connected-Output updates.
- **Reference Notes in Output content** (Settings, on by default): when on, Build Document draws on Notes and Meetings and cites them with `[[IDs]]`. When
  off, the build prompt tells the AI not to read or cite Notes/Meetings (only a chosen key reference note is allowed), and with an API provider the app
  also blocks those reads in its file tools.
- **Connect to LLM** (Settings): the default is Claude Code and your Claude login. Colleagues can instead connect their own Claude API key, OpenAI
  (ChatGPT) API key, Google Gemini key, an Azure OpenAI deployment, or any OpenAI-compatible service (OpenRouter, Mistral, Groq, Ollama, a company
  gateway). **Save and use** tests the connection first. A ChatGPT / Claude / Gemini *subscription* is not an API key. Microsoft 365 Copilot and GitHub
  Copilot chat have no API an app like this can use with a key; Azure OpenAI is the Microsoft route.
- With an API provider the app runs its own tool loop: the AI can Read, Write, Edit, Glob and Grep inside the open brain only (no hidden files, writes only
  in Project Overview.md, Notes, Templates, Meetings, Outputs). Image/PDF attachments are not passed to these providers (their extracted text is).
- Keys are stored in the app's `config.json` on that Mac (permissions: owner only), never sent to the UI again, and only to the provider's own address.
  The text of the notes the AI works on is sent to that provider, so check what your organisation allows before connecting a personal account.

Each document built with **Build Document** gets its own folder first (`Outputs/<Name>/`), and the `.md` and its `.html` page are written inside it. If a
build produces nothing, the empty folder is removed again.

A pinned web build is a **single item**: click it (or **Open**) to view its `index.html`; it has no folder tree there. Its files are still browsable in
its folder under `Outputs/`.

## Browser edition (no install)

For computers where apps cannot be installed. The same app runs entirely in the browser (Microsoft Edge or Google Chrome): there is no server and nothing is uploaded.

- **Your files:** on first open the page asks you to choose the folder that holds your brains (or a single brain folder). It reads that folder into the page and writes every change back to it, so OneDrive, Finder and the Mac app keep working on the same files. A small "Saving to folder…" badge shows when writes are pending; closing the tab while it is showing asks for confirmation.
- **The AI:** Claude Code is not available. Under Settings → Connect to LLM, add your own Claude, OpenAI, Gemini, Azure OpenAI or OpenAI-compatible key. The key is kept in this browser only (localStorage) and calls go straight from the page to the provider, so the provider (or your company gateway) must allow requests from web pages (CORS). The Anthropic, OpenAI and Gemini APIs do.
- **Not available in the browser:** transcribing recordings, extracting text from Word/PDF uploads (text files, VTT and SRT work), video frames, and "Rebuild" for sections that run Python. Files larger than 32 MB are kept in the folder but cannot be opened.
- **How it works:** `npm run build:web` bundles `server.js` and `lib/` for the browser (`web-src/`): an in-memory file system stands in for `fs`, `web-src/disk.js` writes changes back through the File System Access API, and the UI's `/api/...` calls are answered in the page. HTML pages in a brain are shown from blob URLs inside the sandboxed preview frame, with links between pages handled by the shell.
- **Windows, Mac or any computer, no install:** the built browser edition is committed in the `web/` folder. Get the repo (git clone, or GitHub → Code → Download ZIP), then open `web/index.html` in Edge or Chrome. No Node, npm or admin rights are needed. If a managed browser blocks opening local files, serve the folder instead: any static web server works, or with Node installed `node scripts/serve-web.js` then open http://localhost:4400. Edge and Chrome do not let a page open a top-level folder such as Documents or Desktop, so choose a folder inside it.
- **Rebuilding `web/`** (only after changing the code; needs `npm install`): `npm run build:web`. Commit the result so other computers get it.
- **Run it:** `npm run build:web && npm run web`, then open http://localhost:4400. To share it, put the `web/` folder on any static host served over https (an internal site, SharePoint-style static hosting, GitHub Pages, Azure Static Web Apps). The first visit asks for the folder again each browser session because the browser only remembers it after you allow access.
- **One thing to know:** changes made to the folder outside the page (for example by OneDrive sync or the Mac app) while the page is open are not picked up until you reload it.

## Assistant

The **Assistant** button in the top bar opens a section for the running of your week. It works in the Mac app and the browser edition, with whichever AI you have connected.

- **Meetings:** add a recurring meeting (days, time, how often, attendees and a standing agenda). The list shows the last week and the next two. Pick a meeting date to **Prepare talking points**: the assistant reads your project overview, the notes of the earlier meetings of that series, recent notes that touch the agenda and your open tasks, then writes `Assistant/Meetings/<name> <date>/Talking points.md`. After the meeting, drop in the transcript and/or recording and choose **Upload and write notes**: the notes are written into the same meeting folder, organised by your agenda. Each meeting also has **How I want the talking points structured**: your own instructions (sections, length, tables, what to lead with) replace the default layout for that meeting. **Add action items to my tasks** lists the action items in the notes so you can choose which become tasks. For a one-off meeting use the existing Meetings button.
- **Planner:** the goals for a **Week** (Monday to Sunday, with previous and next arrows) or a **Sprint** (name, start and end dates; create as many as you like). Add goals,
  set each one's status (not started, in progress, blocked, done) and drag its progress from 0 to 100%, and add notes. With Jira connected, **Link Jira ticket** searches the
  boards you have pulled and attaches tickets to a goal; each shows its live status, and **Follow the tickets** makes the goal's progress the share of its tickets that are
  done. An empty week or sprint offers to carry over the unfinished goals from the one before. The goals, their progress and the linked tickets' status are passed to the
  AI as key context when it prepares **talking points**: this week's goals and the sprint that contains the meeting date (with how much of the time has gone), so the
  points focus on what the meeting can move forward, what is behind and what is blocked. Goals are stored in `Assistant/.assistant.json` with the rest of the Assistant data.
- **Tasks:** a simple to-do list with due dates and priority, grouped into overdue, today, next 7 days, later and no date. Completed tasks are kept (collapsed) so the daily report can mention them.
- **Daily report:** press **Write today's report** and the assistant summarises today's meetings, notes, documents, Jira activity and completed tasks (plus what is overdue or due in the next 7 days) into a one-page report written to `Assistant/Reports/Daily Report <date>/`. There is nothing to fill in: the only setting is **Instructions** (standing preferences such as "five bullets, risks first"), which are kept for next time. **Copy for email** puts the report on the clipboard formatted for Outlook or Teams. **Schedule:** switch on "Write the report automatically", pick a time (e.g. 4:30 PM) and the days. The schedule is saved with the brain and stays set until you change it. The report is written at that time while Second Brain is open (any section); if the app was closed then, it is written the next time you open it that day. Writing a report by hand does not skip the scheduled one. A badge on the Assistant icon and a notice tell you when it is ready. The report is skipped, with a message, when **Reference Notes in Output content** is switched off in Settings, because it is built from your notes. Before writing, it refreshes your Jira boards (if connected) so the day's tickets are included.
- **Where things are kept:** your meetings list, tasks and report settings live in a hidden `.assistant.json` in the brain, so they travel with it and never show up as notes. Everything the AI writes is an ordinary file in Meetings or Outputs. Set your name (top right of the Assistant) so talking points and reports are written as you.

## The Brain tab

The **Brain** tab (second icon on the left) is where you keep the reference material for the project: specifications, architecture, contracts, policies, glossaries, earlier decisions. Files live in the `Brain/` folder of the brain, separate from your notes. **Upload files** (or drop them on the tab; up to 2 GB each), **New note** to write one in Markdown, **New folder** to organise them; hover a row to rename or delete. Text and Markdown open for editing, PDFs and images display, and for Word, Excel, PowerPoint and similar files the extracted text is shown (that is what the AI reads). The AI can read this folder, never change it: chat, document building, meeting talking points, tasks and reports consult it as authoritative background and mention it when it disagrees with your notes. It is not copied into the Documents index.

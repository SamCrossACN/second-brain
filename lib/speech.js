// Audio transcription, fully on this Mac: uses Apple's on-device speech engine (macOS 26+)
// through a small Swift helper that is compiled once into the temp folder. No audio leaves the machine.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const AUDIO_EXT = ['m4a', 'mp3', 'wav', 'aac', 'flac', 'caf', 'aif', 'aiff', 'mp4a'];
const DIR = path.join(os.tmpdir(), 'secondbrain-speech-v1');
const BIN = path.join(DIR, 'transcribe');
let compiling = null;

function ensureBinary() {
  if (fs.existsSync(BIN)) return Promise.resolve(BIN);
  if (process.platform !== 'darwin') return Promise.resolve(null);
  if (!compiling) {
    compiling = new Promise((resolve) => {
      try {
        fs.mkdirSync(DIR, { recursive: true });
        const src = path.join(DIR, 'main.swift');
        fs.copyFileSync(path.join(__dirname, 'transcribe.swift'), src);
        execFile('swiftc', ['-O', src, '-o', BIN], { timeout: 300000 }, (err) => resolve(err ? null : BIN));
      } catch { resolve(null); }
    }).finally(() => { compiling = null; });
  }
  return compiling;
}

// ---- engines: Apple (built in), Whisper and Parakeet (models downloaded once, run by the bundled sb-transcribe helper) ----
const CONFIG_DIR = process.env.SB_CONFIG_DIR || path.join(os.homedir(), '.second-brain');
const MODELS = path.join(CONFIG_DIR, 'speech-models');
const ENGINES = {
  apple: { id: 'apple', name: 'Apple Speech', desc: 'Built into macOS 26. Fastest to start, nothing to download, but the least accurate with accents, jargon and noisy rooms.', size: '' },
  parakeet: { id: 'parakeet', name: 'Parakeet v3 (NVIDIA)', desc: 'Very fast and accurate for English and 24 other European languages. About 0.5 GB, downloaded once.', size: '0.5 GB' },
  whisper: { id: 'whisper', name: 'Whisper large-v3 turbo (OpenAI)', desc: 'Very accurate, strongest with accents and many languages. Slower than Parakeet. About 0.6 GB, downloaded once.', size: '0.6 GB' },
};
function helperPath() {
  const cands = [process.env.SB_HELPER, process.resourcesPath && path.join(process.resourcesPath, 'sb-transcribe'), path.join(__dirname, '..', 'build', 'bin', 'sb-transcribe')].filter(Boolean);
  return cands.find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) || null;
}
const marker = (id) => path.join(MODELS, '.ready-' + id);
function status() {
  const helper = !!helperPath();
  return Object.values(ENGINES).map((e) => ({ ...e, ready: e.id === 'apple' ? process.platform === 'darwin' : helper && fs.existsSync(marker(e.id)), available: e.id === 'apple' ? process.platform === 'darwin' : helper }));
}
let preparing = null;
// downloads and warms up an engine's model (idempotent); resolves { ok } | { ok: false, reason }
function prepare(engine) {
  if (!ENGINES[engine] || engine === 'apple') return Promise.resolve({ ok: true });
  const helper = helperPath();
  if (!helper) return Promise.resolve({ ok: false, reason: 'the speech helper is not part of this build' });
  if (preparing) return Promise.resolve({ ok: false, reason: 'a model is already being prepared' });
  preparing = new Promise((resolve) => {
    fs.mkdirSync(MODELS, { recursive: true });
    execFile(helper, ['x', '--engine', engine, '--models', MODELS, '--download-only'], { timeout: 3600 * 1000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => {
      const out = String(stdout || '').trim();
      if (!err && out === 'OK') { try { fs.writeFileSync(marker(engine), new Date().toISOString()); } catch {} return resolve({ ok: true }); }
      resolve({ ok: false, reason: out.replace(/^ERROR\s*/, '') || (err && err.message) || 'unknown error' });
    });
  }).finally(() => { preparing = null; });
  return preparing;
}

function runHelper(file, engine, lang) {
  const helper = helperPath();
  return new Promise((resolve) => {
    const args = [file, '--engine', engine, '--models', MODELS]; if (lang) args.push('--language', lang);
    execFile(helper, args, { timeout: 3 * 3600 * 1000, maxBuffer: 200 * 1024 * 1024 }, (err, stdout) => {
      const out = String(stdout || '').trim();
      if (out === 'NOSPEECH') return resolve({ ok: false, reason: 'no speech was detected' });
      if (err || !out || out.startsWith('ERROR')) return resolve({ ok: false, reason: out.replace(/^ERROR\s*/, '') || (err && err.message) || 'unknown error' });
      resolve({ ok: true, text: out, engine });
    });
  });
}

// -> { ok: true, text, engine } | { ok: false, reason }.  `engine` falls back to Apple when the chosen one is not set up yet.
async function transcribe(file, engine = 'apple') {
  if ((engine === 'whisper' || engine === 'parakeet') && status().find((e) => e.id === engine).ready) {
    const r = await runHelper(file, engine);
    if (r.ok || /no speech/.test(r.reason)) return r;
    // fall through to Apple if the model run failed
  }
  const a = await transcribeApple(file);
  return a.ok ? { ...a, engine: 'apple', fellBack: engine !== 'apple' } : a;
}

async function transcribeApple(file) {
  const bin = await ensureBinary();
  if (!bin) return { ok: false, reason: 'needs macOS 26 or later with the Xcode command line tools (run "xcode-select --install")' };
  return new Promise((resolve) => {
    execFile(bin, [file], { timeout: 3 * 3600 * 1000, maxBuffer: 200 * 1024 * 1024 }, (err, stdout) => {
      const out = String(stdout || '').trim();
      if (out === 'NOSPEECH') return resolve({ ok: false, reason: 'no speech was detected' });
      if (err || !out || out.startsWith('ERROR')) return resolve({ ok: false, reason: out.replace(/^ERROR\s*/, '') || (err && err.message) || 'unknown error' });
      resolve({ ok: true, text: out });
    });
  });
}

module.exports = { AUDIO_EXT, ENGINES, MODELS, status, prepare, transcribe };

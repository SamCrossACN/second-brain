// Builds the on-device speech helper (Whisper + Parakeet) with SwiftPM and copies it to build/bin/sb-transcribe,
// which electron-builder ships inside the app. The compile happens outside OneDrive so it isn't synced.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
if (process.platform !== 'darwin') { console.log('speech helper: skipped (macOS only)'); process.exit(0); }
const root = path.join(__dirname, '..');
const scratch = path.join(os.homedir(), 'SecondBrain-build', 'speech-scratch');
const out = path.join(root, 'build', 'bin');
execFileSync('swift', ['build', '-c', 'release', '--package-path', path.join(root, 'speech-helper'), '--scratch-path', scratch], { stdio: 'inherit' });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(scratch, 'release', 'sb-transcribe'), path.join(out, 'sb-transcribe'));
fs.chmodSync(path.join(out, 'sb-transcribe'), 0o755);
console.log('speech helper built:', Math.round(fs.statSync(path.join(out, 'sb-transcribe')).size / 1024 / 1024) + ' MB');

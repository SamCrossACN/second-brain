// Video support: pull evenly spaced frames (JPEG) so Claude can look at them.
// Uses ffmpeg if installed, otherwise macOS AVFoundation via a small Swift script.
// Audio is not transcribed.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm'];

const SWIFT = `
import AVFoundation
import AppKit
let a = CommandLine.arguments
let asset = AVURLAsset(url: URL(fileURLWithPath: a[1]))
let out = a[2]
let n = Int(a[3]) ?? 8
let dur = CMTimeGetSeconds(asset.duration)
if !(dur.isFinite) || dur <= 0 { print("ERROR no readable video track"); exit(2) }
let gen = AVAssetImageGenerator(asset: asset)
gen.appliesPreferredTrackTransform = true
gen.maximumSize = CGSize(width: 1280, height: 1280)
gen.requestedTimeToleranceBefore = .positiveInfinity
gen.requestedTimeToleranceAfter = .positiveInfinity
var size = ""
if let t = asset.tracks(withMediaType: .video).first { let s = t.naturalSize.applying(t.preferredTransform); size = "\\(Int(abs(s.width)))x\\(Int(abs(s.height)))" }
print("DURATION \\(dur)")
print("SIZE \\(size)")
print("AUDIO \\(asset.tracks(withMediaType: .audio).isEmpty ? "no" : "yes")")
for i in 0..<n {
  let t = dur * (Double(i) + 0.5) / Double(n)
  do {
    let cg = try gen.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: nil)
    let rep = NSBitmapImageRep(cgImage: cg)
    if let d = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.7]) {
      let f = String(format: "frame_%02d.jpg", i + 1)
      try d.write(to: URL(fileURLWithPath: out + "/" + f))
      print("FRAME \\(f) \\(t)")
    }
  } catch { print("SKIP \\(i)") }
}
`;

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Returns { dir, summary } or null on failure. dir = absolute folder of frames.
function extractFrames(file, framesDir, count = 8) {
  fs.mkdirSync(framesDir, { recursive: true });
  let lines;
  try {
    // Compile once, then reuse the binary (first video is slower).
    const bin = path.join(os.tmpdir(), 'secondbrain-frames-v1');
    if (!fs.existsSync(bin)) {
      const src = bin + '.swift';
      fs.writeFileSync(src, SWIFT);
      execFileSync('swiftc', ['-O', src, '-o', bin], { timeout: 180000, stdio: 'ignore' });
    }
    lines = execFileSync(bin, [file, framesDir, String(count)], { encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n');
  } catch { return null; }
  const get = (k) => (lines.find((l) => l.startsWith(k + ' ')) || '').slice(k.length + 1);
  const frames = lines.filter((l) => l.startsWith('FRAME ')).map((l) => l.split(' ')).map(([, f, t]) => ({ f, t: Number(t) }));
  if (!frames.length) return null;
  return { frames, duration: Number(get('DURATION')), size: get('SIZE'), audio: get('AUDIO') === 'yes' };
}

function describe(name, info, framesRel) {
  return [
    `# Video: ${name}`,
    '',
    `- Duration: ${mmss(info.duration)}`,
    info.size && `- Resolution: ${info.size}`,
    `- Has audio track: ${info.audio ? 'yes (NOT transcribed; you cannot hear it)' : 'no'}`,
    '',
    `${info.frames.length} frames sampled evenly across the video. Read each image to see what it shows:`,
    '',
    ...info.frames.map((x) => `- ${framesRel}/${x.f}  (at ${mmss(x.t)})`),
    '',
    'Note: this is a visual summary only. Anything said aloud is unavailable unless the user provides a transcript.',
  ].filter((l) => l !== false && l !== '').join('\n');
}

module.exports = { VIDEO_EXT, extractFrames, describe };

// sb-transcribe: on-device transcription with Whisper (WhisperKit) or Parakeet (FluidAudio).
// usage: sb-transcribe <audio file> --engine whisper|parakeet --models <folder> [--language en]
// Output on stdout: "[hh:mm:ss] text" lines (same format as the Apple-speech helper), or "NOSPEECH", or "ERROR ...".
// Progress goes to stderr ("DOWNLOADING ...", "LOADING ...", "PROGRESS 0.42").
import Foundation
import AVFoundation
import WhisperKit
import FluidAudio

func err(_ s: String) { FileHandle.standardError.write(Data((s + "\n").utf8)) }
func fail(_ s: String, _ code: Int32 = 1) -> Never { print("ERROR " + s); exit(code) }
func stamp(_ t: Double) -> String { let s = max(0, Int(t)); return String(format: "%02d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) }

var file: String?, engine = "whisper", models: String?, language: String?, variant = "large-v3-v20240930_turbo_632MB", downloadOnly = false
var it = CommandLine.arguments.dropFirst().makeIterator()
while let a = it.next() {
  switch a {
  case "--engine": engine = it.next() ?? engine
  case "--models": models = it.next()
  case "--language": language = it.next()
  case "--whisper-variant": variant = it.next() ?? variant
  case "--download-only": downloadOnly = true
  default: file = a
  }
}
guard let modelsPath = models else { fail("usage: sb-transcribe <file> --engine whisper|parakeet --models <folder>", 2) }
let modelsDir = URL(fileURLWithPath: modelsPath, isDirectory: true)
try? FileManager.default.createDirectory(at: modelsDir, withIntermediateDirectories: true)
if !downloadOnly {
  guard let f = file, FileManager.default.fileExists(atPath: f) else { fail("audio file not found", 2) }
}

// Whisper wants the language as a two-letter code; accept "en-AU" style locales too.
let lang: String? = language.map { String($0.split(whereSeparator: { $0 == "-" || $0 == "_" }).first ?? Substring($0)).lowercased() }

do {
  switch engine {
  case "whisper":
    err("LOADING Whisper model (\(variant)); the first run downloads it and prepares it for this Mac, which can take a few minutes")
    let config = WhisperKitConfig(model: variant, downloadBase: modelsDir, verbose: false, prewarm: true, load: true, download: true)
    let pipe = try await WhisperKit(config)
    if downloadOnly { print("OK"); exit(0) }
    var opts = DecodingOptions()
    opts.task = .transcribe
    opts.language = lang
    opts.detectLanguage = lang == nil
    opts.skipSpecialTokens = true
    opts.withoutTimestamps = false
    opts.wordTimestamps = false
    opts.chunkingStrategy = .vad
    err("TRANSCRIBING")
    let results = try await pipe.transcribe(audioPath: file!, decodeOptions: opts)
    var lines: [String] = []
    for r in results {
      for s in r.segments {
        let t = s.text.replacingOccurrences(of: #"<\|[^|]*\|>"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { lines.append("[\(stamp(Double(s.start)))] \(t)") }
      }
    }
    print(lines.isEmpty ? "NOSPEECH" : lines.joined(separator: "\n"))

  case "parakeet":
    err("LOADING Parakeet model; the first run downloads it and prepares it for this Mac, which can take a few minutes")
    let loaded = try await AsrModels.downloadAndLoad(to: modelsDir.appendingPathComponent("parakeet", isDirectory: true), version: .v3)
    let asr = AsrManager(config: .default)
    try await asr.loadModels(loaded)
    if downloadOnly { print("OK"); exit(0) }
    var state = TdtDecoderState.make(decoderLayers: await asr.decoderLayerCount)
    err("TRANSCRIBING")
    let result = try await asr.transcribe(URL(fileURLWithPath: file!), decoderState: &state)
    // Group word pieces into lines: break at sentence ends, long pauses or ~25 seconds.
    var lines: [String] = []
    if let timings = result.tokenTimings, !timings.isEmpty {
      var cur = "", start = 0.0, last = 0.0, open = false
      func flush() { let t = cur.trimmingCharacters(in: .whitespacesAndNewlines); if !t.isEmpty { lines.append("[\(stamp(start))] \(t)") }; cur = ""; open = false }
      for tk in timings {
        if open && (tk.startTime - last > 1.6 || tk.startTime - start > 25) { flush() }
        if !open { start = tk.startTime; open = true }
        cur += tk.token.replacingOccurrences(of: "\u{2581}", with: " ")
        last = tk.endTime
        if let c = tk.token.last, ".?!".contains(c), tk.endTime - start > 4 { flush() }
      }
      flush()
    } else if !result.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      lines.append("[00:00:00] \(result.text.trimmingCharacters(in: .whitespacesAndNewlines))")
    }
    print(lines.isEmpty ? "NOSPEECH" : lines.joined(separator: "\n"))

  default:
    fail("unknown engine \(engine)", 2)
  }
} catch { fail(error.localizedDescription) }

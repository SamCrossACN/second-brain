import Foundation
import Speech
import AVFoundation

let args = CommandLine.arguments
guard args.count >= 2 else { print("ERROR usage: transcribe <file> [locale]"); exit(2) }
let url = URL(fileURLWithPath: args[1])
let locale = args.count > 2 ? Locale(identifier: args[2]) : Locale.current

func stamp(_ t: Double) -> String {
  let s = Int(t); return String(format: "%02d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60)
}

guard SpeechTranscriber.isAvailable else { print("ERROR on-device speech recognition is not available on this Mac"); exit(3) }
var found = await SpeechTranscriber.supportedLocale(equivalentTo: locale)
if found == nil { found = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) }
guard let supported = found else { print("ERROR language \(locale.identifier) is not supported"); exit(3) }
let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])

do {
  if let req = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
    FileHandle.standardError.write(Data("DOWNLOADING speech model\n".utf8))
    try await req.downloadAndInstall()
  }
  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let file = try AVAudioFile(forReading: url)
  let collector = Task { () -> [String] in
    var lines: [String] = []
    for try await r in transcriber.results where r.isFinal {
      let text = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty { continue }
      var start = 0.0
      if let run = r.text.runs.first, let rng = run.audioTimeRange { start = rng.start.seconds }
      lines.append("[\(stamp(start))] \(text)")
    }
    return lines
  }
  if let last = try await analyzer.analyzeSequence(from: file) { try await analyzer.finalizeAndFinish(through: last) }
  else { await analyzer.cancelAndFinishNow() }
  let lines = try await collector.value
  print(lines.isEmpty ? "NOSPEECH" : lines.joined(separator: "\n"))
} catch { print("ERROR \(error.localizedDescription)"); exit(1) }

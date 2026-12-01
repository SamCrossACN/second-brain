// swift-tools-version:5.9
import PackageDescription

// One helper binary that can transcribe with Apple Speech, Whisper (WhisperKit) or Parakeet (FluidAudio), all on-device.
let package = Package(
  name: "sb-transcribe",
  platforms: [.macOS(.v14)],
  dependencies: [
    .package(url: "https://github.com/argmaxinc/WhisperKit.git", from: "0.9.0"),
    .package(url: "https://github.com/FluidInference/FluidAudio.git", from: "0.5.0"),
  ],
  targets: [
    .executableTarget(
      name: "sb-transcribe",
      dependencies: [
        .product(name: "WhisperKit", package: "WhisperKit"),
        .product(name: "FluidAudio", package: "FluidAudio"),
      ],
      path: "Sources/sb-transcribe"
    ),
  ]
)

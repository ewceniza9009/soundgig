# SoundGig Studio Audio-Path Matrix

This matrix describes the current code paths in packaged native builds and in
browser-only mode. It is source evidence, not a latency or hardware test.

| Mode | Synthesis and instrument samples | Effects | MIDI input | Audio output |
|---|---|---|---|---|
| Windows desktop (Tauri) | `soundgig-core::Engine` renders notes and `.sgig` PCM samples. UI note events and patch/sample commands cross the Tauri bridge. | Native Rust engine receives patch and FX state; Web Audio DSP is bypassed for the native note path. | USB MIDI is handled by `midir` in the native host; UI keyboard events use Tauri commands. | Native host owns the WASAPI stream. |
| Android tablet/phone (packaged app) | `soundgig-core::Engine` is called through the Rust FFI and Android JNI; `.sgig` assets are extracted on demand for the native engine. | Native Rust engine receives patch and FX state; Web Audio DSP is bypassed for the native note path. | USB/OTG MIDI is handled by `MidiInputManager` and dispatched to `NativeAudio`; UI keyboard events use the JavaScript bridge. | `SoundGigOboe` owns the Oboe/AAudio stream. The same packaged path applies to Android tablets and phones. |
| Browser-only (no Tauri or Android bridge) | JavaScript audio engines use Web Audio, including PCM/worklet playback and the JavaScript synth engines. Sample grooves use Web Audio buffers or sources. | `FxRackManager` and its Web Audio nodes process the browser audio graph. | Web MIDI API is used when supported and granted; laptop keyboard input is handled in JavaScript. | The Web Audio graph connects to `AudioContext.destination`. |

## Important qualifications

- “All audio runs in Rust” applies to the native note/sample engine in the
  packaged Windows and Android modes; it is not true in browser-only mode.
- The UI and scheduling/control logic still run in JavaScript in native builds.
  The source does not establish a universal zero-latency claim.
- `studio/src/audio/output-bridge.js` is an opt-in Android proof of concept that
  taps the Web Audio `outputStage`. The standard native Rust output path is
  separate; do not treat this experimental bridge as proof that Rust-rendered
  audio passes through the Web Audio graph.
- Audio behavior and performance must be verified on each actual output device.
  This source matrix does not replace Windows WASAPI, Android tablet/phone,
  USB-MIDI, NVDA, or TalkBack testing.

## Source references

- Startup and native-mode detection: `studio/src/app.js`,
  `studio/src/audio/rust-native-bridge.js`
- Native and browser audio graph setup: `studio/src/audio/audio-core.js`,
  `studio/src/audio/multi-layer-engine.js`,
  `studio/src/audio/sample-groove-player.js`
- Windows commands and host: `crates/soundgig-tauri/src/main.rs`,
  `crates/soundgig-host`
- Android bridge and engine: `android/app/src/main/java/com/soundgig/app/MainActivity.kt`,
  `android/app/src/main/java/com/soundgig/app/NativeAudio.kt`,
  `android/app/src/main/cpp/oboe_engine.cpp`,
  `crates/soundgig-ffi`

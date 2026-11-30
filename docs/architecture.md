# SoundGig Studio — Architecture & Signal-Flow Map

Packaged Windows and Android builds pair the workstation UI with the native
Rust audio engine and platform-specific MIDI/output hosts. Browser-only mode
uses the Web Audio fallback and does not run the audio engine in Rust. See the
[audio-path matrix](./audio-path-matrix.md) for synthesis, samples, effects,
MIDI, and output by platform.

---

## 1. Native Packaged-Build Signal Flow

```text
+--------------------------------------------------------------------------------------+
|             STUDIO WORKSTATION UI (Vite ES6 + CSS3; JavaScript controls)              |
|  Gig HUD | MAIN (Triton) | STAGE (4-Timbre) | SPLIT | FX | CHORDS | GROOVES | DEMO   |
|         88-Key Multi-Touch Keyboard + Kaoss X/Y + Pitch/Mod Wheels + Media Deck      |
+------------------------------------------+-------------------------------------------+
                                           |
             Windows: Tauri v2 IPC         |         Android: Origin-Locked
             (`rustBridge._invoke`         |         `@JavascriptInterface`
              allow-list, no global Tauri) |         (`__SOUNDGIG_ANDROID__` -> JNI)
                                           v
+--------------------------------------------------------------------------------------+
|                       NATIVE HOST & BRIDGE LAYER                                     |
|  Windows (`crates/soundgig-tauri` + `crates/soundgig-host`):                         |
|    - `AppBackend` + `EngineState(RwLock<EngineHandle>)` + `EngineSnapshot`           |
|    - `soundgig-wasapi-host` thread (owns `!Send` `cpal::Stream`)                     |
|    - `MidiManager` (`midir` USB MIDI + Running Status state machine)                 |
|    - `BankCache` (LRU lossless `i16` `.sgig` cache) + strict `TritonDatabase`        |
|    - `MediaGrantRegistry` (per-file canonical path grants, 256 MiB cap)              |
|                                                                                      |
|  Android (`crates/soundgig-ffi` + `android/app/src/main/cpp/oboe_engine.cpp`):       |
|    - 38-symbol C-ABI (`libsoundgig_ffi.so`), `MAX_SUPPORTED_FRAMES = 16_384`         |
|    - `SoundGigOboe` (`AAudio` Exclusive, `Usage::Game`, `3x` burst on <=128 frames)  |
|    - `MidiInputManager` -> direct JNI note dispatch to the native engine             |
|    - Lazy on-demand `.sgig` extraction + latest-wins patch coalescing                |
+------------------------------------------+-------------------------------------------+
                                           |
                       Lock-Free `rtrb` SPSC Ring Buffers:
                       - Control Command Ring (`EngineCommand`)
                       - Dedicated Hardware MIDI Ring (`MidiEvent`)
                       - WAV Recorder PCM Tap Ring (`131,072` `f32` samples)
                       - Deferred-Drop GC Ring (`2,048` + `256` spill buffer)
                                           v
+--------------------------------------------------------------------------------------+
|                  REAL-TIME AUDIO CORE (`crates/soundgig-core`)                       |
|  - 64-Voice Polyphonic Rompler (4-pt Catmull-Rom cubic Hermite, lossless `i16` PCM,  |
|    2 ms microfade voice stealing, natural damper/sostenuto/soft-pedal decay)         |
|  - 3-Osc + 5-Voice SuperSaw Virtual Analog (VA) Synth (TPT SVF, Hard Sync, Glide)    |
|  - Tonic Drone + Arpeggiator + 30 s Live Looper + Backing Media Deck + One-Shot SFX  |
|  - Studio FX Rack (Insert -> Stereo Chorus -> Ping-Pong Delay -> 8-Comb Freeverb +   |
|    +1-Octave Shimmer -> Soft-Clipper Safety Limiter; denormal-flushed)               |
|  - Master Bus -> `WavRecorderTap::push_stereo` (atomic stereo pair write)            |
+------------------------------------------+-------------------------------------------+
                                           v
                       WASAPI Output (Windows) / Oboe AAudio (Android)
```

Browser-only mode instead routes Web Audio PCM/synth nodes and the JavaScript
effects rack to `AudioContext.destination`; Web MIDI is available where the
browser supports it and permission is granted. The optional Android output
bridge is a separate Web Audio proof of concept, not the normal native Rust
output path.

---

## 2. Thread & Ownership Model

| Thread / Execution Context | Owner | Responsibilities | Synchronization & RT Rules |
|---|---|---|---|
| **UI / WebView Main Thread** | Vite ES6 (`studio/src/`) | DOM rendering, event-driven HUD updates, keyboard/touch input, preset browsing, and native control dispatch | Native packaged builds bypass JS note synthesis; browser-only builds use Web Audio. Cached DOM refs and diffed updates are checked by the PF-1 Vitest invariants (see [perf-baseline.md](./perf-baseline.md)). |
| **Native Control / IPC Thread(s)** | Tauri command pool (Windows) / `ioExec` & `sfxExec` (Android) | Patch & FX JSON validation, `.sgig` bank loading, media file decoding, telemetry polling | Pushes `EngineCommand` into `rtrb` SPSC ring; reclaims retired heap objects off-RT via `EngineHandle::drain_garbage()`. |
| **WASAPI Host Thread** (`soundgig-wasapi-host`) | `AudioHostClient` (`soundgig-tauri`) | Owns `!Send` `cpal::Stream`; handles device teardown & reopen | Receives `AudioHostCmd::Start` over `mpsc`; never touches UI locks; `EngineSnapshot::restore()` replays state onto the new `EngineHandle`. |
| **Real-Time Audio Callback Thread** | `cpal` WASAPI callback (Windows) / Oboe `onAudioReady` (Android) | Executes `Engine::render(&mut out)` / `soundgig_engine_render` | The allocation audit asserts zero heap activity for its covered render workloads. Deferred-drop handling keeps retired owners off the RT path; see [rt-audit.md](./rt-audit.md) for audited cases and limits. |
| **Hardware MIDI Callback Thread** | `midir` callback (`soundgig-host`) / `MidiInputManager` (Android) | Parses Running Status byte streams and dispatches note/CC/aftertouch/PC events | Dedicated SPSC MIDI ring + lock-free `[AtomicU16; 128]` CC table; zero mutexes, zero `Arc` drops, zero `drain_garbage()` on callback thread. |
| **WAV Writer Thread** (`soundgig-wav-writer`) | `WavRecordingSession` (`soundgig-core`) | Drains `rtrb::Consumer<f32>` to 16-bit stereo PCM WAV on disk | Supports deterministic `reattach_tap()` + `wait_for_reattach()` acknowledgement across audio device switches with zero sample loss. |

---

## 3. Workspace Crate Responsibilities

- **`crates/soundgig-core`**: Platform-independent real-time DSP engine (`Engine`, `EngineHandle`, `Voice`, `dsp`, `sgig`, `arpeggiator`, `looper`, `tonic_drone`, `performance`, `recorder`). Defines shared boundary constants `MAX_SUPPORTED_FRAMES = 16_384` and `MAX_LAYERS = 8`.
- **`crates/soundgig-host`**: Desktop host services (`audio_io` WASAPI, `midi_io` `midir` Running Status + hotplug, `bank_cache` LRU `i16` `.sgig` cache & strict import validation, `media_decode` with mid-file sample-rate/channel change rejection, `triton_db` strict bank resolution with zero arbitrary fallback, `settings`).
- **`crates/soundgig-ffi`**: C-ABI dynamic library (`libsoundgig_ffi.so`, 38 exported `extern "C"` symbols) consumed by `android/app/src/main/cpp/oboe_engine.cpp`. Enforces `finite_clamp` / `sanitize_fx` on all untrusted inputs and SeqCst Dekker quiesce between render and destroy.
- **`crates/soundgig-tauri`**: Windows desktop shell hosting the Vite `studio/dist` bundle, Tauri v2 IPC commands, `EngineSnapshot` device-switch recovery, and per-file `MediaGrantRegistry`.
- **`crates/soundgig-packer`**: Offline `.sgig` bank authoring/packing CLI using the same strict `.sgig` header/payload invariants as `soundgig-core`.
- **`crates/soundgig-desktop`**: Standalone native desktop harness and shared chord/demo databases.

---

## 4. Allocation-Audit & Boundary Evidence

- **Real-Time Allocation Audit**: Test-only allocator assertions report **0 allocs / 0 deallocs / 0 reallocs** for the listed render and MIDI workloads. These tests are not measurements of physical WASAPI/Oboe callback execution or every production path; see [rt-audit.md](./rt-audit.md) for scope.
- **C-ABI & FFI Invariants**: All 38 exported `extern "C"` symbols, pointer/length bounds, and float sanitization rules — see [ffi-invariants.md](./ffi-invariants.md).
- **Architectural Decision Records**:
  - [ADR-001: Native Audio Ownership & Deterministic Reattach](./adr/001-native-audio-ownership.md)
  - [ADR-002: WebView Bridge Security](./adr/002-webview-bridge-security.md)
- **Operations & Accessibility**: [Operational Runbook](./runbook.md), [Performance Baseline](./perf-baseline.md), and [Accessibility Audit](./accessibility-audit.md).

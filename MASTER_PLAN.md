# SoundGig Studio — Architecture & Engineering Reference (v2.x)

> **SoundGig Studio** (`d:\soundgig`) is a live-performance workstation combining a **100% native Rust real-time audio & DSP core (`soundgig-core`)** with a unified hardware-accelerated Studio UI across **Windows (Tauri v2 + WASAPI + `midir`)** and **Android (Google Oboe AAudio + JNI + WebView)**.

---

## 1. Crate & App Architecture

| Component | Path | Responsibility |
|---|---|---|
| **Audio & DSP Core** | `crates/soundgig-core` | 64-voice polyphonic PCM16/ADPCM rompler + VA synth, `rtrb` lock-free command & off-thread `DeferredDrop` GC rings, Catmull-Rom interpolation, Kaoss stereo SVF filter, full Master FX rack (EQ, Comp, Tube, Tape Sat, Lo-Fi, Auto-Pan, Tremolo, Rotary, Chorus, Delay, Reverb, Shimmer), Tonic Drone, Arpeggiator, Live Looper, atomic stereo WAV Recorder. |
| **Shared Host Layer** | `crates/soundgig-host` | Single canonical implementation of `triton_db` (325+ programs & 64 combis, strict bank mapping), bounded 4-worker `.sgig` `bank_cache`, zero-alloc chunked `audio_io` with live measured latency, hotplug-aware `midi_io`, `media_decode`, and `settings`. |
| **Android C-ABI FFI** | `crates/soundgig-ffi` | `cdylib` (`libsoundgig_ffi.so`) bridging `soundgig-core` + `soundgig-host::triton_db` to Android Oboe C++ (`oboe_engine.cpp`) and Kotlin JNI (`NativeAudio.kt`). |
| **Windows Studio Shell** | `crates/soundgig-tauri` | Tauri v2 desktop workstation (`SoundGig.exe` + NSIS Setup), WASAPI low-latency audio host thread, `midir` USB MIDI with hotplug, per-file scoped media grants + size caps. |
| **Asset Packer** | `crates/soundgig-packer` | Offline `.sgig` bank builder packing lossless PCM16 / IMA-ADPCM sample banks with JSON headers. |
| **Legacy Native Shell** | `crates/soundgig-desktop` | Experimental `eframe`/`egui` desktop frontend sharing `soundgig-host`. |
| **Studio Frontend UI** | `studio/` | Modular Vite/ES6 workstation UI (Triton console, 88-key touch/glissando keyboard, Kaoss X/Y pad, Workstation Device Rack, Groove Station, Media Deck, Looper, Piano Tutor, GIG-HUD). In native mode, WebView `AudioContext` stays suspended/disconnected so Rust owns 100% of synthesis & DAC output. |
| **Android App** | `android/` | Kotlin + Oboe AAudio C++ shell (`MainActivity.kt`, `NativeAudio.kt`, `MidiInputManager.kt`, `oboe_engine.cpp`), origin-locked `@JavascriptInterface` with command allow-list & range clamping, lazy per-bank `.sgig` extraction with `SGIG0001` header verification. |

---

## 2. Quality & Verification Gates

Every release build must pass all automated checks before packaging or deploying installers:

1. **Rust Lint Gate:** `cargo clippy --workspace --all-targets -- -D warnings`
2. **Rust Unit & Integration Tests:** `cargo test --workspace` (DSP, `.sgig` validation, FFI audible patch rendering, strict zero-unmatched Triton DB resolution, Tauri security & per-file media grant tests)
3. **Frontend Unit Tests & Chunked Build:** `cd studio && npm test && npm run build`
4. **Android Native Linkage & Lint:** `cargo build --release -p soundgig-ffi --target aarch64-linux-android` + `llvm-readelf` (`SONAME`/`NEEDED`) + `./gradlew assembleRelease`
5. **Windows Packaging:** `./build-windows.ps1` (Vite → Tauri v2 NSIS + portable `.7z` + `SHA256SUMS.txt`, all release assets `< 2 GiB`)

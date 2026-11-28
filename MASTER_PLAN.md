# SoundGig — Master Rebuild Plan (100% Native, Zero WebView)

> **Goal**: Rebuild `X:\midikey` (WILSONIX MIDIKEY) from the ground up into **SoundGig** (`d:\soundgig`) — a MainStage-grade live performance workstation with **sub-10ms keypress-to-sound latency**, **< 2ms patch switching**, **zero WebView/JavaScript audio**, and **full feature parity** with every musical & stage capability of the original app, running on a shared native Rust audio core for **Windows Desktop** and **Android**.

---

## 1. Why `X:\midikey` Failed (Root-Cause Diagnosis)

1. **No Real Native Audio Engine**:
   - **Windows (`src-tauri/src/main.rs`)**: Tauri only provided a file picker and file reader; all audio synthesis and DSP ran in WebView2 JavaScript (`AudioContext` + `AudioWorklet`) over shared-mode WASAPI.
   - **Android (`android/.../wilsonix-audio-engine.cpp`)**: JavaScript still rendered all voices in WebView, then shipped PCM over the Capacitor JNI bridge into a C++ ring buffer for Oboe — adding extra thread hops, buffer latency, and jitter.
2. **10-Minute Patch-Switch Freeze on Android**:
   - `X:\midikey\public` contains ~319 MB of compressed assets (`abletunes` FLACs, `banks` FLAC/MP3s, `samples` FLACs, `soundfonts-bin` concatenated MP3 `.pack` files).
   - Switching patches in WebView triggered dozens of `decodeAudioData()` calls inside WebView's constrained heap, causing GC stalls and OOM freezes.
3. **Gain Staging & Resampling Issues**:
   - WebAudio node chains + JS worklet resampling/gain staging degraded sound quality.

---

## 2. Target Native Architecture (Zero WebView)

| Layer | Windows Desktop | Android |
| :--- | :--- | :--- |
| **Audio & DSP Core** | `soundgig-core` (Rust, zero-alloc RT thread) | `soundgig-core` (same Rust crate via `cargo-ndk` `.so`) |
| **Audio Output HAL** | `cpal` (WASAPI Low-Latency / Exclusive, optional ASIO) | **Google Oboe / AAudio** (`LowLatency` + `Exclusive`, `onAudioReady` -> `soundgig_render`) |
| **MIDI I/O** | `midir` (direct WinMM / USB MIDI + MIDI Out) | **Android `MidiManager`** (`android.media.midi` -> JNI -> Rust lock-free queue) |
| **UI Framework** | `eframe` / `egui` (GPU-accelerated native Rust UI) | **Kotlin + Jetpack Compose** (100% native Android GPU UI) |
| **Sample Format** | `.sgig` pre-decoded binary PCM + metadata (instant RAM / mmap load) | `.sgig` pre-decoded binary PCM + metadata (mmap / direct native load) |

### Performance Targets
* **Keypress-to-Sound Latency**: **3–10 ms** (Windows WASAPI/ASIO), **8–20 ms** (Android AAudio Exclusive).
* **Patch Switching**: **< 2 ms** atomic pointer swap with **Patch Remain** (held notes & sustain tails ring out naturally).
* **Cold Boot**: **< 1 second** (background setlist pre-loader, zero runtime MP3/FLAC decoding).

---

## 3. Complete Feature Inventory (100% Parity with `X:\midikey`)

Every musical, stage, workstation, FX, MIDI, and utility feature from `X:\midikey` is mapped below:

### A. Sound Engines & Sample Assets
* **`.sgig` Asset Packer (`soundgig-packer`)** converting all `X:\midikey\public` banks:
  * `abletunes/` (`fm_piano`, `upright_piano` multi-velocity `.flac`)
  * `soundfonts-bin/` (135 GM/custom `.pack` + `.json` instruments)
  * `banks/` (`korg`, `yamaha-eos`, `mth_*` kits, `rx7_*`, `user-bank`)
  * `samples/` (`animal_edm`, `bloom_edm`, `synthesizer_you`)
* **64-Voice Polyphonic PCM Rompler**:
  * 4-point Catmull-Rom cubic Hermite interpolation, multi-velocity layers (`vl1`/`vl2`/`vl3`), loop-point playback, DAHDSR envelope, per-voice SVF filter (LP/HP/BP), sustain (CC64) + sostenuto, choke groups, and **click-free 2 ms microfade voice stealing**.
* **32-Voice Virtual Analog (VA) Synth Engine** (from `triton-va-engine.js` / `synth-engine.js`):
  * Dual detuned oscillators (Saw, Square, Triangle, Sine, Pulse/PWM), sub-oscillator, noise, resonant SVF filter, LFO modulation, unison/detune.
* **SFX Sound Generator** (from `sfx-sound-generator.js`) & **User Custom Sample Import** (WAV/FLAC/SF2).

### B. Multi-Layer Combi, Triton Workstation & Stage Mixing
* **Up to 8 Independent Zones / Layers** per Patch (`multi-layer-ui.js`, `split-console-ui.js`, `combi-timbres.js`):
  * Key range (`low_note..=high_note`), velocity range (`low_vel..=high_vel`), transpose (octave + semitones), fine tune, volume fader, pan, mute, solo, sustain pedal enable, pitch bend range, velocity curve override, and per-layer FX sends.
* **8 Combi Scene Snapshots per Patch** (instant Verse / Chorus / Bridge / Solo recall).
* **Triton Workstation Mode** (`triton-workstation-ui.js`, `triton-effects-matrix.js`):
  * Combi timbre matrix, IFX/MFX routing, dual arpeggiator/karplus-style workflow, timbre browser & search (`timbre-search-modal.js`, `custom-patch-browser.js`).
* **Setlist / Registration Manager** (`registration-manager.js`):
  * Ordered song/patch banks, instant Next/Prev patch pedals or hotkeys, `.sgigset` concert save/load.
* **Continuous Tonic Drone Pad** (`tonic-drone-engine.js`):
  * Smooth 1.5s crossfading ambient pad engine synced to patch key/root.

### C. Full FX Rack (All 22+ Effects from `src/audio/effects/`)
* **Per-Channel / Insert DSP (`channel-dsp-modal.js`)**: 3-Band EQ, Compressor, Tube Drive, Soft Clip, Piano Acoustics (damper resonance / body), Auto-Pan, Auto-Wah, Talkbox Filter, Bitcrusher, Vinyl Lo-Fi, Tape Saturation.
* **Modulation & Time / Master Rack (`fx-rack-ui.js`, `fx-rack-manager.js`, `spatial-engine.js`)**:
  * Chorus, Flanger, Phaser, Tremolo, Rotary Speaker (fast/slow ramp), Delay, Slapback Delay, Dub Echo, Stereo Widener, Reverb, Gated Reverb, Spring Reverb, Shimmer Reverb, Master 3-Band EQ & Brickwall Safety Limiter.

### D. MIDI & Live Playability
* **MIDI Input & Output (`midi-manager.js`, `midi-out.js`)**: Hot-plug USB/Bluetooth MIDI, external hardware MIDI Thru/Out routing, clock sync.
* **MIDI Learn (`midi-learn.js`, `default-midi-mappings.js`)**: Map any hardware CC/note to faders, knobs, scene snapshots, patch up/down, drone, or FX bypass.
* **Playability Tools**: Scale Lock (`scale-lock.js`), Velocity Curves (`velocity-curve.js`), Chord Detection (`chord-detection.js`), QWERTY Keyboard (`qwerty-keyboard.js`).
* **Performance Controllers**:
  * **88-Key Interactive Glissando Keyboard** (`virtual-keyboard.js`) with multi-touch & split-zone color bars.
  * **Arpeggiator** (`arpeggiator.js`), **Chord Pads** (`chord-pads.js`), **XY Modulation Pad** (`xy-pad-ui.js`).

### E. Stage UI, Telemetry & Secondary Workstation Tools
* **GIG-HUD (`gig-hud.js`)**: Dark Stage & High-Visibility Sunlight mode, live Audio Visualizer (`audio-visualizer.js` oscilloscope/spectrum/LED peak meters), CPU %, polyphony, real hardware latency telemetry (`latency-meter.js`), Panic (All Notes Off), Diagnostics Logger (`logger-ui.js`).
* **Workstation & Practice Tools**:
  * **Live Looper** (`looper.js`)
  * **Groove Player** (`groove-player-ui.js`, `sample-groove-player.js`)
  * **Backing Track / Media Player** (`media-player-engine.js`, `media-player-ui.js`)
  * **Master Stereo Recorder** (`master-recorder.js` — direct-to-WAV)
  * **MIDI Converter** (`midi-converter-engine.js`) & **Demo Station** (`demo-station.js`)
  * **Piano Tutor & Theory Course Deck** (`piano-tutor-canvas.js`, `theory-course-deck.js`, `theory-exercises.js`)

---

## 4. Phased Implementation Roadmap

### Phase 1: Native Audio Core & `.sgig` Packer (`soundgig-core` + `soundgig-packer`)
* Build `soundgig-packer` to convert all `X:\midikey\public` assets (`abletunes`, `soundfonts-bin`, `banks`, `samples`) into `.sgig` binary banks.
* Build `soundgig-core`:
  * Lock-free `rtrb` MIDI & control ring buffer.
  * 64-voice PCM Rompler (4-point cubic Hermite interpolation, multi-velocity, DAHDSR, SVF filter, sustain + 2ms microfade voice stealing).
  * 32-voice VA Synth engine.
  * 8-layer Combi/Split engine + Patch Remain + 8 Scene Snapshots state.
  * Core Master/Send FX (Chorus, Delay, Reverb, Shimmer, EQ, Safety Limiter).
* Unit tests for voice stealing, cubic interpolation, lock-free queue, and `.sgig` loading.

### Phase 2: Windows Desktop Live Rig (`soundgig-desktop`) — *First Playable Milestone*
* `cpal` WASAPI low-latency output (64/128/256/512 frames) + `midir` hot-plug MIDI In/Out.
* Background setlist pre-loader (< 2ms patch switching).
* `eframe`/`egui` GPU Stage UI:
  * Dark Stage & Sunlight Mode themes, GIG-HUD, real latency/CPU/polyphony meters, oscilloscope/peak meters.
  * Setlist & 8 Scene Snapshots, 8-Channel Strip Mixer, Split/Layer Key Zone bar, Layer Inspector, Timbre Search/Browser.
  * Interactive 88-key glissando keyboard + QWERTY keyboard.
* **Milestone Check**: Run on Windows, verify audio quality, < 10ms latency, and < 2ms patch switching.

### Phase 3: Full Live Performance, FX Matrix & MIDI Parity
* Implement remaining 22+ insert/master FX (`Rotary`, `Phaser`, `Flanger`, `TubeDrive`, `TapeSat`, `AutoWah`, `Talkbox`, `Bitcrusher`, `Vinyl`, `Spring/Gated Reverb`, `DubEcho`, `Compressor`, `PianoAcoustics`, `SpatialEngine`).
* Implement **Continuous Tonic Drone Pad**, **Arpeggiator**, **Chord Pads**, **XY Pad**, **Scale Lock**, **Velocity Curves**, **MIDI Learn**, **Chord Detection**, and **Triton Workstation / Combi Effects Matrix**.
* Concert/Setlist `.sgigset` save/load + User WAV/FLAC/SF2 import.

### Phase 4: Native Android App (`soundgig-android`) — *Zero WebView*
* Cross-compile `soundgig-core` to `arm64-v8a` / `armeabi-v7a` `.so` via `cargo-ndk`.
* C++ **Google Oboe / AAudio Exclusive** callback calling `soundgig_render()` directly.
* Native Android `MidiManager` -> JNI -> Rust lock-free MIDI queue.
* **Kotlin + Jetpack Compose** native UI (tablet & phone responsive, multi-touch glissando keybed, touch faders, setlist, scene snapshots, sunlight mode).
* Build & verify APK on real Android hardware via `adb`.

### Phase 4B: Browser Debug & Live-Testing Build (`soundgig-web`)
* Compile `soundgig-core` + `egui` to **WebAssembly (WASM)** + `AudioWorklet` + WebMIDI for quick browser-based UI/feature debugging and LAN testing (keeping native `.exe` and `.apk` as the zero-WebView production stage apps).

### Phase 5: Secondary Workstation & Practice Tools
* **Live Looper** (synced multi-track loop engine in Rust).
* **Groove Player** & **Backing Track Audio Player**.
* **Master WAV Recorder**, **MIDI Converter**, **Demo Station**, and **Piano Tutor / Theory Deck**.

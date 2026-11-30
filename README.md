# SOUNDGIG STUDIO 🎹⚡

> **The self-contained live keys workstation for Windows and Android — one offline app, one proven-reliable engine, an entire rig ready on downbeat.**
> _Native Rust audio from the USB MIDI wire to the speaker: 342 lossless `.sgig` banks, a hybrid synthesizer, combis, splits, FX, grooves, looper and recording — with zero JavaScript audio DSP in native mode and an automated audit proving the real-time threads never allocate._

[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0078D6?style=for-the-badge&logo=windows)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.2)
[![Platform: Android](https://img.shields.io/badge/Platform-Android%208.0%2B%20%7C%20ARM64-3DDC84?style=for-the-badge&logo=android)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.2)
[![Audio: Native Rust DSP](https://img.shields.io/badge/Audio-Rust%20WASAPI%20%2F%20Oboe%20AAudio-FF6F00?style=for-the-badge&logo=rust)](https://github.com/ewceniza9009/soundgig)
[![Framework: Tauri v2 + Vite](https://img.shields.io/badge/Shell-Tauri%20v2%20%2B%20Native%20WebView-673AB7?style=for-the-badge)](https://tauri.app/)
[![Version: v2.3.2](https://img.shields.io/badge/Version-v2.3.2-blue?style=for-the-badge)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.2)

---

## 🎯 The Goal: One Rig, Ready for Every Stage

SoundGig Studio is a **complete keyboard rig in one offline app** — built for the player who walks in with a Windows laptop or Android tablet, plugs in a controller, and starts playing in seconds.

A single native engine owns the whole path from hardware MIDI to the speaker. That focus keeps startup instant, patch changes fast, and performance steady under stage pressure.

We optimize for, in order:

1. **Steady under pressure.** The audio render and hardware MIDI callback paths are proven zero-allocation with an automated custom-allocator audit ([docs/rt-audit.md](docs/rt-audit.md)) whose self-test keeps the proof honest. Voice stealing, patch swaps, looper, media deck, one-shots, recorder reattach and MIDI hotplug are all covered at 0 allocations / 0 deallocations / 0 reallocations.
2. **At home on any stage.** The same `soundgig-core` engine and the same lossless `.sgig` banks run on Windows 10/11 (WASAPI) and Android 8+ ARM64 (Oboe AAudio). Hardware USB/OTG MIDI feeds the audio callback directly through the native path.
3. **Ready on downbeat.** Sounds and entitlement live locally, so the rig is ready the moment it opens. Cached patches switch in **< 2 ms**, and switching output devices while recording preserves the take with a deterministic lock-free reattach handshake.
4. **A whole rig in one app.** 342 banks, a 3-oscillator VA synth, 4-timbre combis, dual-zone splits, a full studio FX rack, grooves, drum pads, tonic drone, looper, chord matrix, WAV recording and an 88-key multitouch keyboard.

**One idea behind it all:** keep the instrument self-contained so the player can stay inside the performance.

### What That Looks Like in Practice:

- ⚡ **Zero JavaScript Audio & Zero Decode Freeze** — WebAudio synthesis and `decodeAudioData()` are bypassed completely. Every note, chord, sustain pedal, pitch bend, mod wheel, combi stack, FX chain, Tonic Drone, and one-shot SFX runs in compiled native Rust (`soundgig-core`).
- 🎹 **342 Lossless 16-Bit `.sgig` Sample Banks** — Pre-decoded multi-velocity Concert Grand, Abletunes FM DX7 & Studio Upright pianos, Korg M1/X5D/Triton, Yamaha EOS, Roland SC-55/D-50/Juno, 16 Drum Kits (RX7, TR-909, MTH), Genuine Saxophones, Choirs, Brass, Strings, EDM leads, and Studio SFX—switching cached patches in **< 2 ms**.
- 🔌 **0 ms WebView Overhead on USB MIDI** — Hardware USB/OTG MIDI controllers connect directly to native Rust (`midir` on Windows, `MidiInputManager -> JNI` on Android) and feed the audio callback directly while lock-free bitmask telemetry lights up the on-screen 88-key keyboard and Piano Tutor in real time.
- 🎚️ **Tactile Stage Mixing & 4-Timbre Combis** — Real-time faders for Concert Grand, Warm Ambient Pad, Shimmer Strings, and Sub Bass with 8 Scene Snapshots per combi and per-layer FX bypass routing.
- 🧘 **Native Continuous Tonic Drone Pad** — Dedicated ambient drone engine persisting smoothly across patch changes with live key & brightness tone control.
- 🖥️ **Instant Dark Maximized Startup** — Launches cleanly into full-screen maximized desktop mode (Windows) or immersive edge-to-edge landscape mode (Android) with zero white-flash startup flicker.
- ☀️ **Dark Studio & Sunlight Light Modes** — Crisp visibility from dark concert stages to outdoor daytime gigs.

---

## 🚀 Official Production Downloads (`v2.3.2`)

| Package / Distribution | Target Platform | Architecture | Notes | Download |
| :--- | :--- | :---: | :--- | :---: |
| **Windows Portable Full Studio (`.7z`)** | Windows 10 / 11 | x64 | Ready-to-run `SoundGig.exe` + all 342 lossless `.sgig` banks (extract & double-click) | [⬇️ v2.3.2 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.2) |
| **Windows NSIS Setup Installer (`.exe`)** | Windows 10 / 11 | x64 | Standard Windows Start Menu / Desktop installer for `SoundGig Studio` | [⬇️ v2.3.2 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.2) |
| **Android Studio Release APK (`.apk`)** | Android 8.0+ (Oreo & later) | ARM64 (`arm64-v8a`) | Self-contained signed release APK with full Studio UI + Oboe AAudio + all 342 lossless `.sgig` banks | [⬇️ v2.3.2 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.2) |

> **Tip for Windows NSIS Setup Users:** The lightweight `.exe` installer installs `SoundGig Studio` cleanly into Windows. For all 342 lossless `.sgig` sample banks, either grab the all-in-one **Windows Portable Full Studio (`.7z`)** or place the `assets/banks/` folder alongside the installed `SoundGig Studio.exe`.

---

## 🆕 What's New in `v2.3.2`

Maintenance/bugfix release on top of `v2.3.1`. No new instruments, FX, or licensing changes.

### 🎹 Playability & Demos
- **Demo/arpeggiator isolation** — Starting a demo now disables/stops the arpeggiator and demo stop/panic clears arp state, preventing runaway virtual-keyboard note animation when demos play.

### 🔊 Output Level
- **Higher usable master output** — Increased Web Audio master bus headroom and adjusted the perceptual master-volume taper so patches are fuller and more audible through real output speakers at normal slider settings, while keeping downstream limiter/soft-clip protection.

> **Android update note:** `v2.3.2` remains signed with the provider release keystore introduced in `v2.3.1`. If you installed the debug-signed `v2.3.0` APK, uninstall it before installing `v2.3.1`/`v2.3.2`.

## 🆕 What's New in `v2.3.1` (previous release)

Maintenance/bugfix release on top of `v2.3.0`. No new instruments, FX, or licensing changes.

### 🎹 Playability & Timing
- **Arpeggiator keeps held notes** — Starting or restarting the arpeggiator no longer clears the keys you are holding; releasing the keys still stops it cleanly.
- **Monotonic native audio clock** — Arpeggio scheduling and native note-on/off timings now use `audioCore.now()` (`performance.now()` in native mode) instead of `AudioContext.currentTime`, avoiding backwards clock jumps, missed steps, or silence when Web Audio is suspended. Covered by a new Vitest regression test.

### 📦 Android Build & Release CI
- **Reliable `.sgig` bank sync** — Android builds now copy all current `.sgig` banks with `robocopy` instead of relying on a hard-coded 342-file count, so new or updated banks always reach the APK.
- **Release workflow SDK setup** — Android SDK/NDK packages are passed to `setup-android@v3` as a single-line string, fixing multi-line YAML input handling in the release workflow.

### 🧩 Developer Contracts
- Added a versioned Protocol Buffers schema at [`proto/soundgig/v1/soundgig.proto`](proto/soundgig/v1/soundgig.proto) describing entitlement, engine snapshots, MIDI events, and telemetry as a language-neutral interchange contract. It is schema-only; no runtime dependency or app behavior change.

## 🆕 What's New in `v2.3.0` (previous release)

A major production-hardening release across the native Rust DSP core, Windows Tauri host, Android Oboe runtime, and Studio UI:

### ⚡ Real-Time Audio, MIDI & Engine Reliability
- **Proven Zero-Allocation Audio & MIDI Path** — Verified zero heap allocations or drops on the real-time audio and MIDI hotplug threads ([docs/rt-audit.md](docs/rt-audit.md)), with a shared bounded frame ceiling (`MAX_SUPPORTED_FRAMES`) and audited C-ABI FFI boundary ([docs/ffi-invariants.md](docs/ffi-invariants.md)).
- **Complete Hardware MIDI State Machine** — Proper Running Status handling across interleaved real-time messages, Program Change, Polyphonic Aftertouch, and Channel Pressure routing without fallback port misrouting.
- **Deterministic WAV Recorder & Device Switching** — Switching WASAPI output devices while recording preserves patch, FX, and active recording state deterministically via a lock-free reattach handshake.
- **Strict Bank Resolution & Unified Sample-Rate Policy** — Consistent 44.1 / 48 kHz import & playback policy and strict `.sgig` bank resolution across all 342 lossless soundbanks and 823 Triton programs / 64 combis.

### 🖥️ Performance, Accessibility & Workstation Polish
- **Event-Driven HUD & Keyed Updates** — Replaced full-DOM HUD re-renders and high-frequency polling with cached DOM references and keyed updates ([docs/perf-baseline.md](docs/perf-baseline.md)).
- **Tactile MPC Drum Pad Grid** — Color-coded 4-column tablet-friendly drum pad layout (Kick, Snare/Clap, Hats, Toms, Cymbals, Percussion) across all 16 drum kits (`RX7 1987`, `ROOM 88`, `ROOM 55`, `TR-909`, `MTH` & `STUDIO`) with instant multi-touch trigger feedback and full vintage low-rate sample support.
- **Keyboard Navigation, ARIA & Shortcuts Modal** — Full roving `tabindex` keyboard playability, `Escape` release/dismiss, screen-reader live announcements ([docs/accessibility-audit.md](docs/accessibility-audit.md)), and the new `?` Keyboard Shortcuts reference modal.

### 🔒 Security, Reproducible Builds & Engineering Docs
- **Hardened WebView Sandbox** — Strict CSP, `withGlobalTauri: false`, explicit native command allow-lists on Windows and Android, per-file media grant revocation, and static XSS guards.
- **Reproducible `--locked` Builds & Guarded Test Coverage** — Tracked `Cargo.lock`, exact local/CI gate parity (`cargo fmt`, `clippy -D warnings`, Rust + Vitest + Android Gradle lint/unit suites, golden audio and seeded property/fuzz tests), and architecture/runbook docs ([docs/architecture.md](docs/architecture.md), [docs/runbook.md](docs/runbook.md)).

---

## 🌟 Master Feature Catalog

### 🎹 1. Dual-Core Native Rust Sound Engines
- **Lossless `.sgig` Multi-Layer PCM Rompler**: 342 pre-decoded multi-velocity soundbanks (Acoustic Grand, Abletunes FM DX7 & Upright, Korg M1/X5D/Triton, Yamaha EOS, Roland SC-55/D-50/Juno, EDM Festival/Melodic, Orchestral, Choirs, Saxes, Drums, SFX).
- **Virtual Analog (VA) Subtractive Synth**: 3-oscillator + 5-voice SuperSaw unison detune, TPT State-Variable Filter (TVF), filter envelope, portamento glide, hard-sync leads, and expressive LFO modulation.

### 🎚️ 2. 4-Timbre Multi-Layer Combinations (Stage Combi) & Split Console
- **Up to 4 Simultaneous Stacked Layers** (up to 8 layers in native engine) with independent volume, pan, octave transposition, velocity range, key range, mute, solo, sustain toggle, and per-layer FX bypass.
- **64 Signature Combi Presets** plus custom user stack saving, setlists, and 8 Scene Snapshots per combi.
- **Dual-Zone Split Keyboard Console**: Split Lower/Upper zones at any key with independent instruments, octaves, and levels.

### 🎛️ 3. Master Studio FX Rack
- Tube Drive, Tape Saturation, Vinyl Lo-Fi Wobble, Heil Formant Talkbox, 4-Stage Stereo Phaser, Leslie 122 Rotary Speaker (Chorale/Fast), Stereo Auto-Pan, Optical Tremolo, Mid/Side Stereo Widener, 3-Band Master EQ, Studio Glue Compressor, Dimension-D Stereo Chorus, Analog Ping-Pong Delay, 8-Comb Concert Hall Freeverb, +1-Octave Worship Shimmer Reverb, and transparent Soft-Clipper Safety Limiter.
- **Master Kaoss X/Y Expression Pad**: Real-time lowpass filter sweep and space send control.

### 🥁 4. Sample Grooves, Drum Kits & Live SFX Soundboard
- **6 Synchronized 4-Bar Backing Grooves**: *Synthesizer You (80s Surf & Synth-Pop)*, *90s House Anthem*, *Neo-Soul & Lo-Fi Chillhop*, *Cinematic Worship Ballad*, *70s Funk & Disco*, and *Modern Trap & 808* with live BPM and 16-step LED sync.
- **9 Live Soundboard Categories**: Genuine Sax, Synth You FX, Concert Crowd, Human Vox, Nature Sounds, Percussions, 16 Drum Kits (`RX7 1987`, `TR-909`, `MTH Std/Power/Jazz/Brush/Orch/Elec`), DJ & Cinematic, and Weird Sci-Fi.

### 💾 5. Stage Performance Suite
- **32 Stage Rig Snapshots**: 4 Banks (A–D) × 8 Slots (1–8) with `F1`–`F8` instant recall and `.mkgig` JSON import/export.
- **12-Pad Chord Harmony Matrix & Clip Looper**: 11 chord banks (Basic, Ambient Ballad, Neo-Soul, Gospel, 90s R&B, Jazz Fusion, Pop, City Pop, Lo-Fi, Bossa, Synthwave) + Scale Lock & Velocity Curves.
- **Demo Station & Interactive Piano Tutor**: 20 built-in interactive song clips with visual key roll.
- **Backing Track Media Player**: Built-in audio/video deck supporting MP3, WAV, FLAC, OGG, M4A, AAC, and MP4 playlists.
- **88-Key Virtual Keyboard**: Multi-touch/mouse glissando, vertical hit-zone velocity, zoom presets (`2.5 OCT TOUCH`, `WIDE`, `COMPACT`, `88 FULL`), collapsible keyboard (`F4`), and optional docked Kaoss X/Y Pad + Performance Wheels.

---

## ⌨️ Keyboard Shortcuts

Press `?` (`Shift+/`) or click the `?` button in the top HUD at any time to open the in-app **Keyboard Shortcuts** reference dialog.

### Piano QWERTY Play
| Shortcut | Action |
| :--- | :--- |
| `Q–P / Z–/` | Play white keys (Melody layout) or `A–'` (DAW layout) |
| `2 3 5 6 7 9 0` | Play black keys (accidentals) |
| `Space` | Hold Damper / Sustain pedal (when no button is focused) |
| `- / Shift+=` | Shift QWERTY octave down / up |
| `` ` (Backquote) `` | Cycle Smart Chord voicing (Off, 7th, 9th, Dim) |
| `\ (Backslash)` | Toggle QWERTY layout (Melody / DAW) |

### Virtual Keyboard Navigation
| Shortcut | Action |
| :--- | :--- |
| `ArrowLeft / ArrowRight` | Move keyboard focus to adjacent piano key |
| `Home / End` | Jump to first / last visible piano key |
| `Enter / Space` | Play focused piano key |
| `Escape` | Release all held keyboard notes (Panic) |

### Stage Rig Snapshots
| Shortcut | Action |
| :--- | :--- |
| `F1–F8` | Recall Rig Slot 1–8 in active bank |
| `Shift+F1–F8` | Store current sound & FX to Rig Slot 1–8 |
| `F9–F12` | Switch Rig Banks A–D |

### Workspace & Help
| Shortcut | Action |
| :--- | :--- |
| `Ctrl+F4 / F4` | Toggle Piano Keys visibility |
| `? (Shift+/)` | Open Keyboard Shortcuts dialog |
| `Escape` | Close open dialog / popover or release held notes |

---

## 🏗️ Architectural Overview & Signal Flow

```
+---------------------------------------------------------------------------------------+
|                                   SOUNDGIG STUDIO                                     |
+---------------------------------------------------------------------------------------+
|  [GIG HUD] Sound Cockpit | Workspace Tabs | Rig Banks A-D | Audio/MIDI Cockpit | VOL  |
+---------------------------------------------------------------------------------------+
|                      UNIFIED WORKSTATION UI (Vite ES6 + CSS3)                         |
|   MAIN (Triton) | STAGE (4-Timbre Combi) | SPLIT | FX RACK | CHORDS | GROOVES | DEMO  |
|                88-Key Multi-Touch Keyboard + Kaoss X/Y + Pitch/Mod Wheels             |
+---------------------------------------------------------------------------------------+
|                      THIN IPC / JNI BRIDGE (Zero JS Audio DSP)                        |
|   Windows: Tauri v2 IPC (Lock-Free EngineHandle)  |  Android: @JavascriptInterface    |
+---------------------------------------------------------------------------------------+
|                     NATIVE RUST AUDIO CORE (`crates/soundgig-core`)                   |
|  +-------------------------------------+  +-----------------------------------------+ |
|  | 64-Voice Lossless .sgig Rompler     |  | 3-Osc + Unison Virtual Analog (VA)      | |
|  | (Catmull-Rom, LRU RAM Cache, SFX)   |  | (TPT SVF, Hard Sync, Portamento, LFO)   | |
|  +-------------------------------------+  +-----------------------------------------+ |
|  +-------------------------------------+  +-----------------------------------------+ |
|  | Tonic Drone + Looper + WAV Recorder |  | Studio FX Chain (Insert -> Chorus ->    | |
|  | (Lock-Free rtrb Ring Buffers)       |  |  Ping-Pong Delay -> Hall + Shimmer)     | |
|  +-------------------------------------+  +-----------------------------------------+ |
+---------------------------------------------------------------------------------------+
|                          NATIVE HARDWARE AUDIO & MIDI I/O                             |
|  Windows: cpal WASAPI + midir USB MIDI  |  Android: Google Oboe AAudio + MidiManager  |
+---------------------------------------------------------------------------------------+
```

---

## 📱 Android Tablet & Xiaomi HyperOS Tip

Xiaomi tablets (MIUI / HyperOS) enable a 3-finger screenshot gesture by default that can interrupt 3+ note chords. To play full chords uninterrupted:
1. Open **Settings** → **Additional settings** → **Gesture shortcuts**.
2. Disable **Take a screenshot (Slide 3 fingers down)** and **Partial screenshot (Press and hold 3 fingers)**.
3. *(Optional)* Add **SoundGig Studio** to **Game Turbo** and disable 3-finger gestures automatically during gigs.

---

## 💻 Building from Source

### Prerequisites
- **Rust Toolchain**: `1.80+` with `x86_64-pc-windows-msvc` (Windows) and `aarch64-linux-android` (Android)
- **Node.js**: `v20+` / `v22+`
- **Tauri CLI v2**: `cargo install tauri-cli` (for Windows NSIS installer builds)
- **Android SDK & NDK 27** (`ANDROID_NDK_HOME`) + **JDK 17** (for Android APK builds)

### Local & CI Verification Gate (Exact Parity)

Run these commands locally before pushing — they match `.github/workflows/ci.yml` and `build-windows.ps1` preflight identically:

```powershell
# 1. Studio frontend (run before Tauri workspace checks: generate_context! needs studio/dist)
cd studio
npm ci
npm test
npm run build
npm audit --audit-level=high
cd ..

# 2. Rust formatting, lint (-D warnings), and locked workspace tests
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --jobs 2
cargo test --locked -p soundgig-host --all-features --jobs 2
```

### Build Commands

```powershell
# 1. Clone repository
git clone https://github.com/ewceniza9009/soundgig.git
cd soundgig

# 2. Build Studio frontend bundle & verify tests
cd studio
npm ci
npm test
npm run build
cd ..

# 3. Build Windows Desktop Release Binary (or NSIS Installer via preflight-gated script)
cargo build --release --locked -p soundgig-tauri
# Or run full preflight + Windows NSIS + Portable build:
powershell -ExecutionPolicy Bypass -File .\build-windows.ps1

# 4. Build Signed Android ARM64 Release APK
powershell -ExecutionPolicy Bypass -File .\build-android.ps1
# Output: dist-apk\SoundGig-Studio-release.apk
```

---

## 📜 License & Copyright

Copyright © 2026 **Erwin Wilson Ceniza**.
Built with Rust, Tauri v2, Vite, and Google Oboe.

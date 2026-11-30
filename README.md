# SOUNDGIG STUDIO 🎹⚡

> **A portable live keyboard workstation for Windows and Android — local sounds, a native Rust audio core in packaged builds, and performance controls in one app.**
> _Packaged native builds render instrument audio in Rust through WASAPI (Windows) or Oboe/AAudio (Android). Browser-only mode uses the Web Audio fallback; see the [audio-path matrix](docs/audio-path-matrix.md). Scope and limits are described under the goal below._

[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0078D6?style=for-the-badge&logo=windows)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.3)
[![Platform: Android](https://img.shields.io/badge/Platform-Android%208.0%2B%20%7C%20ARM64-3DDC84?style=for-the-badge&logo=android)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.3)
[![Audio: Native Rust DSP](https://img.shields.io/badge/Audio-Rust%20WASAPI%20%2F%20Oboe%20AAudio-FF6F00?style=for-the-badge&logo=rust)](https://github.com/ewceniza9009/soundgig)
[![Framework: Tauri v2 + Vite](https://img.shields.io/badge/Shell-Tauri%20v2%20%2B%20Native%20WebView-673AB7?style=for-the-badge)](https://tauri.app/)
[![Version: v2.3.3](https://img.shields.io/badge/Version-v2.3.3-blue?style=for-the-badge)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.3)

---

## 🎯 The Goal: A Portable Live Keyboard Workstation

SoundGig Studio is a **local-first live keyboard workstation** for players who want a familiar set of sounds and performance tools on a Windows laptop or Android tablet. The aim is practical: reduce setup, keep sounds and entitlement local, and put the controls used during a performance in one place. It is not positioned as a universal replacement for every hardware rig or as a guarantee of identical results on every device.

In packaged Windows and Android builds, `soundgig-core` renders notes and `.sgig` samples through platform-native audio and MIDI hosts. Browser-only mode uses the JavaScript/Web Audio engines instead. The UI and control logic still run in JavaScript in native builds; see the [audio-path matrix](docs/audio-path-matrix.md) for exact boundaries.

What we optimize for, in order:

1. **Predictable core behavior.** Automated allocator audits cover selected native render and MIDI workloads, not every runtime path or device. `Automated invariant:` [docs/rt-audit.md](docs/rt-audit.md).
2. **Local, repeatable sounds.** Packaged builds include local `.sgig` banks and entitlement, so core instrument use does not depend on an online service. `Source invariant:`.
3. **One rig on two hosts.** The same `soundgig-core` engine and `.sgig` bank format are used by Windows 10/11 (WASAPI) and Android 8+ ARM64 tablets and phones (Oboe AAudio), with native USB/OTG MIDI where supported. Device and controller behavior still needs verification per setup. `Source invariant:`.
4. **Useful breadth without promising perfection.** 342 banks, a 3-oscillator VA synth, 4-timbre combis, dual-zone splits, a studio FX rack, grooves, drum pads, tonic drone, looper, chord matrix, WAV recording, and an 88-key multitouch keyboard are a feature inventory — not a claim that every tool is required for every performance or equally validated on every host. `Feature inventory:`.
5. **Fewer context switches.** Sounds, rigs, layers, recording, and note recovery are kept inside the workstation so the player can stay with the instrument. The target is better stage ergonomics, not a claim that every edge case is solved.

**Evidence boundaries:** This README does not claim universal sub-10 ms latency, a fixed patch-switch time, zero input latency, completed NVDA/TalkBack signoff, or identical behavior on all devices. See [perf baseline](docs/perf-baseline.md), [RT audit](docs/rt-audit.md), [audio-path matrix](docs/audio-path-matrix.md), and [accessibility audit](docs/accessibility-audit.md) for measured, source-level, and pending evidence.

**One idea behind it all:** keep the instrument self-contained so the player can spend less time managing tools and more time playing.

### What That Looks Like in Practice:

- ⚡ **Native Rust Audio in Packaged Builds** — Windows and Android native builds route note synthesis, instrument samples, and supported DSP through `soundgig-core`. Browser-only builds use the Web Audio fallback; native-mode UI and control logic still run in JavaScript.
- 🎹 **342 Lossless 16-Bit `.sgig` Sample Banks** — Multi-velocity Concert Grand, Abletunes FM DX7 & Studio Upright pianos, Korg M1/X5D/Triton, Yamaha EOS, Roland SC-55/D-50/Juno, 16 Drum Kits (RX7, TR-909, MTH), Genuine Saxophones, Choirs, Brass, Strings, EDM leads, and Studio SFX.
- 🔌 **Native USB/OTG MIDI Routing** — Hardware controllers use `midir` on Windows and `MidiInputManager -> JNI` on Android. The repository does not claim zero input latency; native telemetry also updates the on-screen keyboard.
- 🎚️ **Tactile Stage Mixing & 4-Timbre Combis** — Real-time faders for Concert Grand, Warm Ambient Pad, Shimmer Strings, and Sub Bass with 8 Scene Snapshots per combi and per-layer FX bypass routing.
- 🧘 **Native Continuous Tonic Drone Pad** — Dedicated ambient drone engine persisting smoothly across patch changes with live key & brightness tone control.
- 🖥️ **Instant Dark Maximized Startup** — Launches cleanly into full-screen maximized desktop mode (Windows) or immersive edge-to-edge landscape mode (Android) with zero white-flash startup flicker.
- ☀️ **Dark Studio & Sunlight Light Modes** — Crisp visibility from dark concert stages to outdoor daytime gigs.

---

## 🚀 Official Production Downloads (`v2.3.3`)

| Package / Distribution | Target Platform | Architecture | Notes | Download |
| :--- | :--- | :---: | :--- | :---: |
| **Windows Portable Full Studio (`.7z`)** | Windows 10 / 11 | x64 | Ready-to-run `SoundGig.exe` + bundled lossless `.sgig` banks (extract & double-click) | [⬇️ v2.3.3 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.3) |
| **Windows NSIS Setup Installer (`.exe`)** | Windows 10 / 11 | x64 | Standard Windows Start Menu / Desktop installer for `SoundGig Studio` | [⬇️ v2.3.3 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.3) |
| **Android Studio Release APK (`.apk`)** | Android 8.0+ (Oreo & later), including tablets | ARM64 (`arm64-v8a`) | Self-contained signed release APK with full Studio UI, Oboe AAudio, and bundled lossless `.sgig` banks | [⬇️ v2.3.3 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.3.3) |

> **Tip for Windows NSIS Setup Users:** The lightweight `.exe` installer installs `SoundGig Studio` cleanly into Windows. For all 342 lossless `.sgig` sample banks, either grab the all-in-one **Windows Portable Full Studio (`.7z`)** or place the `assets/banks/` folder alongside the installed `SoundGig Studio.exe`.

---

## 🆕 What's New in `v2.3.3`

Maintenance, output-level, and release-engineering update on top of `v2.3.2`. No new instruments, FX, or licensing changes.

### 🎚️ Unified Master Output
- **One 2.2x ceiling everywhere** — Web Audio, Tauri/WASAPI, Android/Oboe, and the Windows UI now share the same master-gain contract. At 80% the master slider maps to ~1.84x; at 100% it maps to 2.2x before the limiter/soft-clip stages.
- **Fuller sound at normal slider settings** — Patches remain more audible through real speakers and Bluetooth outputs while downstream protection is unchanged.

### 🤖 Android & UI Fixes
- **Hidden Android shortcut help button** — The `?` shortcut button is hidden on Android while the internal shortcut handler remains intact.
- **Triton LCD overlap fix** — Prevents brand/workstation text from overlapping the Triton LCD (PR #15).
- **Media deck output boost** — Media-player output now uses a clamped Web Audio gain stage with limiter protection, default 175% / max 200% (PR #17).

### 🚀 Release Engineering
- Automated GitHub Release publishing for `v*` tags and added `scripts/bump-version.ps1`.
- Fixed an invalid release workflow `if:` expression that used `secrets` (PR #16).
- Includes the audio-path/accessibility/evidence alignment and cargo-audit policy fix from earlier PRs.
- Release target and packaged binaries are built from the same commit, `93a2dd7`.

> **Android signing note:** `v2.3.3` is a release-signed APK verified on the maintainer's Xiaomi tablet. Certificate SHA-256: `ffe74061e9c9f35a638c04d5506575c87d0495440bb03a5502609e0284b1d05e`. If you installed a debug-signed older build, uninstall it first because signatures differ. Verify the downloaded asset against `SHA256SUMS-v2.3.3.txt` before installing.

## 🆕 What's New in `v2.3.2`

Maintenance/bugfix release on top of `v2.3.1`. No new instruments, FX, or licensing changes.

### 🎹 Playability & Demos
- **Demo/arpeggiator isolation** — Starting a demo now disables/stops the arpeggiator and demo stop/panic clears arp state, preventing runaway virtual-keyboard note animation when demos play.

### 🔊 Output Level
- **Higher usable master output** — Increased Web Audio master bus headroom and adjusted the perceptual master-volume taper so patches are fuller and more audible through real output speakers at normal slider settings, while keeping downstream limiter/soft-clip protection.

## 🆕 What's New in `v2.3.1`

Maintenance/bugfix release on top of `v2.3.0`. No new instruments, FX, or licensing changes.

### 🎹 Playability & Timing
- **Arpeggiator keeps held notes** — Starting or restarting the arpeggiator no longer clears the keys you are holding; releasing the keys still stops it cleanly.
- **Monotonic native audio clock** — Arpeggio scheduling and native note-on/off timings now use `audioCore.now()` (`performance.now()` in native mode) instead of `AudioContext.currentTime`, avoiding backwards clock jumps, missed steps, or silence when Web Audio is suspended. Covered by a new Vitest regression test.

### 📦 Android Build & Release CI
- **Reliable `.sgig` bank sync** — Android builds now copy all current `.sgig` banks with `robocopy` instead of relying on a hard-coded 342-file count, so new or updated banks always reach the APK.
- **Release workflow SDK setup** — Android SDK/NDK packages are passed to `setup-android@v3` as a single-line string, fixing multi-line YAML input handling in the release workflow.

### 🧩 Developer Contracts
- Added a versioned Protocol Buffers schema at [`proto/soundgig/v1/soundgig.proto`](proto/soundgig/v1/soundgig.proto) describing entitlement, engine snapshots, MIDI events, and telemetry as a language-neutral interchange contract. It is schema-only; no runtime dependency or app behavior change.

## 🆕 What's New in `v2.3.0`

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
- **32 Stage Rig Snapshots**: 4 Banks (A–D) × 8 Slots (1–8) with `F1`–`F8` recall and `.mkgig` JSON import/export.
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
| `Melody: Q–P / Z–/ / [ ]` | Play white keys |
| `Melody: 2 3 5 6 7 9 0 = / S D G H J L ;` | Play black keys |
| `DAW: A–' / Z–/` | Play white keys |
| `DAW: W E T Y U O P [ ]` | Play black keys |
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

Packaged Windows and Android builds use the native Rust engine and platform
audio hosts. Browser-only mode uses JavaScript audio engines and Web Audio. The
platform-specific synthesis, sample, effects, MIDI, and output paths are
summarized in the [audio-path matrix](docs/audio-path-matrix.md).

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
|                THIN IPC / JNI BRIDGE (native packaged builds)                        |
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

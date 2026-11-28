# SOUNDGIG STUDIO 🎹⚡

> **Native Rust Ultra-Low-Latency Live Performance Workstation, Lossless `.sgig` Rompler & Hybrid Synthesizer**
> _Engineered for high-pressure live stage gigs, touring keyboardists, worship teams, bands, and session players. Powered by a single zero-allocation Rust DSP core across **Windows (WASAPI + Tauri v2)** and **Android Tablets/Phones (Google Oboe AAudio)** with zero JavaScript audio overhead._

[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0078D6?style=for-the-badge&logo=windows)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.2.3)
[![Platform: Android](https://img.shields.io/badge/Platform-Android%208.0%2B%20%7C%20ARM64-3DDC84?style=for-the-badge&logo=android)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.2.3)
[![Audio: Native Rust DSP](https://img.shields.io/badge/Audio-Rust%20WASAPI%20%2F%20Oboe%20AAudio-FF6F00?style=for-the-badge&logo=rust)](https://github.com/ewceniza9009/soundgig)
[![Framework: Tauri v2 + Vite](https://img.shields.io/badge/Shell-Tauri%20v2%20%2B%20Native%20WebView-673AB7?style=for-the-badge)](https://tauri.app/)
[![Version: v2.2.3](https://img.shields.io/badge/Version-v2.2.3-blue?style=for-the-badge)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.2.3)

---

## 🎯 The Vision: A Concert-Grade Native Workstation Without the $3,000 Rig

Traditional live keyboard rigs are heavy, fragile, and expensive—either a 45-lb hardware workstation or a bloated DAW host with multi-minute sample load stalls and recurring subscriptions.

### The SoundGig Studio Architecture:
**The complete workstation UI paired with a 100% native Rust real-time audio, `.sgig` sample, DSP, and hardware USB MIDI engine—running identically on a Windows laptop or an Android tablet.**

- ⚡ **Zero JavaScript Audio & Zero Decode Freeze** — WebAudio synthesis and `decodeAudioData()` are bypassed completely. Every note, chord, sustain pedal, pitch bend, mod wheel, combi stack, FX chain, Tonic Drone, and one-shot SFX runs in compiled native Rust (`soundgig-core`).
- 🎹 **342 Lossless 16-Bit `.sgig` Sample Banks** — Pre-decoded multi-velocity Concert Grand, Abletunes FM DX7 & Studio Upright pianos, Korg M1/X5D/Triton, Yamaha EOS, Roland SC-55/D-50/Juno, 16 Drum Kits (RX7, TR-909, MTH), Genuine Saxophones, Choirs, Brass, Strings, EDM leads, and Studio SFX—switching cached patches in **< 2 ms**.
- 🔌 **0 ms WebView Overhead on USB MIDI** — Hardware USB/OTG MIDI controllers connect directly to native Rust (`midir` on Windows, `MidiInputManager -> JNI` on Android) and feed the audio callback directly while lock-free bitmask telemetry lights up the on-screen 88-key keyboard and Piano Tutor in real time.
- 🎚️ **Tactile Stage Mixing & 4-Timbre Combis** — Real-time faders for Concert Grand, Warm Ambient Pad, Shimmer Strings, and Sub Bass with 8 Scene Snapshots per combi and per-layer FX bypass routing.
- 🧘 **Native Continuous Tonic Drone Pad** — Dedicated ambient drone engine persisting smoothly across patch changes with live key & brightness tone control.
- 🖥️ **Instant Dark Maximized Startup** — Launches cleanly into full-screen maximized desktop mode (Windows) or immersive edge-to-edge landscape mode (Android) with zero white-flash startup flicker.
- ☀️ **Dark Studio & Sunlight Light Modes** — Crisp visibility from dark concert stages to outdoor daytime gigs.

---

## 🚀 Official Production Downloads (`v2.2.3`)

| Package / Distribution | Target Platform | Architecture | Notes | Download |
| :--- | :--- | :---: | :--- | :---: |
| **Windows Portable Full Studio (`.7z`)** | Windows 10 / 11 | x64 | Ready-to-run `SoundGig.exe` + all 342 lossless `.sgig` banks (extract & double-click) | [⬇️ v2.2.3 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.2.3) |
| **Windows NSIS Setup Installer (`.exe`)** | Windows 10 / 11 | x64 | Standard Windows Start Menu / Desktop installer for `SoundGig Studio` | [⬇️ v2.2.3 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.2.3) |
| **Android Studio Release APK (`.apk`)** | Android 8.0+ (Oreo & later) | ARM64 (`arm64-v8a`) | Self-contained signed release APK with full Studio UI + Oboe AAudio + all 342 lossless `.sgig` banks | [⬇️ v2.2.3 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.2.3) |

> **Tip for Windows NSIS Setup Users:** The lightweight `.exe` installer installs `SoundGig Studio` cleanly into Windows. For all 342 lossless `.sgig` sample banks, either grab the all-in-one **Windows Portable Full Studio (`.7z`)** or place the `assets/banks/` folder alongside the installed `SoundGig Studio.exe`.

---

## 🆕 What's New in `v2.2.3`

A ground-up native Rust audio architecture milestone preserving 100% of the high-craft workstation UI while completely replacing browser audio with zero-allocation native DSP on both Windows and Android:

### ⚡ 100% Native Rust DSP & Zero-JS-Audio Engine (`soundgig-core`)
- **Lock-Free Real-Time Audio Core** — 64-voice polyphonic Rompler + 5-oscillator SuperSaw Virtual Analog (VA) synthesizer running on lock-free `rtrb` ring buffers with zero audio-thread heap allocations.
- **65× Idle DSP Optimization (Denormal Flush)** — Eliminated x86 subnormal float slowdowns in `StereoReverb`, `StereoChorus`, and `PingPongDelay` and precomputed pre-filter coefficients at init, cutting idle DSP render time from ~7.9 ms down to microseconds.
- **4-Point Catmull-Rom Cubic Hermite Resampling** — Pristine pitch-shifted `.sgig` playback with click-free 2 ms microfade voice stealing and natural acoustic damper-pedal decay.
- **Full Hardware MIDI CC Support** — CC1 Mod Wheel (vibrato + chorus sheen), CC7/CC11 Volume/Expression, CC64 Damper Sustain, CC66 Sostenuto, CC67 Soft Pedal, CC74 Filter Cutoff, Pitch Bend, and CC120/CC123 All-Sound-Off.

### 🖥️ SoundGig Studio Windows (`soundgig-tauri`)
- **Dedicated WASAPI Host Thread** — Keeps `cpal::Stream` strictly thread-local with selectable WASAPI output devices and buffer periods (`Auto`, `128`, `256`, `512` frames).
- **Native Audio & MIDI Cockpit Popover** — Click the HUD latency or MIDI pill to switch WASAPI devices, buffer periods, or USB MIDI controllers while monitoring live latency (`ms`), DSP render (`µs`), active voices (`X/64`), and `.sgig` RAM usage.
- **Zero White-Flash Maximized Startup** — Native window stays hidden on dark `#12141a` backing until the workstation UI paints its first composited frame, then reveals maximized.
- **Lossless Native Master WAV Recorder** — Lock-free ring-buffer tap capturing 16-bit stereo PCM straight from the Rust master bus.

### 📱 SoundGig Studio Android (`soundgig-ffi` + Google Oboe)
- **Full Desktop UI Parity on Android Tablets & Phones** — Hosts the exact SoundGig Studio UI inside an immersive full-screen hardware-accelerated `WebView` (`WebViewAssetLoader`) with `FLAG_KEEP_SCREEN_ON` and adaptive SoundGig Studio launcher icons.
- **Oboe AAudio Exclusive Low-Latency Pipeline** — Runs compiled `arm64-v8a` Rust `soundgig-core` inside `onAudioReady` (`Usage::Game`, `ContentType::Music`, glitch-free `3×` burst headroom) with **lossless `i16` streaming sample storage** (50% less RAM, 3× lower peak load RAM, `512 MB` `i16` cache = `1 GB` `f32`-equivalent, safe `onTrimMemory`/`onStop` MIUI LMK trimming), zero-reflow cached-geometry touch glissando, direct primitive zero-JSON JNI note triggers, pure lazy on-demand `.sgig` extraction, latest-wins patch coalescing, off-audio-thread bank deallocation, and 4 Hz non-blocking UI telemetry.
- **Native USB/OTG MIDI Input** — `MidiInputManager` dispatches hardware MIDI straight through JNI to Rust at 0 ms WebView overhead.

### 🥁 Grooves, Synthesizer You & One-Shot SFX Engine
- **Native One-Shot `.sgig` Soundboard (`TriggerOneShot`)** — All right-panel pads (Genuine Sax phrases, Concert Crowd, Human Vox, Nature Sounds, Latin/World/Orchestra Percussions, 16 Drum Kits, DJ & Cinematic, Weird Sci-Fi) play natively through Rust with `fx_bypass = true` so active keyboard FX never color soundboard hits.
- **Smart Auto-Release & Tap-Toggle** — Looped SoundFont SFX automatically release smoothly (2.6 s hold + 0.55 s fade) instead of hanging eternally, tapping active toggle pads stops them immediately, and `CANCEL FX` silences all active one-shots.
- **Lossless Synthesizer You Stems** — All 23 lossless FLAC clips bundled for the authentic 4-bar *Synthesizer You (80s Surf & Synth-Pop)* groove and all 19 *Synth You FX* pads.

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

# SOUNDGIG STUDIO 🎹⚡

> **A portable live keyboard workstation for Windows and Android — your sounds, your controls, and a performance-ready core in one app.**
> _Packaged native builds render instrument audio in Rust through WASAPI (Windows) or Oboe/AAudio (Android); browser-only mode uses Web Audio. See the [audio-path matrix](docs/audio-path-matrix.md) for how each mode works._

[![Platform: Windows](<https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0078D6?style=for-the-badge&logo=windows>)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.9.8)
[![Platform: Android](https://img.shields.io/badge/Platform-Android%208.0%2B%20%7C%20ARM64-3DDC84?style=for-the-badge&logo=android)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.9.8)
[![Audio: Native Rust DSP](https://img.shields.io/badge/Audio-Rust%20WASAPI%20%2F%20Oboe%20AAudio-FF6F00?style=for-the-badge&logo=rust)](https://github.com/ewceniza9009/soundgig)
[![Framework: Tauri v2 + Vite](https://img.shields.io/badge/Shell-Tauri%20v2%20%2B%20Native%20WebView-673AB7?style=for-the-badge)](https://tauri.app/)
[![Version: v2.9.8](https://img.shields.io/badge/Version-v2.9.8-blue?style=for-the-badge)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.9.8)

---

## 🎯 The Goal: Your Rig, Ready When You Are

SoundGig Studio is built for the player who wants to sit down with a Windows laptop or Android tablet and find their sounds already waiting. It brings the keyboard, sound library, layers, effects, grooves, recording, and performance controls into one workstation, so the set feels less like managing software and more like playing an instrument you know.

In packaged Windows and Android builds, notes and `.sgig` samples are rendered by the native Rust core through platform audio and MIDI hosts. Browser-only mode uses Web Audio. Either way, the aim is the same: open the app, find the sound, and stay in the performance.

What it gives you:

1. **Sounds that are there when you are.** 364 lossless `.sgig` banks and entitlement live locally in packaged builds, so the core rig is available without an online service.
2. **A core made for steady playing.** The native engine is built around bounded, pre-allocated paths for synthesis, samples, effects, MIDI, and recording. Automated allocator audits are documented in [RT audit](docs/rt-audit.md).
3. **One familiar rig on the machines you carry.** The same engine and bank format are used on Windows 10/11 (WASAPI) and Android 8+ ARM64 devices (Oboe AAudio), with native USB/OTG MIDI where supported.
4. **The controls you reach for stay close.** Sounds, rigs, layers, master volume, recording, Panic, and note release live in one workstation instead of being scattered across separate tools.
5. **More depth when you want it.** Synth, combis, splits, FX, grooves, drone, looper, chord matrix, and recording give you room to grow without leaving the app. We are continuing to improve how you find and move between these tools, so the app can feel smaller than its feature list.

**Why it matters:** there is a lot under the hood, but you do not have to think about all of it while playing. The aim is that the sounds you reach for are there, the controls feel familiar, and fewer things stand between you and the next downbeat. Implementation details and test evidence live in [perf baseline](docs/perf-baseline.md), [RT audit](docs/rt-audit.md), [audio-path matrix](docs/audio-path-matrix.md), and [accessibility audit](docs/accessibility-audit.md).

### A Closer Look

The details below are there when you want them — you do not need to read the whole catalog to start playing.

- ⚡ **Native Rust Audio in Packaged Builds** — Windows and Android native builds route note synthesis, instrument samples, and supported DSP through `soundgig-core`. Browser-only builds use the Web Audio fallback; native-mode UI and control logic still run in JavaScript.
- 🎹 **364 Lossless 16-Bit `.sgig` Sample Banks** — Multi-velocity Concert Grand, Abletunes FM DX7 & Studio Upright, Wurlitzer 216, Korg M1/X5D/Triton, Yamaha EOS, Roland SC-55/D-50/Juno, 16 Drum Kits (RX7, TR-909, MTH), Genuine Saxophones, Choirs, Brass, Strings, EDM leads, and Studio SFX.
- 🔌 **Native USB/OTG MIDI Routing** — Hardware controllers use `midir` on Windows and `MidiInputManager -> JNI` on Android. The repository does not claim zero input latency; native telemetry also updates the on-screen keyboard.
- 🎚️ **Tactile Stage Mixing & 4-Timbre Combis** — Real-time faders for Concert Grand, Warm Ambient Pad, Shimmer Strings, and Sub Bass with 8 Scene Snapshots per combi and per-layer FX bypass routing.
- 🧘 **Native Continuous Tonic Drone Pad** — Dedicated ambient drone engine with **12 distinct native Rust DSP profiles** (`SymPad`, `Limen`, `Vela`, `Arco`, `Cathedral`, and more) persisting smoothly across patch changes with live key & brightness tone control.
- 🖥️ **Instant Dark Maximized Startup** — Launches cleanly into full-screen maximized desktop mode (Windows) or immersive edge-to-edge landscape mode (Android) with zero white-flash startup flicker.
- ☀️ **Dark Studio & Sunlight Light Modes** — Crisp visibility from dark concert stages to outdoor daytime gigs.

---

## 🚀 Official Production Downloads (`v2.9.8`)

| Package / Distribution                    | Target Platform                                |    Architecture     | Notes                                                                                                  |                                     Download                                      |
| :---------------------------------------- | :--------------------------------------------- | :-----------------: | :----------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------: |
| **Windows Portable Full Studio (`.7z`)**  | Windows 10 / 11                                |         x64         | Ready-to-run `SoundGig.exe` + bundled lossless `.sgig` banks (extract & double-click)                  | [⬇️ v2.9.8 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.9.8) |
| **Windows NSIS Setup Installer (`.exe`)** | Windows 10 / 11                                |         x64         | Standard Windows Start Menu / Desktop installer for `SoundGig Studio`                                  | [⬇️ v2.9.8 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.9.8) |
| **Android Studio Release APK (`.apk`)**   | Android 8.0+ (Oreo & later), including tablets | ARM64 (`arm64-v8a`) | Lightweight ~28 MB signed Thin Installer APK with 5 core starter sounds + In-App Soundbank Library Manager | [⬇️ v2.9.8 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.9.8) |

> **Tip for Windows NSIS Setup Users:** The lightweight `.exe` installer installs `SoundGig Studio` cleanly into Windows. For all 364 lossless `.sgig` sample banks, either grab the all-in-one **Windows Portable Full Studio (`.7z`)** or place the `assets/banks/` folder alongside the installed `SoundGig Studio.exe`.

---

## 🖼️ Studio in Pictures

SoundGig Studio brings the browser-style workstation workflow to a compact, performance-ready live interface.

|                                                     Screen                                                      | Description                                                                                                                                                                                                                    |
| :-------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|     <img src="docs/screenshots/main-triton-sound-library.jpg" alt="MAIN Triton sound library" width="560">      | **MAIN — Triton Sound Library**<br>Browse Triton/M1/DX7/User programs, Instrument Categories, Favorites, and 364 lossless instrument banks with the compact Android Tools HUD and live virtual keyboard.                       |
|       <img src="docs/screenshots/stage-4-timbre-combi.jpg" alt="STAGE 4-timbre Combi mixer" width="560">        | **STAGE — 4-Timbre Combi Mixer**<br>Stack and balance four live layers with vertical touch faders, Bus A/B sends, the 12-profile native Tonic Drone Pad bar, and Setlist Stage Mode section highlights.                        |
|   <img src="docs/screenshots/dual-zone-split-console.jpg" alt="Dual-zone split keyboard console" width="560">   | **SPLIT — Dual-Zone Console**<br>Divide the 88-key keyboard into lower and upper zones with separate instruments, insert effects, octave offsets, volumes, and live split-point visualization.                                 |
|             <img src="docs/screenshots/studio-fx-rack.jpg" alt="Studio master FX rack" width="560">             | **FX — Studio Master Rack**<br>Shape the full rig with zero-buffer insert/master effects, a draggable 3-band Parametric Master EQ curve, per-patch FX memory (`SAVE NEW`, `UPDATE SAVED`, `A/B`), and calibrated rotary knobs.                                                 |
| <img src="docs/screenshots/chord-harmony-looper.jpg" alt="Chord Harmony pads and 12-track looper" width="560">  | **CHORDS — Harmony Pads & 12-Track Looper**<br>Trigger chord voicings from the 24-pad grid while building ideas with the 12-track session clip looper (`WAIT` auto-start and beat snap).                                       |
| <img src="docs/screenshots/grooves-sfx-soundboard.jpg" alt="Groove player and live SFX soundboard" width="560"> | **GROOVES — MPC Drum Kits & SFX Soundboard**<br>Play synchronized backing grooves, 16 live drum kits on tactile 4×4 MPC pads, and categorized SFX cues with a collapsible Samples rail.                                        |
|  <img src="docs/screenshots/demo-song-library.jpg" alt="DEMO song library and custom MIDI import" width="560">  | **DEMO — Song Clips, Custom MIDI Import & Theory**<br>Browse built-in practice songs, import full-length custom `.mid` files, or open the Theory & Pro Crash Course directly from Demo Station.                                |
|       <img src="docs/screenshots/interactive-piano-tutor.jpg" alt="Interactive piano tutor" width="560">        | **DEMO — Interactive Piano Tutor**<br>Follow falling-note key rolls with `WAIT FOR KEY` / `PLAY ALONG`, tempo controls, keyboard range detection (`49/61/76/88` keys + `AUTO-PLAY OOR`), hand guidance, and accuracy feedback. |
|          <img src="docs/screenshots/media-deck.jpg" alt="Media Deck backing track player" width="560">          | **PLAYER — Media Deck**<br>Load and play audio or video backing tracks with 6 audio-reactive Trance visualizers (`RANDOM` auto-cycle), Oscilloscope/RTA/Mirror modes, Playlist Folders (`ALL`/`BACKING`/`SONGS`), stereo VU meters, and speed/volume controls.                                |

---

## 📜 Release Notes

Expand a version to see what changed.

<details open>
<summary>🆕 v2.9.8 — current release</summary>

Android Oboe 3-tier `Exclusive Float → Exclusive I16 → Shared Float` USB-C OTG DAC fast-path with zero-alloc RT `I16` rendering, unified curved-piano + stage-spotlights brand identity across Android/Windows/HUD with borderless rounded OS splash (`#030712`, Montserrat `Created by Erwin Wilson Ceniza`), HUD rhythm & micro-typography pass, industrial design polish (patch cards, unified modal chrome, 4px scrollbars, edge-fade masks, pill toasts, semantic accent tokens), Android `MediaStore` export notifications (`Downloads/SoundGig/`), Local Sync modal layering & Light-mode hover/contrast fixes (Build 31, `2027-01-02`, Android `versionCode = 20908`).

### ⚡ Native Audio (USB-C OTG DAC Fast-Path)
- **3-Tier Oboe Negotiation:** Attempts `Exclusive Float` → `Exclusive I16` (native format for most wired USB-C 3.5mm DACs) → `Shared Float` fallback, capping `Shared` at `burst * 2` while preserving MIUI stability on internal speakers (`burst * 3` on `<=128`-frame Exclusive bursts).
- **Zero-Allocation RT `I16` Render Path:** Pre-allocates `mScratchFloat` off-thread in `startLocked()` and converts clamped `float` output to `int16_t` lock-free in `onAudioReady()`.

### 🎨 Brand Identity, Splash & Industrial Design Polish
- **Uniform Curved-Piano + Stage-Spotlights Identity:** Seamless `#030712` background and smooth LANCZOS-rendered icons across Android launcher (`mdpi`–`xxxhdpi`), borderless rounded OS splash (`ic_splash_emblem.png` matching the boot-loader `SOUNDGIG PRO` badge + `KEYBOARD LIVESTAGE DAW`), unsqueezed `1000×400` (`2.5:1`) Montserrat `CREATED BY / Erwin Wilson Ceniza` branding (`ic_splash_branding.png`), Studio HUD/boot reveal (`soundgig-logo.png` with baked rounded corners), and all Windows/Tauri icons (`icon.ico` + 15 PNGs).
- **HUD Rhythm & Micro-Typography Pass:** Unified `30px` top bar and `28px` secondary shelf heights, consistent border radii, hairline bay dividers (`>=960px`), and `tabular-nums` live readouts with zero layout shift.
- **Industrial Design Polish:** Refined Patch Browser card hierarchy with `3px` primary-accent active rail, unified modal/popover chrome (`12px` radius, `28×28` close buttons, `rgba(3,7,18,0.72)` backdrop), `4px` receding scrollbars with edge-fade masks, pill toasts, dashed empty states, and semantic accent-color discipline tokens.

### 🐛 Reliability & Light-Mode Fixes
- **Light-Mode Contrast Fixes:** Fixed dark hover/active states on Setlist `PREV`/`NEXT` buttons, Performance Health close button, Local Sync buttons, and boot-loader `Created by Erwin Wilson Ceniza` credit text.
- **Android Downloads Export & Modal Layering:** Wired `sg_export_file` (`MediaStore.Downloads` → `Downloads/SoundGig/`, 51 allow-listed Android commands), added Setlist `SHEET`/`EXP` confirmation alerts, and raised `.sg-sync-backdrop` (`z-index: 100050`) above `.license-modal-backdrop`.

</details>

<details>
<summary>v2.9.7</summary>

Android Oboe `Exclusive → Shared` fallback & Thin Installer default with 5 real core starter banks, live `LOADING` patch-switch telemetry, honest latency & one-time Speaker Relief hint, WAV `smpl` root-note auto-detection, bank repair toast & download redirect/SHA-256 verification, arpeggiator RT pre-allocation cap (`64 → 128`), onboarding skip gate, Stage macro faders fix, zero-allocation GPU animations, flat-matte Setlist drawer redesign, Portrait Player search spacing, and Sunlight Light mode fixes for `.arp-step-rail` and loop-sync/looper number labels (Build 30, `2027-01-01`, Android `versionCode = 20907`).

### ⚡ Native Audio Reliability, RT Safety & Diagnostics
- **Oboe Exclusive → Shared Fallback:** Automatically falls back to `SharingMode::Shared` if exclusive audio is contended on Android/USB-OTG/MIUI, with Shared-mode indicator note in the Audio Latency popover.
- **Arpeggiator RT Pre-Allocation Cap:** Raised `arp_events` pre-allocated capacity from `64` to `128` to eliminate the extreme 4 kHz / 300 BPM / 16 384-frame reallocation edge case.
- **Honest Latency Readout & Speaker Relief Hint:** Clearly marks untimestamped/estimated output latency and surfaces a one-time non-blocking hint to enable opt-in Speaker Relief on crackling built-in speakers (OFF by default).
- **Soundbank Download Integrity & Repair:** Validates redirect targets and SHA-256 checksums on soundbank downloads, adds actionable bank-load error toasts, and ships a one-time Thin APK soundbank hint.
- **WAV `smpl` Root-Note Auto-Detection:** Reads embedded `smpl` root-note metadata on Windows, Android, and Studio UI user sample imports.

### 🎛️ Stage UX, Thin Installer Default & Onboarding
- **Android Thin Installer Default:** Defaults Android builds (`build.gradle.kts`, `build-android.ps1`, CI workflows) to `-PthinApk=true` with 5 real core starter `.sgig` banks (~28 MB signed APK).
- **Patch-Switch `LOADING` Badge:** Fixed-width `LOADING` badge in the live HUD during native bank extraction without shifting neighboring controls.
- **Stage Macro Faders & Onboarding Skip Gate:** Fixed Stage macro faders recall preservation, and gated the Quick-Start Tour when users tap to skip the boot reveal.

### 🎨 Zero-Allocation GPU Motion, Setlist Redesign & Light Mode Fixes
- **Zero-Allocation Pure-CSS Animations:** Added GPU-composited (`transform`/`opacity`) animations including hardware fader finger-catch, Rig-switch shimmer, animated FX knob recall, PANIC `CLEARED` badge, SVG chord trace, onboarding spotlight, Setlist `NEXT` badge / drag lift / notes slide, HUD & Media Player crossfades, and live audio sink status.
- **Flat-Matte Setlist Drawer & Portrait Player Search:** Redesigned the Stage Setlist side pane with flat-matte WebView-safe `rgba()` styling and compact buttons; fixed Portrait Player search bar top/bottom spacing and light-mode styling.
- **Sunlight Light Mode Contrast Fixes:** Un-nested `.panic-btn.panic-confirmed` and `.arp-step-rail` from `@keyframes`, added light-mode `.arp-step-rail` styling, and fixed high-contrast light-mode number labels across `.groove-step-tracker`, `.groove-step-led` (`.downbeat`/`.active`), `.loop-slot-card .slot-num`, and `.looper-scene-btn`.

</details>

<details>
<summary>v2.9.6</summary>

USB-OTG Exclusive low-latency Android audio fast-path, 144 Hz battery optimization pass, zero-blank 3.0s Akord Hardware Boot Reveal with crisp VectorDrawable Android OS splash, full flat-matte `STAGE` overhaul & 2-font uniformity, draggable interactive SVG FX graphs & 15-step FX `UNDO`, LRCLIB verified lyrics + Gemini 3.8 Flash Bruno Mars-style stage charts with `TR−`/`TR+`, `AUTO` scroll & `SHARE`, 5 Player Tab live stage tools + compact Media Deck bottom bar, GPU micro-animations, and accent-paired tekla water-drop ripple with License modal ON/OFF toggle (Build 29, `2026-12-30`, Android `versionCode = 20906`).

### ⚡ Android USB-OTG Low-Latency & Diagnostics
- **Oboe Exclusive Fast-Path:** Selects Exclusive mode on USB-OTG external audio devices with hot-plug auto-reopen and live stream telemetry (`48 kHz`, `0` XRuns).
- **Battery Optimization Pass:** Eliminated idle 144 Hz GPU animations (`.lcd-arp-indicator`), throttled/idle-slept the `STAGE` stereo meter with GPU `scaleY`, paused off-tab/hidden/Battery-Saver Media Deck `rAF` loops, and backed off idle Android telemetry polling (`250 ms → 1000 ms`).
- **Live `OPTIMIZE RAM` Telemetry:** Fetches a fresh `sg_telemetry` snapshot after trimming native caches so `OPTIMIZE RAM` reports actual freed MB or `cache already lean`.
- **Stability & Hygiene:** Fixed `BankCache` CI race, async `FAV`/`MY USER` hydration after IndexedDB load, `MY USER` deletion & Android `FAV` touch drag, and Android WebView `lrclib.net/api/` allow-listing.

### 🎨 Akord UX, Boot Reveal & Subtle Motion
- **Zero-Blank 3.0s Akord Hardware Boot Reveal & Crisp Vector OS Splash:** Uses a resolution-independent Android `VectorDrawable` OS launch splash (`ic_splash_vector.xml`, zero duplicate splash screen, preserved WebView cache) leading into the full-opacity frame-0 Akord reveal with smooth double-`rAF` progress glide & staggered hardware checklist (tap anywhere to skip; `prefers-reduced-motion` safe).
- **Accent-Paired Tekla Water-Drop Ripple & Toggle:** Pre-allocated 16-node GPU water-drop ripple on virtual keyboard presses with harmonious per-accent companion colors (plain WebView-safe `rgba`), `animationend` + collapse cleanup (no hidden-key replay), zero idle battery cost, and a persistent **RIPPLE ON / RIPPLE OFF** (`Key Wave FX`) control in the 2×2 System Controls bar of the License modal.
- **Full Flat-Matte `STAGE` Pass & 2-Font Uniformity:** Zero-shadow 1px border styling across inner `STAGE` strips, macro bar, `PERFORM` rows, auto-compact 4-column `EDIT` grid, and snappy `190ms` Setlist sidebar; unified `Inter` + `JetBrains Mono` typography.
- **GPU Micro-Animations & Contrast Polish:** Tactile Rig/Bank press snaps, FX active mint bar sweep, LCD chord micro-fade, smooth keyboard collapse/expand, toast spring rise, crisp light-theme Chord Pad active numbers & `SPLIT ACTIVE` contrast, custom Akord Select Sheets (`z-index` above modals), tightened Stage Lock across Setlist/Stage/Split, and clean `PRO LICENSE ACTIVE` display (licensee name + access expiry).

### 🎛️ FX Rack, Setlist AI Charts & Player Live Stage Tools
- **Interactive FX Graphs & 15-Step `UNDO`:** Stacked, unclipped FX graph cards with draggable SVG curves across Compressor, Reverb, Shimmer, Delay, Auto-Pan, Chorus, Phaser, Tremolo, Tube, and Tape; two-finger FX rack pan with knob/graph revert; 15-snapshot `UNDO` pill; custom Stage patch FX isolation and self-contained Rig/Setlist FX restore with accurate top HUD combobox sync.
- **Verified Lyrics & Stage Chord Charts:** Auto-fetches real lyrics from LRCLIB (with anti-hallucination guard), updates Gemini models (`gemini-3.8-flash` default), outputs Bruno Mars-style stage charts (`[SECTION]`, `Patch:/Cue:/Tip:`), and adds unlocked Stage Chart `TR−`/`TR+` transpose, hands-free `AUTO` scroll, and `SHARE`/Copy.
- **Player Tab Live Stage Tools:** `−10s`/`+10s` skip, `A`/`B`/`✕` section looper, smooth `DUCK −50%` talkover, 3s `FADE OUT`, persistent Cue Markers (`+ CUE`, up to 6/track), `LINK SETLIST`, cross-tab playback persistence, compact Media Deck bottom bar when the virtual keyboard is open, and `Cyberdrive`/`Disco`/`Neon City` Trance visualizers.
- **Grooves & Compact HUD:** Compact `STAGE`/`KEYS`/`TOOLS` HUD, uniform 7px Drumkit/Percussion/SFX pads, and reclaimed vertical pad space across `DEMO`, `CHORDS`, and `GROOVES`.

</details>

<details>
<summary>v2.9.5</summary>

Akord Dual-Theme Flat-Matte UI Overhaul, Flagship `STAGE` Perform Deck with live Rig/Setlist/Patch sync & Stereo `OUT` meter, FabFilter-style draggable 3-band Master EQ curve, 6 Media Deck Trance visualizers with `RANDOM` mode, Compact Virtual Keyboard HUD (`MORE`/`LESS`), Soundbank Library Manager receipts/repair/auto-queue & choir deduplication, opt-in Android Speaker Relief (`N-1`), Touch Jitter/EMI Guard, and Rust/FFI lifecycle hardening (Build 28, `2026-12-29`, Android `versionCode = 20905`).

### 🎨 Akord Dual-Theme UI Overhaul & Flagship Controls
- **Akord Obsidian & Alabaster Flat-Matte Theme:** Unified zero-shadow styling across all workstation tabs, modals, popovers (including `#sg-native-cockpit-popover`), Session Clip Looper tracks, Chord/Groove pads, Triton header, and dynamic accent presets (`Amber`, `Blue`, `Emerald`, `Violet`, `Rose`).
- **Flagship `STAGE` Perform Deck:** Live-synced Rig/Setlist/Patch header, 8 Quick Rig Slot buttons (`1–8`), `SETLIST ‹ ›`, `PAD`/`DUCK` toggles, 4 custom vertical touch faders (`BRIGHTNESS`, `SPACE`, `SHIMMER`, `WARMTH`), and a Stereo `OUT` level meter with dB readout (responsive on native Rust, Media Deck, and Web Audio).
- **FabFilter-Style Draggable Master EQ:** Wide side-by-side `STUDIO MASTER EQ` card with directly draggable `100Hz` / `1.2kHz` / `8kHz` nodes, double-tap reset to `0.0 dB`, live knob sync, and immediate native FX flush.
- **Compact Virtual Keyboard HUD (`MORE` / `LESS`):** Collapses secondary setup controls behind 1 tap with an active-feature dot indicator while keeping `- OCT +`, `- TR +`, `CHORD`, `SUSTAIN`, `PANIC`, and `HIDE KEYS` always visible.

### 🌌 Media Deck Trance Visualizers
- **6 Audio-Reactive Trance Visualizers:** `ALCHEMY WAVE`, `NEON HYPERSPACE`, `PRISM KALEIDOSCOPE`, `AURORA CURTAINS`, `STARFIELD NEBULA`, and `CYBER LASER MATRIX`.
- **`RANDOM` Auto-Cycle Mode:** Non-repeating random switching every 12 s or on track change (plus instant re-roll on tap) with zero per-frame allocations and automatic pause when hidden.

### 🔊 Soundbanks, Reliability & Audio Guardrails
- **Soundbank Library Manager Upgrades:** CORS-safe built-in `soundbanks-v1` manifest fallback, sequential download auto-queue, per-pack `.pack-<id>.json` disk receipts, atomic `repair: true` overwrite, and `CINEMATIC_FX` choir patch deduplication.
- **Opt-In Android Speaker Relief (`N-1`):** Disabled by default (bit-for-bit bypassed); when enabled in the Audio Latency popover, applies a click-free 95 Hz 1st-order HPF + −3 dB trim for small tablet speakers.
- **Touch Jitter & EMI Guard + Rust/FFI Hardening:** Prevents accidental re-triggers on held chords over external 3.5 mm/OTG audio, preserves `user_*` banks, sanitizes core `SetFx`, and hardens lifecycle/DSP CPU-budget audits.

</details>

<details>
<summary>v2.9.4</summary>

Spotify/Orki-style Mini-Player ↔ Full Now Playing Portrait Player, Playlist Folders, 2-tab Setlist with Gemini AI Studio Chord/Cue Generator & Backing Track Link, One-Tap Full Gig Backup, and Thin Android Installer (`18 MB`) + In-App Soundbank Library Manager (Build 27, `2026-12-28`, Android `versionCode = 20904`).

### 📱 Portrait Player & Playlist Folders
- **Mini-Player ↔ Full Now Playing Toggle:** Default portrait view gives ~82% height to the playlist with a sleek floating Mini-Player bar (`▲` expands into a full-screen Now Playing view with a large rounded OLED visualizer and `62px` Play/Pause hero button).
- **Playlist Folders (`ALL` · `BACKING` · `SONGS`):** Separate backing tracks from full songs with live counts, automatic filename detection, and 1-tap row tagging.
- **Portrait Light Mode Polish:** Elevated white/soft-slate cards and crisp dark typography in Light Mode.

### 🎹 Smart 2-Tab Setlist, Gemini AI Charts & Full Gig Backup
- **2-Tab Setlist Edit View (`CHORD CHART | RIG & TRACK`):** Full-height chord chart editor with 1-tap Key-aware diatonic chord chips (`I`–`vi`) and a spacious `RIG & TRACK` tab with grouped `BACKING TRACKS` / `SONGS` dropdown + `▶ PLAY TRACK`.
- **Gemini AI Studio Chord & Cue Generator:** Enter your own Gemini AI Studio API key in the License modal (with model selector, 15s timeout, automatic `503/429/404 → gemini-2.5-flash-lite` retry, and 100% offline music-theory fallback).
- **One-Tap Full Gig Backup (`.sgbackup.json`):** Export and restore Rigs, Setlists, Custom Combis, Saved FX, Favorites, Split Presets, and Media Playlist metadata between Windows PC and Android tablet.

### ⚡ 18 MB Thin Android Installer & In-App Soundbank Manager
- **99% Smaller Android APK (`18.2 MB`):** Bundles 5 core starter sounds so fresh installs play immediately, while existing installs keep all previously extracted banks untouched.
- **In-App Soundbank Library Manager:** Download the 4 categorized `.sgig` packs (`Core Keys`, `Synths & Pads`, `Guitars/Winds/Strings`, `Drums & SFX`) on demand from GitHub Releases (`soundbanks-v1`) with SHA-256 verification and live progress.

</details>

<details>
<summary>v2.9.3</summary>

Portrait Player mode, instant lazy-loaded Media Deck, Patch & FX Sync Contract hardening, non-destructive `PANIC`, FX Rack UI sync fix, and live-stage UX polish on top of `v2.9.2` (Build 26, `2026-12-27`, Android `versionCode = 20903`). The shared `3.4` master-gain contract, `soft_limit` curve, and real-time zero-allocation audio/MIDI callback invariants remain preserved.

### 📱 Portrait Player Mode & Instant Media Deck

- **Auto-Rotating Portrait Player:** Entering the `PLAYER` tab unlocks portrait orientation on Android (`sg_set_orientation_mode`) without reloading the WebView or interrupting audio, and locks back to `sensorLandscape` on all performance tabs.
- **Locked-Viewport Portrait Layout:** Only the playlist scrolls (`100dvh` locked viewport), with a pro docked bottom mini-player card, compact OLED visualizer, centered circular transport, hairline-divided `Loop / Speed / Volume` strip, and decluttered single-row portrait HUD for both tablets and 6.5"–6.9" smartphones.
- **Instant Media Deck Switching:** Replaced bulk IndexedDB `store.getAll()` with `store.getAllKeys()` (0 bytes of audio binary read on tab open) plus on-demand track loading on Play and idle chunk prefetching.

### 🎛️ Patch & FX Sync Hardening, Non-Destructive PANIC & Stage UX

- **Patch & FX Sync Contract:** End-to-end `SwapPatchPreserveFx` ownership, strict FFI/Oboe lock ordering, monotonic `seq` enforcement, synchronous `applyPresetSync`, and permanent CI contract guardrails (`patch-fx-sync-contract.test.js`).
- **Non-Destructive `PANIC`:** Flushes stuck notes and ringing FX bleed tails while preserving the active patch's synced FX.
- **FX Rack UI Sync & Clean Factory Delay:** Fixed `syncWithRack()` early return so the FX tab always reflects active effects accurately, and stopped `applyIfxMfx()` from auto-enabling repeating Delay echoes on factory patches by default.
- **Stage UX Polish:** Active Sound amber loading pulse, FX touch-knob double-tap reset & fine-tune, Android Bluetooth high-latency tooltip hint, Recent Sounds strip in Patch Search Sheet, and percent-encoded origin traversal hardening on Android.

</details>

<details>
<summary>v2.9.2</summary>

Zero-dropout Android audio sync, click-free core DSP smoothing, automatic per-patch FX recall at boot, and Smart Auto-Re-Pedal Sustain stability patch on top of `v2.9.1` (Build 25, `2026-12-25`, Android `versionCode = 20902`). The shared `3.4` master-gain contract, `soft_limit` curve, and real-time zero-allocation audio/MIDI callback invariants remain preserved.

### 🔊 Zero-Dropout Audio & Click-Free DSP

- **Android Oboe Lock Separation & Telemetry Sampling:** Split `mCacheMutex` out of `mEngineLock` in `oboe_engine.cpp` so patch loads, FX syncs, and Master Volume drags take `shared_lock` instead of blocking `onAudioReady()` with zero-filled dropouts. Render timing `steady_clock` sampling now runs 1-in-16 callbacks to reduce RT callback overhead.
- **Click-Free DSP Smoothers & Stale-Buffer Cleanup:** Added per-sample smoothing for `master_gain`, `poly_scale`, and Kaoss cutoff; smoothed continuous Drive onset, Rotary blend, Master EQ transitions, and fractional `delay_ms` interpolation; and cleared Lo-Fi, Rotary, Chorus, Delay, and Reverb buffers cleanly on bypass so re-enabling an effect never bursts stale audio.

### 🎛️ Per-Patch FX Recall, Bridge Dedupe & Sustain Stability

- **Boot & Patch-Switch FX Auto-Recall:** Extracted shared `fx-patch-memory-runtime.js` so saved per-patch FX apply automatically at boot and on all patch switches (including `MY USER` and re-selecting the current patch) without needing to open the `FX` tab first.
- **Live FX Auto-Persistence:** Added per-patch `workingSnapshot` and `selectedEntryId` so unsaved knob, toggle, `MAIN → IFX/MFX`, and `BROWSE FX…` edits—as well as which saved history version was loaded—survive `MAIN` patch switches and app restarts, while `RECALL` reverts to the saved setting and `FACTORY RESET` clears only the working override. Stale debounced edit timers are cancelled on patch switch.
- **Unified `MAIN` / `RIG` / `SETLIST` / `GIG HUD` FX Keys:** Canonicalized 1-to-1 instruments via `resolveTritonProgram` (so shared banks like `acoustic_grand_piano` never collide), fixed the stale `synthPatchId` hijack when Synth mode is inactive, fixed `synthEngine.setPatch()` returning `undefined`, persisted `tritonProgId` in Rig/Setlist recalls, and added automatic fallback lookup for legacy `inst:*` / `synth:*` saved FX entries.
- **FX Rack & `IFX/MFX` Polish:** Suppressed auto-recall overwrite when picking a preset from `#fx-preset-browser`, fixed `StudioEqLimiter` `lowDb`/`midDb`/`highDb` initialization and bypassed-state preservation (`applyFxSnapshot` now sets params before `setBypass`), fixed `MAIN → IFX/MFX` EQ `AudioParam` reads and `MY_USER` FX resets, deferred recall once until after `_applyPresetLevel()`, and added missing device entries to `_syncUiFromRack()`.
- **FX Sync Microtask Deduplication:** Immediate `syncFxNow()` calls now cancel any queued `queueFxSync()` microtask to avoid redundant native FX syncs.
- **Smart Auto-Re-Pedal Sustain Fix:** Guarded transient re-pedal transitions (`false → true`) so playing subsequent chords or notes keeps `AUTO SUS` latched instead of toggling it off.

### 🥁 Groove SFX Soundboard Overhaul

- **Cleaner Tabs & Default:** Removed the `GENUINE SAX` and `HUMAN VOX` tabs from `GROOVES → SFX Soundboard` (default tab is now `DRUM KITS`; playable Sax and Choir instruments remain available in `MAIN`).
- **Real Concert Crowd & Studio 48 kHz One-Shots:** Replaced all 16 low-fi / oversized SFX `.sgig` banks with 6 real 48 kHz stereo Concert Crowd recordings and 14 crisp, studio-mastered 48 kHz stereo DJ & Sci-Fi one-shots, with single-active long-toggle management.

</details>

<details>
<summary>v2.9.1</summary>

Smart Auto-Re-Pedal Sustain, security/licensing hardening, and native stability patch on top of `v2.9.0` (Build 24, `2026-12-25`, Android `versionCode = 20901`). The shared `3.4` master-gain contract and real-time zero-allocation audio/MIDI callback invariants remain preserved; finite audio through `soft_limit` is bit-identical (with a non-finite `→ 0.0` speaker-safety guard).

### 🎹 Smart Auto-Re-Pedal Sustain

- **3-Mode Sustain Button (`OFF` → `AUTO SUS` → `HOLD SUS`):** First tap enables Smart Auto-Re-Pedal (`AUTO SUS`), automatically lifting and re-pressing the damper right before chord changes, Smart Chord taps, and lifted solo melody notes on long patches while protecting sustained left-hand chords under right-hand melody playing. Second tap enables classic full latch (`HOLD SUS`). Fixed `86px` button width keeps the live toolbar shift-free in both Dark and Light themes.

### 🔒 Security, Licensing & Native Stability Hardening

- **Licensing & Entitlement Consistency:** Expired, invalid, or wrong-machine stored licenses now degrade directly to Free without minting a fresh trial. `CustomBankImport` entitlement gating is now enforced consistently across `sg_sync_patch` (`user_*`), `sg_pick_user_sound`, `sg_import_user_sound`, and `sg_play_bank_note` on both Windows and Android, with a pre-read import size check on desktop.
- **FFI & Media-Grant Hardening:** Validated `bank_id` slugs inside `soundgig-ffi::load_or_cache_bank` (preventing path traversal and unintended file removal via legacy `soundgig_swap_patch_json`) and updated Windows media reads to open and read from the single canonical granted file handle with bounded reads.
- **Oboe C++/JNI & Core DSP Safety:** Synchronized Oboe telemetry state (`mSampleRate`, `mBufferFrames`, `mMaxSupportedFrames`, `mIsAAudio` atomics + locked `latencyMs()` with clean `mMutex → mEngineLock` order), added `JniUtfChars` RAII null/exception guards, replaced raw float `.clamp()` calls in `soundgig-core` with `finite_clamp()`, added subnormal flushes (`SvfFilter`, master-EQ `Biquad`, voice HPF), added bounded multi-step `Arpeggiator::advance()` catch-up, and added a non-finite speaker-safety guard in `soft_limit`.
- **Bridge Fixes & Doc Sync:** Fixed the Android `pickUserSound()` never-settling promise, switched control-plane error throttling to per-command, enforced atomic strict monotonic `seq` checks (`<= prev` rejected) on Android `sg_sync_fx`/`sg_sync_patch`, sanitized `NaN`/`Infinity` values in `_buildBaseLayers`, and synced documentation counts (`47` FFI symbols, `37` Android commands, `Panic` FX buffer behavior).

</details>

<details>
<summary>v2.9.0</summary>

Major feature, mixing, and mobile/tablet UX release on top of `v2.8.1` (Build 23, `2026-12-25`, Android `versionCode = 20900`). The shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 🎹 User Sound Import, `MY USER` Bank & 8-Layer Combis

- **User `.sf2` & `.wav` Import (`MAIN → + IMPORT`):** Import SoundFont2 presets and PCM/float WAV samples directly into native `user_*` banks via Android SAF or desktop file picker with strict slug/containment checks and automatic boot hydration.
- **Dedicated `MY USER` Bank (`MAIN`):** Unifies saved Stage Combis (`MY COMBI`), saved Splits (`MY SPLIT`), and user-imported `.sf2`/`.wav` banks (`SF2/WAV`) right beside factory `USER BANK A` with live change updates.
- **Dynamic `4 → 8` Combi Layers & Clean `STAGE → EDIT` Cards:** Add up to 8 layers per combi with `L1–L4 | L5–L8` paging, plus a wide Dark/Light Per-Layer `MIX / ADV` Modal keeping the main layer cards clean and uncluttered.

### 🎛️ Native Mix/Expression, Looper Mini-DAW & Split-Mono Cue

- **Per-Layer Native HPF, 3-Band EQ, FX Send & Expression/Mod Wheel:** Zero-allocation RT-safe per-layer 1-pole stereo HPF, 3-band biquad EQ (`LOW 200 Hz`, `MID 1.5 kHz`, `HIGH 6 kHz` with exact flat bypass), continuous `fx_send`, and per-layer Sustain / Expression / Mod Wheel toggles across core, FFI, Tauri, and Android.
- **Mix-Sculpted 80s Icons & Modern Pop/Funk Combis:** Seven full-keyboard synth & FX combis (28 mix-role layers, zero bass splits) with per-layer HPF, cutoff, envelopes, panning, and `+12` shimmer layers.
- **Looper Mini-DAW (`CHORDS`):** Added `1/8`, `1/16`, `1/8T` quantize, compact Piano-Roll note editor overlay, and `A/B/C/D` Scene save/recall.
- **Live Band Split-Mono Click/Cue Routing:** Zero-alloc click generator with `FOH Left` clean mono sum (zero click bleed) and `IEM Right` monitor + click in Native Audio Cockpit (`47` audited FFI symbols, `37` allow-listed Android commands).

### 📱 Tablet & Smartphone UI Polish

- **Compact Single-Row / Swipeable 8-Bank Bar (`MAIN`):** All 8 banks sit cleanly on one compact row on wide screens and scroll smoothly horizontally on tablets/phones (`<= 1024px`).
- **Responsive Makeover Across Tabs:** Fixed Session Clip Looper cards (single-row 6-column icon buttons, locked 5px bar visualizer, Sunlight Light Mode contrast), tightened Android `TOOLS` HUD, swipeable chord categories, 2×2/1-col Stage rack, single-column phone Split zones, and touch-friendly Player layout.

</details>

<details>
<summary>v2.8.1 — prior release</summary>

Feature, hardware-MIDI readiness, and multitouch polish release on top of `v2.8.0` (Build 22, `2026-12-23`, Android `versionCode = 20801`). The shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 🎹 Saved Split Combinations, Setlist & UI Polish

- **Saved Split Combinations (`SPLIT` Tab & `.mkgig` Backup):** Dedicated `SplitPresetStore` with compact `PRESETS` selector + `+ SAVE` / `UPDATE` / `RENAME` / `DELETE` controls (Dark & Sunlight Light Mode), included in `.mkgig` Rig Backups, HUD Sound Picker, and Setlist `PATCH` recall (`split_user:<id>`).
- **Detailed Audio/MIDI Settings Modal Restored:** Added `SETTINGS` tab in Native Audio Cockpit + `NATIVE AUDIO` return button + mobile-safe viewport scrolling and single-column narrow layout.
- **8-Tab Header/Pill/Slider Unification & Setlist Direct Patch Recall:** Unified `13px` titles, `22px`/`10px` pills, WCAG AAA Light Mode pill contrast, uniform Light/Dark sliders, `PERFORM` macro/pad layout fixes, and direct `PATCH` assignment in Setlist Edit View.

### 🎛️ Hardware MIDI Readiness, Real Stage Lock & Multitouch Sliders

- **Android MIDI Velocity Curve & Live Touch Velocity:** Added `FIXED 100` preset, `MIDI VELOCITY CURVE` selector in Native Audio Cockpit, auto-revealed keyboard curve strip on Android when USB MIDI is connected, working `DYN (Touch)` vs fixed `PP–SFZ` presets, live `PP–SFZ` velocity badge/readout, and double-curve prevention when native Rust audio is active.
- **Native ARP Bridge (`sg_set_arp`) & Triton `ARP` Tab Wiring:** Wired `MAIN → ARP` pattern & resolution controls (`UP`, `DOWN`, `UP/DOWN`, `RANDOM`, `CHORD STRUM`, `GOSPEL ROLL`, `1/16`, `1/8`, `1/8T`, `1/4`) to both JS and native Rust `Arpeggiator` (32 allow-listed Android commands).
- **Real Persisted Stage Lock & Song Key → Tonic Pad Sync:** Persisted Stage Lock across restarts with JS guards across Rig/Shortcut/Setlist destructive actions, clarified `.mkgig` Rig Backup labels, and auto-aligned `STAGE` Tonic Pad root key when recalling Setlist songs.
- **Simultaneous Multitouch Piano + Sliders/Knobs:** Piano touch handlers now claim only fingers actively playing keys, allowing simultaneous dragging of Stage/Split sliders and FX Rack knobs with the other hand.

</details>

<details>
<summary>v2.8.0 — prior release</summary>

Major feature, Android-first touch ergonomics, Sunlight Light Mode, and native DSP release on top of `v2.7.1` (Build 21, `2026-12-21`, Android `versionCode = 20800`). The shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 📱 Android-First Stage Console, HUD & Touch Ergonomics

- **Compact Top HUD:** Streamlined latency pill (removed dot & `LAT` label with fixed `tabular-nums` width so neighbors never shift), **Live Chord Readout** (`#hud-chord-live`), **One-Tap Stage Lock** (`#hud-stage-lock-btn`), compact Setlist song stepper, active modifier chips, bridge error toast, and compact tablet/mobile rig pills with docked license pill left of Master Volume.
- **Redesigned Stage Tab:** Compacted secondary chrome on Android tablets and phones so vertical channel faders (`42×28px` caps, taller bays) stay comfortable to drag even with the virtual keyboard visible, plus upgraded send/pad sliders and `pointercancel` multi-touch cleanup.
- **Upgraded `EASY EDIT` | `IFX/MFX` | `ARP` Sub-Tabs:** Styled sliders with live `tabular-nums` readouts, active `ON` card highlights, `RST` reset buttons in `EASY EDIT`, and clean `ARP` control deck styling.
- **Fixed Knobs (Both Systems):** Fixed the Triton real-time silver knob exponential-drift and touch-scrolling bugs (pointer capture, `touch-action: none`, double-tap reset, wheel & keyboard slider support) and enlarged Android/coarse-pointer FX Rack rotary knobs to `40px` with calibrated travel.
- **BPM Editor Popover & Stuck-Note Fixes:** Tap-tempo resets stale gaps after `2s` and clamps to `40–240 BPM`; clicking the BPM pill opens a dropdown slider popover with `−`/`+` steppers and quick presets (`68`–`140`). Fixed ARP orphaned `rustBridge` scheduled `noteOn` timers, paired visual note-off timers, capped lookahead bursts, and added virtual-keyboard ghost-touch reconciliation.

### ☀️ Sunlight Light Mode & Visual Polish

- **Complete Sunlight Light Coverage:** Fixed the left **SETLIST + TONIC PAD** sidebar (`custom-patch-browser.css`) and remaining Stage strip/fader/slider surfaces in Light mode.
- **License Modal & Workspace Polish:** Redesigned 3-column System Controls bar (`ECO`, `DARK`/`LIGHT`, `RAM & Logger`) with closed-modal click-bleed fix, custom accent presets, colored patch icons, `CustomModal` replacements, and cleaner `VKeyboard` / `MEQ` / `Play` / `ECO` UI.

### 🎵 Native Audio, Recording & Live Performance

- **12 Distinct Native Rust Tonic Pad Profiles:** Wired `soundgig_set_drone_profile` (41-symbol C-ABI) through `soundgig-core`, FFI, Tauri, and Android JNI so `SymPad`, `Limen`, `Vela`, `Arco`, `SymPad + Limen`, `Cello + Vela`, `Calliope + Arco`, `Warm`, `Shimmer`, `Sub`, `Air`, and `Cathedral` each render a genuinely distinct lock-free DSP voice.
- **Android Native Master WAV Recorder:** Wired `sg_recorder_toggle` with MediaStore auto-save and Android Share Sheet (`sg_share_recording` via `FileProvider`).
- **Live Rig & State Sync:** Added Setlist MIDI pedal mapping & Stage Mode section highlighting, Looper `WAIT` auto-start, FX tail clear, `sg_set_performance`, monotonic `seq` patch/FX sync, and Setlist Pro gate / Stage default.
- **Sample Quality Fixes:** Restored unique `sc55_vintage_ep` (**SG Hybrid Piano `A006`**) and `sc55_phantom_ep` (**Phantom Of Tine `A025`**) banks with trimmed leading silence and de-clicked splices.

</details>

<details>
<summary>v2.7.1</summary>

UI/UX refinement release on top of `v2.7.0` (Build 20, `2026-12-18`, Android `versionCode = 20701`). The shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 🎨 Touch, Visual & HUD Refinements (PR #73)

- **Theory & Pro Crash Course — Sunlight Light Contrast:** All 12 modules now use AA-safe dark text on light cards and chips, including the progression banner, "Iconic Songs" list, chord/formula cards, note chips, and inline accents.
- **Touch & Tablet:** Automatic key-width preset detection by window width with resize handling; Kaoss X/Y pad finger inset and jitter suppression for stable holds.
- **HUD & Workspace:** TOOLS remains the single Stage Tools toggle; last-used sound category is remembered; the latency pill shows measured input delivery once a note is played.
- **Velocity Curve Editor (desktop):** Click the curve preview beside `CURVE` for a larger live graph, a free-form RESPONSE control, and LIN / PUNCH / SOFT presets. The HUD hides this unit on Android by design.
- **FX Rack:** Factory preset browser (33 presets), one-tap `BYPASS ALL`, live knob hints, and double-click reset.
- **Live Setlist:** JSON export/import with validation alongside the existing search and reordering.
- **First-Run Quick-Start Tour:** Skippable 4-step orientation, replayable from Keyboard Shortcuts.
- **Hygiene:** Root `node_modules/` is ignored so local Vitest caches no longer appear as untracked files.

</details>

<details>
<summary>v2.7.0</summary>

Live-gig workflow, tablet/phone Player polish, and sound catalog quality release on top of `v2.6.1` (Build 19, `2026-12-15`, Android `versionCode = 20700`). The shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 🎛️ Live-Gig Workflow & Cross-Device Continuity

- **Live Setlist & Song Notes Slide-Over Drawer (PR #65 / #69):** Ordered gig setlists (`soundgig_setlist_v2`, up to 64 songs) opened from the dedicated `SETLIST` pill in `TOOLS` with large `PREV SONG` / `NEXT SONG` controls, Registration/BPM/Transpose recall, song reordering, and auto-saving plain-text chord/stage notes.
- **Portable Rig Backup v2 (Windows ↔ Android):** Upgraded `TOOLS` Export/Import (`.mkgig`) to back up and restore Registrations, Saved FX Settings, Setlist v2, Favorites, User Presets, MIDI Learn mappings, Custom Demo Songs, and Chord Bank (2 MiB cap, license keys excluded, backwards-compatible with legacy v1 `.mkgig`).
- **Semitone `TRANSPOSE (-6 … +6)`:** Compact `- | TR 0 | +` capsule beside Octave with stuck-note protection (`_transposedNoteMap`) and 1-tap reset to `0`.
- **`MAIN` `FAV` Reordering, Compact Top HUD & Theme Placement (PR #69):** 1-tap star pinning with a clean flat `FAV` list and tactile reordering, streamlined top HUD (`GIG` removed, Dark/Light theme moved to the License modal), instant FX `A/B` compare in `.fx-memory-bar`, and `sgIcon()` stroke SVG cleanup.
- **Full-Song MIDI Import & Practice Mode Keyboard Range Detection (PR #67 / #68):** Streaming `LookaheadScheduler` refill for full-length MIDI songs (beyond the previous 30-second cap) plus Practice Mode range support (`88 / 76 / 61 / 49 / 37 / 25` keys, USB MIDI auto-detect, 2-key `DETECT`, and `FOLD` / `AUTO` out-of-range handling).
- **Grooves MPC Pads, Collapsible Samples Rail & Chords Scroll Fix (PR #71):** Styled `GROOVES` drum & SFX pads as tactile MPC hardware pads, added a collapsible Samples rail, and contained `CHORDS` tab scrolling cleanly above the virtual keyboard.
- **Gig Battery Saver (`ECO`) Mode & Media Player Lifecycle Resume:** Opt-in `ECO` toggle in `TOOLS` and the License modal that backs off native telemetry polling, throttles Media Player canvas visualizer and UI meters, suspends idle Media Player `AudioContext`s, disables GPU backdrop blurs & decorative animations, and deepens dark-theme surfaces toward OLED black — with zero DSP/audio changes. Active Media Player playback also resumes automatically when returning from file pickers or backgrounding, without waking idle/paused contexts.
- **Player Tab Volume Slider Fix (11" Tablets & 6.67"–6.9" Phones):** Enabled `.media-transport` wrapping and added `@container media-panel (max-width: 680px)` so the volume slider never overlaps or clips on any tablet or phone.

### 🎹 Sound Catalog & Patch Quality

- **True 83 Ballad Stack & `A085` Rebalance:** Pulled back the 3 overpowering pad layers (`0.94/0.68/0.42 → 0.56/0.42/0.18`, warmer cutoffs, stereo spread) and brought the warm Rhodes chord core forward (`0.34 → 0.92`).
- **Phantom Of Tine (`A025` / `sc55_phantom_ep`) High-Key Fix:** Rolled off upper-tine cutoff (`6200 → 3600 Hz`, `Q 0.9 → 0.7`) and lowered calibrated trim (`0.78 → 0.56`) to eliminate high-key crackle/overload.
- **Catalog Deduplication & `DJ01` Removal:** Removed `01 Authentic Vinyl Scratch` (`DJ01`) and deduplicated 9 cloned legacy banks out of `assets/triton_programs.json` (`402 KB → 230 KB`, 6 canonical banks / 366 unique programs) with runtime alias expansion in `triton_db.rs`.

### 🛡️ Engine, Bridge & Build Hardening

- **Sample Loop-End Boundary Fix (`voice.rs`):** Fixed an off-by-one deactivation when a looping sample's `loop_end` equals `sample_frames`, so sustained looped instruments keep playing smoothly across both linear and cubic interpolation paths.
- **Shared Float & FX Sanitization (`soundgig-core` → `soundgig-ffi` & `soundgig-tauri`):** Unified `finite_clamp` and `sanitize_fx` in `soundgig-core` so Windows Tauri IPC and Android FFI apply identical `NaN`/`Infinity` protection across FX, synth, and performance controls, backed by a real device-switch patch-rebuild test.
- **Observable Android `sg_sync_fx` Results:** `MainActivity.kt` now logs warnings and returns structured `{ ok, error }` JSON when `setFxJson()` or payload validation rejects an update, surfaced by `rust-native-bridge.js`.
- **Opt-In Android Perf & Battery Harness:** Added ADB-launched `PerfSampler` (`--ez perf_harness true`) and `scripts/collect-android-perf.ps1` for measuring real device battery draw and render telemetry (off by default; zero runtime overhead in normal use).
- **UI Version String, Preflight Parity & Docs Sync:** Fixed UTF-8 mojibake in `studio/src/version.js`, added `npm run lint`, `npm run typecheck`, and `npm audit` to `build-windows.ps1` preflight for CI parity, and synchronized canonical docs and `NOTICE.md` to `v2.7.0`.

</details>

---

## 🌟 Master Feature Catalog

### 🎹 1. Dual-Core Native Rust Sound Engines

- **Lossless `.sgig` Multi-Layer PCM Rompler**: 364 pre-decoded multi-velocity soundbanks (Acoustic Grand, Abletunes FM DX7 & Upright, Wurlitzer 216, Korg M1/X5D/Triton, Yamaha EOS, Roland SC-55/D-50/Juno, EDM Festival/Melodic, Orchestral, Choirs, Saxes, Drums, SFX).
- **Virtual Analog (VA) Subtractive Synth**: 3-oscillator + 5-voice SuperSaw unison detune, TPT State-Variable Filter (TVF), filter envelope, portamento glide, hard-sync leads, and expressive LFO modulation.

### 🎚️ 2. 4-Timbre Multi-Layer Combinations (Stage Combi) & Split Console

- **Up to 4 Simultaneous Stacked Layers** (up to 8 layers in native engine) with independent volume, pan, octave transposition, velocity range, key range, mute, solo, sustain toggle, and per-layer FX bypass.
- **64 Signature Combi Presets** plus custom user stack saving, setlists, and 8 Scene Snapshots per combi.
- **Dual-Zone Split Keyboard Console**: Split Lower/Upper zones at any key with independent instruments, octaves, and levels.

### 🎛️ 3. Master Studio FX Rack

- Tube Drive, Tape Saturation, Vinyl Lo-Fi Wobble, Heil Formant Talkbox, 4-Stage Stereo Phaser, Leslie 122 Rotary Speaker (Chorale/Fast), Stereo Auto-Pan, Optical Tremolo, Mid/Side Stereo Widener, 3-Band Master EQ, Studio Glue Compressor, Dimension-D Stereo Chorus, Analog Ping-Pong Delay, 8-Comb Concert Hall Freeverb, +1-Octave Worship Shimmer Reverb, and transparent Soft-Clipper Safety Limiter.
- **Master Kaoss X/Y Expression Pad**: Real-time lowpass filter sweep and space send control.

### 🥁 4. Sample Grooves, Drum Kits & Live SFX Soundboard

- **6 Synchronized 4-Bar Backing Grooves**: _Synthesizer You (80s Surf & Synth-Pop)_, _90s House Anthem_, _Neo-Soul & Lo-Fi Chillhop_, _Cinematic Worship Ballad_, _70s Funk & Disco_, and _Modern Trap & 808_ with live BPM and 16-step LED sync.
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

| Shortcut                                  | Action                                                  |
| :---------------------------------------- | :------------------------------------------------------ |
| `Melody: Q–P / Z–/ / [ ]`                 | Play white keys                                         |
| `Melody: 2 3 5 6 7 9 0 = / S D G H J L ;` | Play black keys                                         |
| `DAW: A–' / Z–/`                          | Play white keys                                         |
| `DAW: W E T Y U O P [ ]`                  | Play black keys                                         |
| `Space`                                   | Hold Damper / Sustain pedal (when no button is focused) |
| `- / Shift+=`                             | Shift QWERTY octave down / up                           |
| `` ` (Backquote) ``                       | Cycle Smart Chord voicing (Off, 7th, 9th, Dim)          |
| `\ (Backslash)`                           | Toggle QWERTY layout (Melody / DAW)                     |

### Virtual Keyboard Navigation

| Shortcut                 | Action                                    |
| :----------------------- | :---------------------------------------- |
| `ArrowLeft / ArrowRight` | Move keyboard focus to adjacent piano key |
| `Home / End`             | Jump to first / last visible piano key    |
| `Enter / Space`          | Play focused piano key                    |
| `Escape`                 | Release all held keyboard notes (Panic)   |

### Stage Rig Snapshots

| Shortcut      | Action                                   |
| :------------ | :--------------------------------------- |
| `F1–F8`       | Recall Rig Slot 1–8 in active bank       |
| `Shift+F1–F8` | Store current sound & FX to Rig Slot 1–8 |
| `F9–F12`      | Switch Rig Banks A–D                     |

### Workspace & Help

| Shortcut       | Action                                            |
| :------------- | :------------------------------------------------ |
| `Ctrl+F4 / F4` | Toggle Piano Keys visibility                      |
| `? (Shift+/)`  | Open Keyboard Shortcuts dialog                    |
| `Escape`       | Close open dialog / popover or release held notes |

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
|                THIN IPC / JNI BRIDGE (native packaged builds)                         |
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
3. _(Optional)_ Add **SoundGig Studio** to **Game Turbo** and disable 3-finger gestures automatically during gigs.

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
npm run lint
npm run typecheck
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
# Output: dist-apk-test\SoundGig-Studio-release.apk
```

---

## 📜 License & Copyright

Copyright © 2026 **Erwin Wilson Ceniza**. All rights reserved.

- **Source code:** Source-available for portfolio review, learning, and welcome contributions — see [LICENSE](LICENSE) for full terms and permission-based usage.
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for development tools, repository areas, and pull request guidance.
- **Audio assets & trademarks:** This repository contains source code, synthetic CI fixtures, and a small browser-fallback sample set (`studio/public/samples/synthesizer_you/`, 23 FLAC files; no `.sgig` banks). All third-party synth/instrument names are used for descriptive reference only and belong to their respective owners — see [NOTICE.md](NOTICE.md).

Built with Rust, Tauri v2, Vite, and Google Oboe.

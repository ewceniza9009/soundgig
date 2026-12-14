# SOUNDGIG STUDIO 🎹⚡

> **A portable live keyboard workstation for Windows and Android — your sounds, your controls, and a performance-ready core in one app.**
> _Packaged native builds render instrument audio in Rust through WASAPI (Windows) or Oboe/AAudio (Android); browser-only mode uses Web Audio. See the [audio-path matrix](docs/audio-path-matrix.md) for how each mode works._

[![Platform: Windows](<https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20(x64)-0078D6?style=for-the-badge&logo=windows>)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.6.1)
[![Platform: Android](https://img.shields.io/badge/Platform-Android%208.0%2B%20%7C%20ARM64-3DDC84?style=for-the-badge&logo=android)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.6.1)
[![Audio: Native Rust DSP](https://img.shields.io/badge/Audio-Rust%20WASAPI%20%2F%20Oboe%20AAudio-FF6F00?style=for-the-badge&logo=rust)](https://github.com/ewceniza9009/soundgig)
[![Framework: Tauri v2 + Vite](https://img.shields.io/badge/Shell-Tauri%20v2%20%2B%20Native%20WebView-673AB7?style=for-the-badge)](https://tauri.app/)
[![Version: v2.6.1](https://img.shields.io/badge/Version-v2.6.1-blue?style=for-the-badge)](https://github.com/ewceniza9009/soundgig/releases/tag/v2.6.1)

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
- 🧘 **Native Continuous Tonic Drone Pad** — Dedicated ambient drone engine persisting smoothly across patch changes with live key & brightness tone control.
- 🖥️ **Instant Dark Maximized Startup** — Launches cleanly into full-screen maximized desktop mode (Windows) or immersive edge-to-edge landscape mode (Android) with zero white-flash startup flicker.
- ☀️ **Dark Studio & Sunlight Light Modes** — Crisp visibility from dark concert stages to outdoor daytime gigs.

---

## 🚀 Official Production Downloads (`v2.6.1`)

| Package / Distribution                    | Target Platform                                |    Architecture     | Notes                                                                                                  |                                     Download                                      |
| :---------------------------------------- | :--------------------------------------------- | :-----------------: | :----------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------: |
| **Windows Portable Full Studio (`.7z`)**  | Windows 10 / 11                                |         x64         | Ready-to-run `SoundGig.exe` + bundled lossless `.sgig` banks (extract & double-click)                  | [⬇️ v2.6.1 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.6.1) |
| **Windows NSIS Setup Installer (`.exe`)** | Windows 10 / 11                                |         x64         | Standard Windows Start Menu / Desktop installer for `SoundGig Studio`                                  | [⬇️ v2.6.1 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.6.1) |
| **Android Studio Release APK (`.apk`)**   | Android 8.0+ (Oreo & later), including tablets | ARM64 (`arm64-v8a`) | Self-contained signed release APK with full Studio UI, Oboe AAudio, and bundled lossless `.sgig` banks | [⬇️ v2.6.1 Release](https://github.com/ewceniza9009/soundgig/releases/tag/v2.6.1) |

> **Tip for Windows NSIS Setup Users:** The lightweight `.exe` installer installs `SoundGig Studio` cleanly into Windows. For all 364 lossless `.sgig` sample banks, either grab the all-in-one **Windows Portable Full Studio (`.7z`)** or place the `assets/banks/` folder alongside the installed `SoundGig Studio.exe`.

---

## 🖼️ Studio in Pictures

SoundGig Studio brings the browser-style workstation workflow to a compact, performance-ready live interface.

|                                                     Screen                                                      | Description                                                                                                                                                      |
| :-------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|     <img src="docs/screenshots/main-triton-sound-library.png" alt="MAIN Triton sound library" width="560">      | **MAIN — Triton Sound Library**<br>Browse Triton/M1/DX7/User programs, Instrument Categories, and 364 lossless instrument banks from a single patch search surface.     |
|       <img src="docs/screenshots/stage-4-timbre-combi.png" alt="STAGE 4-timbre Combi mixer" width="560">        | **STAGE — 4-Timbre Combi Mixer**<br>Stack and balance four live layers with independent tone, volume, panning, key ranges, and ambient send controls.            |
|   <img src="docs/screenshots/dual-zone-split-console.png" alt="Dual-zone split keyboard console" width="560">   | **SPLIT — Dual-Zone Console**<br>Divide the 88-key keyboard into lower and upper zones with separate instruments, effects, octave offsets, and volumes.          |
|             <img src="docs/screenshots/studio-fx-rack.png" alt="Studio master FX rack" width="560">             | **FX — Studio Rack**<br>Shape the full rig with insert effects, master compression, chorus, delay, reverb, tremolo, EQ, saturation, and safety limiting.         |
|   <img src="docs/screenshots/chord-harmony-looper.png" alt="Chord Harmony pads and clip looper" width="560">    | **CHORDS — Harmony Pads & Looper**<br>Trigger chord voicings from a 4×4 pad grid while building ideas with the four-track session clip looper.                   |
| <img src="docs/screenshots/grooves-sfx-soundboard.png" alt="Groove player and live SFX soundboard" width="560"> | **GROOVES / DEMO — Live Rhythm Tools**<br>Play synchronized backing grooves, live drum kits, and categorized SFX cues without leaving the performance workspace. |
|       <img src="docs/screenshots/interactive-piano-tutor.png" alt="Interactive piano tutor" width="560">        | **DEMO — Interactive Piano Tutor**<br>Follow visual key rolls, wait/play modes, tempo controls, hand guidance, and accuracy feedback for built-in song clips.    |
|          <img src="docs/screenshots/media-deck.png" alt="Media Deck backing track player" width="560">          | **PLAYER — Media Deck**<br>Load and play backing-track audio or video in a full-height deck with playlist management and live master routing.                    |

---

## 📜 Release Notes

Expand a version to see what changed.

<details open>
<summary>🆕 v2.6.1 — current release</summary>

Phone-landscape (6.67" / 20:9 smartphone) ergonomics & responsive layout release on top of `v2.6.0` (Build 18, `2026-12-14`, Android `versionCode = 20601`). Desktop and 11" tablet layouts, the shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 📱 6.67" Phone-Landscape Workstation UX (All Tabs)

- **Dedicated Phone-Landscape Profile (`@media (max-height: 460px) and (orientation: landscape)`):** Compact `34px` HUD with horizontal safe-area insets and tappable `28px` tabs, conflicting `180px` keyboard height override resolved, and unified split-view key heights (`108–112px`).
- **Full-Keys Play Mode on `MAIN` (`PHONE KEYS` / `RESTORE`):** Extended `body.mobile-stage-keys` to landscape phones with full-screen `calc(100dvh - 88px)` keys and immediate touch geometry cache refresh; slimmed the `MAIN` header and compacted patch cells to a 3-column `36px` grid so multiple patch rows stay visible alongside the keyboard.
- **Full-Width `GROOVES` (`LOOPS | PADS`) & `CHORDS` (`CHORDS | LOOPER`) Switchers:** Added 1-tap phone-landscape pane switchers so `GROOVES` renders all 16 MPC drum pads in an 8×2 full-width grid with zero scrolling (and a 2-column loops view), while `CHORDS` gives full-width chord pads and a 4-column looper view.
- **`STAGE`, `SPLIT`, `FX`, `DEMO` & `PLAYER` Polish:** Enabled clean vertical scrolling on `STAGE` and `PLAYER` (eliminating clipped controls), kept `SPLIT` side-by-side (`1fr 1fr`), switched `FX` to a horizontal snap-scrolling strip with a single-row memory bar, and turned `DEMO` / Theory navigation into a single scrollable ribbon.
- **Build Hygiene:** Removed redundant `dist-apk/` staging folder in favor of `dist-apk-test/` and `dist-release/`.

</details>

<details>
<summary>🆕 v2.6.0</summary>

Feature, soundbank, layering, and Android tablet UX release on top of `v2.5.0` (Build 17, `2026-12-14`, Android `versionCode = 20600`). The shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 🎹 Soundbanks, Electric Pianos & Synth Collections

- **Yamaha DX7 FM Collection & Sample-Tail Cleanup (PR #45):** Added 13 curated DX7 & Juno-106 banks (`A060`–`A072`), fixed sample-tail hiccups across 66 melodic banks (`soundgig-packer --clean-banks`), and added `A059` _Bottleneck Slide Guitar_.
- **Wurlitzer 216, Rhodes Tuning & Montage 01W Combis (PR #58):** Added Wurlitzer 216 SF2 stops (`A074`–`A081`), tuned Rhodes programs, added `A082` (`Sun Rai`) and `A083` (`Montage 01W Dyno`), plus 6 Montage-style stage Combis (364 total `.sgig` banks).
- **Versace Silk Lead & Spandau Ballet _True (83)_ Pads (PR #60, #61):** Added `A084` (`Versace Silk Lead`) + `Versace DX7 Ballad` / `Versace Live Split` Combis, plus `A085` (`True 83 Velvet Pad`) & `True 83 Ballad Stack` rebuilt from sampled `roland_juno_strings` + `roland_sc55_warm_pad` + `x5d_solar_flare` + soft Rhodes cushion.

### 🎛️ Layering & Tablet Stage UX

- **`PAD ON` Layer 0 Scrubbing Fix (PR #61):** Scrubbed stale `vaProg`, split bounds, velocity bounds, and mute/solo flags on single-instrument & dual-layer switches so enabling `PAD ON` always layers beneath the main sound cleanly.
- **Instrument Category Toggle, Search Sheet & HUD Pad Picker (PR #59):** Added Main tab `BANKS | INSTRUMENTS` toggle across 11 instrument categories, fixed Patch Search Sheet clear/reset UX, and added the touch-friendly Top HUD `PAD` Picker sheet.
- **Virtual Keyboard Mini-Map & Key-Width Slider (PR #58):** Added draggable top key-rail mini-map pan, key-width popup slider with presets, and desktop-only `KB` toggle hiding.
- **Demo Station, FX Rack & Media Deck Polish (PR #61):** Removed the Demo Station bottom cut-off cap and pinned headers/search/toolbar while scrolling songs; switched the FX Rack to a horizontal Ableton strip with `ALL / ACTIVE` filter and floating Saved FX popover when keys are visible; upgraded the Media Player with passive `AnalyserNode` 60 FPS HiDPI `RTA` / `SCOPE` / `MIRROR` OLED visualizers and segmented stereo LED peak meters.

</details>

<details>
<summary>🆕 v2.5.0</summary>

Feature, audio-quality, FX-workflow, and release-engineering release on top of `v2.4.2` (Build 16, `2026-12-06`, Android `versionCode = 20500`). The shared `3.4` master-gain contract, limiter/soft-clip stages, and real-time zero-allocation audio/MIDI callbacks remain untouched.

### 🎹 MIDI & Live Performance Controls

- **MIDI Smart Auto-Learn & FX Controls:** Added guided Smart Auto-Learn hardware CC mapping (`midi-learn.js`), telemetry CC event/program-change forwarding across Android/Windows, and improved live FX controls (PR #34).
- **Stage HUD & Triton LCD Polish:** Grouped `LAT`/`MEM` system status readouts, removed the duplicate `PRO` button, hid the fullscreen toggle on Android (PR #33), and prevented Triton LCD text overlap with workstation branding.

### 🎛️ Audio Engine & Per-Patch FX Workflow

- **Saved FX Settings Workflow & Isolation:** Rewrote per-patch Saved FX Settings (`fx-patch-memory.js` v2) with `SAVE NEW`, in-place `UPDATE SAVED`, `RENAME`, Keep retention protection, confirmed deletion, strict patch-key isolation on switches, and `beginProgramFxUpdate()`/`endProgramFxUpdate()` across M1/EOS/User Bank/Combi/Custom Patch switches (PR #40).
- **Live FX Mix Smoothing:** Added smooth parameter ramping with NaN guarding for live chorus, delay, reverb, and shimmer mix changes in `soundgig-core` (PR #32).
- **FX Rack Touch & Memory Wiring:** Fixed FX rack touch interactions and per-patch memory synchronization (PR #36).

### 🔊 Patch, Bank & Crackle Fixes

- **Phantom Of Tine (`A025`) & Abletunes Upright Studio (`A044`) Crackle Fix:** Added unconditional 24-sample raised-cosine onset de-clicking in `soundgig-packer` (`apply_onset_declick`) for samples with immediate non-zero starts, lowered `abletunes_upright` / `abletunes_upright_piano` trim (`0.98 → 0.78`) across Rust and JS for chord headroom, moderated Haas stereo widener on Upright (`width: 1.25`, `mix: 0.55`) and Stereo Chorus on `A025` (`mix: 0.24`), and updated `A025` fallback resolution to `sc55_phantom_ep` (PR #42).
- **Catalog & Bank Quality Sweep:** Added `soundgig-packer --single`, removed leftover `SYNTH YOU FX` references from Grooves, and fixed silent/misrouted `triton_db.rs`, `triton-soundbanks.js`, and `multi-layer-engine.js` mappings (PR #40).

### 🧱 CI, Docs & Dependencies

- **Static Analysis & Asset Integrity:** Added Biome linting (`npm run lint`), targeted `@ts-check` (`npm run typecheck`), single-source `assets/triton_programs.json`, Cargo `license-file` alignment, and nightly coverage guards (PR #31); added README Studio screenshot gallery (PR #35).
- **Build & Workflow Hardening:** Gitignored and untracked auto-generated Tauri `gen/schemas` (PR #41), audited docs/skills/consistency guards, fixed `release-windows.yml` keystore secret condition, and removed the duplicate `SOUNDGIG_RELEASE_KEYSTORE_BASE64` env key (PR #43).
- **Dependency Updates:** Upgraded Vite to `8.4.1` (PR #38), `rtrb` to `0.4.1` (PR #7), Rust minor/patch crates (PR #27), and GitHub Actions (`actions/checkout@v7`, `actions/setup-node@v7`, `actions/upload-artifact@v7`).

</details>

<details>
<summary>🆕 v2.4.2</summary>

Maintenance release on top of `v2.4.1` (Build 15, `2026-12-05`, Android `versionCode = 20402`).

- **Master-gain sync & shared `3.4` ceiling:** Android/Oboe bridge caches and reapplies master gain across stream restarts; MIDI CC7 volume follows the shared mapping; shared master ceiling raised `2.2 → 3.4` across JS, Rust DSP/FFI, Tauri, desktop, and Android with recalibrated patch/combi trims.

</details>

<details>
<summary>🆕 v2.4.1</summary>

Patch and combi sound-quality release on top of `v2.4.0`. The native Rust audio core, shared `2.2` master-gain contract, limiter/soft-clip stages, and real-time audio/MIDI callbacks remain untouched.

- **Distinct R&B E.Piano (`A015`):** Routed to full 88-key `electric_piano_2` (`sf_electric_piano_2.sgig`) so it is unmistakably distinct from Studio Stage EP (`A020`, `sf_electric_piano_1.sgig`).
- **Juno Patch Overhaul:** Converted `YEOS43` (_Pd:80s Poly Synth_), `YEOS44` (_Ld:90s Lead_), `YEOS46` (_Pd:80s Tape Pad_), and `AMB04` (_Juno Tape Pad_) to the native VA synth engine (zero repeating sample loops, smooth sustain across all 88 keys) and added priority full-range bank overrides for remaining `juno_*` IDs in `soundgig-host`.
- **Playable Combi 009 & 010:** Removed the full-keyboard `tr808_kit` drum layer from Combi 009 (`synthesizer_you_surf`, replaced with 80s Shimmer Tine EP) and replaced the `vox_yeah` vocal shout and choppy tremolo bass in Combi 010 (`synthesizer_you_pad`) with Lush Vocal Choir Pad and Warm Analog Strings Bed.
- **New `Solo Violin` (`A052`) Program:** Exposed the existing 88-key `sf_violin.sgig` bank in `USER_A`.

</details>

<details>
<summary>🆕 v2.4.0</summary>

Major live-stage UX, visual design, FX history, and maintainability release on top of `v2.3.4`. The native Rust audio core, shared `2.2` master-gain contract, limiter/soft-clip stages, and real-time audio/MIDI callbacks remain untouched.

### 🎛️ Stage HUD, Workflow & FX History

- **Per-patch FX version history** — bounded per-patch FX history with automatic v1 snapshot migration, live preview/restore, **Keep** retention protection, and confirmed permanent deletion (PR #22).
- **Stage HUD workflow upgrade** — always-visible active-rig chip (`#hud-active-rig-chip`), sticky `PANIC` control with mobile-tab fallback, named active tools readout on `TOOLS`, and a top-anchored `visualViewport`-aware Patch Search Sheet (`#triton-search-sheet`) with 1-tap category chips (PR #23).

### 🎨 Visual Design Polish & Ergonomics

- **Dark Studio & Sunlight Light design tokens** — semantic contrast tokens (`theme.css` / `light-app.css`), crisp `:focus-visible` outlines, and unified stroke SVG icon library (`studio/src/utils/icons.js`) replacing OS emojis across all HUD/workspace tabs, modals, and Combi Bank cards (PR #24, PR #25).
- **Workspace upgrades** — tactile MPC/Push Chords pads, live 88-key Dual-Zone Split visual diagram, Stage Mixer recessed fader wells with LED channel bars, compact backlit FX Rack, full-height OLED Media Deck, **12 synchronized Groove Loops**, and an ergonomic **4×4 MPC finger-drumming Drum Kits pad grid** (PR #24).
- **Android tablet ergonomics & Kaoss X/Y isolation** — fixed Kaoss X/Y Pad touch bleed-through onto scrolled keys behind the bay, removed redundant mini Pitch/Mod-Air strip in favor of the toggleable `WHEELS` panel, and hid the Velocity Curve strip on Android touchscreens (PR #25).

### 🧱 Maintainability, Licensing & Release Engineering

- **Modular frontend boundaries** — extracted `hud-preset-catalog.js` and `multilayer-helpers.js`, split `workstation.css` into 8 ordered responsibility partials with byte-for-byte cascade parity, added characterization tests (`b5-maintainability-char.test.js`), and documented module ownership and cross-host `2.2` gain-cap parity in `docs/ui-module-boundaries.md` (PR #25).
- **Repository licensing & notices** — added root `LICENSE` (source-available, all rights reserved) and `NOTICE.md` (audio asset separation & trademark disclaimer).
- Android version code is `20400`; app build is 13.

</details>

<details>
<summary>🆕 v2.3.4</summary>

Workflow and FX memory update on top of `v2.3.3`. No gain, limiter, signing, or shipped-asset changes.

### 🎹 Playability & FX Workflow

- **Demo ghost-key fix** — stale visual playback timers are cancelled when demo songs switch (PR #18).
- **Deterministic FX switching** — preset and program switches invalidate stale async requests and clear FX state predictably (PR #19).
- **Per-patch FX memory** — each sound has stable FX identity, FX ON/OFF, RESET, SAVE PATCH FX, and RECALL (PR #20).

### 🚀 Release Engineering

- CI and Android workflows now run on stacked pull requests, so follow-on PRs get the same gates as PRs targeting `main` (PR #20).
- Android version code is `20304`; app build is 12.

</details>

<details>
<summary>🆕 v2.3.3</summary>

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

</details>

<details>
<summary>🆕 v2.3.2</summary>

Maintenance/bugfix release on top of `v2.3.1`. No new instruments, FX, or licensing changes.

### 🎹 Playability & Demos

- **Demo/arpeggiator isolation** — Starting a demo now disables/stops the arpeggiator and demo stop/panic clears arp state, preventing runaway virtual-keyboard note animation when demos play.

### 🔊 Output Level

- **Higher usable master output** — Increased Web Audio master bus headroom and adjusted the perceptual master-volume taper so patches are fuller and more audible through real output speakers at normal slider settings, while keeping downstream limiter/soft-clip protection.

</details>

<details>
<summary>🆕 v2.3.1</summary>

Maintenance/bugfix release on top of `v2.3.0`. No new instruments, FX, or licensing changes.

### 🎹 Playability & Timing

- **Arpeggiator keeps held notes** — Starting or restarting the arpeggiator no longer clears the keys you are holding; releasing the keys still stops it cleanly.
- **Monotonic native audio clock** — Arpeggio scheduling and native note-on/off timings now use `audioCore.now()` (`performance.now()` in native mode) instead of `AudioContext.currentTime`, avoiding backwards clock jumps, missed steps, or silence when Web Audio is suspended. Covered by a new Vitest regression test.

### 📦 Android Build & Release CI

- **Reliable `.sgig` bank sync** — Android builds now copy all current `.sgig` banks with `robocopy` instead of relying on a hard-coded 342-file count, so new or updated banks always reach the APK.
- **Release workflow SDK setup** — Android SDK/NDK packages are passed to `setup-android@v3` as a single-line string, fixing multi-line YAML input handling in the release workflow.

### 🧩 Developer Contracts

- Added a versioned Protocol Buffers schema at [`proto/soundgig/v1/soundgig.proto`](proto/soundgig/v1/soundgig.proto) describing entitlement, engine snapshots, MIDI events, and telemetry as a language-neutral interchange contract. It is schema-only; no runtime dependency or app behavior change.

</details>

<details>
<summary>🆕 v2.3.0</summary>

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

Copyright © 2026 **Erwin Wilson Ceniza**. All rights reserved.

- **Source code:** Source-available for portfolio review, learning, and welcome contributions — see [LICENSE](LICENSE) for full terms and permission-based usage.
- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for development tools, repository areas, and pull request guidance.
- **Audio assets & trademarks:** This repository contains code and synthetic CI fixtures only (no `.sgig` banks). All third-party synth/instrument names are used for descriptive reference only and belong to their respective owners — see [NOTICE.md](NOTICE.md).

Built with Rust, Tauri v2, Vite, and Google Oboe.

# SoundGig Studio — canonical project guide for LLMs and agents

**READ THIS FIRST — before any implementation, bug fix, refactor, investigation, or release work.**

This is the accumulated, cross-tool knowledge base for this repository. It is intentionally committed so every agent (OpenCode, Codex, Claude Code, Copilot, Cursor, or anything else) inherits the same context. Auto-loaded entry files point here:

| Tool / agent | Auto-loaded entry point |
|---|---|
| OpenCode, Codex, Cursor, Aider, most agents | `AGENTS.md` (repo root) |
| Claude Code | `CLAUDE.md` (repo root) |
| GitHub Copilot | `.github/copilot-instructions.md` |
| Google Antigravity | `antigravity.md` (repo root) |
| OpenCode implementation & UI skills | `.opencode/skills/soundgig-implementation/SKILL.md`, `.opencode/skills/soundgig-studio-ui/SKILL.md` |

Document hierarchy, highest authority first:

1. **Owner's explicit instruction in the current session.**
2. This guide (committed, shared, accumulates what we learned).
3. `AGENTS.md` (auto-loaded non-negotiable rules).
4. Project skills under `.opencode/skills/` (implementation workflow, Studio UI/touch invariants, release workflow, and audio-symptom protocol).
5. Source code and checked-in docs (`docs/`, `LICENSE`, `NOTICE.md`) — when a doc and code disagree, investigate before changing either.

`untracked/` is gitignored and will not exist in a fresh clone — never treat it as active build input, never depend on `untracked/` for builds, and never commit it.

---

## 1. Project identity and current state

- Product: **SoundGig Studio** — portable live keyboard workstation UI over a native Rust audio engine (Windows WASAPI + Android Oboe/AAudio, with browser Web Audio fallback).
- Active code & release baseline: release target **v2.9.8** (Build `31`, `2027-01-02`, Android `versionCode = 20908`), building on `v2.9.7` with Android Oboe 3-tier `Exclusive Float → Exclusive I16 → Shared Float` USB-C OTG DAC fast-path & zero-alloc RT `I16` render path (`oboe_engine.cpp`), uniform curved-piano + stage-spotlights brand identity across Android launcher/splash (`#030712`, borderless rounded `ic_splash_emblem.png`, Montserrat `1000×400` `ic_splash_branding.png`), Studio boot reveal & HUD (`soundgig-logo.png` with baked rounded corners, theme-aware `.loader-credit`), and Windows/Tauri icons, HUD rhythm & micro-typography pass (`30px` top bar, `28px` secondary shelf, hairline dividers, `tabular-nums`), industrial design polish (patch cards with `3px` active rail, unified modal chrome, `4px` scrollbars + edge-fade masks, pill toasts, dashed empty states, semantic accent tokens), Android `sg_export_file` (`MediaStore.Downloads` → `Downloads/SoundGig/`, **51** allow-listed Android commands, **48** audited FFI symbols), Local Sync `z-index: 100050`, Setlist `SHEET`/`EXP` confirmation alerts, and Light-mode hover/active fixes (`light-app.css`, `performance-health.css`, `local-sync.css`). Earlier `v2.9.7` added Oboe `Exclusive → Shared` fallback & Shared-mode note, Thin Installer default (`-PthinApk=true`, 5 real core starter `.sgig` banks, ~28 MB APK), fixed-width `LOADING` patch-switch badge, old-sound preservation when an enabled patch bank is unresolved, honest latency & one-time Speaker Relief hint, WAV `smpl` root-note auto-detection, soundbank redirect/SHA-256 verification & bank repair toast, onboarding skip gate, `arp_events` RT pre-allocation cap (`64 → 128`), Stage macro faders fix, zero-allocation GPU animations, flat-matte Setlist drawer redesign with 2-line readable cards, card spacing, and touch/mouse draggable resizable side pane (`soundgig_setlist_side_width`), native HTTPS AI proxy (`sg_ai_chat_completion` on Android & Windows `winhttp.dll`) for Gemini AI Studio & NVIDIA NIM (`google/gemma-3-12b-it`, `minimaxai/minimax-m3.1-flash`, etc.) with key auto-detect, `TEST` button, per-section stage cues, original-key charting when Key is blank, and 4096-token headroom, shared `patch-asset-resolver.js` across Setlist & Crash Recovery covering all patch namespaces (`triton:`, `va:`, `inst:`, `dual:`, `combi:`, `split:`, `split_user:`, `user_stage:`, `user_split:`, `user_bank:`, `custom:`, Favorites), restart persistence for `ARP` (`soundgig_arp_prefs_v1`), per-program `EASY EDIT` (`soundgig_easy_edit_v1`), active Triton sub-tab (`soundgig_triton_active_subtab`), and Player prefs (`soundgig_media_prefs_v1`), Split tab (`LEARN SPLIT`, `⇄ SWAP`, per-zone `SUS ON/OFF`, flat-matte activity LEDs), Player tab (seek-bar A–B loop band & cue pin markers, `STOP AT END` gig toggle), wide Master Volume popover (`#hud-volume-popover`), Portrait Player search spacing, Sunlight Light mode fixes for `.arp-step-rail` and loop-sync/looper number labels. Local sync uses a temporary private-network listener, six-digit pairing PIN, token-authenticated transfer, and a 2 MiB backup limit. Do not push follow-up commits to merged PRs; use new PRs.
- Runtime metadata: `APP_VERSION = "2.9.8"`, `BUILD_NUMBER = 31`, `BUILD_DATE = "2027-01-02"` (`studio/src/version.js`); Android `versionCode = 20908`.
- Public release assets: `v2.9.8` multi-platform release staged in `dist-release\` (`SoundGig-Studio-v2.9.8-win64-setup.exe`, `SoundGig-Studio-v2.9.8-win64-portable.7z`, `SoundGig-Studio-v2.9.8-android-arm64.apk`, `SHA256SUMS-v2.9.8.txt`, `RELEASE_NOTES-v2.9.8.md`). Earlier releases (`v2.4.x`–`v2.9.7`) followed the same asset set.
- Licensing & legal boundaries: Root `LICENSE` (source-available, all rights reserved — portfolio review, learning, personal evaluation, welcome contributions; prohibits unauthorized redistribution/rebranding/license bypass) and `NOTICE.md` (explicit code-vs-audio separation, no `.sgig` banks in Git, trademark disclaimer, third-party dependency notice).
- Shipped baseline (`v2.4.0` + post-`v2.4.0` PRs on `main`):
  - **Per-patch FX history (PR #22) & Saved FX Settings workflow (PR #40):** versioned `fx-patch-memory.js` (`v1`→`v2` migration) with `SAVE NEW`, in-place `UPDATE SAVED` (`updateHistory`), `RENAME` (`renameHistory`), active/modified tracking, Keep protection, confirmed deletion, strict patch-key isolation on switches, and `beginProgramFxUpdate()`/`endProgramFxUpdate()` across M1/EOS/User Bank/Combi/Custom Patch switches.
  - **Stage HUD & Patch Search Sheet (PR #23):** active-rig chip (`#hud-active-rig-chip`), sticky `PANIC` + mobile-tab fallback, named `TOOLS` active state, top-anchored `visualViewport`-aware Patch Search Sheet (`#triton-search-sheet`).
  - **Visual Design Polish & SVG Icons (PR #24):** Dark Studio & Sunlight Light design tokens (`theme.css` / `light-app.css`), crisp `:focus-visible`, unified stroke SVG icon library (`studio/src/utils/icons.js`), tactile MPC Chords pads, live 88-key Split diagram, Stage Mixer fader wells, compact backlit FX Rack, OLED Media Deck, 12 Groove Loops, and 4×4 MPC finger-drumming Drum Kits grid.
  - **Maintainability & Tablet Ergonomics (PR #25):** characterization tests (`b5-maintainability-char.test.js`), `hud-preset-catalog.js`, `multilayer-helpers.js`, 8 ordered `workstation-*.css` partials with byte-for-byte cascade parity, `docs/ui-module-boundaries.md`, Kaoss X/Y touch bleed-through fix, mini Pitch/Mod-Air removal, Android Velocity Curve hide, and Combi Bank SVG icons.
  - **Engineering Hygiene, MIDI Smart Learn & Patch Quality (PR #31–#40):** Biome lint (`npm run lint`) + `tsc --noEmit` (`npm run typecheck`) in CI, single-source `assets/triton_programs.json`, MIDI Smart Auto-Learn (`midi-learn.js`), `soundgig-packer --single`, and patch/bank quality fixes across `triton_db.rs`, `triton-soundbanks.js`, and `multi-layer-engine.js` (`SYNTH YOU FX` removed from Grooves tab).
- Open owner issue (**N-1**, mitigated via opt-in Android Speaker Relief): patch-specific "old speaker static / crackle" on Xiaomi Pad 6 speakers (lower keys / 3 held keys; clean on 1–2 keys and clean on a midrange Samsung speaker). Notes live in `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` §§2.7–2.14. With owner approval, an **opt-in Speaker Relief** toggle (`sg_set_speaker_relief` / `soundgig_set_speaker_relief`, 51 allow-listed Android commands, 48 `soundgig-ffi` symbols) is now implemented in `soundgig-core`, `soundgig-ffi`, `oboe_engine.cpp` (cached across `startLocked()`), `MainActivity.kt`, and the Audio Latency popover (`gig-hud.js`). It is **OFF by default** (bit-for-bit bypassed, preserving clean external-speaker/PA output) and applies a click-free 95 Hz 1st-order HPF + −3 dB headroom trim only when enabled.
- Optional future items (inactive unless requested): verified public audio-asset attributions in `NOTICE.md`. Manual NVDA/TalkBack verification (`docs/accessibility-audit.md`) was cancelled by owner decision; automated `a11y-shortcuts-dedup.test.js` passes 11/11.

### Version sources — all six must move together

Checked by `studio/tests/docs-and-version-consistency.test.js`:

1. `Cargo.toml` — `[workspace.package] version`
2. `studio/package.json` — `version`
3. `studio/src/version.js` — `APP_VERSION`, `BUILD_NUMBER`, `BUILD_DATE`
4. `crates/soundgig-tauri/tauri.conf.json` — `version`
5. `android/app/build.gradle.kts` — `versionName` and monotonic `versionCode`
6. `README.md` — version badge and Official Production Downloads heading

Version drift is a release-blocking bug. Never bump versions or publish assets without an explicit owner request.

---

## 2. Repository map

### Native Rust workspace

| Crate | Responsibility |
|---|---|
| `crates/soundgig-core` | Platform-independent real-time DSP: `Engine`, `EngineHandle`, voices/VA synth, `dsp` FX, `sgig`, arpeggiator, looper, tonic drone, recorder, performance state. Defines `MAX_SUPPORTED_FRAMES = 16_384`, `MAX_LAYERS = 8`. |
| `crates/soundgig-host` | Desktop host services: WASAPI audio I/O, `midir` USB MIDI with Running Status + hotplug, LRU `i16` `.sgig` bank cache, strict Triton DB resolution, media decode, per-file media grants, settings/licensing. |
| `crates/soundgig-ffi` | 48-symbol C-ABI (`libsoundgig_ffi.so`) consumed by Android: strict bounds, UTF-8/JSON caps, float sanitization, SeqCst Dekker quiesce between render and destroy, Tonic Drone profile selection, native WAV recorder start/stop. |
| `crates/soundgig-tauri` | Windows Tauri v2 shell: IPC allow-list, `EngineState`, `EngineSnapshot` device-switch recovery, media grant registry, bundled `studio/dist`. |
| `crates/soundgig-packer` | Offline `.sgig` bank authoring/packing CLI using the same strict header/payload invariants as core. |
| `crates/soundgig-desktop` | Standalone native harness plus shared chord/demo databases. |

### Frontend and platform shells

- `studio/` — Vite ES6 + CSS3 workstation UI. Entry: `studio/src/app.js`. Key areas:
  - `studio/src/audio/` — `audio-core.js`, `multi-layer-engine.js`, `rust-native-bridge.js`, `fx-rack-manager.js`, `fx-rack-snapshot.js`, `native-pcm-engine.js`, PCM/sample engines, output bridge.
  - `studio/src/components/` — HUD, Triton workstation, FX rack, multi-layer UI, grooves, demo station, keyboard, media player.
  - `studio/src/storage/fx-patch-memory.js` & `studio/src/storage/fx-patch-memory-runtime.js` — per-patch Saved FX Settings and live auto-persistence in localStorage. Schema v2 migrates the existing v1 single snapshot; explicit saves (`save`), in-place edits (`updateHistory`, `renameHistory`), live `workingSnapshot` / `selectedEntryId` (`notifyLiveFxEdit`, `flushPendingLiveFxEdit`), and active-entry/dirty state are strictly scoped to canonical patch keys (1-to-1 Triton↔instrument canonicalization via `resolveTritonProgram`, legacy `inst:*`/`synth:*` fallback lookup, `synthPatchId` gated to `isSynthMode`). Up to 20 unretained entries per patch are kept, with retained entries protected from pruning and a 50-patch cap. Storage failures on explicit actions are surfaced. This remains UI/control-plane state and is not used by realtime or note paths.
  - `studio/tests/` — Vitest suites including security, docs/version consistency, and `pf1-hud-perf`.
- `android/app/src/main/java/com/soundgig/app/` — `MainActivity.kt` (`@JavascriptInterface`, JNI commands), `NativeAudio.kt`.
- `android/app/src/main/cpp/oboe_engine.cpp` — Oboe/AAudio stream, cached patch/FX JSON, bank extraction, native render bridge.
- `assets/` — source banks, manifests, and Triton program JSON (e.g. `assets/triton_programs.json`). Generated `.sgig` banks under `assets/banks/` are gitignored.
- `docs/` — architecture, audio-path matrix, FFI invariants, runbook, RT audit, perf baseline, accessibility audit, ADRs, and this guide.
- `build-windows.ps1`, `build-android.ps1` — one-click local packaging with preflight gates.
- `.github/workflows/` — `ci.yml`, `android.yml`, `release-windows.yml`, `nightly.yml`. `release-windows.yml` triggers on `v*` tags **and** `workflow_dispatch`, and its companion job builds an Android APK. Creating a release tag therefore triggers Android CI even if you publish Windows assets manually.

---

## 3. Audio architecture — the essential truth

From `docs/audio-path-matrix.md` and `docs/architecture.md`:

| Mode | Sound and samples | Effects | Output |
|---|---|---|---|
| Packaged Windows (Tauri) | `soundgig-core::Engine` renders notes and `.sgig` PCM; UI events cross a Tauri command allow-list | Native Rust receives patch and FX; **Web Audio DSP is bypassed for the native note path** | Native host owns WASAPI |
| Packaged Android | Same native engine via FFI/JNI; `.sgig` extracted on demand | Native Rust receives patch and FX; Web Audio bypassed | `SoundGigOboe` owns Oboe/AAudio (tablets and phones) |
| Browser-only | JS audio engines + Web Audio | `FxRackManager` Web Audio nodes | `AudioContext.destination` |

Hard-won consequences:

- **The JS FX rack is a control plane in packaged builds**, not the audio processor. Changing a JS effect node does not by itself change packaged audio; it must be mirrored to Rust.
- `studio/src/audio/output-bridge.js` is an opt-in Android **proof of concept** that taps Web Audio `outputStage`. It is not the standard native output path and must not be used to diagnose normal builds.
- `audioCore.startDiagRecord()` taps the Web Audio post-safety-clip graph. It is **not valid evidence for packaged Android** audio, which bypasses that graph.
- UI and scheduling logic still run in JavaScript in native builds. Do not claim "all audio runs in Rust" beyond the note/sample engine.
- "All zero-latency" is not established by source. Verify on real hardware.

### Thread and ownership model

- UI/WebView main thread: DOM, input, control dispatch.
- Native control/IPC threads: Tauri command pool (Windows), `ioExec` / `sfxExec` (Android), JSON validation, bank loading, media decode, telemetry.
- Dedicated WASAPI host thread owns the `!Send` `cpal::Stream`; `EngineSnapshot::restore()` replays state after device teardown/reopen.
- Real-time callback (`cpal` WASAPI / Oboe `onAudioReady`) calls `Engine::render` / `soundgig_engine_render`. Rust `Engine::render` is lock-free and zero-allocation; Oboe's C++ `onAudioReady` wrapper uses non-blocking `std::shared_lock(..., std::try_to_lock)` on `mEngineLock` (zero-filling on contention) so it never blocks.
- Hardware MIDI callback uses a dedicated SPSC ring, lock-free `[AtomicU16; 128]` CC table, no mutexes, no `Arc` drops, no `drain_garbage()` on callback.
- WAV writer thread drains an `rtrb::Producer<f32>` tap; `reattach_tap()` + `wait_for_reattach()` give zero-sample-loss device switches.

### Lock-free / allocation invariants

- Control commands, MIDI, recorder PCM tap, and deferred drops use SPSC `rtrb` rings.
- Retired heap owners go to `DeferredDrop` and are reclaimed off-thread via `EngineHandle::drain_garbage()`.
- `garbage_tx` capacity `2,048`, `overflow_gc` spill `256` → `2,304` headroom; safety-valve telemetry `TelemetrySnapshot::rt_gc_drops` must stay `0` in RT tests.
- **Never** add a mutex, heap allocation, `println`/logging, or `Arc` drop to an audio/MIDI callback path. Preallocate; mutate in place.

---

## 4. Hard invariants — do not break without explicit approval

1. No changes to gain mapping or the shared **"3.4 gain"** contract.
2. No changes to limiter or soft-clip behavior.
3. No allocation, blocking locks, or logging in real-time callbacks (Rust render/MIDI callbacks remain lock-free; Oboe C++ `onAudioReady` uses non-blocking `try_to_lock`). Preserve SPSC rings and deferred-drop reclamation.
4. Untrusted floats crossing FFI (`soundgig-ffi`) or desktop IPC (`soundgig-tauri`) go through `soundgig_core::{finite_clamp, sanitize_fx}`. Raw `.clamp()` is forbidden because `f32::NAN.clamp(lo, hi)` returns `NaN`.
5. Preserve C-ABI bounds: `MAX_SUPPORTED_FRAMES = 16_384`, `MAX_LAYERS = 8`, `MAX_FFI_JSON_BYTES = 524_288`, sample rate `4_000..=384_000`; all pointer/length null checks and 48 exported symbols behave as documented in `docs/ffi-invariants.md`.
6. Never print, commit, or upload signing material. `untracked/.env`, keystores, and passwords stay local.
7. Never publish binary assets or bump versions without an explicit request.
8. `untracked/` stays local: read it for direction, never delete it, never make clean-clone builds depend on it.
9. One concern per PR. No unrelated cleanup, formatting, or refactors.
10. **Patch & FX Sync Contract (critical live-stage invariant):** `EngineCommand::SetFx` is the sole owner of live `patch.fx` and `master_gain` on native note paths; studio/desktop/FFI patch swaps MUST call `swap_patch_preserve_fx(...)` (`SwapPatchPreserveFx`). FFI enforces lock order `master_gain -> fx` held across `handle.set_fx(...)`; Oboe enforces `mMutex -> mEngineLock -> mCacheMutex` with no `mCacheMutex` across FFI and zero `mMutex`/`mCacheMutex` in `onAudioReady()`. Both Windows Tauri and Android Kotlin enforce monotonic `seq` on `sg_sync_patch`/`sg_sync_fx` and gate Free-tier splits at `vel_low > 1` (never `vel_low > 0`). Bridge `syncFxNow`/`syncPatchNow` must bump their gen counter AND clear `_fxQueued`/`_patchQueued`. Synchronous patch switches must use `applyPresetSync(...)`. FX memory keys isolate `custom:`, `split:`, `triton:`, `va:`, `combi:`, `dual:`, `synth:`, and `inst:`; eager live-edit capture preserves `<150ms` tweaks on fast switches without leaking or resurrecting after reset. Oboe caches/replays `user_banks_dir` (before patch replay), `performance`, `arp`, `drone`, and `cue_routing`, and only caches valid JSON accepted by FFI.

---

## 5. FX, patch, and state gotchas (distilled from the N-1 investigation)

Full source evidence: `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` (local) and the skill's `references/audio-symptom-evidence.md` (committed).

### 5.1 Patch and FX are separate commands (hardened contract)

- `sg_sync_patch` payload contains only patch `name` + `layers` — **no FX**. `EngineCommand::SetFx` is the **sole owner** of live `patch.fx` and `master_gain` on the native engine.
- Studio patch swaps on both Android (`soundgig_sync_studio_patch`) and Windows Tauri (`sg_sync_patch`, `apply_current_patch`, `EngineSnapshot::restore`) call `EngineHandle::swap_patch_preserve_fx(...)` (`EngineCommand::SwapPatchPreserveFx`), which copies `self.patch.fx` onto the incoming `PatchState` on the RT thread so async/concurrent patch loads can never clobber a newer `SetFx` or `SetMasterVolume`.
- FX must be synchronized separately via `sg_sync_fx` → `NativeAudio.setFxJson()` → `soundgig_set_fx_json()` (Android) or Tauri `sg_sync_fx`. Both platforms enforce monotonic `seq` (accepting `None`/`0` only for legacy callers) and gate Free-tier split entitlement at `vel_low > 1` (because `velLow: 1` is full MIDI NoteOn range).
- Android `sg_sync_fx` and `sg_sync_patch` return structured JSON (`{"ok":true}` or `{"ok":false,"error":"..."}`). `rust-native-bridge.js` warns and emits `onError` on real rejections while suppressing benign `stale_fx_seq` / `stale_patch_seq` coalesced drops.
- In `soundgig-ffi`, lock order is strictly `master_gain -> fx`, held across `sg.handle.set_fx(...)` so concurrent master volume / FX JSON calls match the RT ring order.
- In `oboe_engine.cpp`, lock order is `mMutex -> mEngineLock -> mCacheMutex` (never hold `mCacheMutex` across FFI; `onAudioReady()` never locks `mMutex`/`mCacheMutex`). `startLocked()` replays `available_banks`, `user_banks_dir` (before patch replay), patch JSON, FX JSON, `master_gain`, `performance`, `arp`, `drone`, and `cue_routing`. `syncStudioPatchAndCache()` and `setFxJsonAndCache()` only update cached JSON after FFI accepts it.
- **Mandatory caution checklist for anyone modifying patch, FX, Rig, Split, Setlist, User Bank, IPC, JNI, or Oboe code:**
  1. Never call `handle.swap_patch(...)` on studio/host patch sync paths where FX is owned separately — use `swap_patch_preserve_fx(...)`.
  2. Never check `vel_low > 0` for split-zone gating — MIDI NoteOn floor is `1`, so use `vel_low > 1`.
  3. Never bump `_fxSyncGen` / `_patchSyncGen` in `rust-native-bridge.js` without clearing `_fxQueued` / `_patchQueued` (otherwise same-tick follow-up edits are permanently dropped).
  4. Never invoke fire-and-forget async `fxRack.applyPreset(...)` inside synchronous patch/combi/rig switches — use `fxRack.applyPresetSync(...)`.
  5. Keep `resolveCurrentFxPatchState()` / `resolveFxPatchKey()` isolating Split (`split:`), Dual (`dual:`), Combi (`combi:`), VA (`va:`), Triton (`triton:`), Custom (`custom:`), Synth (`synth:`), and Single (`inst:`) modes; always reconcile `triton.activeProg` on restored boot sessions and clear stale identity on user-bank loads.
  6. Always flush/cancel `_pendingEdit` properly on fast switches and explicit `reset`/`save`/`update`/`recall`/`restore`.
  7. Add/update regression tests in `soundgig-core`, `soundgig-ffi`, `soundgig-tauri`, `BridgeSecurityUnitTest.kt`, `rust-native-bridge.test.js`, `fx-preset-switch-cleanup.test.js`, and `fx-patch-memory.test.js` whenever touching this boundary.

### 5.2 Native FX state survives switches

- `EngineCommand` includes `SwapPatch`, `SetFx`, `Panic`, and `ClearFxTails`.
- `SetFx` only assigns `self.patch.fx`; `SwapPatch` only swaps the patch/generation without flushing FX tail buffers. `Panic` clears voices, arp, pedals, one-shots, **and** calls `clear_buffers()` on chorus, delay, and reverb (`engine.rs`), verified by `clear_fx_tails_and_panic_silence_fx_buffers`.
- Chorus, ping-pong delay, reverb, and master insert FX hold long-lived buffers; when mix is near zero they early-return dry without clearing those buffers.
- JS `resetAllEffects()` flushes JS delay nodes but not native DSP state; JS `PANIC` mutes/unmutes with short timers.

### 5.3 Other noise sources to rule out

- FX memory keys prioritize `customPatchId` → Triton program → VA → combi → synth → single → default. Stale identity can recall a snapshot with LoFi/tape/reverb/delay settings (`studio/src/storage/fx-patch-memory.js`).
- For Triton programs, the local `has()` helper checks `ifx`, `mfx`, and `name` only (**not** `category`), and `vinyl`, `lofi`, `lo-fi`, or **`crackle`** there enables vinyl LoFi (`triton-workstation-ui.js:1303,1520-1524`). Combis can enable LoFi independently through the `lofi_vinyl_tape` preset mapping (`multi-layer-engine.js:156,163,175,180`; `fx-rack-manager.js:531-540`). Native `lofi_amount` is floored at `0.12` when enabled. This is wow/flutter/lowpass coloration, not an impulse generator.
- Groove Player "Radio Static" is a real 6-second `fx_static_r` one-shot; `fx_vinyl_crackle` maps to it.
- Tonic drone, looper, and media are summed by the engine and are **not stopped by `Panic`**. They can sustain or color a noise that looks like FX.

### 5.4 Audio-symptom protocol

1. First record owner-supplied pitch/polyphony and cross-output observations. Here, lower keys and 3 held keys are worse, 1–2 keys are clean, the owner says it is not FX, Xiaomi Pad 6 speakers are noisy, and a midrange Samsung speaker is clean. Do not ask for another FX check or patch inventory. Derive representative identities from source; defer full identity, metadata, FX-chip, runtime, and matrix capture unless this evidence is contradicted.
2. Instrument control-plane boundaries only: JS note/patch payload construction, Android note command, FFI parse, engine layer/sample/voice counts, and FX command sequence. Never per-sample logging or allocation in callbacks.
3. Ranked hypotheses after the 2026-12-01 owner evidence: Pad 6 low-frequency/transducer interaction, with combi bass-layer ranges and low-root EP energy as source contributors → stale native FX config/DSP state → patch/FX ordering or silent sync failure → FX memory key collision → metadata LoFi / Radio Static → non-FX continuous source. Continuous no-keys-held sources stay lower priority unless later confirmed.
4. The Android Oboe stream uses the system-default route and does not currently expose route identity/type to SoundGig. An opt-in Android Speaker Relief is only a proposal; get owner approval before any DSP change. Do not alter gain, limiter, or soft-clip, and preserve clean external-speaker behavior.

### 5.5 Note-path facts for the N-1 pitch pattern

- Packaged Android note input reaches `soundgig_note_on` through the JS native bridge and JNI; `Engine::trigger_note_on()` starts one voice per enabled, in-range layer (`engine.rs:1178-1241`). Web-Audio combi chord headroom is bypassed on this path (`multi-layer-engine.js:5545-5553`, `:5653-5658`).
- Native combi layers can include an octave-down bass/sub voice capped at `keyHigh = 60` (`rust-native-bridge.js:389-434`; `ffi/lib.rs:838`), giving low keys one more voice than high keys. Source-bank metrics show more low-key transient content and lower high-key RMS in the DeepRoads/Stage EP family; see investigation §2.9. These are source facts, not device proof.
- Linear resampling is selected above 16 audible voices **or** at near-unity `phase_inc`; 44.1 kHz banks on a 48 kHz device take the linear path even at one voice (`voice.rs:536-539`). It is not a 3-key-only switch.
- The native poly headroom reference is 4 voices for single-layer patches and 8 for multi-layer patches (`engine.rs:771-790`). A 4-layer combi at 1/2/3 keys produces 4/8/12 voices, so the third key crosses the multi-layer reference. Limiter/soft-clip behavior is out of scope.
- The owner reports the same low/multi-key content as clean on a midrange Samsung speaker but grainy on Xiaomi Pad 6 speakers. Treat this as output/transducer evidence, not proof of a universal DSP defect. Current Oboe stream setup selects the system default without exposing the route identity; a route-specific safeguard is not implemented.

---

## 6. Licensing, security, and assets

- Offline **provider-issued licenses** with strict signature verification; malformed or tampered vaults degrade to Free and never mint a fresh trial. Expiry and clock-rollback are enforced. Windows uses a DPAPI vault; Android uses an opaque native machine code derived from device ID (raw platform ID is never returned).
- Media access is a strict **per-file canonical-path grant registry** (256 MiB cap), revoked on delete/rename/device switch/symlink escape.
- CSP/XSS, bridge allow-list, and version consistency are enforced by Vitest suites (`tests/security-csp-xss.test.js`, `tests/docs-and-version-consistency.test.js`, `tests/pf1-hud-perf.test.js`).
- `.sgig` banks are strictly validated: mismatched headers and tampered offsets are rejected. Triton DB resolution has **zero arbitrary fallback** — unmatched programs/layers must remain unmatched.
- Generated/packed assets (`assets/banks/*.sgig`, Android extracted assets, `jniLibs`, build caches, `*.apk`, `*.exe`, `*.7z`, keystores) are gitignored. They are reproducible, not source of truth.

---

## 7. Verification gates — exact commands

From `docs/runbook.md` (CI parity) and `build-windows.ps1`. Run from repository root, in this order.

```powershell
# Frontend first: Tauri generate_context! needs studio/dist to exist
cd studio
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm audit --audit-level=high
cd ..

cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --jobs 2
cargo test --locked -p soundgig-host --all-features --jobs 2
git diff --check
```

Additional gates when relevant:

```powershell
cargo test --locked -p soundgig-core --test rt_alloc_audit
cargo test --locked -p soundgig-host --all-features --test rt_midi_hotplug_audit
cd studio; npx vitest run tests/security-csp-xss.test.js tests/docs-and-version-consistency.test.js tests/pf1-hud-perf.test.js; cd ..
cargo build --release --locked -p soundgig-ffi --target aarch64-linux-android   # NDK 27.0.12077973
.\android\gradlew.bat -p android lint test --no-daemon
powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
```

**Evidence limits — do not overclaim:**

- `docs/rt-audit.md`: allocator assertions cover listed sequences in instrumented tests; they do not measure physical WASAPI/Oboe callbacks or every production path.
- `docs/perf-baseline.md`: `pf1-hud-perf` is a fixture invariant, not a live five-minute measurement; timing values in `perf_and_samplerate.rs` are run-specific test budgets/output, not stable cross-platform baselines. Windows, Android phone/tablet, and browser have not been benchmarked together.
- `docs/audio-path-matrix.md`: source evidence, not a hardware or latency test.

Clean-clone reproduction procedure is in `docs/runbook.md` §3 (`git archive HEAD` → fresh `npm ci` + Rust gates with a separate target dir). Use it before release or when a build depends on local state.

---

## 8. Release protocol

1. Update all six version sources together; run the version-consistency test.
2. **Output folders & naming (owner rule):**
   - Local signed test APK → `dist-apk-test\SoundGig-Studio-vX.Y.Z-<context>-test.apk` (load `untracked\.env` silently and verify release cert `ffe74061…`; never hand over a debug-signed APK). **Default to the Thin Installer (`.\gradlew.bat assembleRelease -PthinApk=true`, ~18–19 MB, ~45s) — NEVER build a full `.sgig`-bundled (~2 GB) Android APK unless the owner explicitly asks for an offline bundled APK.**
   - Local Windows test installer / `.exe` / portable → `dist-windows-test\SoundGig-Studio-vX.Y.Z-<context>-test-setup.exe` / `-portable.7z`.
   - Full release ("build all installers and release all") → `dist-release\` containing `RELEASE_NOTES-vX.Y.Z.md`, `SHA256SUMS-vX.Y.Z.txt`, `SoundGig-Studio-vX.Y.Z-android-arm64.apk`, `SoundGig-Studio-vX.Y.Z-win64-portable.7z`, and `SoundGig-Studio-vX.Y.Z-win64-setup.exe`. If the version was bumped, delete old-version files in `dist-release\` and retain only the current version; if not bumped, replace all files in `dist-release\`.
3. `powershell -ExecutionPolicy Bypass -File .\build-windows.ps1` — full preflight, Vite, Tauri NSIS, portable staging.
4. Package portable archive `< 2 GiB`; copy/rename NSIS installer; generate `SHA256SUMS-vX.Y.Z.txt`; verify every asset size and re-hash.
5. Publish deliberately. Pushing a `v*` tag triggers `release-windows.yml` (including an Android companion job) as a packaging/verification gate only. Runners have no real `.sgig` corpus, so its `publish-github-release` job is opt-in (manual `workflow_dispatch` on a `v*` tag with `inputs.publish_release == true`) and never overwrites an existing release. Upload only the owner-approved artifacts manually (for `v2.9.1`: Windows setup `.exe`, Windows portable `.7z`, signed Android arm64 `.apk`, `SHA256SUMS-v2.9.1.txt`, `RELEASE_NOTES-v2.9.1.md`).
6. Rollback: quarantine/pre-release the bad release, verify the last good tag, `git revert` on `main` (never force-push or rewrite tags), re-run all gates, cut a forward patch tag. See `docs/runbook.md` §5.
7. Post-release cleanup: remove only generated/ignored bloat — `target/`, `android/app/build/`, duplicate APKs, stale `dist-windows/` stages. Preserve `untracked/`, archived docs, and verified local test APKs in `dist-apk-test/`.

---

## 9. Local-only `untracked/` workspace

Gitignored. Never commit, never delete, never rely on it for clean-clone builds.

| Path | Purpose |
|---|---|
| `.env` | Private signing credentials read by build scripts. Never print values. |
| `INDEX.md` | Index of local documents. |
| `docs/261130_Android_FX_Static_Noise_Investigation.md` | Focused N-1 crackle investigation plus catalog metadata sweep and Pad 6 cross-device evidence; remains evidence-gated. |
| `docs/security/`, `docs/adr/003-provider-issued-entitlement.md` | Private security, licensing, threat-model, and device-signoff notes. |
| `license-issuer/`, `START-LICENSE-ISSUER.cmd` | Local licensing tool and launcher. |
| `audit-secrets.ps1`, `verify-clean-clone.ps1` | Local verification helpers. |

If `untracked/` is missing, use this guide plus committed docs and say so; do not recreate private state.

---

## 10. Working protocol — inherited habits

1. **Orient before editing.** Read this guide, the auto-loaded entry file (`AGENTS.md`), the relevant skills (`.opencode/skills/`), and relevant docs, then check `git status` and version sources.
2. **Evidence before code.** For audio symptoms, reproduce and capture state first; instrument control-plane boundaries, not the render path.
3. **Classify the change.** RT/DSP/FFI, control-plane/state sync, UI/accessibility, or docs/release — apply that class's rules.
4. **Small, single-concern changes.** One PR per issue; regression test with every bug fix; name the test in the PR; preserve behavior unless asked.
5. **Verify with exact gates and report exact commands/results.** Never claim success from a subset.
6. **Respect hard guardrails.** No gain/3.4, limiter, soft-clip, RT allocation/locks/logging, secrets, private local state, or unrequested publishing.
7. **Tool discipline.** Prefer dedicated tools over shell; parallelize independent reads; background long builds and wait for completion instead of polling; verify after every action.
8. **Honest communication.** Flag blocked work, state assumptions, ask when ambiguous, and never claim completion before verification.

### End-to-end workflow

This is the order of operations behind those habits; `AGENTS.md` mirrors it.

1. **Orient** — read this guide, the auto-loaded entry file, the controlling plan when present, and the docs for the touched area; check `git status` and the six version sources.
2. **Classify and confirm rules** — decide RT/DSP/FFI vs control-plane vs UI/accessibility vs docs/release; restate the hard rules that apply before writing code.
3. **Plan the smallest correct change** — bug fixes start from a reproduction and a regression test; audio symptoms start from the owner's pitch/polyphony pattern plus source/control-plane evidence, with the full A/B matrix only if that pattern is ambiguous.
4. **Implement** — one concern only; add or update the regression test alongside the fix; keep `untracked/` and secrets out of the change.
5. **Verify** — run the applicable gates exactly; use `build-windows.ps1` when release-relevant and clean-clone reproduction when local state could be hiding a problem.
6. **Report** — state what changed, why, the evidence, remaining risks, and the exact tests run with results.
7. **Close the loop** — if project facts changed, update this guide, the controlling plan, and the local `untracked/INDEX.md` in the same effort; the knowledge base must never go stale.

---

## 11. Code-level details and gotchas

Facts below were verified directly in source. Line numbers are approximate anchors, not contracts.

### Android bridge contract (`MainActivity.kt`)

- WebView content is trusted only from `https://appassets.androidplatform.net/assets/studio/`; `..`, `\`, NUL, and percent-encoded traversal (`%2e`, `%2f`, `%5c`, `%00`) in URLs are rejected.
- Every bridge call must pass: trusted origin **and** bridge active **and** command in `ALLOWED_COMMANDS` (51 commands) **and** args size cap.
- Payload caps: patch JSON `262_144` chars, bridge args `+1_024`, FX JSON `65_536`, instrument name `128`. `clampFinite()` mirrors the Rust `finite_clamp` rule (non-finite → fallback).
- Patch loads run on a single-thread `ioExec` with latest-wins coalescing (`pendingPatchJson`); FX sync is a separate direct JNI path. Both return structured `{"ok":true}` / `{"ok":false,"error":"..."}` JSON, reject stale/duplicate monotonic `seq`, and check `velLow > 1` via `hasLayerSplitBounds(...)`. Async `ioExec` patch-load failures after forced bank re-extract retry are surfaced once via `sg_telemetry`'s `patchLoadError` field to `rustBridge.onError`.
- Entitlement features gate patch capabilities: `Combi4Timbre` for >1 layer, `SplitZones` for split bounds (`keyLow > 0 || keyHigh < 127 || velLow > 1 || velHigh < 127`), `CustomBankImport` for custom instruments.
- **Parity status:** `sg_set_performance`, `sg_set_arp`, `sg_recorder_toggle`, `sg_share_recording`, `sg_set_orientation_mode`, `sg_soundbank_status`, and `sg_download_soundbank_pack` are allow-listed on Android alongside monotonic `seq` stale-update rejection on `sg_sync_patch` / `sg_sync_fx`. Eight additional allow-listed Android commands expose the local Wi-Fi sync control plane; they do not alter audio state.

### JS↔native command surface (`studio/src/audio/rust-native-bridge.js`)

- `ALLOWED_NATIVE_COMMANDS` gates every `_invoke()`; unknown commands are blocked with a console warning and return `null`. Bridge exceptions are swallowed — callers cannot assume success.
- `sg_sync_patch` (≈ line 549) sends patch name + layers only; `sg_sync_fx` (≈ line 734) is separate; devices/telemetry use `sg_list_devices`, `sg_set_audio_device`, `sg_set_midi_device`, `sg_telemetry`.

### CI shape (`.github/workflows/ci.yml`)

- Triggers: push to `main` and all pull requests.
- Jobs: Studio Biome lint + `tsc --noEmit` typecheck + Vitest + Vite build (Node 22); Rust fmt/clippy/tests for `soundgig-core`, `soundgig-ffi`, `soundgig-packer` on Ubuntu; a security job (npm audit high, RustSec audit, `Cargo.lock` must be tracked, forbids keystores/`untracked/` in the git index and private-key text outside `SECURITY.md`/the workflow itself); and a Windows full-workspace job that builds `studio` first, then fmt/clippy/tests.
- `release-windows.yml` triggers on `v*` tags and `workflow_dispatch`; it always runs a companion Android APK job, so tagging runs Android CI even for a Windows-only release. `nightly.yml` exists for scheduled heavy runs.

### Studio test inventory (`studio/tests/`, 47 files)

| Group | Tests |
|---|---|
| FX / patch state | `fx-rack-snapshot`, `fx-preset-switch-cleanup`, `fx-patch-memory`, `fx-patch-memory-ui`, `patch-and-combi-quality`, `patch-fx-sync-contract` |
| Regression fixes | `demo-visual-timer-cleanup`, `master-volume`, `looper-sustain-and-replay`, `arpeggiator` |
| Engines & MIDI | `media-player-engine`, `groove-sfx-native`, `rust-native-bridge`, `midi-smart-learn` |
| UI / workflow / maintainability | `b3-hud-workflow`, `b4-visual-design`, `b5-maintainability-char` |
| Security / licensing | `security-csp-xss`, `licensing-security` |
| Docs / consistency / structure | `docs-and-version-consistency`, `version`, `branding-migration`, `no-orphaned-modules` |
| Accessibility / performance | `a11y-shortcuts-dedup`, `pf1-hud-perf` |

### Crate module map

- `soundgig-core/src`: `engine.rs`, `voice.rs`, `dsp.rs`, `sgig.rs`, `arpeggiator.rs`, `looper.rs`, `tonic_drone.rs`, `performance.rs`, `recorder.rs`, `lib.rs`.
- `soundgig-host/src`: `audio_io.rs`, `midi_io.rs`, `bank_cache.rs`, `media_decode.rs`, `triton_db.rs`, `settings.rs`, `licensing.rs`, `lib.rs`.
- `soundgig-tauri/src`: `main.rs`, `licensing.rs`. `soundgig-desktop/src`: `main.rs`, `chord_banks.rs`, `demo_db.rs`, `presets.rs`, `ui_fx.rs`, `ui_grooves_demo.rs`, `ui_media.rs`, `ui_performance.rs`, `ui_touchview.rs`, `ui_widgets.rs`. `soundgig-packer/src`: `main.rs`.

---

## 12. Quick file reference

| Need | File |
|---|---|
| Canonical guide | `docs/LLM_PROJECT_GUIDE.md` (this file) |
| Always-on rules | `AGENTS.md` |
| Implementation workflow | `.opencode/skills/soundgig-implementation/SKILL.md` |
| Audio evidence template | `.opencode/skills/soundgig-implementation/references/audio-symptom-evidence.md` |
| UI module boundaries | `docs/ui-module-boundaries.md` |
| Studio UI & Touch Invariants | `.opencode/skills/soundgig-studio-ui/SKILL.md` |
| Installer / release workflow | `.opencode/skills/soundgig-implementation/references/installers-and-release-workflow.md` |
| Static-noise investigation (local) | `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` |
| Architecture / signal flow | `docs/architecture.md`, `docs/audio-path-matrix.md` |
| FFI invariants | `docs/ffi-invariants.md` |
| Gates / release / rollback | `docs/runbook.md` |
| RT allocation scope | `docs/rt-audit.md` |
| Performance evidence limits | `docs/perf-baseline.md` |
| Accessibility evidence | `docs/accessibility-audit.md` |
| Decision records | `docs/adr/` |

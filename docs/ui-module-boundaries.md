# SoundGig Studio — UI Module Boundaries & Host Gain-Cap Parity

> Reference for Batch B5 (`M-5`, `M-6`). Documents frontend component ownership, native-bridge boundaries, CSS partial structure, test locations, and the cross-host `3.4` master-gain contract so future edits stay predictable and drift-free.

## 1. Frontend UI Module Ownership (`M-5`)

| Module | Owns | Must NOT own | Primary tests |
|---|---|---|---|
| `studio/src/components/gig-hud.js` | Top HUD bar shell, active sound/rig sync, Stage Tools drawer toggle, master volume wiring, transport/REC/ARP/MIDI/latency pills, VU monitor | Static preset/soundbank catalogs (lives in `hud/hud-preset-catalog.js`), DSP math, direct audio synthesis | `studio/tests/b3-hud-workflow.test.js`, `studio/tests/b5-maintainability-char.test.js`, `studio/tests/pf1-hud-perf.test.js`, `studio/tests/a11y-shortcuts-dedup.test.js` |
| `studio/src/components/hud/hud-preset-catalog.js` | Performance preset dropdown groups (`getPerformancePresetGroups`), sorted layer soundbanks (`getLayerSoundbanks`), grouped layer selector data (`getLayerSoundbankGroups`) | DOM queries, event listeners, bridge calls | `studio/tests/b5-maintainability-char.test.js`, `studio/tests/no-orphaned-modules.test.js` |
| `studio/src/components/multi-layer-ui.js` | Stage & Edit multi-layer mixer rendering, scene snapshot save/recall UI, macro slider bindings, drone controls, combi filter grid | Pure formatting/classification helpers (lives in `multilayer/multilayer-helpers.js`), voice allocation or DSP gain math | `studio/tests/b5-maintainability-char.test.js`, `studio/tests/security-csp-xss.test.js` |
| `studio/src/components/multilayer/multilayer-helpers.js` | Pure formatting (`gainToDb`, `gainToPct`, `macroToPct`, `midiName`), FX/pad option HTML builders (`fxOptionsHTML`, `padQuickOptionsHTML`), `isPadTimbre`, `captureLayerScene` | Mutable DOM state, audio engine calls | `studio/tests/b5-maintainability-char.test.js` |
| `studio/src/components/triton-workstation-ui.js` | MAIN bank/program TouchView grid, LCD display, Patch Search Sheet (`#triton-search-sheet`), Combi icon badges, IFX/MFX quick controls | Global HUD bar state, keyboard touch engine | `studio/tests/b3-hud-workflow.test.js`, `studio/tests/fx-preset-switch-cleanup.test.js` |
| `studio/src/components/virtual-keyboard.js` | Multi-touch keybed (`#piano-keys-track`), geometry cache, velocity shaping, scale lock, smart chord voicing, X/Y & Side Wheels bay toggles | Audio DSP rendering, HUD drawer state | `studio/tests/b3-hud-workflow.test.js`, `studio/tests/demo-visual-timer-cleanup.test.js` |
| `studio/src/components/xy-pad-ui.js` | Kaoss X/Y touch surface (`#xy-surface`), normalized X/Y filter & space modulation, isolated touch/pointer capture | Piano key dispatch | `studio/tests/b4-visual-design.test.js` |
| `studio/src/utils/icons.js` | Shared stroke SVG icon library (`sgIcon`, `setSvgIconIfChanged`) used across all HUD/workspace views | Inline business logic or state | `studio/tests/b4-visual-design.test.js`, `studio/tests/no-orphaned-modules.test.js` |
| `studio/src/audio/multilayer/timbre-registry.js` | Unified `COMBI_TIMBRES` catalog, `getTimbreDisplayName`, and `user_*` bank registry (`getUserBanks`, `registerUserBank`, `unregisterUserBank`), re-exported via `studio/src/audio/multi-layer-engine.js` | Runtime voice allocation, `MultiLayerEngine` state, DOM queries | `studio/tests/b5-maintainability-char.test.js`, `studio/tests/my-user-bank.test.js`, `studio/tests/user-sound-import.test.js`, `studio/tests/no-orphaned-modules.test.js` |
| `studio/src/audio/multilayer/combi-presets.js` | Assembled `COMBI_PRESETS` (from ordered slices `combi-presets-signature.js`, `combi-presets-jazz-retro.js`, `combi-presets-stage-icons.js`) and `DEFAULT_COMBI_FX_PRESETS`, re-exported via `studio/src/audio/multi-layer-engine.js` | Runtime audio engine calls, gain mapping, DOM queries | `studio/tests/b5-maintainability-char.test.js`, `studio/tests/patch-and-combi-quality.test.js`, `studio/tests/no-orphaned-modules.test.js` |
| `studio/src/audio/pcm/pcm-catalog-trims.js` | Pure `INST_ALIASES`, `INST_TRIM_GAINS`, `CALIBRATED_SGIG_TRIMS`, `getInstrumentTrimGain`, `noteNameToMidi`, and `LAYER_FX_OPTIONS`, re-exported via `studio/src/audio/native-pcm-engine.js` | `NativePcmEngine` buffer decoding, voice lifecycle, DOM queries | `studio/tests/b5-maintainability-char.test.js`, `studio/tests/patch-and-combi-quality.test.js`, `studio/tests/no-orphaned-modules.test.js` |
| `studio/src/audio/pcm/layer-insert-processor.js` | Standalone `LayerInsertProcessor` class and lazy insert grid helpers (`LAZY_INSERT_RAW`, `createLazyInsertGrid`, `createLazySplitZone`), re-exported via `studio/src/audio/native-pcm-engine.js` | Sample bank loading, eviction budgets, DOM queries | `studio/tests/b5-maintainability-char.test.js`, `studio/tests/looper-sustain-and-replay.test.js`, `studio/tests/no-orphaned-modules.test.js` |

## 2. Native Bridge vs. Browser Fallback Rules

- **Single bridge gateway:** `studio/src/audio/rust-native-bridge.js` (`rustBridge`) is the sole transport layer talking to Tauri (`window.__TAURI_INTERNALS__`) on Windows and `window.__SOUNDGIG_ANDROID__` on Android. (`withGlobalTauri` is disabled; `window.__TAURI__` is forbidden and enforced by `studio/tests/security-csp-xss.test.js`.)
- **Audio engines own fallback parity:** `studio/src/audio/audio-core.js`, `studio/src/audio/multi-layer-engine.js`, `studio/src/audio/synth-engine.js`, and `studio/src/audio/sample-groove-player.js` route to `rustBridge` when native audio is active and fall back to Web Audio in browser-only sessions.
- **UI components should not invoke raw Tauri/Android globals directly:** UI modules trigger actions through the audio engines, `registrationManager`, `masterRecorder`, or `rustBridge` helper methods.
- **Module graph invariant:** Every JS file under `studio/src/` must remain reachable from `studio/src/app.js` or `studio/src/shims/desktop-stubs.js` (enforced by `studio/tests/no-orphaned-modules.test.js`).

## 3. Workstation CSS Partial Architecture (`M-4`)

`studio/src/css/workstation.css` is an ordered `@import` entry stylesheet preserving exact cascade order across eight responsibility partials:

1. `workstation-hud.css` — Stage shell, Pro Gig HUD bar, Stage Tools shelf, volume, status cluster
2. `workstation-popovers.css` — Latency analysis popover, MIDI Out & Sync widget, performance settings
3. `workstation-responsive-chords.css` — Multi-device breakpoints, quick patch strip, VU meter, Chord Station, Looper
4. `workstation-modals.css` — License modal and tier cards
5. `workstation-views.css` — Workspace view mode toggles, mobile keyboard hide rules, coarse-pointer touch targets
6. `workstation-grooves.css` — Groove Station, SFX soundboard, registration/recorder/visualizer chrome
7. `workstation-demo-theory.css` — Piano Tutor, Demo Station, Music Theory crash course
8. `workstation-system.css` — Custom modal system, Android WebView GPU overrides, `prefers-reduced-motion`, Performance Logger console

`studio/src/css/triton.css` is likewise an ordered `@import` entry stylesheet preserving exact cascade order across seven responsibility partials:

1. `triton-touchview.css` — Triton chassis, sub-tab nav, Patch Search Sheet, 8-Bank toolbar, TouchView program grid, Favorites reordering bar
2. `triton-combi-split.css` — 4-Timbre Multi-Layer Combi Mixer Rack, Split Keyboard Console, hardware hierarchy
3. `triton-edit-rack.css` — Stage EDIT 4-layer responsive rack, per-layer pan/key/vel controls, 4-layer strips rack, quick drone toggle, searchable timbre combobox
4. `triton-ifx-mobile.css` — Triton IFX/MFX routing matrix, Easy Edit, ARP sub-tabs, mobile/small-screen responsiveness
5. `triton-timbre-perform.css` — Touch-friendly timbre picker trigger & popup search modal, compact PERFORM mode & macro strip
6. `triton-stage-console.css` — Stage Live Console, playable channel strips, hardware fader deck & LED meter, Android tablet/phone stage fader layout, song section rundown controller
7. `triton-dsp-responsive.css` — Channel DSP modals (EQ & Compressor), 3-step typography scale, phone landscape responsive rules, professional browse controls & patch buttons

Design tokens live in `studio/src/css/theme.css` (Dark Studio + Sunlight Light `[data-theme="light"]`), standardized button/pill/label scale and de-glow rules (plus Android coarse-pointer touch targets) live in `studio/src/css/studio-controls.css`, and light-mode overrides live in `studio/src/css/light-app.css`.

## 4. Cross-Host Master Gain-Cap Parity Contract (`M-6`)

The shared `3.4` master-gain ceiling is a hard contract across every host and must never be changed casually or allowed to drift on a single platform:

| Layer / Host | File | Constant / Clamp |
|---|---|---|
| Rust DSP core (canonical) | `crates/soundgig-core/src/dsp.rs` | `pub const MAX_MASTER_GAIN: f32 = 3.4;` (re-exported in `crates/soundgig-core/src/lib.rs`) |
| Rust C-ABI / FFI | `crates/soundgig-ffi/src/lib.rs` | `finite_clamp(gain, 0.0, MAX_MASTER_GAIN, 2.85056)` and config clamp `0.0..=MAX_MASTER_GAIN` |
| Windows Tauri host | `crates/soundgig-tauri/src/main.rs` | `finite_clamp(gain, 0.0, MAX_MASTER_GAIN, 2.85056)` via `clamp_master_gain` |
| Desktop native host | `crates/soundgig-desktop/src/main.rs` | `gain.clamp(0.0, MAX_MASTER_GAIN)` |
| Android JNI bridge | `android/app/src/main/java/com/soundgig/app/MainActivity.kt` | `clampFinite(args.optDouble("gain", 2.85056).toFloat(), 0f, NativeAudio.MAX_MASTER_GAIN, 2.85056f)` (`MAX_MASTER_GAIN = 3.4f`) |
| Studio JS frontend | `studio/src/audio/master-volume.js` | `export const MASTER_GAIN_MAX = 3.4;` (`masterGainFromNorm`, `masterGainFromPercent`, verified by `studio/tests/master-volume.test.js`) |

**Guardrails (do not violate without explicit owner approval):**
- Never change gain mapping, the `3.4` ceiling, limiter/soft-clip behavior, or real-time audio/MIDI callbacks (`Engine::render`, Oboe `onAudioReady`, WASAPI callback).
- Any future adjustment to master gain must update all six rows above together and pass `studio/tests/master-volume.test.js` plus Rust workspace tests.

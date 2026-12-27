# SoundGig Studio — READ FIRST (all agents)

Before any implementation, bug fix, refactor, investigation, or release work, read `docs/LLM_PROJECT_GUIDE.md` in full. It is the canonical knowledge base of everything learned on this app: architecture, audio-path facts, hard-won invariants, known failure modes, verification gates, release rules, and working protocol. This file is only the auto-loaded pointer plus the non-negotiable rules; the guide is the reference.

In OpenCode, load `skill(id: "soundgig-implementation")` for general/audio/release work and `skill(id: "soundgig-studio-ui")` for Studio UI, HUD, CSS, icon, or touch-keyboard work. In other tools, read `.opencode/skills/soundgig-implementation/SKILL.md` and `.opencode/skills/soundgig-studio-ui/SKILL.md` directly after the guide.

## Current direction — source of truth

- **Canonical orientation:** `docs/LLM_PROJECT_GUIDE.md`, this file, `docs/ui-module-boundaries.md`, and `.opencode/skills/` are the primary sources of truth.
- **Active code & release baseline:** release target **v2.9.3** (Android `versionCode = 20903`, Build `26`, `2026-12-27`); builds on `v2.9.2` with Portrait Player mode (auto-rotating `PLAYER` tab with locked-viewport scrolling, docked mini-player, decluttered portrait HUD, lazy IndexedDB track restore, idle chunk prefetch), Patch & FX Sync Contract hardening, non-destructive `PANIC` (flushes notes/bleed tails while preserving synced patch FX), FX Rack UI sync fix, factory auto-delay removal, Active Sound loading pulse, FX touch-knob double-tap reset & fine-tune, Android Bluetooth latency hint, Recent Sounds strip, and Android percent-encoded origin hardening. Earlier `v2.9.2` added Android Oboe `mCacheMutex` lock separation (eliminating patch/FX/volume `memset 0` dropouts), 1-in-16 callback timing sampling, click-free core DSP smoothers (`master_gain`, per-sample `poly_scale` & Kaoss cutoff, continuous Drive ramp, Rotary & Master EQ transitions, fractional smoothed `delay_ms`, stale FX buffer clearing on bypass), boot & patch-switch Per-Patch FX Auto-Recall (`fx-patch-memory-runtime.js`), live per-patch FX auto-persistence (`workingSnapshot`/`selectedEntryId`) and unified `MAIN`/`RIG`/`SETLIST`/`HUD` FX keys (`synthPatchId` hijack fix, `synthEngine.setPatch` boolean return, `#fx-preset-browser` overwrite & `StudioEqLimiter` bypass fixes), `queueFxSync`/`syncFxNow` microtask dedupe, the `AUTO SUS` re-pedal stability fix, and the Groove SFX Soundboard overhaul (removed `GENUINE SAX` & `HUMAN VOX` tabs, default `DRUM KITS`, 6 real 48 kHz Concert Crowd recordings, 14 studio 48 kHz DJ & Sci-Fi `.sgig` replacements). Earlier `v2.9.1` added Smart Auto-Re-Pedal Sustain (`OFF` → `AUTO SUS` → `HOLD SUS`), licensing/security hardening (trial fallback fix, Windows/Android `CustomBankImport` gating, FFI `bank_id` validation, canonical media-grant reads), Oboe C++/JNI synchronization, core DSP `finite_clamp`/denormal/arp/non-finite `soft_limit` hardening, and bridge/doc fixes. Earlier `v2.8.1`→`v2.9.0` added User `.sf2`/`.wav` import, `MY USER` bank, dynamic `4 → 8` combi layers with `L1–L4 | L5–L8` paging, Per-Layer `MIX / ADV` modal, RT-safe per-layer HPF/3-band EQ/FX send/expression & mod wheel CC, Looper Mini-DAW quantize/piano-roll/scenes, Live Band split-mono click/cue routing, mix-sculpted 80s/Pop/Funk combis, tablet/phone UI makeover, and compact/swipeable 8-bank bar. Root `LICENSE` (source-available, all rights reserved) and `NOTICE.md` (audio asset boundaries & trademark disclaimer) are committed. All future changes require new PRs; do not push commits to merged PRs.
- **Open issue `N-1` (evidence-gated):** patch-specific "old speaker static / crackle" is reported on Android. Owner evidence: some combis and the DeepRoads / R&B EP / Stage EP family; audible only while notes are held; lower keys and 3 held keys are worse, 1–2 keys are clean, and the owner says it is not FX. The same low/multi-key content is noisy on Xiaomi Pad 6 speakers but clean on a midrange Samsung speaker, favoring a Pad 6 output/transducer interaction. Source notes are in `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` §§2.7–2.14. Current Oboe output uses the Android system default and exposes no route identity/type to SoundGig. An opt-in Android Speaker Relief is proposal-only; no audio change is authorized without explicit approval. Do not request patch inventories, a new APK, or repeated FX checks. Any fix must preserve clean external-speaker output.
- **Optional future follow-ups (not active unless owner asks):** verified public audio-asset attributions in `NOTICE.md`. (Android `REC` / `sg_recorder_toggle`, `sg_share_recording`, `sg_set_performance`, `sg_set_arp`, and `sg_set_orientation_mode` are now wired in `MainActivity.kt` with 38 allow-listed commands and 47 `soundgig-ffi` symbols; manual NVDA/TalkBack packaged-build verification in `docs/accessibility-audit.md` was cancelled by owner decision.)
- If `untracked/` is missing (fresh clone), follow the skills and committed docs below. Never recreate or commit private local state.

## Hard rules — never violate without explicit owner approval

1. Do not change gain mapping or the shared "3.4 gain" contract.
2. Do not change limiter or soft-clip behavior.
3. Do not add allocation, blocking locks, or logging to the real-time audio/MIDI callback path (`soundgig-core::Engine::render`, Oboe `onAudioReady`, WASAPI callback). Keep Rust `Engine::render` and MIDI callbacks lock-free and zero-allocation (Oboe's C++ `onAudioReady` wrapper uses non-blocking `std::try_to_lock` on `mEngineLock` and zeroes on contention); preserve deferred-drop reclamation.
4. Do not print, commit, or upload signing material. `untracked/.env` and keystore values are private.
5. Do not bump versions or publish release assets unless explicitly requested.
6. Local packaging output folders: signed test APKs go in `dist-apk-test\SoundGig-Studio-vX.Y.Z-<context>-test.apk` (with `untracked\.env` loaded silently and release cert verified), Windows test installers/exes go in `dist-windows-test\`, and full releases go in `dist-release\` (`RELEASE_NOTES-vX.Y.Z.md`, `SHA256SUMS-vX.Y.Z.txt`, `SoundGig-Studio-vX.Y.Z-android-arm64.apk`, `SoundGig-Studio-vX.Y.Z-win64-portable.7z`, `SoundGig-Studio-vX.Y.Z-win64-setup.exe`; delete old versions on bump, replace all when same version).
7. Treat `untracked/` as local-only: read it for direction, never delete it, never make clean-clone builds depend on it.
8. No unrelated cleanup, refactors, or scope creep in an implementation PR. Do not add follow-up commits to merged PRs; use a new PR.
9. **Layout stability (zero HUD/control shifting):** Every dynamic text readout inside a live HUD bar or toolbar (e.g., live chord readout, BPM, memory, latency, counters, status pills) MUST have a fixed width (`width`, `min-width`, `max-width`, `flex: 0 0 <w>`, `overflow: hidden`, `text-overflow: ellipsis`, `white-space: nowrap`, `font-variant-numeric: tabular-nums`) so changing text NEVER shifts neighboring controls. Hidden/closed modals MUST set `visibility: hidden` and disable descendant pointer events (`:not(.open) * { pointer-events: none !important; }`) so no child `pointer-events: auto` rule can bleed clicks onto the UI underneath. Always inspect CSS layout impact on compact/tablet widths before shipping UI edits.
10. **Patch & FX Sync Contract (critical live-stage invariant — read before touching patch, FX, Rig, Split, Setlist, User Bank, Tauri IPC, Android JNI, or Oboe code):**
    - `EngineCommand::SetFx` is the **sole owner** of live `patch.fx` and `master_gain` on the native audio path. Both Windows Tauri `sg_sync_patch` / `apply_current_patch` / `EngineSnapshot::restore` and Android FFI `soundgig_sync_studio_patch` MUST use `EngineHandle::swap_patch_preserve_fx(...)` (`EngineCommand::SwapPatchPreserveFx`) so async/concurrent patch swaps never revert live FX or master volume.
    - FFI lock order is strictly `master_gain -> fx`, held across `sg.handle.set_fx(...)` (and in `oboe_engine.cpp`: `mMutex -> mEngineLock -> mCacheMutex`, never holding `mCacheMutex` across Rust FFI calls, and `onAudioReady` never touches `mMutex` or `mCacheMutex`).
    - Both Windows Tauri and Android Kotlin MUST enforce monotonic `seq` on `sg_sync_patch` and `sg_sync_fx` (accepting `None`/`0` only for legacy callers), return/log non-stale rejections (`stale_fx_seq`/`stale_patch_seq` are benign coalesced drops), and treat `vel_low <= 1` (`velLow: 1` is full MIDI NoteOn range) as non-split on Free-tier entitlement checks (`vel_low > 1`).
    - In `studio/src/audio/rust-native-bridge.js`, `syncFxNow` and `syncPatchNow` MUST increment their respective generation counter **and** clear `_fxQueued` / `_patchQueued` so same-tick follow-up edits are never dropped; the queued microtask must bail without clearing the flag when its captured generation is stale.
    - Synchronous patch/combi/rig switches MUST use `fxRack.applyPresetSync(...)` (not fire-and-forget async `applyPreset(...)`) so `setTimeout(0)` never flashes a dry rack during patch sync or FX memory recall.
    - Per-patch FX memory keys (`fx-patch-memory.js` + `fx-patch-memory-runtime.js`) MUST isolate `custom:`, `split:`, `triton:`, `va:`, `combi:`, `dual:`, `synth:`, and `inst:` modes, reconcile `triton.activeProg` on restored boot sessions, clear stale identity on user-bank loads, eagerly capture & flush pending live FX edits across fast (`<150ms`) patch switches without leaking to the next patch, and cancel pending edits on explicit `reset`/`save`/`update`/`recall`/`restore`.
    - Android Oboe `startLocked()` engine recreation MUST cache and replay `user_banks_dir` (before `sync_studio_patch`), `performance`, `arp`, `drone`, and `cue_routing`, and MUST only cache `mLastPatchJson` / `mLastFxJson` after FFI accepts them.
    - `multiLayerEngine.restoreSession()` MUST accept `4..=8` layers and preserve `isTritonVaMode` / `isDualLayerActive`.

## Where the truth lives

| Need | File |
|---|---|
| Architecture / signal flow | `docs/architecture.md`, `docs/audio-path-matrix.md` |
| UI module boundaries & gain parity | `docs/ui-module-boundaries.md` |
| FFI / C-ABI invariants | `docs/ffi-invariants.md` |
| Gates / release / rollback | `docs/runbook.md` |
| Real-time allocation scope | `docs/rt-audit.md` |
| Performance evidence | `docs/perf-baseline.md` |
| Version consistency | `studio/tests/docs-and-version-consistency.test.js` (six sources) |
| Local document index | `untracked/INDEX.md` |

Docs are source evidence, not claims. If a doc and code disagree, investigate before changing either.

## Minimum verification before calling an implementation done

From the repository root, in this order:

```powershell
cd studio; npm ci; npm run lint; npm run typecheck; npm test; npm run build; npm audit --audit-level=high; cd ..
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --jobs 2
cargo test --locked -p soundgig-host --all-features --jobs 2
git diff --check
```

Also run when relevant:

```powershell
cargo test --locked -p soundgig-core --test rt_alloc_audit
cargo test --locked -p soundgig-host --all-features --test rt_midi_hotplug_audit
cd studio; npx vitest run tests/security-csp-xss.test.js tests/docs-and-version-consistency.test.js tests/pf1-hud-perf.test.js; cd ..
cargo build --release --locked -p soundgig-ffi --target aarch64-linux-android
.\android\gradlew.bat -p android lint test --no-daemon
powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
```

Report the exact commands and results. "Tests passed" means the applicable gates above, not a local subset.

## Working protocol — inherited habits

Apply these habits on every task, including small fixes. They mirror section 10 of `docs/LLM_PROJECT_GUIDE.md`.

1. **Orient before editing.** Read `docs/LLM_PROJECT_GUIDE.md`, this file, the relevant skills (`.opencode/skills/`), and the relevant docs; then check `git status` and the six version sources before touching code.
2. **Evidence before code.** For audio symptoms, first record any owner-supplied pitch/polyphony pattern; the full patch/FX/device matrix is deferred unless that pattern is ambiguous. Instrument control-plane boundaries only — never add per-sample logging or allocation to the render path.
3. **Classify the change.** RT/DSP/FFI, control-plane/state sync, UI/accessibility, or docs/release — then apply that class's rules.
4. **Small, single-concern changes.** One concern per PR; add a regression test with every bug fix and name the test in the PR; preserve existing behavior unless explicitly asked; no unrelated cleanup or refactors.
5. **Verify with exact gates, then report them.** Run the applicable commands above and report exact commands and results. Never claim success from a subset or from memory.
6. **Respect hard guardrails.** No gain mapping / shared 3.4 gain, limiter, or soft-clip changes; no RT allocation, locks, or logging; no secrets printed, committed, or uploaded; `untracked/` stays local; no version bumps or asset publishing without explicit request.
7. **Tool discipline.** Prefer dedicated tools over shell; parallelize independent reads; background long builds and wait for completion instead of polling; verify after every action with a fresh read, status, or snapshot instead of assuming success.
8. **Honest communication.** Flag blocked work, state assumptions, ask when ambiguous, and never claim completion before verification.

## Workflow — end-to-end order of operations

Follow this sequence for every task; it mirrors the working protocol in `docs/LLM_PROJECT_GUIDE.md` §10.

1. **Orient.** Read `docs/LLM_PROJECT_GUIDE.md`, this file, the relevant skills, and the docs for the touched area. Check `git status` and the six version sources.
2. **Classify and confirm rules.** Decide RT/DSP/FFI vs control-plane vs UI/accessibility vs docs/release; restate the hard rules that apply before writing code.
3. **Plan the smallest correct change.** For bug fixes: identify the reproduction and the regression test first. For audio symptoms: use the owner's pitch/polyphony pattern plus source/control-plane evidence before proposing code; expand to the A/B matrix only if needed.
4. **Implement.** One concern only. Add or update the regression test alongside the fix. Keep `untracked/` and secrets out of the change.
5. **Verify.** Run the applicable gates above exactly; use `build-windows.ps1` when release-relevant and clean-clone reproduction when local state could be hiding a problem.
6. **Report.** PR description states what changed, why, the evidence, and remaining risks, and names the tests run with their results.
7. **Close the loop.** If project facts changed, update `docs/LLM_PROJECT_GUIDE.md`, `.opencode/skills/`, and `untracked/INDEX.md` in the same effort — the knowledge base must never go stale.

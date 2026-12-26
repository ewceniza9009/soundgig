---
name: SoundGig Implementation Contract
description: Use for ANY implementation, bug fix, refactor, release preparation, or audio investigation in the SoundGig Studio repository. Enforces the owner-confirmed direction, hard audio/release guardrails, verification gates, and evidence-first workflow.
---

# SoundGig Studio — implementation contract

Use this skill at the start of every implementation task in this repository, including small fixes. It is an implementation workflow layered on the canonical knowledge base `docs/LLM_PROJECT_GUIDE.md`, which must be read first. It complements the root `AGENTS.md`, which is always loaded into every session.

**Path convention:** every repository path below is relative to the repository root, not to this skill's directory. Paths written as `references/...` are relative to this skill's directory.

## 0. Orientation — do this before editing

1. Read `docs/LLM_PROJECT_GUIDE.md` in full. It is the single source of truth for accumulated project knowledge; this skill is only the implementation workflow, not a replacement for the guide.
2. Read `AGENTS.md` (auto-loaded). It carries the never-violate rules and the **v2.9.2** release target and active workspace baseline.
3. If the task touches Studio UI, HUD, CSS, SVG icons, or touch-keyboard / Kaoss X/Y behavior, also load `.opencode/skills/soundgig-studio-ui/SKILL.md` and `docs/ui-module-boundaries.md`.
4. If the task touches FX, noise, patches, or Android audio, read `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` (if present) and `references/audio-symptom-evidence.md`. If `untracked/` does not exist (fresh clone), use the committed docs in section 6 and state the limitation.
5. Confirm git state and target version from `Cargo.toml`, `studio/package.json`, `studio/src/version.js`, `crates/soundgig-tauri/tauri.conf.json`, `android/app/build.gradle.kts`, and `README.md`. Version drift is release-blocking and is checked by `studio/tests/docs-and-version-consistency.test.js`.

## 1. Classify the change, then apply its rules

| Class | Typical files | Rules |
|---|---|---|
| **RT / DSP / FFI** | `crates/soundgig-core/src/**`, `crates/soundgig-ffi/src/**`, `android/app/src/main/cpp/oboe_engine.cpp`, WASAPI callback | Zero heap allocation, zero locks, no logging on the audio/MIDI callback. Preserve SPSC rings, `finite_clamp` / `sanitize_fx`, `MAX_SUPPORTED_FRAMES = 16_384`, `MAX_LAYERS = 8`, deferred-drop reclamation, and the 47-symbol C-ABI. Run the RT/FFI gates in section 3. |
| **Control plane / state sync** | `studio/src/audio/rust-native-bridge.js`, `studio/src/audio/fx-rack-manager.js`, `studio/src/storage/fx-patch-memory*.js`, `android/.../MainActivity.kt`, `oboe_engine.cpp`, `crates/soundgig-tauri/src/**` | JS is the control plane; packaged audio is rendered natively. Enforce the **Patch & FX Sync Contract** (`AGENTS.md` #10, `docs/LLM_PROJECT_GUIDE.md` §5.1): use `swap_patch_preserve_fx`, FFI lock order `master_gain -> fx` held across `set_fx`, Oboe `mMutex -> mEngineLock -> mCacheMutex` with full state replay (`user_banks_dir` before patch), monotonic `seq` on both Windows & Android, Free-tier `vel_low > 1` split check, `_fxQueued`/`_patchQueued` reset with gen bump, `applyPresetSync` on synchronous switches, isolated Split/Dual/Combi/VA/Triton/Custom/Synth/Single FX keys, and eager pending live-edit capture/cancel. Never ignore native rejection results. Add regression tests for every ordering/state-transition fix. |
| **UI / workflow / accessibility** | `studio/src/components/**`, `studio/src/css/**`, `studio/tests/**` | Follow the selected direction: **A + B-lite — Stage HUD with active-rig chip**; secondary controls stay in the drawer. Preserve keyboard/touch parity, NVDA/TalkBack labels, and `pf1-hud-perf` invariants. |
| **Docs / release / infra** | `docs/**`, `.github/workflows/**`, `build-*.ps1`, `README.md` | Docs are source evidence, not claims. Update all six version sources together. Never commit keystores, `.env`, or signing values. Do not publish assets without an explicit owner request. |

## 2. Implementation rules

- One concern per PR. Do not fold unrelated cleanup, formatting, or "while I'm here" fixes into an implementation PR.
- Behavior first, refactor second. Add or update a regression test with every bug fix and name the exact test in the PR description.
- Preserve existing contracts unless the owner explicitly asked to change them.
- Never change gain mapping / shared "3.4 gain", limiter or soft-clip, signing material, or published release assets without explicit approval.
- Do not implement `N-1` noise ideas by intuition. Follow section 4.
- Keep `untracked/` local-only: read it for direction, never delete it, never make clean-clone builds depend on it.

## 3. Verification gates — run before claiming done

From the repository root, in this order:

```powershell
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
# RT / DSP / FFI changes
cargo test --locked -p soundgig-core --test rt_alloc_audit
cargo test --locked -p soundgig-host --all-features --test rt_midi_hotplug_audit

# Security / docs / HUD invariants
cd studio
npx vitest run tests/security-csp-xss.test.js tests/docs-and-version-consistency.test.js tests/pf1-hud-perf.test.js
cd ..

# Android native + JVM changes (NDK 27.0.12077973)
cargo build --release --locked -p soundgig-ffi --target aarch64-linux-android
.\android\gradlew.bat -p android lint test --no-daemon

# Full Windows packaging — runs the preflight gate again
powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
```

CI parity is documented in `docs/runbook.md`; clean-clone reproduction is in its section 3. Report exact commands and results, not just "tests passed".

## 4. Audio-symptom protocol (`N-1` and any future audio report)

1. **Capture the minimum evidence before code.** Use the §0 gate in `references/audio-symptom-evidence.md` first. Record pitch/polyphony and cross-output observations volunteered by the owner; do not ask for more FX checks when those observations are available. For current N-1 evidence, low/multi-key content is noisy on Xiaomi Pad 6 speakers but clean on a midrange Samsung speaker. Derive representative IDs from source. The full identity/metadata/FX-chip/runtime/matrix template is deferred unless those observations are contradicted; never require an owner patch inventory or new APK download.
2. **Instrument control-plane boundaries first** — JS FX/patch payload construction, Android bridge results, FFI parse, and engine command sequence. Never add per-sample logging or allocation to the render path.
3. **Interpret against the ranked hypotheses** in the investigation doc: Pad 6 low-frequency/transducer interaction first after the §2.12 cross-device result, with combi bass-layer ranges and low-root EP energy as source contributors; then stale native FX config/DSP state, patch/FX ordering gaps, FX-memory key collision, metadata-driven LoFi, Radio Static, and non-FX continuous sources.
4. **Build an evidence-led implementation plan and get owner approval before changing DSP.** Do not touch gain, limiter, or soft-clip to "solve" noise.

Current status: investigation remains read-only. The owner reports low/multi-key grain on Xiaomi Pad 6 speakers but clean sound through a midrange Samsung speaker. Current Oboe output uses Android's system-default route and SoundGig exposes no route identity/type. An opt-in Android Speaker Relief is proposal-only; no DSP or audio-path change is authorized. Do not ask for patch inventories, new APKs, or repeated FX checks. Preserve clean external-speaker behavior in any future approved fix.

## 5. Release protocol

- For installer/build requests, use `references/installers-and-release-workflow.md`. Supported packages are the Windows NSIS setup, Windows portable `.7z`, and signed Android APK; no macOS/Linux package is currently supported.
- **Output folders & naming (mandatory):**
  - Signed test APK → `dist-apk-test\SoundGig-Studio-vX.Y.Z-<context>-test.apk` (load `untracked\.env` silently and verify release cert `ffe74061…`, never debug fallback).
  - Test Windows installer / `.exe` / portable → `dist-windows-test\SoundGig-Studio-vX.Y.Z-<context>-test-setup.exe` (and `-portable.7z`).
  - Full release ("build all installers and release all") → `dist-release\` with `RELEASE_NOTES-vX.Y.Z.md`, `SHA256SUMS-vX.Y.Z.txt`, `SoundGig-Studio-vX.Y.Z-android-arm64.apk`, `SoundGig-Studio-vX.Y.Z-win64-portable.7z`, and `SoundGig-Studio-vX.Y.Z-win64-setup.exe`. If the version was bumped, delete old-version files in `dist-release\` and keep only the current version; if the version was not bumped, replace all files in `dist-release\`.
- Version must match in all six places (section 0 and `docs/runbook.md` §4.1); run the doc/version consistency test.
- `v2.9.2` is staged as a full multi-platform release (Windows NSIS setup `.exe`, Windows portable `.7z`, signed Android arm64 `.apk`, `SHA256SUMS-v2.9.2.txt`, `RELEASE_NOTES-v2.9.2.md`). Always confirm with the owner which artifacts to attach before publishing any new release.
- Licensing & asset hygiene: root `LICENSE` is source-available (code-only); `NOTICE.md` separates code from audio banks and provides trademark disclaimers. Never commit `.sgig` banks to Git.
- Generate checksums only after final assets are built; confirm each asset is `< 2 GiB` and re-hash to verify.
- Never print, commit, or upload signing material. `untracked/.env` and keystore values stay local.
- After a release, clean only generated/ignored bloat (`target`, `android/app/build`, duplicate APKs, stale `dist-windows` stages). Preserve `untracked/`, archived docs, and verified test APKs in `dist-apk-test\`.

## 6. Reference map

| Need | File |
|---|---|
| **Canonical knowledge base (read first)** | `docs/LLM_PROJECT_GUIDE.md` |
| Always-on rules / baseline | `AGENTS.md` |
| **Studio UI, CSS & Touch Invariants skill** | `.opencode/skills/soundgig-studio-ui/SKILL.md` |
| UI module boundaries & 3.4 gain-cap parity | `docs/ui-module-boundaries.md` |
| Source code license & audio/trademark notices | `LICENSE`, `NOTICE.md` |
| Static-noise investigation (`N-1`) | `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` |
| Noise evidence template | `references/audio-symptom-evidence.md` (this skill) |
| Architecture / signal flow | `docs/architecture.md`, `docs/audio-path-matrix.md` |
| FFI invariants | `docs/ffi-invariants.md` |
| Gates / release / rollback | `docs/runbook.md` |
| Installer / APK / release workflow | `references/installers-and-release-workflow.md` (this skill) |
| Real-time allocation scope | `docs/rt-audit.md` |
| Performance evidence | `docs/perf-baseline.md` |
| Local document index | `untracked/INDEX.md` |

## 7. Definition of done

- [ ] Orientation performed; `docs/LLM_PROJECT_GUIDE.md`, `AGENTS.md`, and relevant skills/docs read.
- [ ] Change classified and applicable hard rules (including Patch & FX Sync Contract if touching patch/FX/Rig/Split/Setlist/User Bank/IPC/JNI/Oboe) respected.
- [ ] Regression test added/updated for behavior changes.
- [ ] All applicable gates from section 3 run and reported with exact commands.
- [ ] Version consistency maintained if version files were touched.
- [ ] No secrets, signing material, or private local state committed.
- [ ] PR describes what changed, why, evidence, and remaining risks.

# SoundGig Studio — READ FIRST (all agents)

Before any implementation, bug fix, refactor, investigation, or release work, read `docs/LLM_PROJECT_GUIDE.md` in full. It is the canonical knowledge base of everything learned on this app: architecture, audio-path facts, hard-won invariants, known failure modes, verification gates, release rules, and working protocol. This file is only the auto-loaded pointer plus the non-negotiable rules; the guide is the reference.

In OpenCode, also load `skill(id: "soundgig-implementation")` at the start of implementation tasks. In other tools, read `.opencode/skills/soundgig-implementation/SKILL.md` directly after the guide.

## Current direction — source of truth

- **Controlling plan:** `untracked/plans/261130_OpenCode_Improvement_Plan.md` (local-only, gitignored). Read it at session start when it exists. The owner confirmed batches `B1` → `B5`: `B1` is done, `B3` merged in PR #23 (`103626f`), `B2` manual NVDA/TalkBack verification was deferred/skipped by owner decision, `B4` visual design polish merged in PR #24 (`dfacf24`), and `B5` maintainability (plus Kaoss X/Y isolation, mini-wheel removal, Android curve hide, and Combi SVG icons) is implemented locally on `feat/b5-maintainability` with a release-signed test APK awaiting owner smoke test before PR. `N-1` (Android crackle) remains a separate evidence-gated follow-up; `FX-H1` (per-patch FX history) was completed in PR #22.
- **Active code baseline:** v2.3.4 on `main` at merge commit `dfacf24e4061ce2e4e1d20c2039b9aa8ce15accb`; the release version remains v2.3.4 / Android `20304`. PRs #18–#24 are merged. Owner scope: #18 is demo ghost-key only; #19 is a closed FX placeholder/baseline and must not be expanded; #20 adds one saved FX snapshot per patch; #21 updates the version/release; #22 adds per-patch FX history; #23 adds B3 HUD workflow & Search Sheet; #24 adds B4 visual design polish & SVG icon library. All future changes require new PRs; do not push commits to merged PRs. The v2.3.4 release is Windows-only. Signed Android test APKs were built locally for owner testing and were not published.
- **Open issue `N-1`:** patch-specific "old speaker static / crackle" is reported on Android. Owner evidence: some combis and the DeepRoads / R&B EP / Stage EP family; audible only while notes are held; lower keys and 3 held keys are worse, 1–2 keys are clean, and the owner says it is not FX. The same low/multi-key content is noisy on Xiaomi Pad 6 speakers but clean on a midrange Samsung speaker, favoring a Pad 6 output/transducer interaction. Source notes are in `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` §§2.7–2.14. Current Oboe output uses the Android system default and exposes no route identity/type to SoundGig. An opt-in Android Speaker Relief is only a proposal; no audio change is authorized. Do not request patch inventories, a new APK, or repeated FX checks. Any fix needs an evidence-led scope and must preserve clean external-speaker output.
- **Completed workflow follow-up `FX-H1`:** PR #22 adds per-patch saved-version history, v1 snapshot migration, preview/restore, Keep protection, and confirmed permanent deletion. It remains separate from the open N-1 noise investigation.
- If `untracked/` is missing (fresh clone), follow the skill and the committed docs below. Never recreate or commit private local state.

## Hard rules — never violate without explicit owner approval

1. Do not change gain mapping or the shared "2.2 gain" contract.
2. Do not change limiter or soft-clip behavior.
3. Do not add allocation, locks, or logging to the real-time audio/MIDI callback path (`soundgig-core::Engine::render`, Oboe `onAudioReady`, WASAPI callback). Keep it lock-free and zero-allocation; preserve deferred-drop reclamation.
4. Do not print, commit, or upload signing material. `untracked/.env` and keystore values are private.
5. Do not bump versions or publish release assets unless explicitly requested. Do not add Android assets to the v2.3.4 release.
6. Local packaging output folders: signed test APKs go in `dist-apk-test\SoundGig-Studio-vX.Y.Z-<context>-test.apk` (with `untracked\.env` loaded silently and release cert verified), Windows test installers/exes go in `dist-windows-test\`, and full releases go in `dist-release\` (`RELEASE_NOTES-vX.Y.Z.md`, `SHA256SUMS-vX.Y.Z.txt`, `SoundGig-Studio-vX.Y.Z-android-arm64.apk`, `SoundGig-Studio-vX.Y.Z-win64-portable.7z`, `SoundGig-Studio-vX.Y.Z-win64-setup.exe`; delete old versions on bump, replace all when same version).
7. Treat `untracked/` as local-only: read it for direction, never delete it, never make clean-clone builds depend on it.
8. No unrelated cleanup, refactors, or scope creep in an implementation PR. Do not add follow-up commits to merged PRs; use a new PR.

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
cd studio; npm ci; npm test; npm run build; npm audit --audit-level=high; cd ..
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

1. **Orient before editing.** Read `docs/LLM_PROJECT_GUIDE.md`, this file, the controlling plan when present, and the relevant docs; then check `git status` and the six version sources before touching code.
2. **Evidence before code.** For audio symptoms, first record any owner-supplied pitch/polyphony pattern; the full patch/FX/device matrix is deferred unless that pattern is ambiguous. Instrument control-plane boundaries only — never add per-sample logging or allocation to the render path.
3. **Classify the change.** RT/DSP/FFI, control-plane/state sync, UI/accessibility, or docs/release — then apply that class's rules.
4. **Small, single-concern changes.** One concern per PR; add a regression test with every bug fix and name the test in the PR; preserve existing behavior unless explicitly asked; no unrelated cleanup or refactors.
5. **Verify with exact gates, then report them.** Run the applicable commands above and report exact commands and results. Never claim success from a subset or from memory.
6. **Respect hard guardrails.** No gain mapping / shared 2.2 gain, limiter, or soft-clip changes; no RT allocation, locks, or logging; no secrets printed, committed, or uploaded; `untracked/` stays local; no version bumps or asset publishing without explicit request.
7. **Tool discipline.** Prefer dedicated tools over shell; parallelize independent reads; background long builds and wait for completion instead of polling; verify after every action with a fresh read, status, or snapshot instead of assuming success.
8. **Honest communication.** Flag blocked work, state assumptions, ask when ambiguous, and never claim completion before verification.

## Workflow — end-to-end order of operations

Follow this sequence for every task; it mirrors the working protocol in `docs/LLM_PROJECT_GUIDE.md` §10.

1. **Orient.** Read `docs/LLM_PROJECT_GUIDE.md`, this file, the controlling plan when present, and the docs for the touched area. Check `git status` and the six version sources.
2. **Classify and confirm rules.** Decide RT/DSP/FFI vs control-plane vs UI/accessibility vs docs/release; restate the hard rules that apply before writing code.
3. **Plan the smallest correct change.** For bug fixes: identify the reproduction and the regression test first. For audio symptoms: use the owner's pitch/polyphony pattern plus source/control-plane evidence before proposing code; expand to the A/B matrix only if needed.
4. **Implement.** One concern only. Add or update the regression test alongside the fix. Keep `untracked/` and secrets out of the change.
5. **Verify.** Run the applicable gates above exactly; use `build-windows.ps1` when release-relevant and clean-clone reproduction when local state could be hiding a problem.
6. **Report.** PR description states what changed, why, the evidence, and remaining risks, and names the tests run with their results.
7. **Close the loop.** If project facts changed, update `docs/LLM_PROJECT_GUIDE.md`, the controlling plan, and the local `untracked/INDEX.md` in the same effort — the knowledge base must never go stale.

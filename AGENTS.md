# SoundGig Studio — READ FIRST (all agents)

Before any implementation, bug fix, refactor, investigation, or release work, read `docs/LLM_PROJECT_GUIDE.md` in full. It is the canonical knowledge base of everything learned on this app: architecture, audio-path facts, hard-won invariants, known failure modes, verification gates, release rules, and working protocol. This file is only the auto-loaded pointer plus the non-negotiable rules; the guide is the reference.

In OpenCode, also load `skill(id: "soundgig-implementation")` at the start of implementation tasks. In other tools, read `.opencode/skills/soundgig-implementation/SKILL.md` directly after the guide.

## Current direction — source of truth

- **Controlling plan:** `untracked/plans/261130_OpenCode_Improvement_Plan.md` (local-only, gitignored). Read it at session start when it exists. The owner confirmed it is our direction: batches `B1` → `B5` in order, plus cross-cutting `N-1` (Android static-noise implementation).
- **Active baseline:** v2.3.4 / commit `fab04791c0f13783f58cbfdde03af7e74fd8a822`. PRs #18–#21 are merged. The v2.3.4 release is Windows-only; the Android APK was intentionally skipped for publication.
- **Open issue `N-1`:** patch-specific "old speaker static / crackle" still audible on Android. Read-only investigation: `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md`. No audio implementation until an evidence-led plan is approved; do not fix it by guessing.
- If `untracked/` is missing (fresh clone), follow the skill and the committed docs below. Never recreate or commit private local state.

## Hard rules — never violate without explicit owner approval

1. Do not change gain mapping or the shared "2.2 gain" contract.
2. Do not change limiter or soft-clip behavior.
3. Do not add allocation, locks, or logging to the real-time audio/MIDI callback path (`soundgig-core::Engine::render`, Oboe `onAudioReady`, WASAPI callback). Keep it lock-free and zero-allocation; preserve deferred-drop reclamation.
4. Do not print, commit, or upload signing material. `untracked/.env` and keystore values are private.
5. Do not bump versions or publish release assets unless explicitly requested. Do not add Android assets to the v2.3.4 release.
6. Treat `untracked/` as local-only: read it for direction, never delete it, never make clean-clone builds depend on it.
7. No unrelated cleanup, refactors, or scope creep in an implementation PR.

## Where the truth lives

| Need | File |
|---|---|
| Architecture / signal flow | `docs/architecture.md`, `docs/audio-path-matrix.md` |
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

## Working style

- Small, evidence-first, sequential changes. One concern per PR; link gate results and test names in the PR.
- Preserve existing behavior unless the owner asked for a change; add a regression test for every bug fix.
- When the owner reports an audio symptom, capture control-plane state and reproduce before touching DSP.

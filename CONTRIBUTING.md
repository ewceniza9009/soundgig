# Contributing to SoundGig Studio

Bug reports, suggestions, and pull requests are welcome. Before contributing, read
the [license](LICENSE) and [asset/trademark notices](NOTICE.md). By submitting a
contribution, you confirm that you have the right to submit it and agree to the
contribution terms in the license.

## Before you start

- Read [AGENTS.md](AGENTS.md) and the [project guide](docs/LLM_PROJECT_GUIDE.md)
  before changing code. The guide describes the architecture, invariants, and
  verification requirements.
- For a large change, discuss the approach in an issue before investing in
  implementation. Keep each pull request focused on one concern.
- Do not include files from `untracked/`, credentials, signing material, generated
  audio banks, or assets whose redistribution rights are not verified.

## Find the right area

| Contribution area | Start here |
| --- | --- |
| Studio UI, styles, and browser behavior | `studio/src/components/`, `studio/src/css/` |
| Frontend audio controls and native bridge | `studio/src/audio/` |
| Shared audio engine and DSP | `crates/soundgig-core/` |
| Android bridge and platform MIDI | `android/app/src/main/` |
| Windows host services and MIDI | `crates/soundgig-host/`, `crates/soundgig-tauri/` |
| Automated tests | `studio/tests/`, crate `tests/` directories, Android tests |
| Architecture, verification, and release procedures | `docs/` |

Preserve the existing module boundaries; check the relevant architecture docs
and nearby tests before adding a new abstraction or changing a cross-platform
contract.

## Development tools

The project uses Node.js 22 in CI and stable Rust with `rustfmt` and `clippy`.
The exact local/CI verification commands and optional platform-specific
prerequisites are maintained in the [runbook](docs/runbook.md).

For a frontend change, from the repository root:

```powershell
cd studio
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

For Rust changes, build the Studio frontend first when required by the Tauri
workspace, then run the relevant formatting, clippy, and test commands from the
runbook. Android and packaging toolchains are only needed when changing or
validating those targets.

Run focused tests while iterating, then run all applicable gates before opening
the pull request. In the PR template, list the exact commands run and their
results; explain any relevant gate you could not run.

## Project guardrails

- Do not change gain mapping or its shared contract, limiter or soft-clip
  behavior, or real-time audio/MIDI callback guarantees without explicit owner
  approval.
- Do not add allocations, locks, or logging to real-time audio/MIDI callbacks.
- Do not bump versions or publish release assets unless explicitly requested.
- Keep secrets, signing material, private local state, and unverified audio
  assets out of commits.

## Pull requests

Use the repository pull request template. Describe the user-visible or
engineering problem, the evidence for the change, how it was verified, and any
remaining risks. Include a regression test for bug fixes and identify it in the
PR description.

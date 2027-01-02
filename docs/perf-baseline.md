# SoundGig Studio Performance Evidence (PF-1 / PF-2)

This document separates automated invariants, configured test budgets, and
measurements printed by test runs. A number is not a universal platform
performance claim unless its measurement conditions and results are recorded.
Windows, Android phone/tablet, and browser-device performance have not been
benchmarked together in this repository.

## 1. Studio UI invariants

`studio/tests/pf1-hud-perf.test.js` uses a tracked DOM shim. It verifies
diff-only HUD behavior, keyed Triton grid node reuse, and that repeated
identical telemetry snapshots do not cause DOM updates within the test fixture.
These are automated invariants, not a five-minute live-session measurement or
a claim about real browser rendering cost.

Run:

```powershell
cd studio
npx vitest run tests/pf1-hud-perf.test.js
```

The earlier document described five-minute mutation totals, historical
before/after comparisons, and idle polling improvements without checked-in
measurement logs or a reproducible session harness. Those values are withdrawn
as current measured baselines.

## 2. Rust real-time allocation audits

| Claim | Evidence type | What is covered / what it does not prove |
|---|---|---|
| Zero allocations, deallocations, and reallocations in the audited render workload | Automated invariant | `crates/soundgig-core/tests/rt_alloc_audit.rs` instruments the test allocator and asserts no heap activity for its exercised engine paths. |
| Zero allocation activity for the audited MIDI parser/hotplug workload | Automated invariant | `crates/soundgig-host/tests/rt_midi_hotplug_audit.rs` checks its in-process parser/ring-buffer workload. This does not measure USB device latency. |

These test results do not prove zero allocation for every application path,
host callback, effect configuration, device, or build. They do not measure
Windows WASAPI or Android Oboe timing.

Run:

```powershell
cargo test --locked -p soundgig-core --test rt_alloc_audit
cargo test --locked -p soundgig-host --all-features --test rt_midi_hotplug_audit
```

## 3. Rust timing output and configured budgets

`crates/soundgig-host/tests/perf_and_samplerate.rs` measures Triton bank-ID
resolution, scanning a generated 32-bank directory, and loading generated
four-sample `.sgig` banks. The fixture uses 4,096 mono frames per sample at
48 kHz. The test prints run-specific percentile/timing values; none are checked
in as durable measurements.

| Operation | Evidence type | Configured limit |
|---|---|---:|
| Bank-ID resolution p95 | Test budget | `< 1,000 µs` |
| Synthetic `.sgig` load p95 | Test budget | `< 50 ms` |
| Scan of the generated 32-bank directory | Per-run timing output | No asserted limit in this test |

The limits above are test thresholds, not claimed measurements or expected
production timings. The test requires the `desktop-io` feature (included by
`--all-features`) and reflects the machine, filesystem, Rust build profile, and
load at the time it is run.

Run and capture local output with:

```powershell
cargo test --locked -p soundgig-host --all-features --test perf_and_samplerate -- --nocapture
```

The validation run for this change printed the following single-run results:

| Operation | Observed result | Conditions and limits |
|---|---:|---|
| Bank-ID resolution p50 / p95 / max | `9.50 / 23.20 / 117.60 µs` | Windows environment; default `cargo test` profile; 1,071 generated/embedded lookups. Machine model and CPU load were not captured. |
| Scan generated 32-bank directory | `1.44 ms` | Same run; temporary local filesystem directory; no test threshold. |
| Synthetic `.sgig` load p50 / p95 / max | `1.367 / 3.092 / 34.215 ms` | Same run; 32 generated files, four 4,096-frame mono samples each at 48 kHz; default `cargo test` profile. |

These are observed test-run timings, not stable baselines or release-build
claims. Re-run the command above to measure another machine/run.

`crates/soundgig-core/tests/golden_and_property.rs` also prints elapsed time
for one 4,096-frame render at 48 kHz while checking deterministic audio and
golden output bounds. It has no render-time threshold, and the repository does
not include a reproducible release-mode benchmark report. The previously
published per-patch microsecond values and per-voice CPU percentages are
therefore withdrawn as baseline measurements.

## 4. Device-specific validation

The Rust tests and browser DOM shim do not establish end-to-end audio latency,
glitch rate, output-device switching performance, or accessibility behavior.
Record separate test conditions and results before publishing such figures:

- Windows desktop: CPU, Windows version, audio device/driver, WASAPI mode,
  sample rate, buffer size, build profile, and workload.
- Android phones and tablets: device model, Android version, Oboe/AAudio
  properties, sample rate, buffer size, power mode, and workload.
- Browser-only mode: browser/version, operating system, audio device,
  `AudioContext` sample rate/state, and workload.

The opt-in Android sampler and capture procedure for recording these
conditions are defined in `docs/android-perf-battery-harness.md`. It is
off by default and adds no work to the real-time audio path.

No values in this document should be read as a cross-platform latency or
throughput guarantee.

## 5. Coverage baselines (T-1 nightly drop guard)

`.github/workflows/nightly.yml` enforces a `> 5.0`-point drop guard against the
recorded baselines below using `cargo llvm-cov` (Rust) and Vitest v8
`coverage-summary.json` (Studio):

| Metric | Recorded baseline | Guard floor (`-5.0` pts) | Scope / notes |
|---|---:|---:|---|
| `RUST_LINE_BASELINE_PCT` | `70.0%` | `>= 65.0%` | `soundgig-core`, `soundgig-ffi`, `soundgig-host --all-features` |
| `STUDIO_LINE_BASELINE_PCT` | `12.5%` | `>= 7.5%` | Total `studio/src/` lines (baseline originally observed at `12.96%` across 23 test files / 99 tests; suite now has 48 test files / 284 tests) |
| `STUDIO_SECURITY_BRANCH_BASELINE_PCT` | `48.0%` | `>= 43.0%` | Aggregate branch coverage under `studio/src/security/` (observed `48.62%`; dedicated Vitest branch suites now cover `setlist-validation.js`, `entitlement-service.js`, and `persistent-trial-vault.js`) |
| `STUDIO_UTILS_LINE_BASELINE_PCT` | `60.0%` | `>= 55.0%` | Aggregate line coverage under `studio/src/utils/` (observed `65.46%`) |

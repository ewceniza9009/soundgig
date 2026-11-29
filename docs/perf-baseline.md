# SoundGig Studio — Performance Baseline & HUD Mutation Audit (`PF-1`)

Baseline established as part of **Track A (`v2.3.0`)** remediation (`PF-1`), verified by automated Vitest DOM-mutation guards in [pf1-hud-perf.test.js](../studio/tests/pf1-hud-perf.test.js).

---

## 1. HUD & UI DOM Mutation Profile (5-Minute Stage Performance Window)

Measured across a 5-minute (300 s) live stage session (idle + intermittent preset switching, log capture, and search filtering):

| Subsystem | Before (`v2.2.3`) | After (`PF-1`) | Improvement |
|---|---|---|---|
| **Native telemetry HUD pills** (`rust-native-bridge.js`) | `setInterval` 33 ms (30 Hz desktop) unconditionally executing 4× `getElementById` + 6–8 DOM attribute/text writes per tick (**~63,000–72,000 DOM mutations / 5 min** even while idle) | Cached element refs + strict `_lastHudState` dirty-checking + adaptive backoff (33 ms active → 250 ms idle, paused when `document.hidden`) | **0 DOM mutations** on identical telemetry snapshots; ~8× fewer idle IPC polls |
| **Gig HUD shell refresh** (`gig-hud.js`) | `refresh()` rebuilt entire HUD `innerHTML` tree (~180 nodes) and re-bound all listeners | Static shell rendered once (`_shellRendered`); `refresh()` patches cached element refs (`_refs`) with `textContent` and diff-checked class toggles | **0 full-tree `innerHTML` rebuilds** after initial mount |
| **WebAudio latency / memory timers** (`gig-hud.js`) | 10 Hz rAF writing `innerText` unconditionally (forcing layout reflow) + 2 s unconditional memory pill poll (**~3,150 mutations / 5 min**) | 500 ms hidden-aware fallback + immediate `onLatencyProfileChange` event updates + `textContent` diffing; event-driven memory updates on layer changes with 10 s fallback | **0 DOM mutations** when latency/RAM unchanged; zero `innerText` layout thrash |
| **Latency & Buffer Popover** (`gig-hud.js`) | Switching buffer profiles destroyed and rebuilt the entire 2-column popover via `pop.innerHTML` | `_updateLatencyPopoverInPlace()` patches metric rows, active profile pill, recommendation, and tip `textContent` in place | **0 popover teardowns** on profile switch |
| **Performance Logger** (`logger-ui.js`) | Every `log()` rebuilt all ≤500 rows via `body.innerHTML`; 60 FPS rAF rewrote `#stat-frame`/`#stat-fps`/`#stat-spikes` every frame even after overlay closed (**~54,000 stat writes / 5 min**) | Incremental keyed DOM prepend (`_rowNodes` / `_logById`, zero `innerHTML`); 250 ms throttled & diffed frame stats; `setVisible(false)` pauses rAF & sampler when overlay is closed | **O(1)** single-row DOM insert per log entry; **0 background CPU/DOM writes** when closed |
| **Triton TouchView Program Grid** (`triton-workstation-ui.js`) | Search keystrokes & bank switches wiped `grid.innerHTML` and re-attached 1 listener per cell (up to 128 cells) | Keyed DOM reconciliation (`_syncProgramGrid` reusing cell nodes by `data-prog-id`) + single delegated click listener on `.touchview-program-grid` | **0 `grid.innerHTML` wipes**; 1 delegated listener instead of N per-cell listeners |
| **Secondary UI Timers** (`media-player-ui.js`, `channel-dsp-modal.js`, `master-recorder.js`) | Idle 60 Hz rAF in MediaPlayer when paused; unthrottled 60 Hz `innerText` writes in Channel DSP modal; 5 Hz identical formatted-time events in MasterRecorder | MediaPlayer rAF stops when paused and restarts on play; Channel DSP throttled to 20 Hz with `textContent` diffing; MasterRecorder emits timer state only when `MM:SS` changes | Eliminates idle rAF wakeups and redundant text/reflow writes |

---

## 2. Automated Verification

Run the PF-1 DOM-mutation and reconciliation guard locally:

```powershell
cd studio
npm test -- tests/pf1-hud-perf.test.js
```

Expected invariants (asserted on every push in CI):
- `100` consecutive identical `TelemetrySnapshot` ticks produce **0** `getElementById` calls and **0** DOM mutations.
- `LoggerUI.log()` preserves existing row DOM object identities (`===`) across incremental appends with **0** `innerHTML` writes.
- `TritonWorkstationUI._syncProgramGrid()` preserves existing cell DOM object identities (`===`) across search/bank updates with **1** delegated click listener.
- Static source assertions block reintroduction of `body.innerHTML =` in `logger-ui.js` or `grid.innerHTML =` in `triton-workstation-ui.js`.

---

## 3. Coverage Baselines & Drop-From-Baseline Guard (`T-1`)

Coverage is tracked as an engineering regression signal on nightly and release-tag builds via [.github/workflows/nightly.yml](../.github/workflows/nightly.yml) (`cargo llvm-cov` for Rust crates, Vitest `v8` coverage for Studio JS). CI fails only on a **> 5.0 percentage-point drop** below the recorded baseline floor or a missing security negative case (`L-8`).

| Target Scope | Metric | Baseline Soft Floor | Drop Guard Threshold (`-5.0 pts`) | Automated Tool / Command |
|---|---|---:|---:|---|
| Rust Core, FFI & Host (`soundgig-core`, `soundgig-ffi`, `soundgig-host --all-features`) | Line coverage | **70.0%** | **≥ 65.0%** | `cargo llvm-cov --locked -p soundgig-core -p soundgig-ffi -p soundgig-host --all-features --summary-only` |
| Studio JS utility modules (`studio/src/utils/*`, `studio/src/midi/*`) | Line coverage | **60.0%** | **≥ 55.0%** | `cd studio && npx vitest run --coverage --coverage.provider=v8` |
| Studio security & licensing (`studio/src/security/*`, Track B `L-8`) | Branch coverage | **80.0%** | **≥ 75.0%** (all negative cases required) | `cd studio && npx vitest run src/security --coverage --coverage.provider=v8` |

---

## 4. Performance Budgets & Measured Baselines (`PF-2` & `T-5`)

Measured on Windows x64 (`--release`, Rust stable) via [golden_and_property.rs](../crates/soundgig-core/tests/golden_and_property.rs) and [perf_and_samplerate.rs](../crates/soundgig-host/tests/perf_and_samplerate.rs):

### 4.1 Real-Time Audio Render Budget (48,000 Hz, 4,096-Frame = 85.33 ms Block)

| Canonical Patch (`T-4`) | Voices | Measured Render Time (`--release`) | Time per Voice (4,096 frames) | Real-Time CPU / Voice | Budget Target |
|---|---:|---:|---:|---:|---|
| **Saw Lead** (unison VA) | 1 | `899.8 µs` | `899.8 µs` (~`28.1 µs` / 128-frame buffer) | ~1.05% | `< 3,000 µs` / voice (`< 3.5%` RT) |
| **Warm Pad** (3-voice chord + Reverb/Chorus) | 3 | `2,284.9 µs` | `761.6 µs` (~`23.8 µs` / 128-frame buffer) | ~0.89% | `< 3,000 µs` / voice (`< 3.5%` RT) |
| **Sine Bass** (sub-octave VA) | 1 | `744.3 µs` | `744.3 µs` (~`23.3 µs` / 128-frame buffer) | ~0.87% | `< 3,000 µs` / voice (`< 3.5%` RT) |

- **Real-time allocation budget (`C-7`, required PR gate):** strictly **0** heap allocations and **0** `Arc` drops on the audio callback thread (`rt_alloc_audit.rs`, `rt_midi_hotplug_audit.rs`).

### 4.2 Triton Catalog Resolution & Bank Load Latency Budget (`PF-2`)

Validated across the complete embedded Triton database (**823 programs** + **64 multi-layer combis** = **1,071 strict bank queries**) and a 32-bank multi-sample `.sgig` benchmark fixture:

| Operation | Measured p50 (`--release`) | Measured p95 (`--release`) | Measured Max (`--release`) | Budget Target |
|---|---:|---:|---:|---|
| Strict Triton bank ID resolution (`1,071` queries across 823 programs & 64 combis) | `2.40 µs` | `3.60 µs` | `22.70 µs` | p95 `< 1,000 µs` (1.0 ms) |
| `BankCache::scan()` directory indexing (32 `.sgig` banks) | `1.05 ms` (total) | — | — | `< 25 ms` |
| Synthetic 4-sample `.sgig` first-tap decode/load (`load_sgig_file`) | `0.496 ms` | `2.749 ms` | `10.305 ms` | p95 `< 50 ms` (synthetic) / `< 250 ms` (large stereo piano bank) |
| Cached RAM bank switch (`BankCache::get_cached`) | `< 0.01 ms` | `< 0.05 ms` | `< 0.20 ms` | `< 1.0 ms` |

---

## 5. Unified Sample-Rate Policy Verification (`PF-3`)

All three import/playback layers (`soundgig-core::sgig`, `soundgig-host::media_decode`, `soundgig-host::bank_cache`) enforce one canonical sample-rate contract:

- **Canonical bank sample rate:** `48,000 Hz` (`CANONICAL_BANK_SAMPLE_RATE`).
- **Accepted input range:** `4,000..=384,000 Hz` (4 kHz vintage drum ROMs are intentionally supported); inputs outside this range or files with mid-stream rate/channel changes fail explicitly with typed errors.
- **Round-trip verification:** 44.1 kHz WAV imports deterministically resample to 48 kHz with verified fundamental pitch preservation (`±4 Hz` at 440 Hz); 48 kHz WAV imports pass through losslessly; both 44.1 kHz and 48 kHz `.sgig` banks play back pitch-accurately on a 48 kHz engine.

```powershell
cargo test --locked -p soundgig-core --test golden_and_property
cargo test --locked -p soundgig-ffi --test ffi_golden_and_fuzz
cargo test --locked -p soundgig-host --all-features --test perf_and_samplerate
```

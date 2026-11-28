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

## 3. Reserved Sections (Track A+ / Batch 6)

- **T-1 Coverage Baselines:** To be recorded with `cargo llvm-cov` and Vitest coverage thresholds (`>5`-point drop guard).
- **PF-2 Bank Load Latency Budget:** To be recorded across all 325+ Triton programs and 64 combis (p50 / p95 first-tap load).

# SoundGig Real-Time Allocation & Lock-Freedom Audit (C-7)

This document records automated allocator assertions for selected SoundGig
Studio real-time render and MIDI workloads. The tests instrument their guarded
test threads; they do not execute against physical WASAPI/Oboe callbacks or
prove that every production path is allocation-free.

## Instrumentation Design

Two dedicated integration test binaries install a custom `#[global_allocator]` (`RtAuditAllocator`) backed by `std::alloc::System` with a zero-allocation `const` `thread_local!` guard depth counter:

1. `crates/soundgig-core/tests/rt_alloc_audit.rs`
2. `crates/soundgig-host/tests/rt_midi_hotplug_audit.rs` (`--all-features` / `desktop-io`)

Whenever the guarded thread calls `alloc`, `dealloc`, or `realloc`, lock-free `AtomicUsize` counters increment. Each binary also includes a self-test that intentionally allocates and drops a `Box` inside the RT guard and asserts `allocs >= 1 && deallocs >= 1`, proving the instrumentation cannot pass silently.

## Audited Real-Time Sequences (All Verified at 0 Allocs / 0 Deallocs / 0 Reallocs)

| # | Sequence | Verified Crate / Test | Key RT Invariants Enforced |
|---|---|---|---|
| 1 | Multi-layer PCM + VA render with full Studio FX rack, Kaoss filter, drone, pedals, pitch bend, mod wheel | `soundgig-core/tests/rt_alloc_audit.rs` | Pre-allocated DSP delay/reverb/chorus lines and 64-voice pool; zero dynamic buffers |
| 2 | Patch Remain swaps + >64 voice stealing + Panic | `soundgig-core/tests/rt_alloc_audit.rs` | Old `Box<PatchState>` and displaced voice `Arc<Vec<i16>>` pushed to `DeferredDrop` ring, reclaimed off-thread via `EngineHandle::drain_garbage()` |
| 3 | Arpeggiator (latch + 48 simultaneous notes + step advance) | `soundgig-core/tests/rt_alloc_audit.rs` | Pre-allocated `held_notes` (`Vec::with_capacity(128)`) + in-place `sort_unstable_by_key` (never allocates scratch memory) |
| 4 | Live Looper (`Rec -> Play -> Overdub -> Stop -> Clear`) | `soundgig-core/tests/rt_alloc_audit.rs` | Fixed pre-allocated 30-second stereo buffers |
| 5 | Media Deck (`MediaLoad`, swap PCM, seek, loop, stop) | `soundgig-core/tests/rt_alloc_audit.rs` | Displaced `Arc<Vec<f32>>` sent to `DeferredDrop::MediaPcm` |
| 6 | One-Shot Bank Triggers (`TriggerOneShot`, release, stop all) | `soundgig-core/tests/rt_alloc_audit.rs` | Consumed `Arc<LoadedBank>` sent to `DeferredDrop::Bank` |
| 7 | WAV Recorder Tap (`StartRecorder`, push stereo, device-switch reattach, `StopRecorder`) | `soundgig-core/tests/rt_alloc_audit.rs` | Displaced `rtrb::Producer<f32>` and `Arc<AtomicBool>` sent to `DeferredDrop::RecorderTap` (never freed on RT thread) |
| 8 | Dedicated SPSC MIDI Ring + `MidiStreamParser` + Hotplug Cycles | `soundgig-core/tests/rt_alloc_audit.rs` & `soundgig-host/tests/rt_midi_hotplug_audit.rs` | Zero mutexes, zero `Arc` drops, and zero `drain_garbage()` calls on the MIDI callback thread; lock-free atomic CC array `[AtomicU16; 128]` |

## `DeferredDrop` Capacity & Telemetry

- `garbage_tx` SPSC ring capacity: `2,048` items.
- Pre-allocated `overflow_gc` spill buffer: `256` items (`Vec::with_capacity(256)`).
- Total RT deferral headroom before the bounded-memory safety valve: `2,304` retired heap owners.
- Safety-valve counter: `TelemetrySnapshot::rt_gc_drops` (asserted `== 0` in all RT tests).

The zero-activity results apply to the sequences above, at the exercised input
sizes and test conditions. They do not measure callback latency, lock freedom
for every path, or behavior on Windows/Android hardware.

## Verification Commands

```powershell
cargo test --locked -p soundgig-core --test rt_alloc_audit
cargo test --locked -p soundgig-host --all-features --test rt_midi_hotplug_audit
```

Both binaries also run automatically as part of `cargo test --locked --workspace --jobs 2`.

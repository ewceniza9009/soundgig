# ADR-001: Native Rust Audio Core Ownership, Lock-Free RT Threading, Deferred-Drop GC, and Deterministic WAV Recorder Reattach

- **Status:** Accepted
- **Scope:** `crates/soundgig-core`, `crates/soundgig-host`, `crates/soundgig-ffi`, `crates/soundgig-tauri`, `android/app/src/main/cpp/oboe_engine.cpp`

---

## Context

Live keyboard performance requires glitch-free sub-10 ms audio latency, instantaneous patch switching across 342 lossless `.sgig` sample banks, continuous master WAV recording even if a performer switches audio output devices mid-set, and deterministic behavior across Windows (WASAPI) and Android (Oboe AAudio).

Browser-based WebAudio synthesis (`AudioWorklet`, `decodeAudioData()`) suffers from JS garbage collection pauses, decode stalls, high memory amplification, and platform-divergent audio scheduling. Conversely, naive native audio bindings risk priority inversion (mutex locks on the audio thread), allocator contention (`Arc` drops inside the callback), silent state loss during WASAPI stream restarts, and flaky sleep-based WAV recorder synchronization.

---

## Decision

1. **Single Native Rust Audio Core (`soundgig-core`)**
   - All synthesis (64-voice `.sgig` Rompler + 5-oscillator SuperSaw VA), Studio FX, Tonic Drone, Arpeggiator, Live Looper, Backing Media Deck, One-Shot SFX, and Master WAV tap live inside `soundgig-core::Engine`.
   - The WebView renders UI only in native builds; no JS audio DSP executes on desktop or Android.

2. **Strict Thread Ownership**
   - **Windows:** `cpal::Stream` is `!Send` on Windows WASAPI, so it is owned exclusively on a dedicated `soundgig-wasapi-host` thread managed by `AudioHostClient`. Control threads communicate via `EngineHandle` stored in `EngineState(RwLock<EngineHandle>)`.
   - **Android:** `SoundGigOboe` owns the Oboe `AAudio` stream (`LowLatency`, `Exclusive`, `Usage::Game`, `3x` burst headroom on `<=128`-frame devices) and coordinates stream restart vs JNI control threads via `std::shared_mutex` plus SeqCst Dekker quiesce in `soundgig-ffi` before `soundgig_engine_destroy`.
   - **Shared Frame Ceiling:** `MAX_SUPPORTED_FRAMES = 16_384` is defined once in `soundgig-core` and enforced uniformly across `soundgig-ffi`, `sanitize_host_buffer_frames`, and `oboe_engine.cpp`.

3. **Lock-Free RT Communication & Deferred-Drop GC**
   - Control commands (`EngineCommand`), hardware MIDI events (`MidiEvent`), WAV recorder stereo samples (`f32` pairs), and retired heap owners (`DeferredDrop`) cross thread boundaries exclusively through bounded lock-free `rtrb` SPSC ring buffers.
   - Whenever the RT thread replaces a `Box<PatchState>`, steals a voice holding an `Arc<Vec<i16>>`, consumes a one-shot `Arc<LoadedBank>`, replaces a media buffer `Arc<Vec<f32>>`, or swaps/stops a `WavRecorderTap`, it pushes the displaced handle into `garbage_tx` (`2,048`-slot ring + `256`-item pre-allocated spill buffer = `2,304` items).
   - Non-RT control threads reclaim deferred objects via `EngineHandle::drain_garbage()`. Hardware MIDI callbacks never call `drain_garbage()` and never acquire mutexes.

4. **Deterministic WAV Recorder Reattach**
   - `WavRecordingSession::reattach_tap()` allocates a replacement `rtrb` ring, sends `(Consumer<f32>, mpsc::SyncSender<()>)` to `soundgig-wav-writer`, and unparks the writer thread.
   - The writer drains the previous consumer completely, swaps to the new consumer, and signals the oneshot acknowledgement consumed by `WavRecordingSession::wait_for_reattach()`.
   - Zero `std::thread::sleep()` heuristics are used in production or tests.

5. **Typed `EngineSnapshot` for Device-Switch Recovery**
   - Positional restore helpers are replaced by a single `EngineSnapshot` struct (`capture(&AppBackend, live_media_pos)` / `restore(&EngineHandle, patch_state, recorder, cache)`).
   - `EngineSnapshot` preserves patch layers (with performance transpose applied), current bank, one-shot banks, FX config, master gain, Tonic Drone, scale/velocity curve/transpose, arpeggiator, looper volume, media deck playback position/state, and active WAV recorder tap.

---

## Consequences

- **Positive:**
  - Real-time audio rendering and MIDI ingestion achieve verified zero-allocation, zero-lock execution.
  - Switching WASAPI output devices or buffer sizes preserves every user-visible engine setting and records a continuous, click-free WAV file with exact frame counts.
  - Adding a new engine subsystem forces updating `EngineSnapshot` cleanly rather than silently drifting a positional argument list.
- **Trade-offs:**
  - Control threads must periodically invoke `drain_garbage()` so the `2,304`-item deferral budget is never exhausted (`TelemetrySnapshot::rt_gc_drops` monitors this safety valve).
  - Android `oboe_engine.cpp` must maintain parity with the 36-symbol C-ABI in `soundgig-ffi`.

---

## Verification

- **RT Allocation Audit:** `crates/soundgig-core/tests/rt_alloc_audit.rs` and `crates/soundgig-host/tests/rt_midi_hotplug_audit.rs` (see [rt-audit.md](../rt-audit.md)).
- **Deterministic Reattach:** `deterministic_reattach_zero_sample_loss_across_1_10_100_switches` in `crates/soundgig-core/src/recorder.rs`.
- **Snapshot Preservation & Sleep Ban:** `device_switch_preserves_patch_fx_and_wav_recording_across_handle_swap` and `workspace_tests_ban_thread_sleep_assertions` in `crates/soundgig-tauri/src/main.rs`.
- **C-ABI Audit:** [ffi-invariants.md](../ffi-invariants.md) and [architecture.md](../architecture.md).

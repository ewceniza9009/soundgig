# SoundGig Studio — Purpose and Strength

> **Why this rig exists.**

SoundGig Studio is a **self-contained live keyboard instrument**. It is built for the player who walks into a gig with a Windows laptop or Android tablet, plugs in a controller, and finds the right sound already waiting.

---

## The purpose

The clearest statement of intent in this repository is [ADR-001](adr/001-native-audio-ownership.md):

> "Live keyboard performance requires dependable low-latency audio, fast local patch switching across 343 lossless `.sgig` sample banks, continuous master WAV recording even if a performer switches audio output devices mid-set, and deterministic behavior across Windows (WASAPI) and Android (Oboe AAudio)."

**Evidence tag:** `Configured goal:` exact end-to-end latency is measured per device and interface in [`docs/perf-baseline.md`](perf-baseline.md); a universal sub-10 ms claim is not made here.

That is the whole goal: **one rig you can trust, on the machine you already carry.**

The design follows directly from it:

1. **Trust the sound.** The audio and MIDI hot paths are zero-allocation on the audited paths. `Measured:` [`docs/rt-audit.md`](rt-audit.md).
2. **Play anywhere.** One native engine, one bank format, on Windows and Android. `Source invariant:`.
3. **Be ready on downbeat.** Local sounds, fast startup, and cached lookup/catalog timings reported in [`docs/perf-baseline.md`](perf-baseline.md). `Measured:`.
4. **Be the whole rig.** 364 banks, a VA synth, combis, splits, FX, grooves, looper, drone, recording and an 88-key multitouch keyboard in one app. `Source invariant:`.

---

## The shape of the app

SoundGig is **instrument-shaped software**: a complete, offline performance rig in a single binary. Sounds, synthesis, effects, grooves, looper and recording all live in the same engine, so the whole path from hardware MIDI to output is owned end to end. That focus is the source of every strength below.

---

## The strengths

### A real-time path you can verify

- [`docs/rt-audit.md`](rt-audit.md): 8 sequences — full FX render, >64 voice stealing, patch swaps, arpeggiator, looper, media deck, one-shots, recorder reattach and MIDI hotplug — at **0 allocations / 0 deallocations / 0 reallocations** (`crates/soundgig-core/tests/rt_alloc_audit.rs`, `crates/soundgig-host/tests/rt_midi_hotplug_audit.rs`).
- The allocator harness includes a self-test that deliberately allocates, so the proof cannot pass silently.
- `rt_gc_drops` telemetry is asserted at zero; retired heap owners are reclaimed off-thread through bounded lock-free rings.
- [`docs/perf-baseline.md`](perf-baseline.md) records the current test-run timing budgets and coverage baselines (and notes where earlier per-patch microsecond and per-voice CPU figures were withdrawn pending a reproducible release-mode benchmark).

**On stage:** the performance stays steady when voices stack, patches change, and hardware events arrive together.

### Patch changes that stay musical

- Patch changes swap a generation pointer instead of rebuilding voices (`crates/soundgig-core/src/engine.rs`).
- Displaced voices receive a **2 ms microfade** rather than a click (`crates/soundgig-core/src/voice.rs`).
- The steal hierarchy prefers free voice → quietest releasing voice → oldest pedal tail → oldest active voice, so finger-held notes survive as long as possible.

**On stage:** hold a chord, change patch, and the old chord rings out under the old sound while new notes use the new one.

### One engine, laptop or tablet

- A single `soundgig-core` engine; Windows through WASAPI, Android through Oboe AAudio.
- Hardware USB/OTG MIDI feeds the audio callback directly (`midir` on Windows, `MidiInputManager → JNI` on Android), with the synth and MIDI path running natively end to end.
- The same lossless `.sgig` format and canonical 48 kHz policy apply on both.

**On stage:** a phone or tablet in the gig bag is the same instrument as the laptop.

### A library that stays faithful

- Lossless 16-bit `.sgig` banks with strict pre-write validation and typed load errors for bad magic, offsets, lengths, rates, channels and frame counts (`crates/soundgig-core/src/sgig.rs`).
- Canonical 48 kHz playback, accepted input `4,000..=384,000 Hz` — including vintage 4 kHz drum ROMs — with pitch-verified resampling.
- Strict Triton resolution over 823 programs and 64 combis keeps every name tied to its intended sound (`crates/soundgig-host/src/triton_db.rs`).
- Golden audio, seeded property and fuzz tests, including tampered-offset bank fuzzing.

**On stage:** the patch you pick is the sound you get, on either device.

### Recovery built into the rig

- Atomic stereo-pair ring writes keep left and right locked together even on overflow.
- `reattach_tap()` / `wait_for_reattach()` use a lock-free acknowledgement handshake, proven across **1, 10 and 100 device switches** (`crates/soundgig-core/src/recorder.rs`).
- A typed `EngineSnapshot` restores patch, FX, drone, performance, arpeggiator, looper, media position and recorder tap after a WASAPI device restart ([ADR-001](adr/001-native-audio-ownership.md)).

**On stage:** the rig and the recording continue cleanly through an output-device change.

### A boundary engineered for safety

- `finite_clamp` / `sanitize_fx` on floats, bounded C strings, frame-ceiling and null-pointer handling, SeqCst Dekker quiesce between render and destroy (`crates/soundgig-ffi/src/lib.rs`).
- Tests exercise all exported symbols with null, invalid, NaN and malformed input, plus concurrent render/destroy stress.

**On stage:** malformed WebView or JNI input stays outside the audio engine.

### Stage controls everyone can reach

[`docs/accessibility-audit.md`](accessibility-audit.md) documents source-level and automated coverage for the 88-key piano, wheels, rig slots, transport toggles, telemetry pills and dialogs — roving `tabindex`, `aria-pressed`, polite live announcements, keyboard operability and coarse-pointer touch rules. `Manual verification pending:` NVDA and TalkBack checks on packaged builds.

**On stage:** keyboard operability and accessible naming are implemented; screen-reader signoff is still pending real device verification.

---

## What stays out of the player's way

The most valuable parts of a live rig are the things that never demand attention:

- an allocation-free audio thread on the audited paths (`Measured:` [`docs/rt-audit.md`](rt-audit.md))
- local sounds, ready at boot
- local entitlement, ready offline
- patch-change responsiveness backed by measured lookup/catalog figures in [`docs/perf-baseline.md`](perf-baseline.md) (`Measured:`)
- recording continuity across device changes (`Source invariant:` / `Measured:` in [`docs/rt-audit.md`](rt-audit.md))
- identical bank behavior on Windows and Android (`Source invariant:`)

These are the things a player wants handled before the first note.

---

## The sentence to remember

> **SoundGig behaves like a piece of hardware you can trust: one engine, one offline rig, ready on downbeat, with reliability proven rather than promised.**

When a decision comes up, ask: *does this make the rig more trustworthy, more available, or more ready on downbeat?* That is the product filter.

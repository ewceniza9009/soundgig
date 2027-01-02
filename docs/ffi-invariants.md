# SoundGig FFI Input Validation & Concurrency Invariants

This document is the authoritative C-ABI audit table for `crates/soundgig-ffi/src/lib.rs` (`libsoundgig_ffi.so`), enforced by `ffi_c1_frame_boundaries_and_1000_iteration_proptest`, `ffi_c2_all_exported_symbols_sanitize_null_invalid_nan_and_malformed_inputs`, and `ffi_concurrent_render_and_destroy_stress_and_input_sanitization`.

## Shared Boundary Constants

| Constant | Value | Shared Consumers |
|---|---|---|
| `MAX_SUPPORTED_FRAMES` | `16_384` | `soundgig-core`, `soundgig-ffi` (`soundgig_max_supported_frames()`), `soundgig-host`, `soundgig-tauri`, `android/app/src/main/cpp/oboe_engine.cpp` |
| `MAX_LAYERS` | `8` | `soundgig-core`, `soundgig-ffi` (`soundgig_sync_studio_patch`, `soundgig_swap_patch_json`) |
| `MAX_FFI_JSON_BYTES` | `524_288` (512 KiB) | Bounded C-string cap for JSON/CSV payloads in `soundgig-ffi` |
| `MIN_SAMPLE_RATE` / `MAX_SAMPLE_RATE` | `4_000` .. `384_000` Hz | `soundgig-core`, `soundgig-ffi` (`soundgig_engine_create`) |

## Float & Range Sanitization Rule

Every floating-point input entering `soundgig-ffi` or `soundgig-tauri` (directly or deserialized from JSON) passes through `soundgig_core::{finite_clamp, sanitize_fx}`. Raw `.clamp()` is never used on untrusted floats because Rust's `f32::NAN.clamp(lo, hi)` returns `NaN`.

## Exported `extern "C"` Symbol Audit Table (48 Symbols)

| # | Symbol | Pointer Invariants | Length / Integer Bounds | Float / JSON Sanitization | Concurrency / RT Safety |
|---|---|---|---|---|---|
| 1 | `soundgig_max_supported_frames` | None | Returns `MAX_SUPPORTED_FRAMES` (`16_384`) | N/A | Pure constant, lock-free |
| 2 | `soundgig_engine_create` | Returns non-null owned `*mut SgEngine` | N/A | `sample_rate` via `finite_clamp(4000..=384000, 48000)` | Control thread |
| 3 | `soundgig_engine_destroy` | Null = no-op | N/A | N/A | SeqCst Dekker quiesce against `soundgig_engine_render` before `Box::from_raw` |
| 4 | `soundgig_engine_render` | `out_interleaved == null` = no-op; `ptr == null` zeroes valid `frames * 2` | `frames == 0` or `frames > MAX_SUPPORTED_FRAMES` rejected without writing caller memory; `1..=MAX_SUPPORTED_FRAMES` always fills full `frames * 2` | Engine guarantees finite output | Real-time audio thread; zero locks, zero heap allocs, Dekker guarded |
| 5 | `soundgig_note_on` | `ptr == null` = no-op | `note.min(127)`, `velocity.min(127)` | N/A | Lock-free SPSC ring via `EngineHandle` |
| 6 | `soundgig_note_off` | `ptr == null` = no-op | `note.min(127)` | N/A | Control / MIDI thread |
| 7 | `soundgig_sustain` | `ptr == null` = no-op | `bool` | N/A | Control / MIDI thread |
| 8 | `soundgig_sostenuto` | `ptr == null` = no-op | `bool` | N/A | Control / MIDI thread |
| 9 | `soundgig_soft_pedal` | `ptr == null` = no-op | `bool` | N/A | Control / MIDI thread |
| 10 | `soundgig_mod_wheel` | `ptr == null` = no-op | N/A | `finite_clamp(0.0..=1.0, 0.0)` | Control / MIDI thread |
| 11 | `soundgig_expression` | `ptr == null` = no-op | N/A | `finite_clamp(0.0..=1.0, 1.0)` | Control / MIDI thread |
| 12 | `soundgig_filter_cutoff_scale` | `ptr == null` = no-op | N/A | `scale`: `finite_clamp(0.05..=4.0, 1.0)`; `resonance`: `0.0` (auto-sweep) or clamped `0.5..=8.0` | Control / MIDI thread |
| 13 | `soundgig_pitch_bend` | `ptr == null` = no-op | N/A | `finite_clamp(-24.0..=24.0, 0.0)` | Control / MIDI thread |
| 14 | `soundgig_panic` | `ptr == null` = no-op | N/A | N/A | Control thread |
| 15 | `soundgig_set_master_volume` | `ptr == null` = no-op | N/A | `finite_clamp(0.0..=MAX_MASTER_GAIN, 2.85056)` (`MAX_MASTER_GAIN = 3.4`) | Control thread (`master_gain -> fx` lock order held across `handle.set_fx`) |
| 16 | `soundgig_set_fx` | `ptr == null` = no-op | N/A | All 11 floats passed through `sanitize_fx`; syncs `master_gain` | Control thread (`master_gain -> fx` lock order held across `handle.set_fx`) |
| 17 | `soundgig_set_fx_json` | Null `ptr`/`fx_json` -> `false` | `cstr_bounded(..., MAX_FFI_JSON_BYTES)`, UTF-8 validated | Malformed JSON -> `false`; valid JSON sanitized via `sanitize_fx` | Control thread (`master_gain -> fx` lock order held across `handle.set_fx`) |
| 18 | `soundgig_set_drone` | `ptr == null` = no-op | `root_note.min(127)` | `volume` (`0..=1.5`, `0.45`), `brightness_hz` (`120..=18000`, `950`) | Control thread |
| 19 | `soundgig_set_performance` | `ptr == null` = no-op | `scale_root % 12`; indices bounds-checked with fallback defaults | N/A | Control thread |
| 20 | `soundgig_set_arp` | `ptr == null` = no-op | `octaves.clamp(1, 4)`; 6 patterns (`Up`, `Down`, `UpDown`, `Random`, `ChordStrum`, `GospelRoll`) and 6 divisions (`1/4`, `1/8`, `1/16`, `1/8T`, `1/16T`, `GospelSwing`) bounds-checked | `bpm` (`30..=300`, `120`), `gate` (`0.1..=1.0`, `0.75`), `swing` (`0.0..=0.75`, `0.0`) | Control thread |
| 21 | `soundgig_register_available_banks` | Null `ptr`/`csv` = no-op | `cstr_bounded(..., MAX_FFI_JSON_BYTES)`, UTF-8 validated | Trimmed non-empty bank IDs | Control / IO thread |
| 22 | `soundgig_resolve_patch_banks` | Null `ptr`/`payload_json`/`out_buf` -> `0` | `out_cap == 0` -> `0`; writes `<= out_cap - 1` bytes + NUL; max 8 layers | `cstr_bounded(..., MAX_FFI_JSON_BYTES)`, strict JSON parse | Control / IO thread |
| 23 | `soundgig_resolve_bank_for_inst` | Null `ptr`/`inst`/`out_buf` -> `0` | `out_cap == 0` -> `0`; `inst <= 4096` bytes; writes `<= out_cap - 1` + NUL | Strict bank resolver (`resolve_bank_id`) | Control / IO thread |
| 24 | `soundgig_sync_studio_patch` | Null `ptr`/`payload_json`/`banks_dir` -> `false` | `payload_json <= 512 KiB`, `banks_dir <= 4096`, `layers.take(MAX_LAYERS)`, `key/vel` clamped `0..=127`/`1..=127`, `oct` clamped `-4..=4` | All layer & `vaSpec` floats via `finite_clamp`; `fx` via `sanitize_fx` | IO thread; calls `swap_patch_preserve_fx` so live FX/master gain owned by `SetFx` is never clobbered; frees prior `deferred_drops` off-RT |
| 25 | `soundgig_play_bank_note` | Null `ptr`/`inst`/`banks_dir` -> `false` | `inst`/`banks_dir <= 4096`, `note.min(127)`, `velocity.clamp(1, 127)` | `gain * trim` via `finite_clamp(0.05..=MAX_MASTER_GAIN, 0.85)` | IO thread |
| 26 | `soundgig_stop_bank_note` | `ptr == null` = no-op | `note.min(127)` | N/A | Control thread |
| 27 | `soundgig_stop_one_shots` | `ptr == null` = no-op | N/A | N/A | Control thread |
| 28 | `soundgig_swap_patch_json` | Null `ptr`/`patch_json`/`banks_dir` -> `false` | `patch_json <= 512 KiB`, `banks_dir <= 4096`, `layers.take(MAX_LAYERS)`, `key` `0..=127`, `transpose` `-48..=48` | All layer floats via `finite_clamp`; `fx` via `sanitize_fx` | IO thread |
| 29 | `soundgig_trim_cache` | `ptr == null` = no-op | `target_bytes: usize` | N/A | IO thread; drops evicted banks off-RT |
| 30 | `soundgig_get_telemetry` | Null `ptr` = no-op; each `out_*` individually null-checked | N/A | Atomic snapshot | Lock-free snapshot |
| 31 | `soundgig_get_telemetry_ex` | Null `ptr` = no-op; all 7 `out_*` individually null-checked | N/A | Atomic snapshot + cache count | Control / UI poll thread |
| 32 | `soundgig_looper_rec_play` | `ptr == null` = no-op | N/A | N/A | Control thread |
| 33 | `soundgig_looper_stop` | `ptr == null` = no-op | N/A | N/A | Control thread |
| 34 | `soundgig_looper_clear` | `ptr == null` = no-op | N/A | N/A | Control thread |
| 35 | `soundgig_looper_volume` | `ptr == null` = no-op | N/A | `finite_clamp(0.0..=1.5, 1.0)` | Control thread |
| 36 | `soundgig_looper_state` | Null `ptr` -> `0` (`Empty`) | Returns `u8` (`0..=4`) | N/A | Lock-free atomic load |
| 37 | `soundgig_android_machine_code` | Null `android_id` / `out_buf` -> `0` | `android_id <= 64` bytes; `out_cap` leaves room for NUL or no write | Opaque native machine code; raw platform id never returned | Control / UI thread |
| 38 | `soundgig_license_entitlement_json` | Null `vault_json` / `machine_code` / `out_buf` -> `0` | Vault JSON `<= 128 KiB`, Machine Code `<= 64` bytes, output `<= 16 KiB` | Strict schema + signature verification in shared native code; malformed vault degrades to Free | Control / UI thread; no network |
| 39 | `soundgig_recorder_start` | Null `ptr` / `path` -> `false` | `cstr_bounded(..., 4096)`, empty path -> `false` | Valid UTF-8 path; stops any prior session before starting new `WavRecordingSession` | Control thread; audio callback pushes lock-free to `rtrb` tap |
| 40 | `soundgig_recorder_stop` | Null `ptr` -> `false` | N/A | Returns `true` if an active session was stopped and flushed | Control thread; header flush & writer join run off-RT |
| 41 | `soundgig_set_drone_profile` | `ptr == null` = no-op | `profile.min(11)` (12 Tonic Drone profiles) | N/A | Lock-free SPSC ring via `EngineHandle` |
| 42 | `soundgig_register_user_banks_dir` | Null `ptr` / `dir` = no-op | `cstr_bounded(..., 4096)` | Creates dir if missing; scans `user_*.sgig` IDs | Control / IO thread; cached & replayed before patch replay on Oboe recreation |
| 43 | `soundgig_list_user_banks` | Null `ptr` / `out_buf` -> `0` | `out_cap == 0` -> `0`; writes `<= out_cap - 1` + NUL | JSON array of validated `user_*` banks | Control / IO thread |
| 44 | `soundgig_list_sf2_presets` | Null `path` / `out_buf` -> `0` | `path <= 4096`, file `<= 128 MiB`, `out_cap == 0` -> `0` | RIFF/sfbk header check; JSON array | Control / IO thread |
| 45 | `soundgig_import_user_sound` | Null `ptr` / `out_buf` -> `0` | `src_path <= 4096`, `kind <= 16`, `name <= 128`, file `<= 128 MiB` | Strict slug + SF2/WAV validation; writes `user_*.sgig` | Control / IO thread; evicts old cache entry via `deferred_drops` |
| 46 | `soundgig_delete_user_bank` | Null `ptr` / `id` -> `false` | `id <= 128`, strictly `user_[a-z0-9_]+` | Canonical path containment check inside `user_banks_dir` | Control / IO thread; evicts via `deferred_drops` |
| 47 | `soundgig_set_cue_routing` | `ptr == null` = no-op | `bool` flags | `click_bpm` (`40..=240`, `120`), `click_gain` (`0..=1.0`, `0.5`) | Lock-free SPSC ring via `EngineHandle` |
| 48 | `soundgig_set_speaker_relief` | `ptr == null` = no-op | `bool` | N/A | Lock-free SPSC ring via `EngineHandle`; opt-in (OFF by default), cached & replayed across Oboe `startLocked()` |


## Patch & FX Concurrency Contract

- `EngineCommand::SetFx` is the sole owner of live `patch.fx` and `master_gain` on the native audio path. `soundgig_sync_studio_patch` (Android) and `sg_sync_patch` / `apply_current_patch` / `EngineSnapshot::restore` (Windows Tauri) call `EngineHandle::swap_patch_preserve_fx(...)` (`EngineCommand::SwapPatchPreserveFx`) so asynchronous patch loads cannot revert a newer `SetFx` or `SetMasterVolume` already applied on the RT thread.
- Every FFI setter modifying `master_gain` or `fx` acquires mutexes in strict order **`master_gain -> fx`** and holds `fx` across `sg.handle.set_fx(...)` so the cached state and SPSC ring order cannot diverge.
- `android/app/src/main/cpp/oboe_engine.cpp` enforces lock order **`mMutex -> mEngineLock -> mCacheMutex`**, never holds `mCacheMutex` across Rust FFI calls, and never acquires `mMutex` or `mCacheMutex` in `onAudioReady()`. Stream recreation replays `available_banks`, `user_banks_dir` (before patch replay), patch JSON, FX JSON, `master_gain`, `performance`, `arp`, `drone`, and `cue_routing`. Malformed patch/FX JSON rejected by FFI never overwrites the cached strings.

## Panic & Unwind Policy

- No exported symbol uses `catch_unwind`. Production paths return sentinel values (`false`, `0`, no-op) on bad input instead of panicking; every `unwrap()`/`expect()` in `soundgig-ffi` lives in `#[cfg(test)]` code.
- Rust 1.81+ aborts the process when a panic would unwind out of an `extern "C"` function, so an unexpected internal panic is a **hard process abort — not undefined behavior and not a recoverable error**. On Android this surfaces as a native crash (tombstone); no panic ever reaches the JVM as an exception.
- The release profile deliberately does not set `panic = "abort"` workspace-wide (it would also change host/Tauri/test behavior). If recoverable error reporting is ever required for a specific symbol, wrap that symbol's body in `std::panic::catch_unwind` and return its documented failure sentinel. Do this only with owner approval, and never on `soundgig_engine_render` (real-time path).

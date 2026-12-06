# Audio-symptom evidence template

Use this for owner reports of crackle, static, noise, clicks, or unexpected coloration. Fill every field you can before proposing code changes. This is read-only evidence capture — no DSP edits.

## 0. Minimum viable check — do this first

Do **not** ask the owner for a patch inventory, exact IDs, raw metadata, device logs, or a new APK download. A family-level report such as “DeepRoads / R&B EP / Stage EP” or “some combis” is enough; derive representative identities from `assets/triton_programs.json` and `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` §2.7.

If the owner volunteers a pitch/polyphony pattern or cross-output comparison, record it in the investigation doc and **do not ask for any further check**. The current report is lower keys and 3 held keys worse, 1–2 keys clean, “not FX,” with the Xiaomi Pad 6 speaker noisy and a midrange Samsung speaker clean. This is sufficient to prioritize output/transducer interaction analysis (`untracked/docs/...` §§2.8, 2.12). Otherwise, on one already-installed patch from the family, hold the same chord, tap **FX OFF**, and ask only: **“gone” or “still there?”** Repeat once on one combi. Sections 1–6 below are developer-controlled or deferred and are needed only if these minimal observations are ambiguous.

## 1. Identity and reproduction (deferred unless §0 is ambiguous)

- Mode: packaged Windows / packaged Android / browser-only
- Exact patch identity: combi ID/name, Triton bank and program ID/name, M1 / EOS / UserBank / VA / single mode, `customPatchId`
- Raw metadata: `ifx`, `mfx`, `name`, `category`, and every layer `fx` tag
- Build identity: APK SHA-256 or Windows asset hash, app version, build number
- Exact sequence: cold boot → selected patch → heard noise → `FX OFF` / `RESET` / `RECALL` / `PANIC` → result
- Is it continuous with no keys held, or a decaying tail / one-shot?

## 2. FX rack state

- Chip text: `PATCH FX: FACTORY` / `PATCH FX: SAVED` / `PATCH FX: MODIFIED` / `PATCH FX: OFF`
- FX power state; enabled state and values for Vinyl LoFi, Tape Sat, Reverb, Delay, Dub Echo, Compressor, Chorus
- Relevant localStorage keys: `soundgig_patch_fx_memories_v1`, `soundgig_active_patch_id`
- Resolved FX memory key using the priority rules in `studio/src/storage/fx-patch-memory.js`
- Which of `FACTORY RESET` / `RECALL` / `SAVE NEW` / `UPDATE SAVED` / `FX OFF→ON` were used?

## 3. Continuous sources

- Tonic drone, looper, media player, demo station, groove player, chord pads
- Was Radio Static / `fx_vinyl_crackle` tapped?

## 4. Runtime

- Android: device model, OS version, Oboe API (`AAudio` vs `OpenSLES`), frames/burst, configured buffer, sample rate from the `Oboe started` logcat line
- Windows: WASAPI device, buffer period, sample rate
- Any device or output switch immediately before the symptom?

## 5. Deferred full A/B matrix — only if §0 is ambiguous

| Action | If noise disappears | If noise remains |
|---|---|---|
| `FX OFF` | Mirrored FX config is implicated, assuming `sg_sync_fx` succeeded | Check silent FX sync failure, or one-shot / drone / looper / media |
| `FX RESET` | Current UI snapshot/config is implicated; RESET queues a fresh sync | Persistent native state or non-FX source |
| `FX RECALL` after RESET | If it returns, suspect FX memory key collision or metadata LoFi | Not snapshot-driven |
| `PANIC` | Voice / one-shot / timer source | Native FX state, drone / looper / media, or stale config |
| Combi `applyPreset()` vs Triton IFX/MFX direct staging | Different outcomes implicate transaction gaps/ordering | Common state/config path remains likely |
| LoFi/crackle program → clean program | Lingering noise implicates stale native state/ordering | Noise only on the LoFi program implicates metadata-driven LoFi |
| Cold start vs Oboe stream/device restart | Noise only after restart implicates cached FX reapply | Persistent in-session state/config |

Use existing controls only (`studio/src/components/fx-rack-ui.js`, `studio/src/audio/multi-layer-engine.js` panic path). Do not rely on `audioCore.startDiagRecord()` for packaged Android — it taps Web Audio post-safety-clip, while native output bypasses that graph.

## 6. Control-plane instrumentation points

At these boundaries only — no per-sample logging:

1. `studio/src/audio/rust-native-bridge.js` — final FX payload fields: `lofi_amount`, `tape_sat`, `reverb_mix`, `delay_mix`, `delay_feedback`, `chorus_mix`, `drive_amount`, `formant_mix`, `comp_amount`; queue time and generation token.
2. `studio/src/audio/rust-native-bridge.js` — patch payload: name, layer IDs, `vaProgId`, instrument IDs, `fxBypass`.
3. `android/app/src/main/java/com/soundgig/app/MainActivity.kt` — log the boolean from `NativeAudio.setFxJson()` (currently ignored) and patch enqueue/dequeue sequence.
4. `android/app/src/main/cpp/oboe_engine.cpp` — cached patch/FX JSON updates, engine pointer, sample rate.
5. `crates/soundgig-ffi/src/lib.rs` — parsed `FxConfig`, cached `sg.fx` copied into new patches, `set_fx` command sequence.
6. `crates/soundgig-core/src/engine.rs` — `SwapPatch` / `SetFx` / `Panic` sequence numbers; confirm FX buffers are not cleared.
7. For a pitch/polyphony pattern, add low-rate note-path fields only: `noteOn` note/velocity at `rust-native-bridge.js:180-193`; final native layer key ranges, `oct`/transpose, and gain at `:354-434`; JNI note command at `MainActivity.kt:496-498` / `oboe_engine.cpp:385-390`; `active_voices`, resolved sample root/rate, `phase_inc`, and `poly_scale` at `engine.rs:771-810`, `:1178-1241`. Never log per sample.

Full source evidence and interpretation rules are in `untracked/docs/261130_Android_FX_Static_Noise_Investigation.md` (§§2.8–2.9 for the current note-path lead).

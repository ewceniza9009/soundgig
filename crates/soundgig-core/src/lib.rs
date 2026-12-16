pub mod arpeggiator;
pub mod dsp;
pub mod engine;
pub mod looper;
pub mod performance;
pub mod recorder;
pub mod sgig;
pub mod tonic_drone;
pub mod voice;

pub use arpeggiator::{ArpConfig, ArpDivision};
pub use dsp::{finite_clamp, sanitize_fx, FxConfig, MAX_MASTER_GAIN};
pub use engine::{
    sanitize_host_buffer_frames, Engine, EngineCommand, EngineHandle, LayerConfig, LayerSource,
    PatchState, TelemetrySnapshot, MAX_LAYERS, MAX_SUPPORTED_FRAMES, SUPPORTED_HOST_BUFFER_FRAMES,
};
pub use looper::LooperState;
pub use performance::{quantize_note_to_scale, ArpPattern, ScaleType, VelocityCurve};
pub use rtrb;
pub use sgig::{
    encode_pcm16, expected_payload_bytes, f32_to_pcm16_vec, load_sgig_file,
    resample_linear_interleaved, validate_sample_rate, write_sgig_file, BankMeta, DecodedSample,
    LoadedBank, SampleCodec, SampleEntryMeta, SgigError, CANONICAL_BANK_SAMPLE_RATE,
    MAX_SAMPLE_RATE, MIN_SAMPLE_RATE,
};
pub use voice::{VaPatchConfig, VaWaveform};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sgig::{decode_ima_adpcm, encode_ima_adpcm};

    #[test]
    fn ima_adpcm_roundtrip() {
        let frames = 1024;
        let pcm: Vec<f32> = (0..frames).map(|i| (i as f32 * 0.05).sin() * 0.6).collect();
        let encoded = encode_ima_adpcm(&pcm, 1);
        let decoded = decode_ima_adpcm(&encoded, 1, frames);
        assert_eq!(decoded.len(), frames);
        let rms_err: f32 = (pcm
            .iter()
            .zip(decoded.iter())
            .skip(16)
            .map(|(a, b)| (a - b) * (a - b))
            .sum::<f32>()
            / (frames - 16) as f32)
            .sqrt();
        assert!(rms_err < 0.02, "ADPCM RMS error too high: {rms_err}");
    }

    #[test]
    fn engine_renders_va_and_patch_remain() {
        let (mut engine, handle) = Engine::new(48000.0);
        handle.note_on(60, 100);
        let mut buf = vec![0.0_f32; 512 * 2];
        engine.render(&mut buf);
        let rms: f32 = (buf.iter().map(|x| x * x).sum::<f32>() / buf.len() as f32).sqrt();
        assert!(rms > 0.01, "Expected audible VA output, got rms={rms}");
        assert_eq!(handle.telemetry.snapshot().active_voices, 1);

        // Swap patch while note 60 is held (Patch Remain)
        let next_patch = PatchState {
            name: "Second Patch".into(),
            ..Default::default()
        };
        handle.swap_patch(next_patch);
        handle.note_on(64, 100);
        engine.render(&mut buf);
        assert_eq!(handle.telemetry.snapshot().active_voices, 2);

        handle.panic();
        engine.render(&mut buf);
        assert_eq!(handle.telemetry.snapshot().active_voices, 0);
    }

    #[test]
    fn looper_and_wav_recorder_roundtrip() {
        let tmp_wav = std::env::temp_dir().join("soundgig_test_rec.wav");
        let _ = std::fs::remove_file(&tmp_wav);

        let (mut engine, handle) = Engine::new(48000.0);
        let (session, tx, active) =
            recorder::WavRecordingSession::start(&tmp_wav, 48000).expect("start wav session");
        handle.start_recorder(tx, active);

        // Start looper recording while playing a note
        handle.looper_rec_play();
        handle.note_on(60, 110);
        let mut buf = vec![0.0_f32; 1024 * 2];
        for _ in 0..8 {
            engine.render(&mut buf);
        }
        assert_eq!(
            handle.telemetry.snapshot().looper_state,
            LooperState::Recording as u8
        );

        // Switch looper to playback, release key, verify loop audio continues
        handle.looper_rec_play();
        handle.note_off(60);
        for _ in 0..4 {
            engine.render(&mut buf);
        }
        assert_eq!(
            handle.telemetry.snapshot().looper_state,
            LooperState::Playing as u8
        );
        let loop_rms: f32 = (buf.iter().map(|x| x * x).sum::<f32>() / buf.len() as f32).sqrt();
        assert!(
            loop_rms > 0.005,
            "Expected audible looper playback, got {loop_rms}"
        );

        handle.stop_recorder();
        engine.render(&mut buf);
        drop(session);

        let bytes = std::fs::read(&tmp_wav).expect("read recorded wav");
        assert!(
            bytes.len() > 44,
            "Expected WAV header + PCM samples, got {} bytes",
            bytes.len()
        );
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let _ = std::fs::remove_file(&tmp_wav);
    }

    #[test]
    fn pcm16_roundtrip_and_sustain_loop_wrap() {
        use crate::sgig::{decode_pcm16, encode_pcm16, DecodedSample};
        use crate::voice::Voice;
        use std::sync::Arc;

        // 1. PCM16 lossless roundtrip accuracy
        let frames = 200;
        let pcm: Vec<f32> = (0..frames)
            .map(|i| {
                // Place loud signal in [0..100] and complete silence after loop_end=100
                if i < 100 {
                    ((i as f32) * 0.2).sin() * 0.8
                } else {
                    0.0
                }
            })
            .collect();
        let enc = encode_pcm16(&pcm);
        let dec = decode_pcm16(&enc);
        assert_eq!(dec.len(), frames);
        let max_err = pcm
            .iter()
            .zip(dec.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f32, f32::max);
        assert!(max_err < 1e-4, "PCM16 max error too high: {max_err}");

        // 2. Sustain loop wraps at loop_end (100), never playing silent decay tail [100..200]
        let sample = DecodedSample {
            meta: SampleEntryMeta {
                name: "loop_test".into(),
                root_note: 60,
                key_low: 0,
                key_high: 127,
                vel_low: 1,
                vel_high: 127,
                sample_rate: 48000,
                channels: 1,
                frames: frames as u32,
                loop_start: Some(20),
                loop_end: Some(100),
                codec: SampleCodec::Pcm16,
                data_offset: 0,
                data_len: 0,
            },
            pcm: Arc::new(f32_to_pcm16_vec(&dec)),
        };
        let mut v = Voice::default();
        let _ = v.start_pcm(
            &sample, 60, 60, 127, 0, 1.0, 0.0, 19000.0, 0.001, 0.5, 48000.0, 1,
        );
        // Render 400 samples (past loop_end=100 multiple times and well past frames=200)
        for step in 0..400 {
            let (l, _r) = v.render_sample(1.0, 1.0, false);
            assert!(v.active, "looping voice deactivated at step {step}");
            if step > 10 {
                assert!(
                    v.pos < 100.5,
                    "voice entered post-loop silent tail: pos={} at step={}",
                    v.pos,
                    step
                );
                let _ = l;
            }
        }
    }

    #[test]
    fn midi_cc_sostenuto_soft_expression_and_held_note_telemetry() {
        let (mut engine, handle) = Engine::new(48000.0);
        let mut buf = vec![0.0_f32; 512 * 2];

        // Hold C4 (60), engage Sostenuto (CC66), release C4, then play & release E4 (64)
        handle.note_on(60, 100);
        engine.render(&mut buf);
        assert!(handle.telemetry.snapshot().is_note_held(60));
        assert!(!handle.telemetry.snapshot().is_note_held(64));

        handle.sostenuto(true);
        handle.note_off(60);
        handle.note_on(64, 100);
        engine.render(&mut buf);
        assert!(!handle.telemetry.snapshot().is_note_held(60));
        assert!(handle.telemetry.snapshot().is_note_held(64));

        handle.note_off(64);
        // Render long enough for E4's normal release (0.55s) to finish while C4 stays sostenuto-held
        for _ in 0..80 {
            engine.render(&mut buf);
        }
        assert_eq!(
            handle.telemetry.snapshot().active_voices,
            1,
            "Sostenuto should keep C4 active while E4 released"
        );

        // Expression=0.0 + Soft Pedal + Mod Wheel should keep output finite and smoothly attenuated
        handle.soft_pedal(true);
        handle.mod_wheel(0.8);
        handle.expression(0.0);
        for _ in 0..30 {
            engine.render(&mut buf);
        }
        assert!(buf.iter().all(|s| s.is_finite()));
        let quiet_rms = (buf.iter().map(|x| x * x).sum::<f32>() / buf.len() as f32).sqrt();
        assert!(
            quiet_rms < 0.05,
            "Expected expression=0 to attenuate output, got {quiet_rms}"
        );

        // Release sostenuto -> C4 should release and drop to 0 voices
        handle.sostenuto(false);
        for _ in 0..90 {
            engine.render(&mut buf);
        }
        assert_eq!(handle.telemetry.snapshot().active_voices, 0);
    }

    #[test]
    fn layer_fx_bypass_isolates_dry_layer_from_insert_fx() {
        let (mut engine, handle) = Engine::new(48000.0);
        let heavy_fx = FxConfig {
            drive_amount: 0.95,
            formant_mix: 0.9,
            reverb_mix: 0.0,
            chorus_mix: 0.0,
            ..Default::default()
        };

        // Render layer with fx_bypass = false (through heavy drive + talkbox)
        let mut p_wet = PatchState {
            name: "Wet".into(),
            layers: vec![LayerConfig {
                name: "Lead".into(),
                enabled: true,
                fx_bypass: false,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Sine)),
                ..Default::default()
            }],
            fx: heavy_fx,
        };
        handle.swap_patch(p_wet.clone());
        handle.note_on(60, 100);
        let mut buf_wet = vec![0.0_f32; 1024 * 2];
        engine.render(&mut buf_wet);

        // Render identical layer with fx_bypass = true (bypasses insert FX)
        let (mut engine_dry, handle_dry) = Engine::new(48000.0);
        p_wet.layers[0].fx_bypass = true;
        handle_dry.swap_patch(p_wet);
        handle_dry.note_on(60, 100);
        let mut buf_dry = vec![0.0_f32; 1024 * 2];
        engine_dry.render(&mut buf_dry);

        assert!(buf_wet.iter().all(|s| s.is_finite()) && buf_dry.iter().all(|s| s.is_finite()));
        let diff: f32 = buf_wet
            .iter()
            .zip(buf_dry.iter())
            .map(|(a, b)| (a - b).abs())
            .sum::<f32>()
            / buf_wet.len() as f32;
        assert!(
            diff > 0.01,
            "Expected fx_bypass layer to differ cleanly from insert-FX layer, diff={diff}"
        );
    }

    #[test]
    fn studio_fx_and_unison_va_render_clean_finite_audio() {
        let (mut engine, handle) = Engine::new(48000.0);
        let mut va = VaPatchConfig::from_waveform(VaWaveform::Saw);
        va.unison_detune = 0.01;
        va.filter_env_amt = 3500.0;
        va.filter_env_decay_s = 0.25;
        va.lfo_rate_hz = 4.0;
        va.lfo_filter_depth = 1200.0;
        let patch = PatchState {
            name: "Studio FX Test".into(),
            layers: vec![LayerConfig {
                name: "SuperSaw".into(),
                enabled: true,
                source: LayerSource::Va(va),
                cutoff_hz: 2400.0,
                ..Default::default()
            }],
            fx: FxConfig {
                drive_amount: 0.35,
                tape_sat: 0.3,
                lofi_amount: 0.25,
                phaser_mix: 0.4,
                rotary_speed: 0.65,
                autopan_depth: 0.35,
                tremolo_depth: 0.2,
                chorus_mix: 0.45,
                delay_mix: 0.3,
                reverb_mix: 0.4,
                shimmer_mix: 0.5,
                eq_low_db: 2.0,
                eq_mid_db: 1.5,
                eq_high_db: 2.5,
                comp_amount: 0.4,
                formant_mix: 0.5,
                ..Default::default()
            },
        };
        handle.swap_patch(patch);
        handle.note_on(60, 110);
        handle.note_on(67, 100);
        let mut buf = vec![0.0_f32; 2048 * 2];
        engine.render(&mut buf);
        assert!(
            buf.iter().all(|s| s.is_finite()),
            "NaN/Inf detected in FX output!"
        );
        let rms = (buf.iter().map(|s| s * s).sum::<f32>() / buf.len() as f32).sqrt();
        assert!(rms > 0.01 && rms < 1.0, "Unexpected studio FX RMS: {rms}");
    }

    #[test]
    fn deferred_drop_reclaims_off_thread_and_tracks_command_overflow() {
        use std::sync::Arc;
        let (mut engine, handle) = Engine::new(48000.0);
        let bank = Arc::new(LoadedBank {
            meta: BankMeta {
                id: "gc_test".into(),
                name: "GC Test".into(),
                category: "Test".into(),
                samples: Vec::new(),
            },
            samples: Vec::new(),
        });
        let weak = Arc::downgrade(&bank);
        let patch = PatchState {
            name: "GC Patch".into(),
            layers: vec![LayerConfig {
                name: "Layer".into(),
                enabled: true,
                source: LayerSource::Bank(bank),
                ..Default::default()
            }],
            fx: FxConfig::default(),
        };
        handle.swap_patch(patch);
        let mut buf = vec![0.0_f32; 128 * 2];
        engine.render(&mut buf);
        assert!(weak.upgrade().is_some());

        // Swap out the patch on the audio thread: bank MUST stay alive in GC queue until drained off-thread!
        handle.swap_patch(PatchState::default());
        engine.render(&mut buf);
        assert!(
            weak.upgrade().is_some(),
            "Old patch Arc should be deferred to off-thread GC queue, not dropped in render()"
        );
        handle.drain_garbage();
        assert!(
            weak.upgrade().is_none(),
            "drain_garbage() must reclaim deferred Arc off the audio thread"
        );

        // Overflow command ring without rendering and verify dropped_commands telemetry increments
        for _ in 0..2200 {
            handle.note_off(60);
        }
        assert!(
            handle.telemetry.snapshot().dropped_commands > 0,
            "Expected dropped_commands > 0 on ring overflow"
        );
        assert_eq!(
            handle.telemetry.snapshot().rt_gc_drops,
            0,
            "Normal GC traffic must never trigger audio-thread drop fallback"
        );
    }

    #[test]
    fn voice_steal_and_panic_defer_pcm_drops_off_thread() {
        use std::sync::Arc;
        let (mut engine, handle) = Engine::new(48000.0);
        let pcm = Arc::new(vec![12000_i16; 512]);
        let weak_pcm = Arc::downgrade(&pcm);
        let bank = Arc::new(LoadedBank {
            meta: BankMeta {
                id: "steal_test".into(),
                name: "Steal Test".into(),
                category: "Test".into(),
                samples: vec![SampleEntryMeta {
                    name: "c4".into(),
                    root_note: 60,
                    key_low: 0,
                    key_high: 127,
                    vel_low: 1,
                    vel_high: 127,
                    sample_rate: 48000,
                    channels: 1,
                    frames: 512,
                    loop_start: Some(32),
                    loop_end: Some(480),
                    codec: SampleCodec::Pcm16,
                    data_offset: 0,
                    data_len: 0,
                }],
            },
            samples: vec![DecodedSample {
                meta: SampleEntryMeta {
                    name: "c4".into(),
                    root_note: 60,
                    key_low: 0,
                    key_high: 127,
                    vel_low: 1,
                    vel_high: 127,
                    sample_rate: 48000,
                    channels: 1,
                    frames: 512,
                    loop_start: Some(32),
                    loop_end: Some(480),
                    codec: SampleCodec::Pcm16,
                    data_offset: 0,
                    data_len: 0,
                },
                pcm,
            }],
        });
        let patch = PatchState {
            name: "PCM Patch".into(),
            layers: vec![LayerConfig {
                name: "PCM".into(),
                enabled: true,
                source: LayerSource::Bank(bank),
                ..Default::default()
            }],
            fx: FxConfig::default(),
        };
        handle.swap_patch(patch);
        handle.note_on(60, 110);
        let mut buf = vec![0.0_f32; 128 * 2];
        engine.render(&mut buf);

        // Swap to VA patch, drain old patch off-thread, then trigger Panic on audio thread:
        // active voice's PCM Arc must be deferred to GC ring, NOT dropped inside render().
        handle.swap_patch(PatchState::default());
        engine.render(&mut buf);
        handle.drain_garbage();
        assert!(
            weak_pcm.upgrade().is_some(),
            "Active voice should still hold PCM Arc"
        );

        handle.panic();
        engine.render(&mut buf);
        assert!(
            weak_pcm.upgrade().is_some(),
            "Panic must defer voice PCM Arc to GC ring rather than dropping on audio thread"
        );
        handle.drain_garbage();
        assert!(
            weak_pcm.upgrade().is_none(),
            "drain_garbage() must reclaim deferred voice PCM Arc off-thread"
        );
        assert_eq!(handle.telemetry.snapshot().rt_gc_drops, 0);
    }

    #[test]
    fn sgig_writer_and_loader_reject_mismatches_and_tampered_offsets() {
        use crate::sgig::{
            encode_pcm16, load_sgig_file, resample_linear_interleaved, write_sgig_file, BankMeta,
            SampleCodec, SampleEntryMeta, SgigError,
        };
        use std::io::Write;

        let dir = std::env::temp_dir().join("soundgig_core_test_sgig_validation");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let make_entry = |name: &str, rate: u32, ch: u16, frames: u32| SampleEntryMeta {
            name: name.into(),
            root_note: 60,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            sample_rate: rate,
            channels: ch,
            frames,
            loop_start: None,
            loop_end: None,
            codec: SampleCodec::Pcm16,
            data_offset: 0,
            data_len: 0,
        };

        // 1. Header/payload count mismatch must fail with SampleCountMismatch and write no file
        let p_mismatch = dir.join("count_mismatch.sgig");
        let meta_two = BankMeta {
            id: "mismatch".into(),
            name: "Mismatch".into(),
            category: "Test".into(),
            samples: vec![make_entry("a", 48000, 1, 32), make_entry("b", 48000, 1, 32)],
        };
        let one_payload = vec![encode_pcm16(&[0.25_f32; 32])];
        let err = write_sgig_file(&p_mismatch, &meta_two, &one_payload)
            .expect_err("divergent header/payload count must be rejected");
        assert!(matches!(
            err,
            SgigError::SampleCountMismatch {
                expected_samples: 2,
                actual_payloads: 1,
                ..
            }
        ));
        assert!(
            !p_mismatch.exists(),
            "failed validation must never write a partial .sgig file"
        );

        // 2. Payload byte-length mismatch must fail with PayloadLengthMismatch
        let p_len = dir.join("len_mismatch.sgig");
        let meta_one = BankMeta {
            id: "len".into(),
            name: "Len".into(),
            category: "Test".into(),
            samples: vec![make_entry("a", 48000, 2, 32)],
        };
        let wrong_payload = vec![encode_pcm16(&[0.1_f32; 32])]; // mono bytes for stereo header!
        let err_len = write_sgig_file(&p_len, &meta_one, &wrong_payload)
            .expect_err("payload byte-length mismatch must be rejected");
        assert!(matches!(
            err_len,
            SgigError::PayloadLengthMismatch {
                expected_bytes: 128,
                actual_bytes: 64,
                ..
            }
        ));

        // 3. Unsupported sample rate must fail with UnsupportedSampleRate
        let p_rate = dir.join("bad_rate.sgig");
        let meta_rate = BankMeta {
            id: "rate".into(),
            name: "Rate".into(),
            category: "Test".into(),
            samples: vec![make_entry("a", 500_000, 1, 32)],
        };
        let err_rate = write_sgig_file(&p_rate, &meta_rate, &one_payload)
            .expect_err("unsupported sample rate must be rejected");
        assert!(matches!(
            err_rate,
            SgigError::UnsupportedSampleRate {
                sample_rate: 500_000,
                ..
            }
        ));

        // 4. Loader rejects tampered payload offset (manually craft .sgig with bogus offset)
        let p_tampered = dir.join("tampered_offset.sgig");
        let mut tampered_entry = make_entry("a", 48000, 1, 16);
        tampered_entry.data_offset = 12; // non-zero offset for first sample!
        tampered_entry.data_len = 32;
        let tampered_meta = BankMeta {
            id: "tampered".into(),
            name: "Tampered".into(),
            category: "Test".into(),
            samples: vec![tampered_entry],
        };
        let hdr = serde_json::to_vec(&tampered_meta).unwrap();
        let mut f = std::fs::File::create(&p_tampered).unwrap();
        f.write_all(crate::sgig::SGIG_MAGIC).unwrap();
        f.write_all(&(hdr.len() as u32).to_le_bytes()).unwrap();
        f.write_all(&hdr).unwrap();
        f.write_all(&[0u8; 64]).unwrap();
        drop(f);
        let load_err = load_sgig_file(&p_tampered).expect_err("loader must reject tampered offset");
        assert!(
            load_err.contains("offset"),
            "expected offset error, got: {load_err}"
        );

        // 5. Linear resampler deterministic 44.1 kHz -> 48 kHz conversion
        let pcm_44k: Vec<f32> = (0..441 * 2).map(|i| (i as f32 * 0.05).sin()).collect();
        let resampled =
            resample_linear_interleaved(&pcm_44k, 2, 44_100, 48_000).expect("resample 44.1->48");
        assert_eq!(resampled.len(), 480 * 2);
        assert!(resampled.iter().all(|s| s.is_finite()));
        assert!(resample_linear_interleaved(&pcm_44k, 2, 4_000, 48_000).is_ok());
        assert!(resample_linear_interleaved(&pcm_44k, 2, 3_999, 48_000).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}

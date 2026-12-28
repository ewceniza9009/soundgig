//! Deterministic DSP CPU-Budget & Worst-Case Polyphony Audit.
//!
//! Renders an 8-layer Combi (4 PCM + 4 VA layers) with the full FX chain active
//! under heavy polyphony (24 simultaneous held notes) at 48 kHz / 128-frame blocks,
//! asserting:
//! - Finite, bounded, non-silent output (no NaN/Inf/DC blowup)
//! - Render time stays well within the real-time audio callback budget.

use soundgig_core::{
    BankMeta, DecodedSample, Engine, FxConfig, LayerConfig, LayerSource, LoadedBank, PatchState,
    SampleCodec, SampleEntryMeta, VaPatchConfig, VaWaveform,
};
use std::sync::Arc;
use std::time::Instant;

fn make_stress_bank(id: &str) -> Arc<LoadedBank> {
    let frames = 1024usize;
    let pcm: Vec<i16> = (0..frames)
        .map(|i| ((i as f32 * 0.08).sin() * 14000.0) as i16)
        .collect();
    let entry = SampleEntryMeta {
        name: "c4".into(),
        root_note: 60,
        key_low: 0,
        key_high: 127,
        vel_low: 1,
        vel_high: 127,
        sample_rate: 48_000,
        channels: 1,
        frames: frames as u32,
        loop_start: Some(32),
        loop_end: Some(992),
        codec: SampleCodec::Pcm16,
        data_offset: 0,
        data_len: 0,
    };
    Arc::new(LoadedBank {
        meta: BankMeta {
            id: id.into(),
            name: id.into(),
            category: "Stress".into(),
            samples: vec![entry.clone()],
        },
        samples: vec![DecodedSample {
            meta: entry,
            pcm: Arc::new(pcm),
        }],
    })
}

fn make_eight_layer_stress_patch(bank: Arc<LoadedBank>) -> PatchState {
    PatchState {
        name: "8-Layer Combi Stress".into(),
        layers: vec![
            LayerConfig {
                name: "PCM-1".into(),
                enabled: true,
                source: LayerSource::Bank(Arc::clone(&bank)),
                ..Default::default()
            },
            LayerConfig {
                name: "PCM-2".into(),
                enabled: true,
                source: LayerSource::Bank(Arc::clone(&bank)),
                ..Default::default()
            },
            LayerConfig {
                name: "PCM-3".into(),
                enabled: true,
                source: LayerSource::Bank(Arc::clone(&bank)),
                ..Default::default()
            },
            LayerConfig {
                name: "PCM-4".into(),
                enabled: true,
                source: LayerSource::Bank(bank),
                ..Default::default()
            },
            LayerConfig {
                name: "VA-Saw".into(),
                enabled: true,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Saw)),
                ..Default::default()
            },
            LayerConfig {
                name: "VA-Square".into(),
                enabled: true,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Square)),
                ..Default::default()
            },
            LayerConfig {
                name: "VA-Triangle".into(),
                enabled: true,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Triangle)),
                ..Default::default()
            },
            LayerConfig {
                name: "VA-Sine".into(),
                enabled: true,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Sine)),
                ..Default::default()
            },
        ],
        fx: FxConfig {
            drive_amount: 0.3,
            tape_sat: 0.25,
            lofi_amount: 0.1,
            phaser_mix: 0.3,
            rotary_speed: 0.4,
            autopan_depth: 0.2,
            tremolo_depth: 0.2,
            chorus_mix: 0.35,
            delay_mix: 0.25,
            reverb_mix: 0.35,
            shimmer_mix: 0.3,
            eq_low_db: 1.5,
            eq_mid_db: 1.0,
            eq_high_db: 2.0,
            comp_amount: 0.35,
            formant_mix: 0.2,
            ..Default::default()
        },
    }
}

#[test]
fn rt_cpu_budget_eight_layer_combi_full_fx() {
    let sample_rate = 48_000u32;
    let block_frames = 128usize;
    let num_blocks = 64usize; // 8,192 frames = 170.67 ms of stereo audio

    let (mut engine, handle) = Engine::new(sample_rate as f32);
    let bank = make_stress_bank("stress_piano");
    handle.swap_patch(make_eight_layer_stress_patch(bank));

    // Trigger 16 simultaneous held notes across 8 layers (128 voice triggers -> exercises voice stealing)
    for n in 0..16u8 {
        handle.note_on(48 + n * 2, 100);
    }

    let mut out = vec![0.0f32; block_frames * 2];

    // Warm-up 2 blocks so one-time caches/smoothers settle
    for _ in 0..2 {
        engine.render(&mut out);
    }

    let mut peak = 0.0f32;
    let start = Instant::now();
    for _ in 0..num_blocks {
        engine.render(&mut out);
        for &s in &out {
            assert!(
                s.is_finite(),
                "Non-finite sample detected in DSP render: {s}"
            );
            let a = s.abs();
            if a > peak {
                peak = a;
            }
        }
    }
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    let audio_duration_ms = (block_frames * num_blocks) as f64 / (sample_rate as f64) * 1000.0;
    let cpu_ratio = elapsed_ms / audio_duration_ms;

    assert!(
        peak > 1e-4,
        "Expected audible output from 8-layer stress patch, got peak={peak}"
    );
    assert!(
        peak <= 2.5,
        "Output peak exceeded safe ceiling: peak={peak}"
    );

    // Release builds must stay well below 50% of real-time callback budget;
    // unoptimized debug builds get a generous 5.0x ceiling to avoid CI flakes.
    let max_ratio = if cfg!(debug_assertions) { 5.0 } else { 0.50 };
    assert!(
        cpu_ratio < max_ratio,
        "DSP CPU budget exceeded: rendered {audio_duration_ms:.2}ms audio in {elapsed_ms:.2}ms ({:.1}% of RT budget, limit {:.1}%)",
        cpu_ratio * 100.0,
        max_ratio * 100.0,
    );
}

#[test]
fn speaker_relief_off_is_bit_identical_and_on_attenuates_low_end() {
    let sample_rate = 48_000.0f32;
    let (mut eng_default, h_default) = Engine::new(sample_rate);
    let (mut eng_off, h_off) = Engine::new(sample_rate);
    let (mut eng_on, h_on) = Engine::new(sample_rate);

    let bank = make_stress_bank("relief_test");
    let patch_a = PatchState {
        name: "LowBass".into(),
        layers: vec![LayerConfig {
            name: "VA-Sine".into(),
            enabled: true,
            source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Sine)),
            ..Default::default()
        }],
        ..Default::default()
    };
    h_default.swap_patch(patch_a.clone());
    h_off.swap_patch(patch_a.clone());
    h_on.swap_patch(patch_a);
    let _ = bank;

    h_off.set_speaker_relief(false);
    h_on.set_speaker_relief(true);

    // Low bass note C2 (~65.4 Hz) — well below 95 Hz HPF corner
    h_default.note_on(36, 110);
    h_off.note_on(36, 110);
    h_on.note_on(36, 110);

    let mut buf_default = vec![0.0f32; 256];
    let mut buf_off = vec![0.0f32; 256];
    let mut buf_on = vec![0.0f32; 256];

    // Render 20 blocks (~53 ms) so relief smoother settles
    let mut peak_default = 0.0f32;
    let mut peak_on = 0.0f32;
    for blk in 0..20 {
        eng_default.render(&mut buf_default);
        eng_off.render(&mut buf_off);
        eng_on.render(&mut buf_on);
        assert_eq!(
            buf_default, buf_off,
            "Speaker relief OFF must be bit-for-bit identical to default"
        );
        if blk >= 12 {
            for &s in &buf_default {
                peak_default = peak_default.max(s.abs());
            }
            for &s in &buf_on {
                assert!(s.is_finite());
                peak_on = peak_on.max(s.abs());
            }
        }
    }

    assert!(peak_default > 1e-3, "Expected audible bass signal");
    assert!(
        peak_on < peak_default * 0.65,
        "Expected Speaker Relief ON to attenuate 65 Hz bass + headroom: default={peak_default}, on={peak_on}"
    );
}

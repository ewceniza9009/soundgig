//! Deterministic property/fuzz tests (T-2), golden audio regressions (T-4),
//! and 44.1 kHz / 48 kHz sample-rate round-trip verification (PF-3) for `soundgig-core`.

use soundgig_core::recorder::{WavRecorderTap, WavRecordingSession};
use soundgig_core::sgig::{
    encode_ima_adpcm, encode_pcm16, load_sgig_file, resample_linear_interleaved, write_sgig_file,
    BankMeta, SampleCodec, SampleEntryMeta, SgigError, SGIG_MAGIC,
};
use soundgig_core::{
    Engine, FxConfig, LayerConfig, LayerSource, PatchState, VaPatchConfig, VaWaveform,
};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

const GOLDEN_VERSION: &str = "soundgig-core-v2.2.3-golden-r1";

fn fuzz_iters() -> usize {
    std::env::var("SOUNDGIG_FUZZ_ITERS")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(1_000)
}

struct XorShift64(u64);

impl XorShift64 {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            seed
        })
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    #[inline]
    fn next_u8(&mut self) -> u8 {
        (self.next_u64() >> 56) as u8
    }

    #[inline]
    fn next_usize(&mut self, upper: usize) -> usize {
        if upper == 0 {
            0
        } else {
            (self.next_u64() as usize) % upper
        }
    }
}

fn temp_test_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("soundgig_core_{tag}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

/// Compute (rms, peak, dc_offset) over interleaved stereo f32 audio.
fn analyze_audio(buf: &[f32]) -> (f32, f32, f32) {
    assert!(!buf.is_empty());
    let mut sum_sq = 0.0_f64;
    let mut sum = 0.0_f64;
    let mut peak = 0.0_f32;
    for &s in buf {
        assert!(s.is_finite(), "Non-finite sample detected: {s}");
        let a = s.abs();
        if a > peak {
            peak = a;
        }
        sum_sq += (s as f64) * (s as f64);
        sum += s as f64;
    }
    let rms = (sum_sq / buf.len() as f64).sqrt() as f32;
    let dc = (sum / buf.len() as f64).abs() as f32;
    (rms, peak, dc)
}

/// Estimate fundamental frequency of a mono or stereo-left signal via rising zero-crossings.
fn estimate_freq_zero_crossings(interleaved: &[f32], channels: usize, sample_rate: f32) -> f32 {
    let frames = interleaved.len() / channels;
    let mut crossings = Vec::new();
    for f in 1..frames {
        let prev = interleaved[(f - 1) * channels];
        let curr = interleaved[f * channels];
        if prev <= 0.0 && curr > 0.0 {
            let frac = if (curr - prev).abs() > 1e-9 {
                -prev / (curr - prev)
            } else {
                0.0
            };
            crossings.push((f as f32 - 1.0) + frac);
        }
    }
    if crossings.len() < 3 {
        return 0.0;
    }
    let periods = (crossings.len() - 1) as f32;
    let span_samples = crossings[crossings.len() - 1] - crossings[0];
    if span_samples <= 0.0 {
        return 0.0;
    }
    (periods * sample_rate) / span_samples
}

#[test]
fn t2_sgig_parser_and_tampered_offsets_fuzz() {
    let iters = fuzz_iters();
    let dir = temp_test_dir("sgig_fuzz");
    let valid_path = dir.join("valid_seed.sgig");

    let pcm: Vec<f32> = (0..256).map(|i| (i as f32 * 0.08).sin() * 0.6).collect();
    let payload = encode_pcm16(&pcm);
    let meta = BankMeta {
        id: "seed_bank".into(),
        name: "Seed Bank".into(),
        category: "Test".into(),
        samples: vec![SampleEntryMeta {
            name: "c4".into(),
            root_note: 60,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            sample_rate: 48_000,
            channels: 1,
            frames: 256,
            loop_start: Some(32),
            loop_end: Some(224),
            codec: SampleCodec::Pcm16,
            data_offset: 0,
            data_len: 0,
        }],
    };
    write_sgig_file(&valid_path, &meta, &[payload]).expect("write seed sgig");
    let seed_bytes = std::fs::read(&valid_path).expect("read seed sgig");
    assert!(load_sgig_file(&valid_path).is_ok());

    let mut rng = XorShift64::new(0x5616_F022_0001_2026);
    let mut rejected = 0usize;
    let mut accepted = 0usize;
    let fuzz_path = dir.join("mutated.sgig");

    for iter in 0..iters {
        let mut mutated = seed_bytes.clone();
        match iter % 6 {
            0 => {
                // Corrupt magic bytes
                let idx = rng.next_usize(8);
                mutated[idx] ^= 0xFF;
            }
            1 => {
                // Corrupt header length u32
                let fake_len = match rng.next_usize(4) {
                    0 => 0u32,
                    1 => u32::MAX,
                    2 => 32 * 1024 * 1024,
                    _ => (rng.next_u64() as u32) % 4096,
                };
                mutated[8..12].copy_from_slice(&fake_len.to_le_bytes());
            }
            2 => {
                // Truncate file to random length
                let new_len = rng.next_usize(mutated.len());
                mutated.truncate(new_len);
            }
            3 => {
                // Flip 1..=4 bytes inside JSON header or payload
                let flips = 1 + rng.next_usize(4);
                for _ in 0..flips {
                    let pos = rng.next_usize(mutated.len());
                    mutated[pos] ^= 1u8 << rng.next_usize(8);
                }
            }
            4 => {
                // Tamper JSON data_offset / data_len explicitly
                let mut bad_meta = meta.clone();
                bad_meta.samples[0].data_offset = (rng.next_u64() % 128) + 1;
                bad_meta.samples[0].data_len = 512;
                let hdr = serde_json::to_vec(&bad_meta).unwrap();
                mutated.clear();
                mutated.extend_from_slice(SGIG_MAGIC);
                mutated.extend_from_slice(&(hdr.len() as u32).to_le_bytes());
                mutated.extend_from_slice(&hdr);
                mutated.extend_from_slice(&vec![0u8; 640]);
            }
            _ => {
                // Pure random byte buffer
                let len = rng.next_usize(512);
                mutated.resize(len, 0);
                for b in &mut mutated {
                    *b = rng.next_u8();
                }
            }
        }

        let mut f = std::fs::File::create(&fuzz_path).expect("create mutated sgig");
        f.write_all(&mutated).expect("write mutated sgig");
        drop(f);

        match load_sgig_file(&fuzz_path) {
            Ok(bank) => {
                // Any accepted mutation (e.g. a flipped PCM payload byte) must remain structurally sound
                accepted += 1;
                for s in &bank.samples {
                    assert_eq!(
                        s.pcm.len(),
                        (s.meta.frames as usize) * (s.meta.channels as usize)
                    );
                }
            }
            Err(_) => {
                rejected += 1;
            }
        }
    }

    assert!(
        rejected > iters / 2,
        "Expected majority of tampered .sgig inputs to be rejected (rejected={rejected}, accepted={accepted}, iters={iters})"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t2_bank_header_validation_property_fuzz() {
    let iters = fuzz_iters();
    let dir = temp_test_dir("bank_hdr_fuzz");
    let mut rng = XorShift64::new(0xBA4C_4EAD_7777_0002);

    let mut ok_count = 0usize;
    let mut err_count = 0usize;

    for iter in 0..iters {
        let p = dir.join("case.sgig");
        let _ = std::fs::remove_file(&p);

        let frames = 16 + (rng.next_usize(128) as u32);
        let channels: u16 = match iter % 7 {
            0 => 0, // invalid
            1 => 3, // invalid
            _ => 1 + (rng.next_usize(2) as u16),
        };
        let sample_rate: u32 = match iter % 8 {
            0 => 4_000,   // below MIN_SAMPLE_RATE
            1 => 500_000, // above MAX_SAMPLE_RATE
            2 => 44_100,
            _ => 48_000,
        };
        let codec = if iter % 3 == 0 {
            SampleCodec::ImaAdpcm
        } else {
            SampleCodec::Pcm16
        };
        let (loop_start, loop_end) = match iter % 9 {
            0 => (Some(frames / 2), Some(frames / 2)), // invalid le <= ls
            1 => (Some(0), Some(frames + 5)),          // invalid le > frames
            _ => (Some(4), Some(frames - 4)),
        };

        let pcm_len = (frames as usize) * (channels.clamp(1, 2) as usize);
        let pcm: Vec<f32> = (0..pcm_len)
            .map(|i| (i as f32 * 0.05).sin() * 0.5)
            .collect();
        let mut payload = match codec {
            SampleCodec::Pcm16 => encode_pcm16(&pcm),
            SampleCodec::ImaAdpcm => encode_ima_adpcm(&pcm, channels.clamp(1, 2) as usize),
        };

        // Deliberately perturb payload length or count on select iterations
        let mismatch_count = iter % 11 == 0;
        let mismatch_len = iter % 13 == 0;
        if mismatch_len && !payload.is_empty() {
            payload.pop();
        }

        let entry = SampleEntryMeta {
            name: format!("s_{iter}"),
            root_note: 60,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            sample_rate,
            channels,
            frames,
            loop_start,
            loop_end,
            codec,
            data_offset: 0,
            data_len: 0,
        };
        let meta = BankMeta {
            id: format!("bank_{iter}"),
            name: "Fuzz Bank".into(),
            category: "Fuzz".into(),
            samples: if mismatch_count {
                vec![entry.clone(), entry]
            } else {
                vec![entry]
            },
        };

        let expect_valid = !mismatch_count
            && !mismatch_len
            && (1..=2).contains(&channels)
            && (soundgig_core::MIN_SAMPLE_RATE..=soundgig_core::MAX_SAMPLE_RATE)
                .contains(&sample_rate)
            && loop_end.unwrap() > loop_start.unwrap()
            && loop_end.unwrap() <= frames;

        match write_sgig_file(&p, &meta, &[payload]) {
            Ok(()) => {
                assert!(
                    expect_valid,
                    "write_sgig_file unexpectedly accepted invalid bank on iter {iter}"
                );
                let loaded = load_sgig_file(&p).expect("valid written bank must reload");
                assert_eq!(loaded.samples.len(), 1);
                assert_eq!(loaded.samples[0].meta.frames, frames);
                ok_count += 1;
            }
            Err(err) => {
                assert!(
                    !expect_valid,
                    "write_sgig_file unexpectedly rejected valid bank on iter {iter}: {err}"
                );
                assert!(
                    !p.exists(),
                    "failed write_sgig_file must never leave a partial file on disk"
                );
                match err {
                    SgigError::SampleCountMismatch { .. }
                    | SgigError::PayloadLengthMismatch { .. }
                    | SgigError::UnsupportedSampleRate { .. }
                    | SgigError::InvalidChannels { .. }
                    | SgigError::InvalidLoopBounds { .. } => {}
                    other => panic!("unexpected SgigError variant: {other}"),
                }
                err_count += 1;
            }
        }
    }

    assert!(ok_count > 0 && err_count > 0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t2_midi_running_status_byte_stream_to_engine_fuzz() {
    let iters = fuzz_iters();
    let (mut engine, handle) = Engine::new(48_000.0);
    let mut rng = XorShift64::new(0x1D11_57AE_0003_2026);
    let mut running_status: u8 = 0;
    let mut data_buf = [0u8; 2];
    let mut data_len: usize = 0;
    let mut in_sysex = false;
    let mut out = vec![0.0_f32; 64 * 2];

    for iter in 0..iters {
        // Generate small MIDI byte chunks including Running Status, Real-Time, SysEx, and random bytes
        let mut chunk = [0u8; 12];
        if iter % 4 == 0 {
            // Structured Running Status NoteOn + interleaved Real-Time 0xF8 + repeated pairs
            chunk = [
                0x90,
                (36 + (rng.next_u8() % 48)) & 0x7F,
                (64 + (rng.next_u8() % 63)) & 0x7F,
                0xF8,
                (36 + (rng.next_u8() % 48)) & 0x7F,
                0, // NoteOn vel=0 -> NoteOff via Running Status
                0xB0,
                64,
                if iter % 8 == 0 { 127 } else { 0 },
                0xF0,
                0x7E,
                0xF7,
            ];
        } else {
            for slot in &mut chunk {
                *slot = rng.next_u8();
            }
        }

        for &b in &chunk {
            if b >= 0xF8 {
                if b == 0xFF {
                    handle.panic();
                }
                continue;
            }
            if b >= 0xF0 {
                running_status = 0;
                data_len = 0;
                in_sysex = b == 0xF0;
                continue;
            }
            if b >= 0x80 {
                in_sysex = false;
                running_status = b;
                data_len = 0;
                continue;
            }
            if in_sysex || running_status == 0 {
                continue;
            }
            let expected = match running_status & 0xF0 {
                0xC0 | 0xD0 => 1,
                0x80 | 0x90 | 0xA0 | 0xB0 | 0xE0 => 2,
                _ => 0,
            };
            if expected == 0 {
                continue;
            }
            data_buf[data_len] = b & 0x7F;
            data_len += 1;
            if data_len >= expected {
                data_len = 0;
                match running_status & 0xF0 {
                    0x80 => handle.note_off(data_buf[0]),
                    0x90 if data_buf[1] == 0 => handle.note_off(data_buf[0]),
                    0x90 => handle.note_on(data_buf[0], data_buf[1]),
                    0xB0 => match data_buf[0] {
                        1 => handle.mod_wheel(data_buf[1] as f32 / 127.0),
                        11 => handle.expression(data_buf[1] as f32 / 127.0),
                        64 => handle.sustain(data_buf[1] >= 64),
                        66 => handle.sostenuto(data_buf[1] >= 64),
                        67 => handle.soft_pedal(data_buf[1] >= 64),
                        123 => handle.panic(),
                        _ => {}
                    },
                    0xE0 => {
                        let raw = (((data_buf[1] as i16) << 7) | (data_buf[0] as i16)) - 8192;
                        handle.pitch_bend((raw as f32 / 8192.0) * 2.0);
                    }
                    _ => {}
                }
            }
        }

        if iter % 10 == 0 {
            engine.render(&mut out);
            assert!(
                out.iter().all(|s| s.is_finite()),
                "Non-finite audio after MIDI fuzz iter {iter}"
            );
        }
    }

    handle.panic();
    engine.render(&mut out);
    assert!(out.iter().all(|s| s.is_finite()));
}

#[test]
fn t2_wav_recorder_tap_swap_determinism_fuzz() {
    // Scale swaps cleanly (100 for PRs, 250 for nightly) with zero sleep() calls
    let swaps = if fuzz_iters() >= 10_000 { 250 } else { 100 };
    let dir = temp_test_dir("recorder_swap_fuzz");
    let wav_path = dir.join("deterministic_swaps.wav");

    let (session, tx0, active0) =
        WavRecordingSession::start(&wav_path, 48_000).expect("start wav session");
    let mut tap = WavRecorderTap::inactive();
    let _ = tap.set_tap(tx0, active0);

    let mut rng = XorShift64::new(0xAEC0_5AAF_0004_2026);
    let mut expected_frames: usize = 0;

    for swap_idx in 0..swaps {
        let seg_frames = 16 + rng.next_usize(64);
        for f in 0..seg_frames {
            let s = (((swap_idx + f) % 64) as f32 / 64.0) * 0.5 - 0.25;
            tap.push_stereo(s, -s);
            expected_frames += 1;
        }
        let (next_tx, next_active) = session.reattach_tap();
        let _ = tap.set_tap(next_tx, next_active);
        session
            .wait_for_reattach()
            .expect("deterministic reattach acknowledgement must succeed");
    }

    let _ = tap.stop();
    session.stop();

    let bytes = std::fs::read(&wav_path).expect("read wav");
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    let data_bytes = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]) as usize;
    let expected_bytes = expected_frames * 4;
    assert_eq!(
        data_bytes, expected_bytes,
        "Recorder lost samples across {swaps} deterministic swaps"
    );
    assert_eq!(bytes.len(), 44 + expected_bytes);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t4_golden_canonical_va_patches_deterministic_bounds() {
    struct GoldenCase {
        label: &'static str,
        notes: &'static [u8],
        patch: PatchState,
        rms_min: f32,
        rms_max: f32,
        peak_min: f32,
        peak_max: f32,
        max_dc: f32,
    }

    let make_layer = |name: &str, va: VaPatchConfig, cutoff_hz: f32| LayerConfig {
        name: name.into(),
        enabled: true,
        source: LayerSource::Va(va),
        cutoff_hz,
        ..Default::default()
    };

    let mut saw_lead = VaPatchConfig::from_waveform(VaWaveform::Saw);
    saw_lead.unison_detune = 0.006;
    saw_lead.attack_s = 0.005;
    saw_lead.release_s = 0.25;

    let mut warm_pad = VaPatchConfig::from_waveform(VaWaveform::Triangle);
    warm_pad.osc2 = VaWaveform::Sine;
    warm_pad.attack_s = 0.03;
    warm_pad.cutoff_hz = 2200.0;

    let mut sine_bass = VaPatchConfig::from_waveform(VaWaveform::Sine);
    sine_bass.osc2 = VaWaveform::Sine;
    sine_bass.r2 = 0.5;
    sine_bass.attack_s = 0.004;

    let dry_fx = FxConfig {
        reverb_mix: 0.0,
        chorus_mix: 0.0,
        delay_mix: 0.0,
        master_gain: 0.90,
        ..Default::default()
    };

    let cases = [
        GoldenCase {
            label: "Saw Lead",
            notes: &[60],
            patch: PatchState {
                name: "Golden Saw Lead".into(),
                layers: vec![make_layer("Saw Lead", saw_lead, 4200.0)],
                fx: dry_fx,
            },
            // Golden reference (soundgig-core-v2.2.3-golden-r1): rms=0.04750, peak=0.13766
            rms_min: 0.038,
            rms_max: 0.058,
            peak_min: 0.110,
            peak_max: 0.170,
            max_dc: 0.01,
        },
        GoldenCase {
            label: "Warm Pad",
            notes: &[60, 64, 67],
            patch: PatchState {
                name: "Golden Warm Pad".into(),
                layers: vec![make_layer("Warm Pad", warm_pad, 2200.0)],
                fx: FxConfig {
                    reverb_mix: 0.15,
                    chorus_mix: 0.20,
                    master_gain: 0.85,
                    ..dry_fx
                },
            },
            // Golden reference (soundgig-core-v2.2.3-golden-r1): rms=0.08919, peak=0.24709
            rms_min: 0.072,
            rms_max: 0.108,
            peak_min: 0.200,
            peak_max: 0.300,
            max_dc: 0.01,
        },
        GoldenCase {
            label: "Sine Bass",
            notes: &[36],
            patch: PatchState {
                name: "Golden Sine Bass".into(),
                layers: vec![make_layer("Sine Bass", sine_bass, 1800.0)],
                fx: dry_fx,
            },
            // Golden reference (soundgig-core-v2.2.3-golden-r1): rms=0.07594, peak=0.15181
            rms_min: 0.060,
            rms_max: 0.092,
            peak_min: 0.120,
            peak_max: 0.185,
            max_dc: 0.01,
        },
    ];

    let frames = 4096usize;
    let render_once = |case: &GoldenCase| -> (Vec<f32>, f64) {
        let (mut eng, handle) = Engine::new(48_000.0);
        handle.swap_patch(case.patch.clone());
        for &n in case.notes {
            handle.note_on(n, 105);
        }
        let mut buf = vec![0.0_f32; frames * 2];
        let t0 = Instant::now();
        eng.render(&mut buf);
        let elapsed_us = t0.elapsed().as_secs_f64() * 1_000_000.0;
        (buf, elapsed_us)
    };

    for case in &cases {
        let (buf_a, us_a) = render_once(case);
        let (buf_b, _) = render_once(case);
        assert_eq!(
            buf_a, buf_b,
            "[{GOLDEN_VERSION}] Golden patch '{}' is not bit-exact deterministic!",
            case.label
        );
        let (rms, peak, dc) = analyze_audio(&buf_a);
        let us_per_voice_block = us_a / (case.notes.len() as f64);
        println!(
            "[T-4/T-5 {GOLDEN_VERSION}] patch='{}' rms={rms:.5} peak={peak:.5} dc={dc:.5} render_4096f_us={us_a:.1} us_per_voice={us_per_voice_block:.1}",
            case.label
        );
        assert!(
            rms >= case.rms_min && rms <= case.rms_max,
            "[{GOLDEN_VERSION}] '{}' RMS {rms:.5} out of golden bounds [{}, {}]",
            case.label,
            case.rms_min,
            case.rms_max
        );
        assert!(
            peak >= case.peak_min && peak <= case.peak_max,
            "[{GOLDEN_VERSION}] '{}' peak {peak:.5} out of golden bounds [{}, {}]",
            case.label,
            case.peak_min,
            case.peak_max
        );
        assert!(
            dc <= case.max_dc,
            "[{GOLDEN_VERSION}] '{}' DC offset {dc:.5} exceeds max {}",
            case.label,
            case.max_dc
        );
    }
}

#[test]
fn pf3_sample_rate_44k_and_48k_sgig_playback_and_resampling_pitch_accuracy() {
    let dir = temp_test_dir("pf3_samplerate");
    let target_hz = 440.0_f32;

    for bank_rate in [44_100_u32, 48_000_u32] {
        let frames = (bank_rate / 4) as usize; // 250 ms tone
        let pcm: Vec<f32> = (0..frames)
            .map(|i| {
                let t = i as f32 / bank_rate as f32;
                (2.0 * std::f32::consts::PI * target_hz * t).sin() * 0.7
            })
            .collect();

        // 1. Verify resample_linear_interleaved preserves 440 Hz pitch across 44.1 <-> 48 kHz
        let other_rate = if bank_rate == 44_100 { 48_000 } else { 44_100 };
        let resampled = resample_linear_interleaved(&pcm, 1, bank_rate, other_rate)
            .expect("linear resample 44.1 <-> 48");
        assert!(resampled.iter().all(|s| s.is_finite()));
        let resampled_freq = estimate_freq_zero_crossings(&resampled, 1, other_rate as f32);
        assert!(
            (resampled_freq - target_hz).abs() < 3.0,
            "Resample {bank_rate}->{other_rate} Hz shifted pitch: expected ~{target_hz} Hz, got {resampled_freq:.2} Hz"
        );

        // 2. Write & reload .sgig at `bank_rate`, play through a 48 kHz Engine, verify pitch accuracy
        let sgig_path = dir.join(format!("tone_{bank_rate}.sgig"));
        let payload = encode_pcm16(&pcm);
        let meta = BankMeta {
            id: format!("tone_{bank_rate}"),
            name: format!("Tone {bank_rate}"),
            category: "PF3".into(),
            samples: vec![SampleEntryMeta {
                name: "a4".into(),
                root_note: 69,
                key_low: 0,
                key_high: 127,
                vel_low: 1,
                vel_high: 127,
                sample_rate: bank_rate,
                channels: 1,
                frames: frames as u32,
                loop_start: Some(512),
                loop_end: Some((frames - 512) as u32),
                codec: SampleCodec::Pcm16,
                data_offset: 0,
                data_len: 0,
            }],
        };
        write_sgig_file(&sgig_path, &meta, &[payload]).expect("write pf3 sgig");
        let loaded = Arc::new(load_sgig_file(&sgig_path).expect("load pf3 sgig"));

        let (mut eng, handle) = Engine::new(48_000.0);
        handle.swap_patch(PatchState {
            name: format!("PF3 {bank_rate}"),
            layers: vec![LayerConfig {
                name: "A4".into(),
                enabled: true,
                source: LayerSource::Bank(loaded),
                cutoff_hz: 19_000.0,
                attack_s: 0.001,
                release_s: 0.2,
                ..Default::default()
            }],
            fx: FxConfig {
                reverb_mix: 0.0,
                chorus_mix: 0.0,
                delay_mix: 0.0,
                master_gain: 0.9,
                ..Default::default()
            },
        });
        handle.note_on(69, 110);

        let mut buf = vec![0.0_f32; 8192 * 2];
        eng.render(&mut buf);
        let (rms, peak, _) = analyze_audio(&buf);
        assert!(
            rms > 0.05 && peak <= 1.0,
            "Unexpected playback level for {bank_rate} Hz bank: rms={rms} peak={peak}"
        );

        // Skip initial attack transient (first 1024 frames) before pitch estimation
        let steady = &buf[1024 * 2..];
        let played_freq = estimate_freq_zero_crossings(steady, 2, 48_000.0);
        assert!(
            (played_freq - target_hz).abs() < 4.0,
            "Playback of {bank_rate} Hz .sgig on 48 kHz engine shifted pitch: expected ~{target_hz} Hz, got {played_freq:.2} Hz"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

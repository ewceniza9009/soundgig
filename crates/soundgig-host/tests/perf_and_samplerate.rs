//! Bank load latency budget benchmark across 325+ Triton programs & 64 combis (`PF-2`),
//! unified 44.1 / 48 kHz sample-rate import round-trip (`PF-3`), and MIDI parser fuzz (`T-2`).
#![cfg(feature = "desktop-io")]

use soundgig_core::{
    encode_pcm16, load_sgig_file, write_sgig_file, BankMeta, SampleCodec, SampleEntryMeta,
    CANONICAL_BANK_SAMPLE_RATE,
};
use soundgig_host::bank_cache::BankCache;
use soundgig_host::media_decode::{decode_audio_file, validate_decoded_packet_spec};
use soundgig_host::midi_io::{MidiMessage, MidiStreamParser};
use soundgig_host::triton_db::{resolve_bank_id, TritonDatabase};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

fn fuzz_iters() -> usize {
    std::env::var("SOUNDGIG_FUZZ_ITERS")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(1_000)
}

fn temp_test_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("soundgig_host_{tag}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn percentile_us(sorted_us: &[f64], pct: f64) -> f64 {
    if sorted_us.is_empty() {
        return 0.0;
    }
    let idx = (((sorted_us.len() - 1) as f64) * pct).round() as usize;
    sorted_us[idx.min(sorted_us.len() - 1)]
}

/// Write a standard RIFF/WAVE PCM16 file for `media_decode` round-trip verification.
fn write_pcm16_wav(path: &Path, sample_rate: u32, channels: u16, frames: usize, freq_hz: f32) {
    let data_bytes = (frames * channels as usize * 2) as u32;
    let byte_rate = sample_rate * channels as u32 * 2;
    let block_align = channels * 2;

    let mut f = File::create(path).expect("create test wav");
    f.write_all(b"RIFF").unwrap();
    f.write_all(&(36u32 + data_bytes).to_le_bytes()).unwrap();
    f.write_all(b"WAVE").unwrap();
    f.write_all(b"fmt ").unwrap();
    f.write_all(&16u32.to_le_bytes()).unwrap();
    f.write_all(&1u16.to_le_bytes()).unwrap(); // PCM
    f.write_all(&channels.to_le_bytes()).unwrap();
    f.write_all(&sample_rate.to_le_bytes()).unwrap();
    f.write_all(&byte_rate.to_le_bytes()).unwrap();
    f.write_all(&block_align.to_le_bytes()).unwrap();
    f.write_all(&16u16.to_le_bytes()).unwrap(); // 16-bit
    f.write_all(b"data").unwrap();
    f.write_all(&data_bytes.to_le_bytes()).unwrap();

    for i in 0..frames {
        let t = i as f32 / sample_rate as f32;
        let sample = ((2.0 * std::f32::consts::PI * freq_hz * t).sin() * 0.7 * 32767.0) as i16;
        for _ in 0..channels {
            f.write_all(&sample.to_le_bytes()).unwrap();
        }
    }
}

fn estimate_freq_i16(interleaved: &[i16], channels: usize, sample_rate: f32) -> f32 {
    let frames = interleaved.len() / channels;
    let mut crossings = Vec::new();
    for f in 1..frames {
        let prev = interleaved[(f - 1) * channels] as f32;
        let curr = interleaved[f * channels] as f32;
        if prev <= 0.0 && curr > 0.0 {
            let frac = if (curr - prev).abs() > 1e-6 {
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
    let span = crossings[crossings.len() - 1] - crossings[0];
    if span <= 0.0 {
        0.0
    } else {
        (periods * sample_rate) / span
    }
}

#[test]
fn pf2_triton_catalog_resolution_and_synthetic_bank_load_budget() {
    let db = TritonDatabase::load_embedded();
    let total_programs: usize = db.banks.values().map(|b| b.programs.len()).sum();
    let total_combis = db.combis.len();
    assert!(
        total_programs >= 325,
        "Expected >= 325 Triton programs, got {total_programs}"
    );
    assert!(
        total_combis >= 64,
        "Expected >= 64 Triton combis, got {total_combis}"
    );

    // Representative bank catalog covering core Triton/GM/EOS/SC55/Abletunes IDs
    let catalog: Vec<&str> = vec![
        "sf_acoustic_grand_piano",
        "sf_electric_piano_1",
        "sf_electric_piano_2",
        "sf_x5d_velo_roads",
        "sf_x5d_super_ep",
        "sf_x5d_rock_piano",
        "sf_x5d_fat_pianos",
        "sf_x5d_chorusclavi",
        "sf_x5d_rock_organ",
        "sf_drawbar_organ",
        "sf_rock_organ",
        "sf_vibraphone",
        "sf_x5d_lunar_bells",
        "sf_x5d_ice_bells",
        "sf_x5d_java_bells",
        "sf_x5d_warm_koto",
        "sf_electric_guitar_clean",
        "sf_acoustic_bass",
        "sf_slap_bass_1",
        "sf_synth_bass_1",
        "sf_roland_sc55_finger_bass",
        "sf_x5d_full_strings",
        "sf_x5d_x_strings",
        "sf_string_ensemble_1",
        "sf_roland_synth_brass",
        "sf_roland_u20_shakuhachi",
        "sc55_lofi_rhodes",
        "sc55_breathy_sax",
        "sc55_tenor_sax",
        "sc55_funk_stab",
        "sc55_sax_fall",
        "sc55_scoop_sax",
        "abletunes_fm_piano",
        "abletunes_upright_piano",
    ];

    // 1. Benchmark resolution latency across EVERY program and EVERY combi layer
    let mut resolve_latencies_us: Vec<f64> = Vec::with_capacity(total_programs + total_combis * 4);
    for bank in db.banks.values() {
        for prog in &bank.programs {
            if let Some(ref inst) = prog.resolved_inst {
                let t0 = Instant::now();
                let _ = resolve_bank_id(inst, catalog.iter().copied());
                resolve_latencies_us.push(t0.elapsed().as_secs_f64() * 1_000_000.0);
            }
            if let Some(ref layer) = prog.layer {
                let t0 = Instant::now();
                let _ = resolve_bank_id(&layer.inst, catalog.iter().copied());
                resolve_latencies_us.push(t0.elapsed().as_secs_f64() * 1_000_000.0);
            }
        }
    }
    for combi in &db.combis {
        for layer in &combi.layers {
            let t0 = Instant::now();
            let _ = resolve_bank_id(&layer.inst, catalog.iter().copied());
            resolve_latencies_us.push(t0.elapsed().as_secs_f64() * 1_000_000.0);
        }
    }
    resolve_latencies_us.sort_by(|a, b| a.total_cmp(b));
    let res_p50 = percentile_us(&resolve_latencies_us, 0.50);
    let res_p95 = percentile_us(&resolve_latencies_us, 0.95);
    let res_max = resolve_latencies_us.last().copied().unwrap_or(0.0);

    // 2. Benchmark synthetic multi-sample .sgig decode & BankCache scan/load latency
    let dir = temp_test_dir("pf2_bank_bench");
    let frames = 4096usize;
    let pcm: Vec<f32> = (0..frames)
        .map(|i| (2.0 * std::f32::consts::PI * 261.63 * i as f32 / 48_000.0).sin() * 0.6)
        .collect();
    let payload = encode_pcm16(&pcm);

    let bank_count = 32usize;
    let mut bank_paths = Vec::with_capacity(bank_count);
    for idx in 0..bank_count {
        let id = format!("sf_bench_bank_{idx:02}");
        let path = dir.join(format!("{id}.sgig"));
        let samples: Vec<SampleEntryMeta> = [36u8, 48, 60, 72]
            .iter()
            .map(|&root| SampleEntryMeta {
                name: format!("note_{root}"),
                root_note: root,
                key_low: root.saturating_sub(6),
                key_high: (root + 6).min(127),
                vel_low: 1,
                vel_high: 127,
                sample_rate: CANONICAL_BANK_SAMPLE_RATE,
                channels: 1,
                frames: frames as u32,
                loop_start: Some(128),
                loop_end: Some((frames - 128) as u32),
                codec: SampleCodec::Pcm16,
                data_offset: 0,
                data_len: 0,
            })
            .collect();
        let meta = BankMeta {
            id,
            name: format!("Bench Bank {idx}"),
            category: "Bench".into(),
            samples,
        };
        let payloads = vec![payload.clone(); 4];
        write_sgig_file(&path, &meta, &payloads).expect("write bench sgig");
        bank_paths.push(path);
    }

    let scan_t0 = Instant::now();
    let cache = BankCache::scan(&dir);
    let scan_ms = scan_t0.elapsed().as_secs_f64() * 1_000.0;
    assert_eq!(cache.entries.len(), bank_count);

    let mut load_latencies_ms: Vec<f64> = Vec::with_capacity(bank_count);
    for path in &bank_paths {
        let t0 = Instant::now();
        let loaded = load_sgig_file(path).expect("load bench sgig");
        let ms = t0.elapsed().as_secs_f64() * 1_000.0;
        assert_eq!(loaded.samples.len(), 4);
        load_latencies_ms.push(ms);
    }
    load_latencies_ms.sort_by(|a, b| a.total_cmp(b));
    let load_p50_ms = percentile_us(&load_latencies_ms, 0.50);
    let load_p95_ms = percentile_us(&load_latencies_ms, 0.95);
    let load_max_ms = load_latencies_ms.last().copied().unwrap_or(0.0);

    println!(
        "[PF-2/T-5] programs={total_programs} combis={total_combis} queries={} resolve_p50_us={res_p50:.2} resolve_p95_us={res_p95:.2} resolve_max_us={res_max:.2} scan_32_ms={scan_ms:.2} sgig_load_p50_ms={load_p50_ms:.3} sgig_load_p95_ms={load_p95_ms:.3} sgig_load_max_ms={load_max_ms:.3}",
        resolve_latencies_us.len()
    );

    // Budget assertions: strict resolver p95 < 1,000 us (1 ms), synthetic bank decode p95 < 50 ms
    assert!(
        res_p95 < 1_000.0,
        "Triton catalog resolution p95 exceeded 1 ms budget: {res_p95:.2} us"
    );
    assert!(
        load_p95_ms < 50.0,
        "Synthetic .sgig load p95 exceeded 50 ms budget: {load_p95_ms:.3} ms"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pf3_unified_sample_rate_roundtrip_44k_48k_and_unsupported() {
    let dir = temp_test_dir("pf3_host_samplerate");
    let wav_44k = dir.join("tone_44100.wav");
    let wav_48k = dir.join("tone_48000.wav");
    let wav_bad = dir.join("tone_4000.wav");
    let target_hz = 440.0_f32;

    write_pcm16_wav(&wav_44k, 44_100, 2, 4_410, target_hz); // 100 ms @ 44.1 kHz
    write_pcm16_wav(&wav_48k, 48_000, 2, 4_800, target_hz); // 100 ms @ 48.0 kHz
    write_pcm16_wav(&wav_bad, 4_000, 1, 400, target_hz); // unsupported rate (< 8000 Hz)

    // 1. Decode 44.1 kHz WAV -> import into BankCache -> verify canonical 48 kHz resample & pitch
    let track_44k = decode_audio_file(&wav_44k).expect("decode 44.1 kHz WAV");
    assert_eq!(track_44k.sample_rate, 44_100);
    assert_eq!(track_44k.channels, 2);

    let mut cache = BankCache::scan(&dir);
    let (id_44k, _) = cache
        .import_pcm_as_bank(
            "PF3 Tone 44k",
            track_44k.pcm,
            track_44k.channels,
            track_44k.sample_rate,
            69,
        )
        .expect("import 44.1 kHz track into BankCache");
    let reloaded_44k = load_sgig_file(&dir.join(format!("{id_44k}.sgig"))).expect("reload 44k");
    assert_eq!(
        reloaded_44k.samples[0].meta.sample_rate,
        CANONICAL_BANK_SAMPLE_RATE
    );
    assert_eq!(reloaded_44k.samples[0].meta.frames, 4_800);
    let freq_44k = estimate_freq_i16(&reloaded_44k.samples[0].pcm, 2, 48_000.0);
    assert!(
        (freq_44k - target_hz).abs() < 4.0,
        "44.1->48 kHz import shifted pitch: expected ~{target_hz} Hz, got {freq_44k:.2} Hz"
    );

    // 2. Decode 48 kHz WAV -> import into BankCache -> verify lossless pass-through & pitch
    let track_48k = decode_audio_file(&wav_48k).expect("decode 48 kHz WAV");
    assert_eq!(track_48k.sample_rate, 48_000);
    assert_eq!(track_48k.channels, 2);

    let (id_48k, _) = cache
        .import_pcm_as_bank(
            "PF3 Tone 48k",
            track_48k.pcm,
            track_48k.channels,
            track_48k.sample_rate,
            69,
        )
        .expect("import 48 kHz track into BankCache");
    let reloaded_48k = load_sgig_file(&dir.join(format!("{id_48k}.sgig"))).expect("reload 48k");
    assert_eq!(
        reloaded_48k.samples[0].meta.sample_rate,
        CANONICAL_BANK_SAMPLE_RATE
    );
    assert_eq!(reloaded_48k.samples[0].meta.frames, 4_800);
    let freq_48k = estimate_freq_i16(&reloaded_48k.samples[0].pcm, 2, 48_000.0);
    assert!(
        (freq_48k - target_hz).abs() < 4.0,
        "48 kHz import shifted pitch: expected ~{target_hz} Hz, got {freq_48k:.2} Hz"
    );

    // 3. Unsupported rate WAV must fail explicitly in media_decode and BankCache
    let bad_err = match decode_audio_file(&wav_bad) {
        Ok(_) => panic!("4 kHz WAV must be rejected explicitly"),
        Err(e) => e,
    };
    assert!(
        bad_err.contains("Unsupported sample rate") || bad_err.contains("4000"),
        "Expected explicit unsupported sample rate error, got: {bad_err}"
    );
    assert!(cache
        .import_pcm_as_bank(
            "TooHigh",
            std::sync::Arc::new(vec![0.1; 64]),
            1,
            500_000,
            60
        )
        .is_err());

    // 4. Mid-file rate change must be rejected explicitly by shared packet validator
    let mut locked_rate = None;
    let mut locked_ch = None;
    assert!(
        validate_decoded_packet_spec(&mut locked_rate, &mut locked_ch, 44_100, 2, "mix.wav")
            .is_ok()
    );
    assert!(
        validate_decoded_packet_spec(&mut locked_rate, &mut locked_ch, 48_000, 2, "mix.wav")
            .is_err()
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn t2_host_midi_stream_parser_seeded_fuzz() {
    let iters = fuzz_iters();
    let mut parser = MidiStreamParser::new();
    let mut state: u64 = 0x5EED_41D1_2026_0009;
    let mut decoded = 0usize;
    let mut realtime = 0usize;

    for _ in 0..iters {
        let mut pkt = [0u8; 16];
        for slot in &mut pkt {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            *slot = (state >> 56) as u8;
        }
        let len = ((state >> 48) as usize % pkt.len()) + 1;
        parser.feed(&pkt[..len], |msg| {
            decoded += 1;
            if matches!(msg, MidiMessage::SystemRealtime(_)) {
                realtime += 1;
            }
        });
    }

    assert!(decoded > 0 && realtime > 0);
}

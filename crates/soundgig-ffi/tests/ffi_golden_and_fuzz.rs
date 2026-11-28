//! FFI JSON sanitization fuzz suite (T-2) and legacy `soundgig_swap_patch_json`
//! golden audio regression test (T-4).

use soundgig_ffi::{
    soundgig_engine_create, soundgig_engine_destroy, soundgig_engine_render, soundgig_note_on,
    soundgig_panic, soundgig_set_fx_json, soundgig_swap_patch_json, soundgig_sync_studio_patch,
};
use std::ffi::CString;

const FFI_GOLDEN_VERSION: &str = "soundgig-ffi-v2.2.3-golden-r1";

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
            0xCAFE_BABE_1234_5678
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
    fn next_f32_extreme(&mut self) -> f64 {
        match self.next_u64() % 8 {
            0 => -1e12,
            1 => 1e12,
            2 => -500.0,
            3 => 500.0,
            4 => 0.0,
            5 => -0.0001,
            6 => 0.5,
            _ => ((self.next_u64() % 10_000) as f64 - 5_000.0) / 100.0,
        }
    }
}

#[test]
fn t2_ffi_json_patch_and_fx_sanitization_seeded_fuzz() {
    let iters = fuzz_iters();
    let empty_dir = CString::new("").unwrap();
    let mut rng = XorShift64::new(0xFF10_F022_2026_0001);

    unsafe {
        let eng = soundgig_engine_create(48_000.0);
        assert!(!eng.is_null());

        let mut render_buf = vec![0.0_f32; 128 * 2];

        for iter in 0..iters {
            let v1 = rng.next_f32_extreme();
            let v2 = rng.next_f32_extreme();
            let v3 = rng.next_f32_extreme();
            let v4 = rng.next_f32_extreme();

            match iter % 6 {
                0 => {
                    // Valid-JSON studio patch with extreme/negative/huge VA & layer floats
                    let s = format!(
                        r#"{{"name":"FuzzStudio{iter}","layers":[{{"name":"L{iter}","vaSpec":{{"osc1":"sawtooth","osc2":"square","r1":{v1},"r2":{v2},"gain1":{v3},"gain2":{v4},"cutoff":{v1},"q":{v2},"attack":{v3},"decay":{v4},"sustain":{v1},"release":{v2},"glide":{v3}}},"enabled":true,"gain":{v4},"pan":{v1},"oct":120,"keyLow":200,"keyHigh":10,"velLow":0,"velHigh":255,"cutoffHz":{v2},"attackS":{v3},"releaseS":{v4}}}]}}"#
                    );
                    let c = CString::new(s).unwrap();
                    let _ = soundgig_sync_studio_patch(eng, c.as_ptr(), empty_dir.as_ptr());
                }
                1 => {
                    // Valid-JSON legacy swap patch with extreme layer & FX values
                    let s = format!(
                        r#"{{"name":"FuzzLegacy{iter}","layers":[{{"name":"L","enabled":true,"mute":false,"solo":false,"va_waveform":{},"key_low":250,"key_high":5,"transpose":127,"volume":{v1},"pan":{v2},"sustain_enabled":true,"cutoff_hz":{v3},"attack_s":{v4},"release_s":{v1}}}],"fx":{{"drive_amount":{v1},"tremolo_depth":{v2},"tremolo_hz":{v3},"chorus_mix":{v4},"delay_mix":{v1},"delay_ms":{v2},"delay_feedback":{v3},"reverb_mix":{v4},"reverb_decay":{v1},"shimmer_mix":{v2},"stereo_width":{v3},"master_gain":{v4}}}}}"#,
                        iter % 6
                    );
                    let c = CString::new(s).unwrap();
                    let _ = soundgig_swap_patch_json(eng, c.as_ptr(), empty_dir.as_ptr());
                }
                2 => {
                    // Valid-JSON FX payload with extreme values
                    let s = format!(
                        r#"{{"drive_amount":{v1},"tremolo_depth":{v2},"tremolo_hz":{v3},"chorus_mix":{v4},"delay_mix":{v1},"delay_ms":{v2},"delay_feedback":{v3},"reverb_mix":{v4},"reverb_decay":{v1},"shimmer_mix":{v2},"stereo_width":{v3},"master_gain":{v4},"eq_low_db":{v1},"eq_mid_db":{v2},"eq_high_db":{v3},"phaser_mix":{v4},"rotary_speed":{v1},"autopan_depth":{v2},"autopan_hz":{v3},"tape_sat":{v4},"lofi_amount":{v1},"comp_amount":{v2},"formant_mix":{v3}}}"#
                    );
                    let c = CString::new(s).unwrap();
                    assert!(soundgig_set_fx_json(eng, c.as_ptr()));
                }
                3 => {
                    // Malformed / truncated / garbage JSON must return false safely
                    let len = (rng.next_u64() as usize % 96) + 1;
                    let mut raw = Vec::with_capacity(len);
                    for _ in 0..len {
                        let ch = 0x20u8 + ((rng.next_u64() % 95) as u8);
                        raw.push(ch);
                    }
                    let c = CString::new(raw).unwrap();
                    let _ = soundgig_sync_studio_patch(eng, c.as_ptr(), empty_dir.as_ptr());
                    let _ = soundgig_swap_patch_json(eng, c.as_ptr(), empty_dir.as_ptr());
                    let _ = soundgig_set_fx_json(eng, c.as_ptr());
                }
                4 => {
                    // Non-standard JSON numbers / type mismatches (strings/nulls/booleans)
                    let bad_patch = CString::new(
                        r#"{"name":123,"layers":[{"name":null,"gain":"NaN","pan":true}]}"#,
                    )
                    .unwrap();
                    let bad_fx =
                        CString::new(r#"{"reverb_mix":"NaN","drive_amount":true}"#).unwrap();
                    assert!(!soundgig_sync_studio_patch(
                        eng,
                        bad_patch.as_ptr(),
                        empty_dir.as_ptr()
                    ));
                    assert!(!soundgig_swap_patch_json(
                        eng,
                        bad_patch.as_ptr(),
                        empty_dir.as_ptr()
                    ));
                    assert!(!soundgig_set_fx_json(eng, bad_fx.as_ptr()));
                }
                _ => {
                    // Null / empty / oversized JSON boundaries
                    assert!(!soundgig_sync_studio_patch(
                        eng,
                        std::ptr::null(),
                        empty_dir.as_ptr()
                    ));
                    assert!(!soundgig_swap_patch_json(
                        eng,
                        std::ptr::null(),
                        empty_dir.as_ptr()
                    ));
                    assert!(!soundgig_set_fx_json(eng, std::ptr::null()));
                }
            }

            if iter % 8 == 0 {
                soundgig_note_on(eng, (48 + (iter % 24)) as u8, 100);
                render_buf.fill(f32::NAN);
                soundgig_engine_render(eng, render_buf.as_mut_ptr(), 128);
                assert!(
                    render_buf.iter().all(|s| s.is_finite()),
                    "Non-finite audio detected during FFI JSON fuzz iter {iter}"
                );
                if iter % 32 == 0 {
                    soundgig_panic(eng);
                }
            }
        }

        soundgig_engine_destroy(eng);
    }
}

#[test]
fn t4_legacy_swap_patch_json_golden_audio_regression() {
    let empty_dir = CString::new("").unwrap();
    let waveforms: &[(&str, u8, f32, f32, f32, f32)] = &[
        // (name, va_waveform, rms_min, rms_max, peak_min, peak_max)
        ("LegacySaw", 0, 0.038, 0.060, 0.110, 0.175),
        ("LegacySquare", 1, 0.050, 0.078, 0.130, 0.195),
        ("LegacyTriangle", 2, 0.025, 0.045, 0.055, 0.095),
        ("LegacySine", 3, 0.028, 0.046, 0.050, 0.078),
    ];

    let frames = 2048u32;

    let render_legacy = |name: &str, wf: u8| -> Vec<f32> {
        let patch_json = format!(
            r#"{{"name":"{name}","layers":[{{"name":"Main","enabled":true,"mute":false,"solo":false,"bank_id":null,"va_waveform":{wf},"key_low":0,"key_high":127,"transpose":0,"volume":0.85,"pan":0.0,"sustain_enabled":true,"fx_bypass":false,"cutoff_hz":4800.0,"attack_s":0.004,"release_s":0.3}}],"fx":{{"drive_amount":0.0,"tremolo_depth":0.0,"tremolo_hz":4.5,"chorus_mix":0.0,"delay_mix":0.0,"delay_ms":340.0,"delay_feedback":0.3,"reverb_mix":0.0,"reverb_decay":0.7,"shimmer_mix":0.0,"stereo_width":1.0,"master_gain":0.9}}}}"#
        );
        let patch_c = CString::new(patch_json).unwrap();
        let mut out = vec![0.0_f32; frames as usize * 2];
        unsafe {
            let eng = soundgig_engine_create(48_000.0);
            assert!(!eng.is_null());
            assert!(
                soundgig_swap_patch_json(eng, patch_c.as_ptr(), empty_dir.as_ptr()),
                "[{FFI_GOLDEN_VERSION}] soundgig_swap_patch_json failed for {name}"
            );
            soundgig_note_on(eng, 60, 105);
            soundgig_engine_render(eng, out.as_mut_ptr(), frames);
            soundgig_engine_destroy(eng);
        }
        out
    };

    for &(name, wf, rms_min, rms_max, peak_min, peak_max) in waveforms {
        let a = render_legacy(name, wf);
        let b = render_legacy(name, wf);
        assert_eq!(
            a, b,
            "[{FFI_GOLDEN_VERSION}] Legacy swap path for '{name}' is not deterministic"
        );
        assert!(
            a.iter().all(|s| s.is_finite()),
            "[{FFI_GOLDEN_VERSION}] Non-finite sample in legacy swap output for '{name}'"
        );
        let rms = (a.iter().map(|&s| (s as f64) * (s as f64)).sum::<f64>() / a.len() as f64).sqrt()
            as f32;
        let peak = a.iter().map(|s| s.abs()).fold(0.0_f32, f32::max);
        let dc = (a.iter().map(|&s| s as f64).sum::<f64>() / a.len() as f64).abs() as f32;

        println!(
            "[T-4 {FFI_GOLDEN_VERSION}] patch='{name}' rms={rms:.5} peak={peak:.5} dc={dc:.5}"
        );
        assert!(
            rms >= rms_min && rms <= rms_max,
            "[{FFI_GOLDEN_VERSION}] '{name}' RMS {rms:.5} out of bounds [{rms_min}, {rms_max}]"
        );
        assert!(
            peak >= peak_min && peak <= peak_max,
            "[{FFI_GOLDEN_VERSION}] '{name}' peak {peak:.5} out of bounds [{peak_min}, {peak_max}]"
        );
        assert!(
            dc < 0.01,
            "[{FFI_GOLDEN_VERSION}] '{name}' DC offset {dc:.5} exceeds 0.01"
        );
    }
}

//! `soundgig-packer`: Converts source sample assets (`public/`) into fast-loading `.sgig` banks.
//!
//! Usage:
//!   cargo run --release --locked -p soundgig-packer -- <source_public_dir> assets/banks

use rayon::prelude::*;
use serde::Deserialize;
use soundgig_core::sgig::{
    encode_ima_adpcm, encode_pcm16, load_sgig_file, write_sgig_file, BankMeta, SampleCodec,
    SampleEntryMeta, MAX_SAMPLE_RATE, MIN_SAMPLE_RATE,
};
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

#[derive(Debug, Deserialize)]
struct SfBinJson {
    id: String,
    samples: Vec<SfBinSample>,
}

#[derive(Debug, Deserialize)]
struct SfBinSample {
    #[allow(dead_code)]
    n: String,
    m: u8,
    o: usize,
    l: usize,
}

struct DecodedAudio {
    pcm: Vec<f32>,
    sample_rate: u32,
    channels: u16,
    frames: u32,
}

fn apply_onset_declick(samples: &mut [f32], ch: usize) {
    if ch == 0 || samples.len() < ch {
        return;
    }
    if samples[..ch].iter().all(|s| s.abs() <= 0.001) {
        return;
    }
    let remain_frames = samples.len() / ch;
    let fade_len = 24usize.min(remain_frames);
    if fade_len == 0 {
        return;
    }
    for i in 0..fade_len {
        let factor = 0.5 * (1.0 - (i as f32 / fade_len as f32 * std::f32::consts::PI).cos());
        for c in 0..ch {
            samples[i * ch + c] *= factor;
        }
    }
}

fn is_non_melodic_or_loop_effect_bank(inst_id: &str) -> bool {
    let id = inst_id.to_lowercase();
    if id.starts_with("bank_")
        || id.starts_with("sample_")
        || id.starts_with("fx_")
        || id.starts_with("sf_fx_")
        || id.starts_with("sf_dj_")
        || id.starts_with("sf_vox_")
        || id.starts_with("sf_drum_")
        || id.starts_with("tekk_")
        || id.starts_with("percussion_")
    {
        return true;
    }
    const SKIP_TOKENS: &[&str] = &[
        "drum",
        "perc",
        "applause",
        "bird",
        "breath",
        "gunshot",
        "helicopter",
        "lightning",
        "seashore",
        "thunder",
        "crowd",
        "siren",
        "scratch",
        "partyhorn",
        "cheer",
        "zombie",
        "ghost",
        "robot",
        "ufo",
        "boom",
        "laser",
        "hit",
        "stab",
        "kick",
        "snare",
        "hihat",
        "cymbal",
        "taiko",
        "synthesizer_you",
        "sax_fall",
        "riser",
        "downlifter",
        "tapestop",
    ];
    SKIP_TOKENS.iter().any(|tok| id.contains(tok))
}

fn truncate_post_silence_retrigger(samples: &mut Vec<f32>, ch: usize, sample_rate: u32) -> bool {
    if ch == 0 || sample_rate == 0 {
        return false;
    }
    let frames = samples.len() / ch;
    let sr = sample_rate as usize;
    if frames < (sr * 45) / 100 {
        return false;
    }
    let step = ((sr * 20) / 1000).max(1);
    let nb = frames / step;
    if nb < 12 {
        return false;
    }

    let mut rms = Vec::with_capacity(nb);
    let bin_len = step * ch;
    for b in 0..nb {
        let start = b * bin_len;
        let slice = &samples[start..start + bin_len];
        let sum_sq: f32 = slice.iter().map(|&s| s * s).sum();
        rms.push((sum_sq / bin_len as f32).sqrt());
    }

    let search_end = ((nb * 40) / 100).max(1).min(nb);
    let mut peak_i = 0usize;
    let mut peak_val = 0.0_f32;
    for (i, &val) in rms[..search_end].iter().enumerate() {
        if val > peak_val {
            peak_val = val;
            peak_i = i;
        }
    }
    if peak_val <= 0.05 {
        return false;
    }

    let mut quiet_run = 0usize;
    let mut quiet_start = 0usize;
    for (bi, &val) in rms.iter().enumerate().skip(peak_i + 1) {
        if val < 0.008 {
            if quiet_run == 0 {
                quiet_start = bi;
            }
            quiet_run += 1;
        } else if quiet_run >= 2 && val > 0.035 {
            let mut best_bin = quiet_start;
            let mut min_rms = f32::MAX;
            for (qi, &qv) in rms.iter().enumerate().take(bi).skip(quiet_start) {
                if qv < min_rms {
                    min_rms = qv;
                    best_bin = qi;
                }
            }
            let min_frames = (sr * 25) / 100;
            let cut_frame = (best_bin * step).max(min_frames).min(frames);
            samples.truncate(cut_frame * ch);
            while samples.len() >= (64 + 1) * ch {
                let tail = &samples[samples.len() - ch..];
                if tail.iter().all(|s| s.abs() < 1e-4) {
                    samples.truncate(samples.len() - ch);
                } else {
                    break;
                }
            }
            return true;
        } else if val >= 0.02 {
            quiet_run = 0;
        }
    }
    false
}

fn tail_rms_window(samples: &[f32], ch: usize, start_frame: usize, end_frame: usize) -> f32 {
    if ch == 0 || end_frame <= start_frame {
        return 0.0;
    }
    let frames = samples.len() / ch;
    let s_f = start_frame.min(frames);
    let e_f = end_frame.min(frames);
    if e_f <= s_f {
        return 0.0;
    }
    let slice = &samples[s_f * ch..e_f * ch];
    let sum_sq: f32 = slice.iter().map(|&v| v * v).sum();
    (sum_sq / slice.len() as f32).sqrt()
}

fn tail_rms_pre_15ms(samples: &[f32], ch: usize, sample_rate: u32) -> f32 {
    if ch == 0 || sample_rate == 0 {
        return 0.0;
    }
    let frames = samples.len() / ch;
    let sr = sample_rate as usize;
    let min_frames = (sr * 30) / 1000;
    if frames < min_frames {
        return 0.0;
    }
    let start = frames.saturating_sub((sr * 25) / 1000);
    let end = frames.saturating_sub((sr * 15) / 1000);
    tail_rms_window(samples, ch, start, end)
}

fn apply_smooth_tail_fade(
    samples: &mut [f32],
    ch: usize,
    sample_rate: u32,
    inst_id: &str,
    force_long_if_quiet: bool,
) -> bool {
    if ch == 0 || sample_rate == 0 {
        return false;
    }
    let frames = samples.len() / ch;
    let sr = sample_rate as usize;
    if is_non_melodic_or_loop_effect_bank(inst_id) || frames < (sr * 45) / 100 {
        let fade_len = ((sr * 15) / 1000).min(frames / 4);
        if fade_len > 4 {
            let start = frames - fade_len;
            let denom = (fade_len - 1) as f32;
            for k in 0..fade_len {
                let w = 0.5 * (1.0 + (k as f32 / denom * std::f32::consts::PI).cos());
                for c in 0..ch {
                    samples[(start + k) * ch + c] *= w;
                }
            }
        }
        return false;
    }

    let pre_rms = tail_rms_pre_15ms(samples, ch, sample_rate);
    let last_rms = tail_rms_window(samples, ch, frames.saturating_sub((sr * 10) / 1000), frames);
    let prev_rms = tail_rms_window(
        samples,
        ch,
        frames.saturating_sub((sr * 250) / 1000),
        frames.saturating_sub((sr * 180) / 1000),
    );
    if pre_rms > 0.010 && (last_rms > 0.003 || pre_rms > prev_rms * 0.25) {
        let fade_len = ((sr * 250) / 1000).min(frames / 4);
        if fade_len > 4 {
            let start = frames - fade_len;
            let denom = (fade_len - 1) as f32;
            for k in 0..fade_len {
                let w = 0.5 * (1.0 + (k as f32 / denom * std::f32::consts::PI).cos());
                for c in 0..ch {
                    samples[(start + k) * ch + c] *= w;
                }
            }
            return true;
        }
    } else if force_long_if_quiet {
        let fade_len = ((sr * 30) / 1000).min(frames / 4);
        if fade_len > 4 {
            let start = frames - fade_len;
            let denom = (fade_len - 1) as f32;
            for k in 0..fade_len {
                let w = 0.5 * (1.0 + (k as f32 / denom * std::f32::consts::PI).cos());
                for c in 0..ch {
                    samples[(start + k) * ch + c] *= w;
                }
            }
            return true;
        }
    }
    false
}

fn decode_bytes(bytes: Vec<u8>, ext: &str) -> Result<DecodedAudio, String> {
    let mss = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut hint = Hint::new();
    hint.with_extension(ext);

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("probe ({ext}): {e}"))?;

    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| "no default audio track".to_string())?;
    let track_id = track.id;
    let codec_params = track.codec_params.clone();

    let mut decoder = symphonia::default::get_codecs()
        .make(&codec_params, &DecoderOptions::default())
        .map_err(|e| format!("decoder: {e}"))?;

    let mut locked_rate: Option<u32> = None;
    let mut locked_channels: Option<u16> = None;
    let mut all_samples: Vec<f32> = Vec::new();

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(symphonia::core::errors::Error::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let spec = *decoded.spec();
        if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&spec.rate) {
            return Err(format!(
                "unsupported sample rate {} Hz (supported: {MIN_SAMPLE_RATE}..={MAX_SAMPLE_RATE} Hz)",
                spec.rate
            ));
        }
        match locked_rate {
            None => locked_rate = Some(spec.rate),
            Some(prev) if prev != spec.rate => {
                return Err(format!(
                    "mid-file sample rate change ({prev} Hz -> {} Hz)",
                    spec.rate
                ));
            }
            Some(_) => {}
        }
        let src_ch = spec.channels.count();
        if src_ch == 0 {
            return Err("zero audio channels".into());
        }
        let out_ch = src_ch.min(2) as u16;
        match locked_channels {
            None => locked_channels = Some(out_ch),
            Some(prev) if prev != out_ch => {
                return Err(format!("mid-file channel change ({prev} -> {out_ch})"));
            }
            Some(_) => {}
        }

        let mut sbuf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        sbuf.copy_interleaved_ref(decoded);
        let raw = sbuf.samples();
        if src_ch == out_ch as usize {
            all_samples.extend_from_slice(raw);
        } else {
            // Downmix >2ch to stereo
            for frame in raw.chunks_exact(src_ch) {
                all_samples.push(frame[0]);
                if out_ch == 2 {
                    all_samples.push(frame.get(1).copied().unwrap_or(frame[0]));
                }
            }
        }
    }

    let sample_rate = locked_rate
        .or(codec_params.sample_rate)
        .ok_or_else(|| "missing sample rate".to_string())?;
    let channels = locked_channels
        .or_else(|| codec_params.channels.map(|c| c.count().clamp(1, 2) as u16))
        .ok_or_else(|| "missing channel count".to_string())?;

    // Trim trailing silence to keep .sgig compact
    let ch = channels.max(1) as usize;
    while all_samples.len() >= ch {
        let tail = &all_samples[all_samples.len() - ch..];
        if tail.iter().all(|s| s.abs() < 1e-4) {
            all_samples.truncate(all_samples.len() - ch);
        } else {
            break;
        }
    }

    // Stereo channel healing: if stereo and right channel is dead/near-silent, mirror left
    if ch == 2 {
        let probe = 1000usize.min(all_samples.len() / 2);
        let mut ch0_sum = 0.0_f32;
        let mut ch1_sum = 0.0_f32;
        for i in (0..probe).step_by(10) {
            ch0_sum += all_samples[i * 2].abs();
            ch1_sum += all_samples[i * 2 + 1].abs();
        }
        if ch0_sum > 0.001 && ch1_sum < 0.00005 {
            for frame in all_samples.as_chunks_mut::<2>().0 {
                frame[1] = frame[0];
            }
        }
    }

    // Trim leading MP3 priming silence so note transients attack instantaneously
    let total_frames_before = all_samples.len() / ch;
    let scan_limit = total_frames_before.min((sample_rate as usize * 50) / 1000);
    let mut first_active = total_frames_before;
    for f in 0..scan_limit {
        let frame = &all_samples[f * ch..(f + 1) * ch];
        if frame.iter().any(|s| s.abs() >= 0.0015) {
            first_active = f;
            break;
        }
    }
    if first_active > 32 && first_active < scan_limit {
        let trim_start = first_active.saturating_sub(16);
        if trim_start > 0 && trim_start < total_frames_before {
            all_samples.drain(0..trim_start * ch);
        }
    }
    // Always smooth non-zero sample starts (even when first_active == 0) to prevent onset step clicks.
    apply_onset_declick(&mut all_samples, ch);

    // Peak normalization (studio native-pcm-engine parity)
    let mut peak = 0.0_f32;
    for s in all_samples.iter().step_by(3) {
        let a = s.abs();
        if a > peak {
            peak = a;
        }
    }
    if peak > 0.02 {
        let g = (0.9_f32 / peak).min(15.0);
        if (g - 1.0).abs() > 0.001 {
            for s in &mut all_samples {
                *s = (*s * g).clamp(-1.0, 1.0);
            }
        }
    }

    // Ensure exact channel alignment before computing frames
    let aligned_len = (all_samples.len() / ch) * ch;
    all_samples.truncate(aligned_len);

    let frames = (all_samples.len() / ch) as u32;
    if frames < 4 {
        return Err("empty decoded audio".into());
    }
    Ok(DecodedAudio {
        pcm: all_samples,
        sample_rate,
        channels,
        frames,
    })
}

fn configure_sustain_loop(
    pcm: &mut Vec<f32>,
    channels: usize,
    sample_rate: u32,
    inst_id: &str,
) -> (Option<u32>, Option<u32>) {
    let ch = channels.max(1);
    let frames = pcm.len() / ch;
    let id = inst_id.to_lowercase();

    let is_one_shot = id.contains("piano")
        || id.contains("grand")
        || id.contains("rhodes")
        || id.contains("roads")
        || id.contains("wurly")
        || id.contains("clavi")
        || id.contains("harpsicord")
        || id.contains("harpsichord")
        || id.contains("epiano")
        || id.contains("bright_ep")
        || id.contains("phantom_ep")
        || id.contains("samba_ep")
        || id.contains("vintage_ep")
        || id.contains("lofi_ep")
        || id.contains("jazz_ep")
        || id.contains("midnight_ep")
        || id.contains("tx_ep")
        || id.contains("super_ep")
        || id.contains("superkeys")
        || id.contains("stereo_keys")
        || id.contains("rnb_tine")
        || id.contains("cp80")
        || id.contains("tx816")
        || id.contains("12_string")
        || id.contains("pluck")
        || id.contains("guitar")
        || id.contains("nylon_jazz")
        || id.contains("harp")
        || id.contains("bell")
        || id.contains("mallet")
        || id.contains("kalimba")
        || id.contains("koto")
        || id.contains("vibraphone")
        || id.contains("vibes")
        || id.contains("marimba")
        || id.contains("drum")
        || id.contains("perc")
        || id.contains("kick")
        || id.contains("snare")
        || id.contains("hihat")
        || id.contains("cymbal")
        || id.contains("pizzo")
        || id.contains("hit")
        || id.contains("stab")
        || id.contains("slap")
        || id.contains("impact")
        || id.contains("downlifter")
        || id.contains("riser")
        || id.contains("tapestop")
        || id.contains("sax_fall")
        || id.contains("applause")
        || id.contains("bird")
        || id.contains("breath")
        || id.contains("gunshot")
        || id.contains("helicopter")
        || id.contains("lightning")
        || id.contains("seashore")
        || id.contains("thunder")
        || id.contains("mth_")
        || id.contains("rx7_")
        || id.contains("vox_")
        || id.contains("dj_")
        || id.contains("abletunes_")
        || id.contains("synthesizer_you")
        || id.contains("galaxy_ep")
        || id.contains("wurlitzer")
        || id.contains("solid_bass")
        || id.starts_with("fx_")
        || id.starts_with("tekk_");

    let is_x5d = id.starts_with("x5d_") || id.starts_with("sf_x5d_");
    let is_drone = is_x5d
        || id.contains("string")
        || id.contains("pad")
        || id.contains("choir")
        || id.contains("organ")
        || id.contains("voice")
        || id.contains("ooh")
        || id.contains("universe")
        || id.contains("sax")
        || id.contains("bass")
        || id.contains("flute")
        || id.contains("clarinet")
        || id.contains("trumpet")
        || id.contains("trombone")
        || id.contains("violin")
        || id.contains("cello")
        || id.contains("brass")
        || id.contains("horn")
        || id.contains("reed")
        || id.contains("oboe")
        || id.contains("bassoon")
        || id.contains("accordion")
        || id.contains("accordeon")
        || id.contains("cafedral")
        || id.contains("harmonica")
        || id.contains("shakuhachi")
        || id.contains("whistle")
        || id.contains("saw")
        || id.contains("extacy")
        || id.contains("vocoder")
        || id.contains("synth")
        || id.contains("lead")
        || id.contains("square")
        || id.contains("thicksaw")
        || id.contains("sweeppad")
        || id.contains("warmpad")
        || id.contains("seq_")
        || id.contains("dreamn")
        || id.contains("bowed")
        || id.contains("halo")
        || id.contains("fantasia")
        || id.contains("deep_world")
        || id.contains("space_dream")
        || id.contains("trance")
        || id.contains("juno_")
        || id.contains("bloom_")
        || id.contains("animal_")
        || id.contains("shimmer")
        || id.contains("lyle_mays");

    let sr = sample_rate as usize;
    if is_one_shot || !is_drone || frames < (sr * 45) / 100 || sr == 0 {
        if !is_non_melodic_or_loop_effect_bank(inst_id) && frames >= (sr * 45) / 100 && sr > 0 {
            truncate_post_silence_retrigger(pcm, ch, sample_rate);
        }
        apply_smooth_tail_fade(pcm, ch, sample_rate, inst_id, true);
        return (None, None);
    }

    let ch0 = |f: usize| -> f32 { pcm[f * ch] };
    let probe_start = ((sr * 22) / 100).max(frames / 4);
    let win_len = ((sr * 4) / 100).max(64);
    let min_lag = (sr / 1500).max(8);
    let max_lag = (sr / 40).max(min_lag + 1);

    let mut best_period = (sr as f32 / 261.63) as usize;
    let mut max_r = -1.0_f32;
    if probe_start + win_len + max_lag < frames {
        for lag in min_lag..=max_lag {
            let mut num = 0.0_f32;
            let mut den1 = 0.0_f32;
            let mut den2 = 0.0_f32;
            for i in 0..win_len {
                let x1 = ch0(probe_start + i);
                let x2 = ch0(probe_start + i + lag);
                num += x1 * x2;
                den1 += x1 * x1;
                den2 += x2 * x2;
            }
            let r = num / ((den1 * den2).sqrt() + 1e-9);
            if r > max_r {
                max_r = r;
                best_period = lag;
            }
        }
    }
    best_period = best_period.max(16);

    // Snap start_frame to rising zero-crossing near probe_start
    let mut start_frame = probe_start;
    let zc_range = (best_period * 2).min((sr * 5) / 100);
    for i in start_frame..(start_frame + zc_range).min(frames.saturating_sub(2)) {
        if ch0(i) <= 0.0 && ch0(i + 1) > 0.0 {
            start_frame = i;
            break;
        }
    }

    let target_end = frames
        .saturating_sub((sr * 5) / 100)
        .min((frames * 85) / 100);
    if target_end <= start_frame + best_period * 2 {
        return (None, None);
    }
    let num_periods = ((target_end - start_frame) / best_period).max(2);
    let nominal_end = (start_frame + num_periods * best_period).min(frames.saturating_sub(2));
    let half_period = best_period / 2;
    let mut min_delta = usize::MAX;
    let mut end_frame = nominal_end;
    let search_lo = nominal_end.saturating_sub(half_period);
    let search_hi = (nominal_end + half_period).min(frames.saturating_sub(2));
    for i in search_lo..=search_hi {
        if ch0(i) <= 0.0 && ch0(i + 1) > 0.0 {
            let delta = i.abs_diff(nominal_end);
            if delta < min_delta {
                min_delta = delta;
                end_frame = i;
            }
        }
    }

    if end_frame <= start_frame + (sr * 20) / 100 {
        return (None, None);
    }

    let loop_len = end_frame - start_frame;
    // RMS decay compensation across loop body
    let half_loop = (loop_len / 2).max(1);
    let mut sum_rms1 = 0.0_f32;
    let mut sum_rms2 = 0.0_f32;
    for i in 0..half_loop {
        let s1 = ch0(start_frame + i);
        let s2 = ch0(start_frame + half_loop + i);
        sum_rms1 += s1 * s1;
        sum_rms2 += s2 * s2;
    }
    let rms1 = (sum_rms1 / half_loop as f32).sqrt();
    let rms2 = (sum_rms2 / half_loop as f32).sqrt();
    if rms1 > 0.01 && rms2 > 0.005 {
        let target_gain = (rms1 / rms2).clamp(0.75, 1.5);
        if (target_gain - 1.0).abs() > 0.04 {
            for i in 0..loop_len {
                let prog = i as f32 / loop_len as f32;
                let g = 1.0 + (target_gain - 1.0) * prog;
                for c in 0..ch {
                    let idx = (start_frame + i) * ch + c;
                    pcm[idx] = (pcm[idx] * g).clamp(-1.0, 1.0);
                }
            }
        }
    }

    // Equal-power crossfade at the seam
    let target_xfade = ((sr as f32 * 0.085) / best_period as f32).floor().max(2.0) as usize;
    let xfade_len = (loop_len * 28 / 100).min(target_xfade * best_period);
    if xfade_len > 16 && start_frame >= xfade_len {
        for k in 0..xfade_len {
            let t = k as f32 / xfade_len as f32;
            let w_out = (t * std::f32::consts::FRAC_PI_2).cos();
            let w_in = (t * std::f32::consts::FRAC_PI_2).sin();
            let end_f = end_frame - xfade_len + k;
            let ref_f = start_frame - xfade_len + k;
            if end_f < frames && ref_f < frames {
                for c in 0..ch {
                    let s_out = pcm[end_f * ch + c];
                    let s_in = pcm[ref_f * ch + c];
                    pcm[end_f * ch + c] = (s_out * w_out + s_in * w_in).clamp(-1.0, 1.0);
                }
            }
        }
    }

    (Some(start_frame as u32), Some(end_frame as u32))
}

fn note_name_to_midi(stem: &str) -> Option<u8> {
    let trimmed = stem.trim();
    // 1. Direct numeric MIDI filename (e.g. "60.mp3" in yamaha-eos / korg / user-bank)
    if let Ok(m) = trimmed.parse::<u8>() {
        if m <= 127 {
            return Some(m);
        }
    }
    // 2. "N<midi>" pattern (e.g. "N0.flac" in rx7_drums)
    if let Some(rest) = trimmed
        .strip_prefix('N')
        .or_else(|| trimmed.strip_prefix('n'))
    {
        if let Ok(m) = rest.parse::<u8>() {
            if m <= 127 {
                return Some(m);
            }
        }
    }
    // 3. Direct note name (e.g. "C#2", "A4")
    if let Some(m) = parse_note_token(trimmed) {
        return Some(m);
    }
    // 4. Tokenized note name (e.g. "FMPiano_C4_vl1")
    for part in stem.split(['_', '-', ' ']) {
        if let Some(m) = parse_note_token(part) {
            return Some(m);
        }
    }
    None
}

fn parse_note_token(tok: &str) -> Option<u8> {
    let bytes = tok.as_bytes();
    if bytes.len() < 2 || bytes.len() > 4 {
        return None;
    }
    let base = match bytes[0] {
        b'C' => 0,
        b'D' => 2,
        b'E' => 4,
        b'F' => 5,
        b'G' => 7,
        b'A' => 9,
        b'B' => 11,
        _ => return None,
    };
    let (accidental, oct_str) = if bytes[1] == b's' || bytes[1] == b'#' {
        (1i32, &tok[2..])
    } else if bytes[1] == b'b' {
        (-1i32, &tok[2..])
    } else {
        (0i32, &tok[1..])
    };
    let oct: i32 = oct_str.parse().ok()?;
    let midi = (oct + 1) * 12 + base + accidental;
    if (0..=127).contains(&midi) {
        Some(midi as u8)
    } else {
        None
    }
}

fn velocity_bounds(stem: &str) -> (u8, u8) {
    let lower = stem.to_lowercase();
    if lower.contains("vl_soft") {
        (1, 85)
    } else if lower.contains("vl_hard") {
        (86, 127)
    } else if lower.contains("vl1") {
        (1, 55)
    } else if lower.contains("vl2") {
        (56, 95)
    } else if lower.contains("vl3") {
        (96, 127)
    } else {
        (1, 127)
    }
}

fn assign_key_ranges(entries: &mut [SampleEntryMeta]) {
    // Group by velocity band and assign seamless non-overlapping key ranges
    let mut by_vel: HashMap<(u8, u8), Vec<usize>> = HashMap::new();
    for (i, e) in entries.iter().enumerate() {
        by_vel.entry((e.vel_low, e.vel_high)).or_default().push(i);
    }
    for (_, mut idxs) in by_vel {
        idxs.sort_by_key(|&i| entries[i].root_note);
        for pos in 0..idxs.len() {
            let cur = idxs[pos];
            let low = if pos == 0 {
                0
            } else {
                let prev_root = entries[idxs[pos - 1]].root_note;
                let cur_root = entries[cur].root_note;
                prev_root + (cur_root - prev_root) / 2 + 1
            };
            let high = if pos + 1 == idxs.len() {
                127
            } else {
                let cur_root = entries[cur].root_note;
                let next_root = entries[idxs[pos + 1]].root_note;
                cur_root + (next_root - cur_root) / 2
            };
            entries[cur].key_low = low.min(high);
            entries[cur].key_high = high.max(low);
        }
    }
}

fn pack_soundfont_bin(json_path: &Path, out_dir: &Path) -> Result<(), String> {
    let json_text = fs::read_to_string(json_path).map_err(|e| e.to_string())?;
    let sf: SfBinJson = serde_json::from_str(&json_text).map_err(|e| e.to_string())?;
    let pack_path = json_path.with_extension("pack");
    let pack_bytes = fs::read(&pack_path).map_err(|e| e.to_string())?;

    let mut entries = Vec::with_capacity(sf.samples.len());
    let mut payloads = Vec::with_capacity(sf.samples.len());

    for s in &sf.samples {
        if s.o + s.l > pack_bytes.len() {
            continue;
        }
        let slice = pack_bytes[s.o..s.o + s.l].to_vec();
        if let Ok(mut dec) = decode_bytes(slice, "mp3") {
            let (loop_start, loop_end) = configure_sustain_loop(
                &mut dec.pcm,
                dec.channels as usize,
                dec.sample_rate,
                &sf.id,
            );
            dec.frames = (dec.pcm.len() / dec.channels.max(1) as usize) as u32;
            let encoded = encode_pcm16(&dec.pcm);
            entries.push(SampleEntryMeta {
                name: s.n.clone(),
                root_note: s.m,
                key_low: s.m,
                key_high: s.m,
                vel_low: 1,
                vel_high: 127,
                sample_rate: dec.sample_rate,
                channels: dec.channels,
                frames: dec.frames,
                loop_start,
                loop_end,
                codec: SampleCodec::Pcm16,
                data_offset: 0,
                data_len: 0,
            });
            payloads.push(encoded);
        }
    }

    if entries.is_empty() {
        return Err(format!("No decodable samples in {}", sf.id));
    }
    assign_key_ranges(&mut entries);

    let pretty_name = sf.id.replace('_', " ");
    let meta = BankMeta {
        id: format!("sf_{}", sf.id),
        name: pretty_name,
        category: "SoundFont".into(),
        samples: entries,
    };
    let out_path = out_dir.join(format!("{}.sgig", meta.id));
    write_sgig_file(&out_path, &meta, &payloads).map_err(|e| e.to_string())
}

fn pack_folder_bank(
    dir: &Path,
    id: &str,
    name: &str,
    category: &str,
    out_dir: &Path,
) -> Result<(), String> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            matches!(
                p.extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s.to_lowercase())
                    .as_deref(),
                Some("flac" | "mp3" | "wav")
            )
        })
        .collect();
    files.sort();
    if files.is_empty() {
        return Ok(());
    }

    let mut entries = Vec::new();
    let mut payloads = Vec::new();

    for (idx, file) in files.iter().enumerate() {
        let ext = file
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("flac")
            .to_lowercase();
        let stem = file
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("sample");
        let bytes = match fs::read(file) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let mut dec = match decode_bytes(bytes, &ext) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let root = note_name_to_midi(stem).unwrap_or((36 + (idx % 60)) as u8);
        let (vel_low, vel_high) = velocity_bounds(stem);
        let (loop_start, loop_end) =
            configure_sustain_loop(&mut dec.pcm, dec.channels as usize, dec.sample_rate, id);
        dec.frames = (dec.pcm.len() / dec.channels.max(1) as usize) as u32;
        let encoded = encode_pcm16(&dec.pcm);
        entries.push(SampleEntryMeta {
            name: stem.to_string(),
            root_note: root,
            key_low: root,
            key_high: root,
            vel_low,
            vel_high,
            sample_rate: dec.sample_rate,
            channels: dec.channels,
            frames: dec.frames,
            loop_start,
            loop_end,
            codec: SampleCodec::Pcm16,
            data_offset: 0,
            data_len: 0,
        });
        payloads.push(encoded);
    }

    if entries.is_empty() {
        return Err(format!("No decodable audio in {}", dir.display()));
    }
    assign_key_ranges(&mut entries);

    let meta = BankMeta {
        id: id.to_string(),
        name: name.to_string(),
        category: category.to_string(),
        samples: entries,
    };
    let out_path = out_dir.join(format!("{id}.sgig"));
    write_sgig_file(&out_path, &meta, &payloads).map_err(|e| e.to_string())
}

fn pack_single_file_bank(
    file: &Path,
    id: &str,
    name: &str,
    category: &str,
    root_midi: u8,
    out_dir: &Path,
) -> Result<(), String> {
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("flac")
        .to_lowercase();
    let bytes = fs::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let mut dec = decode_bytes(bytes, &ext)?;
    let (loop_start, loop_end) =
        configure_sustain_loop(&mut dec.pcm, dec.channels as usize, dec.sample_rate, id);
    dec.frames = (dec.pcm.len() / dec.channels.max(1) as usize) as u32;
    let encoded = encode_pcm16(&dec.pcm);
    let stem = file
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(id)
        .to_string();
    let meta = BankMeta {
        id: id.to_string(),
        name: name.to_string(),
        category: category.to_string(),
        samples: vec![SampleEntryMeta {
            name: stem,
            root_note: root_midi,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            sample_rate: dec.sample_rate,
            channels: dec.channels,
            frames: dec.frames,
            loop_start,
            loop_end,
            codec: SampleCodec::Pcm16,
            data_offset: 0,
            data_len: 0,
        }],
    };
    let out_path = out_dir.join(format!("{id}.sgig"));
    write_sgig_file(&out_path, &meta, &[encoded]).map_err(|e| e.to_string())
}

fn pack_anchor_map_bank(
    anchors: &[(u8, PathBuf)],
    id: &str,
    name: &str,
    category: &str,
    out_dir: &Path,
) -> Result<(), String> {
    let mut entries = Vec::new();
    let mut payloads = Vec::new();
    for (root_midi, file) in anchors {
        let ext = file
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("mp3")
            .to_lowercase();
        let bytes = match fs::read(file) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let mut dec = match decode_bytes(bytes, &ext) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let (loop_start, loop_end) =
            configure_sustain_loop(&mut dec.pcm, dec.channels as usize, dec.sample_rate, id);
        dec.frames = (dec.pcm.len() / dec.channels.max(1) as usize) as u32;
        let encoded = encode_pcm16(&dec.pcm);
        let stem = file
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("sample")
            .to_string();
        entries.push(SampleEntryMeta {
            name: stem,
            root_note: *root_midi,
            key_low: *root_midi,
            key_high: *root_midi,
            vel_low: 1,
            vel_high: 127,
            sample_rate: dec.sample_rate,
            channels: dec.channels,
            frames: dec.frames,
            loop_start,
            loop_end,
            codec: SampleCodec::Pcm16,
            data_offset: 0,
            data_len: 0,
        });
        payloads.push(encoded);
    }
    if entries.is_empty() {
        return Err(format!("No decodable anchor files for {id}"));
    }
    assign_key_ranges(&mut entries);
    let meta = BankMeta {
        id: id.to_string(),
        name: name.to_string(),
        category: category.to_string(),
        samples: entries,
    };
    let out_path = out_dir.join(format!("{id}.sgig"));
    write_sgig_file(&out_path, &meta, &payloads).map_err(|e| e.to_string())
}

const ANIMAL_EDM_MANIFEST: &[(&str, &str, &str, u8)] = &[
    (
        "animal_drop_pluck_1",
        "Stadium Drop Pluck 1",
        "animal_shot_001.flac",
        72,
    ),
    (
        "animal_festival_lead_1",
        "Stadium Festival Lead 1",
        "animal_shot_002.flac",
        72,
    ),
    (
        "animal_dutch_pluck",
        "Stadium Dutch Drop Pluck",
        "animal_shot_003.flac",
        72,
    ),
    (
        "animal_anthem_drone",
        "Stadium Anthem Drone Lead",
        "animal_shot_005.flac",
        48,
    ),
    (
        "animal_punch_bass_1",
        "Stadium Punchy Synth Bass 1",
        "animal_shot_004.flac",
        48,
    ),
    (
        "animal_bounce_lead",
        "Stadium Bounce Drop Lead",
        "animal_shot_007.flac",
        72,
    ),
    (
        "animal_sub_drop_bass_1",
        "Stadium Sub Drop Bass 1",
        "animal_shot_008.flac",
        36,
    ),
    (
        "animal_club_bass_pluck",
        "Stadium Club Bass Pluck",
        "animal_shot_009.flac",
        48,
    ),
    (
        "animal_punch_bass_2",
        "Stadium Punchy Synth Bass 2",
        "animal_shot_010.flac",
        48,
    ),
    (
        "animal_deep_club_bass",
        "Stadium Deep Club Bass",
        "animal_shot_011.flac",
        48,
    ),
    (
        "animal_festival_lead_2",
        "Stadium Festival Lead 2",
        "animal_shot_012.flac",
        72,
    ),
    (
        "animal_mid_anthem_stab",
        "Stadium Mid Anthem Stab",
        "animal_shot_013.flac",
        60,
    ),
    (
        "animal_power_saw",
        "Stadium Power Saw Lead",
        "animal_shot_014.flac",
        60,
    ),
    (
        "animal_sub_drop_bass_2",
        "Stadium Sub Drop Bass 2",
        "animal_shot_015.flac",
        36,
    ),
    (
        "animal_garrix_pluck",
        "Stadium Modern Drop Pluck",
        "animal_shot_016.flac",
        72,
    ),
    (
        "animal_heavy_sub_bass",
        "Stadium Heavy Sub Bass",
        "animal_shot_017.flac",
        36,
    ),
    (
        "animal_anthem_lead_c4",
        "Stadium Anthem Lead C4",
        "animal_shot_018.flac",
        60,
    ),
    (
        "animal_stadium_saw",
        "Stadium Mainstage Saw",
        "animal_shot_019.flac",
        60,
    ),
    (
        "animal_attack_bass",
        "Stadium Attack Bass Pluck",
        "animal_shot_020.flac",
        48,
    ),
    (
        "animal_sub_boom_bass",
        "Stadium Sub Boom Bass",
        "animal_shot_021.flac",
        36,
    ),
    (
        "animal_sharp_pluck",
        "Stadium Sharp Drop Pluck",
        "animal_shot_022.flac",
        72,
    ),
    (
        "animal_saw_bass",
        "Stadium Saw Bass Drop",
        "animal_shot_023.flac",
        48,
    ),
    (
        "animal_screamer_lead",
        "Stadium Screamer Lead",
        "animal_shot_024.flac",
        72,
    ),
    (
        "animal_electro_bass",
        "Stadium Electro Bass",
        "animal_shot_025.flac",
        48,
    ),
    (
        "animal_dirty_dutch_bass",
        "Stadium Dirty Dutch Bass",
        "animal_shot_026.flac",
        48,
    ),
    (
        "animal_low_sub_pulse",
        "Stadium Low Sub Pulse",
        "animal_shot_027.flac",
        36,
    ),
    (
        "animal_staccato_pluck",
        "Stadium Staccato Pluck",
        "animal_shot_028.flac",
        72,
    ),
    (
        "animal_rave_stab",
        "Stadium Rave Drop Stab",
        "animal_shot_029.flac",
        72,
    ),
    (
        "animal_club_sub_boom",
        "Stadium Club Sub Boom",
        "animal_shot_030.flac",
        36,
    ),
    (
        "animal_monster_sub",
        "Stadium Monster Sub Drop",
        "animal_shot_032.flac",
        36,
    ),
    (
        "animal_high_whistle_lead",
        "Stadium High Whistle Lead",
        "animal_shot_033.flac",
        84,
    ),
    (
        "animal_groove_bass",
        "Stadium Groove Bass Pluck",
        "animal_shot_034.flac",
        48,
    ),
    (
        "animal_sub_impact_bass",
        "Stadium Sub Impact Bass",
        "animal_shot_035.flac",
        36,
    ),
    (
        "animal_fx_riser_1",
        "Stadium 128BPM Noise Riser",
        "animal_fx_riser_1.flac",
        60,
    ),
    (
        "animal_fx_downlifter_1",
        "Stadium Drop Downlifter",
        "animal_fx_downlifter_1.flac",
        60,
    ),
    (
        "animal_fx_impact_1",
        "Stadium Big Room Impact",
        "animal_fx_impact_1.flac",
        60,
    ),
];

const BLOOM_EDM_MANIFEST: &[(&str, &str, &str, u8)] = &[
    (
        "bloom_closer_lead",
        "Modern Pop Lead - Closer",
        "bloom_shot_026_hyper_saw.flac",
        60,
    ),
    (
        "bloom_roses_lead",
        "Modern Pop Lead - Roses",
        "bloom_shot_025_pop_saw.flac",
        60,
    ),
    (
        "bloom_inside_out_lead",
        "Modern Pop Lead - Inside Out",
        "bloom_shot_032_vocal_lead.flac",
        60,
    ),
    (
        "bloom_let_you_go_lead",
        "Modern Soaring Lead - Let You Go",
        "bloom_shot_002_soaring_lead.flac",
        72,
    ),
    (
        "bloom_wise_lead",
        "Modern Drop Saw - Wise",
        "bloom_shot_024_drop_saw.flac",
        60,
    ),
    (
        "bloom_paris_pad",
        "Future Chord Swell - Paris",
        "bloom_shot_022_flume_chord.flac",
        60,
    ),
    (
        "bloom_knowledge_pad",
        "Future Chord Swell - Knowledge",
        "bloom_shot_023_chord_swell.flac",
        60,
    ),
    (
        "bloom_outside_in_pad",
        "Modern Vocal Stab - Outside In",
        "bloom_shot_016_vocal_stab.flac",
        72,
    ),
    (
        "bloom_all_we_know_pluck",
        "Modern Glassy Pluck - All We Know",
        "bloom_shot_012_glassy_pluck.flac",
        72,
    ),
    (
        "bloom_breakdown_bass",
        "Modern Gritty Reese - Breakdown",
        "bloom_shot_033_gritty_reese.flac",
        48,
    ),
    (
        "bloom_crushed_sub",
        "Modern Punch Bass - Crushed Sub",
        "bloom_shot_015_punch_bass.flac",
        48,
    ),
    (
        "bloom_so_far_pad",
        "Modern FM Pluck Bass - So Far",
        "bloom_shot_017_fm_pluck_bass.flac",
        48,
    ),
];

fn i16_slice_to_le_bytes(pcm: &[i16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(pcm.len() * 2);
    for &s in pcm {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

fn clean_banks_dir(banks_dir: &Path) -> Result<(), String> {
    let mut sgig_paths: Vec<PathBuf> = fs::read_dir(banks_dir)
        .map_err(|e| format!("read {}: {e}", banks_dir.display()))?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("sgig"))
        .collect();
    sgig_paths.sort();

    let mut banks_scanned = 0usize;
    let mut banks_modified = 0usize;
    let mut samples_truncated = 0usize;
    let mut samples_tail_smoothed = 0usize;

    for path in &sgig_paths {
        let bank = load_sgig_file(path)?;
        banks_scanned += 1;
        if is_non_melodic_or_loop_effect_bank(&bank.meta.id) {
            continue;
        }

        let mut new_meta = bank.meta.clone();
        let mut payloads = Vec::with_capacity(bank.samples.len());
        let mut bank_dirty = false;

        for (idx, s) in bank.samples.iter().enumerate() {
            if s.meta.codec == SampleCodec::Pcm16 && s.meta.loop_start.is_none() {
                let ch = (s.meta.channels as usize).clamp(1, 2);
                let sr = s.meta.sample_rate;
                let mut pcm_f32: Vec<f32> = s.pcm.iter().map(|&v| v as f32 / 32768.0).collect();
                let truncated = truncate_post_silence_retrigger(&mut pcm_f32, ch, sr);
                let faded = apply_smooth_tail_fade(&mut pcm_f32, ch, sr, &bank.meta.id, truncated);
                if truncated || faded {
                    apply_onset_declick(&mut pcm_f32, ch);
                    new_meta.samples[idx].frames = (pcm_f32.len() / ch) as u32;
                    payloads.push(encode_pcm16(&pcm_f32));
                    bank_dirty = true;
                    if truncated {
                        samples_truncated += 1;
                    }
                    if faded {
                        samples_tail_smoothed += 1;
                    }
                    continue;
                }
            }

            let raw_payload = match s.meta.codec {
                SampleCodec::Pcm16 => i16_slice_to_le_bytes(&s.pcm),
                SampleCodec::ImaAdpcm => {
                    let ch = (s.meta.channels as usize).clamp(1, 2);
                    let pcm_f32: Vec<f32> = s.pcm.iter().map(|&v| v as f32 / 32768.0).collect();
                    encode_ima_adpcm(&pcm_f32, ch)
                }
            };
            payloads.push(raw_payload);
        }

        if bank_dirty {
            write_sgig_file(path, &new_meta, &payloads).map_err(|e| e.to_string())?;
            banks_modified += 1;
        }
    }

    println!(
        "Cleaned banks in {}: scanned {banks_scanned}, modified {banks_modified}, truncated {samples_truncated} stray re-triggers, smoothed {samples_tail_smoothed} tails.",
        banks_dir.display()
    );
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) == Some("--clean-banks") {
        let Some(dir) = args.get(2) else {
            eprintln!("Usage: soundgig-packer --clean-banks <banks_dir>");
            std::process::exit(1);
        };
        if let Err(e) = clean_banks_dir(Path::new(dir)) {
            eprintln!("ERROR cleaning banks: {e}");
            std::process::exit(1);
        }
        return;
    }
    if args.get(1).map(|s| s.as_str()) == Some("--single") {
        if args.len() < 7 {
            eprintln!("Usage: soundgig-packer --single <input_audio> <out_banks_dir> <bank_id> <display_name> <category> [root_midi]");
            std::process::exit(1);
        }
        let file = PathBuf::from(&args[2]);
        let out_dir = PathBuf::from(&args[3]);
        let id = &args[4];
        let name = &args[5];
        let category = &args[6];
        let root_midi: u8 = args.get(7).and_then(|s| s.parse().ok()).unwrap_or(60);
        fs::create_dir_all(&out_dir).expect("create output dir");
        if let Err(e) = pack_single_file_bank(&file, id, name, category, root_midi, &out_dir) {
            eprintln!("ERROR packing {id}: {e}");
            std::process::exit(1);
        }
        println!("Packed single bank {id}.sgig from {}", file.display());
        return;
    }
    if args.get(1).map(|s| s.as_str()) == Some("--folder") {
        if args.len() < 7 {
            eprintln!("Usage: soundgig-packer --folder <input_wav_dir> <out_banks_dir> <bank_id> <display_name> <category>");
            std::process::exit(1);
        }
        let dir = PathBuf::from(&args[2]);
        let out_dir = PathBuf::from(&args[3]);
        let id = &args[4];
        let name = &args[5];
        let category = &args[6];
        fs::create_dir_all(&out_dir).expect("create output dir");
        if let Err(e) = pack_folder_bank(&dir, id, name, category, &out_dir) {
            eprintln!("ERROR packing folder bank {id}: {e}");
            std::process::exit(1);
        }
        println!("Packed folder bank {id}.sgig from {}", dir.display());
        return;
    }
    if args.len() < 3 {
        eprintln!("Usage: soundgig-packer <X:\\midikey\\public> <out_banks_dir>");
        std::process::exit(1);
    }
    let src_root = PathBuf::from(&args[1]);
    let out_dir = PathBuf::from(&args[2]);
    fs::create_dir_all(&out_dir).expect("create output dir");

    // 1. Collect jobs
    enum Job {
        SoundFont(PathBuf),
        Folder {
            dir: PathBuf,
            id: String,
            name: String,
            category: String,
        },
        SingleFile {
            file: PathBuf,
            id: String,
            name: String,
            category: String,
            root_midi: u8,
        },
        AnchorMap {
            anchors: Vec<(u8, PathBuf)>,
            id: String,
            name: String,
            category: String,
        },
    }
    let mut jobs = Vec::new();

    // Abletunes
    for (sub, name) in [
        ("fm_piano", "Abletunes Studio FM Piano (DX7)"),
        ("upright_piano", "Abletunes Upright Piano"),
    ] {
        let p = src_root.join("abletunes").join(sub);
        if p.is_dir() {
            jobs.push(Job::Folder {
                dir: p,
                id: format!("abletunes_{sub}"),
                name: name.into(),
                category: "Piano".into(),
            });
        }
    }

    // Individual Animal EDM & Bloom EDM instruments
    let animal_dir = src_root.join("samples").join("animal_edm");
    for &(id, name, file, root_midi) in ANIMAL_EDM_MANIFEST {
        let fp = animal_dir.join(file);
        if fp.is_file() {
            jobs.push(Job::SingleFile {
                file: fp,
                id: id.into(),
                name: name.into(),
                category: "EDM Stadium".into(),
                root_midi,
            });
        }
    }
    let bloom_dir = src_root.join("samples").join("bloom_edm");
    for &(id, name, file, root_midi) in BLOOM_EDM_MANIFEST {
        let fp = bloom_dir.join(file);
        if fp.is_file() {
            jobs.push(Job::SingleFile {
                file: fp,
                id: id.into(),
                name: name.into(),
                category: "EDM Future Bass".into(),
                root_midi,
            });
        }
    }

    // Synthesizer You folder
    let sy_dir = src_root.join("samples").join("synthesizer_you");
    if sy_dir.is_dir() {
        jobs.push(Job::Folder {
            dir: sy_dir,
            id: "sample_synthesizer_you".into(),
            name: "Synthesizer You".into(),
            category: "Synth".into(),
        });
    }

    // Banks: handle nested collections (yamaha-eos/*, user-bank/*, korg/*) + flat drum banks
    let banks_dir = src_root.join("banks");
    if banks_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(&banks_dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if !p.is_dir() {
                    continue;
                }
                let fname = entry.file_name().to_string_lossy().to_string();
                match fname.as_str() {
                    "yamaha-eos" | "user-bank" | "korg" => {
                        if let Ok(sub_rd) = fs::read_dir(&p) {
                            for sub in sub_rd.flatten() {
                                let sp = sub.path();
                                if sp.is_dir() {
                                    let sub_id = sub.file_name().to_string_lossy().to_string();
                                    let id = if fname == "korg" {
                                        format!("korg_{sub_id}")
                                    } else {
                                        sub_id.clone()
                                    };
                                    if matches!(
                                        id.as_str(),
                                        "edm_bigroom_saw"
                                            | "jns_bowed_glass"
                                            | "eos_extacy"
                                            | "eos_synbass101"
                                    ) {
                                        continue;
                                    }
                                    let cat = match fname.as_str() {
                                        "yamaha-eos" => "Yamaha EOS",
                                        "user-bank" => "User EDM / Synth",
                                        _ => "Korg PCM",
                                    };
                                    jobs.push(Job::Folder {
                                        dir: sp,
                                        id,
                                        name: sub_id.replace('_', " "),
                                        category: cat.into(),
                                    });
                                }
                            }
                        }
                    }
                    _ => {
                        jobs.push(Job::Folder {
                            dir: p,
                            id: format!("bank_{fname}"),
                            name: fname.replace('_', " "),
                            category: "Drums & Percussion".into(),
                        });
                    }
                }
            }
        }
    }

    // Soundfonts-bin
    let sf_dir = src_root.join("soundfonts-bin");
    if sf_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(&sf_dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.extension().and_then(|e| e.to_str()) == Some("json") {
                    jobs.push(Job::SoundFont(p));
                }
            }
        }
    }

    // Virtual & cross-folder anchor banks (exact studio parity)
    let eos_dir = banks_dir.join("yamaha-eos");
    let user_dir = banks_dir.join("user-bank");

    let midi_grand_anchors: Vec<(u8, PathBuf)> = (21u8..=108)
        .step_by(3)
        .map(|m| (m, eos_dir.join("eos_cp80").join(format!("{m}.mp3"))))
        .filter(|(_, p)| p.is_file())
        .collect();
    if !midi_grand_anchors.is_empty() {
        jobs.push(Job::AnchorMap {
            anchors: midi_grand_anchors,
            id: "eos_midi_grand".into(),
            name: "Pf:Midi Grand".into(),
            category: "Yamaha EOS".into(),
        });
    }

    let seq_ana_anchors: Vec<(u8, PathBuf)> = [36u8, 48, 60, 72, 84]
        .into_iter()
        .map(|m| (m, eos_dir.join("eos_extacy").join(format!("{m}.mp3"))))
        .filter(|(_, p)| p.is_file())
        .collect();
    if !seq_ana_anchors.is_empty() {
        jobs.push(Job::AnchorMap {
            anchors: seq_ana_anchors,
            id: "eos_seq_ana".into(),
            name: "Ld:Seq Ana".into(),
            category: "Yamaha EOS".into(),
        });
    }

    let trance_oct2_file = user_dir.join("edm_trance_synth").join("60.mp3");
    if trance_oct2_file.is_file() {
        jobs.push(Job::SingleFile {
            file: trance_oct2_file,
            id: "edm_trance_oct2".into(),
            name: "Trance Synth Oct2".into(),
            category: "User EDM / Synth".into(),
            root_midi: 60,
        });
    }

    let bigroom_anchors: Vec<(u8, PathBuf)> = vec![
        (24, user_dir.join("edm_bigroom_saw").join("24.mp3")),
        (41, user_dir.join("edm_bigroom_saw").join("41.mp3")),
        (57, user_dir.join("edm_bigroom_saw").join("57.mp3")),
        (84, user_dir.join("edm_club_saw1").join("84.mp3")),
        (108, user_dir.join("edm_club_saw1").join("108.mp3")),
    ]
    .into_iter()
    .filter(|(_, p)| p.is_file())
    .collect();
    if !bigroom_anchors.is_empty() {
        jobs.push(Job::AnchorMap {
            anchors: bigroom_anchors,
            id: "edm_bigroom_saw".into(),
            name: "Big Room Saw".into(),
            category: "User EDM / Synth".into(),
        });
    }

    let bowed_anchors: Vec<(u8, PathBuf)> = vec![
        (49, user_dir.join("jns_bowed_glass").join("49.mp3")),
        (74, user_dir.join("jns_halo_pad").join("74.mp3")),
        (99, user_dir.join("jns_halo_pad").join("99.mp3")),
    ]
    .into_iter()
    .filter(|(_, p)| p.is_file())
    .collect();
    if !bowed_anchors.is_empty() {
        jobs.push(Job::AnchorMap {
            anchors: bowed_anchors,
            id: "jns_bowed_glass".into(),
            name: "Bowed Crystal Glass".into(),
            category: "User EDM / Synth".into(),
        });
    }

    let mut extacy_anchors: Vec<(u8, PathBuf)> = [36u8, 42, 48, 54, 60, 66, 72, 78, 84, 90]
        .into_iter()
        .map(|m| (m, eos_dir.join("eos_extacy").join(format!("{m}.mp3"))))
        .collect();
    extacy_anchors.push((96, eos_dir.join("eos_saw900").join("96.mp3")));
    extacy_anchors.push((108, eos_dir.join("eos_saw900").join("108.mp3")));
    let extacy_anchors: Vec<(u8, PathBuf)> = extacy_anchors
        .into_iter()
        .filter(|(_, p)| p.is_file())
        .collect();
    if !extacy_anchors.is_empty() {
        jobs.push(Job::AnchorMap {
            anchors: extacy_anchors,
            id: "eos_extacy".into(),
            name: "Ld:EXTACY".into(),
            category: "Yamaha EOS".into(),
        });
    }

    let synbass101_anchors: Vec<(u8, PathBuf)> = vec![
        (36, eos_dir.join("eos_synbass101").join("36.mp3")),
        (48, eos_dir.join("eos_seq_bass").join("30.mp3")),
    ]
    .into_iter()
    .filter(|(_, p)| p.is_file())
    .collect();
    if !synbass101_anchors.is_empty() {
        jobs.push(Job::AnchorMap {
            anchors: synbass101_anchors,
            id: "eos_synbass101".into(),
            name: "Ba:SynBass101".into(),
            category: "Yamaha EOS".into(),
        });
    }

    // Distinct single-instrument percussion sub-banks so PRC03..PRC08 are not identical
    for (id, name, subpath) in [
        (
            "percussion_conga",
            "Afro-Cuban Congas",
            "mth_ethnic/D#4.flac",
        ),
        (
            "percussion_bongo",
            "Bongo High/Low Slap",
            "mth_ethnic/C4.flac",
        ),
        (
            "percussion_timbales",
            "Latin Timbales Rim",
            "mth_ethnic/F4.flac",
        ),
        (
            "percussion_shaker",
            "Latin Shakers & Maracas",
            "mth_ethnic/A#5.flac",
        ),
        (
            "percussion_cowbell",
            "Brass Section Cowbell",
            "mth_ethnic/G#3.flac",
        ),
        (
            "percussion_clap",
            "Multi Handclap Stack",
            "mth_tr909/D#2.flac",
        ),
        (
            "percussion_tambourine",
            "Studio Tambourine",
            "mth_std1/F#3.flac",
        ),
        (
            "percussion_triangle",
            "Orchestral Triangle",
            "mth_std1/A5.flac",
        ),
        (
            "percussion_whistle",
            "Carnival Samba Whistle",
            "mth_ethnic/B4.flac",
        ),
    ] {
        let fp = banks_dir.join(subpath);
        if fp.is_file() {
            jobs.push(Job::SingleFile {
                file: fp,
                id: id.into(),
                name: name.into(),
                category: "Drums & Percussion".into(),
                root_midi: 60,
            });
        }
    }

    println!(
        "Packing {} banks into {} ...",
        jobs.len(),
        out_dir.display()
    );
    let ok_count = std::sync::atomic::AtomicUsize::new(0);
    let err_count = std::sync::atomic::AtomicUsize::new(0);

    jobs.par_iter().for_each(|job| {
        let res = match job {
            Job::SoundFont(p) => pack_soundfont_bin(p, &out_dir),
            Job::Folder {
                dir,
                id,
                name,
                category,
            } => pack_folder_bank(dir, id, name, category, &out_dir),
            Job::SingleFile {
                file,
                id,
                name,
                category,
                root_midi,
            } => pack_single_file_bank(file, id, name, category, *root_midi, &out_dir),
            Job::AnchorMap {
                anchors,
                id,
                name,
                category,
            } => pack_anchor_map_bank(anchors, id, name, category, &out_dir),
        };
        match res {
            Ok(()) => {
                ok_count.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
            Err(e) => {
                err_count.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                eprintln!("WARN: {e}");
            }
        }
    });

    println!(
        "Done! Packed {} banks ({} warnings).",
        ok_count.load(std::sync::atomic::Ordering::Relaxed),
        err_count.load(std::sync::atomic::Ordering::Relaxed)
    );
}

#[cfg(test)]
mod tests {
    use super::{
        apply_onset_declick, apply_smooth_tail_fade, configure_sustain_loop,
        is_non_melodic_or_loop_effect_bank, truncate_post_silence_retrigger, velocity_bounds,
    };

    #[test]
    fn onset_declick_ramps_immediate_non_zero_start_without_altering_tail() {
        let ch = 2usize;
        let frames = 40usize;
        let mut buf = vec![0.25_f32; frames * ch];
        apply_onset_declick(&mut buf, ch);
        assert_eq!(buf[0], 0.0);
        assert_eq!(buf[1], 0.0);
        assert!(buf[12 * ch] > 0.05 && buf[12 * ch] < 0.25);
        assert!((buf[24 * ch] - 0.25).abs() < 1e-6);
        assert!((buf[24 * ch + 1] - 0.25).abs() < 1e-6);
    }

    #[test]
    fn truncate_post_silence_retrigger_removes_stray_second_note_after_silence() {
        let sr = 44_100u32;
        let ch = 2usize;
        let total_frames = (sr as usize) * 2;
        let mut buf = vec![0.0_f32; total_frames * ch];
        // First note: 0.0s..0.9s decaying sine
        for f in 0..(sr as usize * 9 / 10) {
            let t = f as f32 / sr as f32;
            let amp = 0.4 * (-t * 4.5).exp();
            let v = amp * (2.0 * std::f32::consts::PI * 220.0 * t).sin();
            buf[f * ch] = v;
            buf[f * ch + 1] = v;
        }
        // 0.9s..1.4s silence, then stray second note at 1.4s..1.9s
        for f in (sr as usize * 14 / 10)..(sr as usize * 19 / 10) {
            let t = f as f32 / sr as f32;
            let v = 0.25 * (2.0 * std::f32::consts::PI * 220.0 * t).sin();
            buf[f * ch] = v;
            buf[f * ch + 1] = v;
        }

        let truncated = truncate_post_silence_retrigger(&mut buf, ch, sr);
        assert!(truncated);
        let new_frames = buf.len() / ch;
        assert!(
            new_frames >= (sr as usize * 85) / 100 && new_frames <= (sr as usize * 135) / 100,
            "Expected cut inside the silent gap (got {new_frames} frames)"
        );
    }

    #[test]
    fn truncate_post_silence_retrigger_preserves_brief_tremolo_dip() {
        let sr = 44_100u32;
        let ch = 1usize;
        let total_frames = (sr as usize) * 2;
        let mut buf = Vec::with_capacity(total_frames);
        for f in 0..total_frames {
            let t = f as f32 / sr as f32;
            // Brief 10ms dip near zero at 0.8s (shorter than 2x20ms quiet bins)
            let env = if (0.795..0.805).contains(&t) {
                0.002
            } else {
                0.25
            };
            buf.push(env * (2.0 * std::f32::consts::PI * 261.63 * t).sin());
        }
        assert!(!truncate_post_silence_retrigger(&mut buf, ch, sr));
        assert_eq!(buf.len(), total_frames);
    }

    #[test]
    fn smooth_tail_fade_ramps_ringing_melodic_tail_and_is_idempotent() {
        let sr = 44_100u32;
        let ch = 2usize;
        let total_frames = (sr as usize) * 2;
        let mut buf = vec![0.0_f32; total_frames * ch];
        for f in 0..total_frames {
            let t = f as f32 / sr as f32;
            let v = 0.20 * (2.0 * std::f32::consts::PI * 196.0 * t).sin();
            buf[f * ch] = v;
            buf[f * ch + 1] = v;
        }
        assert!(apply_smooth_tail_fade(
            &mut buf,
            ch,
            sr,
            "sc55_phantom_ep",
            false
        ));
        assert_eq!(buf[(total_frames - 1) * ch], 0.0);
        assert_eq!(buf[(total_frames - 1) * ch + 1], 0.0);
        // Second pass must be a strict no-op
        assert!(!apply_smooth_tail_fade(
            &mut buf,
            ch,
            sr,
            "sc55_phantom_ep",
            false
        ));
    }

    #[test]
    fn non_melodic_banks_skip_retrigger_truncation_and_long_fade() {
        assert!(is_non_melodic_or_loop_effect_bank("bank_rx7_drums"));
        assert!(is_non_melodic_or_loop_effect_bank("sample_synthesizer_you"));
        assert!(is_non_melodic_or_loop_effect_bank("sf_dj_scratch_r"));
        assert!(!is_non_melodic_or_loop_effect_bank("sc55_phantom_ep"));
        assert!(!is_non_melodic_or_loop_effect_bank("sc55_lofi_rhodes"));
        assert!(!is_non_melodic_or_loop_effect_bank("sc55_vintage_ep"));

        let sr = 44_100u32;
        let ch = 1usize;
        let mut buf = vec![0.35_f32; sr as usize];
        assert!(!apply_smooth_tail_fade(
            &mut buf,
            ch,
            sr,
            "bank_rx7_drums",
            false
        ));
    }

    #[test]
    fn dx7_velocity_bounds_cover_full_range_without_gaps() {
        assert_eq!(velocity_bounds("60_vl_soft"), (1, 85));
        assert_eq!(velocity_bounds("60_vl_hard"), (86, 127));
        assert_eq!(velocity_bounds("60"), (1, 127));
    }

    #[test]
    fn dx7_sustain_loop_classification_matches_instrument_roles() {
        let sr = 48_000u32;
        let ch = 2usize;
        let frames = sr as usize; // 1.0 s
        let make_sine = || {
            let mut out = Vec::with_capacity(frames * ch);
            for f in 0..frames {
                let t = f as f32 / sr as f32;
                let v = 0.25 * (2.0 * std::f32::consts::PI * 220.0 * t).sin();
                out.push(v);
                out.push(v);
            }
            out
        };

        for one_shot in [
            "dx7_galaxy_ep5",
            "dx7_epiano_1",
            "dx7_wurlitzer",
            "dx7_solid_bass",
        ] {
            let mut buf = make_sine();
            assert_eq!(
                configure_sustain_loop(&mut buf, ch, sr, one_shot),
                (None, None),
                "expected {one_shot} to remain unlooped one-shot"
            );
        }

        for looped in [
            "dx7_shimmer",
            "dx7_chime_voice",
            "dx7_lyle_mays",
            "dx7_synth_brass",
            "roland_juno_strings",
        ] {
            let mut buf = make_sine();
            let (ls, le) = configure_sustain_loop(&mut buf, ch, sr, looped);
            assert!(
                ls.is_some() && le.is_some() && le > ls,
                "expected {looped} to receive valid sustain loop"
            );
        }
    }
}

//! Control-plane user SoundFont (`.sf2`) and `.wav` importer converting user audio
//! into canonical `.sgig` bank files stored in a dedicated `user_banks/` directory.
//!
//! Zero extra crate dependencies and zero real-time audio path involvement:
//! compiles for both Windows (`soundgig-tauri`) and Android (`soundgig-ffi`).

use serde::{Deserialize, Serialize};
use soundgig_core::{
    encode_pcm16, load_sgig_file, resample_linear_interleaved, write_sgig_file, BankMeta,
    SampleCodec, SampleEntryMeta, CANONICAL_BANK_SAMPLE_RATE, MAX_SAMPLE_RATE, MIN_SAMPLE_RATE,
};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

/// Hard file-size ceiling for user `.sf2` / `.wav` imports (128 MiB).
pub const MAX_IMPORT_BYTES: usize = 128 * 1024 * 1024;
/// Maximum display name length stored in `.sgig` metadata.
pub const MAX_USER_NAME_LEN: usize = 64;
/// Hard ceiling on decoded WAV frames to guard against malformed huge headers (~5 min @ 48 kHz).
const MAX_WAV_FRAMES: usize = 48_000 * 300;
/// Hard ceiling on samples per single imported SF2 zone (~60 s @ 48 kHz).
const MAX_SF2_ZONE_FRAMES: usize = 48_000 * 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sf2PresetInfo {
    pub bank: u16,
    pub program: u16,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserBankInfo {
    pub id: String,
    pub name: String,
    pub category: String,
}

#[inline]
fn read_u16_le(buf: &[u8], offset: usize) -> Option<u16> {
    let bytes: [u8; 2] = buf.get(offset..offset + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(bytes))
}

#[inline]
fn read_u32_le(buf: &[u8], offset: usize) -> Option<u32> {
    let bytes: [u8; 4] = buf.get(offset..offset + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(bytes))
}

fn read_sf2_name(buf: &[u8]) -> String {
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).trim().to_string()
}

/// Sanitize a user-provided display name for storage and UI display.
pub fn sanitize_user_display_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_USER_NAME_LEN)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "User Sound".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Sanitize any untrusted name into a safe slug (`[a-z0-9_]+`, no path traversal).
pub fn sanitize_user_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(48));
    let mut prev_underscore = true;
    for c in raw.chars() {
        if out.len() >= 48 {
            break;
        }
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            prev_underscore = false;
        } else if !prev_underscore {
            out.push('_');
            prev_underscore = true;
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "sound".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Build a canonical user bank ID (`user_<slug>`).
pub fn make_user_bank_id(raw_name: &str) -> String {
    format!("user_{}", sanitize_user_slug(raw_name))
}

/// Verify a bank ID is strictly a safe `user_*` identifier with no traversal characters.
pub fn is_valid_user_bank_id(id: &str) -> bool {
    if !id.starts_with("user_") || id.len() < 6 || id.len() > 80 {
        return false;
    }
    id.bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn validate_import_size(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("File is empty".into());
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(format!(
            "File exceeds maximum import size ({} MB limit)",
            MAX_IMPORT_BYTES / (1024 * 1024)
        ));
    }
    Ok(())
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

fn effective_sample_rate_with_cents(sample_rate: u32, total_cents: i32) -> u32 {
    if sample_rate == 0 || total_cents == 0 {
        return sample_rate.clamp(MIN_SAMPLE_RATE, MAX_SAMPLE_RATE);
    }
    let ratio = 2.0_f64.powf(total_cents as f64 / 1200.0);
    (sample_rate as f64 * ratio)
        .round()
        .clamp(MIN_SAMPLE_RATE as f64, MAX_SAMPLE_RATE as f64) as u32
}

fn normalize_sf2_key_ranges(entries: &mut [SampleEntryMeta]) {
    let mut by_vel: HashMap<(u8, u8), Vec<usize>> = HashMap::new();
    for (i, e) in entries.iter().enumerate() {
        by_vel.entry((e.vel_low, e.vel_high)).or_default().push(i);
    }
    for (_, mut idxs) in by_vel {
        idxs.sort_by_key(|&i| {
            (
                entries[i].root_note,
                entries[i].key_low,
                entries[i].key_high,
            )
        });
        for pos in 0..idxs.len() {
            let cur = idxs[pos];
            let low = if pos == 0 {
                0
            } else {
                let prev = &entries[idxs[pos - 1]];
                let mid = prev.root_note + (entries[cur].root_note - prev.root_note) / 2 + 1;
                prev.key_high
                    .saturating_add(1)
                    .max(entries[cur].key_low.min(mid))
            };
            let high = if pos + 1 == idxs.len() {
                127
            } else {
                let next = &entries[idxs[pos + 1]];
                let mid = entries[cur].root_note + (next.root_note - entries[cur].root_note) / 2;
                entries[cur].key_high.max(low).min(next.root_note).max(mid)
            };
            entries[cur].key_low = low;
            entries[cur].key_high = high.max(low);
            if pos + 1 < idxs.len() {
                let next = idxs[pos + 1];
                if entries[next].key_low <= entries[cur].key_high {
                    entries[next].key_low = entries[cur].key_high.saturating_add(1);
                }
            }
        }
    }
}

struct Sf2SampleHdr {
    name: String,
    start: usize,
    end: usize,
    loop_start: usize,
    loop_end: usize,
    sample_rate: u32,
    root_note: u8,
    pitch_corr: i8,
}

#[derive(Clone, Copy)]
struct Sf2InstZoneState {
    key_low: u8,
    key_high: u8,
    vel_low: u8,
    vel_high: u8,
    coarse_tune: i32,
    fine_tune: i32,
    initial_filter_fc: i32,
    initial_attenuation: i32,
    sample_mode: u16,
    override_root: Option<u8>,
}

impl Default for Sf2InstZoneState {
    fn default() -> Self {
        Self {
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            coarse_tune: 0,
            fine_tune: 0,
            initial_filter_fc: 13_500,
            initial_attenuation: 0,
            sample_mode: 0,
            override_root: None,
        }
    }
}

fn apply_sf2_lowpass_loop_safe(
    pcm: &mut [f32],
    sr: u32,
    fc_hz: f64,
    loop_bounds: Option<(usize, usize)>,
) {
    if pcm.len() < 4 || sr == 0 {
        return;
    }
    let fc = fc_hz.clamp(120.0, (sr as f64) * 0.45);
    let w0 = 2.0 * std::f64::consts::PI * fc / (sr as f64);
    let cosw = w0.cos();
    let sinw = w0.sin();
    let alpha = sinw / (2.0 * std::f64::consts::FRAC_1_SQRT_2);
    let a0 = 1.0 + alpha;
    let b0 = ((1.0 - cosw) * 0.5) / a0;
    let b1 = (1.0 - cosw) / a0;
    let b2 = b0;
    let a1 = (-2.0 * cosw) / a0;
    let a2 = (1.0 - alpha) / a0;

    let run_biquad = |input: &[f32], mut z1: f64, mut z2: f64| -> (Vec<f32>, f64, f64) {
        let mut out = Vec::with_capacity(input.len());
        for &s in input {
            let x = s as f64;
            let y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            out.push((y as f32).clamp(-1.0, 1.0));
        }
        (out, z1, z2)
    };

    let (y_attack, z1, z2) = run_biquad(pcm, 0.0, 0.0);
    if let Some((ls, le)) = loop_bounds {
        if le > ls && le <= pcm.len() {
            let orig_loop = &pcm[ls..le];
            let (_, z1_w, z2_w) = run_biquad(orig_loop, z1, z2);
            let (mut y_loop, _, _) = run_biquad(orig_loop, z1_w, z2_w);
            let xf = (orig_loop.len() / 4).min(32);
            if xf > 1 {
                for (i, sample) in y_loop.iter_mut().take(xf).enumerate() {
                    let t = i as f32 / (xf - 1) as f32;
                    *sample = y_attack[ls + i] * (1.0 - t) + *sample * t;
                }
            }
            pcm.copy_from_slice(&y_attack);
            pcm[ls..le].copy_from_slice(&y_loop);
            return;
        }
    }
    pcm.copy_from_slice(&y_attack);
}

fn parse_sf2_chunks(data: &[u8]) -> Result<HashMap<[u8; 4], &[u8]>, String> {
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"sfbk" {
        return Err("Invalid SF2 header (expected RIFF/sfbk)".into());
    }
    let mut chunks = HashMap::new();
    let mut pos = 12usize;
    while pos + 8 <= data.len() {
        let cid: [u8; 4] = data[pos..pos + 4].try_into().unwrap();
        let clen = read_u32_le(data, pos + 4).unwrap_or(0) as usize;
        let body_start = pos + 8;
        let body_end = body_start.saturating_add(clen).min(data.len());
        let body = &data[body_start..body_end];
        if &cid == b"LIST" && body.len() >= 4 {
            let mut sub_pos = 4usize;
            while sub_pos + 8 <= body.len() {
                let scid: [u8; 4] = body[sub_pos..sub_pos + 4].try_into().unwrap();
                let sclen = read_u32_le(body, sub_pos + 4).unwrap_or(0) as usize;
                let sstart = sub_pos + 8;
                let send = sstart.saturating_add(sclen).min(body.len());
                chunks.insert(scid, &body[sstart..send]);
                sub_pos = sstart.saturating_add(sclen).saturating_add(sclen & 1);
            }
        }
        pos = body_start.saturating_add(clen).saturating_add(clen & 1);
    }
    Ok(chunks)
}

/// List all presets contained in an SF2 SoundFont byte buffer, sorted by `(bank, program)`.
pub fn list_sf2_presets(bytes: &[u8]) -> Result<Vec<Sf2PresetInfo>, String> {
    validate_import_size(bytes)?;
    let chunks = parse_sf2_chunks(bytes)?;
    let phdr = chunks
        .get(b"phdr")
        .copied()
        .ok_or_else(|| "Missing SF2 phdr chunk".to_string())?;
    let records = phdr.as_chunks::<38>().0;
    if records.len() < 2 {
        return Err("SF2 contains no presets".into());
    }
    let mut presets = Vec::with_capacity(records.len() - 1);
    // Last phdr record is always the EOP sentinel.
    for rec in &records[..records.len() - 1] {
        let name = read_sf2_name(&rec[0..20]);
        let program = read_u16_le(rec, 20).unwrap_or(0);
        let bank = read_u16_le(rec, 22).unwrap_or(0);
        if name.is_empty() {
            continue;
        }
        presets.push(Sf2PresetInfo {
            bank,
            program,
            name,
        });
    }
    presets.sort_by_key(|p| (p.bank, p.program));
    Ok(presets)
}

/// Extract a single SF2 preset `(bank, program)` and save it as a canonical `.sgig` bank
/// under `out_dir`. Returns `(bank_id, display_name, sgig_path)`.
pub fn import_sf2_preset_to_sgig(
    bytes: &[u8],
    bank: u16,
    program: u16,
    display_name: &str,
    out_dir: &Path,
) -> Result<(String, String, PathBuf), String> {
    validate_import_size(bytes)?;
    let chunks = parse_sf2_chunks(bytes)?;
    let get_chunk = |tag: &[u8; 4]| -> Result<&[u8], String> {
        chunks
            .get(tag)
            .copied()
            .ok_or_else(|| format!("Missing SF2 chunk {}", String::from_utf8_lossy(tag)))
    };

    let smpl = get_chunk(b"smpl")?;
    let phdr = get_chunk(b"phdr")?;
    let pbag = get_chunk(b"pbag")?;
    let pgen = get_chunk(b"pgen")?;
    let inst = get_chunk(b"inst")?;
    let ibag = get_chunk(b"ibag")?;
    let igen = get_chunk(b"igen")?;
    let shdr = get_chunk(b"shdr")?;

    let phdr_recs = phdr.as_chunks::<38>().0;
    if phdr_recs.len() < 2 {
        return Err("SF2 contains no presets".into());
    }
    let preset_index = phdr_recs[..phdr_recs.len() - 1]
        .iter()
        .position(|rec| {
            read_u16_le(rec, 22).unwrap_or(u16::MAX) == bank
                && read_u16_le(rec, 20).unwrap_or(u16::MAX) == program
        })
        .ok_or_else(|| format!("SF2 preset bank={bank} program={program} not found"))?;

    let fallback_name = read_sf2_name(&phdr_recs[preset_index][0..20]);
    let clean_name = if display_name.trim().is_empty() {
        sanitize_user_display_name(&fallback_name)
    } else {
        sanitize_user_display_name(display_name)
    };
    let id = make_user_bank_id(&clean_name);

    let phdr_bags: Vec<usize> = phdr_recs
        .iter()
        .filter_map(|c| read_u16_le(c, 24).map(|v| v as usize))
        .collect();
    let pbag_gens: Vec<usize> = pbag
        .as_chunks::<4>()
        .0
        .iter()
        .filter_map(|c| read_u16_le(c, 0).map(|v| v as usize))
        .collect();
    let inst_bags: Vec<usize> = inst
        .as_chunks::<22>()
        .0
        .iter()
        .filter_map(|c| read_u16_le(c, 20).map(|v| v as usize))
        .collect();
    let ibag_gens: Vec<usize> = ibag
        .as_chunks::<4>()
        .0
        .iter()
        .filter_map(|c| read_u16_le(c, 0).map(|v| v as usize))
        .collect();

    let mut sample_hdrs = Vec::new();
    for c in shdr.as_chunks::<46>().0 {
        sample_hdrs.push(Sf2SampleHdr {
            name: read_sf2_name(&c[0..20]),
            start: read_u32_le(c, 20).unwrap_or(0) as usize,
            end: read_u32_le(c, 24).unwrap_or(0) as usize,
            loop_start: read_u32_le(c, 28).unwrap_or(0) as usize,
            loop_end: read_u32_le(c, 32).unwrap_or(0) as usize,
            sample_rate: read_u32_le(c, 36)
                .unwrap_or(44_100)
                .clamp(MIN_SAMPLE_RATE, MAX_SAMPLE_RATE),
            root_note: c[40],
            pitch_corr: c[41] as i8,
        });
    }

    let pb0 = *phdr_bags.get(preset_index).ok_or("Malformed SF2 phdr")?;
    let pb1 = *phdr_bags
        .get(preset_index + 1)
        .ok_or("Malformed SF2 phdr")?;
    struct PresetInstZone {
        iid: usize,
        coarse: i32,
        fine: i32,
        attenuation: i32,
    }
    let mut preset_insts: Vec<PresetInstZone> = Vec::new();
    let (mut gp_coarse, mut gp_fine, mut gp_att) = (0i32, 0i32, 0i32);
    for zb in pb0..pb1 {
        let g0 = *pbag_gens.get(zb).ok_or("Malformed SF2 pbag")?;
        let g1 = *pbag_gens.get(zb + 1).ok_or("Malformed SF2 pbag")?;
        let (mut coarse, mut fine, mut att, mut inst_id) = (gp_coarse, gp_fine, gp_att, None);
        for gi in g0..g1 {
            let op = read_u16_le(pgen, gi * 4).unwrap_or(0);
            let amt = read_u16_le(pgen, gi * 4 + 2).unwrap_or(0);
            match op {
                41 => inst_id = Some(amt as usize),
                48 => att = ((amt as i16) as i32).max(0),
                51 => coarse = (amt as i16) as i32,
                52 => fine = (amt as i16) as i32,
                _ => {}
            }
        }
        if let Some(iid) = inst_id {
            preset_insts.push(PresetInstZone {
                iid,
                coarse,
                fine,
                attenuation: att,
            });
        } else {
            gp_coarse = coarse;
            gp_fine = fine;
            gp_att = att;
        }
    }

    struct RawSf2Zone {
        entry: SampleEntryMeta,
        pcm: Vec<f32>,
        orig_sr: u32,
        filter_fc: i32,
        attenuation: i32,
    }

    let smpl_total_samples = smpl.len() / 2;
    let mut raw_zones: Vec<RawSf2Zone> = Vec::new();
    let mut seen_keys = HashSet::new();

    for pz in preset_insts {
        let iid = pz.iid;
        if iid + 1 >= inst_bags.len() {
            continue;
        }
        let ib0 = inst_bags[iid];
        let ib1 = inst_bags[iid + 1];
        let mut global_zone = Sf2InstZoneState::default();

        for izb in ib0..ib1 {
            let ig0 = *ibag_gens.get(izb).ok_or("Malformed SF2 ibag")?;
            let ig1 = *ibag_gens.get(izb + 1).ok_or("Malformed SF2 ibag")?;
            let mut z = global_zone;
            let mut sample_id = None;
            for gi in ig0..ig1 {
                let op = read_u16_le(igen, gi * 4).unwrap_or(0);
                let amt = read_u16_le(igen, gi * 4 + 2).unwrap_or(0);
                match op {
                    8 => z.initial_filter_fc = (amt as i16) as i32,
                    43 => {
                        z.key_low = (amt & 0xFF) as u8;
                        z.key_high = ((amt >> 8) & 0xFF) as u8;
                    }
                    44 => {
                        z.vel_low = ((amt & 0xFF) as u8).max(1);
                        z.vel_high = (((amt >> 8) & 0xFF) as u8).min(127);
                    }
                    48 => z.initial_attenuation = ((amt as i16) as i32).max(0),
                    51 => z.coarse_tune = (amt as i16) as i32,
                    52 => z.fine_tune = (amt as i16) as i32,
                    53 => sample_id = Some(amt as usize),
                    54 => z.sample_mode = amt,
                    58 => z.override_root = Some((amt & 0x7F) as u8),
                    _ => {}
                }
            }
            let Some(sid) = sample_id else {
                global_zone = z;
                continue;
            };
            let Some(sh) = sample_hdrs.get(sid) else {
                continue;
            };
            if sh.end <= sh.start || sh.end > smpl_total_samples {
                continue;
            }
            let frames = (sh.end - sh.start).min(MAX_SF2_ZONE_FRAMES);
            if frames < 256 {
                continue;
            }
            let mut pcm_f32 = Vec::with_capacity(frames);
            let mut sum_sq = 0.0_f64;
            for sidx in sh.start..(sh.start + frames) {
                let v = read_u16_le(smpl, sidx * 2).unwrap_or(0) as i16 as f32 / 32768.0;
                sum_sq += (v as f64) * (v as f64);
                pcm_f32.push(v);
            }
            let rms = (sum_sq / frames as f64).sqrt();
            if rms < 0.001 {
                continue;
            }

            let root_note = z.override_root.unwrap_or(sh.root_note).min(127);
            if !seen_keys.insert((root_note, z.vel_low, z.vel_high)) {
                continue;
            }

            let looped = (z.sample_mode & 1) != 0
                && sh.loop_end > sh.loop_start
                && sh.loop_start >= sh.start
                && sh.loop_end <= sh.start + frames;
            let (loop_start, loop_end) = if looped {
                (
                    Some((sh.loop_start - sh.start) as u32),
                    Some((sh.loop_end - sh.start) as u32),
                )
            } else {
                apply_onset_declick(&mut pcm_f32, 1);
                (None, None)
            };

            let total_cents =
                sh.pitch_corr as i32 + z.fine_tune + pz.fine + (z.coarse_tune + pz.coarse) * 100;
            let effective_sr = effective_sample_rate_with_cents(sh.sample_rate, total_cents);

            raw_zones.push(RawSf2Zone {
                entry: SampleEntryMeta {
                    name: sh.name.clone(),
                    root_note,
                    key_low: z.key_low.min(z.key_high).min(127),
                    key_high: z.key_high.max(z.key_low).min(127),
                    vel_low: z.vel_low.min(z.vel_high).clamp(1, 127),
                    vel_high: z.vel_high.max(z.vel_low).clamp(1, 127),
                    sample_rate: effective_sr,
                    channels: 1,
                    frames: frames as u32,
                    loop_start,
                    loop_end,
                    codec: SampleCodec::Pcm16,
                    data_offset: 0,
                    data_len: 0,
                },
                pcm: pcm_f32,
                orig_sr: sh.sample_rate,
                filter_fc: z.initial_filter_fc,
                attenuation: z.initial_attenuation + pz.attenuation,
            });
        }
    }

    if raw_zones.is_empty() {
        return Err(format!(
            "No usable non-silent samples found in SF2 preset bank={bank} program={program}"
        ));
    }

    let min_att = raw_zones.iter().map(|z| z.attenuation).min().unwrap_or(0);
    raw_zones.sort_by_key(|z| (z.entry.vel_low, z.entry.vel_high, z.entry.root_note));

    let mut zone_rmss = Vec::with_capacity(raw_zones.len());
    let mut max_pk = 0.0_f32;
    for rz in &mut raw_zones {
        if rz.filter_fc < 13_000 {
            let fc_hz = 8.176 * 2.0_f64.powf(rz.filter_fc as f64 / 1200.0);
            let loop_bounds = rz
                .entry
                .loop_start
                .zip(rz.entry.loop_end)
                .map(|(ls, le)| (ls as usize, le as usize));
            apply_sf2_lowpass_loop_safe(&mut rz.pcm, rz.orig_sr, fc_hz, loop_bounds);
        }
        let rel_db = ((rz.attenuation - min_att) as f32 * 0.04).clamp(0.0, 8.0);
        if rel_db > 0.0 {
            let gain = 10.0_f32.powf(-rel_db / 20.0);
            for s in &mut rz.pcm {
                *s = (*s * gain).clamp(-1.0, 1.0);
            }
        }
        let mut sum_sq = 0.0_f64;
        for &s in &rz.pcm {
            sum_sq += (s as f64) * (s as f64);
            max_pk = max_pk.max(s.abs());
        }
        zone_rmss.push((sum_sq / rz.pcm.len().max(1) as f64).sqrt() as f32);
    }

    zone_rmss.sort_by(|a, b| a.total_cmp(b));
    let med_rms = zone_rmss[zone_rmss.len() / 2];
    let preset_scale = if med_rms > 1e-4 && med_rms < 0.22 {
        (0.24 / med_rms).min(0.92 / max_pk.max(1e-4))
    } else {
        1.0
    };

    let mut sorted_entries = Vec::with_capacity(raw_zones.len());
    let mut sorted_payloads = Vec::with_capacity(raw_zones.len());
    for mut rz in raw_zones {
        if (preset_scale - 1.0).abs() > 1e-4 {
            for s in &mut rz.pcm {
                *s = (*s * preset_scale).clamp(-1.0, 1.0);
            }
        }
        sorted_payloads.push(encode_pcm16(&rz.pcm));
        sorted_entries.push(rz.entry);
    }
    normalize_sf2_key_ranges(&mut sorted_entries);

    fs::create_dir_all(out_dir)
        .map_err(|e| format!("Failed to create user banks dir {}: {e}", out_dir.display()))?;
    let meta = BankMeta {
        id: id.clone(),
        name: clean_name.clone(),
        category: "User".into(),
        samples: sorted_entries,
    };
    let out_path = out_dir.join(format!("{id}.sgig"));
    write_sgig_file(&out_path, &meta, &sorted_payloads).map_err(|e| e.to_string())?;
    load_sgig_file(&out_path).map_err(|e| e.to_string())?;
    Ok((id, clean_name, out_path))
}

struct DecodedWav {
    pcm: Vec<f32>,
    channels: usize,
    sample_rate: u32,
    loop_bounds: Option<(u32, u32)>,
}

/// Pure-Rust RIFF/WAVE decoder supporting 8/16/24/32-bit PCM & 32-bit IEEE float
/// (mono/stereo; multi-channel downmixed to stereo), plus optional `smpl` loop points.
fn decode_wav_bytes(bytes: &[u8]) -> Result<DecodedWav, String> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("Invalid WAV header (expected RIFF/WAVE)".into());
    }
    let mut pos = 12usize;
    let mut fmt_tag: u16 = 0;
    let mut channels: usize = 0;
    let mut sample_rate: u32 = 0;
    let mut bits_per_sample: u16 = 0;
    let mut data_slice: Option<&[u8]> = None;
    let mut loop_bounds: Option<(u32, u32)> = None;

    while pos + 8 <= bytes.len() {
        let cid = &bytes[pos..pos + 4];
        let clen = read_u32_le(bytes, pos + 4).unwrap_or(0) as usize;
        let bstart = pos + 8;
        let bend = bstart.saturating_add(clen).min(bytes.len());
        let body = &bytes[bstart..bend];
        match cid {
            b"fmt " if body.len() >= 16 => {
                fmt_tag = read_u16_le(body, 0).unwrap_or(0);
                channels = read_u16_le(body, 2).unwrap_or(0) as usize;
                sample_rate = read_u32_le(body, 4).unwrap_or(0);
                bits_per_sample = read_u16_le(body, 14).unwrap_or(0);
                // WAVE_FORMAT_EXTENSIBLE (0xFFFE): subformat tag sits at offset 24..26.
                if fmt_tag == 0xFFFE && body.len() >= 26 {
                    fmt_tag = read_u16_le(body, 24).unwrap_or(0);
                }
            }
            b"data" => {
                data_slice = Some(body);
            }
            b"smpl" if body.len() >= 60 => {
                let num_loops = read_u32_le(body, 28).unwrap_or(0);
                if num_loops > 0 {
                    let ls = read_u32_le(body, 44).unwrap_or(0);
                    let le = read_u32_le(body, 48).unwrap_or(0);
                    if le > ls {
                        loop_bounds = Some((ls, le));
                    }
                }
            }
            _ => {}
        }
        pos = bstart.saturating_add(clen).saturating_add(clen & 1);
    }

    if channels == 0 || channels > 8 {
        return Err(format!("Unsupported WAV channel count: {channels}"));
    }
    if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&sample_rate) {
        return Err(format!("Unsupported WAV sample rate: {sample_rate} Hz"));
    }
    let data = data_slice.ok_or_else(|| "WAV file is missing data chunk".to_string())?;
    let bytes_per_sample = (bits_per_sample as usize) / 8;
    if bytes_per_sample == 0 {
        return Err(format!("Unsupported WAV bit depth: {bits_per_sample}"));
    }
    let frame_bytes = bytes_per_sample * channels;
    let total_frames = (data.len() / frame_bytes).min(MAX_WAV_FRAMES);
    if total_frames < 16 {
        return Err("WAV sample is too short to import".into());
    }

    let out_ch = channels.min(2);
    let mut pcm = Vec::with_capacity(total_frames * out_ch);
    for f in 0..total_frames {
        let base = f * frame_bytes;
        let read_sample = |ch: usize| -> Result<f32, String> {
            let off = base + ch * bytes_per_sample;
            match (fmt_tag, bits_per_sample) {
                (1, 8) => Ok((data[off] as f32 - 128.0) / 128.0),
                (1, 16) => {
                    let v = i16::from_le_bytes([data[off], data[off + 1]]);
                    Ok(v as f32 / 32768.0)
                }
                (1, 24) => {
                    let raw = (data[off] as i32)
                        | ((data[off + 1] as i32) << 8)
                        | ((data[off + 2] as i32) << 16);
                    let signed = (raw << 8) >> 8;
                    Ok(signed as f32 / 8_388_608.0)
                }
                (1, 32) => {
                    let v = i32::from_le_bytes([
                        data[off],
                        data[off + 1],
                        data[off + 2],
                        data[off + 3],
                    ]);
                    Ok(v as f32 / 2_147_483_648.0)
                }
                (3, 32) => {
                    let v = f32::from_le_bytes([
                        data[off],
                        data[off + 1],
                        data[off + 2],
                        data[off + 3],
                    ]);
                    Ok(if v.is_finite() {
                        v.clamp(-1.0, 1.0)
                    } else {
                        0.0
                    })
                }
                _ => Err(format!(
                    "Unsupported WAV format (tag={fmt_tag}, bits={bits_per_sample})"
                )),
            }
        };
        if out_ch == 1 {
            pcm.push(read_sample(0)?);
        } else {
            pcm.push(read_sample(0)?);
            pcm.push(read_sample(1)?);
        }
    }

    let valid_loop = loop_bounds.filter(|&(ls, le)| le > ls && (le as usize) <= total_frames);
    Ok(DecodedWav {
        pcm,
        channels: out_ch,
        sample_rate,
        loop_bounds: valid_loop,
    })
}

/// Read the MIDI unity (root) note from a WAV `smpl` chunk.
///
/// Returns `None` when the file has no `smpl` chunk or declares an unset/invalid note
/// (`0` is treated as "unset" because most tools write it as a placeholder).
pub fn wav_unity_note(bytes: &[u8]) -> Option<u8> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let cid = &bytes[pos..pos + 4];
        let clen = read_u32_le(bytes, pos + 4)? as usize;
        let bstart = pos + 8;
        if cid == b"smpl" {
            let body = bytes.get(bstart..bstart.checked_add(clen)?.min(bytes.len()))?;
            if body.len() >= 36 {
                let unity = read_u32_le(body, 12)?;
                return u8::try_from(unity).ok().filter(|n| (1..=127).contains(n));
            }
            return None;
        }
        pos = bstart.checked_add(clen)?.checked_add(clen & 1)?;
    }
    None
}

/// Decode a `.wav` byte buffer, resample to `CANONICAL_BANK_SAMPLE_RATE` (48 kHz),
/// write `user_<slug>.sgig` into `out_dir`, verify roundtrip load, and return
/// `(bank_id, display_name, sgig_path)`.
pub fn import_wav_bytes_to_sgig(
    bytes: &[u8],
    display_name: &str,
    root_note: u8,
    out_dir: &Path,
) -> Result<(String, String, PathBuf), String> {
    validate_import_size(bytes)?;
    let decoded = decode_wav_bytes(bytes)?;
    let clean_name = sanitize_user_display_name(display_name);
    let id = make_user_bank_id(&clean_name);
    let target_sr = CANONICAL_BANK_SAMPLE_RATE;

    let mut normalized = if decoded.sample_rate == target_sr {
        decoded.pcm
    } else {
        resample_linear_interleaved(
            &decoded.pcm,
            decoded.channels,
            decoded.sample_rate,
            target_sr,
        )?
    };
    let frames = normalized.len() / decoded.channels;
    if frames < 16 {
        return Err("Resampled WAV sample is too short".into());
    }

    let (loop_start, loop_end) = if let Some((ls, le)) = decoded.loop_bounds {
        let ratio = target_sr as f64 / decoded.sample_rate as f64;
        let sls = ((ls as f64) * ratio).round() as usize;
        let sle = ((le as f64) * ratio).round().min(frames as f64) as usize;
        if sle > sls {
            (Some(sls as u32), Some(sle as u32))
        } else {
            apply_onset_declick(&mut normalized, decoded.channels);
            (None, None)
        }
    } else {
        apply_onset_declick(&mut normalized, decoded.channels);
        (None, None)
    };

    let payload = encode_pcm16(&normalized);
    let entry_meta = SampleEntryMeta {
        name: clean_name.clone(),
        root_note: root_note.min(127),
        key_low: 0,
        key_high: 127,
        vel_low: 1,
        vel_high: 127,
        sample_rate: target_sr,
        channels: decoded.channels as u16,
        frames: frames as u32,
        loop_start,
        loop_end,
        codec: SampleCodec::Pcm16,
        data_offset: 0,
        data_len: payload.len() as u64,
    };
    let meta = BankMeta {
        id: id.clone(),
        name: clean_name.clone(),
        category: "User".into(),
        samples: vec![entry_meta],
    };

    fs::create_dir_all(out_dir)
        .map_err(|e| format!("Failed to create user banks dir {}: {e}", out_dir.display()))?;
    let out_path = out_dir.join(format!("{id}.sgig"));
    write_sgig_file(&out_path, &meta, &[payload]).map_err(|e| e.to_string())?;
    load_sgig_file(&out_path).map_err(|e| e.to_string())?;
    Ok((id, clean_name, out_path))
}

/// List all valid `user_*.sgig` banks stored in `user_dir`, reading display names from `.sgig` headers.
pub fn list_user_sgig_banks(user_dir: &Path) -> Vec<UserBankInfo> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(user_dir) else {
        return out;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("sgig") {
            continue;
        }
        let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !is_valid_user_bank_id(stem) {
            continue;
        }
        let name = read_sgig_display_name(&p)
            .unwrap_or_else(|| stem.trim_start_matches("user_").replace('_', " "));
        out.push(UserBankInfo {
            id: stem.to_string(),
            name,
            category: "User".into(),
        });
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}

fn read_sgig_display_name(path: &Path) -> Option<String> {
    let loaded = load_sgig_file(path).ok()?;
    let name = loaded.meta.name.trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// Delete a `user_*.sgig` file strictly inside `user_dir`. Refuses non-`user_` IDs and traversal.
pub fn delete_user_sgig_bank(user_dir: &Path, id: &str) -> Result<bool, String> {
    if !is_valid_user_bank_id(id) {
        return Err(format!("Refusing to delete non-user bank id '{id}'"));
    }
    let candidate = user_dir.join(format!("{id}.sgig"));
    if !candidate.exists() {
        return Ok(false);
    }
    let dir_canon = fs::canonicalize(user_dir).map_err(|e| e.to_string())?;
    let file_canon = fs::canonicalize(&candidate).map_err(|e| e.to_string())?;
    if !file_canon.starts_with(&dir_canon) {
        return Err("Refusing to delete path outside user banks directory".into());
    }
    fs::remove_file(&file_canon).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_wav_16bit_mono(sample_rate: u32, frames: usize) -> Vec<u8> {
        let data_len = (frames * 2) as u32;
        let riff_len = 36 + data_len;
        let mut out = Vec::with_capacity(riff_len as usize + 8);
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&riff_len.to_le_bytes());
        out.extend_from_slice(b"WAVE");
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes()); // PCM
        out.extend_from_slice(&1u16.to_le_bytes()); // mono
        out.extend_from_slice(&sample_rate.to_le_bytes());
        out.extend_from_slice(&(sample_rate * 2).to_le_bytes()); // byte rate
        out.extend_from_slice(&2u16.to_le_bytes()); // block align
        out.extend_from_slice(&16u16.to_le_bytes()); // bits
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data_len.to_le_bytes());
        for i in 0..frames {
            let s = ((i as f32 * 440.0 * 2.0 * std::f32::consts::PI / sample_rate as f32).sin()
                * 20_000.0) as i16;
            out.extend_from_slice(&s.to_le_bytes());
        }
        out
    }

    #[test]
    fn wav_unity_note_reads_smpl_root_and_ignores_unset() {
        fn with_smpl(mut wav: Vec<u8>, unity: u32) -> Vec<u8> {
            let mut body = vec![0u8; 36];
            body[12..16].copy_from_slice(&unity.to_le_bytes());
            wav.extend_from_slice(b"smpl");
            wav.extend_from_slice(&(body.len() as u32).to_le_bytes());
            wav.extend_from_slice(&body);
            let riff_len = (wav.len() - 8) as u32;
            wav[4..8].copy_from_slice(&riff_len.to_le_bytes());
            wav
        }
        let plain = make_wav_16bit_mono(48_000, 64);
        assert_eq!(wav_unity_note(&plain), None);
        assert_eq!(wav_unity_note(&with_smpl(plain.clone(), 33)), Some(33));
        assert_eq!(wav_unity_note(&with_smpl(plain.clone(), 127)), Some(127));
        assert_eq!(wav_unity_note(&with_smpl(plain.clone(), 0)), None);
        assert_eq!(wav_unity_note(&with_smpl(plain, 200)), None);
        assert_eq!(wav_unity_note(b"not a wav"), None);
    }

    #[test]
    fn rejects_invalid_sf2_and_wav_headers() {
        assert!(list_sf2_presets(b"not an sf2").is_err());
        assert!(import_sf2_preset_to_sgig(b"bad", 0, 0, "Bad", Path::new(".")).is_err());
        assert!(import_wav_bytes_to_sgig(b"bad", "Bad", 60, Path::new(".")).is_err());
    }

    #[test]
    fn sanitizes_slug_and_rejects_traversal_ids() {
        assert_eq!(make_user_bank_id("../My Synth!! 80s"), "user_my_synth_80s");
        assert_eq!(make_user_bank_id("   "), "user_sound");
        assert!(is_valid_user_bank_id("user_my_synth_80s"));
        assert!(!is_valid_user_bank_id("sf_acoustic_grand_piano"));
        assert!(!is_valid_user_bank_id("user_../evil"));
        assert!(!is_valid_user_bank_id("user_"));
    }

    #[test]
    fn wav_import_roundtrips_to_sgig_and_deletes_safely() {
        let dir =
            std::env::temp_dir().join(format!("soundgig_sf2_import_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let wav = make_wav_16bit_mono(44_100, 1024);
        let (id, name, path) =
            import_wav_bytes_to_sgig(&wav, "My Test Pluck", 60, &dir).expect("wav import ok");
        assert_eq!(id, "user_my_test_pluck");
        assert_eq!(name, "My Test Pluck");
        assert!(path.exists());

        let loaded = load_sgig_file(&path).expect("roundtrip load ok");
        assert_eq!(loaded.meta.id, id);
        assert_eq!(
            loaded.meta.samples[0].sample_rate,
            CANONICAL_BANK_SAMPLE_RATE
        );
        assert_eq!(loaded.meta.samples[0].root_note, 60);

        let listed = list_user_sgig_banks(&dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, id);
        assert_eq!(listed[0].name, "My Test Pluck");

        // Refuses non-user bank IDs
        assert!(delete_user_sgig_bank(&dir, "sf_acoustic_grand_piano").is_err());
        assert!(delete_user_sgig_bank(&dir, "user_../escape").is_err());
        assert!(delete_user_sgig_bank(&dir, &id).unwrap());
        assert!(!delete_user_sgig_bank(&dir, &id).unwrap());

        let _ = fs::remove_dir_all(&dir);
    }
}

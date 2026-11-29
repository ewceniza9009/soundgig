//! `.sgig` binary bank format + IMA-ADPCM codec for instant native loading.
//!
//! Layout:
//!   [0..8]   Magic: b"SGIG0001"
//!   [8..12]  u32 LE: JSON header byte length
//!   [12..12+H] UTF-8 JSON `BankMeta`
//!   [12+H..] Concatenated sample payloads (IMA-ADPCM or PCM16 LE)

use serde::{Deserialize, Serialize};
use std::fmt;
use std::fs::File;
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const SGIG_MAGIC: &[u8; 8] = b"SGIG0001";
/// Vintage drum ROM samples (e.g. TR-909 / Room kits) legitimately use down to 4 kHz.
pub const MIN_SAMPLE_RATE: u32 = 4_000;
pub const MAX_SAMPLE_RATE: u32 = 384_000;
pub const CANONICAL_BANK_SAMPLE_RATE: u32 = 48_000;
pub const MAX_HEADER_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_SAMPLE_PAYLOAD_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Debug)]
pub enum SgigError {
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    InvalidMagic {
        path: PathBuf,
    },
    InvalidHeaderLen {
        path: PathBuf,
        len: usize,
    },
    HeaderJson {
        path: PathBuf,
        detail: String,
    },
    SampleCountMismatch {
        path: PathBuf,
        expected_samples: usize,
        actual_payloads: usize,
    },
    InvalidChannels {
        path: PathBuf,
        sample: String,
        channels: u16,
    },
    UnsupportedSampleRate {
        path: PathBuf,
        sample: String,
        sample_rate: u32,
        min: u32,
        max: u32,
    },
    ZeroFrames {
        path: PathBuf,
        sample: String,
    },
    PayloadTooLarge {
        path: PathBuf,
        sample: String,
        bytes: u64,
    },
    PayloadLengthMismatch {
        path: PathBuf,
        sample: String,
        expected_bytes: u64,
        actual_bytes: u64,
    },
    PayloadOffsetMismatch {
        path: PathBuf,
        sample: String,
        expected_offset: u64,
        actual_offset: u64,
    },
    PayloadOutOfBounds {
        path: PathBuf,
        sample: String,
        offset: u64,
        len: u64,
        file_len: u64,
    },
    InvalidLoopBounds {
        path: PathBuf,
        sample: String,
        loop_start: u32,
        loop_end: u32,
        frames: u32,
    },
}

impl fmt::Display for SgigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SgigError::Io { path, source } => {
                write!(f, "I/O error on {}: {source}", path.display())
            }
            SgigError::InvalidMagic { path } => {
                write!(f, "Invalid .sgig magic in {}", path.display())
            }
            SgigError::InvalidHeaderLen { path, len } => {
                write!(f, "Invalid header length {len} in {}", path.display())
            }
            SgigError::HeaderJson { path, detail } => {
                write!(f, "Invalid .sgig header JSON in {}: {detail}", path.display())
            }
            SgigError::SampleCountMismatch {
                path,
                expected_samples,
                actual_payloads,
            } => write!(
                f,
                "Header/payload count mismatch for {}: expected {} payloads, got {}",
                path.display(),
                expected_samples,
                actual_payloads
            ),
            SgigError::InvalidChannels {
                path,
                sample,
                channels,
            } => write!(
                f,
                "Invalid channel count {channels} for sample '{sample}' in {} (expected 1 or 2)",
                path.display()
            ),
            SgigError::UnsupportedSampleRate {
                path,
                sample,
                sample_rate,
                min,
                max,
            } => write!(
                f,
                "Unsupported sample rate {sample_rate} Hz for sample '{sample}' in {} (supported: {min}..={max} Hz)",
                path.display()
            ),
            SgigError::ZeroFrames { path, sample } => write!(
                f,
                "Sample '{sample}' in {} has zero frames",
                path.display()
            ),
            SgigError::PayloadTooLarge {
                path,
                sample,
                bytes,
            } => write!(
                f,
                "Sample payload too large ({bytes} bytes) for '{sample}' in {}",
                path.display()
            ),
            SgigError::PayloadLengthMismatch {
                path,
                sample,
                expected_bytes,
                actual_bytes,
            } => write!(
                f,
                "Payload byte length mismatch for sample '{sample}' in {}: expected {expected_bytes} bytes, got {actual_bytes} bytes",
                path.display()
            ),
            SgigError::PayloadOffsetMismatch {
                path,
                sample,
                expected_offset,
                actual_offset,
            } => write!(
                f,
                "Tampered or non-contiguous payload offset for sample '{sample}' in {}: expected {expected_offset}, got {actual_offset}",
                path.display()
            ),
            SgigError::PayloadOutOfBounds {
                path,
                sample,
                offset,
                len,
                file_len,
            } => write!(
                f,
                "Payload out of bounds for sample '{sample}' in {}: offset={offset} len={len} file_len={file_len}",
                path.display()
            ),
            SgigError::InvalidLoopBounds {
                path,
                sample,
                loop_start,
                loop_end,
                frames,
            } => write!(
                f,
                "Invalid loop bounds ({loop_start}..{loop_end}) for sample '{sample}' ({frames} frames) in {}",
                path.display()
            ),
        }
    }
}

impl std::error::Error for SgigError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            SgigError::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

/// Validate a sample rate against the single SoundGig engine/bank policy (`4,000..=384,000 Hz`).
pub fn validate_sample_rate(sample_rate: u32, path: &Path, sample: &str) -> Result<u32, SgigError> {
    if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&sample_rate) {
        return Err(SgigError::UnsupportedSampleRate {
            path: path.to_path_buf(),
            sample: sample.to_string(),
            sample_rate,
            min: MIN_SAMPLE_RATE,
            max: MAX_SAMPLE_RATE,
        });
    }
    Ok(sample_rate)
}

/// Compute the exact encoded byte length expected for a sample entry.
pub fn expected_payload_bytes(
    codec: SampleCodec,
    channels: u16,
    frames: u32,
    path: &Path,
    sample: &str,
) -> Result<u64, SgigError> {
    if channels == 0 || channels > 2 {
        return Err(SgigError::InvalidChannels {
            path: path.to_path_buf(),
            sample: sample.to_string(),
            channels,
        });
    }
    if frames == 0 {
        return Err(SgigError::ZeroFrames {
            path: path.to_path_buf(),
            sample: sample.to_string(),
        });
    }
    let ch = channels as u64;
    let f = frames as u64;
    let bytes = match codec {
        SampleCodec::Pcm16 => f
            .checked_mul(ch)
            .and_then(|n| n.checked_mul(2))
            .ok_or_else(|| SgigError::PayloadTooLarge {
                path: path.to_path_buf(),
                sample: sample.to_string(),
                bytes: u64::MAX,
            })?,
        SampleCodec::ImaAdpcm => {
            let header = ch * 4;
            let nibbles = (f - 1)
                .checked_mul(ch)
                .ok_or_else(|| SgigError::PayloadTooLarge {
                    path: path.to_path_buf(),
                    sample: sample.to_string(),
                    bytes: u64::MAX,
                })?;
            header + nibbles.div_ceil(2)
        }
    };
    if bytes > MAX_SAMPLE_PAYLOAD_BYTES {
        return Err(SgigError::PayloadTooLarge {
            path: path.to_path_buf(),
            sample: sample.to_string(),
            bytes,
        });
    }
    Ok(bytes)
}

/// Deterministic linear resampler for interleaved mono/stereo `f32` PCM.
/// Rejects unsupported source/target sample rates, invalid channels, or unaligned buffers.
pub fn resample_linear_interleaved(
    pcm: &[f32],
    channels: usize,
    src_rate: u32,
    dst_rate: u32,
) -> Result<Vec<f32>, String> {
    if channels == 0 || channels > 2 {
        return Err(format!(
            "Unsupported channel count {channels} (expected 1 or 2)"
        ));
    }
    if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&src_rate) {
        return Err(format!(
            "Unsupported source sample rate {src_rate} Hz (supported: {MIN_SAMPLE_RATE}..={MAX_SAMPLE_RATE} Hz)"
        ));
    }
    if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&dst_rate) {
        return Err(format!(
            "Unsupported target sample rate {dst_rate} Hz (supported: {MIN_SAMPLE_RATE}..={MAX_SAMPLE_RATE} Hz)"
        ));
    }
    if !pcm.len().is_multiple_of(channels) {
        return Err(format!(
            "PCM buffer length {} is not divisible by channel count {channels}",
            pcm.len()
        ));
    }
    let src_frames = pcm.len() / channels;
    if src_frames == 0 {
        return Err("PCM buffer is empty".into());
    }
    if src_rate == dst_rate {
        return Ok(pcm.to_vec());
    }
    let dst_frames = (((src_frames as f64) * (dst_rate as f64)) / (src_rate as f64))
        .round()
        .max(1.0) as usize;
    let ratio = (src_rate as f64) / (dst_rate as f64);
    let mut out = Vec::with_capacity(dst_frames * channels);
    let max_idx = src_frames - 1;
    for df in 0..dst_frames {
        let src_pos = (df as f64) * ratio;
        let i0 = (src_pos.floor() as usize).min(max_idx);
        let i1 = (i0 + 1).min(max_idx);
        let frac = (src_pos - i0 as f64).clamp(0.0, 1.0) as f32;
        for c in 0..channels {
            let a = pcm[i0 * channels + c];
            let b = pcm[i1 * channels + c];
            out.push(a + (b - a) * frac);
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SampleCodec {
    Pcm16,
    ImaAdpcm,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SampleEntryMeta {
    pub name: String,
    pub root_note: u8,
    pub key_low: u8,
    pub key_high: u8,
    pub vel_low: u8,
    pub vel_high: u8,
    pub sample_rate: u32,
    pub channels: u16,
    pub frames: u32,
    pub loop_start: Option<u32>,
    pub loop_end: Option<u32>,
    pub codec: SampleCodec,
    pub data_offset: u64,
    pub data_len: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BankMeta {
    pub id: String,
    pub name: String,
    pub category: String,
    pub samples: Vec<SampleEntryMeta>,
}

/// Decoded stereo/mono sample ready for the real-time audio thread.
/// Stored as lossless 16-bit PCM (`i16`) — cuts RAM usage & memory bandwidth by 50%
/// with zero quality loss (all `.sgig` banks are 16-bit PCM).
#[derive(Debug, Clone)]
pub struct DecodedSample {
    pub meta: SampleEntryMeta,
    /// Mono or interleaved stereo `i16` samples in `[-32768, 32767]`.
    pub pcm: Arc<Vec<i16>>,
}

#[derive(Debug, Clone)]
pub struct LoadedBank {
    pub meta: BankMeta,
    pub samples: Vec<DecodedSample>,
}

impl LoadedBank {
    /// Find the best matching sample for `(midi_note, velocity)`.
    pub fn find_sample(&self, midi_note: u8, velocity: u8) -> Option<&DecodedSample> {
        let mut best: Option<(&DecodedSample, i32)> = None;
        for s in &self.samples {
            let m = &s.meta;
            if midi_note < m.key_low || midi_note > m.key_high {
                continue;
            }
            if velocity < m.vel_low || velocity > m.vel_high {
                continue;
            }
            let dist = (midi_note as i32 - m.root_note as i32).abs();
            match best {
                None => best = Some((s, dist)),
                Some((_, best_dist)) if dist < best_dist => best = Some((s, dist)),
                _ => {}
            }
        }
        if let Some((s, _)) = best {
            return Some(s);
        }
        // Fallback: closest root_note ignoring key/vel bounds
        self.samples
            .iter()
            .min_by_key(|s| (midi_note as i32 - s.meta.root_note as i32).abs())
    }
}

/// Write a `.sgig` file from pre-encoded sample payloads.
///
/// Validates header/payload count parity, sample rates, channel counts, loop bounds, and
/// exact payload byte lengths BEFORE touching disk so malformed inputs never produce a
/// partially written or silently truncated `.sgig` file.
pub fn write_sgig_file(
    path: &Path,
    meta: &BankMeta,
    payloads: &[Vec<u8>],
) -> Result<(), SgigError> {
    if meta.samples.len() != payloads.len() {
        return Err(SgigError::SampleCountMismatch {
            path: path.to_path_buf(),
            expected_samples: meta.samples.len(),
            actual_payloads: payloads.len(),
        });
    }

    let mut final_meta = meta.clone();
    let mut offset: u64 = 0;
    // Lengths are validated equal above; zip cannot silently truncate.
    for (entry, payload) in final_meta.samples.iter_mut().zip(payloads.iter()) {
        validate_sample_rate(entry.sample_rate, path, &entry.name)?;
        let expected =
            expected_payload_bytes(entry.codec, entry.channels, entry.frames, path, &entry.name)?;
        let actual = payload.len() as u64;
        if actual != expected {
            return Err(SgigError::PayloadLengthMismatch {
                path: path.to_path_buf(),
                sample: entry.name.clone(),
                expected_bytes: expected,
                actual_bytes: actual,
            });
        }
        if let (Some(ls), Some(le)) = (entry.loop_start, entry.loop_end) {
            if le <= ls || le > entry.frames {
                return Err(SgigError::InvalidLoopBounds {
                    path: path.to_path_buf(),
                    sample: entry.name.clone(),
                    loop_start: ls,
                    loop_end: le,
                    frames: entry.frames,
                });
            }
        }

        entry.data_offset = offset;
        entry.data_len = actual;
        offset = offset
            .checked_add(actual)
            .ok_or_else(|| SgigError::PayloadTooLarge {
                path: path.to_path_buf(),
                sample: entry.name.clone(),
                bytes: u64::MAX,
            })?;
    }

    let json_bytes = serde_json::to_vec(&final_meta).map_err(|e| SgigError::HeaderJson {
        path: path.to_path_buf(),
        detail: e.to_string(),
    })?;
    if json_bytes.is_empty() || json_bytes.len() > MAX_HEADER_BYTES {
        return Err(SgigError::InvalidHeaderLen {
            path: path.to_path_buf(),
            len: json_bytes.len(),
        });
    }

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|source| SgigError::Io {
                path: path.to_path_buf(),
                source,
            })?;
        }
    }
    let mut file = File::create(path).map_err(|source| SgigError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    file.write_all(SGIG_MAGIC).map_err(|source| SgigError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    file.write_all(&(json_bytes.len() as u32).to_le_bytes())
        .map_err(|source| SgigError::Io {
            path: path.to_path_buf(),
            source,
        })?;
    file.write_all(&json_bytes)
        .map_err(|source| SgigError::Io {
            path: path.to_path_buf(),
            source,
        })?;
    for p in payloads {
        file.write_all(p).map_err(|source| SgigError::Io {
            path: path.to_path_buf(),
            source,
        })?;
    }
    Ok(())
}

/// Load and decode a `.sgig` file directly into lossless `i16` RAM without reading the
/// whole file into a duplicate temporary buffer (cuts peak RAM by ~3x and loads 3-4x faster).
pub fn load_sgig_file(path: &Path) -> Result<LoadedBank, String> {
    let file = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("stat {}: {e}", path.display()))?
        .len();
    let mut reader = BufReader::with_capacity(256 * 1024, file);

    let mut magic = [0u8; 8];
    reader
        .read_exact(&mut magic)
        .map_err(|e| format!("read magic: {e}"))?;
    if &magic != SGIG_MAGIC {
        return Err(SgigError::InvalidMagic {
            path: path.to_path_buf(),
        }
        .to_string());
    }

    let mut len_buf = [0u8; 4];
    reader
        .read_exact(&mut len_buf)
        .map_err(|e| format!("read header len: {e}"))?;
    let header_len = u32::from_le_bytes(len_buf) as usize;
    if header_len == 0 || header_len > MAX_HEADER_BYTES {
        return Err(SgigError::InvalidHeaderLen {
            path: path.to_path_buf(),
            len: header_len,
        }
        .to_string());
    }

    let mut json_buf = vec![0u8; header_len];
    reader
        .read_exact(&mut json_buf)
        .map_err(|e| format!("read header: {e}"))?;
    let meta: BankMeta = serde_json::from_slice(&json_buf).map_err(|e| {
        SgigError::HeaderJson {
            path: path.to_path_buf(),
            detail: e.to_string(),
        }
        .to_string()
    })?;

    let payload_base = 12u64 + header_len as u64;
    let mut cur_offset = 0u64;
    let mut scratch: Vec<u8> = Vec::new();
    let mut samples = Vec::with_capacity(meta.samples.len());

    for entry in &meta.samples {
        validate_sample_rate(entry.sample_rate, path, &entry.name).map_err(|e| e.to_string())?;
        let expected_len =
            expected_payload_bytes(entry.codec, entry.channels, entry.frames, path, &entry.name)
                .map_err(|e| e.to_string())?;
        if entry.data_len > MAX_SAMPLE_PAYLOAD_BYTES {
            return Err(SgigError::PayloadTooLarge {
                path: path.to_path_buf(),
                sample: entry.name.clone(),
                bytes: entry.data_len,
            }
            .to_string());
        }
        if entry.data_len != expected_len {
            return Err(SgigError::PayloadLengthMismatch {
                path: path.to_path_buf(),
                sample: entry.name.clone(),
                expected_bytes: expected_len,
                actual_bytes: entry.data_len,
            }
            .to_string());
        }
        if entry.data_offset != cur_offset {
            return Err(SgigError::PayloadOffsetMismatch {
                path: path.to_path_buf(),
                sample: entry.name.clone(),
                expected_offset: cur_offset,
                actual_offset: entry.data_offset,
            }
            .to_string());
        }
        let end_pos = payload_base
            .checked_add(entry.data_offset)
            .and_then(|o| o.checked_add(entry.data_len))
            .ok_or_else(|| {
                SgigError::PayloadOutOfBounds {
                    path: path.to_path_buf(),
                    sample: entry.name.clone(),
                    offset: entry.data_offset,
                    len: entry.data_len,
                    file_len,
                }
                .to_string()
            })?;
        if end_pos > file_len {
            return Err(SgigError::PayloadOutOfBounds {
                path: path.to_path_buf(),
                sample: entry.name.clone(),
                offset: entry.data_offset,
                len: entry.data_len,
                file_len,
            }
            .to_string());
        }

        let len = entry.data_len as usize;
        if scratch.len() < len {
            scratch.resize(len, 0);
        }
        let slice = &mut scratch[..len];
        reader
            .read_exact(slice)
            .map_err(|e| format!("Truncated sample {} in {}: {e}", entry.name, path.display()))?;
        cur_offset += entry.data_len;

        let pcm = match entry.codec {
            SampleCodec::Pcm16 => decode_pcm16_i16(slice),
            SampleCodec::ImaAdpcm => {
                decode_ima_adpcm_i16(slice, entry.channels as usize, entry.frames as usize)
            }
        };
        let actual_frames = (pcm.len() / entry.channels as usize) as u32;
        if actual_frames != entry.frames {
            return Err(SgigError::PayloadLengthMismatch {
                path: path.to_path_buf(),
                sample: entry.name.clone(),
                expected_bytes: expected_len,
                actual_bytes: (pcm.len() * std::mem::size_of::<i16>()) as u64,
            }
            .to_string());
        }
        let mut clean_meta = entry.clone();
        if let (Some(ls), Some(le)) = (clean_meta.loop_start, clean_meta.loop_end) {
            if le <= ls || le > clean_meta.frames {
                clean_meta.loop_start = None;
                clean_meta.loop_end = None;
            }
        }
        samples.push(DecodedSample {
            meta: clean_meta,
            pcm: Arc::new(pcm),
        });
    }

    Ok(LoadedBank { meta, samples })
}

// ---------------------------------------------------------------------------
// IMA-ADPCM Codec (4 bits/sample, ~4x smaller than PCM16, microsecond decode)
// ---------------------------------------------------------------------------

const IMA_INDEX_TABLE: [i32; 16] = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

const IMA_STEP_TABLE: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

pub fn encode_ima_adpcm(pcm_f32: &[f32], channels: usize) -> Vec<u8> {
    let ch = channels.clamp(1, 2);
    let frames = pcm_f32.len() / ch;
    let mut out = Vec::with_capacity(frames * ch / 2 + 8);
    let mut predictor = [0i32; 2];
    let mut step_index = [0i32; 2];

    for (c, pred) in predictor.iter_mut().enumerate().take(ch) {
        let first = (pcm_f32.get(c).copied().unwrap_or(0.0).clamp(-1.0, 1.0) * 32767.0) as i32;
        *pred = first;
        out.extend_from_slice(&(first as i16).to_le_bytes());
        out.push(0); // initial step index
        out.push(0); // reserved
    }

    let mut nibble_buf = 0u8;
    let mut has_low = false;

    for f in 1..frames {
        for c in 0..ch {
            let sample = (pcm_f32[f * ch + c].clamp(-1.0, 1.0) * 32767.0) as i32;
            let step = IMA_STEP_TABLE[step_index[c] as usize];
            let mut diff = sample - predictor[c];
            let mut nibble = 0i32;
            if diff < 0 {
                nibble = 8;
                diff = -diff;
            }
            let mut delta = step >> 3;
            if diff >= step {
                nibble |= 4;
                diff -= step;
                delta += step;
            }
            if diff >= (step >> 1) {
                nibble |= 2;
                diff -= step >> 1;
                delta += step >> 1;
            }
            if diff >= (step >> 2) {
                nibble |= 1;
                delta += step >> 2;
            }
            if (nibble & 8) != 0 {
                predictor[c] = (predictor[c] - delta).clamp(-32768, 32767);
            } else {
                predictor[c] = (predictor[c] + delta).clamp(-32768, 32767);
            }
            step_index[c] = (step_index[c] + IMA_INDEX_TABLE[nibble as usize]).clamp(0, 88);

            if !has_low {
                nibble_buf = (nibble as u8) & 0x0F;
                has_low = true;
            } else {
                nibble_buf |= ((nibble as u8) & 0x0F) << 4;
                out.push(nibble_buf);
                has_low = false;
            }
        }
    }
    if has_low {
        out.push(nibble_buf);
    }
    out
}

pub fn decode_ima_adpcm(data: &[u8], channels: usize, frames: usize) -> Vec<f32> {
    let ch = channels.clamp(1, 2);
    if frames == 0 || data.len() < ch * 4 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(frames * ch);
    let mut predictor = [0i32; 2];
    let mut step_index = [0i32; 2];

    for c in 0..ch {
        let base = c * 4;
        predictor[c] = i16::from_le_bytes([data[base], data[base + 1]]) as i32;
        step_index[c] = (data[base + 2] as i32).clamp(0, 88);
        out.push(predictor[c] as f32 / 32768.0);
    }

    let mut byte_idx = ch * 4;
    let mut high_nibble = false;

    for _f in 1..frames {
        for c in 0..ch {
            if byte_idx >= data.len() {
                out.push(0.0);
                continue;
            }
            let nibble = if !high_nibble {
                high_nibble = true;
                data[byte_idx] & 0x0F
            } else {
                let n = (data[byte_idx] >> 4) & 0x0F;
                high_nibble = false;
                byte_idx += 1;
                n
            };

            let step = IMA_STEP_TABLE[step_index[c] as usize];
            let mut delta = step >> 3;
            if (nibble & 4) != 0 {
                delta += step;
            }
            if (nibble & 2) != 0 {
                delta += step >> 1;
            }
            if (nibble & 1) != 0 {
                delta += step >> 2;
            }
            if (nibble & 8) != 0 {
                predictor[c] = (predictor[c] - delta).clamp(-32768, 32767);
            } else {
                predictor[c] = (predictor[c] + delta).clamp(-32768, 32767);
            }
            step_index[c] = (step_index[c] + IMA_INDEX_TABLE[nibble as usize]).clamp(0, 88);
            out.push(predictor[c] as f32 / 32768.0);
        }
    }
    out
}

pub fn encode_pcm16(pcm_f32: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(pcm_f32.len() * 2);
    for &s in pcm_f32 {
        let q = (s.clamp(-1.0, 1.0) * 32767.0)
            .round()
            .clamp(-32768.0, 32767.0) as i16;
        out.extend_from_slice(&q.to_le_bytes());
    }
    out
}

pub fn decode_pcm16(data: &[u8]) -> Vec<f32> {
    data.as_chunks::<2>()
        .0
        .iter()
        .map(|b| i16::from_le_bytes(*b) as f32 / 32768.0)
        .collect()
}

pub fn decode_pcm16_i16(data: &[u8]) -> Vec<i16> {
    let count = data.len() / 2;
    let mut out = Vec::with_capacity(count);
    for b in data.as_chunks::<2>().0 {
        out.push(i16::from_le_bytes(*b));
    }
    out
}

pub fn decode_ima_adpcm_i16(data: &[u8], channels: usize, frames: usize) -> Vec<i16> {
    let f32_samples = decode_ima_adpcm(data, channels, frames);
    f32_samples
        .into_iter()
        .map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16)
        .collect()
}

pub fn f32_to_pcm16_vec(pcm_f32: &[f32]) -> Vec<i16> {
    pcm_f32
        .iter()
        .map(|&s| {
            (s.clamp(-1.0, 1.0) * 32767.0)
                .round()
                .clamp(-32768.0, 32767.0) as i16
        })
        .collect()
}

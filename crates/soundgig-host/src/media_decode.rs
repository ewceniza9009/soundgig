//! Native multi-format audio decoder for the SoundGig Live Stage Media Deck.

use soundgig_core::{MAX_SAMPLE_RATE, MIN_SAMPLE_RATE};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// Enforce single sample-rate & channel-count consistency across every decoded packet.
/// Rejects unsupported sample rates (`< 8000` or `> 384000` Hz) and mid-file rate/channel shifts.
pub fn validate_decoded_packet_spec(
    locked_rate: &mut Option<u32>,
    locked_channels: &mut Option<usize>,
    packet_rate: u32,
    packet_channels: usize,
    source_label: &str,
) -> Result<(), String> {
    if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&packet_rate) {
        return Err(format!(
            "Unsupported sample rate {packet_rate} Hz in {source_label} (supported: {MIN_SAMPLE_RATE}..={MAX_SAMPLE_RATE} Hz)"
        ));
    }
    if packet_channels == 0 {
        return Err(format!("Zero audio channels in {source_label}"));
    }
    match *locked_rate {
        None => *locked_rate = Some(packet_rate),
        Some(prev) if prev != packet_rate => {
            return Err(format!(
                "Mid-file sample rate change ({prev} Hz -> {packet_rate} Hz) rejected in {source_label}"
            ));
        }
        Some(_) => {}
    }
    let out_ch = packet_channels.min(2);
    match *locked_channels {
        None => *locked_channels = Some(out_ch),
        Some(prev) if prev != out_ch => {
            return Err(format!(
                "Mid-file channel count change ({prev} -> {out_ch}) rejected in {source_label}"
            ));
        }
        Some(_) => {}
    }
    Ok(())
}

#[derive(Clone)]
pub struct MediaTrack {
    pub name: String,
    pub ext: String,
    pub path: PathBuf,
    pub pcm: Arc<Vec<f32>>,
    pub channels: usize,
    pub sample_rate: u32,
    pub duration_sec: f32,
    pub peaks: Vec<f32>,
}

pub fn decode_audio_file(path: &Path) -> Result<MediaTrack, String> {
    let file = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("wav")
        .to_lowercase();
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Track")
        .to_string();

    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    hint.with_extension(&ext);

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
    let mut locked_channels: Option<usize> = None;
    let source_label = path.display().to_string();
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
        let src_ch = spec.channels.count();
        validate_decoded_packet_spec(
            &mut locked_rate,
            &mut locked_channels,
            spec.rate,
            src_ch,
            &source_label,
        )?;
        let channels = locked_channels.unwrap_or(1);

        let mut sbuf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        sbuf.copy_interleaved_ref(decoded);
        let raw = sbuf.samples();
        if src_ch == channels {
            all_samples.extend_from_slice(raw);
        } else {
            for frame in raw.chunks_exact(src_ch) {
                all_samples.push(frame[0]);
                if channels == 2 {
                    all_samples.push(frame.get(1).copied().unwrap_or(frame[0]));
                }
            }
        }
    }

    let sample_rate = locked_rate
        .or(codec_params.sample_rate)
        .ok_or_else(|| format!("missing sample rate in {source_label}"))?;
    if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&sample_rate) {
        return Err(format!(
            "Unsupported sample rate {sample_rate} Hz in {source_label} (supported: {MIN_SAMPLE_RATE}..={MAX_SAMPLE_RATE} Hz)"
        ));
    }
    let channels = locked_channels
        .or_else(|| codec_params.channels.map(|c| c.count().clamp(1, 2)))
        .ok_or_else(|| format!("missing channel layout in {source_label}"))?;

    let total_frames = all_samples.len() / channels.max(1);
    if total_frames < 8 {
        return Err("audio track is empty".into());
    }
    let duration_sec = total_frames as f32 / sample_rate.max(1) as f32;

    // Precompute 160 peak bars for instant GPU waveform rendering
    let num_bins = 160usize;
    let frames_per_bin = (total_frames / num_bins).max(1);
    let mut peaks = Vec::with_capacity(num_bins);
    for b in 0..num_bins {
        let start_f = b * frames_per_bin;
        let end_f = ((b + 1) * frames_per_bin).min(total_frames);
        let mut max_v = 0.0_f32;
        for f in (start_f..end_f).step_by((frames_per_bin / 64).max(1)) {
            let s = all_samples[f * channels].abs();
            if s > max_v {
                max_v = s;
            }
        }
        peaks.push(max_v.clamp(0.03, 1.0));
    }

    Ok(MediaTrack {
        name,
        ext: ext.to_uppercase(),
        path: path.to_path_buf(),
        pcm: Arc::new(all_samples),
        channels,
        sample_rate,
        duration_sec,
        peaks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packet_spec_validator_rejects_mid_file_rate_and_channel_changes() {
        let mut rate = None;
        let mut ch = None;
        assert!(validate_decoded_packet_spec(&mut rate, &mut ch, 44_100, 2, "test.wav").is_ok());
        assert!(validate_decoded_packet_spec(&mut rate, &mut ch, 44_100, 2, "test.wav").is_ok());
        let err = validate_decoded_packet_spec(&mut rate, &mut ch, 48_000, 2, "test.wav")
            .expect_err("mid-file sample rate shift must fail");
        assert!(err.contains("44100") && err.contains("48000"));

        let mut rate2 = None;
        let mut ch2 = None;
        assert!(validate_decoded_packet_spec(&mut rate2, &mut ch2, 48_000, 2, "test.wav").is_ok());
        assert!(
            validate_decoded_packet_spec(&mut rate2, &mut ch2, 48_000, 1, "test.wav").is_err(),
            "mid-file channel shift must fail"
        );

        let mut rate3 = None;
        let mut ch3 = None;
        assert!(validate_decoded_packet_spec(&mut rate3, &mut ch3, 2_000, 2, "low.wav").is_err());
        assert!(
            validate_decoded_packet_spec(&mut rate3, &mut ch3, 500_000, 2, "high.wav").is_err()
        );
    }
}

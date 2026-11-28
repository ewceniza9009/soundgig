//! Native multi-format audio decoder for the SoundGig Live Stage Media Deck.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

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

    let mut sample_rate = codec_params.sample_rate.unwrap_or(44100);
    let mut channels = codec_params
        .channels
        .map(|c| c.count().min(2).max(1))
        .unwrap_or(2);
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
        sample_rate = spec.rate;
        let src_ch = spec.channels.count().max(1);
        channels = src_ch.min(2);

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

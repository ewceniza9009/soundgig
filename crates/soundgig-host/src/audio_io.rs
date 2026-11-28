//! Low-latency `cpal` WASAPI audio output stream (zero RT allocation, real measured latency).
//!
//! Supports `buffer_frames == 0` -> `BufferSize::Default` (clean native Windows WASAPI
//! period without packet underruns on USB/Bluetooth headphones), as well as explicit
//! fixed buffer sizes (`128`, `256`, `512`, `1024`).

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{BufferSize, Device, SampleFormat, Stream, StreamConfig};
use soundgig_core::{Engine, EngineHandle};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Instant;

pub struct AudioOutput {
    _stream: Stream,
    pub device_name: String,
    pub sample_rate: u32,
    pub buffer_frames: u32,
    pub latency_ms: f32,
    pub render_us: Arc<AtomicU32>,
    pub actual_frames: Arc<AtomicU32>,
}

impl AudioOutput {
    /// Returns real measured device period latency in ms (updated from the live audio callback).
    pub fn measured_latency_ms(&self) -> f32 {
        let frames = self.actual_frames.load(Ordering::Relaxed);
        if frames > 0 && self.sample_rate > 0 {
            (frames as f32 / self.sample_rate as f32) * 1000.0
        } else {
            self.latency_ms
        }
    }
}

pub fn list_output_devices() -> Vec<String> {
    let host = cpal::default_host();
    host.output_devices()
        .map(|devs| devs.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default()
}

pub fn start_audio_output(
    preferred_device: Option<&str>,
    buffer_frames: u32,
) -> Result<(AudioOutput, EngineHandle), String> {
    let host = cpal::default_host();
    let device: Device = if let Some(name) = preferred_device {
        host.output_devices()
            .ok()
            .and_then(|mut devs| devs.find(|d| d.name().ok().as_deref() == Some(name)))
            .or_else(|| host.default_output_device())
    } else {
        host.default_output_device()
    }
    .ok_or_else(|| "No audio output device found".to_string())?;

    let device_name = device.name().unwrap_or_else(|_| "Default Output".into());
    let supported = device
        .default_output_config()
        .map_err(|e| format!("default_output_config: {e}"))?;

    let sample_rate = supported.sample_rate().0;
    let channels = supported.channels().max(2);
    let safe_frames = soundgig_core::sanitize_host_buffer_frames(buffer_frames);
    let mut config: StreamConfig = supported.config();
    config.channels = channels;
    // Use WASAPI native Default period when safe_frames == 0 to avoid chopping/underruns
    // on Bluetooth/USB headsets in Windows WASAPI shared mode.
    config.buffer_size = if safe_frames == 0 {
        BufferSize::Default
    } else {
        BufferSize::Fixed(safe_frames)
    };

    let (mut engine, handle) = Engine::new(sample_rate as f32);
    let render_us = Arc::new(AtomicU32::new(0));
    let render_us_rt = Arc::clone(&render_us);
    let actual_frames = Arc::new(AtomicU32::new(safe_frames));
    let actual_frames_rt = Arc::clone(&actual_frames);

    let err_fn = |err| log::error!("Audio stream error: {err}");
    // Pre-allocate bounded scratch buffer (4096 stereo frames = 8192 f32s) and render
    // in fixed-size chunks so the WASAPI RT callback NEVER reallocates on the heap.
    const CHUNK_FRAMES: usize = 4096;
    let prealloc_samples = CHUNK_FRAMES * 2;
    let ch_usize = channels as usize;

    let stream = match supported.sample_format() {
        SampleFormat::F32 => {
            let mut stereo_scratch = vec![0.0_f32; prealloc_samples];
            device.build_output_stream(
                &config,
                move |data: &mut [f32], _| {
                    let t0 = Instant::now();
                    let total_frames = data.len() / ch_usize;
                    actual_frames_rt.store(total_frames as u32, Ordering::Relaxed);

                    let mut frame_offset = 0usize;
                    while frame_offset < total_frames {
                        let chunk = (total_frames - frame_offset).min(CHUNK_FRAMES);
                        let slice = &mut stereo_scratch[..chunk * 2];
                        engine.render(slice);
                        let out_start = frame_offset * ch_usize;
                        let out_end = out_start + chunk * ch_usize;
                        if ch_usize == 2 {
                            data[out_start..out_end].copy_from_slice(slice);
                        } else {
                            for (i, frame) in data[out_start..out_end]
                                .chunks_exact_mut(ch_usize)
                                .enumerate()
                            {
                                frame.fill(0.0);
                                frame[0] = slice[i * 2];
                                frame[1] = slice[i * 2 + 1];
                            }
                        }
                        frame_offset += chunk;
                    }
                    render_us_rt.store(t0.elapsed().as_micros() as u32, Ordering::Relaxed);
                },
                err_fn,
                None,
            )
        }
        SampleFormat::I16 => {
            let mut stereo_scratch = vec![0.0_f32; prealloc_samples];
            device.build_output_stream(
                &config,
                move |data: &mut [i16], _| {
                    let t0 = Instant::now();
                    let total_frames = data.len() / ch_usize;
                    actual_frames_rt.store(total_frames as u32, Ordering::Relaxed);

                    let mut frame_offset = 0usize;
                    while frame_offset < total_frames {
                        let chunk = (total_frames - frame_offset).min(CHUNK_FRAMES);
                        let slice = &mut stereo_scratch[..chunk * 2];
                        engine.render(slice);
                        let out_start = frame_offset * ch_usize;
                        let out_end = out_start + chunk * ch_usize;
                        for (i, frame) in data[out_start..out_end]
                            .chunks_exact_mut(ch_usize)
                            .enumerate()
                        {
                            let l = (slice[i * 2].clamp(-1.0, 1.0) * 32767.0) as i16;
                            let r = (slice[i * 2 + 1].clamp(-1.0, 1.0) * 32767.0) as i16;
                            frame.fill(0);
                            frame[0] = l;
                            frame[1] = r;
                        }
                        frame_offset += chunk;
                    }
                    render_us_rt.store(t0.elapsed().as_micros() as u32, Ordering::Relaxed);
                },
                err_fn,
                None,
            )
        }
        other => return Err(format!("Unsupported sample format: {other:?}")),
    }
    .map_err(|e| format!("build_output_stream: {e}"))?;

    stream.play().map_err(|e| format!("stream.play: {e}"))?;

    let initial_frames = if safe_frames == 0 {
        // Default initial estimate until first live callback populates actual_frames
        (sample_rate / 100).max(128)
    } else {
        safe_frames
    };
    let latency_ms = (initial_frames as f32 / sample_rate as f32) * 1000.0;
    Ok((
        AudioOutput {
            _stream: stream,
            device_name,
            sample_rate,
            buffer_frames: safe_frames,
            latency_ms,
            render_us,
            actual_frames,
        },
        handle,
    ))
}

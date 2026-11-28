//! Low-latency `cpal` WASAPI audio output stream (zero RT allocation).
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
    #[allow(dead_code)]
    pub sample_rate: u32,
    #[allow(dead_code)]
    pub buffer_frames: u32,
    pub latency_ms: f32,
    pub render_us: Arc<AtomicU32>,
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
    let mut config: StreamConfig = supported.config();
    config.channels = channels;
    // Use WASAPI native Default period when buffer_frames == 0 to avoid chopping/underruns
    // on Bluetooth/USB headsets (e.g. K12) in Windows WASAPI shared mode.
    config.buffer_size = if buffer_frames == 0 {
        BufferSize::Default
    } else {
        BufferSize::Fixed(buffer_frames)
    };

    let (mut engine, handle) = Engine::new(sample_rate as f32);
    let render_us = Arc::new(AtomicU32::new(0));
    let render_us_rt = Arc::clone(&render_us);

    let safe_frames = match buffer_frames {
        128 | 256 | 512 | 1024 => buffer_frames,
        _ => 0,
    };
    let err_fn = |err| log::error!("Audio stream error: {err}");
    // Pre-allocate bounded scratch buffer so the WASAPI RT callback never allocates.
    let prealloc_samples = (safe_frames as usize).clamp(4096, 16384) * 2;

    let stream = match supported.sample_format() {
        SampleFormat::F32 => {
            let mut stereo_scratch = vec![0.0_f32; prealloc_samples];
            device.build_output_stream(
                &config,
                move |data: &mut [f32], _| {
                    let t0 = Instant::now();
                    let frames = data.len() / channels as usize;
                    let needed = frames * 2;
                    if needed > stereo_scratch.len() {
                        stereo_scratch.resize(needed, 0.0);
                    }
                    let slice = &mut stereo_scratch[..needed];
                    engine.render(slice);
                    if channels == 2 {
                        data.copy_from_slice(slice);
                    } else {
                        for (i, frame) in data.chunks_exact_mut(channels as usize).enumerate() {
                            frame.fill(0.0);
                            frame[0] = slice[i * 2];
                            frame[1] = slice[i * 2 + 1];
                        }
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
                    let frames = data.len() / channels as usize;
                    let needed = frames * 2;
                    if needed > stereo_scratch.len() {
                        stereo_scratch.resize(needed, 0.0);
                    }
                    let slice = &mut stereo_scratch[..needed];
                    engine.render(slice);
                    for (i, frame) in data.chunks_exact_mut(channels as usize).enumerate() {
                        let l = (slice[i * 2].clamp(-1.0, 1.0) * 32767.0) as i16;
                        let r = (slice[i * 2 + 1].clamp(-1.0, 1.0) * 32767.0) as i16;
                        frame.fill(0);
                        frame[0] = l;
                        frame[1] = r;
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

    let effective_frames = if buffer_frames == 0 { 480 } else { buffer_frames };
    let latency_ms = (effective_frames as f32 / sample_rate as f32) * 1000.0;
    Ok((
        AudioOutput {
            _stream: stream,
            device_name,
            sample_rate,
            buffer_frames,
            latency_ms,
            render_us,
        },
        handle,
    ))
}

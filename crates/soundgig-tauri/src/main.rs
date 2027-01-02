#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use soundgig_core::recorder::WavRecordingSession;
use soundgig_core::{
    finite_clamp, sanitize_fx, sanitize_host_buffer_frames, ArpConfig, ArpDivision, ArpPattern,
    Engine, EngineHandle, FxConfig, LayerConfig, LayerSource, PatchState, ScaleType, VaPatchConfig,
    VaWaveform, VelocityCurve, MAX_MASTER_GAIN,
};
use soundgig_host::audio_io::{self, list_output_devices, start_audio_output};
use soundgig_host::bank_cache::BankCache;
use soundgig_host::licensing as sg;
use soundgig_host::midi_io::MidiManager;
use soundgig_host::settings::AppSettings;
use soundgig_host::triton_db::{
    build_va_config, instrument_trim_gain, resolve_bank_id_checked, TritonDatabase,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};
use tauri::ipc::Response;
use tauri::{Manager, State};

mod ai_proxy;
mod licensing;
mod local_sync;

#[tauri::command]
async fn sg_ai_chat_completion(
    provider: String,
    api_key: String,
    model: String,
    prompt: String,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
) -> Result<serde_json::Value, String> {
    let req = ai_proxy::AiChatRequest {
        provider,
        api_key,
        model,
        prompt,
        max_tokens,
        temperature,
    };
    tauri::async_runtime::spawn_blocking(move || ai_proxy::run_ai_chat_completion(req))
        .await
        .map_err(|_| "ai_proxy_task_failed".to_owned())
}

#[tauri::command]
fn sg_sync_server_start(
    server: State<'_, local_sync::LocalSyncServer>,
) -> Result<serde_json::Value, String> {
    serde_json::to_value(server.start()?).map_err(|_| "sync_status_serialize_failed".into())
}

#[tauri::command]
fn sg_sync_server_stop(server: State<'_, local_sync::LocalSyncServer>) -> serde_json::Value {
    serde_json::to_value(server.stop()).unwrap_or_else(|_| serde_json::json!({ "ok": false }))
}

#[tauri::command]
fn sg_sync_server_status(server: State<'_, local_sync::LocalSyncServer>) -> serde_json::Value {
    serde_json::to_value(server.info()).unwrap_or_else(|_| serde_json::json!({ "ok": false }))
}

#[tauri::command]
fn sg_sync_server_set_backup(
    server: State<'_, local_sync::LocalSyncServer>,
    backup: String,
) -> Result<serde_json::Value, String> {
    server.set_backup(backup)
}

#[tauri::command]
fn sg_sync_server_take_pending(
    server: State<'_, local_sync::LocalSyncServer>,
) -> Result<serde_json::Value, String> {
    server.take_pending()
}

#[tauri::command]
async fn sg_sync_peer_pair(url: String, pin: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || local_sync::pair_peer(url, pin))
        .await
        .map_err(|_| "sync_task_failed")?
}

#[tauri::command]
async fn sg_sync_peer_fetch(url: String, token: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || local_sync::fetch_peer(url, token))
        .await
        .map_err(|_| "sync_task_failed")?
}

#[tauri::command]
async fn sg_sync_peer_send(
    url: String,
    token: String,
    backup: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || local_sync::send_peer(url, token, backup))
        .await
        .map_err(|_| "sync_task_failed")?
}

#[inline]
fn clamp_master_gain(gain: f32) -> f32 {
    finite_clamp(gain, 0.0, MAX_MASTER_GAIN, 2.85056)
}

// ---------------------------------------------------------------------------
// Dedicated WASAPI Stream Owner Thread (keeps !Send cpal::Stream strictly local)
// ---------------------------------------------------------------------------

struct AudioHostInfo {
    device_name: String,
    sample_rate: u32,
    latency_ms: f32,
    render_us: Arc<AtomicU32>,
    actual_frames: Arc<AtomicU32>,
    handle: EngineHandle,
}

enum AudioHostCmd {
    Start {
        device: Option<String>,
        buffer_frames: u32,
        reply: mpsc::Sender<Result<AudioHostInfo, String>>,
    },
}

struct AudioHostClient {
    tx: mpsc::Sender<AudioHostCmd>,
    device_name: String,
    sample_rate: u32,
    latency_ms: f32,
    render_us: Arc<AtomicU32>,
    actual_frames: Arc<AtomicU32>,
}

impl AudioHostClient {
    fn measured_latency_ms(&self) -> f32 {
        let frames = self.actual_frames.load(Ordering::Relaxed);
        if frames > 0 && self.sample_rate > 0 {
            (frames as f32 / self.sample_rate as f32) * 1000.0
        } else {
            self.latency_ms
        }
    }

    fn spawn(initial_device: Option<String>, buffer_frames: u32) -> (Self, EngineHandle, u32) {
        let (tx, rx) = mpsc::channel::<AudioHostCmd>();
        std::thread::Builder::new()
            .name("soundgig-wasapi-host".into())
            .spawn(move || {
                let mut active_stream: Option<audio_io::AudioOutput> = None;
                while let Ok(cmd) = rx.recv() {
                    match cmd {
                        AudioHostCmd::Start {
                            device,
                            buffer_frames,
                            reply,
                        } => {
                            // Drop old WASAPI stream before opening new one
                            drop(active_stream.take());
                            let res = start_audio_output(
                                device.as_deref().filter(|s| !s.is_empty()),
                                buffer_frames,
                            )
                            .map(|(audio, handle)| {
                                let info = AudioHostInfo {
                                    device_name: audio.device_name.clone(),
                                    sample_rate: audio.sample_rate,
                                    latency_ms: audio.latency_ms,
                                    render_us: Arc::clone(&audio.render_us),
                                    actual_frames: Arc::clone(&audio.actual_frames),
                                    handle,
                                };
                                active_stream = Some(audio);
                                info
                            });
                            let _ = reply.send(res);
                        }
                    }
                }
            })
            .expect("spawn audio host thread");

        let (rtx, rrx) = mpsc::channel();
        let _ = tx.send(AudioHostCmd::Start {
            device: initial_device,
            buffer_frames,
            reply: rtx,
        });
        match rrx.recv().ok().and_then(|r| r.ok()) {
            Some(info) => (
                Self {
                    tx,
                    device_name: info.device_name,
                    sample_rate: info.sample_rate,
                    latency_ms: info.latency_ms,
                    render_us: info.render_us,
                    actual_frames: info.actual_frames,
                },
                info.handle,
                info.sample_rate,
            ),
            None => {
                let (_eng, handle) = Engine::new(48000.0);
                (
                    Self {
                        tx,
                        device_name: "No Audio Device".into(),
                        sample_rate: 48000,
                        latency_ms: 0.0,
                        render_us: Arc::new(AtomicU32::new(0)),
                        actual_frames: Arc::new(AtomicU32::new(0)),
                    },
                    handle,
                    48000,
                )
            }
        }
    }

    fn restart(
        &mut self,
        device: Option<String>,
        buffer_frames: u32,
    ) -> Result<(EngineHandle, u32), String> {
        let (rtx, rrx) = mpsc::channel();
        self.tx
            .send(AudioHostCmd::Start {
                device,
                buffer_frames,
                reply: rtx,
            })
            .map_err(|_| "Audio host thread unavailable".to_string())?;
        let info = rrx
            .recv()
            .map_err(|_| "Audio host thread dropped reply".to_string())??;
        self.device_name = info.device_name;
        self.sample_rate = info.sample_rate;
        self.latency_ms = info.latency_ms;
        self.render_us = info.render_us;
        self.actual_frames = info.actual_frames;
        Ok((info.handle, info.sample_rate))
    }
}

// ---------------------------------------------------------------------------
// Fast Lock-Free Engine Handle State (zero contention on note-on hot path)
// ---------------------------------------------------------------------------

struct EngineState {
    handle: RwLock<EngineHandle>,
}

impl EngineState {
    #[inline]
    fn handle(&self) -> EngineHandle {
        self.handle.read().unwrap().clone()
    }
}

// ---------------------------------------------------------------------------
// Full Workstation Backend State
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
struct DroneSnapshot {
    enabled: bool,
    root_note: u8,
    volume: f32,
    brightness_hz: f32,
    profile: u8,
}

impl Default for DroneSnapshot {
    fn default() -> Self {
        Self {
            enabled: false,
            root_note: 48,
            volume: 0.45,
            brightness_hz: 950.0,
            profile: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PerformanceSnapshot {
    scale: ScaleType,
    scale_root: u8,
    vel_curve: VelocityCurve,
    transpose: i8,
}

impl Default for PerformanceSnapshot {
    fn default() -> Self {
        Self {
            scale: ScaleType::Chromatic,
            scale_root: 0,
            vel_curve: VelocityCurve::Linear,
            transpose: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct LooperSnapshot {
    volume: f32,
}

impl Default for LooperSnapshot {
    fn default() -> Self {
        Self { volume: 0.9 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct CueRoutingSnapshot {
    split_mono_cue: bool,
    click_enabled: bool,
    click_bpm: f32,
    click_gain: f32,
}

impl Default for CueRoutingSnapshot {
    fn default() -> Self {
        Self {
            split_mono_cue: false,
            click_enabled: false,
            click_bpm: 120.0,
            click_gain: 0.5,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
struct MediaDeckSnapshot {
    pcm: Option<Arc<Vec<f32>>>,
    channels: usize,
    sample_rate: u32,
    pos_frame: usize,
    playing: bool,
    looping: bool,
    volume: f32,
}

impl Default for MediaDeckSnapshot {
    fn default() -> Self {
        Self {
            pcm: None,
            channels: 2,
            sample_rate: 48_000,
            pos_frame: 0,
            playing: false,
            looping: false,
            volume: 0.85,
        }
    }
}

/// Complete, typed snapshot of all user-visible engine state preserved across audio device
/// switches (replaces positional arguments in legacy `restore_engine_state_to_handle`).
#[derive(Debug, Clone, PartialEq)]
struct EngineSnapshot {
    patch_payload: Option<SyncPatchPayload>,
    current_bank: Option<String>,
    one_shot_banks: Vec<String>,
    fx: FxConfig,
    master_gain: f32,
    drone: DroneSnapshot,
    performance: PerformanceSnapshot,
    arp: ArpConfig,
    cue_routing: CueRoutingSnapshot,
    looper: LooperSnapshot,
    media: MediaDeckSnapshot,
    recorder_active: bool,
}

impl Default for EngineSnapshot {
    fn default() -> Self {
        Self {
            patch_payload: None,
            current_bank: None,
            one_shot_banks: Vec::new(),
            fx: FxConfig {
                master_gain: 2.85056,
                ..FxConfig::default()
            },
            master_gain: 2.85056,
            drone: DroneSnapshot::default(),
            performance: PerformanceSnapshot::default(),
            arp: ArpConfig::default(),
            cue_routing: CueRoutingSnapshot::default(),
            looper: LooperSnapshot::default(),
            media: MediaDeckSnapshot::default(),
            recorder_active: false,
        }
    }
}

impl EngineSnapshot {
    fn capture(backend: &AppBackend, live_media_pos: Option<usize>) -> Self {
        let mut media = backend.media_state.clone();
        if let Some(pos) = live_media_pos {
            media.pos_frame = pos;
        }
        Self {
            patch_payload: backend.last_patch.clone(),
            current_bank: backend.current_bank.clone(),
            one_shot_banks: backend.one_shot_banks.clone(),
            fx: backend.fx,
            master_gain: backend.master_gain,
            drone: backend.drone_state,
            performance: backend.perf_state,
            arp: backend.arp_state,
            cue_routing: backend.cue_routing_state,
            looper: backend.looper_state,
            media,
            recorder_active: backend.recorder.is_some(),
        }
    }

    fn restore(
        &self,
        handle: &EngineHandle,
        patch_state: Option<PatchState>,
        recorder: Option<&WavRecordingSession>,
        cache: Option<&BankCache>,
    ) {
        if let Some(mut patch) = patch_state {
            if self.performance.transpose != 0 {
                for layer in &mut patch.layers {
                    layer.transpose = layer
                        .transpose
                        .saturating_add(self.performance.transpose)
                        .clamp(-48, 48);
                }
            }
            handle.swap_patch_preserve_fx(patch);
        }
        if let Some(bank_cache) = cache {
            if let Some(ref bank_id) = self.current_bank {
                if bank_cache.get_cached(bank_id).is_none() {
                    bank_cache.request_load(bank_id);
                }
            }
            for bank_id in &self.one_shot_banks {
                if bank_cache.get_cached(bank_id).is_none() {
                    bank_cache.request_load(bank_id);
                }
            }
        }
        let mut fx = self.fx;
        sanitize_fx(&mut fx);
        fx.master_gain = clamp_master_gain(self.master_gain);
        handle.set_fx(fx);
        handle.set_drone_profile(self.drone.profile.min(11));
        handle.set_drone(
            self.drone.enabled,
            self.drone.root_note.min(127),
            finite_clamp(self.drone.volume, 0.0, 1.0, 0.45),
            finite_clamp(self.drone.brightness_hz, 200.0, 10_000.0, 950.0),
        );
        handle.set_performance(
            self.performance.scale,
            self.performance.scale_root % 12,
            self.performance.vel_curve,
        );
        handle.set_arp(self.arp);
        handle.set_cue_routing(
            self.cue_routing.split_mono_cue,
            self.cue_routing.click_enabled,
            finite_clamp(self.cue_routing.click_bpm, 40.0, 240.0, 120.0),
            finite_clamp(self.cue_routing.click_gain, 0.0, 1.0, 0.5),
        );
        handle.looper_volume(finite_clamp(self.looper.volume, 0.0, 1.5, 0.9));
        if let Some(ref pcm) = self.media.pcm {
            handle.media_load(
                Arc::clone(pcm),
                self.media.channels.max(1),
                self.media.sample_rate.max(8_000),
            );
            handle.media_set_volume(finite_clamp(self.media.volume, 0.0, 1.5, 0.85));
            handle.media_set_loop(self.media.looping);
            if self.media.pos_frame > 0 {
                handle.media_seek(self.media.pos_frame);
            }
            handle.media_play_pause(self.media.playing);
        }
        if self.recorder_active {
            if let Some(session) = recorder {
                let (tx, active) = session.reattach_tap();
                handle.start_recorder(tx, active);
                if let Err(err) = session.wait_for_reattach() {
                    log::warn!("WAV recorder reattach acknowledgement warning: {err}");
                }
            }
        }
    }
}

struct AppBackend {
    audio: AudioHostClient,
    midi: MidiManager,
    cache: BankCache,
    user_banks_dir: PathBuf,
    triton: TritonDatabase,
    settings: AppSettings,
    fx: FxConfig,
    master_gain: f32,
    drone_state: DroneSnapshot,
    perf_state: PerformanceSnapshot,
    arp_state: ArpConfig,
    cue_routing_state: CueRoutingSnapshot,
    looper_state: LooperSnapshot,
    media_state: MediaDeckSnapshot,
    last_patch: Option<SyncPatchPayload>,
    current_bank: Option<String>,
    one_shot_banks: Vec<String>,
    last_cache_version: u64,
    last_patch_seq: u64,
    last_fx_seq: u64,
    recorder: Option<(WavRecordingSession, PathBuf)>,
    sample_rate: u32,
    buffer_frames: u32,
    last_midi_scan: Instant,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaSpecPayload {
    osc1: Option<String>,
    osc2: Option<String>,
    r1: Option<f32>,
    r2: Option<f32>,
    gain1: Option<f32>,
    gain2: Option<f32>,
    gain3: Option<f32>,
    cutoff: Option<f32>,
    q: Option<f32>,
    attack: Option<f32>,
    decay: Option<f32>,
    sustain: Option<f32>,
    release: Option<f32>,
    glide: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncLayerPayload {
    name: String,
    inst: Option<String>,
    va_prog_id: Option<String>,
    va_spec: Option<VaSpecPayload>,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    mute: bool,
    #[serde(default)]
    solo: bool,
    #[serde(default = "default_gain")]
    gain: f32,
    #[serde(default)]
    pan: f32,
    #[serde(default)]
    oct: i8,
    #[serde(default)]
    key_low: u8,
    #[serde(default = "default_127")]
    key_high: u8,
    #[serde(default = "default_1")]
    vel_low: u8,
    #[serde(default = "default_127")]
    vel_high: u8,
    #[serde(default = "default_true")]
    sustain_enabled: bool,
    #[serde(default = "default_true")]
    expression_enabled: bool,
    #[serde(default = "default_true")]
    mod_wheel_enabled: bool,
    #[serde(default)]
    fx_bypass: bool,
    #[serde(default = "default_one")]
    fx_send: f32,
    #[serde(default = "default_cutoff")]
    cutoff_hz: f32,
    #[serde(default)]
    hpf_hz: f32,
    #[serde(default)]
    eq_low_db: f32,
    #[serde(default)]
    eq_mid_db: f32,
    #[serde(default)]
    eq_high_db: f32,
    #[serde(default = "default_attack")]
    attack_s: f32,
    #[serde(default = "default_release")]
    release_s: f32,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncPatchPayload {
    name: String,
    layers: Vec<SyncLayerPayload>,
}

fn default_true() -> bool {
    true
}
fn default_one() -> f32 {
    1.0
}
fn default_gain() -> f32 {
    0.85
}
fn default_1() -> u8 {
    1
}
fn default_127() -> u8 {
    127
}
fn default_cutoff() -> f32 {
    18000.0
}
fn default_attack() -> f32 {
    0.004
}
fn default_release() -> f32 {
    0.32
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TelemetryDto {
    active_voices: usize,
    peak_l: f32,
    peak_r: f32,
    render_us: u32,
    latency_ms: f32,
    sample_rate: u32,
    buffer_frames: u32,
    ram_mb: f32,
    ram_budget_mb: f32,
    audio_device: String,
    midi_device: String,
    midi_connected: bool,
    midi_activity: bool,
    held_notes_lo: u32,
    held_notes_hi: u32,
    held_notes_2: u32,
    held_notes_3: u32,
    sustain_event: i32,
    program_change: i32,
    mod_wheel: Option<f32>,
    pitch_bend: Option<f32>,
    cc_events: Vec<(u8, u8)>,
    loading: bool,
    loaded_banks: usize,
    total_banks: usize,
    recording: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceListDto {
    audio_devices: Vec<String>,
    current_audio_device: String,
    buffer_frames: u32,
    midi_ports: Vec<String>,
    current_midi_port: String,
}

fn locate_banks_dir() -> PathBuf {
    let mut candidates = Vec::new();
    if let Ok(env_dir) = std::env::var("SOUNDGIG_BANKS_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("assets").join("banks"));
            candidates.push(dir.join("banks"));
            candidates.push(dir.join("..").join("assets").join("banks"));
            candidates.push(dir.join("..").join("..").join("assets").join("banks"));
            candidates.push(
                dir.join("..")
                    .join("..")
                    .join("..")
                    .join("assets")
                    .join("banks"),
            );
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("assets").join("banks"));
        candidates.push(cwd.join("..").join("assets").join("banks"));
        candidates.push(cwd.join("..").join("..").join("assets").join("banks"));
    }
    if let Some(workspace_root) = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
    {
        candidates.push(workspace_root.join("assets").join("banks"));
    }
    for c in &candidates {
        if c.is_dir() {
            return c.clone();
        }
    }
    candidates
        .into_iter()
        .next()
        .unwrap_or_else(|| PathBuf::from("assets/banks"))
}

fn parse_wave(s: Option<&str>) -> VaWaveform {
    match s.unwrap_or("sawtooth").to_ascii_lowercase().as_str() {
        "square" => VaWaveform::Square,
        "triangle" => VaWaveform::Triangle,
        "sine" => VaWaveform::Sine,
        _ => VaWaveform::Saw,
    }
}

fn va_from_spec(spec: &VaSpecPayload) -> VaPatchConfig {
    let osc1 = parse_wave(spec.osc1.as_deref());
    let osc2 = parse_wave(spec.osc2.as_deref().or(spec.osc1.as_deref()));
    VaPatchConfig {
        osc1,
        osc2,
        osc3: None,
        r1: finite_clamp(spec.r1.unwrap_or(1.0), 0.125, 16.0, 1.0),
        r2: finite_clamp(spec.r2.unwrap_or(1.005), 0.125, 16.0, 1.005),
        r3: 0.5,
        gain1: finite_clamp(spec.gain1.unwrap_or(0.5), 0.0, 2.0, 0.5),
        gain2: finite_clamp(spec.gain2.unwrap_or(0.35), 0.0, 2.0, 0.35),
        gain3: finite_clamp(spec.gain3.unwrap_or(0.0), 0.0, 2.0, 0.0),
        cutoff_hz: finite_clamp(spec.cutoff.unwrap_or(3200.0), 120.0, 18000.0, 3200.0),
        q: finite_clamp(spec.q.unwrap_or(1.2), 0.5, 10.0, 1.2),
        attack_s: finite_clamp(spec.attack.unwrap_or(0.01), 0.002, 4.0, 0.01),
        decay_s: finite_clamp(spec.decay.unwrap_or(0.35), 0.01, 4.0, 0.35),
        sustain: finite_clamp(spec.sustain.unwrap_or(0.7), 0.0, 1.0, 0.7),
        release_s: finite_clamp(spec.release.unwrap_or(0.35), 0.02, 5.0, 0.35),
        glide_s: finite_clamp(spec.glide.unwrap_or(0.0), 0.0, 0.5, 0.0),
        is_percussive: false,
        sync_slave: false,
        unison_detune: if osc1 == VaWaveform::Saw { 0.005 } else { 0.0 },
        filter_env_amt: 0.35,
        filter_env_decay_s: 0.45,
        lfo_rate_hz: 4.5,
        lfo_pitch_depth: 0.0,
        lfo_filter_depth: 0.0,
    }
}

fn build_patch_from_parts(
    payload: &SyncPatchPayload,
    cache: &BankCache,
    triton: &TritonDatabase,
    base_fx: FxConfig,
    master_gain: f32,
) -> (PatchState, Option<String>) {
    let available: Vec<&str> = cache.entries.iter().map(|e| e.id.as_str()).collect();
    let mut layers = Vec::with_capacity(payload.layers.len().min(8));
    let mut needed_banks: Vec<String> = Vec::new();
    let mut primary_bank: Option<String> = None;

    for lp in payload.layers.iter().take(8) {
        // 1. Check explicit Triton VA Program ID first
        let mut source = LayerSource::None;
        let mut trim = 1.0_f32;
        let mut cutoff = finite_clamp(lp.cutoff_hz, 120.0, 20000.0, 18000.0);
        let mut attack = finite_clamp(lp.attack_s, 0.001, 4.0, 0.004);
        let mut release = finite_clamp(lp.release_s, 0.02, 6.0, 0.32);

        let va_id_opt = lp
            .va_prog_id
            .as_deref()
            .or_else(|| lp.inst.as_deref().and_then(|s| s.strip_prefix("va:")));

        if let Some(va_id) = va_id_opt {
            if let Some(prog) = triton
                .banks
                .values()
                .flat_map(|b| b.programs.iter())
                .find(|p| p.id.eq_ignore_ascii_case(va_id))
            {
                let va = build_va_config(prog);
                cutoff = va.cutoff_hz;
                attack = va.attack_s;
                release = va.release_s;
                trim = 0.85;
                source = LayerSource::Va(va);
            } else if let Some(ref spec) = lp.va_spec {
                let va = va_from_spec(spec);
                cutoff = va.cutoff_hz;
                attack = va.attack_s;
                release = va.release_s;
                trim = 0.85;
                source = LayerSource::Va(va);
            }
        } else if let Some(ref spec) = lp.va_spec {
            let va = va_from_spec(spec);
            cutoff = va.cutoff_hz;
            attack = va.attack_s;
            release = va.release_s;
            trim = 0.85;
            source = LayerSource::Va(va);
        }

        // 2. Otherwise resolve PCM `.sgig` bank strictly (never silently fall back to an unrelated bank)
        if matches!(source, LayerSource::None) {
            if let Some(inst) = lp.inst.as_deref() {
                match resolve_bank_id_checked(inst, available.iter().copied()) {
                    Ok(bank_id) => {
                        if primary_bank.is_none() {
                            primary_bank = Some(bank_id.clone());
                        }
                        trim = instrument_trim_gain(&bank_id);
                        if let Some(loaded) = cache.get_cached(&bank_id) {
                            source = LayerSource::Bank(loaded);
                        } else {
                            needed_banks.push(bank_id);
                            // Instant warm fallback VA only if the bank isn't in RAM yet (rare <15ms window)
                            source = LayerSource::Va(VaPatchConfig {
                                osc1: VaWaveform::Triangle,
                                osc2: VaWaveform::Sine,
                                gain1: 0.4,
                                gain2: 0.25,
                                cutoff_hz: 4200.0,
                                attack_s: 0.005,
                                release_s: 0.35,
                                ..VaPatchConfig::from_waveform(VaWaveform::Triangle)
                            });
                        }
                    }
                    Err(err) => {
                        log::warn!("{err}");
                    }
                }
            }
        }

        layers.push(LayerConfig {
            name: lp.name.clone(),
            enabled: lp.enabled,
            mute: lp.mute,
            solo: lp.solo,
            source,
            key_low: lp.key_low,
            key_high: lp.key_high,
            vel_low: lp.vel_low,
            vel_high: lp.vel_high,
            transpose: lp.oct.saturating_mul(12),
            volume: finite_clamp(lp.gain * trim, 0.0, MAX_MASTER_GAIN, 0.85),
            pan: finite_clamp(lp.pan, -1.0, 1.0, 0.0),
            sustain_enabled: lp.sustain_enabled,
            expression_enabled: lp.expression_enabled,
            mod_wheel_enabled: lp.mod_wheel_enabled,
            fx_bypass: lp.fx_bypass,
            fx_send: finite_clamp(lp.fx_send, 0.0, 1.0, 1.0),
            cutoff_hz: cutoff,
            hpf_hz: finite_clamp(lp.hpf_hz, 0.0, 2000.0, 0.0),
            eq_low_db: finite_clamp(lp.eq_low_db, -12.0, 12.0, 0.0),
            eq_mid_db: finite_clamp(lp.eq_mid_db, -12.0, 12.0, 0.0),
            eq_high_db: finite_clamp(lp.eq_high_db, -12.0, 12.0, 0.0),
            attack_s: attack,
            release_s: release,
        });
    }

    for bank_id in needed_banks {
        cache.request_load(&bank_id);
    }

    let mut fx = base_fx;
    sanitize_fx(&mut fx);
    fx.master_gain = clamp_master_gain(master_gain);
    (
        PatchState {
            name: payload.name.clone(),
            layers,
            fx,
        },
        primary_bank,
    )
}

impl AppBackend {
    fn build_patch_from_payload(&mut self, payload: &SyncPatchPayload) -> PatchState {
        let (patch, primary_bank) = build_patch_from_parts(
            payload,
            &self.cache,
            &self.triton,
            self.fx,
            self.master_gain,
        );
        self.current_bank = primary_bank;
        patch
    }

    fn apply_current_patch(&mut self, handle: &EngineHandle) {
        if let Some(payload) = self.last_patch.clone() {
            let patch = self.build_patch_from_payload(&payload);
            handle.swap_patch_preserve_fx(patch);
        }
    }
}

// ---------------------------------------------------------------------------
// Real-Time Note & Expression IPC Commands (Lock-Free Fast Path)
// ---------------------------------------------------------------------------

#[tauri::command]
fn sg_note_on(note: u8, velocity: u8, eng: State<'_, EngineState>) {
    eng.handle().note_on(note.min(127), velocity.min(127));
}

#[tauri::command]
fn sg_note_off(note: u8, eng: State<'_, EngineState>) {
    eng.handle().note_off(note.min(127));
}

#[tauri::command]
fn sg_sustain(down: bool, eng: State<'_, EngineState>) {
    eng.handle().sustain(down);
}

#[tauri::command]
fn sg_sostenuto(down: bool, eng: State<'_, EngineState>) {
    eng.handle().sostenuto(down);
}

#[tauri::command]
fn sg_soft_pedal(down: bool, eng: State<'_, EngineState>) {
    eng.handle().soft_pedal(down);
}

#[tauri::command]
fn sg_pitch_bend(semitones: f32, eng: State<'_, EngineState>) {
    eng.handle()
        .pitch_bend(finite_clamp(semitones, -24.0, 24.0, 0.0));
}

#[tauri::command]
fn sg_mod_wheel(amount: f32, eng: State<'_, EngineState>) {
    eng.handle().mod_wheel(finite_clamp(amount, 0.0, 1.0, 0.0));
}

#[tauri::command]
fn sg_expression(amount: f32, eng: State<'_, EngineState>) {
    eng.handle().expression(finite_clamp(amount, 0.0, 1.0, 1.0));
}

#[tauri::command]
fn sg_filter_cutoff(scale: f32, resonance: Option<f32>, eng: State<'_, EngineState>) {
    eng.handle()
        .filter_cutoff_scale(finite_clamp(scale, 0.15, 2.0, 1.0));
    if let Some(q) = resonance {
        eng.handle().filter_resonance(q);
    }
}

fn show_and_maximize(window: &tauri::WebviewWindow) {
    // On Windows WebView2, calling maximize() while hidden leaves the inner
    // WebView2 controller stuck at the initial 1440x900 bounds inside a maximized
    // frame. Show FIRST so WM_SIZE resizes WebView2 edge-to-edge on maximize.
    let _ = window.show();
    let _ = window.maximize();
    let _ = window.set_focus();
}

#[tauri::command]
fn sg_show_window(window: tauri::WebviewWindow) {
    show_and_maximize(&window);
}

#[tauri::command]
fn sg_panic(eng: State<'_, EngineState>) {
    eng.handle().panic();
}

fn is_custom_or_user_bank_id(id: &str) -> bool {
    let lower = id.trim().to_ascii_lowercase();
    lower.contains("custom") || lower.starts_with("user_")
}

#[tauri::command]
fn sg_play_bank_note(
    inst: String,
    note: u8,
    velocity: u8,
    gain: f32,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
    licensing: State<'_, licensing::DesktopLicensing>,
) -> Result<(), String> {
    if is_custom_or_user_bank_id(&inst) {
        licensing.require_feature(sg::FEATURE_CUSTOM_BANK_IMPORT)?;
    }
    let handle = eng.handle();
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    let available: Vec<&str> = b.cache.entries.iter().map(|e| e.id.as_str()).collect();
    let bid = match resolve_bank_id_checked(&inst, available.iter().copied()) {
        Ok(id) => id,
        Err(err) => {
            log::warn!("{err}");
            return Err(err.to_string());
        }
    };
    if is_custom_or_user_bank_id(&bid) {
        licensing.require_feature(sg::FEATURE_CUSTOM_BANK_IMPORT)?;
    }
    if !b.one_shot_banks.iter().any(|x| x == &bid) {
        if b.one_shot_banks.len() >= 16 {
            b.one_shot_banks.remove(0);
        }
        b.one_shot_banks.push(bid.clone());
    }
    let eff_gain = finite_clamp(
        gain * instrument_trim_gain(&bid),
        0.05,
        MAX_MASTER_GAIN,
        0.85,
    );
    let safe_note = note.min(127);
    let safe_vel = velocity.clamp(1, 127);
    if let Some(bank) = b.cache.get_cached(&bid) {
        handle.trigger_one_shot(bank, safe_note, safe_vel, eff_gain);
    } else {
        // Route uncached first-tap SFX/drum bank through BankCache's bounded 4-worker pool
        b.cache.request_load_with_callback(&bid, move |bank| {
            handle.trigger_one_shot(bank, safe_note, safe_vel, eff_gain);
        });
    }
    Ok(())
}

#[tauri::command]
fn sg_stop_bank_note(note: u8, eng: State<'_, EngineState>) {
    eng.handle().release_one_shot(note.min(127));
}

#[tauri::command]
fn sg_stop_one_shots(eng: State<'_, EngineState>) {
    eng.handle().stop_all_one_shots();
}

// ---------------------------------------------------------------------------
// Patch, FX, Drone, Performance & Device Management Commands
// ---------------------------------------------------------------------------

#[inline]
fn layer_has_split_bounds(layer: &SyncLayerPayload) -> bool {
    layer.key_low > 0 || layer.key_high < 127 || layer.vel_low > 1 || layer.vel_high < 127
}

#[inline]
fn is_monotonic_seq(seq: Option<u64>, last_seq: &mut u64) -> bool {
    let Some(s) = seq else {
        return true;
    };
    if s == 0 {
        return true;
    }
    if s <= *last_seq {
        return false;
    }
    *last_seq = s;
    true
}

#[tauri::command]
fn sg_sync_patch(
    payload: SyncPatchPayload,
    seq: Option<u64>,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
    licensing: State<'_, licensing::DesktopLicensing>,
) -> Result<(), String> {
    let entitlements = licensing.snapshot()?;
    if payload.layers.len() > 1
        && !sg::feature_allowed(&entitlements.features, sg::FEATURE_COMBI4_TIMBRE)
    {
        return Err("4-timbre combis require a Pro license".to_string());
    }
    if payload.layers.iter().any(layer_has_split_bounds)
        && !sg::feature_allowed(&entitlements.features, sg::FEATURE_SPLIT_ZONES)
    {
        return Err("Split keyboard zones require a Pro license".to_string());
    }
    if payload
        .layers
        .iter()
        .any(|layer| layer.inst.as_deref().is_some_and(is_custom_or_user_bank_id))
        && !sg::feature_allowed(&entitlements.features, sg::FEATURE_CUSTOM_BANK_IMPORT)
    {
        return Err("Custom bank import requires a Pro license".to_string());
    }

    let mut b = backend.lock().map_err(|e| e.to_string())?;
    if !is_monotonic_seq(seq, &mut b.last_patch_seq) {
        log::debug!("sg_sync_patch dropped stale/duplicate seq={seq:?}");
        return Ok(());
    }
    let prev_bank = b.current_bank.clone();
    let patch = b.build_patch_from_payload(&payload);
    if b.current_bank != prev_bank {
        // S-4: Revoke disk-read media grants when active bank changes
        revoke_all_media_files();
    }
    b.last_patch = Some(payload);
    b.last_cache_version = b.cache.version();
    eng.handle().swap_patch_preserve_fx(patch);
    Ok(())
}

#[tauri::command]
fn sg_sync_fx(
    mut fx: FxConfig,
    seq: Option<u64>,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<(), String> {
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    if !is_monotonic_seq(seq, &mut b.last_fx_seq) {
        log::debug!("sg_sync_fx dropped stale/duplicate seq={seq:?}");
        return Ok(());
    }
    sanitize_fx(&mut fx);
    fx.master_gain = clamp_master_gain(b.master_gain);
    b.fx = fx;
    eng.handle().set_fx(fx);
    Ok(())
}

#[tauri::command]
fn sg_set_master_volume(
    gain: f32,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<(), String> {
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    b.master_gain = clamp_master_gain(gain);
    b.fx.master_gain = b.master_gain;
    eng.handle().set_fx(b.fx);
    Ok(())
}

#[tauri::command]
fn sg_set_drone(
    enabled: bool,
    root_note: u8,
    volume: f32,
    brightness_hz: f32,
    profile: Option<u8>,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<(), String> {
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    let vol = finite_clamp(volume, 0.0, 1.0, 0.45);
    let bright = finite_clamp(brightness_hz, 200.0, 10000.0, 950.0);
    let prof = profile.unwrap_or(b.drone_state.profile).min(11);
    b.drone_state = DroneSnapshot {
        enabled,
        root_note,
        volume: vol,
        brightness_hz: bright,
        profile: prof,
    };
    eng.handle().set_drone_profile(prof);
    eng.handle().set_drone(enabled, root_note, vol, bright);
    Ok(())
}

#[tauri::command]
fn sg_set_performance(
    scale: String,
    scale_root: u8,
    vel_curve: String,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<(), String> {
    let st = match scale.to_ascii_lowercase().as_str() {
        "major" => ScaleType::Major,
        "minor" | "naturalminor" | "natural_minor" => ScaleType::NaturalMinor,
        "dorian" => ScaleType::Dorian,
        "mixolydian" => ScaleType::Mixolydian,
        "pentatonic" | "pentatonicmajor" | "pentatonic_major" => ScaleType::PentatonicMajor,
        "pentatonicminor" | "pentatonic_minor" => ScaleType::PentatonicMinor,
        "blues" => ScaleType::Blues,
        "harmonicminor" | "harmonic_minor" => ScaleType::HarmonicMinor,
        _ => ScaleType::Chromatic,
    };
    let vc = match vel_curve.to_ascii_lowercase().as_str() {
        "soft" | "easy" => VelocityCurve::Soft,
        "hard" | "heavy" | "punch" => VelocityCurve::Hard,
        "fixed" | "fixed100" => VelocityCurve::Fixed100,
        "exponential" | "exp" => VelocityCurve::Exponential,
        _ => VelocityCurve::Linear,
    };
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    b.perf_state.scale = st;
    b.perf_state.scale_root = scale_root % 12;
    b.perf_state.vel_curve = vc;
    eng.handle().set_performance(st, scale_root % 12, vc);
    Ok(())
}

#[tauri::command]
fn sg_set_cue_routing(
    split_mono_cue: bool,
    click_enabled: bool,
    click_bpm: f32,
    click_gain: f32,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<(), String> {
    let bpm = finite_clamp(click_bpm, 40.0, 240.0, 120.0);
    let gain = finite_clamp(click_gain, 0.0, 1.0, 0.5);
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    b.cue_routing_state = CueRoutingSnapshot {
        split_mono_cue,
        click_enabled,
        click_bpm: bpm,
        click_gain: gain,
    };
    eng.handle()
        .set_cue_routing(split_mono_cue, click_enabled, bpm, gain);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn sg_set_arp(
    enabled: bool,
    latch: Option<bool>,
    pattern: String,
    division: String,
    bpm: f32,
    octaves: Option<u8>,
    gate: Option<f32>,
    swing: Option<f32>,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<(), String> {
    let pat = match pattern.to_ascii_lowercase().trim() {
        "down" => ArpPattern::Down,
        "up_down" | "up/down" | "updown" => ArpPattern::UpDown,
        "random" => ArpPattern::Random,
        "chord_strum" | "strum" => ArpPattern::ChordStrum,
        "gospel_roll" | "gospel" => ArpPattern::GospelRoll,
        _ => ArpPattern::Up,
    };
    let div = match division.to_ascii_lowercase().trim() {
        "1/4" | "quarter" => ArpDivision::Quarter,
        "1/16" | "sixteenth" => ArpDivision::Sixteenth,
        "1/8t" | "triplet" | "eighth_triplet" => ArpDivision::EighthTriplet,
        "1/16t" | "sixteenth_triplet" => ArpDivision::SixteenthTriplet,
        "gospel_swing" | "swing" => ArpDivision::GospelSwing,
        _ => ArpDivision::Eighth,
    };
    let cfg = ArpConfig {
        enabled,
        latch: latch.unwrap_or(false),
        pattern: pat,
        division: div,
        bpm: finite_clamp(bpm, 30.0, 300.0, 120.0),
        octaves: octaves.unwrap_or(1).clamp(1, 4),
        gate: finite_clamp(gate.unwrap_or(0.75), 0.1, 1.0, 0.75),
        swing: finite_clamp(swing.unwrap_or(0.0), 0.0, 0.75, 0.0),
    };
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    b.arp_state = cfg;
    eng.handle().set_arp(cfg);
    Ok(())
}

#[tauri::command]
fn sg_telemetry(
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<TelemetryDto, String> {
    let handle = eng.handle();
    let snap = handle.telemetry.snapshot();
    let mut b = backend.lock().map_err(|e| e.to_string())?;

    // If a background .sgig bank just finished loading into RAM, atomically hot-swap it into Engine!
    let cur_ver = b.cache.version();
    if cur_ver != b.last_cache_version {
        b.last_cache_version = cur_ver;
        b.apply_current_patch(&handle);
    }

    // Drain any off-thread deferred drops from the real-time audio engine
    handle.drain_garbage();

    // Hotplug-scan USB/hardware MIDI ports every 2 seconds without polling overhead
    if b.last_midi_scan.elapsed() >= Duration::from_secs(2) {
        b.last_midi_scan = Instant::now();
        let pref = b.settings.selected_midi.clone();
        b.midi.check_hotplug(pref.as_deref());
    }

    let audio_device = b.audio.device_name.clone();
    let latency_ms = b.audio.measured_latency_ms();
    let render_us = b.audio.render_us.load(Ordering::Relaxed);

    let fb = &b.midi.feedback;
    let sustain_event = fb.sustain_event.swap(-1, Ordering::Relaxed);
    let program_change = fb.program_change.swap(-1, Ordering::Relaxed);
    let mod_bits = fb.mod_wheel_bits.swap(u32::MAX, Ordering::Relaxed);
    let pb_bits = fb.pitch_bend_bits.swap(u32::MAX, Ordering::Relaxed);
    let cc_events = fb.drain_ccs();
    let midi_activity = b.midi.activity_pulse.swap(false, Ordering::Relaxed);
    let midi_connected = !b.midi.available_ports.is_empty()
        && b.midi.connected_name != "No MIDI Device"
        && b.midi.connected_name != "MIDI Init Failed";

    let lo = snap.held_notes_lo;
    let hi = snap.held_notes_hi;
    let (loaded_ids, loading_ids) = b.cache.status_snapshot();

    Ok(TelemetryDto {
        active_voices: snap.active_voices,
        peak_l: snap.peak_l,
        peak_r: snap.peak_r,
        render_us,
        latency_ms,
        sample_rate: b.sample_rate,
        buffer_frames: b.buffer_frames,
        ram_mb: b.cache.total_ram_mb(),
        ram_budget_mb: 1024.0,
        audio_device,
        midi_device: b.midi.connected_name.clone(),
        midi_connected,
        midi_activity,
        held_notes_lo: (lo & 0xFFFF_FFFF) as u32,
        held_notes_hi: (lo >> 32) as u32,
        held_notes_2: (hi & 0xFFFF_FFFF) as u32,
        held_notes_3: (hi >> 32) as u32,
        sustain_event,
        program_change,
        mod_wheel: if mod_bits != u32::MAX {
            Some(f32::from_bits(mod_bits))
        } else {
            None
        },
        pitch_bend: if pb_bits != u32::MAX {
            Some(f32::from_bits(pb_bits))
        } else {
            None
        },
        cc_events,
        loading: !loading_ids.is_empty(),
        loaded_banks: loaded_ids.len(),
        total_banks: b.cache.entries.len(),
        recording: b.recorder.is_some(),
    })
}

#[tauri::command]
fn sg_list_devices(backend: State<'_, Mutex<AppBackend>>) -> Result<DeviceListDto, String> {
    let b = backend.lock().map_err(|e| e.to_string())?;
    let audio_devices = list_output_devices();
    let current_audio_device = b.audio.device_name.clone();
    let midi_ports = MidiManager::list_ports();
    Ok(DeviceListDto {
        audio_devices,
        current_audio_device,
        buffer_frames: b.buffer_frames,
        midi_ports,
        current_midi_port: b.midi.connected_name.clone(),
    })
}

fn sanitize_buffer_frames(buffer_frames: u32) -> u32 {
    sanitize_host_buffer_frames(buffer_frames)
}

#[tauri::command]
fn sg_set_audio_device(
    device: Option<String>,
    buffer_frames: u32,
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<DeviceListDto, String> {
    let safe_buffer_frames = sanitize_buffer_frames(buffer_frames);
    let old_telemetry = eng.handle().telemetry.snapshot();
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    let snapshot = EngineSnapshot::capture(&b, Some(old_telemetry.media_pos_frames as usize));
    let (new_handle, new_sr) = b.audio.restart(device, safe_buffer_frames)?;
    let actual_name = b.audio.device_name.clone();
    b.sample_rate = new_sr;
    b.buffer_frames = safe_buffer_frames;
    b.settings.selected_output = Some(actual_name.clone());
    b.settings.buffer_frames = safe_buffer_frames;
    b.settings.save();

    // S-4: Revoke disk-read media grants across audio output device switches
    revoke_all_media_files();

    // Swap fast lock-free handle
    {
        let mut w = eng.handle.write().map_err(|e| e.to_string())?;
        *w = new_handle.clone();
    }

    // Re-attach MIDI input + restore full EngineSnapshot (patch, FX, master gain, drone,
    // scale-lock/transpose, arp, looper, media deck, one-shot banks, and active WAV recorder)
    let midi_pref = b.settings.selected_midi.clone();
    b.midi
        .reconnect_with_engine(midi_pref.as_deref(), new_handle.clone());
    let patch_state = snapshot
        .patch_payload
        .as_ref()
        .map(|payload| b.build_patch_from_payload(payload));
    snapshot.restore(
        &new_handle,
        patch_state,
        b.recorder.as_ref().map(|(s, _)| s),
        Some(&b.cache),
    );

    Ok(DeviceListDto {
        audio_devices: list_output_devices(),
        current_audio_device: actual_name,
        buffer_frames: safe_buffer_frames,
        midi_ports: MidiManager::list_ports(),
        current_midi_port: b.midi.connected_name.clone(),
    })
}

#[tauri::command]
fn sg_set_midi_device(
    port: Option<String>,
    _eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
) -> Result<String, String> {
    let mut b = backend.lock().map_err(|e| e.to_string())?;
    let pref = port.as_deref().filter(|s| !s.is_empty());
    b.midi.reconnect(pref);
    b.settings.selected_midi = if b.midi.is_connected() {
        Some(b.midi.connected_name.clone())
    } else {
        pref.map(|s| s.to_string())
    };
    b.settings.save();
    Ok(b.midi.connected_name.clone())
}

#[tauri::command]
async fn sg_recorder_toggle(
    eng: State<'_, EngineState>,
    backend: State<'_, Mutex<AppBackend>>,
    licensing: State<'_, licensing::DesktopLicensing>,
) -> Result<Option<String>, String> {
    let is_recording = {
        let b = backend.lock().map_err(|e| e.to_string())?;
        b.recorder.is_some()
    };

    if is_recording {
        eng.handle().stop_recorder();
        let finished_path = {
            let mut b = backend.lock().map_err(|e| e.to_string())?;
            b.recorder.take().map(|(session, path)| {
                session.stop();
                path.to_string_lossy().to_string()
            })
        };
        return Ok(finished_path);
    }

    licensing.require_feature(sg::FEATURE_WAV_RECORDER)?;

    let path = tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("Save Lossless Master WAV Recording")
            .set_file_name("SoundGig_Session.wav")
            .add_filter("WAV Audio (16-bit Stereo)", &["wav"])
            .save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(save_path) = path else {
        return Ok(None);
    };

    let mut b = backend.lock().map_err(|e| e.to_string())?;
    let (session, tx, active) = WavRecordingSession::start(&save_path, b.sample_rate)?;
    eng.handle().start_recorder(tx, active);
    b.recorder = Some((session, save_path.clone()));
    Ok(Some(save_path.to_string_lossy().to_string()))
}

// ---------------------------------------------------------------------------
// Preserved Media Player & Vault Commands (Per-File Scoped Grants + Size Cap)
// ---------------------------------------------------------------------------

const MAX_MEDIA_READ_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB per file cap
const MAX_MEDIA_GRANT_ENTRIES: usize = 2048;

#[derive(Default)]
struct MediaGrantRegistry {
    /// Canonical normalized path key -> original canonical path granted by picker
    grants: HashMap<PathBuf, PathBuf>,
    /// Normalized raw path -> canonical key (allows revocation even after delete/rename)
    raw_to_key: HashMap<PathBuf, PathBuf>,
}

fn allowed_media_files() -> &'static Mutex<MediaGrantRegistry> {
    static FILES: OnceLock<Mutex<MediaGrantRegistry>> = OnceLock::new();
    FILES.get_or_init(|| Mutex::new(MediaGrantRegistry::default()))
}

fn normalize_path_key(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
    #[cfg(windows)]
    {
        PathBuf::from(stripped.replace('/', "\\").to_lowercase())
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(stripped)
    }
}

fn canonical_key(path: &Path) -> Option<(PathBuf, PathBuf)> {
    // Reject symlinks directly at the leaf so a symlink cannot masquerade as a regular picked file
    let sym_meta = std::fs::symlink_metadata(path).ok()?;
    if sym_meta.file_type().is_symlink() {
        return None;
    }
    let canon = std::fs::canonicalize(path).ok()?;
    let key = normalize_path_key(&canon);
    Some((key, canon))
}

fn grant_media_file(path: &Path) -> bool {
    let Some((key, canon)) = canonical_key(path) else {
        return false;
    };
    let raw_key = normalize_path_key(path);
    if let Ok(mut reg) = allowed_media_files().lock() {
        if reg.grants.len() >= MAX_MEDIA_GRANT_ENTRIES {
            reg.grants.clear();
            reg.raw_to_key.clear();
        }
        reg.grants.insert(key.clone(), canon);
        reg.raw_to_key.insert(raw_key, key);
        true
    } else {
        false
    }
}

fn revoke_media_file(path: &Path) -> bool {
    let raw_key = normalize_path_key(path);
    let canon_key = std::fs::canonicalize(path)
        .ok()
        .map(|p| normalize_path_key(&p));
    let Ok(mut reg) = allowed_media_files().lock() else {
        return false;
    };
    let mut removed = false;
    if let Some(mapped_key) = reg.raw_to_key.remove(&raw_key) {
        removed |= reg.grants.remove(&mapped_key).is_some();
    }
    if let Some(ck) = canon_key {
        removed |= reg.grants.remove(&ck).is_some();
        reg.raw_to_key.retain(|_, v| v != &ck);
    }
    removed
}

fn revoke_all_media_files() -> usize {
    let Ok(mut reg) = allowed_media_files().lock() else {
        return 0;
    };
    let count = reg.grants.len();
    reg.grants.clear();
    reg.raw_to_key.clear();
    count
}

fn resolve_granted_media_file(path: &Path) -> Option<PathBuf> {
    let Some((key, canon)) = canonical_key(path) else {
        // File disappeared, was renamed, or became a symlink — revoke any stale grant immediately
        revoke_media_file(path);
        return None;
    };
    let Ok(reg) = allowed_media_files().lock() else {
        return None;
    };
    match reg.grants.get(&key) {
        Some(granted_canon) if normalize_path_key(granted_canon) == normalize_path_key(&canon) => {
            Some(granted_canon.clone())
        }
        _ => None,
    }
}

#[tauri::command]
fn revoke_media(path: String) -> bool {
    revoke_media_file(Path::new(&path))
}

#[tauri::command]
fn revoke_all_media() -> usize {
    revoke_all_media_files()
}

#[tauri::command]
async fn pick_media(
    licensing: State<'_, licensing::DesktopLicensing>,
) -> Result<Vec<String>, String> {
    licensing.require_feature(sg::FEATURE_MEDIA_PLAYER)?;
    tauri::async_runtime::spawn_blocking(|| {
        let files = rfd::FileDialog::new()
            .set_title("Add media to playlist")
            .add_filter(
                "Audio & Video",
                &[
                    "mp3", "mp4", "m4a", "aac", "wav", "ogg", "oga", "flac", "opus", "webm",
                    "aiff", "wma", "mov", "m4v", "mp2",
                ],
            )
            .add_filter("All files", &["*"])
            .pick_files();
        match files {
            Some(f) => {
                let paths: Vec<PathBuf> = f.into_iter().collect();
                for p in &paths {
                    grant_media_file(p);
                }
                Ok(paths
                    .into_iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect())
            }
            None => Ok(Vec::new()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

const MEDIA_EXTENSIONS: &[&str] = &[
    "mp3", "mp2", "wav", "aif", "aiff", "flac", "ogg", "oga", "opus", "m4a", "aac", "mp4", "m4v",
    "mov", "webm", "wma",
];

fn is_safe_media_path(path: &str) -> bool {
    if path.is_empty() || path.len() > 4096 {
        return false;
    }
    if path.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return false;
    }
    if path.starts_with(r"\\?\") || path.starts_with(r"\\.\") {
        return false;
    }
    if path.split(['/', '\\']).any(|seg| seg == "..") {
        return false;
    }
    match Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
    {
        Some(ext) => MEDIA_EXTENSIONS.contains(&ext.as_str()),
        None => false,
    }
}

fn read_granted_media_bytes(path: &str) -> Result<Vec<u8>, String> {
    if !is_safe_media_path(path) {
        return Err("read_media rejected: unsupported media path".into());
    }
    let p = Path::new(path);
    match std::fs::symlink_metadata(p) {
        Ok(sym) if sym.file_type().is_symlink() => {
            revoke_media_file(p);
            return Err("read_media rejected: symlink targets are not permitted".into());
        }
        Err(_) => {
            revoke_media_file(p);
            return Err("read_media rejected: file not found or grant revoked".into());
        }
        Ok(_) => {}
    }
    let granted_canon = resolve_granted_media_file(p).ok_or_else(|| {
        "read_media rejected: file not explicitly selected via picker".to_string()
    })?;
    let file = std::fs::File::open(&granted_canon).map_err(|e| format!("{e}"))?;
    let meta = file.metadata().map_err(|e| format!("{e}"))?;
    if !meta.is_file() {
        return Err("read_media rejected: target is not a regular file".into());
    }
    if meta.len() > MAX_MEDIA_READ_BYTES {
        return Err(format!(
            "read_media rejected: file exceeds {} MiB limit",
            MAX_MEDIA_READ_BYTES / (1024 * 1024)
        ));
    }
    let mut bytes = Vec::with_capacity(meta.len().min(MAX_MEDIA_READ_BYTES) as usize);
    let mut limited = std::io::Read::take(file, MAX_MEDIA_READ_BYTES + 1);
    std::io::Read::read_to_end(&mut limited, &mut bytes).map_err(|e| format!("{e}"))?;
    if bytes.len() as u64 > MAX_MEDIA_READ_BYTES {
        return Err(format!(
            "read_media rejected: file exceeds {} MiB limit",
            MAX_MEDIA_READ_BYTES / (1024 * 1024)
        ));
    }
    Ok(bytes)
}

fn locate_user_banks_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let trimmed = appdata.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed)
                    .join("SoundGig Studio")
                    .join("user_banks");
            }
        }
    }
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("soundgig").join("user_banks");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(".local")
                .join("share")
                .join("soundgig")
                .join("user_banks");
        }
    }
    PathBuf::from("user_banks")
}

static GRANTED_USER_SOUND_PATHS: OnceLock<Mutex<std::collections::HashSet<PathBuf>>> =
    OnceLock::new();

fn granted_user_sounds() -> &'static Mutex<std::collections::HashSet<PathBuf>> {
    GRANTED_USER_SOUND_PATHS.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

#[tauri::command]
fn sg_list_user_banks(
    backend: State<'_, Mutex<AppBackend>>,
) -> Vec<soundgig_host::sf2_import::UserBankInfo> {
    let Ok(user_dir) = backend.lock().map(|b| b.user_banks_dir.clone()) else {
        log::warn!("sg_list_user_banks: backend mutex poisoned");
        return Vec::new();
    };
    soundgig_host::sf2_import::list_user_sgig_banks(&user_dir)
}

#[tauri::command]
async fn sg_pick_user_sound(
    licensing: State<'_, licensing::DesktopLicensing>,
) -> Result<serde_json::Value, String> {
    licensing.require_feature(sg::FEATURE_CUSTOM_BANK_IMPORT)?;
    tauri::async_runtime::spawn_blocking(|| {
        let picked = rfd::FileDialog::new()
            .set_title("Import SoundFont (.sf2) or WAV Sample (.wav)")
            .add_filter("SoundFonts & WAV", &["sf2", "wav"])
            .pick_file();
        let Some(path) = picked else {
            return Ok(serde_json::json!({ "ok": false, "cancelled": true }));
        };
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext != "sf2" && ext != "wav" {
            return Ok(serde_json::json!({
                "ok": false,
                "error": "Please select a .sf2 SoundFont or .wav audio file."
            }));
        }
        let canon = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("User Sound")
            .to_string();
        if let Ok(mut set) = granted_user_sounds().lock() {
            set.insert(canon.clone());
        }
        let mut resp = serde_json::json!({
            "ok": true,
            "kind": ext,
            "path": canon.to_string_lossy().to_string(),
            "name": name,
        });
        if ext == "wav" {
            let within_limit = std::fs::metadata(&canon)
                .map(|m| {
                    m.is_file() && m.len() <= soundgig_host::sf2_import::MAX_IMPORT_BYTES as u64
                })
                .unwrap_or(false);
            if within_limit {
                if let Ok(bytes) = std::fs::read(&canon) {
                    if let Some(root) = soundgig_host::sf2_import::wav_unity_note(&bytes) {
                        resp["rootNote"] = serde_json::json!(root);
                    }
                }
            }
        }
        if ext == "sf2" {
            let meta = match std::fs::metadata(&canon) {
                Ok(m)
                    if m.is_file()
                        && m.len() <= soundgig_host::sf2_import::MAX_IMPORT_BYTES as u64 =>
                {
                    m
                }
                _ => {
                    return Ok(serde_json::json!({
                        "ok": false,
                        "error": "file_too_large_or_invalid"
                    }));
                }
            };
            let _ = meta;
            let bytes = std::fs::read(&canon).map_err(|e| e.to_string())?;
            let presets = soundgig_host::sf2_import::list_sf2_presets(&bytes)?;
            resp["presets"] = serde_json::to_value(presets).map_err(|e| e.to_string())?;
        }
        Ok(resp)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn sg_import_user_sound(
    path: String,
    kind: String,
    bank: Option<u16>,
    program: Option<u16>,
    root_note: Option<u8>,
    name: Option<String>,
    backend: State<'_, Mutex<AppBackend>>,
    licensing: State<'_, licensing::DesktopLicensing>,
) -> serde_json::Value {
    if let Err(msg) = licensing.require_feature(sg::FEATURE_CUSTOM_BANK_IMPORT) {
        return serde_json::json!({ "ok": false, "error": msg });
    }
    let Ok(canon) = std::fs::canonicalize(Path::new(&path)) else {
        return serde_json::json!({ "ok": false, "error": "invalid_source_path" });
    };
    let allowed = granted_user_sounds()
        .lock()
        .map(|s| s.contains(&canon))
        .unwrap_or(false);
    if !allowed {
        return serde_json::json!({ "ok": false, "error": "file_not_selected_via_picker" });
    }
    let meta = match std::fs::metadata(&canon) {
        Ok(m) if m.is_file() && m.len() <= soundgig_host::sf2_import::MAX_IMPORT_BYTES as u64 => m,
        _ => return serde_json::json!({ "ok": false, "error": "file_too_large_or_invalid" }),
    };
    let _ = meta;
    let bytes = match std::fs::read(&canon) {
        Ok(b) => b,
        Err(e) => return serde_json::json!({ "ok": false, "error": e.to_string() }),
    };
    let user_dir = match backend.lock() {
        Ok(b) => b.user_banks_dir.clone(),
        Err(e) => return serde_json::json!({ "ok": false, "error": e.to_string() }),
    };
    let display_name = name.unwrap_or_default();
    let res = match kind.to_ascii_lowercase().as_str() {
        "sf2" => soundgig_host::sf2_import::import_sf2_preset_to_sgig(
            &bytes,
            bank.unwrap_or(0),
            program.unwrap_or(0),
            &display_name,
            &user_dir,
        ),
        "wav" => soundgig_host::sf2_import::import_wav_bytes_to_sgig(
            &bytes,
            &display_name,
            root_note.unwrap_or(60),
            &user_dir,
        ),
        _ => Err("Unsupported import kind (expected sf2 or wav)".into()),
    };
    match res {
        Ok((id, clean_name, sgig_path)) => {
            if let Ok(mut b) = backend.lock() {
                let _ = b.cache.register_sgig_file(&sgig_path, Some(&clean_name));
            }
            serde_json::json!({ "ok": true, "id": id, "name": clean_name })
        }
        Err(err) => serde_json::json!({ "ok": false, "error": err }),
    }
}

#[tauri::command]
fn sg_delete_user_bank(id: String, backend: State<'_, Mutex<AppBackend>>) -> serde_json::Value {
    let mut b = match backend.lock() {
        Ok(g) => g,
        Err(e) => return serde_json::json!({ "ok": false, "error": e.to_string() }),
    };
    let dir = b.user_banks_dir.clone();
    match b.cache.remove_user_bank(&dir, &id) {
        Ok(deleted) => serde_json::json!({ "ok": deleted }),
        Err(err) => serde_json::json!({ "ok": false, "error": err }),
    }
}

#[tauri::command]
fn read_media(
    path: String,
    licensing: State<'_, licensing::DesktopLicensing>,
) -> Result<Response, String> {
    licensing.require_feature(sg::FEATURE_MEDIA_PLAYER)?;
    read_granted_media_bytes(&path).map(Response::new)
}

// ---------------------------------------------------------------------------
// Application Bootstrap
// ---------------------------------------------------------------------------

fn main() {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .try_init();

    let settings = AppSettings::load();
    let banks_dir = locate_banks_dir();
    let user_banks_dir = locate_user_banks_dir();
    let _ = std::fs::create_dir_all(&user_banks_dir);
    log::info!("SoundGig Studio banks dir: {}", banks_dir.display());
    log::info!(
        "SoundGig Studio user banks dir: {}",
        user_banks_dir.display()
    );
    let mut cache = BankCache::scan(&banks_dir);
    cache.scan_extra_dir(&user_banks_dir);
    let triton = TritonDatabase::load_embedded();

    // Pre-warm flagship Concert Grand, FM Piano, and Warm Pad in background threads immediately
    // so first keypress has < 1ms response and zero disk latency.
    for warm_id in [
        "sf_acoustic_grand_piano",
        "abletunes_fm_piano",
        "sf_roland_sc55_warm_pad",
        "sf_electric_piano_1",
    ] {
        cache.request_load(warm_id);
    }

    let (audio, handle, sample_rate) =
        AudioHostClient::spawn(settings.selected_output.clone(), settings.buffer_frames);

    let midi = MidiManager::connect(settings.selected_midi.as_deref(), handle.clone());
    let buffer_frames = settings.buffer_frames;
    let initial_master_gain = 0.92;
    let fx = FxConfig {
        master_gain: clamp_master_gain(initial_master_gain),
        ..FxConfig::default()
    };
    handle.set_fx(fx);

    let engine_state = EngineState {
        handle: RwLock::new(handle),
    };

    let backend_state = Mutex::new(AppBackend {
        audio,
        midi,
        cache,
        user_banks_dir,
        triton,
        settings,
        fx,
        master_gain: initial_master_gain,
        drone_state: DroneSnapshot::default(),
        perf_state: PerformanceSnapshot::default(),
        arp_state: ArpConfig::default(),
        cue_routing_state: CueRoutingSnapshot::default(),
        looper_state: LooperSnapshot::default(),
        media_state: MediaDeckSnapshot::default(),
        last_patch: None,
        current_bank: None,
        one_shot_banks: Vec::new(),
        last_cache_version: 0,
        last_patch_seq: 0,
        last_fx_seq: 0,
        recorder: None,
        sample_rate,
        buffer_frames,
        last_midi_scan: Instant::now(),
    });

    let licensing_state =
        licensing::DesktopLicensing::new().expect("initialize native licensing vault");

    tauri::Builder::default()
        .setup(|app| {
            // Safety fallback: ensure the main window always becomes visible even if JS fails early.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1200));
                if let Some(win) = handle.get_webview_window("main") {
                    if !win.is_visible().unwrap_or(true) {
                        show_and_maximize(&win);
                    }
                }
            });
            Ok(())
        })
        .manage(engine_state)
        .manage(backend_state)
        .manage(licensing_state)
        .manage(local_sync::LocalSyncServer::default())
        .invoke_handler(tauri::generate_handler![
            sg_sync_server_start,
            sg_sync_server_stop,
            sg_sync_server_status,
            sg_sync_server_set_backup,
            sg_sync_server_take_pending,
            sg_sync_peer_pair,
            sg_sync_peer_fetch,
            sg_sync_peer_send,
            sg_ai_chat_completion,
            sg_show_window,
            sg_note_on,
            sg_note_off,
            sg_sustain,
            sg_sostenuto,
            sg_soft_pedal,
            sg_pitch_bend,
            sg_mod_wheel,
            sg_expression,
            sg_filter_cutoff,
            sg_panic,
            sg_play_bank_note,
            sg_stop_bank_note,
            sg_stop_one_shots,
            sg_sync_patch,
            sg_sync_fx,
            sg_set_master_volume,
            sg_set_drone,
            sg_set_performance,
            sg_set_arp,
            sg_set_cue_routing,
            sg_telemetry,
            sg_list_devices,
            sg_set_audio_device,
            sg_set_midi_device,
            sg_recorder_toggle,
            sg_list_user_banks,
            sg_pick_user_sound,
            sg_import_user_sound,
            sg_delete_user_bank,
            pick_media,
            read_media,
            revoke_media,
            revoke_all_media,
            licensing::get_machine_code,
            licensing::get_entitlement,
            licensing::has_feature,
            licensing::import_license_code,
            licensing::import_license_file,
            licensing::clear_license,
            licensing::load_persistent_trial_vault,
            licensing::save_persistent_trial_vault,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SoundGig Studio");
}

#[cfg(test)]
mod security_tests {
    use super::*;

    #[test]
    fn buffer_frames_whitelist_rejects_unbounded_values() {
        use soundgig_core::MAX_SUPPORTED_FRAMES;
        const { assert!(1024 <= MAX_SUPPORTED_FRAMES) };
        assert_eq!(sanitize_buffer_frames(0), 0);
        assert_eq!(sanitize_buffer_frames(128), 128);
        assert_eq!(sanitize_buffer_frames(256), 256);
        assert_eq!(sanitize_buffer_frames(512), 512);
        assert_eq!(sanitize_buffer_frames(1024), 1024);
        assert_eq!(sanitize_buffer_frames(MAX_SUPPORTED_FRAMES), 0);
        assert_eq!(sanitize_buffer_frames(MAX_SUPPORTED_FRAMES + 1), 0);
        assert_eq!(sanitize_buffer_frames(u32::MAX), 0);
        assert_eq!(sanitize_buffer_frames(99999), 0);
        assert_eq!(sanitize_buffer_frames(64), 0);
    }

    #[test]
    fn media_path_validation_rejects_traversal_and_non_media() {
        assert!(is_safe_media_path("C:/music/track.mp3"));
        assert!(is_safe_media_path("/tmp/backing.flac"));
        assert!(!is_safe_media_path(""));
        assert!(!is_safe_media_path("C:/music/../secret.mp3"));
        assert!(!is_safe_media_path("C:/music/bad\0name.mp3"));
        assert!(!is_safe_media_path("C:/windows/system32/cmd.exe"));
        assert!(!is_safe_media_path("C:/soundgig/.env"));
    }

    #[test]
    fn media_grant_is_strictly_per_file_not_directory() {
        let dir = std::env::temp_dir().join(format!("soundgig_media_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let picked = dir.join("picked.mp3");
        let sibling = dir.join("sibling.mp3");
        std::fs::write(&picked, b"ID3picked").unwrap();
        std::fs::write(&sibling, b"ID3sibling").unwrap();

        assert!(grant_media_file(&picked));

        // Explicitly picked file succeeds
        let bytes = read_granted_media_bytes(&picked.to_string_lossy()).unwrap();
        assert_eq!(bytes, b"ID3picked");

        // Unpicked sibling in the exact same directory MUST be rejected
        let err = read_granted_media_bytes(&sibling.to_string_lossy()).unwrap_err();
        assert!(err.contains("not explicitly selected"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn media_grant_revokes_on_delete_rename_device_switch_and_symlink_escape() {
        let dir =
            std::env::temp_dir().join(format!("soundgig_media_revoke_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let track_a = dir.join("track_a.mp3");
        let track_b = dir.join("track_b.mp3");
        let renamed = dir.join("track_a_renamed.mp3");
        std::fs::write(&track_a, b"ID3trackA").unwrap();
        std::fs::write(&track_b, b"ID3trackB").unwrap();

        // 1. Grant and read succeeds
        assert!(grant_media_file(&track_a));
        assert_eq!(
            read_granted_media_bytes(&track_a.to_string_lossy()).unwrap(),
            b"ID3trackA"
        );

        // 2. Rename revokes access for both old path and new unpicked name
        std::fs::rename(&track_a, &renamed).unwrap();
        assert!(read_granted_media_bytes(&track_a.to_string_lossy()).is_err());
        assert!(read_granted_media_bytes(&renamed.to_string_lossy()).is_err());

        // 3. Re-creating a file at the old path must STILL be rejected because the grant was revoked
        std::fs::write(&track_a, b"ID3impostor").unwrap();
        assert!(
            read_granted_media_bytes(&track_a.to_string_lossy()).is_err(),
            "Recreated file at previously revoked path must require fresh picker grant"
        );

        // 4. Explicit single-file revocation & device/bank-switch revoke_all_media_files()
        assert!(grant_media_file(&track_a));
        assert!(grant_media_file(&track_b));
        assert!(revoke_media_file(&track_a));
        assert!(read_granted_media_bytes(&track_a.to_string_lossy()).is_err());
        assert_eq!(
            read_granted_media_bytes(&track_b.to_string_lossy()).unwrap(),
            b"ID3trackB"
        );
        assert!(revoke_all_media_files() >= 1);
        assert!(read_granted_media_bytes(&track_b.to_string_lossy()).is_err());

        // 5. Traversal & Windows device-namespace escape attempts must be rejected
        assert!(!is_safe_media_path(r"\\?\C:\music\track.mp3"));
        assert!(!is_safe_media_path(r"\\.\C:\music\track.mp3"));
        let traversal = format!("{}/../{}", dir.display(), "track_b.mp3");
        assert!(read_granted_media_bytes(&traversal).is_err());

        // 6. Symlink target rejection (tested whenever OS allows symlink creation)
        let link_path = dir.join("escape_link.mp3");
        #[cfg(unix)]
        let symlink_res = std::os::unix::fs::symlink(&track_b, &link_path);
        #[cfg(windows)]
        let symlink_res = std::os::windows::fs::symlink_file(&track_b, &link_path);
        if symlink_res.is_ok() {
            assert!(
                !grant_media_file(&link_path),
                "Symlink file must never be granted"
            );
            let sym_err = read_granted_media_bytes(&link_path.to_string_lossy()).unwrap_err();
            assert!(
                sym_err.contains("symlink"),
                "Expected symlink rejection, got: {sym_err}"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn device_switch_preserves_patch_fx_and_wav_recording_across_handle_swap() {
        let wav_path = std::env::temp_dir().join(format!(
            "soundgig_dev_switch_rec_{}.wav",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&wav_path);

        let (mut eng1, h1) = Engine::new(48000.0);
        let (session, tx1, active1) = WavRecordingSession::start(&wav_path, 48000).unwrap();
        h1.start_recorder(tx1, active1);

        let patch = PatchState {
            name: "DeviceSwitchTest".into(),
            layers: vec![LayerConfig {
                name: "Saw".into(),
                enabled: true,
                mute: false,
                solo: false,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Saw)),
                key_low: 0,
                key_high: 127,
                vel_low: 1,
                vel_high: 127,
                transpose: 0,
                volume: 0.9,
                pan: 0.0,
                sustain_enabled: true,
                expression_enabled: true,
                mod_wheel_enabled: true,
                fx_bypass: false,
                fx_send: 1.0,
                cutoff_hz: 8000.0,
                hpf_hz: 0.0,
                eq_low_db: 0.0,
                eq_mid_db: 0.0,
                eq_high_db: 0.0,
                attack_s: 0.002,
                release_s: 0.2,
            }],
            fx: FxConfig::default(),
        };
        h1.swap_patch(patch.clone());
        h1.note_on(60, 110);
        let mut buf1 = vec![0.0_f32; 512 * 2];
        eng1.render(&mut buf1);
        assert!(
            buf1.iter().any(|s| s.abs() > 0.001),
            "Engine 1 should render audible samples before device switch"
        );

        // Simulate audio device switch creating a fresh Engine + EngineHandle and restoring via EngineSnapshot
        let media_pcm = Arc::new(vec![0.2_f32; 256 * 2]);
        let snapshot_before = EngineSnapshot {
            patch_payload: Some(SyncPatchPayload {
                name: "DeviceSwitchTest".into(),
                layers: vec![SyncLayerPayload {
                    name: "Saw".into(),
                    inst: None,
                    va_prog_id: None,
                    va_spec: Some(VaSpecPayload {
                        osc1: Some("sawtooth".into()),
                        osc2: Some("sawtooth".into()),
                        r1: Some(1.0),
                        r2: Some(1.005),
                        gain1: Some(0.5),
                        gain2: Some(0.35),
                        gain3: Some(0.0),
                        cutoff: Some(8000.0),
                        q: Some(1.2),
                        attack: Some(0.002),
                        decay: Some(0.35),
                        sustain: Some(0.7),
                        release: Some(0.2),
                        glide: Some(0.0),
                    }),
                    enabled: true,
                    mute: false,
                    solo: false,
                    gain: 0.9,
                    pan: 0.0,
                    oct: 0,
                    key_low: 0,
                    key_high: 127,
                    vel_low: 1,
                    vel_high: 127,
                    sustain_enabled: true,
                    expression_enabled: true,
                    mod_wheel_enabled: true,
                    fx_bypass: false,
                    fx_send: 1.0,
                    cutoff_hz: 8000.0,
                    hpf_hz: 0.0,
                    eq_low_db: 0.0,
                    eq_mid_db: 0.0,
                    eq_high_db: 0.0,
                    attack_s: 0.002,
                    release_s: 0.2,
                }],
            }),
            current_bank: Some("sf_acoustic_grand_piano".into()),
            one_shot_banks: vec!["sf_alto_sax".into(), "sf_tr808_kit".into()],
            fx: FxConfig {
                reverb_mix: 0.35,
                chorus_mix: 0.25,
                master_gain: 0.88,
                ..FxConfig::default()
            },
            master_gain: 0.88,
            drone: DroneSnapshot {
                enabled: true,
                root_note: 48,
                volume: 0.4,
                brightness_hz: 1200.0,
                profile: 0,
            },
            performance: PerformanceSnapshot {
                scale: ScaleType::Dorian,
                scale_root: 2,
                vel_curve: VelocityCurve::Soft,
                transpose: 2,
            },
            arp: ArpConfig {
                enabled: false,
                latch: true,
                bpm: 128.0,
                octaves: 2,
                ..ArpConfig::default()
            },
            cue_routing: CueRoutingSnapshot {
                split_mono_cue: true,
                click_enabled: false,
                click_bpm: 128.0,
                click_gain: 0.6,
            },
            looper: LooperSnapshot { volume: 0.75 },
            media: MediaDeckSnapshot {
                pcm: Some(Arc::clone(&media_pcm)),
                channels: 2,
                sample_rate: 48_000,
                pos_frame: 32,
                playing: true,
                looping: true,
                volume: 0.7,
            },
            recorder_active: true,
        };

        // Rebuild PatchState from snapshot_before.patch_payload via the production builder path
        let empty_banks_dir =
            std::env::temp_dir().join(format!("soundgig_dev_switch_banks_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&empty_banks_dir);
        let cache = BankCache::scan(&empty_banks_dir);
        let triton = TritonDatabase::load_embedded();
        let (rebuilt_patch, _primary) = build_patch_from_parts(
            snapshot_before.patch_payload.as_ref().unwrap(),
            &cache,
            &triton,
            snapshot_before.fx,
            snapshot_before.master_gain,
        );
        let _ = std::fs::remove_dir_all(&empty_banks_dir);
        assert_eq!(rebuilt_patch.name, "DeviceSwitchTest");
        assert_eq!(rebuilt_patch.layers.len(), 1);
        assert!(matches!(rebuilt_patch.layers[0].source, LayerSource::Va(_)));
        assert!((rebuilt_patch.fx.reverb_mix - 0.35).abs() < 1e-6);
        assert!((rebuilt_patch.fx.master_gain - 0.88).abs() < 1e-6);

        let (mut eng2, h2) = Engine::new(48000.0);
        snapshot_before.restore(&h2, Some(rebuilt_patch), Some(&session), None);

        // Trigger a note on the new engine without manually re-attaching patch, media, or recorder
        h2.note_on(67, 110);
        let mut buf2 = vec![0.0_f32; 512 * 2];
        eng2.render(&mut buf2);
        assert!(
            buf2.iter().any(|s| s.abs() > 0.001),
            "Engine 2 should render audible samples immediately after EngineSnapshot::restore"
        );
        assert!(
            buf2.iter().all(|s| s.is_finite()),
            "Engine 2 output must remain finite after restore"
        );
        let snap2 = h2.telemetry.snapshot();
        assert!(
            snap2.media_playing,
            "Media deck playing state must survive device switch"
        );
        assert_eq!(snap2.media_total_frames, 256);

        // Deterministic stop: zero std::thread::sleep() needed because reattach_tap() was acknowledged
        h2.stop_recorder();
        session.stop();

        let bytes = std::fs::read(&wav_path).expect("WAV file must exist after device switch");
        let _ = std::fs::remove_file(&wav_path);
        assert!(bytes.len() > 44, "WAV file must contain PCM audio payload");
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        // Expected 1024 stereo frames * 4 bytes/frame = 4096 bytes of PCM (+ 44-byte header)
        let data_size = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]);
        assert_eq!(
            data_size, 4096,
            "WAV must preserve exact PCM audio from both engines across handle swap (got {data_size} bytes)"
        );
    }

    #[test]
    fn tauri_ipc_sanitizes_non_finite_floats_and_fx_config() {
        let mut fx = FxConfig {
            drive_amount: f32::NAN,
            tremolo_depth: f32::INFINITY,
            tremolo_hz: f32::NEG_INFINITY,
            chorus_mix: 99.0,
            delay_mix: -5.0,
            delay_ms: f32::NAN,
            delay_feedback: f32::INFINITY,
            reverb_mix: f32::NAN,
            reverb_decay: f32::NEG_INFINITY,
            shimmer_mix: f32::INFINITY,
            stereo_width: f32::NAN,
            master_gain: f32::INFINITY,
            eq_low_db: f32::NAN,
            eq_mid_db: f32::INFINITY,
            eq_high_db: f32::NEG_INFINITY,
            phaser_mix: f32::NAN,
            rotary_speed: f32::INFINITY,
            autopan_depth: f32::NAN,
            autopan_hz: f32::INFINITY,
            tape_sat: f32::NAN,
            lofi_amount: f32::INFINITY,
            comp_amount: f32::NAN,
            formant_mix: f32::NEG_INFINITY,
            ..FxConfig::default()
        };
        sanitize_fx(&mut fx);
        for v in [
            fx.drive_amount,
            fx.tremolo_depth,
            fx.tremolo_hz,
            fx.chorus_mix,
            fx.delay_mix,
            fx.delay_ms,
            fx.delay_feedback,
            fx.reverb_mix,
            fx.reverb_decay,
            fx.shimmer_mix,
            fx.stereo_width,
            fx.master_gain,
            fx.eq_low_db,
            fx.eq_mid_db,
            fx.eq_high_db,
            fx.phaser_mix,
            fx.rotary_speed,
            fx.autopan_depth,
            fx.autopan_hz,
            fx.tape_sat,
            fx.lofi_amount,
            fx.comp_amount,
            fx.formant_mix,
        ] {
            assert!(v.is_finite(), "sanitize_fx left non-finite value: {v}");
        }
        assert!((fx.master_gain - 2.85056).abs() < 1e-5);

        let va = va_from_spec(&VaSpecPayload {
            osc1: Some("sawtooth".into()),
            osc2: Some("square".into()),
            r1: Some(f32::NAN),
            r2: Some(f32::INFINITY),
            gain1: Some(f32::NEG_INFINITY),
            gain2: Some(f32::NAN),
            gain3: Some(f32::INFINITY),
            cutoff: Some(f32::NAN),
            q: Some(f32::INFINITY),
            attack: Some(f32::NAN),
            decay: Some(f32::NEG_INFINITY),
            sustain: Some(f32::NAN),
            release: Some(f32::INFINITY),
            glide: Some(f32::NAN),
        });
        for v in [
            va.r1,
            va.r2,
            va.gain1,
            va.gain2,
            va.gain3,
            va.cutoff_hz,
            va.q,
            va.attack_s,
            va.decay_s,
            va.sustain,
            va.release_s,
            va.glide_s,
        ] {
            assert!(v.is_finite(), "va_from_spec left non-finite value: {v}");
        }
    }

    #[test]
    fn custom_or_user_bank_id_matches_user_slugs_and_custom() {
        assert!(is_custom_or_user_bank_id("user_my_piano"));
        assert!(is_custom_or_user_bank_id("USER_TEST"));
        assert!(is_custom_or_user_bank_id("custom_ep"));
        assert!(is_custom_or_user_bank_id("  My_Custom_Bank  "));
        assert!(!is_custom_or_user_bank_id("acoustic_grand_piano"));
        assert!(!is_custom_or_user_bank_id("triton_piano"));
    }

    #[test]
    fn read_granted_media_bytes_reads_canonical_grant_and_rejects_ungranted_or_deleted() {
        let dir =
            std::env::temp_dir().join(format!("soundgig_media_read_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp media dir");
        let granted = dir.join("granted.wav");
        let ungranted = dir.join("ungranted.wav");
        let payload = b"RIFFtestwavpayload";
        std::fs::write(&granted, payload).expect("write granted wav");
        std::fs::write(&ungranted, payload).expect("write ungranted wav");

        let ungranted_str = ungranted.to_string_lossy().to_string();
        assert!(read_granted_media_bytes(&ungranted_str).is_err());

        assert!(grant_media_file(&granted));
        let granted_str = granted.to_string_lossy().to_string();
        let read_back =
            read_granted_media_bytes(&granted_str).expect("granted media file must read");
        assert_eq!(read_back, payload);

        std::fs::remove_file(&granted).expect("delete granted wav");
        assert!(read_granted_media_bytes(&granted_str).is_err());
        assert!(resolve_granted_media_file(&granted).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn workspace_tests_ban_thread_sleep_assertions() {
        let workspace_crates = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("crates dir");
        let mut violations = Vec::new();
        let mut stack = vec![workspace_crates.to_path_buf()];
        while let Some(dir) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    if p.file_name().and_then(|s| s.to_str()) != Some("target") {
                        stack.push(p);
                    }
                    continue;
                }
                if p.extension().and_then(|s| s.to_str()) != Some("rs") {
                    continue;
                }
                let Ok(src) = std::fs::read_to_string(&p) else {
                    continue;
                };
                let is_integration_test = p
                    .components()
                    .any(|c| c.as_os_str().to_str() == Some("tests"));
                let mut in_cfg_test = is_integration_test;
                for (idx, line) in src.lines().enumerate() {
                    if line.contains("#[cfg(test)]") {
                        in_cfg_test = true;
                    }
                    let trimmed = line.trim();
                    if in_cfg_test
                        && !trimmed.starts_with("//")
                        && !trimmed.starts_with('"')
                        && (trimmed.contains("thread::sleep") || trimmed.contains("::sleep("))
                        && !line.contains("TIMING_HARNESS_ALLOW_SLEEP")
                        && !trimmed.starts_with("&&")
                    {
                        violations.push(format!("{}:{}: {}", p.display(), idx + 1, trimmed));
                    }
                }
            }
        }
        assert!(
            violations.is_empty(),
            "Found banned thread sleep call(s) in Rust tests (T-6):\n{}",
            violations.join("\n")
        );
    }

    #[test]
    fn layer_has_split_bounds_allows_full_midi_range_with_vel_low_1() {
        let base_layer = SyncLayerPayload {
            name: "Piano".into(),
            inst: Some("acoustic_grand_piano".into()),
            va_prog_id: None,
            va_spec: None,
            enabled: true,
            mute: false,
            solo: false,
            gain: 0.95,
            pan: 0.0,
            oct: 0,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            sustain_enabled: true,
            expression_enabled: true,
            mod_wheel_enabled: true,
            fx_bypass: false,
            fx_send: 1.0,
            cutoff_hz: 18000.0,
            hpf_hz: 0.0,
            eq_low_db: 0.0,
            eq_mid_db: 0.0,
            eq_high_db: 0.0,
            attack_s: 0.004,
            release_s: 0.32,
        };
        assert!(!layer_has_split_bounds(&base_layer));
        assert!(!layer_has_split_bounds(&SyncLayerPayload {
            vel_low: 0,
            ..base_layer.clone()
        }));
        assert!(layer_has_split_bounds(&SyncLayerPayload {
            vel_low: 2,
            ..base_layer.clone()
        }));
        assert!(layer_has_split_bounds(&SyncLayerPayload {
            vel_high: 120,
            ..base_layer.clone()
        }));
        assert!(layer_has_split_bounds(&SyncLayerPayload {
            key_low: 1,
            ..base_layer.clone()
        }));
        assert!(layer_has_split_bounds(&SyncLayerPayload {
            key_high: 126,
            ..base_layer
        }));
    }

    #[test]
    fn is_monotonic_seq_accepts_legacy_and_increasing_rejects_stale_or_duplicate() {
        let mut last = 0u64;
        assert!(is_monotonic_seq(None, &mut last));
        assert!(is_monotonic_seq(Some(0), &mut last));
        assert_eq!(last, 0);

        assert!(is_monotonic_seq(Some(5), &mut last));
        assert_eq!(last, 5);
        assert!(!is_monotonic_seq(Some(5), &mut last));
        assert!(!is_monotonic_seq(Some(4), &mut last));
        assert_eq!(last, 5);

        assert!(is_monotonic_seq(Some(6), &mut last));
        assert_eq!(last, 6);
        assert!(is_monotonic_seq(None, &mut last));
        assert_eq!(last, 6);
    }
}

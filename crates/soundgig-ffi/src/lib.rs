//! C-ABI FFI bridge for `soundgig-core` (used by Android Oboe/AAudio & JNI).
//! Shares full `triton_db` program/combi/VA/bank resolution with Windows SoundGig Studio.
#![allow(clippy::missing_safety_doc)]

use serde::Deserialize;
use soundgig_core::recorder::WavRecordingSession;
use soundgig_core::{
    finite_clamp, load_sgig_file, sanitize_fx, ArpConfig, ArpDivision, ArpPattern, Engine,
    EngineHandle, FxConfig, LayerConfig, LayerSource, LoadedBank, PatchState, ScaleType,
    VaPatchConfig, VaWaveform, VelocityCurve, MAX_LAYERS, MAX_MASTER_GAIN, MAX_SAMPLE_RATE,
    MAX_SUPPORTED_FRAMES as CORE_MAX_SUPPORTED_FRAMES, MIN_SAMPLE_RATE,
};
use soundgig_host::licensing as sg;
use soundgig_host::sf2_import;
use soundgig_host::triton_db::{
    build_va_config, instrument_trim_gain, resolve_bank_id, TritonDatabase,
};
use std::collections::{HashMap, HashSet};
use std::os::raw::c_char;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

struct RenderGuard<'a>(&'a AtomicBool);
impl Drop for RenderGuard<'_> {
    #[inline]
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct CachedBank {
    bank: Arc<LoadedBank>,
    bytes: usize,
    last_used: u64,
}

pub struct SgEngine {
    /// Owned exclusively by the single Oboe audio render callback thread; wrapped in `UnsafeCell`
    /// so `soundgig_engine_render` never creates `&mut SgEngine` aliasing concurrent JNI `&SgEngine` calls.
    engine: std::cell::UnsafeCell<Engine>,
    in_render: AtomicBool,
    destroying: AtomicBool,
    handle: EngineHandle,
    cache: Mutex<HashMap<String, CachedBank>>,
    available_banks: Mutex<Vec<String>>,
    user_banks_dir: Mutex<Option<std::path::PathBuf>>,
    deferred_drops: Mutex<Vec<Arc<LoadedBank>>>,
    triton: TritonDatabase,
    fx: Mutex<FxConfig>,
    master_gain: Mutex<f32>,
    tick: Mutex<u64>,
    ram_bytes: AtomicUsize,
    max_ram_bytes: usize,
    sample_rate: u32,
    recorder: Mutex<Option<WavRecordingSession>>,
}

#[derive(Deserialize)]
struct FfiLayerSpec {
    name: String,
    enabled: bool,
    mute: bool,
    solo: bool,
    bank_id: Option<String>,
    va_waveform: Option<u8>,
    key_low: u8,
    key_high: u8,
    transpose: i8,
    volume: f32,
    pan: f32,
    sustain_enabled: bool,
    #[serde(default = "d_true")]
    expression_enabled: bool,
    #[serde(default = "d_true")]
    mod_wheel_enabled: bool,
    #[serde(default)]
    fx_bypass: bool,
    #[serde(default = "d_one")]
    fx_send: f32,
    cutoff_hz: f32,
    #[serde(default)]
    hpf_hz: f32,
    #[serde(default)]
    eq_low_db: f32,
    #[serde(default)]
    eq_mid_db: f32,
    #[serde(default)]
    eq_high_db: f32,
    attack_s: f32,
    release_s: f32,
}

#[derive(Deserialize)]
struct FfiPatchSpec {
    name: String,
    layers: Vec<FfiLayerSpec>,
    fx: FxConfig,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StudioVaSpec {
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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StudioLayerPayload {
    name: String,
    inst: Option<String>,
    va_prog_id: Option<String>,
    va_spec: Option<StudioVaSpec>,
    #[serde(default = "d_true")]
    enabled: bool,
    #[serde(default)]
    mute: bool,
    #[serde(default)]
    solo: bool,
    #[serde(default = "d_gain")]
    gain: f32,
    #[serde(default)]
    pan: f32,
    #[serde(default)]
    oct: i8,
    #[serde(default)]
    key_low: u8,
    #[serde(default = "d_127")]
    key_high: u8,
    #[serde(default = "d_1")]
    vel_low: u8,
    #[serde(default = "d_127")]
    vel_high: u8,
    #[serde(default = "d_true")]
    sustain_enabled: bool,
    #[serde(default = "d_true")]
    expression_enabled: bool,
    #[serde(default = "d_true")]
    mod_wheel_enabled: bool,
    #[serde(default)]
    fx_bypass: bool,
    #[serde(default = "d_one")]
    fx_send: f32,
    #[serde(default = "d_cutoff")]
    cutoff_hz: f32,
    #[serde(default)]
    hpf_hz: f32,
    #[serde(default)]
    eq_low_db: f32,
    #[serde(default)]
    eq_mid_db: f32,
    #[serde(default)]
    eq_high_db: f32,
    #[serde(default = "d_attack")]
    attack_s: f32,
    #[serde(default = "d_release")]
    release_s: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StudioPatchPayload {
    name: String,
    layers: Vec<StudioLayerPayload>,
}

fn d_true() -> bool {
    true
}
fn d_one() -> f32 {
    1.0
}
fn d_gain() -> f32 {
    0.85
}
fn d_1() -> u8 {
    1
}
fn d_127() -> u8 {
    127
}
fn d_cutoff() -> f32 {
    18000.0
}
fn d_attack() -> f32 {
    0.004
}
fn d_release() -> f32 {
    0.32
}

fn parse_wave(s: Option<&str>) -> VaWaveform {
    match s.unwrap_or("sawtooth").to_ascii_lowercase().as_str() {
        "square" => VaWaveform::Square,
        "triangle" => VaWaveform::Triangle,
        "sine" => VaWaveform::Sine,
        _ => VaWaveform::Saw,
    }
}

/// Single shared render frame ceiling across FFI, Tauri desktop, and Android Oboe.
pub const MAX_SUPPORTED_FRAMES: u32 = CORE_MAX_SUPPORTED_FRAMES;
/// Hard ceiling on JSON/CSV payloads accepted across the C ABI boundary.
const MAX_FFI_JSON_BYTES: usize = 512 * 1024;
/// Machine Code display strings are `SG-` + 32 hex digits grouped into four blocks.
const MAX_MACHINE_CODE_BYTES: usize = 64;
/// Entitlement snapshots are small; this cap keeps JNI buffers bounded.
const MAX_ENTITLEMENT_JSON_BYTES: usize = 16 * 1024;

#[inline]
fn cstr_bounded<'a>(ptr: *const c_char, max_bytes: usize) -> Option<&'a str> {
    if ptr.is_null() || max_bytes == 0 {
        return None;
    }
    // Scan at most `max_bytes`; do not rely on an unbounded CStr::from_ptr read.
    let mut len = 0usize;
    while len < max_bytes {
        let byte = unsafe { *ptr.add(len) };
        if byte == 0 {
            let bytes = unsafe { std::slice::from_raw_parts(ptr as *const u8, len) };
            return std::str::from_utf8(bytes).ok();
        }
        len += 1;
    }
    None
}

/// Copies `bytes` plus a NUL terminator into a caller-owned buffer. A too-small
/// buffer yields `0` and leaves no partial string behind.
fn write_bounded_c_string(bytes: &[u8], out_buf: *mut u8, out_cap: usize) -> usize {
    if out_buf.is_null() || out_cap == 0 || bytes.len() + 1 > out_cap {
        return 0;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, bytes.len());
        *out_buf.add(bytes.len()) = 0;
    }
    bytes.len()
}

fn va_from_spec(spec: &StudioVaSpec) -> VaPatchConfig {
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

/// Returns the shared maximum stereo frame count supported by `soundgig_engine_render`.
#[no_mangle]
pub extern "C" fn soundgig_max_supported_frames() -> u32 {
    MAX_SUPPORTED_FRAMES
}

#[no_mangle]
pub extern "C" fn soundgig_engine_create(sample_rate: f32) -> *mut SgEngine {
    let safe_sr = finite_clamp(
        sample_rate,
        MIN_SAMPLE_RATE as f32,
        MAX_SAMPLE_RATE as f32,
        48_000.0,
    );
    let (engine, handle) = Engine::new(safe_sr);
    let initial_fx = FxConfig {
        master_gain: 2.85056,
        ..FxConfig::default()
    };
    handle.set_fx(initial_fx);
    let boxed = Box::new(SgEngine {
        engine: std::cell::UnsafeCell::new(engine),
        handle,
        cache: Mutex::new(HashMap::new()),
        available_banks: Mutex::new(Vec::new()),
        user_banks_dir: Mutex::new(None),
        deferred_drops: Mutex::new(Vec::new()),
        triton: TritonDatabase::load_embedded(),
        fx: Mutex::new(initial_fx),
        master_gain: Mutex::new(2.85056),
        tick: Mutex::new(1),
        ram_bytes: AtomicUsize::new(0),
        max_ram_bytes: 512 * 1024 * 1024, // 512 MB lossless i16 cache (= 1 GB f32 equivalent, MIUI LMK safe)
        sample_rate: safe_sr.round() as u32,
        recorder: Mutex::new(None),
        in_render: AtomicBool::new(false),
        destroying: AtomicBool::new(false),
    });
    Box::into_raw(boxed)
}

#[inline]
fn quiesce_engine_for_destroy(sg: &SgEngine) {
    // Full SeqCst Dekker handshake: guarantees StoreLoad ordering against soundgig_engine_render
    // so destroy never frees SgEngine while an in-flight render callback is executing.
    sg.destroying.store(true, Ordering::SeqCst);
    while sg.in_render.load(Ordering::SeqCst) {
        std::hint::spin_loop();
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_engine_destroy(ptr: *mut SgEngine) {
    if !ptr.is_null() {
        // Atomic swap guards against accidental double-destroy UB.
        if (*ptr).destroying.swap(true, Ordering::SeqCst) {
            return;
        }
        quiesce_engine_for_destroy(&*ptr);
        if let Ok(mut guard) = (*ptr).recorder.lock() {
            if let Some(session) = guard.take() {
                (*ptr).handle.stop_recorder();
                session.stop();
            }
        }
        drop(Box::from_raw(ptr));
    }
}

/// Called directly from Oboe's real-time `onAudioReady` thread. Zero locks/allocs.
///
/// Rejects/ignores `frames == 0` or `frames > MAX_SUPPORTED_FRAMES` without touching caller memory
/// so an oversized or bogus frame count can never write out-of-bounds. For any valid
/// `1..=MAX_SUPPORTED_FRAMES`, the entire `frames * 2` output buffer is either rendered or zeroed.
#[no_mangle]
pub unsafe extern "C" fn soundgig_engine_render(
    ptr: *mut SgEngine,
    out_interleaved: *mut f32,
    frames: u32,
) {
    if out_interleaved.is_null() || frames == 0 || frames > MAX_SUPPORTED_FRAMES {
        return;
    }
    let slice = std::slice::from_raw_parts_mut(out_interleaved, frames as usize * 2);
    if ptr.is_null() {
        slice.fill(0.0);
        return;
    }
    let sg = &*ptr;
    if sg.destroying.load(Ordering::SeqCst) {
        slice.fill(0.0);
        return;
    }
    sg.in_render.store(true, Ordering::SeqCst);
    let _guard = RenderGuard(&sg.in_render);
    // Second SeqCst load completes Dekker's mutual exclusion against soundgig_engine_destroy.
    if sg.destroying.load(Ordering::SeqCst) {
        slice.fill(0.0);
        return;
    }
    (*sg.engine.get()).render(slice);
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_note_on(ptr: *mut SgEngine, note: u8, velocity: u8) {
    if !ptr.is_null() {
        (*ptr).handle.note_on(note.min(127), velocity.min(127));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_note_off(ptr: *mut SgEngine, note: u8) {
    if !ptr.is_null() {
        (*ptr).handle.note_off(note.min(127));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_sustain(ptr: *mut SgEngine, down: bool) {
    if !ptr.is_null() {
        (*ptr).handle.sustain(down);
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_sostenuto(ptr: *mut SgEngine, down: bool) {
    if !ptr.is_null() {
        (*ptr).handle.sostenuto(down);
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_soft_pedal(ptr: *mut SgEngine, down: bool) {
    if !ptr.is_null() {
        (*ptr).handle.soft_pedal(down);
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_mod_wheel(ptr: *mut SgEngine, amount: f32) {
    if !ptr.is_null() {
        (*ptr).handle.mod_wheel(finite_clamp(amount, 0.0, 1.0, 0.0));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_expression(ptr: *mut SgEngine, amount: f32) {
    if !ptr.is_null() {
        (*ptr)
            .handle
            .expression(finite_clamp(amount, 0.0, 1.0, 1.0));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_filter_cutoff_scale(
    ptr: *mut SgEngine,
    scale: f32,
    resonance: f32,
) {
    if !ptr.is_null() {
        (*ptr)
            .handle
            .filter_cutoff_scale(finite_clamp(scale, 0.05, 4.0, 1.0));
        (*ptr).handle.filter_resonance(resonance);
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_pitch_bend(ptr: *mut SgEngine, semitones: f32) {
    if !ptr.is_null() {
        (*ptr)
            .handle
            .pitch_bend(finite_clamp(semitones, -24.0, 24.0, 0.0));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_panic(ptr: *mut SgEngine) {
    if !ptr.is_null() {
        (*ptr).handle.panic();
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_master_volume(ptr: *mut SgEngine, gain: f32) {
    if ptr.is_null() {
        return;
    }
    let sg = &*ptr;
    let g = finite_clamp(gain, 0.0, MAX_MASTER_GAIN, 2.85056);
    if let Ok(mut mg) = sg.master_gain.lock() {
        *mg = g;
    }
    if let Ok(mut fx) = sg.fx.lock() {
        fx.master_gain = g;
        sg.handle.set_fx(*fx);
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_fx(
    ptr: *mut SgEngine,
    drive_amount: f32,
    tremolo_depth: f32,
    tremolo_hz: f32,
    chorus_mix: f32,
    delay_mix: f32,
    delay_ms: f32,
    delay_feedback: f32,
    reverb_mix: f32,
    reverb_decay: f32,
    stereo_width: f32,
    master_gain: f32,
) {
    if ptr.is_null() {
        return;
    }
    let mut cfg = FxConfig {
        drive_amount,
        tremolo_depth,
        tremolo_hz,
        chorus_mix,
        delay_mix,
        delay_ms,
        delay_feedback,
        reverb_mix,
        reverb_decay,
        shimmer_mix: 0.0,
        stereo_width,
        master_gain,
        ..FxConfig::default()
    };
    sanitize_fx(&mut cfg);
    let sg = &*ptr;
    // Lock order invariant: master_gain -> fx (held across handle.set_fx so ordering matches RT ring).
    if let Ok(mut mg) = sg.master_gain.lock() {
        *mg = cfg.master_gain;
        if let Ok(mut fx) = sg.fx.lock() {
            *fx = cfg;
            sg.handle.set_fx(cfg);
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_fx_json(ptr: *mut SgEngine, fx_json: *const c_char) -> bool {
    if ptr.is_null() {
        return false;
    }
    let Some(json_str) = cstr_bounded(fx_json, MAX_FFI_JSON_BYTES) else {
        return false;
    };
    let Ok(mut cfg) = serde_json::from_str::<FxConfig>(json_str) else {
        return false;
    };
    let sg = &*ptr;
    // Lock order invariant: master_gain -> fx (held across handle.set_fx so ordering matches RT ring).
    if let Ok(mg) = sg.master_gain.lock() {
        cfg.master_gain = *mg;
        sanitize_fx(&mut cfg);
        if let Ok(mut fx) = sg.fx.lock() {
            *fx = cfg;
            sg.handle.set_fx(cfg);
        }
    }
    true
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_drone(
    ptr: *mut SgEngine,
    enabled: bool,
    root_note: u8,
    volume: f32,
    brightness_hz: f32,
) {
    if !ptr.is_null() {
        (*ptr).handle.set_drone(
            enabled,
            root_note.min(127),
            finite_clamp(volume, 0.0, 1.5, 0.45),
            finite_clamp(brightness_hz, 120.0, 18000.0, 950.0),
        );
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_drone_profile(ptr: *mut SgEngine, profile: u8) {
    if !ptr.is_null() {
        (*ptr).handle.set_drone_profile(profile.min(11));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_speaker_relief(ptr: *mut SgEngine, enabled: bool) {
    if !ptr.is_null() {
        (*ptr).handle.set_speaker_relief(enabled);
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_performance(
    ptr: *mut SgEngine,
    scale_idx: u8,
    scale_root: u8,
    vel_curve_idx: u8,
) {
    if ptr.is_null() {
        return;
    }
    let scale = ScaleType::ALL
        .get(scale_idx as usize)
        .copied()
        .unwrap_or(ScaleType::Chromatic);
    let vel_curve = VelocityCurve::ALL
        .get(vel_curve_idx as usize)
        .copied()
        .unwrap_or(VelocityCurve::Linear);
    (*ptr)
        .handle
        .set_performance(scale, scale_root % 12, vel_curve);
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_arp(
    ptr: *mut SgEngine,
    enabled: bool,
    latch: bool,
    pattern_idx: u8,
    division_idx: u8,
    bpm: f32,
    octaves: u8,
    gate: f32,
    swing: f32,
) {
    if ptr.is_null() {
        return;
    }
    let pattern = ArpPattern::ALL
        .get(pattern_idx as usize)
        .copied()
        .unwrap_or(ArpPattern::Up);
    let division = ArpDivision::ALL
        .get(division_idx as usize)
        .copied()
        .unwrap_or(ArpDivision::Eighth);
    (*ptr).handle.set_arp(ArpConfig {
        enabled,
        latch,
        pattern,
        division,
        bpm: finite_clamp(bpm, 30.0, 300.0, 120.0),
        octaves: octaves.clamp(1, 4),
        gate: finite_clamp(gate, 0.1, 1.0, 0.75),
        swing: finite_clamp(swing, 0.0, 0.75, 0.0),
    });
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_set_cue_routing(
    ptr: *mut SgEngine,
    split_mono_cue: bool,
    click_enabled: bool,
    click_bpm: f32,
    click_gain: f32,
) {
    if ptr.is_null() {
        return;
    }
    (*ptr).handle.set_cue_routing(
        split_mono_cue,
        click_enabled,
        finite_clamp(click_bpm, 40.0, 240.0, 120.0),
        finite_clamp(click_gain, 0.0, 1.0, 0.5),
    );
}

fn get_available_bank_ids(sg: &SgEngine, dir_path: &Path) -> Vec<String> {
    if let Ok(list) = sg.available_banks.lock() {
        if !list.is_empty() {
            return list.clone();
        }
    }
    let mut ids = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir_path) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) == Some("sgig") {
                if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
                    ids.push(stem.to_string());
                }
            }
        }
    }
    ids
}

/// Register the full list of available `.sgig` bank IDs (newline or comma separated) once at boot
/// so patch switches never call `read_dir` and lazy on-demand asset extraction can resolve any bank.
#[no_mangle]
pub unsafe extern "C" fn soundgig_register_available_banks(ptr: *mut SgEngine, csv: *const c_char) {
    if ptr.is_null() {
        return;
    }
    let Some(s) = cstr_bounded(csv, MAX_FFI_JSON_BYTES) else {
        return;
    };
    let mut ids: Vec<String> = s
        .split([',', '\n'])
        .map(|x| x.trim().trim_end_matches(".sgig").to_string())
        .filter(|x| !x.is_empty())
        .collect();
    if let Ok(mut list) = (*ptr).available_banks.lock() {
        // Preserve already-registered user_* bank IDs so mid-session pack downloads
        // never drop imported User Banks.
        for existing in list.iter() {
            if existing.starts_with("user_") && !ids.iter().any(|id| id == existing) {
                ids.push(existing.clone());
            }
        }
        *list = ids;
    }
}

/// Resolve all `.sgig` bank IDs required by a Studio patch payload into `out_buf` (comma-separated).
/// Returns number of bytes written (excluding NUL).
#[no_mangle]
pub unsafe extern "C" fn soundgig_resolve_patch_banks(
    ptr: *mut SgEngine,
    payload_json: *const c_char,
    out_buf: *mut u8,
    out_cap: usize,
) -> usize {
    if ptr.is_null() || out_buf.is_null() || out_cap == 0 {
        return 0;
    }
    let sg = &*ptr;
    let Some(json_str) = cstr_bounded(payload_json, MAX_FFI_JSON_BYTES) else {
        return 0;
    };
    let Ok(payload) = serde_json::from_str::<StudioPatchPayload>(json_str) else {
        return 0;
    };
    let available = sg
        .available_banks
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for lp in payload.layers.iter().take(8) {
        let va_id_opt = lp
            .va_prog_id
            .as_deref()
            .or_else(|| lp.inst.as_deref().and_then(|s| s.strip_prefix("va:")));
        if va_id_opt.is_none() && lp.va_spec.is_none() {
            if let Some(inst) = lp.inst.as_deref() {
                if let Some(bid) = resolve_bank_id(inst, available.iter().map(|s| s.as_str())) {
                    if seen.insert(bid.clone()) {
                        found.push(bid);
                    }
                }
            }
        }
    }
    let joined = found.join(",");
    let bytes = joined.as_bytes();
    let n = bytes.len().min(out_cap.saturating_sub(1));
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, n);
    *out_buf.add(n) = 0;
    n
}

/// Resolve a single instrument/SFX/drum alias to its `.sgig` bank ID into `out_buf`.
#[no_mangle]
pub unsafe extern "C" fn soundgig_resolve_bank_for_inst(
    ptr: *mut SgEngine,
    inst: *const c_char,
    out_buf: *mut u8,
    out_cap: usize,
) -> usize {
    if ptr.is_null() || out_buf.is_null() || out_cap == 0 {
        return 0;
    }
    let sg = &*ptr;
    let Some(inst_str) = cstr_bounded(inst, 4096) else {
        return 0;
    };
    let available = sg
        .available_banks
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let Some(bid) = resolve_bank_id(inst_str, available.iter().map(|s| s.as_str())) else {
        return 0;
    };
    let bytes = bid.as_bytes();
    let n = bytes.len().min(out_cap.saturating_sub(1));
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, n);
    *out_buf.add(n) = 0;
    n
}

/// Sync full SoundGig Studio UI patch payload (matches Windows Tauri `sg_sync_patch`).
#[no_mangle]
pub unsafe extern "C" fn soundgig_sync_studio_patch(
    ptr: *mut SgEngine,
    payload_json: *const c_char,
    banks_dir: *const c_char,
) -> bool {
    if ptr.is_null() {
        return false;
    }
    let sg = &*ptr;
    // Safely free any banks evicted on a previous swap here on the IO thread (never on the RT audio thread!)
    if let Ok(mut drops) = sg.deferred_drops.lock() {
        drops.clear();
    }
    let Some(json_str) = cstr_bounded(payload_json, MAX_FFI_JSON_BYTES) else {
        return false;
    };
    let Some(dir_str) = cstr_bounded(banks_dir, 4096) else {
        return false;
    };
    let Ok(payload) = serde_json::from_str::<StudioPatchPayload>(json_str) else {
        return false;
    };

    let dir_path = Path::new(dir_str);
    let available = get_available_bank_ids(sg, dir_path);

    let mut active_ids = HashSet::new();
    let mut resolved_ids: Vec<Option<String>> = Vec::with_capacity(payload.layers.len());
    for lp in payload.layers.iter().take(8) {
        let va_id_opt = lp
            .va_prog_id
            .as_deref()
            .or_else(|| lp.inst.as_deref().and_then(|s| s.strip_prefix("va:")));
        if va_id_opt.is_none() && lp.va_spec.is_none() {
            if let Some(inst) = lp.inst.as_deref() {
                if let Some(bid) = resolve_bank_id(inst, available.iter().map(|s| s.as_str())) {
                    active_ids.insert(bid.clone());
                    resolved_ids.push(Some(bid));
                    continue;
                }
            }
        }
        resolved_ids.push(None);
    }

    let mut all_banks_loaded = true;
    let mut layers = Vec::with_capacity(payload.layers.len().min(MAX_LAYERS));
    for (idx, lp) in payload.layers.iter().take(MAX_LAYERS).enumerate() {
        let mut source = LayerSource::None;
        let mut trim = 1.0_f32;
        let mut cutoff = finite_clamp(lp.cutoff_hz, 120.0, 20_000.0, 18_000.0);
        let mut attack = finite_clamp(lp.attack_s, 0.001, 4.0, 0.004);
        let mut release = finite_clamp(lp.release_s, 0.02, 6.0, 0.32);

        let va_id_opt = lp
            .va_prog_id
            .as_deref()
            .or_else(|| lp.inst.as_deref().and_then(|s| s.strip_prefix("va:")));

        if let Some(va_id) = va_id_opt {
            if let Some(prog) = sg
                .triton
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

        if matches!(source, LayerSource::None) {
            if let Some(ref bank_id) = resolved_ids[idx] {
                trim = instrument_trim_gain(bank_id);
                if let Some(loaded) = load_or_cache_bank(sg, bank_id, dir_path, &active_ids) {
                    source = LayerSource::Bank(loaded);
                } else {
                    all_banks_loaded = false;
                }
            } else if lp.enabled && lp.inst.as_deref().is_some_and(|inst| !inst.is_empty()) {
                all_banks_loaded = false;
            }
        }

        let key_low = lp.key_low.min(127);
        let key_high = lp.key_high.min(127).max(key_low);
        let vel_low = lp.vel_low.clamp(1, 127);
        let vel_high = lp.vel_high.clamp(1, 127).max(vel_low);
        layers.push(LayerConfig {
            name: lp.name.clone(),
            enabled: lp.enabled,
            mute: lp.mute,
            solo: lp.solo,
            source,
            key_low,
            key_high,
            vel_low,
            vel_high,
            transpose: lp.oct.clamp(-4, 4).saturating_mul(12),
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

    // Keep the previous live sound when any requested bank is unresolved. Do not
    // swap a partially silent patch and rely on the caller to notice afterward.
    if !all_banks_loaded {
        return false;
    }

    let mut fx = sg.fx.lock().map(|g| *g).unwrap_or_default();
    if let Ok(mg) = sg.master_gain.lock() {
        fx.master_gain = *mg;
    }
    sanitize_fx(&mut fx);
    sg.handle.swap_patch_preserve_fx(PatchState {
        name: payload.name,
        layers,
        fx,
    });
    all_banks_loaded
}

/// Trigger one-shot SFX / Sax / Drum / Percussion `.sgig` bank note (with auto-release safety).
#[no_mangle]
pub unsafe extern "C" fn soundgig_play_bank_note(
    ptr: *mut SgEngine,
    inst: *const c_char,
    note: u8,
    velocity: u8,
    gain: f32,
    banks_dir: *const c_char,
) -> bool {
    if ptr.is_null() {
        return false;
    }
    let sg = &*ptr;
    let Some(inst_str) = cstr_bounded(inst, 4096) else {
        return false;
    };
    let Some(dir_str) = cstr_bounded(banks_dir, 4096) else {
        return false;
    };
    let dir_path = Path::new(dir_str);
    let available = get_available_bank_ids(sg, dir_path);
    let Some(bank_id) = resolve_bank_id(inst_str, available.iter().map(|s| s.as_str())) else {
        return false;
    };
    let mut keep = HashSet::new();
    keep.insert(bank_id.clone());
    let Some(bank) = load_or_cache_bank(sg, &bank_id, dir_path, &keep) else {
        return false;
    };
    let eff_gain = finite_clamp(
        gain * instrument_trim_gain(&bank_id),
        0.05,
        MAX_MASTER_GAIN,
        0.85,
    );
    sg.handle
        .trigger_one_shot(bank, note.min(127), velocity.clamp(1, 127), eff_gain);
    true
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_stop_bank_note(ptr: *mut SgEngine, note: u8) {
    if !ptr.is_null() {
        (*ptr).handle.release_one_shot(note.min(127));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_stop_one_shots(ptr: *mut SgEngine) {
    if !ptr.is_null() {
        (*ptr).handle.stop_all_one_shots();
    }
}

/// Legacy direct patch swap (kept for backward compatibility).
#[no_mangle]
pub unsafe extern "C" fn soundgig_swap_patch_json(
    ptr: *mut SgEngine,
    patch_json: *const c_char,
    banks_dir: *const c_char,
) -> bool {
    if ptr.is_null() {
        return false;
    }
    let sg = &*ptr;
    let Some(json_str) = cstr_bounded(patch_json, MAX_FFI_JSON_BYTES) else {
        return false;
    };
    let Some(dir_str) = cstr_bounded(banks_dir, 4096) else {
        return false;
    };
    let Ok(spec) = serde_json::from_str::<FfiPatchSpec>(json_str) else {
        return false;
    };

    let dir_path = Path::new(dir_str);
    let active_ids: HashSet<String> = spec
        .layers
        .iter()
        .take(MAX_LAYERS)
        .filter_map(|l| l.bank_id.clone())
        .collect();

    let mut core_layers = Vec::with_capacity(spec.layers.len().min(MAX_LAYERS));
    for l in spec.layers.into_iter().take(MAX_LAYERS) {
        let source = if let Some(ref bank_id) = l.bank_id {
            if let Some(bank) = load_or_cache_bank(sg, bank_id, dir_path, &active_ids) {
                LayerSource::Bank(bank)
            } else {
                LayerSource::None
            }
        } else if let Some(wf_idx) = l.va_waveform {
            let wf = match wf_idx {
                1 => VaWaveform::Square,
                2 => VaWaveform::Triangle,
                3 => VaWaveform::Sine,
                _ => VaWaveform::Saw,
            };
            LayerSource::Va(VaPatchConfig::from_waveform(wf))
        } else {
            LayerSource::None
        };

        core_layers.push(LayerConfig {
            name: l.name,
            enabled: l.enabled,
            mute: l.mute,
            solo: l.solo,
            source,
            key_low: l.key_low.min(127),
            key_high: l.key_high.min(127),
            vel_low: 1,
            vel_high: 127,
            transpose: l.transpose.clamp(-48, 48),
            volume: finite_clamp(l.volume, 0.0, 2.0, 1.0),
            pan: finite_clamp(l.pan, -1.0, 1.0, 0.0),
            sustain_enabled: l.sustain_enabled,
            expression_enabled: l.expression_enabled,
            mod_wheel_enabled: l.mod_wheel_enabled,
            fx_bypass: l.fx_bypass,
            fx_send: finite_clamp(l.fx_send, 0.0, 1.0, 1.0),
            cutoff_hz: finite_clamp(l.cutoff_hz, 80.0, 20_000.0, 18_000.0),
            hpf_hz: finite_clamp(l.hpf_hz, 0.0, 2000.0, 0.0),
            eq_low_db: finite_clamp(l.eq_low_db, -12.0, 12.0, 0.0),
            eq_mid_db: finite_clamp(l.eq_mid_db, -12.0, 12.0, 0.0),
            eq_high_db: finite_clamp(l.eq_high_db, -12.0, 12.0, 0.0),
            attack_s: finite_clamp(l.attack_s, 0.0005, 8.0, 0.005),
            release_s: finite_clamp(l.release_s, 0.01, 12.0, 0.35),
        });
    }

    let mut fx = spec.fx;
    sanitize_fx(&mut fx);
    sg.handle.swap_patch(PatchState {
        name: spec.name,
        layers: core_layers,
        fx,
    });
    true
}

fn is_safe_bank_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn load_or_cache_bank(
    sg: &SgEngine,
    bank_id: &str,
    dir_path: &Path,
    active_ids: &HashSet<String>,
) -> Option<Arc<LoadedBank>> {
    if !is_safe_bank_id(bank_id) {
        return None;
    }

    let now = {
        let mut t = sg.tick.lock().ok()?;
        *t += 1;
        *t
    };

    if let Ok(mut map) = sg.cache.lock() {
        if let Some(entry) = map.get_mut(bank_id) {
            entry.last_used = now;
            return Some(Arc::clone(&entry.bank));
        }
    }

    let is_user_bank = bank_id.starts_with("user_");
    let user_file_path = if is_user_bank {
        sg.user_banks_dir
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map(|d| d.join(format!("{bank_id}.sgig")))
            .filter(|p| p.exists())
    } else {
        None
    };
    let file_path = user_file_path
        .clone()
        .unwrap_or_else(|| dir_path.join(format!("{bank_id}.sgig")));
    let loaded = match load_sgig_file(&file_path) {
        Ok(b) => b,
        Err(_) => {
            // Auto-heal only bundled extracted cache files; never delete user-imported banks.
            if user_file_path.is_none() {
                let _ = std::fs::remove_file(&file_path);
            }
            return None;
        }
    };
    let bytes: usize = loaded
        .samples
        .iter()
        .map(|s| s.pcm.len() * std::mem::size_of::<i16>())
        .sum();
    let arc = Arc::new(loaded);

    if let Ok(mut map) = sg.cache.lock() {
        map.insert(
            bank_id.to_string(),
            CachedBank {
                bank: Arc::clone(&arc),
                bytes,
                last_used: now,
            },
        );
        loop {
            let total: usize = map.values().map(|v| v.bytes).sum();
            if total <= sg.max_ram_bytes {
                sg.ram_bytes.store(total, Ordering::Relaxed);
                break;
            }
            let victim = map
                .iter()
                .filter(|(k, _)| !active_ids.contains(*k) && *k != bank_id)
                .min_by_key(|(_, v)| v.last_used)
                .map(|(k, _)| k.clone());
            if let Some(k) = victim {
                if let Some(removed) = map.remove(&k) {
                    if let Ok(mut drops) = sg.deferred_drops.lock() {
                        drops.push(removed.bank);
                    }
                }
            } else {
                sg.ram_bytes.store(total, Ordering::Relaxed);
                break;
            }
        }
    }

    Some(arc)
}

/// Trim oldest cold banks from cache down to `target_bytes` (called on Android `onTrimMemory`/`onStop`
/// so MIUI/Android LMK never kills the system launcher).
#[no_mangle]
pub unsafe extern "C" fn soundgig_register_user_banks_dir(ptr: *mut SgEngine, dir: *const c_char) {
    if ptr.is_null() {
        return;
    }
    let Some(s) = cstr_bounded(dir, 4096) else {
        return;
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return;
    }
    let path = std::path::PathBuf::from(trimmed);
    let _ = std::fs::create_dir_all(&path);
    let sg = &*ptr;
    let user_ids: Vec<String> = sf2_import::list_user_sgig_banks(&path)
        .into_iter()
        .map(|b| b.id)
        .collect();
    if let Ok(mut guard) = sg.user_banks_dir.lock() {
        *guard = Some(path);
    }
    if let Ok(mut list) = sg.available_banks.lock() {
        for id in user_ids {
            if !list.iter().any(|x| x == &id) {
                list.push(id);
            }
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_list_user_banks(
    ptr: *mut SgEngine,
    out_buf: *mut u8,
    out_cap: usize,
) -> usize {
    if ptr.is_null() || out_buf.is_null() || out_cap == 0 {
        return 0;
    }
    let sg = &*ptr;
    let banks = sg
        .user_banks_dir
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .map(|dir| sf2_import::list_user_sgig_banks(&dir))
        .unwrap_or_default();
    let Ok(json) = serde_json::to_string(&banks) else {
        return 0;
    };
    let bytes = json.as_bytes();
    if bytes.len() >= out_cap {
        return 0;
    }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, bytes.len());
    *out_buf.add(bytes.len()) = 0;
    bytes.len()
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_list_sf2_presets(
    path: *const c_char,
    out_buf: *mut u8,
    out_cap: usize,
) -> usize {
    if path.is_null() || out_buf.is_null() || out_cap == 0 {
        return 0;
    }
    let Some(path_str) = cstr_bounded(path, 4096) else {
        return 0;
    };
    let result = std::fs::read(path_str)
        .map_err(|e| e.to_string())
        .and_then(|b| sf2_import::list_sf2_presets(&b));
    let Ok(presets) = result else {
        return 0;
    };
    let Ok(json) = serde_json::to_string(&presets) else {
        return 0;
    };
    let bytes = json.as_bytes();
    if bytes.len() >= out_cap {
        return 0;
    }
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, bytes.len());
    *out_buf.add(bytes.len()) = 0;
    bytes.len()
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_import_user_sound(
    ptr: *mut SgEngine,
    src_path: *const c_char,
    kind: *const c_char,
    bank: u16,
    program: u16,
    root_note: u8,
    name: *const c_char,
    out_buf: *mut u8,
    out_cap: usize,
) -> usize {
    if ptr.is_null() || out_buf.is_null() || out_cap == 0 {
        return 0;
    }
    let write_json = |val: serde_json::Value| -> usize {
        let Ok(s) = serde_json::to_string(&val) else {
            return 0;
        };
        let bytes = s.as_bytes();
        if bytes.len() >= out_cap {
            return 0;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_buf, bytes.len());
        *out_buf.add(bytes.len()) = 0;
        bytes.len()
    };
    let sg = &*ptr;
    let Some(src_str) = cstr_bounded(src_path, 4096) else {
        return write_json(serde_json::json!({"ok": false, "error": "invalid_source_path"}));
    };
    let Some(kind_str) = cstr_bounded(kind, 16) else {
        return write_json(serde_json::json!({"ok": false, "error": "invalid_kind"}));
    };
    let display_name = cstr_bounded(name, 128).unwrap_or("");
    let Some(user_dir) = sg.user_banks_dir.lock().ok().and_then(|g| g.clone()) else {
        return write_json(serde_json::json!({"ok": false, "error": "user_banks_dir_not_set"}));
    };
    let meta = match std::fs::metadata(src_str) {
        Ok(m) if m.is_file() && m.len() <= sf2_import::MAX_IMPORT_BYTES as u64 => m,
        Ok(_) => {
            return write_json(
                serde_json::json!({"ok": false, "error": "file_too_large_or_invalid"}),
            );
        }
        Err(e) => {
            return write_json(serde_json::json!({"ok": false, "error": e.to_string()}));
        }
    };
    let _ = meta;
    let bytes = match std::fs::read(src_str) {
        Ok(b) => b,
        Err(e) => {
            return write_json(serde_json::json!({"ok": false, "error": e.to_string()}));
        }
    };
    let res = match kind_str.to_ascii_lowercase().as_str() {
        "sf2" => {
            sf2_import::import_sf2_preset_to_sgig(&bytes, bank, program, display_name, &user_dir)
        }
        "wav" => sf2_import::import_wav_bytes_to_sgig(&bytes, display_name, root_note, &user_dir),
        _ => Err("Unsupported import kind (expected sf2 or wav)".into()),
    };
    match res {
        Ok((id, clean_name, _path)) => {
            if let Ok(mut list) = sg.available_banks.lock() {
                if !list.iter().any(|x| x == &id) {
                    list.push(id.clone());
                }
            }
            if let Ok(mut map) = sg.cache.lock() {
                if let Some(removed) = map.remove(&id) {
                    if let Ok(mut drops) = sg.deferred_drops.lock() {
                        drops.push(removed.bank);
                    }
                }
            }
            write_json(serde_json::json!({"ok": true, "id": id, "name": clean_name}))
        }
        Err(err) => write_json(serde_json::json!({"ok": false, "error": err})),
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_delete_user_bank(ptr: *mut SgEngine, id: *const c_char) -> bool {
    if ptr.is_null() {
        return false;
    }
    let Some(id_str) = cstr_bounded(id, 128) else {
        return false;
    };
    if !sf2_import::is_valid_user_bank_id(id_str) {
        return false;
    }
    let sg = &*ptr;
    let Some(user_dir) = sg.user_banks_dir.lock().ok().and_then(|g| g.clone()) else {
        return false;
    };
    let deleted = sf2_import::delete_user_sgig_bank(&user_dir, id_str).unwrap_or(false);
    if let Ok(mut list) = sg.available_banks.lock() {
        list.retain(|x| x != id_str);
    }
    if let Ok(mut map) = sg.cache.lock() {
        if let Some(removed) = map.remove(id_str) {
            if let Ok(mut drops) = sg.deferred_drops.lock() {
                drops.push(removed.bank);
            }
        }
    }
    deleted
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_trim_cache(ptr: *mut SgEngine, target_bytes: usize) {
    if ptr.is_null() {
        return;
    }
    let sg = &*ptr;
    let mut to_drop = Vec::new();
    if let Ok(mut map) = sg.cache.lock() {
        loop {
            let total: usize = map.values().map(|v| v.bytes).sum();
            if total <= target_bytes || map.is_empty() {
                sg.ram_bytes.store(total, Ordering::Relaxed);
                break;
            }
            let victim = map
                .iter()
                .min_by_key(|(_, v)| v.last_used)
                .map(|(k, _)| k.clone());
            if let Some(k) = victim {
                if let Some(removed) = map.remove(&k) {
                    to_drop.push(removed.bank);
                }
            } else {
                break;
            }
        }
    }
    if let Ok(mut drops) = sg.deferred_drops.lock() {
        drops.clear();
    }
    drop(to_drop);
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_get_telemetry(
    ptr: *mut SgEngine,
    out_voices: *mut u32,
    out_peak_l: *mut f32,
    out_peak_r: *mut f32,
) {
    if ptr.is_null() {
        return;
    }
    let snap = (*ptr).handle.telemetry.snapshot();
    if !out_voices.is_null() {
        *out_voices = snap.active_voices as u32;
    }
    if !out_peak_l.is_null() {
        *out_peak_l = snap.peak_l;
    }
    if !out_peak_r.is_null() {
        *out_peak_r = snap.peak_r;
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_get_telemetry_ex(
    ptr: *mut SgEngine,
    out_voices: *mut u32,
    out_peak_l: *mut f32,
    out_peak_r: *mut f32,
    out_ram_mb: *mut f32,
    out_loaded_banks: *mut u32,
    out_held_lo: *mut u64,
    out_held_hi: *mut u64,
) {
    if ptr.is_null() {
        return;
    }
    let sg = &*ptr;
    let snap = sg.handle.telemetry.snapshot();
    if !out_voices.is_null() {
        *out_voices = snap.active_voices as u32;
    }
    if !out_peak_l.is_null() {
        *out_peak_l = snap.peak_l;
    }
    if !out_peak_r.is_null() {
        *out_peak_r = snap.peak_r;
    }
    if !out_ram_mb.is_null() {
        *out_ram_mb = sg.ram_bytes.load(Ordering::Relaxed) as f32 / (1024.0 * 1024.0);
    }
    if !out_loaded_banks.is_null() {
        *out_loaded_banks = sg.cache.lock().map(|m| m.len() as u32).unwrap_or(0);
    }
    if !out_held_lo.is_null() {
        *out_held_lo = snap.held_notes_lo;
    }
    if !out_held_hi.is_null() {
        *out_held_hi = snap.held_notes_hi;
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_looper_rec_play(ptr: *mut SgEngine) {
    if !ptr.is_null() {
        (*ptr).handle.looper_rec_play();
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_looper_stop(ptr: *mut SgEngine) {
    if !ptr.is_null() {
        (*ptr).handle.looper_stop();
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_looper_clear(ptr: *mut SgEngine) {
    if !ptr.is_null() {
        (*ptr).handle.looper_clear();
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_looper_volume(ptr: *mut SgEngine, volume: f32) {
    if !ptr.is_null() {
        (*ptr)
            .handle
            .looper_volume(finite_clamp(volume, 0.0, 1.5, 1.0));
    }
}

#[no_mangle]
pub unsafe extern "C" fn soundgig_looper_state(ptr: *mut SgEngine) -> u8 {
    if ptr.is_null() {
        0
    } else {
        (*ptr).handle.telemetry.snapshot().looper_state
    }
}

/// Starts lossless stereo 16-bit WAV recording to `path` on a background writer thread.
/// Audio callback stays lock-free and zero-allocation (pushes to the existing `rtrb` tap).
#[no_mangle]
pub unsafe extern "C" fn soundgig_recorder_start(ptr: *mut SgEngine, path: *const c_char) -> bool {
    if ptr.is_null() || path.is_null() {
        return false;
    }
    let Some(path_str) = cstr_bounded(path, 4096) else {
        return false;
    };
    if path_str.is_empty() {
        return false;
    }
    let sg = &*ptr;
    let Ok(mut guard) = sg.recorder.lock() else {
        return false;
    };
    if let Some(prev) = guard.take() {
        sg.handle.stop_recorder();
        prev.stop();
    }
    match WavRecordingSession::start(Path::new(path_str), sg.sample_rate) {
        Ok((session, tx, active)) => {
            sg.handle.start_recorder(tx, active);
            *guard = Some(session);
            true
        }
        Err(_) => false,
    }
}

/// Stops any active WAV recording session and flushes the WAV header off-thread.
#[no_mangle]
pub unsafe extern "C" fn soundgig_recorder_stop(ptr: *mut SgEngine) -> bool {
    if ptr.is_null() {
        return false;
    }
    let sg = &*ptr;
    let Ok(mut guard) = sg.recorder.lock() else {
        return false;
    };
    if let Some(session) = guard.take() {
        sg.handle.stop_recorder();
        session.stop();
        true
    } else {
        false
    }
}

/// Native Android Machine Code. The caller supplies the stable platform id
/// (`Settings.Secure.ANDROID_ID`); hashing stays inside shared native code.
/// Returns the formatted `SG-XXXXXXXX-...` code, never the raw id.
#[no_mangle]
pub unsafe extern "C" fn soundgig_android_machine_code(
    android_id: *const c_char,
    out_buf: *mut u8,
    out_cap: usize,
) -> usize {
    let Some(id) = cstr_bounded(android_id, MAX_MACHINE_CODE_BYTES) else {
        return 0;
    };
    if id.trim().is_empty() {
        return 0;
    }
    let Ok(hash) = sg::android_machine_hash(id.trim()) else {
        return 0;
    };
    let Ok(code) = sg::format_machine_code(&hash) else {
        return 0;
    };
    write_bounded_c_string(code.as_bytes(), out_buf, out_cap)
}

/// Verifies the signed license inside a native vault record and returns the
/// full camelCase `EntitlementSnapshot` JSON. This is the only Android path
/// that turns a `.sglic` into Pro features; the WebView cannot forge it.
#[no_mangle]
pub unsafe extern "C" fn soundgig_license_entitlement_json(
    vault_json: *const c_char,
    machine_code: *const c_char,
    now: i64,
    out_buf: *mut u8,
    out_cap: usize,
) -> usize {
    let Some(vault_str) = cstr_bounded(vault_json, sg::MAX_LICENSE_JSON_BYTES * 2) else {
        return 0;
    };
    let Some(code) = cstr_bounded(machine_code, MAX_MACHINE_CODE_BYTES) else {
        return 0;
    };
    let Ok(machine_hash) = sg::normalize_machine_hash(code) else {
        return 0;
    };
    let vault = sg::VaultData::from_json(vault_str, now);
    let (snapshot, _) = sg::compute_entitlement(&vault, &machine_hash, now);
    let Ok(json) = serde_json::to_vec(&snapshot) else {
        return 0;
    };
    if json.len() > MAX_ENTITLEMENT_JSON_BYTES {
        return 0;
    }
    write_bounded_c_string(&json, out_buf, out_cap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;

    fn c_string(buf: &[u8], len: usize) -> String {
        std::str::from_utf8(&buf[..len]).unwrap().to_string()
    }

    #[test]
    fn android_license_ffi_bounds_and_invalid_inputs() {
        unsafe {
            let android_id = CString::new("android-id-ffi-test").unwrap();
            let mut code_buf = vec![0u8; MAX_MACHINE_CODE_BYTES];
            let n = soundgig_android_machine_code(
                android_id.as_ptr(),
                code_buf.as_mut_ptr(),
                code_buf.len(),
            );
            assert!(n > 0);
            let code = c_string(&code_buf, n);
            assert!(code.starts_with("SG-"));
            assert_eq!(code.len(), 38);

            assert_eq!(
                soundgig_android_machine_code(
                    android_id.as_ptr(),
                    std::ptr::null_mut(),
                    code_buf.len()
                ),
                0
            );
            assert_eq!(
                soundgig_android_machine_code(
                    std::ptr::null(),
                    code_buf.as_mut_ptr(),
                    code_buf.len()
                ),
                0
            );
            let mut small = [0u8; 8];
            assert_eq!(
                soundgig_android_machine_code(android_id.as_ptr(), small.as_mut_ptr(), small.len()),
                0
            );

            let vault = r#"{"version":1,"licenseJson":null,"trialStartedUnix":null,"lastSeenUnix":0,"tampered":false}"#;
            let vault_c = CString::new(vault).unwrap();
            let code_c = CString::new(code.as_str()).unwrap();
            let mut out = vec![0u8; MAX_ENTITLEMENT_JSON_BYTES];
            let n = soundgig_license_entitlement_json(
                vault_c.as_ptr(),
                code_c.as_ptr(),
                1_800_000_000,
                out.as_mut_ptr(),
                out.len(),
            );
            assert!(n > 0);
            let snapshot: serde_json::Value = serde_json::from_str(&c_string(&out, n)).unwrap();
            assert_eq!(snapshot["isLicensed"], false);
            assert_eq!(snapshot["isTrial"], true);
            assert_eq!(snapshot["machineCode"], code);
            assert_eq!(snapshot["features"].as_array().unwrap().len(), 6);

            assert_eq!(
                soundgig_license_entitlement_json(
                    vault_c.as_ptr(),
                    code_c.as_ptr(),
                    1_800_000_000,
                    out.as_mut_ptr(),
                    8
                ),
                0
            );
            assert_eq!(
                soundgig_license_entitlement_json(
                    vault_c.as_ptr(),
                    std::ptr::null(),
                    1_800_000_000,
                    out.as_mut_ptr(),
                    out.len()
                ),
                0
            );

            let corrupt = CString::new("{corrupt").unwrap();
            let n = soundgig_license_entitlement_json(
                corrupt.as_ptr(),
                code_c.as_ptr(),
                1_800_000_000,
                out.as_mut_ptr(),
                out.len(),
            );
            assert!(n > 0);
            let snapshot: serde_json::Value = serde_json::from_str(&c_string(&out, n)).unwrap();
            assert_eq!(snapshot["isLicensed"], false);
            assert_eq!(snapshot["isExpired"], true);
        }
    }

    #[test]
    fn ffi_engine_lifecycle_fx_json_and_midi_ccs() {
        unsafe {
            let eng = soundgig_engine_create(48000.0);
            assert!(!eng.is_null());

            let fx_json = CString::new(
                r#"{"shimmer_mix":0.55,"rotary_speed":0.4,"reverb_mix":0.32,"master_gain":0.9}"#,
            )
            .unwrap();
            assert!(soundgig_set_fx_json(eng, fx_json.as_ptr()));

            soundgig_mod_wheel(eng, 0.4);
            soundgig_expression(eng, 0.85);
            soundgig_soft_pedal(eng, false);
            soundgig_note_on(eng, 60, 110);
            soundgig_sostenuto(eng, true);
            soundgig_note_off(eng, 60);

            let mut out = vec![0.0_f32; 512 * 2];
            soundgig_engine_render(eng, out.as_mut_ptr(), 512);
            assert!(out.iter().all(|s| s.is_finite()));

            let mut voices = 0u32;
            let mut pl = 0.0f32;
            let mut pr = 0.0f32;
            soundgig_get_telemetry(eng, &mut voices, &mut pl, &mut pr);
            assert_eq!(voices, 1);

            soundgig_panic(eng);
            soundgig_engine_render(eng, out.as_mut_ptr(), 256);
            soundgig_get_telemetry(eng, &mut voices, &mut pl, &mut pr);
            assert_eq!(voices, 0);

            soundgig_engine_destroy(eng);
        }
    }

    #[test]
    fn android_resolve_and_render_audible_guitar_sax_and_combi_patches() {
        let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let candidate_dirs = [
            manifest_dir.join("../../android/app/src/main/assets/banks"),
            manifest_dir.join("../../assets/banks"),
        ];
        let real_bank_source = candidate_dirs.into_iter().find_map(|dir| {
            let rd = std::fs::read_dir(&dir).ok()?;
            let stems: Vec<String> = rd
                .flatten()
                .filter_map(|e| {
                    let p = e.path();
                    if p.extension().and_then(|s| s.to_str()) == Some("sgig") {
                        p.file_stem()
                            .and_then(|s| s.to_str())
                            .map(|s| s.to_string())
                    } else {
                        None
                    }
                })
                .collect();
            if stems.len() >= 340 {
                Some((dir, stems.join(",")))
            } else {
                None
            }
        });

        let (banks_dir, csv, single_insts, cleanup_dir): (
            std::path::PathBuf,
            String,
            Vec<&str>,
            Option<std::path::PathBuf>,
        ) = if let Some((real_banks_dir, found_csv)) = real_bank_source {
            (
                real_banks_dir,
                found_csv,
                vec![
                    "electric_guitar_clean",
                    "acoustic_guitar_nylon",
                    "acoustic_guitar_steel",
                    "distortion_guitar",
                    "overdriven_guitar",
                    "eos_jazz_guitar",
                    "juno_jazz_guitar",
                    "alto_sax",
                    "tenor_sax",
                    "soprano_sax",
                    "sax_genuine_solo",
                    "sax_sensual",
                    "sax_blues_growl",
                    "sax_funk_stab",
                    "sax_fall",
                    "sax_scoop",
                    "m1_fretless",
                    "m1_kalimba",
                    "m1_ooh_ahh",
                    "m1_pan_flute",
                    "m1_symphonic",
                    "crystal_chimes",
                    "dub_horn",
                    "nature_birds",
                    "sy_surf_pluck_c4",
                ],
                None,
            )
        } else {
            // CI runners do not check in the 2 GB gitignored .sgig asset pack:
            // synthesize a real lossless .sgig fixture in temp_dir so the full Android FFI
            // resolve -> sync -> audible PCM render pipeline is still verified end-to-end.
            let tmp = std::env::temp_dir().join(format!("sg_ci_banks_{}", std::process::id()));
            let _ = std::fs::create_dir_all(&tmp);
            let frames = 2048usize;
            let pcm: Vec<f32> = (0..frames)
                .map(|i| (2.0 * std::f32::consts::PI * 261.63 * i as f32 / 48000.0).sin() * 0.7)
                .collect();
            let payload = soundgig_core::encode_pcm16(&pcm);
            let meta = soundgig_core::BankMeta {
                id: "sf_electric_guitar_clean".into(),
                name: "CI Electric Guitar Clean".into(),
                category: "Test".into(),
                samples: vec![soundgig_core::SampleEntryMeta {
                    name: "c4".into(),
                    root_note: 60,
                    key_low: 0,
                    key_high: 127,
                    vel_low: 1,
                    vel_high: 127,
                    sample_rate: 48000,
                    channels: 1,
                    frames: frames as u32,
                    loop_start: Some(128),
                    loop_end: Some(1920),
                    codec: soundgig_core::SampleCodec::Pcm16,
                    data_offset: 0,
                    data_len: 0,
                }],
            };
            soundgig_core::write_sgig_file(
                &tmp.join("sf_electric_guitar_clean.sgig"),
                &meta,
                &[payload],
            )
            .expect("write synthetic CI sgig fixture");
            (
                tmp.clone(),
                "sf_electric_guitar_clean".into(),
                vec!["electric_guitar_clean"],
                Some(tmp),
            )
        };

        let dir_c = CString::new(banks_dir.to_string_lossy().as_ref()).unwrap();
        let csv_c = CString::new(csv).unwrap();

        unsafe {
            let eng = soundgig_engine_create(48000.0);
            soundgig_register_available_banks(eng, csv_c.as_ptr());

            let mut out = vec![0.0_f32; 1024 * 2];
            for inst in single_insts {
                let payload = format!(
                    r#"{{"name":"{inst}","layers":[{{"name":"{inst}","inst":"{inst}","vaProgId":null,"vaSpec":null,"enabled":true,"mute":false,"solo":false,"gain":0.95,"pan":0,"oct":0,"keyLow":0,"keyHigh":127,"velLow":1,"velHigh":127,"sustainEnabled":true,"fxBypass":false,"cutoffHz":18000,"attackS":0.004,"releaseS":0.34}}]}}"#
                );
                let p_c = CString::new(payload).unwrap();
                let mut buf = [0u8; 512];
                let n =
                    soundgig_resolve_patch_banks(eng, p_c.as_ptr(), buf.as_mut_ptr(), buf.len());
                assert!(n > 0, "Expected resolved bank for {inst}");

                assert!(
                    soundgig_sync_studio_patch(eng, p_c.as_ptr(), dir_c.as_ptr()),
                    "sync_studio_patch failed for {inst}"
                );
                soundgig_panic(eng);
                soundgig_note_on(eng, 60, 105);
                let mut max_rms = 0.0_f32;
                for _ in 0..8 {
                    soundgig_engine_render(eng, out.as_mut_ptr(), 1024);
                    let rms = (out.iter().map(|x| x * x).sum::<f32>() / out.len() as f32).sqrt();
                    if rms > max_rms {
                        max_rms = rms;
                    }
                    if max_rms > 0.0005 {
                        break;
                    }
                }
                assert!(
                    max_rms > 0.0005,
                    "Patch {inst} rendered SILENT (rms={max_rms})!"
                );
            }

            soundgig_engine_destroy(eng);
        }
        if let Some(dir) = cleanup_dir {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn ffi_concurrent_render_and_destroy_stress_and_input_sanitization() {
        // 1. Verify oversized frame count zero-fills clamped buffer and NaN FX params stay finite.
        unsafe {
            let eng = soundgig_engine_create(48000.0);
            soundgig_set_fx(
                eng,
                f32::NAN,
                f32::INFINITY,
                f32::NEG_INFINITY,
                f32::NAN,
                f32::NAN,
                f32::NAN,
                f32::INFINITY,
                f32::NAN,
                f32::NAN,
                f32::NAN,
                f32::NAN,
            );
            soundgig_note_on(eng, 60, 100);
            let mut buf = vec![0.5_f32; 256 * 2];
            soundgig_engine_render(eng, buf.as_mut_ptr(), 256);
            assert!(
                buf.iter().all(|s| s.is_finite()),
                "NaN/Inf leaked past sanitize_fx"
            );

            // C-1: Frames strictly above MAX_SUPPORTED_FRAMES must be rejected without writing past caller bounds
            let mut sentinel = [0.75_f32; 4];
            soundgig_engine_render(eng, sentinel.as_mut_ptr(), MAX_SUPPORTED_FRAMES + 1);
            assert!(
                sentinel.iter().all(|&s| s == 0.75),
                "Frames > MAX_SUPPORTED_FRAMES must be ignored without touching caller memory"
            );

            // Legacy soundgig_swap_patch_json must clamp extreme/invalid layer floats & FX
            let legacy_json = std::ffi::CString::new(
                r#"{"name":"ExtremeLegacy","layers":[{"name":"L1","enabled":true,"mute":false,"solo":false,"sustain_enabled":true,"va_waveform":0,"volume":99999.0,"pan":-999.0,"cutoff_hz":-50.0,"attack_s":-2.0,"release_s":9999.0,"key_low":0,"key_high":255,"transpose":120}],"fx":{"reverb_mix":50.0,"reverb_decay":99.0,"master_gain":500.0,"delay_feedback":99.0}}"#,
            )
            .unwrap();
            let empty_dir = std::ffi::CString::new("").unwrap();
            assert!(soundgig_swap_patch_json(
                eng,
                legacy_json.as_ptr(),
                empty_dir.as_ptr()
            ));
            soundgig_note_on(eng, 64, 110);
            let mut legacy_buf = vec![0.0_f32; 256 * 2];
            soundgig_engine_render(eng, legacy_buf.as_mut_ptr(), 256);
            assert!(
                legacy_buf.iter().all(|s| s.is_finite()),
                "Legacy swap_patch_json failed to clamp out-of-range layer/FX floats"
            );
            soundgig_engine_destroy(eng);
        }

        // 2. Multi-threaded stress test of SeqCst Dekker render/destroy handshake.
        // Render thread continuously calls soundgig_engine_render while main thread races
        // quiesce_engine_for_destroy(); an external stop_render flag + thread.join() strictly
        // guarantees no render can start after Box::from_raw frees memory (100% TSAN/ASAN safe).
        for round in 0..64 {
            let eng = soundgig_engine_create(48000.0);
            unsafe {
                soundgig_note_on(eng, 60 + (round % 12) as u8, 100);
            }
            let addr = eng as usize;
            let stop_render = Arc::new(AtomicBool::new(false));
            let rendered_any = Arc::new(AtomicBool::new(false));
            let stop_r = Arc::clone(&stop_render);
            let any_r = Arc::clone(&rendered_any);

            let render_thread = std::thread::spawn(move || {
                let mut out = vec![0.0_f32; 128 * 2];
                let ptr = addr as *mut SgEngine;
                while !stop_r.load(Ordering::Acquire) {
                    unsafe {
                        soundgig_engine_render(ptr, out.as_mut_ptr(), 128);
                    }
                    any_r.store(true, Ordering::Release);
                    assert!(out.iter().all(|s| s.is_finite()));
                }
            });

            // Wait until render thread is actively running, then trigger SeqCst quiesce concurrently
            while !rendered_any.load(Ordering::Acquire) {
                std::hint::spin_loop();
            }
            if round % 3 == 0 {
                std::thread::yield_now();
            }
            unsafe {
                quiesce_engine_for_destroy(&*eng);
                // After quiesce returns, render must strictly zero-fill without touching Engine
                let mut post = vec![1.0_f32; 64 * 2];
                soundgig_engine_render(eng, post.as_mut_ptr(), 64);
                assert!(post.iter().all(|&s| s == 0.0));
            }

            // Guarantee render thread has completely exited BEFORE freeing SgEngine
            stop_render.store(true, Ordering::Release);
            render_thread.join().expect("render thread panicked");
            unsafe {
                soundgig_engine_destroy(eng);
            }
        }
    }

    #[test]
    fn ffi_c1_frame_boundaries_and_1000_iteration_proptest() {
        assert_eq!(soundgig_max_supported_frames(), MAX_SUPPORTED_FRAMES);
        assert_eq!(MAX_SUPPORTED_FRAMES, soundgig_core::MAX_SUPPORTED_FRAMES);

        unsafe {
            let eng = soundgig_engine_create(48000.0);
            soundgig_note_on(eng, 60, 100);

            // Boundary 1: MAX - 1 renders finite samples across the full buffer (no stale tail)
            let n_minus = (MAX_SUPPORTED_FRAMES - 1) as usize;
            let mut buf_minus = vec![f32::NAN; n_minus * 2];
            soundgig_engine_render(eng, buf_minus.as_mut_ptr(), MAX_SUPPORTED_FRAMES - 1);
            assert!(
                buf_minus.iter().all(|s| s.is_finite()),
                "MAX-1 left stale NaN tail"
            );

            // Boundary 2: MAX renders finite samples across the full buffer (no stale tail)
            let n_max = MAX_SUPPORTED_FRAMES as usize;
            let mut buf_max = vec![f32::NAN; n_max * 2];
            soundgig_engine_render(eng, buf_max.as_mut_ptr(), MAX_SUPPORTED_FRAMES);
            assert!(
                buf_max.iter().all(|s| s.is_finite()),
                "MAX left stale NaN tail"
            );

            // Boundary 3: MAX with null engine pointer zeroes the ENTIRE caller-declared buffer
            let mut null_zero = vec![0.42_f32; n_max * 2];
            soundgig_engine_render(
                std::ptr::null_mut(),
                null_zero.as_mut_ptr(),
                MAX_SUPPORTED_FRAMES,
            );
            assert!(
                null_zero.iter().all(|&s| s == 0.0),
                "null ptr within MAX_SUPPORTED_FRAMES must zero-fill full buffer"
            );

            // Boundary 4: MAX + 1 is rejected without writing out-of-bounds even on a tiny buffer
            let mut tiny = [0.33_f32; 2];
            soundgig_engine_render(eng, tiny.as_mut_ptr(), MAX_SUPPORTED_FRAMES + 1);
            assert_eq!(tiny, [0.33_f32; 2]);
            soundgig_engine_render(
                std::ptr::null_mut(),
                tiny.as_mut_ptr(),
                MAX_SUPPORTED_FRAMES + 1,
            );
            assert_eq!(tiny, [0.33_f32; 2]);

            // Boundary 5: 0 frames & null output pointer are no-ops
            soundgig_engine_render(eng, tiny.as_mut_ptr(), 0);
            assert_eq!(tiny, [0.33_f32; 2]);
            soundgig_engine_render(eng, std::ptr::null_mut(), 128);

            // Seeded 1,000-iteration deterministic property test across valid & invalid frame counts
            let mut rng: u64 = 0x50AD_616C_C1C2_0001;
            let mut scratch = vec![0.0_f32; (MAX_SUPPORTED_FRAMES as usize) * 2];
            for iter in 0..1000u32 {
                rng ^= rng << 13;
                rng ^= rng >> 7;
                rng ^= rng << 17;
                let frames: u32 = match iter % 5 {
                    0 => 0,
                    1 => (rng as u32 % 512) + 1,
                    2 => MAX_SUPPORTED_FRAMES - (rng as u32 % 64),
                    3 => MAX_SUPPORTED_FRAMES.saturating_add((rng as u32 % 65_536) + 1),
                    _ => u32::MAX - (rng as u32 % 1024),
                };
                if frames == 0 || frames > MAX_SUPPORTED_FRAMES {
                    let mut guard = [0.61_f32; 4];
                    soundgig_engine_render(eng, guard.as_mut_ptr(), frames);
                    assert_eq!(guard, [0.61_f32; 4]);
                } else {
                    let len = (frames as usize) * 2;
                    scratch[..len].fill(f32::NAN);
                    soundgig_engine_render(eng, scratch.as_mut_ptr(), frames);
                    assert!(
                        scratch[..len].iter().all(|s| s.is_finite()),
                        "proptest iter {iter} (frames={frames}) left non-finite sample"
                    );
                }
            }

            soundgig_engine_destroy(eng);
        }
    }

    #[test]
    fn ffi_c2_all_exported_symbols_sanitize_null_invalid_nan_and_malformed_inputs() {
        let null_eng: *mut SgEngine = std::ptr::null_mut();
        let null_c: *const c_char = std::ptr::null();
        let bad_json = CString::new("{not valid json").unwrap();
        let huge_json = CString::new("a".repeat(MAX_FFI_JSON_BYTES + 16)).unwrap();
        let empty_c = CString::new("").unwrap();
        let invalid_utf8: [u8; 3] = [0xFF, 0xFE, 0x00];
        let invalid_utf8_ptr = invalid_utf8.as_ptr() as *const c_char;

        unsafe {
            // 1. Create with NaN / ±Inf / negative / absurd sample rates must stay finite & renderable
            for bad_sr in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -100.0, 0.0, 1e9] {
                let e = soundgig_engine_create(bad_sr);
                assert!(!e.is_null());
                soundgig_note_on(e, 60, 100);
                let mut b = vec![0.0_f32; 64 * 2];
                soundgig_engine_render(e, b.as_mut_ptr(), 64);
                assert!(
                    b.iter().all(|s| s.is_finite()),
                    "bad_sr={bad_sr} produced non-finite output"
                );
                soundgig_engine_destroy(e);
            }

            // 2. Null engine pointer must be a safe no-op across EVERY single exported symbol
            soundgig_engine_destroy(null_eng);
            soundgig_note_on(null_eng, 255, 255);
            soundgig_note_off(null_eng, 255);
            soundgig_sustain(null_eng, true);
            soundgig_sostenuto(null_eng, true);
            soundgig_soft_pedal(null_eng, true);
            soundgig_mod_wheel(null_eng, f32::NAN);
            soundgig_expression(null_eng, f32::NEG_INFINITY);
            soundgig_filter_cutoff_scale(null_eng, f32::INFINITY, f32::NAN);
            soundgig_pitch_bend(null_eng, f32::NAN);
            soundgig_panic(null_eng);
            soundgig_set_master_volume(null_eng, f32::NAN);
            soundgig_set_fx(
                null_eng, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
            );
            assert!(!soundgig_set_fx_json(null_eng, bad_json.as_ptr()));
            soundgig_set_drone(null_eng, true, 255, f32::NAN, f32::INFINITY);
            soundgig_set_drone_profile(null_eng, 255);
            soundgig_set_performance(null_eng, 255, 255, 255);
            soundgig_set_arp(
                null_eng,
                true,
                true,
                255,
                255,
                f32::NAN,
                255,
                f32::INFINITY,
                f32::NAN,
            );
            soundgig_register_available_banks(null_eng, empty_c.as_ptr());
            let mut out_buf = [0u8; 32];
            assert_eq!(
                soundgig_resolve_patch_banks(null_eng, bad_json.as_ptr(), out_buf.as_mut_ptr(), 32),
                0
            );
            assert_eq!(
                soundgig_resolve_bank_for_inst(
                    null_eng,
                    empty_c.as_ptr(),
                    out_buf.as_mut_ptr(),
                    32
                ),
                0
            );
            assert!(!soundgig_sync_studio_patch(
                null_eng,
                bad_json.as_ptr(),
                empty_c.as_ptr()
            ));
            assert!(!soundgig_play_bank_note(
                null_eng,
                empty_c.as_ptr(),
                255,
                255,
                f32::NAN,
                empty_c.as_ptr()
            ));
            soundgig_stop_bank_note(null_eng, 255);
            soundgig_stop_one_shots(null_eng);
            assert!(!soundgig_swap_patch_json(
                null_eng,
                bad_json.as_ptr(),
                empty_c.as_ptr()
            ));
            soundgig_trim_cache(null_eng, 0);
            soundgig_get_telemetry(
                null_eng,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            soundgig_get_telemetry_ex(
                null_eng,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            soundgig_looper_rec_play(null_eng);
            soundgig_looper_stop(null_eng);
            soundgig_looper_clear(null_eng);
            soundgig_looper_volume(null_eng, f32::NAN);
            assert_eq!(soundgig_looper_state(null_eng), 0);

            // 3. Valid engine with extreme/NaN/Inf/malformed/oversized arguments on every symbol
            let eng = soundgig_engine_create(48000.0);
            assert!(!soundgig_set_fx_json(eng, null_c));
            assert!(!soundgig_set_fx_json(eng, bad_json.as_ptr()));
            assert!(!soundgig_set_fx_json(eng, huge_json.as_ptr()));
            assert!(!soundgig_set_fx_json(eng, invalid_utf8_ptr));

            // Valid JSON with extreme out-of-range floats must clamp cleanly
            let extreme_fx = CString::new(
                r#"{"drive_amount":999.0,"tremolo_hz":-50.0,"delay_ms":999999.0,"delay_feedback":9.0,"reverb_decay":9.0,"master_gain":99.0,"eq_low_db":-999.0}"#,
            )
            .unwrap();
            assert!(soundgig_set_fx_json(eng, extreme_fx.as_ptr()));

            soundgig_register_available_banks(eng, null_c);
            soundgig_register_available_banks(eng, invalid_utf8_ptr);
            soundgig_register_available_banks(eng, huge_json.as_ptr());

            assert_eq!(
                soundgig_resolve_patch_banks(eng, null_c, out_buf.as_mut_ptr(), 32),
                0
            );
            assert_eq!(
                soundgig_resolve_patch_banks(eng, bad_json.as_ptr(), out_buf.as_mut_ptr(), 32),
                0
            );
            assert_eq!(
                soundgig_resolve_patch_banks(eng, bad_json.as_ptr(), std::ptr::null_mut(), 32),
                0
            );
            assert_eq!(
                soundgig_resolve_patch_banks(eng, bad_json.as_ptr(), out_buf.as_mut_ptr(), 0),
                0
            );

            assert_eq!(
                soundgig_resolve_bank_for_inst(eng, null_c, out_buf.as_mut_ptr(), 32),
                0
            );
            assert_eq!(
                soundgig_resolve_bank_for_inst(eng, invalid_utf8_ptr, out_buf.as_mut_ptr(), 32),
                0
            );
            assert_eq!(
                soundgig_resolve_bank_for_inst(eng, empty_c.as_ptr(), std::ptr::null_mut(), 32),
                0
            );
            assert_eq!(
                soundgig_resolve_bank_for_inst(eng, empty_c.as_ptr(), out_buf.as_mut_ptr(), 0),
                0
            );

            assert!(!soundgig_sync_studio_patch(eng, null_c, empty_c.as_ptr()));
            assert!(!soundgig_sync_studio_patch(eng, bad_json.as_ptr(), null_c));
            assert!(!soundgig_sync_studio_patch(
                eng,
                huge_json.as_ptr(),
                empty_c.as_ptr()
            ));
            assert!(!soundgig_sync_studio_patch(
                eng,
                invalid_utf8_ptr,
                empty_c.as_ptr()
            ));

            // Studio patch with extreme VA spec floats & out-of-range layer params
            let extreme_studio_patch = CString::new(
                r#"{"name":"ExtremeVA","layers":[{"name":"L1","vaSpec":{"osc1":"sawtooth","r1":9999.0,"r2":-99.0,"gain1":999.0,"gain2":-50.0,"cutoff":-100.0,"q":999.0,"attack":-5.0,"decay":999.0,"sustain":99.0,"release":-1.0,"glide":99.0},"gain":999.0,"pan":-99.0,"oct":100,"keyLow":200,"keyHigh":255,"velLow":0,"velHigh":255,"cutoffHz":-50.0,"attackS":-1.0,"releaseS":999.0}]}"#,
            )
            .unwrap();
            assert!(soundgig_sync_studio_patch(
                eng,
                extreme_studio_patch.as_ptr(),
                empty_c.as_ptr()
            ));

            assert!(!soundgig_play_bank_note(
                eng,
                null_c,
                60,
                100,
                f32::NAN,
                empty_c.as_ptr()
            ));
            assert!(!soundgig_play_bank_note(
                eng,
                invalid_utf8_ptr,
                255,
                255,
                f32::INFINITY,
                empty_c.as_ptr()
            ));
            assert!(!soundgig_swap_patch_json(eng, null_c, empty_c.as_ptr()));
            assert!(!soundgig_swap_patch_json(
                eng,
                bad_json.as_ptr(),
                empty_c.as_ptr()
            ));
            assert!(!soundgig_swap_patch_json(
                eng,
                huge_json.as_ptr(),
                empty_c.as_ptr()
            ));

            // Exercise expression, arp, drone, performance, looper, out-of-range MIDI notes, and telemetry with null/non-null outs
            soundgig_set_performance(eng, 255, 255, 255);
            soundgig_set_arp(
                eng,
                true,
                true,
                255,
                255,
                f32::NAN,
                0,
                f32::NEG_INFINITY,
                f32::INFINITY,
            );
            soundgig_set_drone(eng, true, 255, f32::INFINITY, f32::NAN);
            soundgig_mod_wheel(eng, f32::NAN);
            soundgig_expression(eng, f32::NEG_INFINITY);
            soundgig_filter_cutoff_scale(eng, f32::INFINITY, f32::NAN);
            soundgig_pitch_bend(eng, f32::NAN);
            soundgig_set_master_volume(eng, f32::INFINITY);
            soundgig_looper_volume(eng, f32::NAN);
            soundgig_looper_rec_play(eng);
            soundgig_note_on(eng, 255, 255); // Must clamp to 127 without panicking Arpeggiator!
            soundgig_note_off(eng, 255);
            soundgig_stop_bank_note(eng, 255);
            soundgig_stop_one_shots(eng);

            let mut out = vec![0.0_f32; 256 * 2];
            soundgig_engine_render(eng, out.as_mut_ptr(), 256);
            assert!(
                out.iter().all(|s| s.is_finite()),
                "Extreme/NaN/Inf FFI inputs produced non-finite audio!"
            );

            soundgig_looper_stop(eng);
            soundgig_looper_clear(eng);
            let _ = soundgig_looper_state(eng);
            soundgig_trim_cache(eng, 0);

            // Partial null pointers on telemetry & telemetry_ex must not crash
            let mut v = 0u32;
            let mut ram = 0.0f32;
            soundgig_get_telemetry(eng, &mut v, std::ptr::null_mut(), std::ptr::null_mut());
            soundgig_get_telemetry_ex(
                eng,
                &mut v,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut ram,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            assert!(ram.is_finite());

            soundgig_engine_destroy(eng);
        }
    }

    #[test]
    fn swap_patch_json_rejects_traversal_bank_id_without_deleting_files() {
        let base = std::env::temp_dir().join(format!(
            "soundgig_ffi_traversal_test_{}",
            std::process::id()
        ));
        let banks_dir = base.join("banks");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&banks_dir).expect("create temp banks dir");
        let victim = base.join("victim.sgig");
        std::fs::write(&victim, b"not-a-valid-sgig-file").expect("write victim file");

        let eng = soundgig_engine_create(48_000.0);
        assert!(!eng.is_null());

        let patch_json = CString::new(
            r#"{"name":"Traversal","layers":[{"name":"L1","enabled":true,"bank_id":"../victim"}]}"#,
        )
        .unwrap();
        let dir_c = CString::new(banks_dir.to_string_lossy().as_ref()).unwrap();

        unsafe {
            let _ = soundgig_swap_patch_json(eng, patch_json.as_ptr(), dir_c.as_ptr());
            soundgig_engine_destroy(eng);
        }

        assert!(
            victim.exists(),
            "Path traversal bank_id must never delete files outside banks_dir"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sync_studio_patch_preserves_concurrent_fx_and_master_gain() {
        let eng = soundgig_engine_create(48_000.0);
        assert!(!eng.is_null());
        let fx_json = CString::new(
            r#"{"reverb_mix":0.73,"delay_mix":0.38,"eq_low_db":4.0,"eq_mid_db":-1.5,"eq_high_db":2.5}"#,
        )
        .unwrap();
        let patch_json = CString::new(
            r#"{"name":"VaPatch","layers":[{"name":"L1","vaProgId":"A017","enabled":true,"gain":0.9,"keyLow":0,"keyHigh":127,"velLow":1,"velHigh":127}]}"#,
        )
        .unwrap();
        let empty_dir = CString::new("").unwrap();

        unsafe {
            // Confirm initial master_gain on RT matches SgEngine's 2.85056 contract
            let mut buf = [0.0f32; 128];
            soundgig_engine_render(eng, buf.as_mut_ptr(), 64);
            assert!(((*(*eng).engine.get()).current_fx().master_gain - 2.85056).abs() < 1e-4);

            // Set custom master volume + FX, then run studio patch sync
            soundgig_set_master_volume(eng, 1.95);
            assert!(soundgig_set_fx_json(eng, fx_json.as_ptr()));
            let _ = soundgig_sync_studio_patch(eng, patch_json.as_ptr(), empty_dir.as_ptr());

            soundgig_engine_render(eng, buf.as_mut_ptr(), 64);
            assert!(buf.iter().all(|s| s.is_finite()));
            let rt_fx = (*(*eng).engine.get()).current_fx();
            assert!((rt_fx.master_gain - 1.95).abs() < 1e-4);
            assert!((rt_fx.reverb_mix - 0.73).abs() < 1e-4);
            assert!((rt_fx.delay_mix - 0.38).abs() < 1e-4);
            assert!((rt_fx.eq_low_db - 4.0).abs() < 1e-4);
            assert!((rt_fx.eq_mid_db + 1.5).abs() < 1e-4);
            assert!((rt_fx.eq_high_db - 2.5).abs() < 1e-4);
        }

        // Concurrent FX + patch sync stress test: no deadlock, final FX stays coherent & finite
        let eng_addr = eng as usize;
        let t_fx = std::thread::spawn(move || {
            let fx = CString::new(r#"{"reverb_mix":0.61,"delay_mix":0.22}"#).unwrap();
            for _ in 0..40 {
                unsafe {
                    soundgig_set_master_volume(eng_addr as *mut SgEngine, 2.25);
                    let _ = soundgig_set_fx_json(eng_addr as *mut SgEngine, fx.as_ptr());
                }
            }
        });
        let t_patch = std::thread::spawn(move || {
            let p = CString::new(
                r#"{"name":"Stress","layers":[{"name":"L1","vaProgId":"A017","enabled":true,"gain":0.8,"keyLow":0,"keyHigh":127,"velLow":1,"velHigh":127}]}"#,
            )
            .unwrap();
            let d = CString::new("").unwrap();
            for _ in 0..40 {
                unsafe {
                    let _ = soundgig_sync_studio_patch(
                        eng_addr as *mut SgEngine,
                        p.as_ptr(),
                        d.as_ptr(),
                    );
                }
            }
        });
        t_fx.join().unwrap();
        t_patch.join().unwrap();

        unsafe {
            let mut buf = [0.0f32; 256];
            soundgig_engine_render(eng, buf.as_mut_ptr(), 128);
            assert!(buf.iter().all(|s| s.is_finite()));
            let rt_fx = (*(*eng).engine.get()).current_fx();
            assert!((rt_fx.master_gain - 2.25).abs() < 1e-4);
            assert!((rt_fx.reverb_mix - 0.61).abs() < 1e-4);
            assert!((rt_fx.delay_mix - 0.22).abs() < 1e-4);
            soundgig_engine_destroy(eng);
        }
    }

    #[test]
    fn sync_studio_patch_rejects_unresolved_enabled_bank_without_applying_partial_patch() {
        let eng = soundgig_engine_create(48_000.0);
        assert!(!eng.is_null());
        let current_patch = CString::new(
            r#"{"name":"CurrentVA","layers":[{"name":"L1","vaSpec":{"osc1":"saw","gain1":1.0,"gain2":0.0,"attack":0.002,"release":1.0},"enabled":true,"gain":1.0,"keyLow":0,"keyHigh":127,"velLow":1,"velHigh":127}]}"#,
        )
        .unwrap();
        let patch = CString::new(
            r#"{"name":"MissingBank","layers":[{"name":"L1","inst":"bank_that_does_not_exist/Program","enabled":true,"gain":0.9,"keyLow":0,"keyHigh":127,"velLow":1,"velHigh":127}]}"#,
        )
        .unwrap();
        let empty_dir = CString::new("").unwrap();
        unsafe {
            assert!(soundgig_sync_studio_patch(
                eng,
                current_patch.as_ptr(),
                empty_dir.as_ptr()
            ));
            soundgig_note_on(eng, 60, 110);
            let mut audio = [0.0f32; 256];
            soundgig_engine_render(eng, audio.as_mut_ptr(), 128);
            assert!(audio.iter().any(|sample| sample.abs() > 1e-5));
            assert!((*eng).handle.telemetry.snapshot().active_voices > 0);

            assert!(!soundgig_sync_studio_patch(
                eng,
                patch.as_ptr(),
                empty_dir.as_ptr()
            ));
            audio.fill(0.0);
            soundgig_engine_render(eng, audio.as_mut_ptr(), 128);
            assert!(audio.iter().any(|sample| sample.abs() > 1e-5));
            assert!((*eng).handle.telemetry.snapshot().active_voices > 0);
            soundgig_engine_destroy(eng);
        }
    }
}

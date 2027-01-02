//! Real-time lock-free audio engine (`Engine`) + thread-safe controller (`EngineHandle`).

use crate::arpeggiator::{ArpConfig, ArpEvent, Arpeggiator};
use crate::dsp::{
    finite_clamp, soft_limit, FxConfig, MasterInsertFx, PingPongDelay, StereoChorus, StereoReverb,
    SvfFilter, MAX_MASTER_GAIN,
};
use crate::looper::LiveLooper;
use crate::performance::{quantize_note_to_scale, ScaleType, VelocityCurve};
use crate::recorder::WavRecorderTap;
use crate::sgig::LoadedBank;
use crate::tonic_drone::TonicDrone;
use crate::voice::{allocate_voice, VaPatchConfig, VaWaveform, Voice, MAX_VOICES};
use rtrb::{Consumer, Producer, RingBuffer};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;

pub const MAX_LAYERS: usize = 8;

/// Single source of truth for maximum stereo frames allowed in a single audio render call
/// across FFI (`soundgig-ffi`), Tauri desktop (`sanitize_buffer_frames`), and Android Oboe.
pub const MAX_SUPPORTED_FRAMES: u32 = 16_384;

/// Allowed fixed desktop host buffer sizes (0 means WASAPI/OS native default period).
pub const SUPPORTED_HOST_BUFFER_FRAMES: [u32; 4] = [128, 256, 512, 1024];

/// Validates a requested host buffer frame count against the shared whitelist and `MAX_SUPPORTED_FRAMES`.
/// Returns `0` (native auto/default) for any unsupported or out-of-range value.
#[inline]
pub const fn sanitize_host_buffer_frames(buffer_frames: u32) -> u32 {
    if buffer_frames > MAX_SUPPORTED_FRAMES {
        return 0;
    }
    match buffer_frames {
        128 | 256 | 512 | 1024 => buffer_frames,
        _ => 0,
    }
}

#[derive(Debug, Clone)]
pub enum LayerSource {
    None,
    Bank(Arc<LoadedBank>),
    Va(VaPatchConfig),
}

#[derive(Debug, Clone)]
pub struct LayerConfig {
    pub name: String,
    pub enabled: bool,
    pub mute: bool,
    pub solo: bool,
    pub source: LayerSource,
    pub key_low: u8,
    pub key_high: u8,
    pub vel_low: u8,
    pub vel_high: u8,
    pub transpose: i8,
    pub volume: f32,
    pub pan: f32,
    pub sustain_enabled: bool,
    pub expression_enabled: bool,
    pub mod_wheel_enabled: bool,
    pub fx_bypass: bool,
    pub fx_send: f32,
    pub cutoff_hz: f32,
    pub hpf_hz: f32,
    pub eq_low_db: f32,
    pub eq_mid_db: f32,
    pub eq_high_db: f32,
    pub attack_s: f32,
    pub release_s: f32,
}

impl Default for LayerConfig {
    fn default() -> Self {
        Self {
            name: "Empty Layer".into(),
            enabled: false,
            mute: false,
            solo: false,
            source: LayerSource::None,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            transpose: 0,
            volume: 0.85,
            pan: 0.0,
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
        }
    }
}

#[derive(Debug, Clone)]
pub struct PatchState {
    pub name: String,
    pub layers: Vec<LayerConfig>,
    pub fx: FxConfig,
}

impl Default for PatchState {
    fn default() -> Self {
        Self {
            name: "Init Patch".into(),
            layers: vec![LayerConfig {
                name: "Warm Saw Pad".into(),
                enabled: true,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Saw)),
                cutoff_hz: 3200.0,
                attack_s: 0.02,
                release_s: 0.55,
                ..Default::default()
            }],
            fx: FxConfig::default(),
        }
    }
}

pub enum EngineCommand {
    NoteOn {
        note: u8,
        velocity: u8,
    },
    NoteOff {
        note: u8,
    },
    SustainPedal {
        down: bool,
    },
    SostenutoPedal {
        down: bool,
    },
    SoftPedal {
        down: bool,
    },
    ModWheel(f32),
    Expression(f32),
    FilterCutoffScale(f32),
    FilterResonance(f32),
    PitchBend {
        semitones: f32,
    },
    PolyAftertouch {
        note: u8,
        pressure: u8,
    },
    ChannelPressure {
        pressure: u8,
    },
    ProgramChange {
        program: u8,
    },
    SwapPatch(Box<PatchState>),
    SwapPatchPreserveFx(Box<PatchState>),
    SetFx(FxConfig),
    SetLayerVolume {
        layer_idx: usize,
        volume: f32,
    },
    SetLayerMute {
        layer_idx: usize,
        mute: bool,
    },
    SetLayerSolo {
        layer_idx: usize,
        solo: bool,
    },
    SetDrone {
        enabled: bool,
        root_note: u8,
        volume: f32,
        brightness_hz: f32,
    },
    SetDroneProfile {
        profile: u8,
    },
    SetSpeakerRelief {
        enabled: bool,
    },
    SetPerformance {
        scale: ScaleType,
        scale_root: u8,
        vel_curve: VelocityCurve,
    },
    SetArp(ArpConfig),
    SetCueRouting {
        split_mono_cue: bool,
        click_enabled: bool,
        click_bpm: f32,
        click_gain: f32,
    },
    LooperRecPlay,
    LooperStop,
    LooperClear,
    LooperSetVolume(f32),
    StartRecorder {
        tx: Producer<f32>,
        active: Arc<AtomicBool>,
    },
    StopRecorder,
    MediaLoad {
        pcm: Arc<Vec<f32>>,
        channels: usize,
        sample_rate: u32,
    },
    MediaPlayPause(bool),
    MediaStop,
    MediaSeek(usize),
    MediaSetLoop(bool),
    MediaSetVolume(f32),
    TriggerOneShot {
        bank: Arc<LoadedBank>,
        note: u8,
        velocity: u8,
        gain: f32,
    },
    ReleaseOneShot {
        note: u8,
    },
    StopAllOneShots,
    Panic,
    ClearFxTails,
}

/// Heap-owning values retired on the audio thread and reclaimed off-thread via `EngineHandle`.
pub enum DeferredDrop {
    Patch(Box<PatchState>),
    Bank(Arc<LoadedBank>),
    SamplePcm(Arc<Vec<i16>>),
    MediaPcm(Arc<Vec<f32>>),
    RecorderTap {
        tx: Option<Producer<f32>>,
        active: Option<Arc<AtomicBool>>,
    },
}

#[derive(Debug)]
pub struct TelemetryAtomic {
    pub active_voices: AtomicUsize,
    pub peak_l_bits: AtomicU32,
    pub peak_r_bits: AtomicU32,
    pub last_render_us: AtomicU32,
    pub looper_state: std::sync::atomic::AtomicU8,
    pub looper_pos_bits: AtomicU32,
    pub media_playing: AtomicBool,
    pub media_pos_frames: AtomicU32,
    pub media_total_frames: AtomicU32,
    pub held_notes_lo: AtomicU64,
    pub held_notes_hi: AtomicU64,
    pub dropped_commands: AtomicU64,
    pub rt_gc_drops: AtomicU64,
    pub midi_program: AtomicI32,
    pub channel_pressure_bits: AtomicU32,
}

impl Default for TelemetryAtomic {
    fn default() -> Self {
        Self {
            active_voices: AtomicUsize::new(0),
            peak_l_bits: AtomicU32::new(0),
            peak_r_bits: AtomicU32::new(0),
            last_render_us: AtomicU32::new(0),
            looper_state: std::sync::atomic::AtomicU8::new(0),
            looper_pos_bits: AtomicU32::new(0),
            media_playing: AtomicBool::new(false),
            media_pos_frames: AtomicU32::new(0),
            media_total_frames: AtomicU32::new(0),
            held_notes_lo: AtomicU64::new(0),
            held_notes_hi: AtomicU64::new(0),
            dropped_commands: AtomicU64::new(0),
            rt_gc_drops: AtomicU64::new(0),
            midi_program: AtomicI32::new(-1),
            channel_pressure_bits: AtomicU32::new(0),
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TelemetrySnapshot {
    pub active_voices: usize,
    pub peak_l: f32,
    pub peak_r: f32,
    pub last_render_us: u32,
    pub looper_state: u8,
    pub looper_pos: f32,
    pub media_playing: bool,
    pub media_pos_frames: u32,
    pub media_total_frames: u32,
    pub held_notes_lo: u64,
    pub held_notes_hi: u64,
    pub dropped_commands: u64,
    pub rt_gc_drops: u64,
    pub midi_program: i32,
    pub channel_pressure: f32,
}

impl TelemetrySnapshot {
    #[inline]
    pub fn is_note_held(&self, note: u8) -> bool {
        if note < 64 {
            (self.held_notes_lo & (1u64 << note)) != 0
        } else {
            (self.held_notes_hi & (1u64 << (note - 64))) != 0
        }
    }
}

impl TelemetryAtomic {
    pub fn snapshot(&self) -> TelemetrySnapshot {
        TelemetrySnapshot {
            active_voices: self.active_voices.load(Ordering::Relaxed),
            peak_l: f32::from_bits(self.peak_l_bits.load(Ordering::Relaxed)),
            peak_r: f32::from_bits(self.peak_r_bits.load(Ordering::Relaxed)),
            last_render_us: self.last_render_us.load(Ordering::Relaxed),
            looper_state: self.looper_state.load(Ordering::Relaxed),
            looper_pos: f32::from_bits(self.looper_pos_bits.load(Ordering::Relaxed)),
            media_playing: self.media_playing.load(Ordering::Relaxed),
            media_pos_frames: self.media_pos_frames.load(Ordering::Relaxed),
            media_total_frames: self.media_total_frames.load(Ordering::Relaxed),
            held_notes_lo: self.held_notes_lo.load(Ordering::Relaxed),
            held_notes_hi: self.held_notes_hi.load(Ordering::Relaxed),
            dropped_commands: self.dropped_commands.load(Ordering::Relaxed),
            rt_gc_drops: self.rt_gc_drops.load(Ordering::Relaxed),
            midi_program: self.midi_program.load(Ordering::Relaxed),
            channel_pressure: f32::from_bits(self.channel_pressure_bits.load(Ordering::Relaxed)),
        }
    }
}

#[derive(Clone)]
pub struct EngineHandle {
    tx: Arc<std::sync::Mutex<Producer<EngineCommand>>>,
    midi_tx: Arc<std::sync::Mutex<Option<Producer<EngineCommand>>>>,
    garbage_rx: Arc<std::sync::Mutex<Consumer<DeferredDrop>>>,
    pub telemetry: Arc<TelemetryAtomic>,
}

impl EngineHandle {
    /// Checks out the dedicated lock-free SPSC MIDI command producer for the hardware MIDI thread.
    /// Return it via `return_midi_tx` when disconnecting or reconnecting MIDI.
    pub fn try_take_midi_tx(&self) -> Option<Producer<EngineCommand>> {
        self.midi_tx.lock().ok()?.take()
    }

    /// Returns the dedicated lock-free SPSC MIDI producer back to the engine handle.
    pub fn return_midi_tx(&self, tx: Producer<EngineCommand>) {
        if let Ok(mut slot) = self.midi_tx.lock() {
            *slot = Some(tx);
        }
    }

    /// Weak reference to the MIDI producer slot so a failed `connect()` on the control thread
    /// can return the producer on drop without keeping an owning `Arc<EngineHandle>` inside the callback.
    pub fn midi_tx_return_slot(
        &self,
    ) -> std::sync::Weak<std::sync::Mutex<Option<Producer<EngineCommand>>>> {
        Arc::downgrade(&self.midi_tx)
    }

    /// Non-blocking command send that never drains deferred drops (safe fallback when
    /// calling from a non-control thread without the dedicated SPSC MIDI producer).
    pub fn try_send_no_gc(&self, cmd: EngineCommand) {
        if let Ok(mut guard) = self.tx.try_lock() {
            if guard.push(cmd).is_err() {
                self.telemetry
                    .dropped_commands
                    .fetch_add(1, Ordering::Relaxed);
            }
        } else {
            self.telemetry
                .dropped_commands
                .fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Drains heap-owning values retired on the audio thread so `free()` happens off-thread.
    pub fn drain_garbage(&self) {
        if let Ok(mut rx) = self.garbage_rx.try_lock() {
            while rx.pop().is_ok() {}
        }
    }

    pub fn send(&self, cmd: EngineCommand) {
        self.drain_garbage();
        if let Ok(mut guard) = self.tx.lock() {
            if guard.push(cmd).is_err() {
                self.telemetry
                    .dropped_commands
                    .fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    pub fn note_on(&self, note: u8, velocity: u8) {
        let note = note.min(127);
        let velocity = velocity.min(127);
        if velocity == 0 {
            self.note_off(note);
        } else {
            self.send(EngineCommand::NoteOn { note, velocity });
        }
    }

    pub fn note_off(&self, note: u8) {
        self.send(EngineCommand::NoteOff {
            note: note.min(127),
        });
    }

    pub fn sustain(&self, down: bool) {
        self.send(EngineCommand::SustainPedal { down });
    }

    pub fn sostenuto(&self, down: bool) {
        self.send(EngineCommand::SostenutoPedal { down });
    }

    pub fn soft_pedal(&self, down: bool) {
        self.send(EngineCommand::SoftPedal { down });
    }

    pub fn mod_wheel(&self, amount: f32) {
        self.send(EngineCommand::ModWheel(finite_clamp(amount, 0.0, 1.0, 0.0)));
    }

    pub fn expression(&self, amount: f32) {
        self.send(EngineCommand::Expression(finite_clamp(
            amount, 0.0, 1.0, 1.0,
        )));
    }

    pub fn filter_cutoff_scale(&self, scale: f32) {
        self.send(EngineCommand::FilterCutoffScale(finite_clamp(
            scale, 0.15, 2.0, 1.0,
        )));
    }

    /// Explicit Kaoss X/Y filter resonance (`0.0` restores auto-sweep Q, positive clamps `0.5..=8.0`).
    pub fn filter_resonance(&self, q: f32) {
        let sanitized = if q.is_finite() && q > 0.01 {
            q.clamp(0.5, 8.0)
        } else {
            0.0
        };
        self.send(EngineCommand::FilterResonance(sanitized));
    }

    pub fn pitch_bend(&self, semitones: f32) {
        self.send(EngineCommand::PitchBend {
            semitones: finite_clamp(semitones, -12.0, 12.0, 0.0),
        });
    }

    pub fn poly_aftertouch(&self, note: u8, pressure: u8) {
        self.send(EngineCommand::PolyAftertouch {
            note: note & 0x7F,
            pressure: pressure & 0x7F,
        });
    }

    pub fn channel_pressure(&self, pressure: u8) {
        self.send(EngineCommand::ChannelPressure {
            pressure: pressure & 0x7F,
        });
    }

    pub fn program_change(&self, program: u8) {
        self.send(EngineCommand::ProgramChange {
            program: program & 0x7F,
        });
    }

    pub fn swap_patch(&self, patch: PatchState) {
        self.send(EngineCommand::SwapPatch(Box::new(patch)));
    }

    pub fn swap_patch_preserve_fx(&self, patch: PatchState) {
        self.send(EngineCommand::SwapPatchPreserveFx(Box::new(patch)));
    }

    pub fn set_fx(&self, fx: FxConfig) {
        self.send(EngineCommand::SetFx(fx));
    }

    pub fn set_drone(&self, enabled: bool, root_note: u8, volume: f32, brightness_hz: f32) {
        self.send(EngineCommand::SetDrone {
            enabled,
            root_note,
            volume,
            brightness_hz,
        });
    }

    pub fn set_drone_profile(&self, profile: u8) {
        self.send(EngineCommand::SetDroneProfile { profile });
    }

    pub fn set_speaker_relief(&self, enabled: bool) {
        self.send(EngineCommand::SetSpeakerRelief { enabled });
    }

    pub fn set_performance(&self, scale: ScaleType, scale_root: u8, vel_curve: VelocityCurve) {
        self.send(EngineCommand::SetPerformance {
            scale,
            scale_root,
            vel_curve,
        });
    }

    pub fn set_arp(&self, cfg: ArpConfig) {
        self.send(EngineCommand::SetArp(cfg));
    }

    pub fn set_cue_routing(
        &self,
        split_mono_cue: bool,
        click_enabled: bool,
        click_bpm: f32,
        click_gain: f32,
    ) {
        self.send(EngineCommand::SetCueRouting {
            split_mono_cue,
            click_enabled,
            click_bpm,
            click_gain,
        });
    }

    pub fn looper_rec_play(&self) {
        self.send(EngineCommand::LooperRecPlay);
    }

    pub fn looper_stop(&self) {
        self.send(EngineCommand::LooperStop);
    }

    pub fn looper_clear(&self) {
        self.send(EngineCommand::LooperClear);
    }

    pub fn looper_volume(&self, vol: f32) {
        self.send(EngineCommand::LooperSetVolume(vol));
    }

    pub fn start_recorder(&self, tx: Producer<f32>, active: Arc<AtomicBool>) {
        self.send(EngineCommand::StartRecorder { tx, active });
    }

    pub fn stop_recorder(&self) {
        self.send(EngineCommand::StopRecorder);
    }

    pub fn media_load(&self, pcm: Arc<Vec<f32>>, channels: usize, sample_rate: u32) {
        self.send(EngineCommand::MediaLoad {
            pcm,
            channels,
            sample_rate,
        });
    }

    pub fn media_play_pause(&self, playing: bool) {
        self.send(EngineCommand::MediaPlayPause(playing));
    }

    pub fn media_stop(&self) {
        self.send(EngineCommand::MediaStop);
    }

    pub fn media_seek(&self, frame: usize) {
        self.send(EngineCommand::MediaSeek(frame));
    }

    pub fn media_set_loop(&self, looping: bool) {
        self.send(EngineCommand::MediaSetLoop(looping));
    }

    pub fn media_set_volume(&self, vol: f32) {
        self.send(EngineCommand::MediaSetVolume(vol));
    }

    pub fn trigger_one_shot(&self, bank: Arc<LoadedBank>, note: u8, velocity: u8, gain: f32) {
        self.send(EngineCommand::TriggerOneShot {
            bank,
            note,
            velocity: velocity.clamp(1, 127),
            gain: finite_clamp(gain, 0.0, 2.5, 0.85),
        });
    }

    pub fn release_one_shot(&self, note: u8) {
        self.send(EngineCommand::ReleaseOneShot { note });
    }

    pub fn stop_all_one_shots(&self) {
        self.send(EngineCommand::StopAllOneShots);
    }

    pub fn panic(&self) {
        self.send(EngineCommand::Panic);
    }

    pub fn clear_fx_tails(&self) {
        self.send(EngineCommand::ClearFxTails);
    }
}

struct MediaPlayerState {
    pcm: Option<Arc<Vec<f32>>>,
    channels: usize,
    sample_rate: u32,
    total_frames: usize,
    pos: f64,
    playing: bool,
    looping: bool,
    volume: f32,
}

impl Default for MediaPlayerState {
    fn default() -> Self {
        Self {
            pcm: None,
            channels: 2,
            sample_rate: 48000,
            total_frames: 0,
            pos: 0.0,
            playing: false,
            looping: false,
            volume: 0.85,
        }
    }
}

impl MediaPlayerState {
    #[inline(always)]
    fn render_sample(&mut self, engine_sr: f32) -> (f32, f32) {
        if !self.playing || self.total_frames < 2 {
            return (0.0, 0.0);
        }
        let Some(ref pcm) = self.pcm else {
            return (0.0, 0.0);
        };
        let i0 = self.pos as usize;
        if i0 >= self.total_frames - 1 {
            if self.looping {
                self.pos = 0.0;
            } else {
                self.playing = false;
                self.pos = 0.0;
                return (0.0, 0.0);
            }
        }
        let i0 = (self.pos as usize).min(self.total_frames.saturating_sub(2));
        let i1 = i0 + 1;
        let frac = (self.pos - i0 as f64) as f32;
        let ch = self.channels.max(1);
        let (l, r) = if ch == 1 {
            let s = pcm[i0] + (pcm[i1] - pcm[i0]) * frac;
            (s * self.volume, s * self.volume)
        } else {
            let l0 = pcm[i0 * ch];
            let r0 = pcm[i0 * ch + 1];
            let l1 = pcm[i1 * ch];
            let r1 = pcm[i1 * ch + 1];
            (
                (l0 + (l1 - l0) * frac) * self.volume,
                (r0 + (r1 - r0) * frac) * self.volume,
            )
        };
        self.pos += (self.sample_rate as f64 / engine_sr as f64).max(0.1);
        (l, r)
    }
}

pub struct Engine {
    sample_rate: f32,
    rx: Consumer<EngineCommand>,
    midi_rx: Consumer<EngineCommand>,
    garbage_tx: Producer<DeferredDrop>,
    /// Preallocated spill buffer so `defer_drop` never allocates or drops on the RT thread
    /// even if the host pauses draining `garbage_rx` temporarily.
    overflow_gc: Vec<DeferredDrop>,
    telemetry: Arc<TelemetryAtomic>,
    voices: [Voice; MAX_VOICES],
    patch: Box<PatchState>,
    generation: u64,
    sustain_down: bool,
    sostenuto_down: bool,
    soft_pedal_down: bool,
    mod_wheel: f32,
    channel_pressure: f32,
    midi_program: i32,
    mod_lfo_phase: f32,
    expression: f32,
    expression_smooth: f32,
    filter_cutoff_scale: f32,
    filter_resonance: f32,
    pitch_bend_semitones: f32,
    last_va_freq: Option<f32>,
    scale: ScaleType,
    scale_root: u8,
    vel_curve: VelocityCurve,
    arp: Arpeggiator,
    arp_events: Vec<ArpEvent>,
    drone: TonicDrone,
    looper: LiveLooper,
    recorder: WavRecorderTap,
    media: MediaPlayerState,
    insert_fx: MasterInsertFx,
    chorus: StereoChorus,
    delay: PingPongDelay,
    reverb: StereoReverb,
    kaoss_lp_l: SvfFilter,
    kaoss_lp_r: SvfFilter,
    kaoss_cutoff_smooth: f32,
    kaoss_was_active: bool,
    kaoss_mod_counter: u8,
    param_smooth_coeff: f32,
    master_gain_smooth: f32,
    fx_mix_smoothing_coeff: f32,
    chorus_mix_smooth: f32,
    delay_mix_smooth: f32,
    reverb_mix_smooth: f32,
    shimmer_mix_smooth: f32,
    poly_scale: f32,
    split_mono_cue: bool,
    click_enabled: bool,
    click_bpm: f32,
    click_gain: f32,
    click_sample_counter: u64,
    click_beat_idx: u8,
    click_env: f32,
    click_phase: f32,
    click_freq_hz: f32,
    speaker_relief_enabled: bool,
    speaker_relief_mix: f32,
    speaker_relief_hp_alpha: f32,
    speaker_relief_prev_l: f32,
    speaker_relief_prev_r: f32,
    speaker_relief_hp_l: f32,
    speaker_relief_hp_r: f32,
}

impl Engine {
    pub fn new(sample_rate: f32) -> (Self, EngineHandle) {
        let sample_rate = if sample_rate.is_finite() {
            sample_rate.clamp(
                crate::sgig::MIN_SAMPLE_RATE as f32,
                crate::sgig::MAX_SAMPLE_RATE as f32,
            )
        } else {
            48_000.0
        };
        let (tx, rx) = RingBuffer::new(2048);
        let (midi_tx, midi_rx) = RingBuffer::new(1024);
        let (garbage_tx, garbage_rx) = RingBuffer::new(2048);
        let telemetry = Arc::new(TelemetryAtomic::default());
        let engine = Self {
            sample_rate,
            rx,
            midi_rx,
            garbage_tx,
            overflow_gc: Vec::with_capacity(256),
            telemetry: Arc::clone(&telemetry),
            voices: std::array::from_fn(|_| Voice::default()),
            patch: Box::new(PatchState::default()),
            generation: 1,
            sustain_down: false,
            sostenuto_down: false,
            soft_pedal_down: false,
            mod_wheel: 0.0,
            channel_pressure: 0.0,
            midi_program: -1,
            mod_lfo_phase: 0.0,
            expression: 1.0,
            expression_smooth: 1.0,
            filter_cutoff_scale: 1.0,
            filter_resonance: 0.0,
            pitch_bend_semitones: 0.0,
            last_va_freq: None,
            scale: ScaleType::Chromatic,
            scale_root: 0,
            vel_curve: VelocityCurve::Linear,
            arp: Arpeggiator::new(sample_rate as f64),
            arp_events: Vec::with_capacity(128),
            drone: TonicDrone::new(sample_rate),
            looper: LiveLooper::new(sample_rate),
            recorder: WavRecorderTap::inactive(),
            media: MediaPlayerState::default(),
            insert_fx: MasterInsertFx::new(sample_rate),
            chorus: StereoChorus::new(sample_rate),
            delay: PingPongDelay::new(sample_rate),
            reverb: StereoReverb::new(sample_rate),
            kaoss_lp_l: SvfFilter::default(),
            kaoss_lp_r: SvfFilter::default(),
            kaoss_cutoff_smooth: 18000.0,
            kaoss_was_active: false,
            kaoss_mod_counter: 0,
            param_smooth_coeff: 1.0 - (-1.0 / (0.008 * sample_rate)).exp(),
            master_gain_smooth: FxConfig::default().master_gain,
            fx_mix_smoothing_coeff: 1.0 - (-1.0 / (0.025 * sample_rate)).exp(),
            chorus_mix_smooth: FxConfig::default().chorus_mix,
            delay_mix_smooth: FxConfig::default().delay_mix,
            reverb_mix_smooth: FxConfig::default().reverb_mix,
            shimmer_mix_smooth: FxConfig::default().shimmer_mix,
            poly_scale: 0.78,
            split_mono_cue: false,
            click_enabled: false,
            click_bpm: 120.0,
            click_gain: 0.5,
            click_sample_counter: 0,
            click_beat_idx: 0,
            click_env: 0.0,
            click_phase: 0.0,
            click_freq_hz: 1200.0,
            speaker_relief_enabled: false,
            speaker_relief_mix: 0.0,
            speaker_relief_hp_alpha: 1.0 / (1.0 + std::f32::consts::TAU * 95.0 / sample_rate),
            speaker_relief_prev_l: 0.0,
            speaker_relief_prev_r: 0.0,
            speaker_relief_hp_l: 0.0,
            speaker_relief_hp_r: 0.0,
        };
        let handle = EngineHandle {
            tx: Arc::new(std::sync::Mutex::new(tx)),
            midi_tx: Arc::new(std::sync::Mutex::new(Some(midi_tx))),
            garbage_rx: Arc::new(std::sync::Mutex::new(garbage_rx)),
            telemetry,
        };
        (engine, handle)
    }

    /// Returns a copy of the currently active FX configuration (safe for off-RT diagnostics/tests).
    #[inline]
    pub fn current_fx(&self) -> FxConfig {
        self.patch.fx
    }

    #[inline]
    fn flush_overflow_gc(&mut self) {
        while let Some(item) = self.overflow_gc.pop() {
            if let Err(rtrb::PushError::Full(back)) = self.garbage_tx.push(item) {
                self.overflow_gc.push(back);
                break;
            }
        }
    }

    #[inline]
    fn defer_drop(&mut self, item: DeferredDrop) {
        self.flush_overflow_gc();
        if let Err(rtrb::PushError::Full(back)) = self.garbage_tx.push(item) {
            if self.overflow_gc.len() < self.overflow_gc.capacity() {
                self.overflow_gc.push(back);
            } else {
                // Last-resort bounded-memory safety valve (>2,304 retired items with zero host drains).
                self.telemetry.rt_gc_drops.fetch_add(1, Ordering::Relaxed);
                drop(back);
            }
        }
    }

    /// Real-time audio render callback. Zero heap allocations, zero locks.
    pub fn render(&mut self, output_interleaved: &mut [f32]) {
        self.flush_overflow_gc();
        while let Ok(cmd) = self.midi_rx.pop() {
            self.handle_command(cmd);
        }
        while let Ok(cmd) = self.rx.pop() {
            self.handle_command(cmd);
        }

        let frames = output_interleaved.len() / 2;
        if self.arp.cfg.enabled {
            let mut evs = std::mem::take(&mut self.arp_events);
            self.arp.advance(frames, &mut evs);
            for ev in evs.drain(..) {
                match ev {
                    ArpEvent::NoteOn { note, velocity } => self.trigger_note_on(note, velocity),
                    ArpEvent::NoteOff { note } => self.trigger_note_off(note),
                }
            }
            self.arp_events = evs;
        }

        let pb_ratio = 2.0_f64.powf(self.pitch_bend_semitones as f64 / 12.0);
        let mut fx = self.patch.fx;
        // Mod Wheel (CC1) + Aftertouch/Channel Pressure add subtle vibrato + chorus shimmer
        let mod_depth = (self.mod_wheel + self.channel_pressure * 0.55).clamp(0.0, 1.0);
        if mod_depth > 0.01 {
            fx.chorus_mix = (fx.chorus_mix + mod_depth * 0.35).clamp(0.0, 1.0);
        }
        let target_expr = self.expression * if self.soft_pedal_down { 0.72 } else { 1.0 };

        // studio pcm-processor.js polyphony headroom law: keeps 1-4 notes full and
        // smoothly scales dense chords/4-layer Combis so voices never clip into soft_limit.
        let audible_voices = self
            .voices
            .iter()
            .filter(|v| v.active && v.env.level > 0.05)
            .count();
        let ref_voices = if self.patch.layers.len() > 1 {
            8.0
        } else {
            4.0
        };
        let scale_ref = if (audible_voices as f32) <= ref_voices {
            1.0
        } else {
            (ref_voices / audible_voices as f32).sqrt()
        };
        let target_poly = (0.80 * scale_ref).clamp(0.42, 0.85);
        let target_master_gain = finite_clamp(fx.master_gain, 0.0, MAX_MASTER_GAIN, 0.92);

        let mut peak_l = 0.0_f32;
        let mut peak_r = 0.0_f32;
        let vib_inc = 5.4 / self.sample_rate.max(8000.0);

        // Real-time Kaoss X/Y Master Filter (180 Hz .. 18 kHz, transparent bypass >= 17.2 kHz)
        let target_kaoss_hz = (self.filter_cutoff_scale * 18000.0).clamp(180.0, 18000.0);

        let fast_interp = audible_voices > 16;
        for frame in output_interleaved.as_chunks_mut::<2>().0 {
            self.poly_scale += (target_poly - self.poly_scale) * self.param_smooth_coeff;
            let poly_g = self.poly_scale;
            self.expression_smooth += (target_expr - self.expression_smooth) * 0.004;
            let expr_g = self.expression_smooth;
            let mod_vib_mul = if mod_depth > 0.01 {
                self.mod_lfo_phase = (self.mod_lfo_phase + vib_inc) % 1.0;
                // Up to +/- 28 cents musical vibrato at full mod wheel / aftertouch
                let vib = (self.mod_lfo_phase * std::f32::consts::TAU).sin() * mod_depth * 0.016;
                1.0 + vib as f64
            } else {
                1.0
            };

            let (mut sum_l, mut sum_r) = self.drone.render_sample();
            let mut dry_l = 0.0_f32;
            let mut dry_r = 0.0_f32;

            for v in &mut self.voices {
                if v.active {
                    let v_vib = if v.mod_wheel_enabled {
                        mod_vib_mul
                    } else {
                        1.0
                    };
                    let v_expr = if v.expression_enabled { expr_g } else { 1.0 };
                    let (vl, vr) = v.render_sample(pb_ratio, v_vib, fast_interp);
                    let sl = vl * poly_g * v_expr;
                    let sr = vr * poly_g * v_expr;
                    if v.fx_bypass {
                        dry_l += sl;
                        dry_r += sr;
                    } else if v.fx_send >= 0.999 {
                        sum_l += sl;
                        sum_r += sr;
                    } else {
                        let send = v.fx_send.clamp(0.0, 1.0);
                        let dry = 1.0 - send;
                        sum_l += sl * send;
                        sum_r += sr * send;
                        dry_l += sl * dry;
                        dry_r += sr * dry;
                    }
                }
            }

            self.kaoss_cutoff_smooth +=
                (target_kaoss_hz - self.kaoss_cutoff_smooth) * self.param_smooth_coeff;
            if self.kaoss_cutoff_smooth < 17200.0 {
                if !self.kaoss_was_active || (self.kaoss_mod_counter & 15) == 0 {
                    // Explicit Kaoss Q when provided, otherwise gentle auto-sweep resonance
                    let kaoss_q = if self.filter_resonance > 0.01 {
                        self.filter_resonance
                    } else {
                        let sweep_norm =
                            ((self.kaoss_cutoff_smooth - 180.0) / 17020.0).clamp(0.0, 1.0);
                        0.85 + (1.0 - sweep_norm) * 1.45
                    };
                    self.kaoss_lp_l
                        .set_params(self.kaoss_cutoff_smooth, kaoss_q, self.sample_rate);
                    self.kaoss_lp_r
                        .set_params(self.kaoss_cutoff_smooth, kaoss_q, self.sample_rate);
                }
                self.kaoss_was_active = true;
                self.kaoss_mod_counter = self.kaoss_mod_counter.wrapping_add(1);
                sum_l = self.kaoss_lp_l.process_lp(sum_l);
                sum_r = self.kaoss_lp_r.process_lp(sum_r);
            } else if self.kaoss_was_active {
                self.kaoss_lp_l.reset();
                self.kaoss_lp_r.reset();
                self.kaoss_was_active = false;
                self.kaoss_mod_counter = 0;
            }

            let (il, ir) = self.insert_fx.process(sum_l, sum_r, &fx);
            self.chorus_mix_smooth += (sanitize_unit_mix(fx.chorus_mix) - self.chorus_mix_smooth)
                * self.fx_mix_smoothing_coeff;
            let (cl, cr) = self
                .chorus
                .process(il + dry_l, ir + dry_r, self.chorus_mix_smooth);
            self.delay_mix_smooth += (sanitize_unit_mix(fx.delay_mix) - self.delay_mix_smooth)
                * self.fx_mix_smoothing_coeff;
            let (dl, dr) = self.delay.process(
                cl,
                cr,
                fx.delay_ms,
                fx.delay_feedback,
                self.delay_mix_smooth,
            );
            self.reverb_mix_smooth += (sanitize_unit_mix(fx.reverb_mix) - self.reverb_mix_smooth)
                * self.fx_mix_smoothing_coeff;
            self.shimmer_mix_smooth += (sanitize_unit_mix(fx.shimmer_mix)
                - self.shimmer_mix_smooth)
                * self.fx_mix_smoothing_coeff;
            let (rl, rr) = self.reverb.process_with_params(
                dl,
                dr,
                fx.reverb_decay,
                self.reverb_mix_smooth,
                self.shimmer_mix_smooth,
                fx.reverb_predelay_ms,
                fx.reverb_damping,
            );
            let (loop_l, loop_r) = self.looper.process_sample(rl, rr);
            let (med_l, med_r) = self.media.render_sample(self.sample_rate);

            self.master_gain_smooth +=
                (target_master_gain - self.master_gain_smooth) * self.param_smooth_coeff;
            let mg = self.master_gain_smooth;
            let out_l = soft_limit((rl + loop_l) * mg + med_l);
            let out_r = soft_limit((rr + loop_r) * mg + med_r);

            let (final_l, final_r) = if !self.split_mono_cue && !self.click_enabled {
                (out_l, out_r)
            } else {
                let click_s = if self.click_enabled {
                    let spb = ((self.sample_rate * 60.0) / self.click_bpm.clamp(40.0, 240.0))
                        .max(1.0) as u64;
                    if self.click_sample_counter == 0 {
                        self.click_env = 1.0;
                        self.click_phase = 0.0;
                        self.click_freq_hz = if self.click_beat_idx == 0 {
                            1200.0
                        } else {
                            880.0
                        };
                        self.click_beat_idx = (self.click_beat_idx + 1) % 4;
                    }
                    self.click_sample_counter = (self.click_sample_counter + 1) % spb;
                    if self.click_env > 0.0005 {
                        let s = (self.click_phase * std::f32::consts::TAU).sin()
                            * self.click_env
                            * self.click_gain.clamp(0.0, 1.0)
                            * 0.45;
                        self.click_phase =
                            (self.click_phase + self.click_freq_hz / self.sample_rate) % 1.0;
                        self.click_env *= 0.996;
                        s
                    } else {
                        0.0
                    }
                } else {
                    0.0
                };
                if self.split_mono_cue {
                    let mono = (out_l + out_r) * 0.5;
                    (mono, soft_limit(mono * 0.75 + click_s))
                } else {
                    (soft_limit(out_l + click_s), soft_limit(out_r + click_s))
                }
            };

            let (final_l, final_r) = if !self.speaker_relief_enabled
                && self.speaker_relief_mix <= 1e-6
            {
                (final_l, final_r)
            } else {
                let target_mix = if self.speaker_relief_enabled {
                    1.0
                } else {
                    0.0
                };
                self.speaker_relief_mix +=
                    (target_mix - self.speaker_relief_mix) * self.param_smooth_coeff;
                if !self.speaker_relief_enabled && self.speaker_relief_mix <= 1e-6 {
                    self.speaker_relief_mix = 0.0;
                }
                let a = self.speaker_relief_hp_alpha;
                let hp_l = a * (self.speaker_relief_hp_l + final_l - self.speaker_relief_prev_l);
                let hp_r = a * (self.speaker_relief_hp_r + final_r - self.speaker_relief_prev_r);
                self.speaker_relief_prev_l = final_l;
                self.speaker_relief_prev_r = final_r;
                self.speaker_relief_hp_l = hp_l;
                self.speaker_relief_hp_r = hp_r;
                let wet_l = hp_l * 0.707_945_8;
                let wet_r = hp_r * 0.707_945_8;
                let m = self.speaker_relief_mix;
                (
                    final_l + (wet_l - final_l) * m,
                    final_r + (wet_r - final_r) * m,
                )
            };

            frame[0] = final_l;
            frame[1] = final_r;
            self.recorder.push_stereo(out_l, out_r);

            peak_l = peak_l.max(out_l.abs());
            peak_r = peak_r.max(out_r.abs());
        }

        let mut active_count = 0usize;
        let mut held_lo = 0u64;
        let mut held_hi = 0u64;
        for v in &mut self.voices {
            if v.active {
                active_count += 1;
                if v.held && (v.layer_idx as usize) < MAX_LAYERS {
                    if v.midi_note < 64 {
                        held_lo |= 1u64 << v.midi_note;
                    } else if v.midi_note < 128 {
                        held_hi |= 1u64 << (v.midi_note - 64);
                    }
                }
            } else if let Some(pcm) = v.take_finished_pcm() {
                if let Err(rtrb::PushError::Full(back)) =
                    self.garbage_tx.push(DeferredDrop::SamplePcm(pcm))
                {
                    if self.overflow_gc.len() < self.overflow_gc.capacity() {
                        self.overflow_gc.push(back);
                    } else {
                        self.telemetry.rt_gc_drops.fetch_add(1, Ordering::Relaxed);
                        drop(back);
                    }
                }
            }
        }
        self.telemetry
            .active_voices
            .store(active_count, Ordering::Relaxed);
        self.telemetry
            .held_notes_lo
            .store(held_lo, Ordering::Relaxed);
        self.telemetry
            .held_notes_hi
            .store(held_hi, Ordering::Relaxed);
        self.telemetry
            .peak_l_bits
            .store(peak_l.to_bits(), Ordering::Relaxed);
        self.telemetry
            .peak_r_bits
            .store(peak_r.to_bits(), Ordering::Relaxed);
        self.telemetry
            .looper_state
            .store(self.looper.state as u8, Ordering::Relaxed);
        self.telemetry
            .looper_pos_bits
            .store(self.looper.pos_norm().to_bits(), Ordering::Relaxed);
        self.telemetry
            .media_playing
            .store(self.media.playing, Ordering::Relaxed);
        self.telemetry
            .media_pos_frames
            .store(self.media.pos as u32, Ordering::Relaxed);
        self.telemetry
            .media_total_frames
            .store(self.media.total_frames as u32, Ordering::Relaxed);
        self.telemetry
            .midi_program
            .store(self.midi_program, Ordering::Relaxed);
        self.telemetry
            .channel_pressure_bits
            .store(self.channel_pressure.to_bits(), Ordering::Relaxed);
    }

    fn handle_command(&mut self, cmd: EngineCommand) {
        match cmd {
            EngineCommand::NoteOn { note, velocity } => {
                if self.arp.cfg.enabled {
                    self.arp.note_on(note, velocity);
                } else {
                    self.trigger_note_on(note, velocity);
                }
            }
            EngineCommand::NoteOff { note } => {
                if self.arp.cfg.enabled {
                    if let Some(off_note) = self.arp.note_off(note) {
                        self.trigger_note_off(off_note);
                    }
                } else {
                    self.trigger_note_off(note);
                }
            }
            EngineCommand::SustainPedal { down } => self.set_sustain(down),
            EngineCommand::SostenutoPedal { down } => self.set_sostenuto(down),
            EngineCommand::SoftPedal { down } => {
                self.soft_pedal_down = down;
            }
            EngineCommand::ModWheel(amt) => {
                self.mod_wheel = finite_clamp(amt, 0.0, 1.0, 0.0);
            }
            EngineCommand::Expression(amt) => {
                self.expression = finite_clamp(amt, 0.0, 1.0, 1.0);
            }
            EngineCommand::FilterCutoffScale(scale) => {
                self.filter_cutoff_scale = finite_clamp(scale, 0.01, 2.0, 1.0);
            }
            EngineCommand::FilterResonance(q) => {
                self.filter_resonance = if q.is_finite() && q > 0.01 {
                    q.clamp(0.5, 8.0)
                } else {
                    0.0
                };
            }
            EngineCommand::PitchBend { semitones } => {
                self.pitch_bend_semitones = finite_clamp(semitones, -12.0, 12.0, 0.0);
            }
            EngineCommand::PolyAftertouch { note: _, pressure } => {
                self.channel_pressure = (pressure.min(127) as f32) / 127.0;
            }
            EngineCommand::ChannelPressure { pressure } => {
                self.channel_pressure = (pressure.min(127) as f32) / 127.0;
            }
            EngineCommand::ProgramChange { program } => {
                self.midi_program = (program & 0x7F) as i32;
            }
            EngineCommand::SwapPatch(new_patch) => {
                // Patch Remain: increment generation, old held/pedal notes keep ringing
                // until released, while new notes immediately use the new patch.
                // Pointer swap only — zero heap allocation or free on the RT thread.
                self.generation = self.generation.wrapping_add(1);
                let old_patch = std::mem::replace(&mut self.patch, new_patch);
                self.defer_drop(DeferredDrop::Patch(old_patch));
            }
            EngineCommand::SwapPatchPreserveFx(mut new_patch) => {
                // Preserve live FX & master gain owned by SetFx so async/concurrent
                // patch swaps can never clobber a newer SetFx or SetMasterVolume
                // already applied on the RT thread.
                new_patch.fx = self.patch.fx;
                self.generation = self.generation.wrapping_add(1);
                let old_patch = std::mem::replace(&mut self.patch, new_patch);
                self.defer_drop(DeferredDrop::Patch(old_patch));
            }
            EngineCommand::SetFx(mut fx) => {
                // Defense-in-depth finite sanitization at core boundary so direct callers
                // can never latch NaN/Inf into LFO, delay, or master gain state.
                fx.tremolo_hz = finite_clamp(fx.tremolo_hz, 0.1, 25.0, 5.0);
                fx.autopan_hz = finite_clamp(fx.autopan_hz, 0.05, 20.0, 1.5);
                fx.delay_ms = finite_clamp(fx.delay_ms, 1.0, 2000.0, 320.0);
                fx.delay_feedback = finite_clamp(fx.delay_feedback, 0.0, 0.95, 0.35);
                fx.master_gain = finite_clamp(fx.master_gain, 0.0, MAX_MASTER_GAIN, 0.92);
                fx.chorus_mix = finite_clamp(fx.chorus_mix, 0.0, 1.0, 0.0);
                fx.delay_mix = finite_clamp(fx.delay_mix, 0.0, 1.0, 0.0);
                fx.reverb_mix = finite_clamp(fx.reverb_mix, 0.0, 1.0, 0.0);
                fx.shimmer_mix = finite_clamp(fx.shimmer_mix, 0.0, 1.0, 0.0);
                fx.stereo_width = finite_clamp(fx.stereo_width, 0.0, 2.0, 1.0);
                self.patch.fx = fx;
            }
            EngineCommand::SetLayerVolume { layer_idx, volume } => {
                if let Some(layer) = self.patch.layers.get_mut(layer_idx) {
                    layer.volume = finite_clamp(volume, 0.0, 1.5, 1.0);
                }
            }
            EngineCommand::SetLayerMute { layer_idx, mute } => {
                if let Some(layer) = self.patch.layers.get_mut(layer_idx) {
                    layer.mute = mute;
                }
            }
            EngineCommand::SetLayerSolo { layer_idx, solo } => {
                if let Some(layer) = self.patch.layers.get_mut(layer_idx) {
                    layer.solo = solo;
                }
            }
            EngineCommand::SetDrone {
                enabled,
                root_note,
                volume,
                brightness_hz,
            } => {
                self.drone
                    .configure(enabled, root_note, volume, brightness_hz);
            }
            EngineCommand::SetDroneProfile { profile } => {
                self.drone.set_profile(profile);
            }
            EngineCommand::SetSpeakerRelief { enabled } => {
                self.speaker_relief_enabled = enabled;
            }
            EngineCommand::SetPerformance {
                scale,
                scale_root,
                vel_curve,
            } => {
                self.scale = scale;
                self.scale_root = scale_root;
                self.vel_curve = vel_curve;
            }
            EngineCommand::SetArp(cfg) => {
                if let Some(off_note) = self.arp.set_config(cfg) {
                    self.trigger_note_off(off_note);
                }
            }
            EngineCommand::SetCueRouting {
                split_mono_cue,
                click_enabled,
                click_bpm,
                click_gain,
            } => {
                let was_enabled = self.click_enabled;
                self.split_mono_cue = split_mono_cue;
                self.click_enabled = click_enabled;
                self.click_bpm = crate::finite_clamp(click_bpm, 40.0, 240.0, 120.0);
                self.click_gain = crate::finite_clamp(click_gain, 0.0, 1.0, 0.5);
                if click_enabled && !was_enabled {
                    self.click_sample_counter = 0;
                    self.click_beat_idx = 0;
                    self.click_env = 0.0;
                }
            }
            EngineCommand::LooperRecPlay => self.looper.trigger_rec_play(),
            EngineCommand::LooperStop => self.looper.stop(),
            EngineCommand::LooperClear => self.looper.clear(),
            EngineCommand::LooperSetVolume(v) => {
                self.looper.volume = finite_clamp(v, 0.0, 1.5, 1.0);
            }
            EngineCommand::StartRecorder { tx, active } => {
                let (old_tx, old_active) = self.recorder.set_tap(tx, active);
                self.defer_drop(DeferredDrop::RecorderTap {
                    tx: old_tx,
                    active: Some(old_active),
                });
            }
            EngineCommand::StopRecorder => {
                if let Some(old_tx) = self.recorder.stop() {
                    self.defer_drop(DeferredDrop::RecorderTap {
                        tx: Some(old_tx),
                        active: None,
                    });
                }
            }
            EngineCommand::MediaLoad {
                pcm,
                channels,
                sample_rate,
            } => {
                let ch = channels.max(1);
                self.media.total_frames = pcm.len() / ch;
                if let Some(old_pcm) = self.media.pcm.replace(pcm) {
                    self.defer_drop(DeferredDrop::MediaPcm(old_pcm));
                }
                self.media.channels = ch;
                self.media.sample_rate = sample_rate.max(8000);
                self.media.pos = 0.0;
                self.media.playing = true;
            }
            EngineCommand::MediaPlayPause(playing) => {
                self.media.playing = playing && self.media.total_frames > 1;
            }
            EngineCommand::MediaStop => {
                self.media.playing = false;
                self.media.pos = 0.0;
            }
            EngineCommand::MediaSeek(frame) => {
                if self.media.total_frames > 0 {
                    self.media.pos = (frame.min(self.media.total_frames - 1)) as f64;
                }
            }
            EngineCommand::MediaSetLoop(looping) => {
                self.media.looping = looping;
            }
            EngineCommand::MediaSetVolume(v) => {
                self.media.volume = finite_clamp(v, 0.0, 1.5, 1.0);
            }
            EngineCommand::TriggerOneShot {
                bank,
                note,
                velocity,
                gain,
            } => {
                if let Some(sample) = bank.find_sample(note, velocity) {
                    let has_loop = sample.meta.loop_start.is_some();
                    let rel_s = if has_loop { 0.55 } else { 0.30 };
                    let sample_dur_s =
                        sample.meta.frames as f32 / sample.meta.sample_rate.max(8000) as f32;
                    let max_hold_s = if has_loop {
                        16.0
                    } else {
                        (sample_dur_s + 0.15).clamp(0.5, 32.0)
                    };
                    let v_idx = allocate_voice(&mut self.voices);
                    let displaced = self.voices[v_idx].start_pcm(
                        sample,
                        note,
                        note as i32,
                        velocity,
                        250,
                        gain,
                        0.0,
                        19000.0,
                        0.002,
                        rel_s,
                        self.sample_rate,
                        self.generation,
                    );
                    self.voices[v_idx].fx_bypass = true;
                    self.voices[v_idx].auto_release_samples =
                        (max_hold_s * self.sample_rate.max(8000.0)) as u64;
                    if let Some(old_pcm) = displaced {
                        self.defer_drop(DeferredDrop::SamplePcm(old_pcm));
                    }
                }
                self.defer_drop(DeferredDrop::Bank(bank));
            }
            EngineCommand::ReleaseOneShot { note } => {
                for v in &mut self.voices {
                    if v.active && v.layer_idx == 250 && v.midi_note == note && v.held {
                        v.held = false;
                        v.env.release();
                    }
                }
            }
            EngineCommand::StopAllOneShots => {
                let mut displaced: [Option<Arc<Vec<i16>>>; MAX_VOICES] =
                    [const { None }; MAX_VOICES];
                let mut n_displaced = 0usize;
                for v in &mut self.voices {
                    if v.active && v.layer_idx == 250 {
                        v.active = false;
                        v.held = false;
                        if let Some(pcm) = v.sample_pcm.take() {
                            displaced[n_displaced] = Some(pcm);
                            n_displaced += 1;
                        }
                    }
                }
                for slot in displaced.iter_mut().take(n_displaced) {
                    if let Some(pcm) = slot.take() {
                        self.defer_drop(DeferredDrop::SamplePcm(pcm));
                    }
                }
            }
            EngineCommand::Panic => {
                if let Some(off_note) = self.arp.clear() {
                    self.trigger_note_off(off_note);
                }
                self.sustain_down = false;
                self.sostenuto_down = false;
                self.soft_pedal_down = false;
                self.channel_pressure = 0.0;
                self.filter_resonance = 0.0;
                self.drone.panic();
                self.looper.stop();
                self.media.playing = false;
                let mut displaced: [Option<Arc<Vec<i16>>>; MAX_VOICES] =
                    [const { None }; MAX_VOICES];
                let mut n_displaced = 0usize;
                for v in &mut self.voices {
                    v.active = false;
                    v.held = false;
                    v.pedal_held = false;
                    v.sostenuto_held = false;
                    v.pedal_hold_samples = 0;
                    if let Some(pcm) = v.sample_pcm.take() {
                        displaced[n_displaced] = Some(pcm);
                        n_displaced += 1;
                    }
                }
                for slot in displaced.iter_mut().take(n_displaced) {
                    if let Some(pcm) = slot.take() {
                        self.defer_drop(DeferredDrop::SamplePcm(pcm));
                    }
                }
                self.chorus.clear_buffers();
                self.delay.clear_buffers();
                self.reverb.clear_buffers();
            }
            EngineCommand::ClearFxTails => {
                self.chorus.clear_buffers();
                self.delay.clear_buffers();
                self.reverb.clear_buffers();
            }
        }
    }

    fn trigger_note_on(&mut self, note: u8, velocity: u8) {
        let q_note = quantize_note_to_scale(note, self.scale_root, self.scale);
        let q_vel = self.vel_curve.apply(velocity);
        let any_solo = self.patch.layers.iter().any(|l| l.enabled && l.solo);

        let mut displaced: [Option<Arc<Vec<i16>>>; MAX_LAYERS] = [const { None }; MAX_LAYERS];
        let mut n_displaced = 0usize;

        for idx in 0..self.patch.layers.len().min(MAX_LAYERS) {
            let layer = &self.patch.layers[idx];
            if !layer.enabled || layer.mute {
                continue;
            }
            if any_solo && !layer.solo {
                continue;
            }
            if q_note < layer.key_low || q_note > layer.key_high {
                continue;
            }
            if q_vel < layer.vel_low || q_vel > layer.vel_high {
                continue;
            }

            let played_note = (q_note as i32 + layer.transpose as i32).clamp(0, 127);
            let soft_cut = if self.soft_pedal_down { 0.78 } else { 1.0 };
            let eff_cutoff =
                (layer.cutoff_hz * self.filter_cutoff_scale * soft_cut).clamp(180.0, 20000.0);

            match &layer.source {
                LayerSource::None => {}
                LayerSource::Bank(bank) => {
                    if let Some(sample) = bank.find_sample(played_note as u8, q_vel) {
                        // Reuse existing active voice on the same (midi_note, layer_idx)
                        // during rapid glissandos/retriggers to avoid burning extra voice slots
                        let v_idx = self
                            .voices
                            .iter()
                            .position(|v| {
                                v.active
                                    && v.midi_note == note
                                    && v.layer_idx == idx as u8
                                    && v.generation == self.generation
                            })
                            .unwrap_or_else(|| allocate_voice(&mut self.voices));
                        if let Some(old_pcm) = self.voices[v_idx].start_pcm(
                            sample,
                            note,
                            played_note,
                            q_vel,
                            idx as u8,
                            layer.volume,
                            layer.pan,
                            eff_cutoff,
                            layer.attack_s,
                            layer.release_s,
                            self.sample_rate,
                            self.generation,
                        ) {
                            displaced[n_displaced] = Some(old_pcm);
                            n_displaced += 1;
                        }
                        self.voices[v_idx].fx_bypass = layer.fx_bypass;
                        self.voices[v_idx].fx_send = layer.fx_send.clamp(0.0, 1.0);
                        self.voices[v_idx].expression_enabled = layer.expression_enabled;
                        self.voices[v_idx].mod_wheel_enabled = layer.mod_wheel_enabled;
                        self.voices[v_idx].set_hpf(layer.hpf_hz, self.sample_rate);
                        self.voices[v_idx].eq.set_gains(
                            layer.eq_low_db,
                            layer.eq_mid_db,
                            layer.eq_high_db,
                            self.sample_rate,
                        );
                    }
                }
                LayerSource::Va(cfg) => {
                    let mut resolved = *cfg;
                    resolved.cutoff_hz = eff_cutoff;
                    resolved.attack_s = layer.attack_s;
                    resolved.release_s = layer.release_s;
                    let prev_freq = self.last_va_freq;
                    let target_freq = 440.0 * 2.0_f32.powf((played_note as f32 - 69.0) / 12.0);
                    self.last_va_freq = Some(target_freq);
                    let v_idx = allocate_voice(&mut self.voices);
                    if let Some(old_pcm) = self.voices[v_idx].start_va(
                        resolved,
                        note,
                        played_note,
                        q_vel,
                        idx as u8,
                        layer.volume,
                        layer.pan,
                        prev_freq,
                        self.sample_rate,
                        self.generation,
                    ) {
                        displaced[n_displaced] = Some(old_pcm);
                        n_displaced += 1;
                    }
                    self.voices[v_idx].fx_bypass = layer.fx_bypass;
                    self.voices[v_idx].fx_send = layer.fx_send.clamp(0.0, 1.0);
                    self.voices[v_idx].expression_enabled = layer.expression_enabled;
                    self.voices[v_idx].mod_wheel_enabled = layer.mod_wheel_enabled;
                    self.voices[v_idx].set_hpf(layer.hpf_hz, self.sample_rate);
                    self.voices[v_idx].eq.set_gains(
                        layer.eq_low_db,
                        layer.eq_mid_db,
                        layer.eq_high_db,
                        self.sample_rate,
                    );
                }
            }
        }
        for slot in displaced.iter_mut().take(n_displaced) {
            if let Some(old_pcm) = slot.take() {
                self.defer_drop(DeferredDrop::SamplePcm(old_pcm));
            }
        }
    }

    fn trigger_note_off(&mut self, note: u8) {
        for v in &mut self.voices {
            if v.active && v.midi_note == note && v.held {
                v.held = false;
                let sustain_ok = self
                    .patch
                    .layers
                    .get(v.layer_idx as usize)
                    .map(|l| l.sustain_enabled)
                    .unwrap_or(true);
                if v.sostenuto_held {
                    v.pedal_hold_samples = 0;
                } else if self.sustain_down && sustain_ok && v.generation == self.generation {
                    v.pedal_held = true;
                    v.pedal_hold_samples = 0;
                } else {
                    v.pedal_held = false;
                    v.env.release();
                }
            }
        }
    }

    fn set_sustain(&mut self, down: bool) {
        self.sustain_down = down;
        if !down {
            for v in &mut self.voices {
                if v.active && !v.held && v.pedal_held {
                    v.pedal_held = false;
                    if !v.sostenuto_held {
                        v.env.release();
                    }
                }
            }
        }
    }

    fn set_sostenuto(&mut self, down: bool) {
        if down && !self.sostenuto_down {
            // Capture ONLY voices currently held by fingers at the moment CC66 goes down
            for v in &mut self.voices {
                if v.active && v.held {
                    v.sostenuto_held = true;
                }
            }
        } else if !down && self.sostenuto_down {
            for v in &mut self.voices {
                if v.sostenuto_held {
                    v.sostenuto_held = false;
                    if v.active && !v.held && !v.pedal_held {
                        v.env.release();
                    }
                }
            }
        }
        self.sostenuto_down = down;
    }
}

#[inline]
fn sanitize_unit_mix(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_fx_mix_changes_are_smoothed() {
        let (mut engine, handle) = Engine::new(48_000.0);
        let fx = FxConfig {
            chorus_mix: 0.6,
            delay_mix: 0.5,
            reverb_mix: 0.9,
            shimmer_mix: 0.7,
            ..FxConfig::default()
        };
        handle.set_fx(fx);

        let mut output = [0.0; 512];
        engine.render(&mut output);

        assert!(engine.chorus_mix_smooth > FxConfig::default().chorus_mix);
        assert!(engine.chorus_mix_smooth < fx.chorus_mix);
        assert!(engine.delay_mix_smooth > FxConfig::default().delay_mix);
        assert!(engine.delay_mix_smooth < fx.delay_mix);
        assert!(engine.reverb_mix_smooth > FxConfig::default().reverb_mix);
        assert!(engine.reverb_mix_smooth < fx.reverb_mix);
        assert!(engine.shimmer_mix_smooth > 0.0);
        assert!(engine.shimmer_mix_smooth < fx.shimmer_mix);

        for _ in 0..64 {
            engine.render(&mut output);
        }

        assert!((engine.chorus_mix_smooth - fx.chorus_mix).abs() < 0.001);
        assert!((engine.delay_mix_smooth - fx.delay_mix).abs() < 0.001);
        assert!((engine.reverb_mix_smooth - fx.reverb_mix).abs() < 0.001);
        assert!((engine.shimmer_mix_smooth - fx.shimmer_mix).abs() < 0.001);
    }

    #[test]
    fn non_finite_fx_mix_never_latches_nan_in_smoothers() {
        let (mut engine, handle) = Engine::new(48_000.0);
        let bad_fx = FxConfig {
            chorus_mix: f32::NAN,
            delay_mix: f32::INFINITY,
            reverb_mix: f32::NAN,
            shimmer_mix: f32::NEG_INFINITY,
            ..FxConfig::default()
        };
        handle.set_fx(bad_fx);

        let mut output = [0.0; 512];
        engine.render(&mut output);

        assert!(engine.chorus_mix_smooth.is_finite());
        assert!(engine.delay_mix_smooth.is_finite());
        assert!(engine.reverb_mix_smooth.is_finite());
        assert!(engine.shimmer_mix_smooth.is_finite());
        assert!(output.iter().all(|s| s.is_finite()));
    }

    #[test]
    fn clear_fx_tails_and_panic_silence_fx_buffers() {
        let (mut engine, handle) = Engine::new(48_000.0);
        handle.set_fx(FxConfig {
            chorus_mix: 0.6,
            delay_mix: 0.6,
            delay_feedback: 0.85,
            reverb_mix: 0.8,
            ..FxConfig::default()
        });
        handle.note_on(60, 110);
        let mut buf = [0.0f32; 1024];
        for _ in 0..8 {
            engine.render(&mut buf);
        }
        handle.panic();
        engine.render(&mut buf);
        let max_after_panic = buf.iter().map(|s| s.abs()).fold(0.0f32, f32::max);
        assert!(
            max_after_panic < 1e-4,
            "expected FX tails silenced after panic, got {max_after_panic}"
        );

        handle.note_on(64, 110);
        for _ in 0..4 {
            engine.render(&mut buf);
        }
        handle.note_off(64);
        handle.clear_fx_tails();
        engine.render(&mut buf);
        assert!(buf.iter().all(|s| s.is_finite()));
    }

    #[test]
    fn engine_handle_non_finite_controls_do_not_poison_output() {
        let (mut engine, handle) = Engine::new(48_000.0);
        handle.mod_wheel(f32::NAN);
        handle.expression(f32::INFINITY);
        handle.filter_cutoff_scale(f32::NAN);
        handle.pitch_bend(f32::NEG_INFINITY);
        handle.looper_volume(f32::NAN);
        handle.media_set_volume(f32::INFINITY);
        handle.note_on(60, 110);

        let mut buf = [0.0_f32; 1024];
        engine.render(&mut buf);

        assert!(engine.mod_wheel.is_finite());
        assert!(engine.expression.is_finite());
        assert!(engine.filter_cutoff_scale.is_finite());
        assert!(engine.pitch_bend_semitones.is_finite());
        assert!(buf.iter().all(|s| s.is_finite()));
        assert!(
            buf.iter().any(|s| s.abs() > 1e-4),
            "Non-finite control inputs must not silence subsequent note output"
        );
    }

    #[test]
    fn split_mono_cue_routes_click_only_to_right_channel() {
        let (mut engine, handle) = Engine::new(48_000.0);
        handle.set_cue_routing(true, true, 120.0, 0.8);
        let mut buf = [0.0f32; 512 * 2];
        engine.render(&mut buf);
        let mut max_l = 0.0_f32;
        let mut max_r = 0.0_f32;
        for f in buf.as_chunks::<2>().0 {
            max_l = max_l.max(f[0].abs());
            max_r = max_r.max(f[1].abs());
        }
        assert!(
            max_l < 1e-5,
            "FOH Left channel must have zero click bleed, got {max_l}"
        );
        assert!(
            max_r > 0.05,
            "IEM Right cue channel must contain audible click, got {max_r}"
        );
    }

    #[test]
    fn master_gain_and_poly_scale_smooth_without_hard_step_clicks() {
        let (mut engine, handle) = Engine::new(48_000.0);
        handle.set_fx(FxConfig {
            master_gain: 0.5,
            reverb_mix: 0.0,
            chorus_mix: 0.0,
            delay_mix: 0.0,
            ..FxConfig::default()
        });
        handle.note_on(60, 110);

        let mut buf = [0.0f32; 512];
        for _ in 0..24 {
            engine.render(&mut buf);
        }
        assert!(
            (engine.master_gain_smooth - 0.5).abs() < 0.01,
            "expected master_gain_smooth settled near 0.5, got {}",
            engine.master_gain_smooth
        );

        let mut prev_l = buf[buf.len() - 2];
        let mut prev_r = buf[buf.len() - 1];
        handle.set_fx(FxConfig {
            master_gain: 2.5,
            reverb_mix: 0.0,
            chorus_mix: 0.0,
            delay_mix: 0.0,
            ..FxConfig::default()
        });
        engine.render(&mut buf);

        let mut max_delta = 0.0f32;
        for f in buf.as_chunks::<2>().0 {
            assert!(f[0].is_finite() && f[1].is_finite());
            max_delta = max_delta
                .max((f[0] - prev_l).abs())
                .max((f[1] - prev_r).abs());
            prev_l = f[0];
            prev_r = f[1];
        }
        assert!(
            engine.master_gain_smooth > 0.5 && engine.master_gain_smooth < 2.5,
            "expected smooth ramp, got {}",
            engine.master_gain_smooth
        );
        assert!(
            max_delta < 0.35,
            "expected bounded adjacent sample delta during master_gain jump, got {max_delta}"
        );

        for _ in 0..64 {
            engine.render(&mut buf);
        }
        assert!(
            (engine.master_gain_smooth - 2.5).abs() < 0.01,
            "expected master_gain_smooth converged near 2.5, got {}",
            engine.master_gain_smooth
        );
    }

    #[test]
    fn fx_transitions_clear_stale_buffers_and_avoid_discontinuities() {
        let (mut engine, handle) = Engine::new(48_000.0);
        handle.set_fx(FxConfig {
            chorus_mix: 0.6,
            delay_mix: 0.6,
            delay_ms: 340.0,
            delay_feedback: 0.8,
            reverb_mix: 0.8,
            rotary_speed: 0.7,
            drive_amount: 0.5,
            lofi_amount: 0.3,
            eq_low_db: 4.0,
            ..FxConfig::default()
        });
        handle.note_on(60, 110);

        let mut buf = [0.0f32; 1024];
        for _ in 0..10 {
            engine.render(&mut buf);
        }

        // Sweep delay time mid-note and verify finite, bounded sample-to-sample jumps
        let mut prev_l = buf[buf.len() - 2];
        let mut prev_r = buf[buf.len() - 1];
        handle.set_fx(FxConfig {
            chorus_mix: 0.6,
            delay_mix: 0.6,
            delay_ms: 180.0,
            delay_feedback: 0.8,
            reverb_mix: 0.8,
            rotary_speed: 0.7,
            drive_amount: 0.02,
            lofi_amount: 0.3,
            eq_low_db: 4.0,
            ..FxConfig::default()
        });
        engine.render(&mut buf);
        let mut max_delta = 0.0f32;
        for f in buf.as_chunks::<2>().0 {
            assert!(f[0].is_finite() && f[1].is_finite());
            max_delta = max_delta
                .max((f[0] - prev_l).abs())
                .max((f[1] - prev_r).abs());
            prev_l = f[0];
            prev_r = f[1];
        }
        assert!(
            max_delta < 0.5,
            "expected bounded delta during delay_ms/drive sweep, got {max_delta}"
        );

        // Turn FX off and release note; let smoothers drop below 0.002 so bypass clears buffers
        handle.note_off(60);
        handle.set_fx(FxConfig {
            chorus_mix: 0.0,
            delay_mix: 0.0,
            reverb_mix: 0.0,
            shimmer_mix: 0.0,
            rotary_speed: 0.0,
            drive_amount: 0.0,
            lofi_amount: 0.0,
            eq_low_db: 0.0,
            ..FxConfig::default()
        });
        for _ in 0..240 {
            engine.render(&mut buf);
        }
        assert!(engine.chorus_mix_smooth <= 0.002);
        assert!(engine.delay_mix_smooth <= 0.002);
        assert!(engine.reverb_mix_smooth <= 0.002);

        // Re-enable FX with silent input and verify zero stale buffer burst
        handle.set_fx(FxConfig {
            chorus_mix: 0.6,
            delay_mix: 0.6,
            delay_ms: 180.0,
            delay_feedback: 0.8,
            reverb_mix: 0.8,
            rotary_speed: 0.7,
            drive_amount: 0.02,
            lofi_amount: 0.3,
            eq_low_db: 4.0,
            ..FxConfig::default()
        });
        let mut max_after_reenable = 0.0f32;
        for _ in 0..6 {
            engine.render(&mut buf);
            for &s in &buf {
                assert!(s.is_finite());
                max_after_reenable = max_after_reenable.max(s.abs());
            }
        }
        assert!(
            max_after_reenable < 1e-4,
            "expected no stale audio burst after re-enabling bypassed FX, got {max_after_reenable}"
        );
    }

    #[test]
    fn swap_patch_preserve_fx_keeps_live_fx_and_master_gain() {
        let (mut engine, handle) = Engine::new(48_000.0);
        let initial_gen = engine.generation;
        let custom_fx = FxConfig {
            reverb_mix: 0.67,
            delay_mix: 0.41,
            eq_low_db: 3.5,
            eq_high_db: -2.0,
            master_gain: 2.15,
            ..FxConfig::default()
        };
        handle.set_fx(custom_fx);

        let next_patch = PatchState {
            name: "New Layer Patch".into(),
            layers: vec![LayerConfig {
                name: "Lead".into(),
                enabled: true,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Square)),
                ..Default::default()
            }],
            fx: FxConfig {
                reverb_mix: 0.0,
                delay_mix: 0.0,
                eq_low_db: 0.0,
                eq_high_db: 0.0,
                master_gain: 0.5,
                ..FxConfig::default()
            },
        };
        handle.swap_patch_preserve_fx(next_patch);

        let mut buf = [0.0f32; 64];
        engine.render(&mut buf);

        assert_eq!(engine.patch.name, "New Layer Patch");
        assert_eq!(engine.patch.layers[0].name, "Lead");
        assert_eq!(engine.generation, initial_gen.wrapping_add(1));
        assert!((engine.patch.fx.reverb_mix - 0.67).abs() < 1e-6);
        assert!((engine.patch.fx.delay_mix - 0.41).abs() < 1e-6);
        assert!((engine.patch.fx.eq_low_db - 3.5).abs() < 1e-6);
        assert!((engine.patch.fx.eq_high_db + 2.0).abs() < 1e-6);
        assert!((engine.patch.fx.master_gain - 2.15).abs() < 1e-6);
        handle.drain_garbage();
    }

    #[test]
    fn panic_stops_continuous_sources_while_preserving_patch_fx() {
        let (mut engine, handle) = Engine::new(48_000.0);
        handle.set_fx(FxConfig {
            reverb_mix: 0.55,
            ..FxConfig::default()
        });
        handle.set_drone(true, 48, 0.6, 1200.0);
        handle.looper_rec_play();
        handle.media_load(Arc::new(vec![0.4_f32; 4096]), 2, 48_000);

        let mut buf = [0.0_f32; 256];
        engine.render(&mut buf);
        assert!(engine.media.playing);

        handle.panic();
        engine.render(&mut buf);

        assert!(!engine.media.playing);
        assert!(buf.iter().all(|s| s.abs() < 1e-4));
        assert!((engine.patch.fx.reverb_mix - 0.55).abs() < 1e-6);
        handle.drain_garbage();
    }

    #[test]
    fn filter_resonance_clamps_finite_values_and_resets_non_finite_to_auto() {
        let (mut engine, handle) = Engine::new(48_000.0);
        let mut buf = [0.0_f32; 64];

        handle.filter_resonance(4.5);
        engine.render(&mut buf);
        assert!((engine.filter_resonance - 4.5).abs() < 1e-6);

        handle.filter_resonance(99.0);
        engine.render(&mut buf);
        assert!((engine.filter_resonance - 8.0).abs() < 1e-6);

        handle.filter_resonance(f32::NAN);
        engine.render(&mut buf);
        assert_eq!(engine.filter_resonance, 0.0);
    }
}

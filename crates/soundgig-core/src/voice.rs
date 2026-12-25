//! 64-voice zero-allocation polyphonic Rompler + Virtual Analog voice pool.
//!
//! Features:
//! - 4-point Catmull-Rom cubic Hermite interpolation for clean pitch shifting
//! - Crystal-clear SVF bypass when PCM filter is wide open (>= 17.5 kHz)
//! - Click-free 2ms microfade voice stealing (`steal_fade_l` / `steal_fade_r`)
//! - Smart damper/sustain pedal hierarchy (held keys protected over pedal tails)
//! - Studio Virtual Analog (VA) engine with 3-osc + 5-voice SuperSaw unison,
//!   punchy analog filter envelope, hard sync, portamento glide, and voice LFO.

use crate::dsp::{catmull_rom, finite_clamp, AdsrEnv, BiquadEq3, EnvStage, SvfFilter};
use crate::sgig::DecodedSample;
use std::f32::consts::TAU;
use std::sync::Arc;

pub const MAX_VOICES: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum VaWaveform {
    Saw,
    Square,
    Triangle,
    Sine,
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct VaPatchConfig {
    pub osc1: VaWaveform,
    pub osc2: VaWaveform,
    pub osc3: Option<VaWaveform>,
    pub r1: f32,
    pub r2: f32,
    pub r3: f32,
    pub gain1: f32,
    pub gain2: f32,
    pub gain3: f32,
    pub cutoff_hz: f32,
    pub q: f32,
    pub attack_s: f32,
    pub decay_s: f32,
    pub sustain: f32,
    pub release_s: f32,
    pub glide_s: f32,
    pub sync_slave: bool,
    pub is_percussive: bool,
    // Studio VA expression (backward compatible serde defaults)
    #[serde(default)]
    pub unison_detune: f32,
    #[serde(default)]
    pub filter_env_amt: f32,
    #[serde(default)]
    pub filter_env_decay_s: f32,
    #[serde(default)]
    pub lfo_rate_hz: f32,
    #[serde(default)]
    pub lfo_filter_depth: f32,
    #[serde(default)]
    pub lfo_pitch_depth: f32,
}

impl VaPatchConfig {
    pub fn from_waveform(waveform: VaWaveform) -> Self {
        Self {
            osc1: waveform,
            osc2: waveform,
            osc3: None,
            r1: 1.0,
            r2: 1.0045,
            r3: 0.5,
            gain1: 0.55,
            gain2: 0.35,
            gain3: 0.0,
            cutoff_hz: 6000.0,
            q: 1.0,
            attack_s: 0.008,
            decay_s: 1.8,
            sustain: 0.72,
            release_s: 0.35,
            glide_s: 0.0,
            sync_slave: false,
            is_percussive: false,
            unison_detune: 0.0,
            filter_env_amt: 0.0,
            filter_env_decay_s: 0.35,
            lfo_rate_hz: 0.0,
            lfo_filter_depth: 0.0,
            lfo_pitch_depth: 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub enum VoiceSourceKind {
    Pcm,
    Va(VaPatchConfig),
}

pub struct Voice {
    pub active: bool,
    pub held: bool,
    pub pedal_held: bool,
    pub sostenuto_held: bool,
    pub pedal_hold_samples: u64,
    pub midi_note: u8,
    pub layer_idx: u8,
    pub fx_bypass: bool,
    pub fx_send: f32,
    pub expression_enabled: bool,
    pub mod_wheel_enabled: bool,
    pub generation: u64,
    pub age_samples: u64,
    /// Optional automatic release time in samples (0 = disabled; used by one-shot SFX pads so looped SoundFont SFX never hang eternally)
    pub auto_release_samples: u64,

    // Sample playback state
    pub source_kind: VoiceSourceKind,
    pub sample_pcm: Option<Arc<Vec<i16>>>,
    pub sample_channels: usize,
    pub sample_frames: usize,
    pub loop_start: Option<usize>,
    pub loop_end: Option<usize>,
    pub pos: f64,
    pub phase_inc: f64,

    // VA Synth state (3-osc + 2 unison voices + glide + sync + filter env + LFO)
    pub va_phase1: f32,
    pub va_phase2: f32,
    pub va_phase3: f32,
    pub va_phase_u1: f32,
    pub va_phase_u2: f32,
    pub va_cur_freq: f32,
    pub va_target_freq: f32,
    pub va_glide_coeff: f32,
    pub va_sample_rate: f32,
    pub va_base_cutoff: f32,
    pub va_q: f32,
    pub va_fenv: f32,
    pub va_fenv_decay: f32,
    pub va_lfo_phase: f32,
    pub va_mod_counter: u8,

    // Gain, pan, envelope, filter
    pub gain: f32,
    pub pan_l: f32,
    pub pan_r: f32,
    pub pitch_bend_semitones: f32,
    pub bypass_filter: bool,
    pub env: AdsrEnv,
    pub filter: SvfFilter,
    pub filter_r: SvfFilter,
    pub hpf_coeff: f32,
    pub hpf_prev_x_l: f32,
    pub hpf_prev_x_r: f32,
    pub hpf_prev_y_l: f32,
    pub hpf_prev_y_r: f32,
    pub eq: BiquadEq3,

    // Click-free 2ms steal microfade
    pub steal_fade_l: f32,
    pub steal_fade_r: f32,
    pub steal_fade_step: f32,
    pub last_l: f32,
    pub last_r: f32,
}

impl Default for Voice {
    fn default() -> Self {
        Self {
            active: false,
            held: false,
            pedal_held: false,
            sostenuto_held: false,
            pedal_hold_samples: 0,
            midi_note: 60,
            layer_idx: 0,
            fx_bypass: false,
            fx_send: 1.0,
            expression_enabled: true,
            mod_wheel_enabled: true,
            generation: 0,
            age_samples: 0,
            auto_release_samples: 0,
            source_kind: VoiceSourceKind::Pcm,
            sample_pcm: None,
            sample_channels: 1,
            sample_frames: 0,
            loop_start: None,
            loop_end: None,
            pos: 0.0,
            phase_inc: 1.0,
            va_phase1: 0.0,
            va_phase2: 0.0,
            va_phase3: 0.0,
            va_phase_u1: 0.13,
            va_phase_u2: 0.61,
            va_cur_freq: 440.0,
            va_target_freq: 440.0,
            va_glide_coeff: 0.0,
            va_sample_rate: 48000.0,
            va_base_cutoff: 6000.0,
            va_q: 0.707,
            va_fenv: 0.0,
            va_fenv_decay: 0.999,
            va_lfo_phase: 0.0,
            va_mod_counter: 0,
            gain: 0.0,
            pan_l: 0.707,
            pan_r: 0.707,
            pitch_bend_semitones: 0.0,
            bypass_filter: true,
            env: AdsrEnv::default(),
            filter: SvfFilter::default(),
            filter_r: SvfFilter::default(),
            hpf_coeff: 0.0,
            hpf_prev_x_l: 0.0,
            hpf_prev_x_r: 0.0,
            hpf_prev_y_l: 0.0,
            hpf_prev_y_r: 0.0,
            eq: BiquadEq3::default(),
            steal_fade_l: 0.0,
            steal_fade_r: 0.0,
            steal_fade_step: 0.0,
            last_l: 0.0,
            last_r: 0.0,
        }
    }
}

impl Voice {
    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn start_pcm(
        &mut self,
        sample: &DecodedSample,
        midi_note: u8,
        played_note: i32,
        velocity: u8,
        layer_idx: u8,
        layer_gain: f32,
        pan: f32,
        cutoff_hz: f32,
        attack_s: f32,
        release_s: f32,
        sample_rate: f32,
        generation: u64,
    ) -> Option<Arc<Vec<i16>>> {
        self.prepare_steal_fade(sample_rate);
        self.active = true;
        self.held = true;
        self.pedal_held = false;
        self.sostenuto_held = false;
        self.pedal_hold_samples = 0;
        self.midi_note = midi_note;
        self.layer_idx = layer_idx;
        self.generation = generation;
        self.age_samples = 0;
        self.auto_release_samples = 0;
        self.va_sample_rate = sample_rate.max(8000.0);

        self.source_kind = VoiceSourceKind::Pcm;
        self.sample_channels = (sample.meta.channels as usize).clamp(1, 2);
        let max_frames = sample.pcm.len() / self.sample_channels;
        self.sample_frames = (sample.meta.frames as usize).min(max_frames);
        let displaced_pcm = self.sample_pcm.replace(Arc::clone(&sample.pcm));
        match (sample.meta.loop_start, sample.meta.loop_end) {
            (Some(ls), Some(le))
                if (le as usize) > (ls as usize) && (le as usize) <= self.sample_frames =>
            {
                self.loop_start = Some(ls as usize);
                self.loop_end = Some(le as usize);
            }
            _ => {
                self.loop_start = None;
                self.loop_end = None;
            }
        }
        self.pos = 0.0;

        let semitone_diff = played_note as f64 - sample.meta.root_note as f64;
        let pitch_ratio = 2.0_f64.powf(semitone_diff / 12.0);
        self.phase_inc = pitch_ratio * (sample.meta.sample_rate as f64 / sample_rate as f64);

        let vel_norm = (velocity as f32 / 127.0).clamp(0.05, 1.0);
        // Musical velocity curve with full dynamic presence
        self.gain = vel_norm.powf(1.12) * layer_gain * 0.84;
        self.set_pan(pan);

        let note_freq = 440.0 * 2.0_f32.powf((played_note as f32 - 69.0) / 12.0);
        // Preserve full sparkling studio PCM fidelity when cutoff is open (>= 17 kHz)
        if cutoff_hz >= 17000.0 {
            self.bypass_filter = true;
        } else {
            self.bypass_filter = false;
            let vel_cutoff = (cutoff_hz * (0.80 + 0.20 * vel_norm))
                .max(note_freq * 3.0)
                .clamp(200.0, 20000.0);
            self.filter.reset();
            self.filter_r.reset();
            // Flat Butterworth Q=0.707 prevents dulling passband highs
            self.filter.set_params(vel_cutoff, 0.707, sample_rate);
            self.filter_r.set_params(vel_cutoff, 0.707, sample_rate);
        }
        self.env
            .trigger(attack_s, 0.01, 1.0, release_s, sample_rate);
        displaced_pcm
    }

    #[inline]
    pub fn set_hpf(&mut self, hpf_hz: f32, sample_rate: f32) {
        self.hpf_prev_x_l = 0.0;
        self.hpf_prev_x_r = 0.0;
        self.hpf_prev_y_l = 0.0;
        self.hpf_prev_y_r = 0.0;
        if hpf_hz > 25.0 && sample_rate > 8000.0 {
            let fc = hpf_hz.clamp(25.0, 2000.0);
            let rc = 1.0 / (2.0 * std::f32::consts::PI * fc);
            let dt = 1.0 / sample_rate;
            self.hpf_coeff = (rc / (rc + dt)).clamp(0.0, 0.9995);
        } else {
            self.hpf_coeff = 0.0;
        }
    }

    #[inline]
    #[allow(clippy::too_many_arguments)]
    pub fn start_va(
        &mut self,
        cfg: VaPatchConfig,
        midi_note: u8,
        played_note: i32,
        velocity: u8,
        layer_idx: u8,
        layer_gain: f32,
        pan: f32,
        prev_note_freq: Option<f32>,
        sample_rate: f32,
        generation: u64,
    ) -> Option<Arc<Vec<i16>>> {
        self.prepare_steal_fade(sample_rate);
        self.active = true;
        self.held = true;
        self.pedal_held = false;
        self.sostenuto_held = false;
        self.pedal_hold_samples = 0;
        self.midi_note = midi_note;
        self.layer_idx = layer_idx;
        self.generation = generation;
        self.age_samples = 0;
        self.auto_release_samples = 0;
        self.va_sample_rate = sample_rate.max(8000.0);

        self.source_kind = VoiceSourceKind::Va(cfg);
        let displaced_pcm = self.sample_pcm.take();
        let target_freq = 440.0 * 2.0_f32.powf((played_note as f32 - 69.0) / 12.0);
        self.va_phase1 = 0.0;
        self.va_phase2 = if cfg.sync_slave { 0.0 } else { 0.37 };
        self.va_phase3 = 0.19;
        self.va_phase_u1 = 0.13;
        self.va_phase_u2 = 0.61;
        self.va_target_freq = target_freq;
        self.va_sample_rate = sample_rate.max(8000.0);
        self.va_lfo_phase = 0.0;
        self.va_mod_counter = 0;
        if cfg.glide_s > 0.001 {
            self.va_cur_freq = prev_note_freq.unwrap_or(target_freq);
            self.va_glide_coeff = (-1.0 / (cfg.glide_s * self.va_sample_rate).max(1.0)).exp();
        } else {
            self.va_cur_freq = target_freq;
            self.va_glide_coeff = 0.0;
        }

        let is_pure_sine = cfg.osc1 == VaWaveform::Sine
            && (cfg.osc2 == VaWaveform::Sine || cfg.gain2 <= 0.001)
            && (cfg.osc3.is_none() || cfg.osc3 == Some(VaWaveform::Sine) || cfg.gain3 <= 0.001)
            && cfg.unison_detune <= 0.0001;

        let vel_norm = (velocity as f32 / 127.0).clamp(0.05, 1.0);
        let unison_g = if cfg.unison_detune > 0.0001 {
            0.32
        } else {
            0.0
        };
        let sum_g = (cfg.gain1 + cfg.gain2 + cfg.gain3 + unison_g).max(0.45);
        self.gain = (vel_norm.powf(1.18) * layer_gain * 0.48) / sum_g.sqrt();
        self.set_pan(pan);

        self.filter.reset();
        self.filter_r.reset();
        self.bypass_filter = is_pure_sine;
        if is_pure_sine {
            self.va_base_cutoff = 19500.0;
            self.va_q = 0.707;
            self.va_fenv = 0.0;
        } else {
            let vel_cutoff = (cfg.cutoff_hz * (0.48 + 0.52 * vel_norm))
                .max(target_freq * 1.4)
                .clamp(160.0, 18500.0);
            let q = (cfg.q.clamp(0.5, 6.0) * 0.65 + 0.35).clamp(0.707, 4.8);
            self.va_base_cutoff = vel_cutoff;
            self.va_q = q;
            self.va_fenv = 1.0;
            let fdec_samples = (cfg.filter_env_decay_s.max(0.04) * self.va_sample_rate) / 16.0;
            self.va_fenv_decay = (-4.5 / fdec_samples.max(1.0)).exp();
            let start_fc = (vel_cutoff + cfg.filter_env_amt * vel_norm).clamp(160.0, 19000.0);
            self.filter.set_params(start_fc, q, sample_rate);
            self.filter_r.set_params(start_fc, q, sample_rate);
        }

        let min_att = if is_pure_sine {
            0.012_f32.max(0.65 / target_freq.max(20.0))
        } else {
            0.003
        };
        let att = cfg.attack_s.max(min_att);
        let (dec, sus) = if cfg.is_percussive {
            ((cfg.decay_s * 0.45).max(0.08), 0.0)
        } else {
            (cfg.decay_s.max(0.05), cfg.sustain.clamp(0.05, 1.0))
        };
        self.env
            .trigger(att, dec, sus, cfg.release_s.max(0.02), sample_rate);
        displaced_pcm
    }

    fn prepare_steal_fade(&mut self, sample_rate: f32) {
        if self.active {
            self.steal_fade_l = self.last_l;
            self.steal_fade_r = self.last_r;
            // 2.0ms linear fadeout to zero
            self.steal_fade_step = 1.0 / (0.002 * sample_rate).max(16.0);
        } else {
            self.steal_fade_l = 0.0;
            self.steal_fade_r = 0.0;
            self.steal_fade_step = 0.0;
        }
    }

    fn set_pan(&mut self, pan: f32) {
        let p = (finite_clamp(pan, -1.0, 1.0, 0.0) + 1.0) * 0.5 * std::f32::consts::FRAC_PI_2;
        self.pan_l = p.cos();
        self.pan_r = p.sin();
    }

    #[inline]
    pub fn take_finished_pcm(&mut self) -> Option<Arc<Vec<i16>>> {
        if !self.active && self.sample_pcm.is_some() {
            self.sample_pcm.take()
        } else {
            None
        }
    }

    #[inline(always)]
    pub fn render_sample(
        &mut self,
        pitch_bend_ratio: f64,
        mod_vib_mul: f64,
        fast_interp: bool,
    ) -> (f32, f32) {
        if !self.active {
            return (0.0, 0.0);
        }
        self.age_samples += 1;

        if self.auto_release_samples > 0
            && self.held
            && self.age_samples >= self.auto_release_samples
        {
            self.held = false;
            self.env.release();
        }

        // studio pcm-processor.js natural acoustic damper-pedal decay:
        // held pedal notes decay gently and release musically after 8s (6s for bg layers)
        // instead of stacking infinitely and muddying chords.
        if (self.pedal_held || self.sostenuto_held)
            && !self.held
            && self.env.stage == EnvStage::Sustain
        {
            self.pedal_hold_samples += 1;
            let sr = self.va_sample_rate.max(8000.0);
            let is_bg = self.layer_idx > 0;
            let max_hold_samples = ((if is_bg { 6.0 } else { 8.5 }) * sr) as u64;
            if self.pedal_hold_samples >= max_hold_samples {
                self.pedal_held = false;
                self.sostenuto_held = false;
                self.env.release();
            } else {
                // Smooth exponential damper decay (~14s tau for lead, ~10s tau for bg layers)
                let tau_samples = (if is_bg { 10.5 } else { 14.5 }) * sr;
                let coeff = 1.0 - (1.0 / tau_samples);
                self.env.level = (self.env.level * coeff).max(0.015);
            }
        }

        let env_val = self.env.next();
        if self.env.stage == EnvStage::Idle {
            self.active = false;
            // Leave `sample_pcm` for the Engine to hand off to the off-thread GC queue
            // so `Arc<Vec<i16>>` is never dropped inside the real-time audio callback.
            self.last_l = 0.0;
            self.last_r = 0.0;
            return (0.0, 0.0);
        }

        let eff_pitch = pitch_bend_ratio * mod_vib_mul;
        let (mut l, mut r) = match self.source_kind {
            VoiceSourceKind::Pcm => self.render_pcm(eff_pitch, fast_interp),
            VoiceSourceKind::Va(cfg) => self.render_va(cfg, eff_pitch as f32),
        };

        // True stereo SVF filtering (bypassed when open for pristine studio PCM)
        if !self.bypass_filter {
            l = self.filter.process_lp(l);
            r = self.filter_r.process_lp(r);
        }

        // Optional per-layer 1-pole stereo HPF (zero-alloc, RT-safe, bypassed when <= 25 Hz)
        if self.hpf_coeff > 0.0 {
            let mut y_l = self.hpf_coeff * (self.hpf_prev_y_l + l - self.hpf_prev_x_l);
            if y_l.abs() < 1e-20 {
                y_l = 0.0;
            }
            self.hpf_prev_x_l = l;
            self.hpf_prev_y_l = y_l;
            l = y_l;
            let mut y_r = self.hpf_coeff * (self.hpf_prev_y_r + r - self.hpf_prev_x_r);
            if y_r.abs() < 1e-20 {
                y_r = 0.0;
            }
            self.hpf_prev_x_r = r;
            self.hpf_prev_y_r = y_r;
            r = y_r;
        }

        // Optional per-layer 3-band EQ (zero-alloc, exact identity bypass when flat)
        (l, r) = self.eq.process(l, r);

        let amp = env_val * self.gain;
        l *= amp * self.pan_l;
        r *= amp * self.pan_r;

        // Mix in click-free steal microfade if this voice was stolen
        if self.steal_fade_step > 0.0 {
            l += self.steal_fade_l;
            r += self.steal_fade_r;
            let decay = (1.0 - self.steal_fade_step).max(0.0);
            self.steal_fade_l *= decay;
            self.steal_fade_r *= decay;
            if self.steal_fade_l.abs() < 1e-5 && self.steal_fade_r.abs() < 1e-5 {
                self.steal_fade_l = 0.0;
                self.steal_fade_r = 0.0;
                self.steal_fade_step = 0.0;
            }
        }

        self.last_l = l;
        self.last_r = r;
        (l, r)
    }

    #[inline(always)]
    fn render_pcm(&mut self, pitch_bend_ratio: f64, fast_interp: bool) -> (f32, f32) {
        const INV_I16: f32 = 1.0 / 32768.0;
        let Some(ref pcm) = self.sample_pcm else {
            self.active = false;
            return (0.0, 0.0);
        };
        if self.sample_frames < 4 {
            self.active = false;
            return (0.0, 0.0);
        }

        let frames = self.sample_frames;
        let has_valid_loop = match (self.loop_start, self.loop_end) {
            (Some(ls), Some(le)) if le > ls && le <= frames => {
                if self.pos >= le as f64 {
                    let loop_len = (le - ls) as f64;
                    self.pos = ls as f64 + ((self.pos - ls as f64) % loop_len);
                }
                true
            }
            _ => false,
        };

        let idx = self.pos as usize;
        if (!has_valid_loop && idx >= frames - 1) || idx >= frames {
            self.active = false;
            return (0.0, 0.0);
        }

        let i1 = idx.min(frames - 1);
        let frac = (self.pos - i1 as f64) as f32;

        // Fast linear interpolation under heavy polyphony (>16 voices) or near-unity pitch
        // (saves ~3x CPU & memory reads on ARM64 during 4-layer Combi glissandos).
        let use_linear = fast_interp || (self.phase_inc - 1.0).abs() < 0.12;
        let (l, r) = if use_linear {
            let i2 = if let (Some(ls), Some(le)) = (self.loop_start, self.loop_end) {
                if le > ls && le <= frames && i1 >= ls && i1 < le {
                    if i1 + 1 >= le {
                        ls
                    } else {
                        i1 + 1
                    }
                } else {
                    (i1 + 1).min(frames - 1)
                }
            } else {
                (i1 + 1).min(frames - 1)
            };
            if self.sample_channels == 1 {
                let a = pcm[i1] as f32;
                let b = pcm[i2] as f32;
                let s = (a + (b - a) * frac) * INV_I16;
                (s, s)
            } else {
                let a_l = pcm[i1 * 2] as f32;
                let b_l = pcm[i2 * 2] as f32;
                let a_r = pcm[i1 * 2 + 1] as f32;
                let b_r = pcm[i2 * 2 + 1] as f32;
                (
                    (a_l + (b_l - a_l) * frac) * INV_I16,
                    (a_r + (b_r - a_r) * frac) * INV_I16,
                )
            }
        } else {
            let (i0, i2, i3) = if let (Some(ls), Some(le)) = (self.loop_start, self.loop_end) {
                if le > ls && le <= frames && i1 >= ls && i1 < le {
                    let loop_len = le - ls;
                    let prev = if i1 == ls { le - 1 } else { i1 - 1 };
                    let n1 = ls + ((i1 + 1 - ls) % loop_len);
                    let n2 = ls + ((i1 + 2 - ls) % loop_len);
                    (prev, n1, n2)
                } else {
                    (
                        i1.saturating_sub(1),
                        (i1 + 1).min(frames - 1),
                        (i1 + 2).min(frames - 1),
                    )
                }
            } else {
                (
                    i1.saturating_sub(1),
                    (i1 + 1).min(frames - 1),
                    (i1 + 2).min(frames - 1),
                )
            };

            if self.sample_channels == 1 {
                let s = catmull_rom(
                    pcm[i0] as f32,
                    pcm[i1] as f32,
                    pcm[i2] as f32,
                    pcm[i3] as f32,
                    frac,
                ) * INV_I16;
                (s, s)
            } else {
                let s_l = catmull_rom(
                    pcm[i0 * 2] as f32,
                    pcm[i1 * 2] as f32,
                    pcm[i2 * 2] as f32,
                    pcm[i3 * 2] as f32,
                    frac,
                ) * INV_I16;
                let s_r = catmull_rom(
                    pcm[i0 * 2 + 1] as f32,
                    pcm[i1 * 2 + 1] as f32,
                    pcm[i2 * 2 + 1] as f32,
                    pcm[i3 * 2 + 1] as f32,
                    frac,
                ) * INV_I16;
                (s_l, s_r)
            }
        };

        self.pos += self.phase_inc * pitch_bend_ratio;
        (l, r)
    }

    #[inline(always)]
    fn render_va(&mut self, cfg: VaPatchConfig, pitch_bend_ratio: f32) -> (f32, f32) {
        if self.va_glide_coeff > 0.0 {
            self.va_cur_freq = self.va_target_freq
                + (self.va_cur_freq - self.va_target_freq) * self.va_glide_coeff;
        }

        // Control-rate (every 16 samples) filter envelope + LFO update
        let mut lfo_pitch_mul = 1.0_f32;
        if cfg.lfo_rate_hz > 0.01 || cfg.filter_env_amt.abs() > 5.0 {
            if cfg.lfo_rate_hz > 0.01 {
                self.va_lfo_phase =
                    (self.va_lfo_phase + cfg.lfo_rate_hz / self.va_sample_rate) % 1.0;
                if cfg.lfo_pitch_depth > 0.0001 {
                    let vib = (self.va_lfo_phase * TAU).sin();
                    lfo_pitch_mul = 1.0 + vib * cfg.lfo_pitch_depth;
                }
            }
            if !self.bypass_filter && (self.va_mod_counter & 15) == 0 {
                self.va_fenv *= self.va_fenv_decay;
                let lfo_fc = if cfg.lfo_filter_depth > 1.0 {
                    (self.va_lfo_phase * TAU).sin() * cfg.lfo_filter_depth
                } else {
                    0.0
                };
                let fc = (self.va_base_cutoff + self.va_fenv * cfg.filter_env_amt + lfo_fc)
                    .clamp(120.0, 19000.0);
                self.filter.set_params(fc, self.va_q, self.va_sample_rate);
                self.filter_r.set_params(fc, self.va_q, self.va_sample_rate);
            }
            self.va_mod_counter = self.va_mod_counter.wrapping_add(1);
        }

        let f_base = self.va_cur_freq * pitch_bend_ratio * lfo_pitch_mul / self.va_sample_rate;
        let inc1 = f_base * cfg.r1;
        let inc2 = f_base * cfg.r2;
        let inc3 = f_base * cfg.r3;

        let s1 = eval_wave(cfg.osc1, self.va_phase1, inc1) * cfg.gain1;
        let s2 = eval_wave(cfg.osc2, self.va_phase2, inc2) * cfg.gain2;
        let s3 = match cfg.osc3 {
            Some(wf3) if cfg.gain3 > 0.001 => eval_wave(wf3, self.va_phase3, inc3) * cfg.gain3,
            _ => 0.0,
        };

        let next_p1 = self.va_phase1 + inc1;
        if cfg.sync_slave && next_p1 >= 1.0 && inc1 > 0.0 {
            let overshot = next_p1 % 1.0;
            self.va_phase1 = overshot;
            self.va_phase2 = (overshot * (cfg.r2 / cfg.r1.max(0.01))) % 1.0;
        } else {
            self.va_phase1 = next_p1 % 1.0;
            self.va_phase2 = (self.va_phase2 + inc2) % 1.0;
        }
        self.va_phase3 = (self.va_phase3 + inc3) % 1.0;

        // Stereo SuperSaw / Analog Unison voice pair
        let (u_l, u_r) = if cfg.unison_detune > 0.0001 {
            let inc_u1 = inc1 * (1.0 - cfg.unison_detune);
            let inc_u2 = inc1 * (1.0 + cfg.unison_detune * 1.08);
            let su1 = eval_wave(cfg.osc1, self.va_phase_u1, inc_u1) * 0.28;
            let su2 = eval_wave(cfg.osc1, self.va_phase_u2, inc_u2) * 0.28;
            self.va_phase_u1 = (self.va_phase_u1 + inc_u1) % 1.0;
            self.va_phase_u2 = (self.va_phase_u2 + inc_u2) % 1.0;
            (su1 * 1.15 + su2 * 0.35, su2 * 1.15 + su1 * 0.35)
        } else {
            (0.0, 0.0)
        };

        let is_pure_sine = cfg.osc1 == VaWaveform::Sine
            && (cfg.osc2 == VaWaveform::Sine || cfg.gain2 <= 0.001)
            && (cfg.osc3.is_none() || cfg.osc3 == Some(VaWaveform::Sine) || cfg.gain3 <= 0.001)
            && cfg.unison_detune <= 0.0001;
        if is_pure_sine {
            let mono = s1 + s2 + s3;
            (mono, mono)
        } else {
            // Lush stereo analog width across oscillators + unison pair
            (
                s1 * 0.90 + s2 * 1.10 + s3 + u_l,
                s1 * 1.10 + s2 * 0.90 + s3 + u_r,
            )
        }
    }
}

#[inline(always)]
fn poly_blep(t: f32, dt: f32) -> f32 {
    if dt <= 0.0 {
        return 0.0;
    }
    if t < dt {
        let x = t / dt;
        x + x - x * x - 1.0
    } else if t > 1.0 - dt {
        let x = (t - 1.0) / dt;
        x * x + x + x + 1.0
    } else {
        0.0
    }
}

#[inline(always)]
fn eval_wave(wf: VaWaveform, phase: f32, dt: f32) -> f32 {
    match wf {
        VaWaveform::Saw => (2.0 * phase - 1.0) - poly_blep(phase, dt),
        VaWaveform::Square => {
            let mut y = if phase < 0.5 { 0.85 } else { -0.85 };
            y += poly_blep(phase, dt);
            y -= poly_blep((phase + 0.5) % 1.0, dt);
            y
        }
        VaWaveform::Triangle => 1.0 - 4.0 * (phase - 0.5).abs(),
        VaWaveform::Sine => (phase * TAU).sin(),
    }
}

/// Allocate a voice index using smart MainStage/damper hierarchy:
/// 1. Inactive voice
/// 2. Releasing voice with lowest envelope level
/// 3. Pedal-held (unheld by finger) oldest voice
/// 4. Oldest active voice
pub fn allocate_voice(voices: &mut [Voice; MAX_VOICES]) -> usize {
    if let Some((idx, _)) = voices.iter().enumerate().find(|(_, v)| !v.active) {
        return idx;
    }

    // Releasing voice with lowest amplitude
    if let Some((idx, _)) = voices
        .iter()
        .enumerate()
        .filter(|(_, v)| v.env.stage == EnvStage::Release)
        .min_by(|(_, a), (_, b)| a.env.level.total_cmp(&b.env.level))
    {
        return idx;
    }

    // Unheld pedal tail (oldest first)
    if let Some((idx, _)) = voices
        .iter()
        .enumerate()
        .filter(|(_, v)| !v.held && v.pedal_held)
        .max_by_key(|(_, v)| v.age_samples)
    {
        return idx;
    }

    // Oldest overall
    voices
        .iter()
        .enumerate()
        .max_by_key(|(_, v)| v.age_samples)
        .map(|(i, _)| i)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sgig::{DecodedSample, SampleCodec, SampleEntryMeta};

    fn make_sine_sample(
        frames: usize,
        loop_start: Option<u32>,
        loop_end: Option<u32>,
    ) -> DecodedSample {
        let pcm: Vec<i16> = (0..frames)
            .map(|i| (((i as f32) * 0.2).sin() * 16_000.0) as i16)
            .collect();
        DecodedSample {
            meta: SampleEntryMeta {
                name: "loop_test".into(),
                root_note: 60,
                key_low: 0,
                key_high: 127,
                vel_low: 1,
                vel_high: 127,
                sample_rate: 48_000,
                channels: 1,
                frames: frames as u32,
                loop_start,
                loop_end,
                codec: SampleCodec::Pcm16,
                data_offset: 0,
                data_len: (frames * 2) as u64,
            },
            pcm: Arc::new(pcm),
        }
    }

    #[test]
    fn sample_voice_keeps_looping_when_loop_end_equals_sample_frames() {
        let frames = 64;
        let sample = make_sine_sample(frames, Some(16), Some(frames as u32));

        // Exercise both linear (unity pitch) and Catmull-Rom cubic (pitched up) paths
        for &(note, fast_interp) in &[(60_u8, true), (67_u8, false)] {
            let mut voice = Voice::default();
            voice.start_pcm(
                &sample,
                note,
                note as i32,
                110,
                0,
                1.0,
                0.0,
                18_000.0,
                0.001,
                0.2,
                48_000.0,
                1,
            );

            let mut non_zero_after_loop = 0usize;
            for step in 0..(frames * 6) {
                let (l, r) = voice.render_sample(1.0, 1.0, fast_interp);
                assert!(
                    l.is_finite() && r.is_finite(),
                    "non-finite output at step {step}"
                );
                if step >= frames * 2 && (l.abs() > 1e-4 || r.abs() > 1e-4) {
                    non_zero_after_loop += 1;
                }
            }
            assert!(
                voice.active,
                "looping voice with loop_end == sample_frames died prematurely (note={note}, fast_interp={fast_interp})"
            );
            assert!(
                non_zero_after_loop > frames,
                "expected continuous looped audio past sample_frames (note={note}, fast_interp={fast_interp})"
            );
        }
    }

    #[test]
    fn unlooped_sample_voice_deactivates_at_end_of_sample() {
        let frames = 32;
        let sample = make_sine_sample(frames, None, None);
        let mut voice = Voice::default();
        voice.start_pcm(
            &sample, 60, 60, 110, 0, 1.0, 0.0, 18_000.0, 0.001, 0.2, 48_000.0, 1,
        );
        for _ in 0..(frames + 4) {
            let _ = voice.render_sample(1.0, 1.0, true);
        }
        assert!(
            !voice.active,
            "unlooped voice must deactivate after sample ends"
        );
    }
}

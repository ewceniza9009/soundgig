//! Zero-allocation real-time studio DSP building blocks for SoundGig.
//!
//! Includes:
//! - Catmull-Rom 4-point cubic Hermite interpolation
//! - TPT State-Variable Filter (LP / BP / HP)
//! - DAHDSR Envelope
//! - Phase 3 Studio FX Rack: Tube Drive, Tape Saturation, Lo-Fi Vinyl Wobble,
//!   Formant Talkbox, 4-Stage Stereo Phaser, Leslie Rotary Speaker, Auto-Pan,
//!   Tremolo, Stereo Width, Studio Glue Compressor, 3-Band Master EQ,
//!   Juno Dual-BBD Stereo Chorus, Analog Ping-Pong Delay, and 8-Comb Freeverb
//!   Concert Hall with +1-Octave Worship Shimmer.

use std::f32::consts::{PI, TAU};

/// Shared master-gain ceiling for every SoundGig host (Web Audio, WASAPI, Oboe).
pub const MAX_MASTER_GAIN: f32 = 3.4;

/// Clamp an untrusted `f32` to `[lo, hi]`, substituting `fallback` for `NaN` or `±Inf`.
#[inline]
pub fn finite_clamp(v: f32, lo: f32, hi: f32, fallback: f32) -> f32 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        fallback
    }
}

/// Sanitize every field of an untrusted [`FxConfig`] in place so `NaN`/`±Inf` and
/// out-of-range values can never enter the real-time DSP chain.
#[inline]
pub fn sanitize_fx(cfg: &mut FxConfig) {
    cfg.drive_amount = finite_clamp(cfg.drive_amount, 0.0, 1.0, 0.0);
    cfg.tremolo_depth = finite_clamp(cfg.tremolo_depth, 0.0, 1.0, 0.0);
    cfg.tremolo_hz = finite_clamp(cfg.tremolo_hz, 0.2, 20.0, 4.5);
    cfg.chorus_mix = finite_clamp(cfg.chorus_mix, 0.0, 1.0, 0.0);
    cfg.delay_mix = finite_clamp(cfg.delay_mix, 0.0, 1.0, 0.0);
    cfg.delay_ms = finite_clamp(cfg.delay_ms, 20.0, 1800.0, 340.0);
    cfg.delay_feedback = finite_clamp(cfg.delay_feedback, 0.0, 0.92, 0.30);
    cfg.reverb_mix = finite_clamp(cfg.reverb_mix, 0.0, 1.0, 0.12);
    cfg.reverb_decay = finite_clamp(cfg.reverb_decay, 0.1, 0.96, 0.72);
    cfg.reverb_predelay_ms = finite_clamp(cfg.reverb_predelay_ms, 0.0, 100.0, 18.0);
    cfg.reverb_damping = finite_clamp(cfg.reverb_damping, 0.05, 0.85, 0.42);
    cfg.shimmer_mix = finite_clamp(cfg.shimmer_mix, 0.0, 1.0, 0.0);
    cfg.stereo_width = finite_clamp(cfg.stereo_width, 0.0, 2.0, 1.0);
    cfg.master_gain = finite_clamp(cfg.master_gain, 0.0, MAX_MASTER_GAIN, 2.85056);
    cfg.eq_low_db = finite_clamp(cfg.eq_low_db, -15.0, 15.0, 0.0);
    cfg.eq_mid_db = finite_clamp(cfg.eq_mid_db, -15.0, 15.0, 0.0);
    cfg.eq_high_db = finite_clamp(cfg.eq_high_db, -15.0, 15.0, 0.0);
    cfg.phaser_mix = finite_clamp(cfg.phaser_mix, 0.0, 1.0, 0.0);
    cfg.rotary_speed = finite_clamp(cfg.rotary_speed, 0.0, 1.0, 0.0);
    cfg.autopan_depth = finite_clamp(cfg.autopan_depth, 0.0, 1.0, 0.0);
    cfg.autopan_hz = finite_clamp(cfg.autopan_hz, 0.2, 8.0, 1.2);
    cfg.tape_sat = finite_clamp(cfg.tape_sat, 0.0, 1.0, 0.0);
    cfg.lofi_amount = finite_clamp(cfg.lofi_amount, 0.0, 1.0, 0.0);
    cfg.comp_amount = finite_clamp(cfg.comp_amount, 0.0, 1.0, 0.0);
    cfg.comp_release_ms = finite_clamp(cfg.comp_release_ms, 20.0, 1000.0, 140.0);
    cfg.formant_mix = finite_clamp(cfg.formant_mix, 0.0, 1.0, 0.0);
}

/// 4-point Catmull-Rom cubic Hermite interpolation.
#[inline(always)]
pub fn catmull_rom(y0: f32, y1: f32, y2: f32, y3: f32, t: f32) -> f32 {
    let t2 = t * t;
    let t3 = t2 * t;
    0.5 * ((2.0 * y1)
        + (-y0 + y2) * t
        + (2.0 * y0 - 5.0 * y1 + 4.0 * y2 - y3) * t2
        + (-y0 + 3.0 * y1 - 3.0 * y2 + y3) * t3)
}

/// Soft-clipper safety limiter (transparent below 0.85, smooth ceiling at ~0.985).
#[inline(always)]
pub fn soft_limit(x: f32) -> f32 {
    if !x.is_finite() {
        return 0.0;
    }
    let ax = x.abs();
    if ax <= 0.85 {
        x
    } else {
        let excess = ax - 0.85;
        let shaped = 0.85 + 0.13 * (excess / (1.0 + excess * 7.692_307_5));
        x.signum() * shaped.min(0.985)
    }
}

/// Topology-Preserving Transform (TPT) State-Variable Filter (LP / BP / HP).
#[derive(Debug, Clone, Copy)]
pub struct SvfFilter {
    ic1eq: f32,
    ic2eq: f32,
    g: f32,
    k: f32,
    a1: f32,
    a2: f32,
    a3: f32,
}

impl Default for SvfFilter {
    fn default() -> Self {
        let mut f = Self {
            ic1eq: 0.0,
            ic2eq: 0.0,
            g: 0.0,
            k: 1.414,
            a1: 0.0,
            a2: 0.0,
            a3: 0.0,
        };
        f.set_params(18000.0, 0.707, 48000.0);
        f
    }
}

impl SvfFilter {
    #[inline]
    pub fn reset(&mut self) {
        self.ic1eq = 0.0;
        self.ic2eq = 0.0;
    }

    #[inline]
    pub fn set_params(&mut self, cutoff_hz: f32, q: f32, sample_rate: f32) {
        let fc = finite_clamp(cutoff_hz, 20.0, sample_rate * 0.45, 1000.0);
        let q_clamped = finite_clamp(q, 0.5, 18.0, 0.707);
        self.g = (PI * fc / sample_rate).tan();
        self.k = 1.0 / q_clamped;
        self.a1 = 1.0 / (1.0 + self.g * (self.g + self.k));
        self.a2 = self.g * self.a1;
        self.a3 = self.g * self.a2;
    }

    #[inline(always)]
    pub fn process_lp(&mut self, v0: f32) -> f32 {
        let v3 = v0 - self.ic2eq;
        let v1 = self.a1 * self.ic1eq + self.a2 * v3;
        let v2 = self.ic2eq + self.a2 * self.ic1eq + self.a3 * v3;
        self.ic1eq = 2.0 * v1 - self.ic1eq;
        self.ic2eq = 2.0 * v2 - self.ic2eq;
        if self.ic1eq.abs() < 1e-20 {
            self.ic1eq = 0.0;
        }
        if self.ic2eq.abs() < 1e-20 {
            self.ic2eq = 0.0;
        }
        v2
    }

    #[inline(always)]
    pub fn process_bp(&mut self, v0: f32) -> f32 {
        let v3 = v0 - self.ic2eq;
        let v1 = self.a1 * self.ic1eq + self.a2 * v3;
        let v2 = self.ic2eq + self.a2 * self.ic1eq + self.a3 * v3;
        self.ic1eq = 2.0 * v1 - self.ic1eq;
        self.ic2eq = 2.0 * v2 - self.ic2eq;
        if self.ic1eq.abs() < 1e-20 {
            self.ic1eq = 0.0;
        }
        if self.ic2eq.abs() < 1e-20 {
            self.ic2eq = 0.0;
        }
        v1
    }
}

/// DAHDSR Envelope state machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvStage {
    Idle,
    Attack,
    Decay,
    Sustain,
    Release,
}

#[derive(Debug, Clone, Copy)]
pub struct AdsrEnv {
    pub stage: EnvStage,
    pub level: f32,
    attack_inc: f32,
    decay_coeff: f32,
    sustain: f32,
    release_coeff: f32,
}

impl Default for AdsrEnv {
    fn default() -> Self {
        Self {
            stage: EnvStage::Idle,
            level: 0.0,
            attack_inc: 0.01,
            decay_coeff: 0.999,
            sustain: 0.8,
            release_coeff: 0.999,
        }
    }
}

impl AdsrEnv {
    pub fn trigger(&mut self, attack_s: f32, decay_s: f32, sustain: f32, release_s: f32, sr: f32) {
        self.stage = EnvStage::Attack;
        self.level = 0.0;
        let att_samples = (attack_s.max(0.001) * sr).max(1.0);
        self.attack_inc = 1.0 / att_samples;
        let dec_samples = (decay_s.max(0.005) * sr).max(1.0);
        self.decay_coeff = (-4.5 / dec_samples).exp();
        self.sustain = sustain.clamp(0.0, 1.0);
        let rel_samples = (release_s.max(0.005) * sr).max(1.0);
        self.release_coeff = (-6.0 / rel_samples).exp();
    }

    #[inline]
    pub fn release(&mut self) {
        if self.stage != EnvStage::Idle {
            self.stage = EnvStage::Release;
        }
    }

    #[inline(always)]
    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> f32 {
        match self.stage {
            EnvStage::Idle => 0.0,
            EnvStage::Attack => {
                self.level += self.attack_inc;
                if self.level >= 1.0 {
                    self.level = 1.0;
                    self.stage = EnvStage::Decay;
                }
                self.level
            }
            EnvStage::Decay => {
                self.level = self.sustain + (self.level - self.sustain) * self.decay_coeff;
                if (self.level - self.sustain).abs() < 1e-4 {
                    self.level = self.sustain;
                    self.stage = EnvStage::Sustain;
                }
                self.level
            }
            EnvStage::Sustain => self.level,
            EnvStage::Release => {
                self.level *= self.release_coeff;
                if self.level < 1e-4 {
                    self.level = 0.0;
                    self.stage = EnvStage::Idle;
                }
                self.level
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Master / Send Effects (Pre-allocated buffers, zero RT allocation)
// ---------------------------------------------------------------------------

fn default_autopan_hz() -> f32 {
    1.2
}

fn default_reverb_predelay_ms() -> f32 {
    18.0
}

fn default_reverb_damping() -> f32 {
    0.42
}

fn default_comp_release_ms() -> f32 {
    140.0
}

#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct FxConfig {
    pub drive_amount: f32,
    pub tremolo_depth: f32,
    pub tremolo_hz: f32,
    pub chorus_mix: f32,
    pub delay_mix: f32,
    pub delay_ms: f32,
    pub delay_feedback: f32,
    pub reverb_mix: f32,
    pub reverb_decay: f32,
    #[serde(default = "default_reverb_predelay_ms")]
    pub reverb_predelay_ms: f32,
    #[serde(default = "default_reverb_damping")]
    pub reverb_damping: f32,
    pub shimmer_mix: f32,
    pub stereo_width: f32,
    pub master_gain: f32,
    // Phase 3 Studio FX Parity (backward compatible defaults for .sgigset)
    #[serde(default)]
    pub eq_low_db: f32,
    #[serde(default)]
    pub eq_mid_db: f32,
    #[serde(default)]
    pub eq_high_db: f32,
    #[serde(default)]
    pub phaser_mix: f32,
    #[serde(default)]
    pub rotary_speed: f32,
    #[serde(default)]
    pub autopan_depth: f32,
    #[serde(default = "default_autopan_hz")]
    pub autopan_hz: f32,
    #[serde(default)]
    pub tape_sat: f32,
    #[serde(default)]
    pub lofi_amount: f32,
    #[serde(default)]
    pub comp_amount: f32,
    #[serde(default = "default_comp_release_ms")]
    pub comp_release_ms: f32,
    #[serde(default)]
    pub formant_mix: f32,
}

impl Default for FxConfig {
    fn default() -> Self {
        Self {
            drive_amount: 0.0,
            tremolo_depth: 0.0,
            tremolo_hz: 4.5,
            chorus_mix: 0.0,
            delay_mix: 0.0,
            delay_ms: 340.0,
            delay_feedback: 0.30,
            reverb_mix: 0.12,
            reverb_decay: 0.72,
            reverb_predelay_ms: 18.0,
            reverb_damping: 0.42,
            shimmer_mix: 0.0,
            stereo_width: 1.0,
            master_gain: 0.92,
            eq_low_db: 0.0,
            eq_mid_db: 0.0,
            eq_high_db: 0.0,
            phaser_mix: 0.0,
            rotary_speed: 0.0,
            autopan_depth: 0.0,
            autopan_hz: 1.2,
            tape_sat: 0.0,
            lofi_amount: 0.0,
            comp_amount: 0.0,
            comp_release_ms: 140.0,
            formant_mix: 0.0,
        }
    }
}

/// First-order allpass stage for stereo phaser.
#[derive(Clone, Copy, Default)]
struct Ap1 {
    zm1: f32,
}

impl Ap1 {
    #[inline(always)]
    fn process(&mut self, x: f32, a: f32) -> f32 {
        let y = x * (-a) + self.zm1;
        self.zm1 = y * a + x;
        y
    }
}

/// Biquad shelf / peaking filter for 3-band Master EQ.
#[derive(Clone, Copy)]
struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl Default for Biquad {
    fn default() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1: 0.0,
            z2: 0.0,
        }
    }
}

impl Biquad {
    #[inline]
    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    fn set_low_shelf(&mut self, fc: f32, db: f32, sr: f32) {
        if db.abs() < 0.05 {
            self.b0 = 1.0;
            self.b1 = 0.0;
            self.b2 = 0.0;
            self.a1 = 0.0;
            self.a2 = 0.0;
            return;
        }
        let a = 10.0_f32.powf(db / 40.0);
        let w0 = TAU * fc / sr;
        let cos_w = w0.cos();
        let sin_w = w0.sin();
        let alpha = sin_w * std::f32::consts::FRAC_1_SQRT_2;
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) + (a - 1.0) * cos_w + two_sqrt_a_alpha;
        let inv = 1.0 / a0;
        self.b0 = a * ((a + 1.0) - (a - 1.0) * cos_w + two_sqrt_a_alpha) * inv;
        self.b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w) * inv;
        self.b2 = a * ((a + 1.0) - (a - 1.0) * cos_w - two_sqrt_a_alpha) * inv;
        self.a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_w) * inv;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos_w - two_sqrt_a_alpha) * inv;
    }

    fn set_high_shelf(&mut self, fc: f32, db: f32, sr: f32) {
        if db.abs() < 0.05 {
            self.b0 = 1.0;
            self.b1 = 0.0;
            self.b2 = 0.0;
            self.a1 = 0.0;
            self.a2 = 0.0;
            return;
        }
        let a = 10.0_f32.powf(db / 40.0);
        let w0 = TAU * fc / sr;
        let cos_w = w0.cos();
        let sin_w = w0.sin();
        let alpha = sin_w * std::f32::consts::FRAC_1_SQRT_2;
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) - (a - 1.0) * cos_w + two_sqrt_a_alpha;
        let inv = 1.0 / a0;
        self.b0 = a * ((a + 1.0) + (a - 1.0) * cos_w + two_sqrt_a_alpha) * inv;
        self.b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w) * inv;
        self.b2 = a * ((a + 1.0) + (a - 1.0) * cos_w - two_sqrt_a_alpha) * inv;
        self.a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_w) * inv;
        self.a2 = ((a + 1.0) - (a - 1.0) * cos_w - two_sqrt_a_alpha) * inv;
    }

    fn set_peaking(&mut self, fc: f32, q: f32, db: f32, sr: f32) {
        if db.abs() < 0.05 {
            self.b0 = 1.0;
            self.b1 = 0.0;
            self.b2 = 0.0;
            self.a1 = 0.0;
            self.a2 = 0.0;
            return;
        }
        let a = 10.0_f32.powf(db / 40.0);
        let w0 = TAU * fc / sr;
        let cos_w = w0.cos();
        let alpha = w0.sin() / (2.0 * q.max(0.3));
        let a0 = 1.0 + alpha / a;
        let inv = 1.0 / a0;
        self.b0 = (1.0 + alpha * a) * inv;
        self.b1 = (-2.0 * cos_w) * inv;
        self.b2 = (1.0 - alpha * a) * inv;
        self.a1 = (-2.0 * cos_w) * inv;
        self.a2 = (1.0 - alpha / a) * inv;
    }

    #[inline(always)]
    fn process(&mut self, x: f32) -> f32 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        if self.z1.abs() < 1e-20 {
            self.z1 = 0.0;
        }
        if self.z2.abs() < 1e-20 {
            self.z2 = 0.0;
        }
        y
    }
}

/// Complete Master Insert FX Rack (Drive, Tape, Lo-Fi Vinyl, Talkbox Formants,
/// 4-Stage Stereo Phaser, Leslie Rotary, Auto-Pan, Tremolo, Width, Compressor, 3-Band EQ).
pub struct MasterInsertFx {
    sample_rate: f32,
    trem_phase: f32,
    autopan_phase: f32,
    phaser_phase: f32,
    rotary_horn_phase: f32,
    rotary_bass_phase: f32,
    rotary_cur_hz: f32,
    rotary_xover_l: f32,
    rotary_xover_r: f32,
    rotary_buf_l: Vec<f32>,
    rotary_buf_r: Vec<f32>,
    rotary_write: usize,
    lofi_phase: f32,
    lofi_buf_l: Vec<f32>,
    lofi_buf_r: Vec<f32>,
    lofi_write: usize,
    lofi_lp_l: f32,
    lofi_lp_r: f32,
    tape_lp_l: f32,
    tape_lp_r: f32,
    phaser_l: [Ap1; 4],
    phaser_r: [Ap1; 4],
    phaser_fb_l: f32,
    phaser_fb_r: f32,
    formant_phase: f32,
    formant_f1_l: SvfFilter,
    formant_f2_l: SvfFilter,
    formant_f1_r: SvfFilter,
    formant_f2_r: SvfFilter,
    formant_counter: u32,
    comp_env: f32,
    eq_low_l: Biquad,
    eq_low_r: Biquad,
    eq_mid_l: Biquad,
    eq_mid_r: Biquad,
    eq_high_l: Biquad,
    eq_high_r: Biquad,
    last_eq: (f32, f32, f32),
    param_smooth_coeff: f32,
    drive_smooth: f32,
    rotary_mix_smooth: f32,
    rotary_dirty: bool,
    lofi_dirty: bool,
    eq_low_smooth: f32,
    eq_mid_smooth: f32,
    eq_high_smooth: f32,
    eq_counter: u8,
}

impl MasterInsertFx {
    pub fn new(sample_rate: f32) -> Self {
        let rot_len = (sample_rate * 0.025) as usize + 32;
        let lofi_len = (sample_rate * 0.03) as usize + 32;
        Self {
            sample_rate,
            trem_phase: 0.0,
            autopan_phase: 0.0,
            phaser_phase: 0.0,
            rotary_horn_phase: 0.0,
            rotary_bass_phase: 0.0,
            rotary_cur_hz: 0.85,
            rotary_xover_l: 0.0,
            rotary_xover_r: 0.0,
            rotary_buf_l: vec![0.0; rot_len],
            rotary_buf_r: vec![0.0; rot_len],
            rotary_write: 0,
            lofi_phase: 0.0,
            lofi_buf_l: vec![0.0; lofi_len],
            lofi_buf_r: vec![0.0; lofi_len],
            lofi_write: 0,
            lofi_lp_l: 0.0,
            lofi_lp_r: 0.0,
            tape_lp_l: 0.0,
            tape_lp_r: 0.0,
            phaser_l: [Ap1::default(); 4],
            phaser_r: [Ap1::default(); 4],
            phaser_fb_l: 0.0,
            phaser_fb_r: 0.0,
            formant_phase: 0.0,
            formant_f1_l: SvfFilter::default(),
            formant_f2_l: SvfFilter::default(),
            formant_f1_r: SvfFilter::default(),
            formant_f2_r: SvfFilter::default(),
            formant_counter: 0,
            comp_env: 0.0,
            eq_low_l: Biquad::default(),
            eq_low_r: Biquad::default(),
            eq_mid_l: Biquad::default(),
            eq_mid_r: Biquad::default(),
            eq_high_l: Biquad::default(),
            eq_high_r: Biquad::default(),
            last_eq: (999.0, 999.0, 999.0),
            param_smooth_coeff: 1.0 - (-1.0 / (0.012 * sample_rate)).exp(),
            drive_smooth: 0.0,
            rotary_mix_smooth: 0.0,
            rotary_dirty: false,
            lofi_dirty: false,
            eq_low_smooth: 0.0,
            eq_mid_smooth: 0.0,
            eq_high_smooth: 0.0,
            eq_counter: 0,
        }
    }

    fn sync_eq_if_needed(&mut self, fx: &FxConfig) {
        let should_update = (self.eq_counter & 31) == 0;
        self.eq_counter = self.eq_counter.wrapping_add(1);
        if !should_update {
            return;
        }
        let target_low = finite_clamp(fx.eq_low_db, -12.0, 12.0, 0.0);
        let target_mid = finite_clamp(fx.eq_mid_db, -12.0, 12.0, 0.0);
        let target_high = finite_clamp(fx.eq_high_db, -12.0, 12.0, 0.0);
        let step = |cur: f32, target: f32| -> f32 {
            let diff = target - cur;
            if diff.abs() < 0.02 {
                target
            } else {
                cur + diff * 0.18
            }
        };
        self.eq_low_smooth = step(self.eq_low_smooth, target_low);
        self.eq_mid_smooth = step(self.eq_mid_smooth, target_mid);
        self.eq_high_smooth = step(self.eq_high_smooth, target_high);
        let cur = (self.eq_low_smooth, self.eq_mid_smooth, self.eq_high_smooth);
        if (cur.0 - self.last_eq.0).abs() > 0.02
            || (cur.1 - self.last_eq.1).abs() > 0.02
            || (cur.2 - self.last_eq.2).abs() > 0.02
        {
            self.last_eq = cur;
            self.eq_low_l.set_low_shelf(115.0, cur.0, self.sample_rate);
            self.eq_low_r.set_low_shelf(115.0, cur.0, self.sample_rate);
            self.eq_mid_l
                .set_peaking(1150.0, 0.9, cur.1, self.sample_rate);
            self.eq_mid_r
                .set_peaking(1150.0, 0.9, cur.1, self.sample_rate);
            self.eq_high_l
                .set_high_shelf(4800.0, cur.2, self.sample_rate);
            self.eq_high_r
                .set_high_shelf(4800.0, cur.2, self.sample_rate);
        }
    }

    #[inline(always)]
    fn read_delay_frac(buf: &[f32], write_pos: usize, delay: f32) -> f32 {
        let len = buf.len();
        let d_int = delay as usize;
        let frac = delay - d_int as f32;
        let i0 = (write_pos + len - (d_int % len)) % len;
        let i1 = (i0 + len - 1) % len;
        buf[i0] * (1.0 - frac) + buf[i1] * frac
    }

    #[inline]
    pub fn process(&mut self, mut l: f32, mut r: f32, fx: &FxConfig) -> (f32, f32) {
        self.sync_eq_if_needed(fx);

        // 1. Formant Talkbox Filter (vowel sweep "ooh-ahh-eeh" for Roger Talkbox Lead)
        if fx.formant_mix > 0.005 {
            self.formant_phase = (self.formant_phase + 0.55 / self.sample_rate) % 1.0;
            if self.formant_counter == 0 {
                let sweep = 0.5 + 0.5 * (self.formant_phase * TAU).sin();
                let f1 = 360.0 + sweep * 460.0; // 360..820 Hz
                let f2 = 950.0 + sweep * 1350.0; // 950..2300 Hz
                self.formant_f1_l.set_params(f1, 4.2, self.sample_rate);
                self.formant_f1_r.set_params(f1, 4.2, self.sample_rate);
                self.formant_f2_l.set_params(f2, 5.2, self.sample_rate);
                self.formant_f2_r.set_params(f2, 5.2, self.sample_rate);
            }
            self.formant_counter = (self.formant_counter + 1) & 31;
            let wl = self.formant_f1_l.process_bp(l) * 1.4 + self.formant_f2_l.process_bp(l) * 1.1;
            let wr = self.formant_f1_r.process_bp(r) * 1.4 + self.formant_f2_r.process_bp(r) * 1.1;
            let m = fx.formant_mix.clamp(0.0, 1.0);
            l = l * (1.0 - m * 0.75) + wl * m;
            r = r * (1.0 - m * 0.75) + wr * m;
        }

        // 2. Asymmetric Tube Overdrive (smoothed continuous onset ramp — zero step click)
        let target_drive = finite_clamp(fx.drive_amount, 0.0, 1.0, 0.0);
        self.drive_smooth += (target_drive - self.drive_smooth) * self.param_smooth_coeff;
        if self.drive_smooth > 0.0005 {
            let d = self.drive_smooth;
            let g = 1.0 + d * 6.5;
            let dl = ((l * g + 0.06 * d).tanh() - (0.06 * d).tanh()) / g.powf(0.55);
            let dr = ((r * g + 0.06 * d).tanh() - (0.06 * d).tanh()) / g.powf(0.55);
            let mix = if d < 0.08 {
                (d / 0.08) * (0.35 + 0.08 * 0.65)
            } else {
                (0.35 + d * 0.65).min(1.0)
            };
            l = l * (1.0 - mix) + dl * mix;
            r = r * (1.0 - mix) + dr * mix;
        }

        // 3. Warm Master Tape Saturation
        if fx.tape_sat > 0.005 {
            let sat = fx.tape_sat.clamp(0.0, 1.0);
            let g = 1.0 + sat * 2.2;
            let tl = (l * g).tanh() / g.powf(0.65);
            let tr = (r * g).tanh() / g.powf(0.65);
            // Gentle analog head-bump warmth lowpass
            let alpha = 0.65 - sat * 0.25;
            self.tape_lp_l += alpha * (tl - self.tape_lp_l);
            self.tape_lp_r += alpha * (tr - self.tape_lp_r);
            l = l * (1.0 - sat * 0.6) + self.tape_lp_l * (sat * 0.6);
            r = r * (1.0 - sat * 0.6) + self.tape_lp_r * (sat * 0.6);
        }

        // 4. Lo-Fi Vinyl Tape Wobble & Warm Roll-off
        if fx.lofi_amount > 0.005 {
            self.lofi_dirty = true;
            let amt = fx.lofi_amount.clamp(0.0, 1.0);
            let len = self.lofi_buf_l.len();
            self.lofi_buf_l[self.lofi_write] = l;
            self.lofi_buf_r[self.lofi_write] = r;
            self.lofi_phase = (self.lofi_phase + 0.55 / self.sample_rate) % 1.0;
            let wow = (self.lofi_phase * TAU).sin() + 0.35 * (self.lofi_phase * 3.1 * TAU).sin();
            let delay_s = (0.005 + 0.0018 * amt * wow).max(0.001) * self.sample_rate;
            let wl = Self::read_delay_frac(&self.lofi_buf_l, self.lofi_write, delay_s);
            let wr = Self::read_delay_frac(&self.lofi_buf_r, self.lofi_write, delay_s);
            self.lofi_write = (self.lofi_write + 1) % len;
            // Warm vintage tone roll-off (~3.8kHz)
            let c = (0.48 - amt * 0.28).clamp(0.14, 0.55);
            self.lofi_lp_l += c * (wl - self.lofi_lp_l);
            self.lofi_lp_r += c * (wr - self.lofi_lp_r);
            l = l * (1.0 - amt * 0.72) + self.lofi_lp_l * (amt * 0.72);
            r = r * (1.0 - amt * 0.72) + self.lofi_lp_r * (amt * 0.72);
        } else if self.lofi_dirty {
            self.lofi_buf_l.fill(0.0);
            self.lofi_buf_r.fill(0.0);
            self.lofi_lp_l = 0.0;
            self.lofi_lp_r = 0.0;
            self.lofi_write = 0;
            self.lofi_dirty = false;
        }

        // 5. 4-Stage Stereo Phaser (classic Small Stone / Roland phaser sweep)
        if fx.phaser_mix > 0.005 {
            let mix = fx.phaser_mix.clamp(0.0, 1.0);
            self.phaser_phase = (self.phaser_phase + 0.42 / self.sample_rate) % 1.0;
            let lfo_l = 0.5 + 0.5 * (self.phaser_phase * TAU).sin();
            let lfo_r = 0.5 + 0.5 * ((self.phaser_phase + 0.25) * TAU).sin();
            let fc_l = 320.0 + lfo_l * 2400.0;
            let fc_r = 320.0 + lfo_r * 2400.0;
            let tl = (PI * fc_l / self.sample_rate).tan();
            let tr = (PI * fc_r / self.sample_rate).tan();
            let al = (tl - 1.0) / (tl + 1.0);
            let ar = (tr - 1.0) / (tr + 1.0);
            let mut pl = l + self.phaser_fb_l * 0.42;
            let mut pr = r + self.phaser_fb_r * 0.42;
            for st in &mut self.phaser_l {
                pl = st.process(pl, al);
            }
            for st in &mut self.phaser_r {
                pr = st.process(pr, ar);
            }
            self.phaser_fb_l = pl.clamp(-1.5, 1.5);
            self.phaser_fb_r = pr.clamp(-1.5, 1.5);
            l = l * (1.0 - mix * 0.45) + pl * (mix * 0.55);
            r = r * (1.0 - mix * 0.45) + pr * (mix * 0.55);
        }

        // 6. Leslie 122 Rotary Speaker (studio rotary.js parity: 800Hz crossover,
        // subtle 0.6ms treble-horn Doppler + gentle bass drum throb, smoothed wet blend)
        let target_rot_mix = if fx.rotary_speed > 0.01 { 0.48 } else { 0.0 };
        self.rotary_mix_smooth +=
            (target_rot_mix - self.rotary_mix_smooth) * self.param_smooth_coeff;
        if self.rotary_mix_smooth > 0.0005 || fx.rotary_speed > 0.01 {
            self.rotary_dirty = true;
            let target_hz = 0.85 + fx.rotary_speed.clamp(0.0, 1.0) * 5.95; // 0.85Hz Chorale -> 6.8Hz Fast
            self.rotary_cur_hz += (target_hz - self.rotary_cur_hz) * (2.5 / self.sample_rate);
            self.rotary_horn_phase =
                (self.rotary_horn_phase + self.rotary_cur_hz / self.sample_rate) % 1.0;
            self.rotary_bass_phase =
                (self.rotary_bass_phase + (self.rotary_cur_hz * 0.85) / self.sample_rate) % 1.0;

            // 800 Hz 1-pole crossover separates warm bass rotor from spinning treble horn
            let xc = (1.0 - (-TAU * 800.0 / self.sample_rate).exp()).clamp(0.01, 0.5);
            self.rotary_xover_l += xc * (l - self.rotary_xover_l);
            self.rotary_xover_r += xc * (r - self.rotary_xover_r);
            let low_l = self.rotary_xover_l;
            let low_r = self.rotary_xover_r;
            let high_l = l - low_l;
            let high_r = r - low_r;

            let len = self.rotary_buf_l.len();
            self.rotary_buf_l[self.rotary_write] = high_l;
            self.rotary_buf_r[self.rotary_write] = high_r;

            let sin_h = (self.rotary_horn_phase * TAU).sin();
            let cos_h = (self.rotary_horn_phase * TAU).cos();
            // Subtle 0.6ms Doppler on treble horn only (zero full-band warble!)
            let dl = (0.006 + 0.0006 * sin_h) * self.sample_rate;
            let dr = (0.006 - 0.0006 * sin_h) * self.sample_rate;
            let horn_l = Self::read_delay_frac(&self.rotary_buf_l, self.rotary_write, dl);
            let horn_r = Self::read_delay_frac(&self.rotary_buf_r, self.rotary_write, dr);
            self.rotary_write = (self.rotary_write + 1) % len;

            let pan_l = 1.0 + 0.32 * cos_h;
            let pan_r = 1.0 - 0.32 * cos_h;
            let drum_mod = 0.86 + 0.14 * (self.rotary_bass_phase * TAU).sin();
            let wet_l = low_l * drum_mod + horn_l * pan_l;
            let wet_r = low_r * drum_mod + horn_r * pan_r;
            let rm = self.rotary_mix_smooth;
            l = l * (1.0 - rm) + wet_l * rm;
            r = r * (1.0 - rm) + wet_r * rm;
        } else if self.rotary_dirty {
            self.rotary_buf_l.fill(0.0);
            self.rotary_buf_r.fill(0.0);
            self.rotary_xover_l = 0.0;
            self.rotary_xover_r = 0.0;
            self.rotary_write = 0;
            self.rotary_dirty = false;
        }

        // 7. Stereo Suitcase Auto-Pan (expressive Rhodes stereo sway)
        if fx.autopan_depth > 0.005 {
            let d = fx.autopan_depth.clamp(0.0, 1.0) * 0.82;
            let hz = fx.autopan_hz.clamp(0.2, 8.0);
            self.autopan_phase = (self.autopan_phase + hz / self.sample_rate) % 1.0;
            let s = (self.autopan_phase * TAU).sin();
            let gl = 1.0 - d * 0.5 * (1.0 - s);
            let gr = 1.0 - d * 0.5 * (1.0 + s);
            l *= gl;
            r *= gr;
        }

        // 8. Optical Tremolo (rich musical pulse up to deep Fender optical chop)
        if fx.tremolo_depth > 0.005 {
            let d = fx.tremolo_depth.clamp(0.0, 1.0);
            let lfo = (self.trem_phase * TAU).sin();
            let pulse = (1.0 - d * 0.42) + lfo * (d * 0.42);
            l *= pulse;
            r *= pulse;
            self.trem_phase = (self.trem_phase + fx.tremolo_hz / self.sample_rate) % 1.0;
        }

        // 9. Mid/Side Stereo Width
        if (fx.stereo_width - 1.0).abs() > 0.01 {
            let mid = (l + r) * 0.5;
            let side = (l - r) * 0.5 * fx.stereo_width.clamp(0.0, 2.0);
            l = mid + side;
            r = mid - side;
        }

        // 10. Studio 3-Band Master EQ
        if self.eq_low_smooth.abs() > 0.05 {
            l = self.eq_low_l.process(l);
            r = self.eq_low_r.process(r);
        } else {
            self.eq_low_l.reset();
            self.eq_low_r.reset();
        }
        if self.eq_mid_smooth.abs() > 0.05 {
            l = self.eq_mid_l.process(l);
            r = self.eq_mid_r.process(r);
        } else {
            self.eq_mid_l.reset();
            self.eq_mid_r.reset();
        }
        if self.eq_high_smooth.abs() > 0.05 {
            l = self.eq_high_l.process(l);
            r = self.eq_high_r.process(r);
        } else {
            self.eq_high_l.reset();
            self.eq_high_r.reset();
        }

        // 11. Transparent Studio Glue Compressor (gentle punch + makeup)
        if fx.comp_amount > 0.01 {
            let amt = fx.comp_amount.clamp(0.0, 1.0);
            let rel_s = fx.comp_release_ms.clamp(20.0, 1000.0) * 0.001;
            let level = l.abs().max(r.abs());
            let coeff = if level > self.comp_env {
                1.0 - (-1.0 / (0.012 * self.sample_rate)).exp()
            } else {
                1.0 - (-1.0 / (rel_s * self.sample_rate)).exp()
            };
            self.comp_env += coeff * (level - self.comp_env);
            let thresh = 0.52 - amt * 0.24;
            let gain = if self.comp_env > thresh {
                let over = self.comp_env / thresh.max(0.05);
                let ratio = 1.0 + amt * 2.5;
                over.powf(1.0 / ratio - 1.0)
            } else {
                1.0
            };
            let makeup = 1.0 + amt * 0.16;
            l *= gain * makeup;
            r *= gain * makeup;
        }

        (l, r)
    }
}

/// Clean Studio Stereo Chorus (studio Korg Dimension D parity:
/// 15ms L / 17.5ms R with ultra-subtle 0.8ms sweep and 8.5kHz wet lowpass — zero warble/thinning).
pub struct StereoChorus {
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    write_pos: usize,
    phase: f32,
    wet_lp_l: f32,
    wet_lp_r: f32,
    sample_rate: f32,
    dirty: bool,
}

impl StereoChorus {
    pub fn new(sample_rate: f32) -> Self {
        let len = (sample_rate * 0.05) as usize + 64;
        Self {
            buf_l: vec![0.0; len],
            buf_r: vec![0.0; len],
            write_pos: 0,
            phase: 0.0,
            wet_lp_l: 0.0,
            wet_lp_r: 0.0,
            sample_rate,
            dirty: false,
        }
    }

    pub fn process(&mut self, l: f32, r: f32, mix: f32) -> (f32, f32) {
        if mix <= 0.002 {
            if self.dirty {
                self.clear_buffers();
                self.dirty = false;
            }
            return (l, r);
        }
        self.dirty = true;
        let len = self.buf_l.len();
        // 8.5 kHz studio lowpass on chorus send for silky Dimension D sheen
        let lp_c = (1.0 - (-TAU * 8500.0 / self.sample_rate).exp()).clamp(0.1, 0.95);
        self.wet_lp_l += lp_c * (l - self.wet_lp_l);
        self.wet_lp_r += lp_c * (r - self.wet_lp_r);
        if self.wet_lp_l.abs() < 1e-20 {
            self.wet_lp_l = 0.0;
        }
        if self.wet_lp_r.abs() < 1e-20 {
            self.wet_lp_r = 0.0;
        }
        self.buf_l[self.write_pos] = self.wet_lp_l;
        self.buf_r[self.write_pos] = self.wet_lp_r;

        let lfo = (self.phase * TAU).sin();
        self.phase = (self.phase + 0.78 / self.sample_rate) % 1.0;

        // Safe 15ms L / 17.5ms R with 0.8ms opposing sweep (zero pitch warble or comb thinning!)
        let d_l = (0.0150 + 0.0008 * lfo) * self.sample_rate;
        let d_r = (0.0175 - 0.0008 * lfo) * self.sample_rate;

        let wet_l = Self::read_frac(&self.buf_l, self.write_pos, d_l, len);
        let wet_r = Self::read_frac(&self.buf_r, self.write_pos, d_r, len);

        self.write_pos = (self.write_pos + 1) % len;
        let m = mix.clamp(0.0, 1.0);
        let dry_g = (m * std::f32::consts::FRAC_PI_2).cos();
        let wet_g = (m * std::f32::consts::FRAC_PI_2).sin() * 0.72;
        (l * dry_g + wet_l * wet_g, r * dry_g + wet_r * wet_g)
    }

    /// Zero delay lines and filter state in place (zero allocation).
    pub fn clear_buffers(&mut self) {
        self.buf_l.fill(0.0);
        self.buf_r.fill(0.0);
        self.write_pos = 0;
        self.wet_lp_l = 0.0;
        self.wet_lp_r = 0.0;
    }

    #[inline(always)]
    fn read_frac(buf: &[f32], write_pos: usize, delay: f32, len: usize) -> f32 {
        let d_int = delay as usize;
        let frac = delay - d_int as f32;
        let idx0 = (write_pos + len - (d_int % len)) % len;
        let idx1 = (idx0 + len - 1) % len;
        buf[idx0] * (1.0 - frac) + buf[idx1] * frac
    }
}

/// Warm Analog Ping-Pong Delay with tape-damped feedback lowpass.
pub struct PingPongDelay {
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    write_pos: usize,
    fb_lp_l: f32,
    fb_lp_r: f32,
    sample_rate: f32,
    dirty: bool,
    delay_samples_smooth: f32,
    delay_smooth_coeff: f32,
}

impl PingPongDelay {
    pub fn new(sample_rate: f32) -> Self {
        let max_samples = (sample_rate * 2.0) as usize + 64;
        Self {
            buf_l: vec![0.0; max_samples],
            buf_r: vec![0.0; max_samples],
            write_pos: 0,
            fb_lp_l: 0.0,
            fb_lp_r: 0.0,
            sample_rate,
            dirty: false,
            delay_samples_smooth: (0.340 * sample_rate).clamp(16.0, (max_samples - 3) as f32),
            delay_smooth_coeff: 1.0 - (-1.0 / (0.045 * sample_rate)).exp(),
        }
    }

    /// Zero delay lines and feedback filter state in place (zero allocation).
    pub fn clear_buffers(&mut self) {
        self.buf_l.fill(0.0);
        self.buf_r.fill(0.0);
        self.write_pos = 0;
        self.fb_lp_l = 0.0;
        self.fb_lp_r = 0.0;
    }

    pub fn process(&mut self, l: f32, r: f32, ms: f32, feedback: f32, mix: f32) -> (f32, f32) {
        let len = self.buf_l.len();
        let target_samples = ((ms / 1000.0) * self.sample_rate).clamp(16.0, (len - 3) as f32);
        if mix <= 0.002 {
            self.delay_samples_smooth = target_samples;
            if self.dirty {
                self.clear_buffers();
                self.dirty = false;
            }
            return (l, r);
        }
        self.dirty = true;
        self.delay_samples_smooth +=
            (target_samples - self.delay_samples_smooth) * self.delay_smooth_coeff;
        let d_int = self.delay_samples_smooth as usize;
        let frac = self.delay_samples_smooth - d_int as f32;
        let idx0 = (self.write_pos + len - (d_int % len)) % len;
        let idx1 = (idx0 + len - 1) % len;
        let tap_l = self.buf_l[idx0] * (1.0 - frac) + self.buf_l[idx1] * frac;
        let tap_r = self.buf_r[idx0] * (1.0 - frac) + self.buf_r[idx1] * frac;

        // Analog tape damping (~5.2 kHz one-pole lowpass in feedback path) + denormal flush
        self.fb_lp_l += 0.42 * (tap_l - self.fb_lp_l);
        self.fb_lp_r += 0.42 * (tap_r - self.fb_lp_r);
        if self.fb_lp_l.abs() < 1e-20 {
            self.fb_lp_l = 0.0;
        }
        if self.fb_lp_r.abs() < 1e-20 {
            self.fb_lp_r = 0.0;
        }

        let fb = feedback.clamp(0.0, 0.85);
        self.buf_l[self.write_pos] = l + self.fb_lp_r * fb;
        self.buf_r[self.write_pos] = r + self.fb_lp_l * fb;
        self.write_pos = (self.write_pos + 1) % len;

        let m = mix.clamp(0.0, 1.0);
        (l + self.fb_lp_l * m, r + self.fb_lp_r * m)
    }
}

/// Lush 8-Comb + 4-Allpass Stereo Concert Hall Freeverb with Pre-Delay,
/// 30Hz/7.2kHz Pre-Filtering (studio reverb.js parity), and +1-Octave Shimmer.
pub struct StereoReverb {
    #[allow(dead_code)]
    sample_rate: f32,
    pre_hp_c: f32,
    pre_lp_c: f32,
    pre_hp_l: f32,
    pre_hp_r: f32,
    pre_lp_l: f32,
    pre_lp_r: f32,
    predelay_l: Vec<f32>,
    predelay_r: Vec<f32>,
    predelay_pos: usize,
    combs_l: [Comb; 8],
    combs_r: [Comb; 8],
    aps_l: [Allpass; 4],
    aps_r: [Allpass; 4],
    // Dual-tap Hann-windowed +1 octave shimmer pitch shifter
    shim_buf: Vec<f32>,
    shim_write: usize,
    shim_phase: f32,
    shim_lp: f32,
    shim_fb: f32,
    dirty: bool,
}

struct Comb {
    buf: Vec<f32>,
    pos: usize,
    filter_store: f32,
}

impl Comb {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            pos: 0,
            filter_store: 0.0,
        }
    }

    #[inline(always)]
    fn process(&mut self, input: f32, feedback: f32, damp: f32) -> f32 {
        let output = self.buf[self.pos];
        let mut fs = output * (1.0 - damp) + self.filter_store * damp;
        // Kill x86 subnormal/denormal floats so idle reverb takes ~80us instead of 8ms!
        if fs.abs() < 1e-20 {
            fs = 0.0;
        }
        self.filter_store = fs;
        let next = input + fs * feedback;
        self.buf[self.pos] = if next.abs() < 1e-20 { 0.0 } else { next };
        self.pos += 1;
        if self.pos >= self.buf.len() {
            self.pos = 0;
        }
        output
    }

    fn clear_buffers(&mut self) {
        self.buf.fill(0.0);
        self.pos = 0;
        self.filter_store = 0.0;
    }
}

struct Allpass {
    buf: Vec<f32>,
    pos: usize,
}

impl Allpass {
    fn new(len: usize) -> Self {
        Self {
            buf: vec![0.0; len.max(1)],
            pos: 0,
        }
    }

    #[inline(always)]
    fn process(&mut self, input: f32) -> f32 {
        let buf_out = self.buf[self.pos];
        let output = -input + buf_out;
        let next = input + buf_out * 0.5;
        self.buf[self.pos] = if next.abs() < 1e-20 { 0.0 } else { next };
        self.pos += 1;
        if self.pos >= self.buf.len() {
            self.pos = 0;
        }
        output
    }
}

impl StereoReverb {
    /// Zero reverb combs, allpasses, predelay, and shimmer buffers in place (zero allocation).
    pub fn clear_buffers(&mut self) {
        self.pre_hp_l = 0.0;
        self.pre_hp_r = 0.0;
        self.pre_lp_l = 0.0;
        self.pre_lp_r = 0.0;
        self.predelay_l.fill(0.0);
        self.predelay_r.fill(0.0);
        self.predelay_pos = 0;
        for c in &mut self.combs_l {
            c.clear_buffers();
        }
        for c in &mut self.combs_r {
            c.clear_buffers();
        }
        for a in &mut self.aps_l {
            a.buf.fill(0.0);
            a.pos = 0;
        }
        for a in &mut self.aps_r {
            a.buf.fill(0.0);
            a.pos = 0;
        }
        self.shim_buf.fill(0.0);
        self.shim_write = 0;
        self.shim_phase = 0.0;
        self.shim_lp = 0.0;
        self.shim_fb = 0.0;
    }
    pub fn new(sample_rate: f32) -> Self {
        let scale = sample_rate / 44100.0;
        let s = |n: usize| ((n as f32 * scale) as usize).max(1);
        let pre_len = ((0.105 * sample_rate) as usize).max(64);
        let shim_len = ((0.085 * sample_rate) as usize).max(512);
        let pre_hp_c = (1.0 - (-TAU * 30.0 / sample_rate).exp()).clamp(0.001, 0.05);
        let pre_lp_c = (1.0 - (-TAU * 7200.0 / sample_rate).exp()).clamp(0.1, 0.9);
        Self {
            sample_rate,
            pre_hp_c,
            pre_lp_c,
            pre_hp_l: 0.0,
            pre_hp_r: 0.0,
            pre_lp_l: 0.0,
            pre_lp_r: 0.0,
            predelay_l: vec![0.0; pre_len],
            predelay_r: vec![0.0; pre_len],
            predelay_pos: 0,
            combs_l: [
                Comb::new(s(1116)),
                Comb::new(s(1188)),
                Comb::new(s(1277)),
                Comb::new(s(1356)),
                Comb::new(s(1422)),
                Comb::new(s(1491)),
                Comb::new(s(1557)),
                Comb::new(s(1617)),
            ],
            combs_r: [
                Comb::new(s(1116 + 23)),
                Comb::new(s(1188 + 23)),
                Comb::new(s(1277 + 23)),
                Comb::new(s(1356 + 23)),
                Comb::new(s(1422 + 23)),
                Comb::new(s(1491 + 23)),
                Comb::new(s(1557 + 23)),
                Comb::new(s(1617 + 23)),
            ],
            aps_l: [
                Allpass::new(s(556)),
                Allpass::new(s(441)),
                Allpass::new(s(341)),
                Allpass::new(s(225)),
            ],
            aps_r: [
                Allpass::new(s(556 + 23)),
                Allpass::new(s(441 + 23)),
                Allpass::new(s(341 + 23)),
                Allpass::new(s(225 + 23)),
            ],
            shim_buf: vec![0.0; shim_len],
            shim_write: 0,
            shim_phase: 0.0,
            shim_lp: 0.0,
            shim_fb: 0.0,
            dirty: false,
        }
    }

    #[inline(always)]
    fn read_shim(&self, delay: f32) -> f32 {
        let len = self.shim_buf.len();
        let d_int = delay as usize;
        let frac = delay - d_int as f32;
        let i0 = (self.shim_write + len - (d_int % len)) % len;
        let i1 = (i0 + len - 1) % len;
        self.shim_buf[i0] * (1.0 - frac) + self.shim_buf[i1] * frac
    }

    pub fn process(
        &mut self,
        l: f32,
        r: f32,
        decay: f32,
        mix: f32,
        shimmer_mix: f32,
    ) -> (f32, f32) {
        self.process_with_params(l, r, decay, mix, shimmer_mix, 18.0, 0.42)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn process_with_params(
        &mut self,
        l: f32,
        r: f32,
        decay: f32,
        mix: f32,
        shimmer_mix: f32,
        predelay_ms: f32,
        damping: f32,
    ) -> (f32, f32) {
        if mix <= 0.002 && shimmer_mix <= 0.002 {
            if self.dirty {
                self.clear_buffers();
                self.dirty = false;
            }
            return (l, r);
        }
        self.dirty = true;

        // 30Hz DC highpass + 7.2kHz warm studio lowpass on reverb send (precomputed coeffs + denormal flush)
        let hp_c = self.pre_hp_c;
        let lp_c = self.pre_lp_c;
        self.pre_hp_l += hp_c * (l - self.pre_hp_l);
        self.pre_hp_r += hp_c * (r - self.pre_hp_r);
        self.pre_lp_l += lp_c * ((l - self.pre_hp_l) - self.pre_lp_l);
        self.pre_lp_r += lp_c * ((r - self.pre_hp_r) - self.pre_lp_r);
        if self.pre_hp_l.abs() < 1e-20 {
            self.pre_hp_l = 0.0;
        }
        if self.pre_hp_r.abs() < 1e-20 {
            self.pre_hp_r = 0.0;
        }
        if self.pre_lp_l.abs() < 1e-20 {
            self.pre_lp_l = 0.0;
        }
        if self.pre_lp_r.abs() < 1e-20 {
            self.pre_lp_r = 0.0;
        }

        // Configurable 0-100ms pre-delay preserves crisp piano/pluck attack transients (zero RT alloc)
        let pre_len = self.predelay_l.len();
        let delay_samples = ((predelay_ms.clamp(0.0, 100.0) * 0.001 * self.sample_rate) as usize)
            .min(pre_len.saturating_sub(1));
        self.predelay_l[self.predelay_pos] = self.pre_lp_l;
        self.predelay_r[self.predelay_pos] = self.pre_lp_r;
        let (pre_l, pre_r) = if delay_samples == 0 {
            (self.pre_lp_l, self.pre_lp_r)
        } else {
            let read_idx = (self.predelay_pos + pre_len - delay_samples) % pre_len;
            (self.predelay_l[read_idx], self.predelay_r[read_idx])
        };
        self.predelay_pos += 1;
        if self.predelay_pos >= pre_len {
            self.predelay_pos = 0;
        }

        let fb = (0.58 + decay.clamp(0.1, 0.94) * 0.34).clamp(0.58, 0.92);
        let damp = damping.clamp(0.05, 0.85);
        let mut mono_in = (pre_l + pre_r) * 0.017;

        // +1 Octave Shimmer feedback injector (Sunday Keys / Valhalla style angelic halo)
        if shimmer_mix > 0.005 {
            let sm = shimmer_mix.clamp(0.0, 1.0);
            let win = (self.shim_buf.len() - 4) as f32;
            self.shim_buf[self.shim_write] = (pre_l + pre_r) * 0.5 + self.shim_fb * 0.40;
            let p1 = self.shim_phase;
            let p2 = (p1 + 0.5) % 1.0;
            let d1 = (1.0 - p1) * win;
            let d2 = (1.0 - p2) * win;
            let w1 = 0.5 - 0.5 * (p1 * TAU).cos();
            let w2 = 0.5 - 0.5 * (p2 * TAU).cos();
            let pitched = self.read_shim(d1) * w1 + self.read_shim(d2) * w2;
            self.shim_lp += 0.25 * (pitched - self.shim_lp);
            self.shim_fb = self.shim_lp.clamp(-1.0, 1.0);
            self.shim_write = (self.shim_write + 1) % self.shim_buf.len();
            self.shim_phase = (self.shim_phase + 1.0 / win) % 1.0;
            mono_in += self.shim_lp * sm * 0.028;
        }

        let mut out_l = 0.0;
        let mut out_r = 0.0;
        for c in &mut self.combs_l {
            out_l += c.process(mono_in, fb, damp);
        }
        for c in &mut self.combs_r {
            out_r += c.process(mono_in, fb, damp);
        }
        for ap in &mut self.aps_l {
            out_l = ap.process(out_l);
        }
        for ap in &mut self.aps_r {
            out_r = ap.process(out_r);
        }

        let eff_mix = mix.max(shimmer_mix * 0.65).clamp(0.0, 1.0);
        let wet_g = eff_mix * 0.92;
        let wet_l = out_l * 0.72 + out_r * 0.28;
        let wet_r = out_r * 0.72 + out_l * 0.28;
        (l + wet_l * wet_g, r + wet_r * wet_g)
    }
}

/// Zero-allocation stereo biquad section (RBJ Audio EQ Cookbook, Direct Form II Transposed).
#[derive(Debug, Clone, Copy)]
struct StereoBiquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1_l: f32,
    z2_l: f32,
    z1_r: f32,
    z2_r: f32,
}

impl Default for StereoBiquad {
    fn default() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        }
    }
}

impl StereoBiquad {
    #[inline]
    fn reset(&mut self) {
        self.z1_l = 0.0;
        self.z2_l = 0.0;
        self.z1_r = 0.0;
        self.z2_r = 0.0;
    }

    fn set_low_shelf(&mut self, fc: f32, gain_db: f32, sample_rate: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = TAU * fc.clamp(30.0, sample_rate * 0.45) / sample_rate;
        let cosw = w0.cos();
        let sinw = w0.sin();
        let alpha = sinw / (2.0 * std::f32::consts::FRAC_1_SQRT_2);
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) + (a - 1.0) * cosw + two_sqrt_a_alpha;
        let inv_a0 = 1.0 / a0;
        self.b0 = a * ((a + 1.0) - (a - 1.0) * cosw + two_sqrt_a_alpha) * inv_a0;
        self.b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosw) * inv_a0;
        self.b2 = a * ((a + 1.0) - (a - 1.0) * cosw - two_sqrt_a_alpha) * inv_a0;
        self.a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosw) * inv_a0;
        self.a2 = ((a + 1.0) + (a - 1.0) * cosw - two_sqrt_a_alpha) * inv_a0;
    }

    fn set_peaking(&mut self, fc: f32, q: f32, gain_db: f32, sample_rate: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = TAU * fc.clamp(60.0, sample_rate * 0.45) / sample_rate;
        let cosw = w0.cos();
        let sinw = w0.sin();
        let alpha = sinw / (2.0 * q.max(0.2));
        let a0 = 1.0 + alpha / a;
        let inv_a0 = 1.0 / a0;
        self.b0 = (1.0 + alpha * a) * inv_a0;
        self.b1 = (-2.0 * cosw) * inv_a0;
        self.b2 = (1.0 - alpha * a) * inv_a0;
        self.a1 = (-2.0 * cosw) * inv_a0;
        self.a2 = (1.0 - alpha / a) * inv_a0;
    }

    fn set_high_shelf(&mut self, fc: f32, gain_db: f32, sample_rate: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let w0 = TAU * fc.clamp(120.0, sample_rate * 0.45) / sample_rate;
        let cosw = w0.cos();
        let sinw = w0.sin();
        let alpha = sinw / (2.0 * std::f32::consts::FRAC_1_SQRT_2);
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) - (a - 1.0) * cosw + two_sqrt_a_alpha;
        let inv_a0 = 1.0 / a0;
        self.b0 = a * ((a + 1.0) + (a - 1.0) * cosw + two_sqrt_a_alpha) * inv_a0;
        self.b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosw) * inv_a0;
        self.b2 = a * ((a + 1.0) + (a - 1.0) * cosw - two_sqrt_a_alpha) * inv_a0;
        self.a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosw) * inv_a0;
        self.a2 = ((a + 1.0) - (a - 1.0) * cosw - two_sqrt_a_alpha) * inv_a0;
    }

    #[inline(always)]
    fn process(&mut self, l: f32, r: f32) -> (f32, f32) {
        let yl = self.b0 * l + self.z1_l;
        self.z1_l = self.b1 * l - self.a1 * yl + self.z2_l;
        self.z2_l = self.b2 * l - self.a2 * yl;
        if self.z1_l.abs() < 1e-20 {
            self.z1_l = 0.0;
        }
        if self.z2_l.abs() < 1e-20 {
            self.z2_l = 0.0;
        }

        let yr = self.b0 * r + self.z1_r;
        self.z1_r = self.b1 * r - self.a1 * yr + self.z2_r;
        self.z2_r = self.b2 * r - self.a2 * yr;
        if self.z1_r.abs() < 1e-20 {
            self.z1_r = 0.0;
        }
        if self.z2_r.abs() < 1e-20 {
            self.z2_r = 0.0;
        }
        (yl, yr)
    }
}

/// RT-safe, zero-allocation per-voice 3-band EQ (Low 200 Hz shelf, Mid 1.5 kHz peak, High 6 kHz shelf).
/// Exact identity bypass when all three bands are within 0.05 dB of flat.
#[derive(Debug, Clone, Copy, Default)]
pub struct BiquadEq3 {
    active: bool,
    low_active: bool,
    mid_active: bool,
    high_active: bool,
    low: StereoBiquad,
    mid: StereoBiquad,
    high: StereoBiquad,
}

impl BiquadEq3 {
    #[inline]
    pub fn reset(&mut self) {
        self.low.reset();
        self.mid.reset();
        self.high.reset();
    }

    #[inline]
    pub fn set_gains(&mut self, low_db: f32, mid_db: f32, high_db: f32, sample_rate: f32) {
        self.reset();
        let lo = finite_clamp(low_db, -12.0, 12.0, 0.0);
        let mi = finite_clamp(mid_db, -12.0, 12.0, 0.0);
        let hi = finite_clamp(high_db, -12.0, 12.0, 0.0);
        self.low_active = lo.abs() > 0.05;
        self.mid_active = mi.abs() > 0.05;
        self.high_active = hi.abs() > 0.05;
        self.active = self.low_active || self.mid_active || self.high_active;
        if !self.active || sample_rate <= 8000.0 {
            self.active = false;
            return;
        }
        if self.low_active {
            self.low.set_low_shelf(200.0, lo, sample_rate);
        }
        if self.mid_active {
            self.mid.set_peaking(1500.0, 1.0, mi, sample_rate);
        }
        if self.high_active {
            self.high.set_high_shelf(6000.0, hi, sample_rate);
        }
    }

    #[inline(always)]
    pub fn process(&mut self, mut l: f32, mut r: f32) -> (f32, f32) {
        if !self.active {
            return (l, r);
        }
        if self.low_active {
            (l, r) = self.low.process(l, r);
        }
        if self.mid_active {
            (l, r) = self.mid.process(l, r);
        }
        if self.high_active {
            (l, r) = self.high.process(l, r);
        }
        (l, r)
    }
}

#[cfg(test)]
mod biquad_eq3_tests {
    use super::*;

    #[test]
    fn soft_limit_returns_zero_for_non_finite_and_preserves_finite() {
        assert_eq!(soft_limit(f32::NAN), 0.0);
        assert_eq!(soft_limit(f32::INFINITY), 0.0);
        assert_eq!(soft_limit(f32::NEG_INFINITY), 0.0);
        assert_eq!(soft_limit(0.5), 0.5);
        assert_eq!(soft_limit(-0.85), -0.85);
        let limited = soft_limit(2.0);
        assert!(limited.is_finite() && limited > 0.85 && limited <= 0.985);
    }

    #[test]
    fn eq3_flat_is_exact_identity_and_bands_stay_finite() {
        let mut eq = BiquadEq3::default();
        eq.set_gains(0.0, 0.0, 0.0, 48_000.0);
        assert_eq!(eq.process(0.37, -0.41), (0.37, -0.41));

        eq.set_gains(9.0, -6.0, 8.0, 48_000.0);
        let mut energy = 0.0_f32;
        for i in 0..512 {
            let s = (i as f32 * 0.04).sin() * 0.25;
            let (l, r) = eq.process(s, -s);
            assert!(l.is_finite() && r.is_finite());
            energy += l * l;
        }
        assert!(energy > 0.1);
    }
}

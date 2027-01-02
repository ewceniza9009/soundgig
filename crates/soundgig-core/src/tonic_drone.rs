//! Continuous Tonic Drone Pad engine with smooth 1.5s crossfade and 12 distinct profiles.

use crate::dsp::{finite_clamp, SvfFilter};
use std::f32::consts::TAU;

#[derive(Clone, Copy, Debug)]
struct DroneProfileSpec {
    intervals: [f32; 4], // semitones relative to C2 + root_note
    weights: [f32; 4],   // per-oscillator mix
    saw_mix: [f32; 4],   // 0.0 = pure sine, 1.0 = sawtooth, negative = triangle
    cutoff_scale: f32,   // multiplier on user brightness_hz
    resonance: f32,      // SVF Q
    lfo_hz: f32,         // slow filter movement rate
    lfo_depth: f32,      // filter modulation depth (fraction)
    bandpass: bool,      // true for vocal/air formant pads
    detune_cents: f32,   // stereo pair richness
}

const PROFILE_SPECS: [DroneProfileSpec; 12] = [
    // 0: sympad (Velvet Swell) - deep warm analog bloom
    DroneProfileSpec {
        intervals: [0.0, 12.0, 19.01, 24.02],
        weights: [0.38, 0.30, 0.20, 0.12],
        saw_mix: [0.0, 0.55, -0.8, 0.0],
        cutoff_scale: 0.72,
        resonance: 0.7,
        lfo_hz: 0.12,
        lfo_depth: 0.34,
        bandpass: false,
        detune_cents: 4.0,
    },
    // 1: limen (Fantasia Shimmer) - bright crystalline octave halo
    DroneProfileSpec {
        intervals: [12.0, 24.03, 31.02, 0.0],
        weights: [0.28, 0.32, 0.22, 0.18],
        saw_mix: [-0.8, 0.65, 0.0, 0.0],
        cutoff_scale: 1.55,
        resonance: 0.85,
        lfo_hz: 0.16,
        lfo_depth: 0.30,
        bandpass: false,
        detune_cents: 6.0,
    },
    // 2: vela (Slow Strings) - rich bowed sawtooth ensemble
    DroneProfileSpec {
        intervals: [0.0, 12.0, 12.06, 24.0],
        weights: [0.32, 0.28, 0.24, 0.16],
        saw_mix: [0.85, 0.90, -0.6, 0.80],
        cutoff_scale: 0.95,
        resonance: 0.72,
        lfo_hz: 0.22,
        lfo_depth: 0.18,
        bandpass: false,
        detune_cents: 7.5,
    },
    // 3: arco (Breathy Choir Air) - ethereal vocal bandpass cloud
    DroneProfileSpec {
        intervals: [12.0, 19.0, 24.0, 36.0],
        weights: [0.34, 0.26, 0.24, 0.16],
        saw_mix: [0.0, 0.0, 0.15, 0.0],
        cutoff_scale: 1.10,
        resonance: 1.15,
        lfo_hz: 0.14,
        lfo_depth: 0.32,
        bandpass: true,
        detune_cents: 3.5,
    },
    // 4: sympad_limen (SymPad + Limen) - wide velvet shimmer
    DroneProfileSpec {
        intervals: [0.0, 12.0, 19.02, 31.03],
        weights: [0.30, 0.26, 0.22, 0.22],
        saw_mix: [0.35, 0.55, -0.7, 0.25],
        cutoff_scale: 1.25,
        resonance: 0.8,
        lfo_hz: 0.15,
        lfo_depth: 0.32,
        bandpass: false,
        detune_cents: 5.5,
    },
    // 5: cello_vela (Cello + Vela) - deep low-octave string bed
    DroneProfileSpec {
        intervals: [-12.0, 0.0, 12.05, 19.0],
        weights: [0.36, 0.30, 0.20, 0.14],
        saw_mix: [0.75, 0.85, 0.60, -0.7],
        cutoff_scale: 0.68,
        resonance: 0.72,
        lfo_hz: 0.18,
        lfo_depth: 0.16,
        bandpass: false,
        detune_cents: 6.5,
    },
    // 6: calliope_arco (Calliope + Arco) - hollow flute-choir air
    DroneProfileSpec {
        intervals: [12.0, 19.0, 24.04, 36.02],
        weights: [0.30, 0.25, 0.25, 0.20],
        saw_mix: [-1.0, 0.0, -0.9, 0.0],
        cutoff_scale: 1.35,
        resonance: 1.05,
        lfo_hz: 0.17,
        lfo_depth: 0.28,
        bandpass: true,
        detune_cents: 4.5,
    },
    // 7: warm - classic warm fifth pad
    DroneProfileSpec {
        intervals: [0.0, 12.0, 19.0, 24.0],
        weights: [0.40, 0.30, 0.18, 0.12],
        saw_mix: [0.45, 0.45, 0.45, 0.45],
        cutoff_scale: 1.0,
        resonance: 0.75,
        lfo_hz: 0.10,
        lfo_depth: 0.12,
        bandpass: false,
        detune_cents: 2.0,
    },
    // 8: shimmer - bright angelic upper-octave sparkle
    DroneProfileSpec {
        intervals: [12.0, 24.0, 31.0, 36.0],
        weights: [0.22, 0.30, 0.26, 0.22],
        saw_mix: [0.35, 0.75, -0.5, 0.55],
        cutoff_scale: 1.85,
        resonance: 0.9,
        lfo_hz: 0.20,
        lfo_depth: 0.35,
        bandpass: false,
        detune_cents: 8.0,
    },
    // 9: sub - heavy bass sub foundation
    DroneProfileSpec {
        intervals: [-12.0, 0.0, 7.0, 12.0],
        weights: [0.48, 0.30, 0.14, 0.08],
        saw_mix: [0.0, -0.9, 0.0, 0.15],
        cutoff_scale: 0.46,
        resonance: 0.65,
        lfo_hz: 0.08,
        lfo_depth: 0.10,
        bandpass: false,
        detune_cents: 1.5,
    },
    // 10: air - soft high ethereal breath
    DroneProfileSpec {
        intervals: [12.0, 19.0, 24.0, 31.0],
        weights: [0.26, 0.26, 0.26, 0.22],
        saw_mix: [0.0, -0.5, 0.0, -0.6],
        cutoff_scale: 1.45,
        resonance: 1.2,
        lfo_hz: 0.13,
        lfo_depth: 0.38,
        bandpass: true,
        detune_cents: 5.0,
    },
    // 11: cathedral - majestic organ-pad major tenth spread
    DroneProfileSpec {
        intervals: [0.0, 12.0, 19.0, 28.0],
        weights: [0.32, 0.28, 0.22, 0.18],
        saw_mix: [0.60, 0.80, 0.50, 0.30],
        cutoff_scale: 1.20,
        resonance: 0.8,
        lfo_hz: 0.09,
        lfo_depth: 0.20,
        bandpass: false,
        detune_cents: 4.0,
    },
];

pub struct TonicDrone {
    sample_rate: f32,
    enabled: bool,
    root_note: u8, // 0..11 (C..B)
    profile: u8,   // 0..11 (PROFILE_SPECS)
    volume: f32,
    brightness_hz: f32,

    // Current & crossfade target gain
    env_gain: f32,
    fade_step: f32,

    // Slow filter movement LFO
    lfo_phase: f32,
    lfo_counter: u32,

    // 4-voice drone
    phases: [f32; 4],
    incs: [f32; 4],
    filter_l: SvfFilter,
    filter_r: SvfFilter,
}

impl TonicDrone {
    pub fn new(sample_rate: f32) -> Self {
        let mut d = Self {
            sample_rate,
            enabled: false,
            root_note: 0, // C
            profile: 0,   // sympad
            volume: 0.35,
            brightness_hz: 950.0,
            env_gain: 0.0,
            fade_step: 1.0 / (1.5 * sample_rate).max(1.0),
            lfo_phase: 0.0,
            lfo_counter: 0,
            phases: [0.0, 0.19, 0.43, 0.71],
            incs: [0.0; 4],
            filter_l: SvfFilter::default(),
            filter_r: SvfFilter::default(),
        };
        d.update_freqs();
        d.apply_filter(d.effective_cutoff(0.0));
        d
    }

    pub fn set_profile(&mut self, profile: u8) {
        let clamped = profile.min((PROFILE_SPECS.len() - 1) as u8);
        if clamped != self.profile {
            self.profile = clamped;
            self.update_freqs();
            self.apply_filter(self.effective_cutoff((self.lfo_phase * TAU).sin()));
        }
    }

    pub fn configure(&mut self, enabled: bool, root_note: u8, volume: f32, brightness_hz: f32) {
        let key_changed = (root_note % 12) != self.root_note;
        self.enabled = enabled;
        self.root_note = root_note % 12;
        self.volume = finite_clamp(volume, 0.0, 1.0, 0.0);
        let safe_bright = finite_clamp(brightness_hz, 120.0, 8000.0, self.brightness_hz);
        if (safe_bright - self.brightness_hz).abs() > 1.0 {
            self.brightness_hz = safe_bright;
            self.apply_filter(self.effective_cutoff((self.lfo_phase * TAU).sin()));
        }
        if key_changed {
            self.update_freqs();
        }
    }

    /// Immediately silences the tonic drone and clears its filter state (zero-alloc, RT-safe).
    pub fn panic(&mut self) {
        self.enabled = false;
        self.env_gain = 0.0;
        self.filter_l.reset();
        self.filter_r.reset();
    }

    #[inline]
    fn spec(&self) -> &DroneProfileSpec {
        &PROFILE_SPECS[self.profile as usize]
    }

    #[inline]
    fn effective_cutoff(&self, lfo_sin: f32) -> f32 {
        let spec = self.spec();
        let base = (self.brightness_hz * spec.cutoff_scale).clamp(140.0, 9000.0);
        (base * (1.0 + lfo_sin * spec.lfo_depth)).clamp(140.0, 9500.0)
    }

    #[inline]
    fn apply_filter(&mut self, cutoff_hz: f32) {
        let q = self.spec().resonance;
        self.filter_l.set_params(cutoff_hz, q, self.sample_rate);
        self.filter_r.set_params(cutoff_hz, q, self.sample_rate);
    }

    fn update_freqs(&mut self) {
        let spec = *self.spec();
        // Base C2 = MIDI 36
        let base_midi = 36.0 + self.root_note as f32;
        for (i, &semi) in spec.intervals.iter().enumerate() {
            let detune = if i % 2 == 0 {
                -spec.detune_cents * 0.005
            } else {
                spec.detune_cents * 0.005
            };
            let freq = 440.0 * 2.0_f32.powf((base_midi + semi + detune - 69.0) / 12.0);
            self.incs[i] = freq / self.sample_rate;
        }
    }

    #[inline]
    pub fn render_sample(&mut self) -> (f32, f32) {
        let target = if self.enabled { self.volume } else { 0.0 };
        if (self.env_gain - target).abs() < self.fade_step {
            self.env_gain = target;
        } else if self.env_gain < target {
            self.env_gain += self.fade_step;
        } else {
            self.env_gain -= self.fade_step;
        }

        if self.env_gain <= 1e-5 {
            return (0.0, 0.0);
        }

        let spec = *self.spec();
        self.lfo_phase = (self.lfo_phase + spec.lfo_hz / self.sample_rate) % 1.0;
        self.lfo_counter = self.lfo_counter.wrapping_add(1);
        if self.lfo_counter & 63 == 0 {
            let lfo_sin = (self.lfo_phase * TAU).sin();
            self.apply_filter(self.effective_cutoff(lfo_sin));
        }

        let mut l = 0.0_f32;
        let mut r = 0.0_f32;
        for (i, &w) in spec.weights.iter().enumerate() {
            let p = self.phases[i];
            self.phases[i] = (p + self.incs[i]) % 1.0;
            let saw = 2.0 * p - 1.0;
            let sine = (p * TAU).sin();
            let tri = 1.0 - 4.0 * (p - 0.5).abs();
            let mix = spec.saw_mix[i];
            let s = if mix < 0.0 {
                let t = -mix;
                (tri * t + sine * (1.0 - t)) * w
            } else {
                (saw * mix + sine * (1.0 - mix)) * w
            };
            if i % 2 == 0 {
                l += s * 0.65;
                r += s * 0.35;
            } else {
                l += s * 0.35;
                r += s * 0.65;
            }
        }

        let (fl, fr) = if spec.bandpass {
            (
                self.filter_l.process_bp(l) * self.env_gain * 0.55,
                self.filter_r.process_bp(r) * self.env_gain * 0.55,
            )
        } else {
            (
                self.filter_l.process_lp(l) * self.env_gain * 0.45,
                self.filter_r.process_lp(r) * self.env_gain * 0.45,
            )
        };
        (fl, fr)
    }
}

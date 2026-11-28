//! Continuous Tonic Drone Pad engine with smooth 1.5s crossfade.

use crate::dsp::SvfFilter;
use std::f32::consts::TAU;

pub struct TonicDrone {
    sample_rate: f32,
    enabled: bool,
    root_note: u8, // 0..11 (C..B)
    volume: f32,
    brightness_hz: f32,

    // Current & crossfade target gain
    env_gain: f32,
    fade_step: f32,

    // 4-voice warm drone (Root-12, Root, Fifth, Octave)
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
            volume: 0.35,
            brightness_hz: 950.0,
            env_gain: 0.0,
            fade_step: 1.0 / (1.5 * sample_rate).max(1.0),
            phases: [0.0, 0.19, 0.43, 0.71],
            incs: [0.0; 4],
            filter_l: SvfFilter::default(),
            filter_r: SvfFilter::default(),
        };
        d.update_freqs();
        d.filter_l.set_params(950.0, 0.75, sample_rate);
        d.filter_r.set_params(950.0, 0.75, sample_rate);
        d
    }

    pub fn configure(&mut self, enabled: bool, root_note: u8, volume: f32, brightness_hz: f32) {
        let key_changed = (root_note % 12) != self.root_note;
        self.enabled = enabled;
        self.root_note = root_note % 12;
        self.volume = volume.clamp(0.0, 1.0);
        if (brightness_hz - self.brightness_hz).abs() > 1.0 {
            self.brightness_hz = brightness_hz.clamp(120.0, 8000.0);
            self.filter_l
                .set_params(self.brightness_hz, 0.75, self.sample_rate);
            self.filter_r
                .set_params(self.brightness_hz, 0.75, self.sample_rate);
        }
        if key_changed {
            self.update_freqs();
        }
    }

    fn update_freqs(&mut self) {
        // Base C2 = MIDI 36
        let base_midi = 36.0 + self.root_note as f32;
        let intervals = [0.0_f32, 12.0, 19.0, 24.0];
        for (i, &semi) in intervals.iter().enumerate() {
            let freq = 440.0 * 2.0_f32.powf((base_midi + semi - 69.0) / 12.0);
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

        let mut l = 0.0_f32;
        let mut r = 0.0_f32;
        let weights = [0.40_f32, 0.30, 0.18, 0.12];
        for (i, &w) in weights.iter().enumerate() {
            let p = self.phases[i];
            self.phases[i] = (p + self.incs[i]) % 1.0;
            // Warm blend of saw + sine for smooth pad body
            let saw = 2.0 * p - 1.0;
            let sine = (p * TAU).sin();
            let s = (saw * 0.45 + sine * 0.55) * w;
            if i % 2 == 0 {
                l += s * 0.65;
                r += s * 0.35;
            } else {
                l += s * 0.35;
                r += s * 0.65;
            }
        }

        let fl = self.filter_l.process_lp(l) * self.env_gain * 0.45;
        let fr = self.filter_r.process_lp(r) * self.env_gain * 0.45;
        (fl, fr)
    }
}

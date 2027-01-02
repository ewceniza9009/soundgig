//! Sample-accurate real-time Arpeggiator (runs directly on the audio thread).

use crate::dsp::finite_clamp;
use crate::performance::ArpPattern;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum ArpDivision {
    Quarter,
    Eighth,
    Sixteenth,
    EighthTriplet,
    SixteenthTriplet,
    GospelSwing,
}

impl ArpDivision {
    pub const ALL: [ArpDivision; 6] = [
        ArpDivision::Quarter,
        ArpDivision::Eighth,
        ArpDivision::Sixteenth,
        ArpDivision::EighthTriplet,
        ArpDivision::SixteenthTriplet,
        ArpDivision::GospelSwing,
    ];

    pub fn label(self) -> &'static str {
        match self {
            ArpDivision::Quarter => "1/4",
            ArpDivision::Eighth => "1/8",
            ArpDivision::Sixteenth => "1/16",
            ArpDivision::EighthTriplet => "1/8T",
            ArpDivision::SixteenthTriplet => "1/16T",
            ArpDivision::GospelSwing => "Gospel Swing",
        }
    }

    pub fn beats_per_step(self) -> f64 {
        match self {
            ArpDivision::Quarter => 1.0,
            ArpDivision::Eighth => 0.5,
            ArpDivision::Sixteenth => 0.25,
            ArpDivision::EighthTriplet => 1.0 / 3.0,
            ArpDivision::SixteenthTriplet => 1.0 / 6.0,
            ArpDivision::GospelSwing => 0.5,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ArpConfig {
    pub enabled: bool,
    pub latch: bool,
    pub pattern: ArpPattern,
    pub division: ArpDivision,
    pub bpm: f32,
    pub octaves: u8,
    pub gate: f32,
    pub swing: f32,
}

impl Default for ArpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            latch: false,
            pattern: ArpPattern::Up,
            division: ArpDivision::Eighth,
            bpm: 120.0,
            octaves: 1,
            gate: 0.72,
            swing: 0.0,
        }
    }
}

pub enum ArpEvent {
    NoteOn { note: u8, velocity: u8 },
    NoteOff { note: u8 },
}

pub struct Arpeggiator {
    sample_rate: f64,
    pub cfg: ArpConfig,
    held_notes: Vec<(u8, u8)>, // (note, velocity), sorted by note
    physically_held: [bool; 128],
    step_index: usize,
    up_dir: bool,
    swing_odd: bool,
    sample_counter: u64,
    current_playing: Option<u8>,
    rng_state: u32,
}

impl Arpeggiator {
    pub fn new(sample_rate: f64) -> Self {
        Self {
            sample_rate,
            cfg: ArpConfig::default(),
            held_notes: Vec::with_capacity(128),
            physically_held: [false; 128],
            step_index: 0,
            up_dir: true,
            swing_odd: false,
            sample_counter: 0,
            current_playing: None,
            rng_state: 0x1234_5678,
        }
    }

    pub fn set_config(&mut self, cfg: ArpConfig) -> Option<u8> {
        let was_enabled = self.cfg.enabled;
        self.cfg = cfg;
        if was_enabled && !cfg.enabled {
            self.held_notes.clear();
            self.physically_held.fill(false);
            self.step_index = 0;
            self.swing_odd = false;
            return self.current_playing.take();
        }
        None
    }

    pub fn note_on(&mut self, note: u8, velocity: u8) {
        let note = note.min(127);
        let velocity = velocity.min(127);
        if self.cfg.latch && self.physically_held.iter().all(|&h| !h) {
            // New chord in latch mode replaces previous latched chord
            self.held_notes.clear();
            self.step_index = 0;
            self.swing_odd = false;
        }
        self.physically_held[note as usize] = true;
        if let Some(entry) = self.held_notes.iter_mut().find(|(n, _)| *n == note) {
            entry.1 = velocity;
        } else if self.held_notes.len() < self.held_notes.capacity() {
            self.held_notes.push((note, velocity));
            // sort_unstable_by_key is strictly in-place (zero heap allocation on RT thread)
            self.held_notes.sort_unstable_by_key(|(n, _)| *n);
        }
    }

    pub fn note_off(&mut self, note: u8) -> Option<u8> {
        let note = note.min(127);
        self.physically_held[note as usize] = false;
        if !self.cfg.latch {
            self.held_notes.retain(|(n, _)| *n != note);
            if self.held_notes.is_empty() {
                self.step_index = 0;
                self.swing_odd = false;
                self.sample_counter = 0;
                return self.current_playing.take();
            }
        }
        None
    }

    pub fn clear(&mut self) -> Option<u8> {
        self.held_notes.clear();
        self.physically_held.fill(false);
        self.step_index = 0;
        self.swing_odd = false;
        self.sample_counter = 0;
        self.current_playing.take()
    }

    #[inline]
    fn step_samples_for_phase(base_step_f64: f64, effective_swing: f32, odd: bool) -> u64 {
        let delta = (effective_swing as f64) * 0.4;
        let factor = if odd { 1.0 + delta } else { 1.0 - delta };
        (base_step_f64 * factor).max(64.0) as u64
    }

    /// Advance by `frames` samples, emitting NoteOff/NoteOn pairs across multiple steps
    /// when a single buffer spans more than one step (capped for RT zero-allocation safety).
    pub fn advance(&mut self, frames: usize, out: &mut Vec<ArpEvent>) {
        out.clear();
        if !self.cfg.enabled || self.held_notes.is_empty() {
            return;
        }

        const MAX_STEPS_PER_ADVANCE: usize = 32;
        let bpm = finite_clamp(self.cfg.bpm, 30.0, 300.0, 120.0);
        let gate = finite_clamp(self.cfg.gate, 0.1, 0.98, 0.75);
        let base_swing = finite_clamp(self.cfg.swing, 0.0, 0.75, 0.0);
        let effective_swing = if matches!(self.cfg.division, ArpDivision::GospelSwing) {
            base_swing.max(0.25)
        } else {
            base_swing
        };
        let sec_per_beat = 60.0 / (bpm as f64);
        let base_step_f64 = sec_per_beat * self.cfg.division.beats_per_step() * self.sample_rate;

        let mut steps_emitted = 0usize;
        if self.sample_counter == 0 && out.len() + 2 <= out.capacity() {
            if let Some(prev) = self.current_playing.take() {
                out.push(ArpEvent::NoteOff { note: prev });
            }
            if let Some((note, vel)) = self.next_note() {
                self.current_playing = Some(note);
                out.push(ArpEvent::NoteOn {
                    note,
                    velocity: vel,
                });
            }
            steps_emitted += 1;
        }

        self.sample_counter += frames as u64;

        let mut current_step_samples =
            Self::step_samples_for_phase(base_step_f64, effective_swing, self.swing_odd);
        while self.sample_counter >= current_step_samples
            && steps_emitted < MAX_STEPS_PER_ADVANCE
            && out.len() + 2 <= out.capacity()
        {
            self.sample_counter -= current_step_samples;
            self.swing_odd = !self.swing_odd;
            current_step_samples =
                Self::step_samples_for_phase(base_step_f64, effective_swing, self.swing_odd);
            if let Some(prev) = self.current_playing.take() {
                out.push(ArpEvent::NoteOff { note: prev });
            }
            if let Some((note, vel)) = self.next_note() {
                self.current_playing = Some(note);
                out.push(ArpEvent::NoteOn {
                    note,
                    velocity: vel,
                });
            }
            steps_emitted += 1;
        }

        if self.sample_counter >= current_step_samples {
            self.sample_counter %= current_step_samples;
        }

        let gate_samples = ((current_step_samples as f64) * (gate as f64)) as u64;
        if self.sample_counter >= gate_samples && out.len() < out.capacity() {
            if let Some(prev) = self.current_playing.take() {
                out.push(ArpEvent::NoteOff { note: prev });
            }
        }
    }

    #[inline]
    fn expanded_note(&self, idx: usize) -> (u8, u8) {
        let len = self.held_notes.len();
        let base_idx = idx % len;
        let oct_offset = (idx / len) as u8 * 12;
        let (base_note, vel) = self.held_notes[base_idx];
        ((base_note + oct_offset).min(127), vel)
    }

    fn next_note(&mut self) -> Option<(u8, u8)> {
        let len = self.held_notes.len();
        if len == 0 {
            return None;
        }
        let octs = self.cfg.octaves.clamp(1, 4) as usize;
        let total = len * octs;

        match self.cfg.pattern {
            ArpPattern::Up => {
                let i = self.step_index % total;
                self.step_index = (self.step_index + 1) % total;
                Some(self.expanded_note(i))
            }
            ArpPattern::Down => {
                let i = (total - 1).saturating_sub(self.step_index % total);
                self.step_index = (self.step_index + 1) % total;
                Some(self.expanded_note(i))
            }
            ArpPattern::UpDown => {
                let idx = if total <= 1 {
                    0
                } else {
                    let cur = self.step_index.min(total - 1);
                    if self.up_dir {
                        if cur + 1 >= total {
                            self.up_dir = false;
                            self.step_index = total.saturating_sub(2);
                        } else {
                            self.step_index = cur + 1;
                        }
                    } else if cur == 0 {
                        self.up_dir = true;
                        self.step_index = 1.min(total - 1);
                    } else {
                        self.step_index = cur - 1;
                    }
                    cur
                };
                Some(self.expanded_note(idx))
            }
            ArpPattern::Random => {
                self.rng_state ^= self.rng_state << 13;
                self.rng_state ^= self.rng_state >> 17;
                self.rng_state ^= self.rng_state << 5;
                let idx = (self.rng_state as usize) % total;
                Some(self.expanded_note(idx))
            }
            ArpPattern::ChordStrum => {
                let i = self.step_index % total;
                self.step_index = (self.step_index + 1) % total;
                let (note, vel) = self.expanded_note(i);
                let denom = total.saturating_sub(1).max(1) as f32;
                let ramp = 0.84 + 0.16 * (i as f32 / denom);
                let strum_vel = ((vel as f32) * ramp).round().clamp(1.0, 127.0) as u8;
                Some((note, strum_vel))
            }
            ArpPattern::GospelRoll => {
                // Zero-alloc sequence: [root, grace(+3, 85% vel), fifth(+7 or 2nd note), ...rest]
                let seq_len = total + 2;
                let k = self.step_index % seq_len;
                self.step_index = (self.step_index + 1) % seq_len;
                let (root_note, root_vel) = self.expanded_note(0);
                match k {
                    0 => Some((root_note, root_vel)),
                    1 => {
                        let grace_note = root_note.saturating_add(3).min(127);
                        let grace_vel = ((root_vel as f32) * 0.85).round().clamp(1.0, 127.0) as u8;
                        Some((grace_note, grace_vel))
                    }
                    2 => {
                        let target_fifth = root_note.saturating_add(7);
                        let mut found = None;
                        for j in 0..total {
                            let cand = self.expanded_note(j);
                            if cand.0 == target_fifth {
                                found = Some(cand);
                                break;
                            }
                        }
                        Some(found.unwrap_or_else(|| self.expanded_note(1.min(total - 1))))
                    }
                    _ => Some(self.expanded_note((k - 2) % total)),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arpeggiator_advances_multiple_steps_on_large_buffer() {
        let mut arp = Arpeggiator::new(48_000.0);
        arp.set_config(ArpConfig {
            enabled: true,
            latch: false,
            pattern: ArpPattern::Up,
            division: ArpDivision::Eighth,
            bpm: 120.0, // 0.25s per eighth = 12_000 samples @ 48kHz
            octaves: 1,
            gate: 0.5,
            swing: 0.0,
        });
        arp.note_on(60, 100);
        arp.note_on(64, 100);
        arp.note_on(67, 100);

        let step_samples = 12_000usize;
        let mut events = Vec::with_capacity(64);
        arp.advance(step_samples * 3 + 10, &mut events);

        let note_ons: Vec<u8> = events
            .iter()
            .filter_map(|e| match *e {
                ArpEvent::NoteOn { note, .. } => Some(note),
                _ => None,
            })
            .collect();
        // Initial step (60) + 3 wrapped steps (64, 67, 60)
        assert_eq!(note_ons, vec![60, 64, 67, 60]);
    }

    #[test]
    fn gospel_roll_emits_root_grace_fifth_then_remaining_notes() {
        let mut arp = Arpeggiator::new(48_000.0);
        arp.set_config(ArpConfig {
            enabled: true,
            latch: false,
            pattern: ArpPattern::GospelRoll,
            division: ArpDivision::Eighth,
            bpm: 120.0,
            octaves: 1,
            gate: 0.75,
            swing: 0.0,
        });
        arp.note_on(60, 100);
        arp.note_on(64, 100);
        arp.note_on(67, 100);

        let mut events = Vec::with_capacity(64);
        arp.advance(12_000 * 4 + 10, &mut events);
        let note_ons: Vec<(u8, u8)> = events
            .iter()
            .filter_map(|e| match *e {
                ArpEvent::NoteOn { note, velocity } => Some((note, velocity)),
                _ => None,
            })
            .collect();
        assert_eq!(note_ons[0], (60, 100));
        assert_eq!(note_ons[1], (63, 85));
        assert_eq!(note_ons[2], (67, 100));
        assert_eq!(note_ons[3], (64, 100));
        assert_eq!(note_ons[4], (67, 100));
    }

    #[test]
    fn chord_strum_orders_bottom_up_with_gentle_velocity_ramp() {
        let mut arp = Arpeggiator::new(48_000.0);
        arp.set_config(ArpConfig {
            enabled: true,
            latch: false,
            pattern: ArpPattern::ChordStrum,
            division: ArpDivision::SixteenthTriplet,
            bpm: 120.0,
            octaves: 1,
            gate: 0.75,
            swing: 0.0,
        });
        arp.note_on(60, 100);
        arp.note_on(64, 100);
        arp.note_on(67, 100);

        // 1/16T at 120 BPM = 0.5 * (1/6) * 48000 = 4000 samples
        let mut events = Vec::with_capacity(64);
        arp.advance(4000 * 2 + 10, &mut events);
        let note_ons: Vec<(u8, u8)> = events
            .iter()
            .filter_map(|e| match *e {
                ArpEvent::NoteOn { note, velocity } => Some((note, velocity)),
                _ => None,
            })
            .collect();
        assert_eq!(note_ons.len(), 3);
        assert_eq!(
            note_ons.iter().map(|(n, _)| *n).collect::<Vec<_>>(),
            vec![60, 64, 67]
        );
        assert!(note_ons[0].1 <= note_ons[1].1 && note_ons[1].1 <= note_ons[2].1);
    }

    #[test]
    fn gospel_swing_alternates_short_and_long_steps_and_sanitizes_nan() {
        let base = 12_000.0_f64;
        let even = Arpeggiator::step_samples_for_phase(base, 0.25, false);
        let odd = Arpeggiator::step_samples_for_phase(base, 0.25, true);
        assert!(even < odd);
        assert_eq!(even + odd, (base * 2.0) as u64);

        let mut arp = Arpeggiator::new(48_000.0);
        arp.set_config(ArpConfig {
            enabled: true,
            latch: false,
            pattern: ArpPattern::Up,
            division: ArpDivision::GospelSwing,
            bpm: 120.0,
            octaves: 1,
            gate: 0.75,
            swing: f32::NAN,
        });
        arp.note_on(60, 100);
        arp.note_on(67, 100);

        let mut events = Vec::with_capacity(64);
        // Should not panic or stall with NaN swing; GospelSwing enforces >= 0.25
        arp.advance(even as usize + 5, &mut events);
        let note_ons: Vec<u8> = events
            .iter()
            .filter_map(|e| match *e {
                ArpEvent::NoteOn { note, .. } => Some(note),
                _ => None,
            })
            .collect();
        assert_eq!(note_ons, vec![60, 67]);
    }
}

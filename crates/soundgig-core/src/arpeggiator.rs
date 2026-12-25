//! Sample-accurate real-time Arpeggiator (runs directly on the audio thread).

use crate::dsp::finite_clamp;
use crate::performance::ArpPattern;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum ArpDivision {
    Quarter,
    Eighth,
    Sixteenth,
    EighthTriplet,
}

impl ArpDivision {
    pub const ALL: [ArpDivision; 4] = [
        ArpDivision::Quarter,
        ArpDivision::Eighth,
        ArpDivision::Sixteenth,
        ArpDivision::EighthTriplet,
    ];

    pub fn label(self) -> &'static str {
        match self {
            ArpDivision::Quarter => "1/4",
            ArpDivision::Eighth => "1/8",
            ArpDivision::Sixteenth => "1/16",
            ArpDivision::EighthTriplet => "1/8T",
        }
    }

    pub fn beats_per_step(self) -> f64 {
        match self {
            ArpDivision::Quarter => 1.0,
            ArpDivision::Eighth => 0.5,
            ArpDivision::Sixteenth => 0.25,
            ArpDivision::EighthTriplet => 1.0 / 3.0,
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
        self.sample_counter = 0;
        self.current_playing.take()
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
        let sec_per_beat = 60.0 / (bpm as f64);
        let step_samples =
            (sec_per_beat * self.cfg.division.beats_per_step() * self.sample_rate).max(64.0) as u64;
        let gate_samples = ((step_samples as f64) * (gate as f64)) as u64;

        let mut steps_emitted = 0usize;
        if self.sample_counter == 0 {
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

        while self.sample_counter >= step_samples && steps_emitted < MAX_STEPS_PER_ADVANCE {
            self.sample_counter -= step_samples;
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

        if self.sample_counter >= step_samples {
            self.sample_counter %= step_samples;
        }

        if self.sample_counter >= gate_samples {
            if let Some(prev) = self.current_playing.take() {
                out.push(ArpEvent::NoteOff { note: prev });
            }
        }
    }

    fn next_note(&mut self) -> Option<(u8, u8)> {
        let len = self.held_notes.len();
        if len == 0 {
            return None;
        }
        let octs = self.cfg.octaves.clamp(1, 4) as usize;
        let total = len * octs;

        let idx = match self.cfg.pattern {
            ArpPattern::Up => {
                let i = self.step_index % total;
                self.step_index = (self.step_index + 1) % total;
                i
            }
            ArpPattern::Down => {
                let i = (total - 1).saturating_sub(self.step_index % total);
                self.step_index = (self.step_index + 1) % total;
                i
            }
            ArpPattern::UpDown => {
                if total <= 1 {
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
                }
            }
            ArpPattern::Random => {
                self.rng_state ^= self.rng_state << 13;
                self.rng_state ^= self.rng_state >> 17;
                self.rng_state ^= self.rng_state << 5;
                (self.rng_state as usize) % total
            }
        };

        let base_idx = idx % len;
        let oct_offset = (idx / len) as u8 * 12;
        let (base_note, vel) = self.held_notes[base_idx];
        Some(((base_note + oct_offset).min(127), vel))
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
}

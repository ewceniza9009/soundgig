//! Live performance helpers: Scale Lock, Velocity Curves, and Arpeggiator.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ScaleType {
    Chromatic,
    Major,
    NaturalMinor,
    Dorian,
    Mixolydian,
    PentatonicMajor,
    PentatonicMinor,
    Blues,
    HarmonicMinor,
}

impl ScaleType {
    pub const ALL: [ScaleType; 9] = [
        ScaleType::Chromatic,
        ScaleType::Major,
        ScaleType::NaturalMinor,
        ScaleType::Dorian,
        ScaleType::Mixolydian,
        ScaleType::PentatonicMajor,
        ScaleType::PentatonicMinor,
        ScaleType::Blues,
        ScaleType::HarmonicMinor,
    ];

    pub fn label(self) -> &'static str {
        match self {
            ScaleType::Chromatic => "Chromatic (Off)",
            ScaleType::Major => "Major",
            ScaleType::NaturalMinor => "Natural Minor",
            ScaleType::Dorian => "Dorian",
            ScaleType::Mixolydian => "Mixolydian",
            ScaleType::PentatonicMajor => "Pentatonic Major",
            ScaleType::PentatonicMinor => "Pentatonic Minor",
            ScaleType::Blues => "Blues",
            ScaleType::HarmonicMinor => "Harmonic Minor",
        }
    }

    pub fn intervals(self) -> &'static [u8] {
        match self {
            ScaleType::Chromatic => &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
            ScaleType::Major => &[0, 2, 4, 5, 7, 9, 11],
            ScaleType::NaturalMinor => &[0, 2, 3, 5, 7, 8, 10],
            ScaleType::Dorian => &[0, 2, 3, 5, 7, 9, 10],
            ScaleType::Mixolydian => &[0, 2, 4, 5, 7, 9, 10],
            ScaleType::PentatonicMajor => &[0, 2, 4, 7, 9],
            ScaleType::PentatonicMinor => &[0, 3, 5, 7, 10],
            ScaleType::Blues => &[0, 3, 5, 6, 7, 10],
            ScaleType::HarmonicMinor => &[0, 2, 3, 5, 7, 8, 11],
        }
    }
}

/// Snap an incoming MIDI note to the nearest note in `scale` rooted at `root` (0..11).
pub fn quantize_note_to_scale(note: u8, root: u8, scale: ScaleType) -> u8 {
    if scale == ScaleType::Chromatic {
        return note;
    }
    let ints = scale.intervals();
    let rel = ((note as i32 - root as i32).rem_euclid(12)) as u8;
    let mut best_semi = ints[0];
    let mut best_dist = 12i32;
    for &s in ints {
        let d = (s as i32 - rel as i32).abs();
        if d < best_dist {
            best_dist = d;
            best_semi = s;
        }
    }
    let diff = best_semi as i32 - rel as i32;
    (note as i32 + diff).clamp(0, 127) as u8
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VelocityCurve {
    Linear,
    Soft,
    Hard,
    Fixed100,
    Exponential,
}

impl VelocityCurve {
    pub const ALL: [VelocityCurve; 5] = [
        VelocityCurve::Linear,
        VelocityCurve::Soft,
        VelocityCurve::Hard,
        VelocityCurve::Fixed100,
        VelocityCurve::Exponential,
    ];

    pub fn label(self) -> &'static str {
        match self {
            VelocityCurve::Linear => "Linear",
            VelocityCurve::Soft => "Soft (Easy)",
            VelocityCurve::Hard => "Hard (Heavy)",
            VelocityCurve::Fixed100 => "Fixed 100",
            VelocityCurve::Exponential => "Exponential",
        }
    }

    pub fn apply(self, vel: u8) -> u8 {
        if vel == 0 {
            return 0;
        }
        let x = (vel as f32 / 127.0).clamp(0.0, 1.0);
        let y = match self {
            VelocityCurve::Linear => x,
            VelocityCurve::Soft => x.powf(0.65),
            VelocityCurve::Hard => x.powf(1.65),
            VelocityCurve::Fixed100 => 100.0 / 127.0,
            VelocityCurve::Exponential => x * x,
        };
        (y * 127.0).round().clamp(1.0, 127.0) as u8
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ArpPattern {
    Up,
    Down,
    UpDown,
    Random,
    ChordStrum,
    GospelRoll,
}

impl ArpPattern {
    pub const ALL: [ArpPattern; 6] = [
        ArpPattern::Up,
        ArpPattern::Down,
        ArpPattern::UpDown,
        ArpPattern::Random,
        ArpPattern::ChordStrum,
        ArpPattern::GospelRoll,
    ];

    pub fn label(self) -> &'static str {
        match self {
            ArpPattern::Up => "Up",
            ArpPattern::Down => "Down",
            ArpPattern::UpDown => "Up / Down",
            ArpPattern::Random => "Random",
            ArpPattern::ChordStrum => "Chord Strum",
            ArpPattern::GospelRoll => "Gospel Roll",
        }
    }
}

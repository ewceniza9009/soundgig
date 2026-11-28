//! Persistent desktop preferences, favorite patches & MIDI Learn mappings (`%APPDATA%\SoundGig\settings.json`).

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum MidiLearnTarget {
    MasterVolume,
    Layer1Volume,
    Layer2Volume,
    Layer3Volume,
    Layer4Volume,
    ReverbMix,
    DelayMix,
    ChorusMix,
    ShimmerMix,
    RotarySpeed,
    TubeDrive,
    DroneToggle,
    NextPatch,
    PrevPatch,
    LooperRecPlay,
}

impl MidiLearnTarget {
    pub const ALL: &'static [MidiLearnTarget] = &[
        Self::MasterVolume,
        Self::Layer1Volume,
        Self::Layer2Volume,
        Self::Layer3Volume,
        Self::Layer4Volume,
        Self::ReverbMix,
        Self::DelayMix,
        Self::ChorusMix,
        Self::ShimmerMix,
        Self::RotarySpeed,
        Self::TubeDrive,
        Self::DroneToggle,
        Self::NextPatch,
        Self::PrevPatch,
        Self::LooperRecPlay,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::MasterVolume => "Master Volume",
            Self::Layer1Volume => "Layer 1 Volume",
            Self::Layer2Volume => "Layer 2 Volume",
            Self::Layer3Volume => "Layer 3 Volume",
            Self::Layer4Volume => "Layer 4 Volume",
            Self::ReverbMix => "Reverb Mix",
            Self::DelayMix => "Delay Mix",
            Self::ChorusMix => "Chorus Mix",
            Self::ShimmerMix => "Worship Shimmer",
            Self::RotarySpeed => "B3 Rotary Speed",
            Self::TubeDrive => "Tube Drive",
            Self::DroneToggle => "Tonic Drone On/Off",
            Self::NextPatch => "Setlist Next Patch",
            Self::PrevPatch => "Setlist Prev Patch",
            Self::LooperRecPlay => "Looper Rec/Play",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub selected_output: Option<String>,
    pub buffer_frames: u32,
    pub selected_midi: Option<String>,
    pub sunlight_mode: bool,
    pub show_keyboard: bool,
    pub show_qwerty_labels: bool,
    pub key_zoom: u8,
    pub default_vel: u8,
    pub master_transpose: i8,
    pub pad_layer_bank: String,
    pub pad_layer_volume: f32,
    pub active_triton_bank: String,
    pub favorites: HashSet<String>,
    pub midi_mappings: HashMap<u8, MidiLearnTarget>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            selected_output: None,
            buffer_frames: 0, // Auto (Clean WASAPI Default period)
            selected_midi: None,
            sunlight_mode: false,
            show_keyboard: true,
            show_qwerty_labels: true,
            key_zoom: 0,
            default_vel: 95,
            master_transpose: 0,
            pad_layer_bank: "sf_roland_sc55_warm_pad".into(),
            pad_layer_volume: 0.34,
            active_triton_bank: "COMBI".into(),
            favorites: HashSet::new(),
            midi_mappings: HashMap::new(),
        }
    }
}

impl AppSettings {
    pub fn config_path() -> PathBuf {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let dir = PathBuf::from(appdata).join("SoundGig");
            let _ = std::fs::create_dir_all(&dir);
            return dir.join("settings.json");
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                return parent.join("soundgig_settings.json");
            }
        }
        PathBuf::from("soundgig_settings.json")
    }

    pub fn load() -> Self {
        let path = Self::config_path();
        Self::load_from(&path)
    }

    pub fn load_from(path: &std::path::Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<Self>(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self) {
        let path = Self::config_path();
        let _ = self.save_to(&path);
    }

    pub fn save_to(&self, path: &std::path::Path) -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(self).map_err(std::io::Error::other)?;
        std::fs::write(path, json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_roundtrip_favorites_and_midi_learn() {
        let tmp = std::env::temp_dir().join("soundgig_test_settings.json");
        let _ = std::fs::remove_file(&tmp);

        let mut cfg = AppSettings {
            selected_output: Some("Headphones (K12)".into()),
            buffer_frames: 256,
            sunlight_mode: true,
            ..Default::default()
        };
        cfg.favorites.insert("A020".into());
        cfg.favorites.insert("combi_worship_piano".into());
        cfg.midi_mappings.insert(21, MidiLearnTarget::ReverbMix);
        cfg.midi_mappings.insert(22, MidiLearnTarget::RotarySpeed);
        cfg.save_to(&tmp).expect("save settings");

        let loaded = AppSettings::load_from(&tmp);
        assert_eq!(loaded.selected_output.as_deref(), Some("Headphones (K12)"));
        assert_eq!(loaded.buffer_frames, 256);
        assert!(loaded.sunlight_mode);
        assert!(loaded.favorites.contains("A020"));
        assert!(loaded.favorites.contains("combi_worship_piano"));
        assert_eq!(
            loaded.midi_mappings.get(&21),
            Some(&MidiLearnTarget::ReverbMix)
        );
        assert_eq!(
            loaded.midi_mappings.get(&22),
            Some(&MidiLearnTarget::RotarySpeed)
        );
        let _ = std::fs::remove_file(&tmp);
    }
}

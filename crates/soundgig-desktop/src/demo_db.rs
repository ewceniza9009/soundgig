//! Imports the 20 built-in 30-second demo clips from `X:\midikey`.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct DemoEvent {
    pub time: u32,
    pub note: u8,
    #[serde(default = "default_vel")]
    pub vel: u8,
    #[serde(default = "default_dur")]
    pub dur: u32,
}

fn default_vel() -> u8 {
    100
}
fn default_dur() -> u32 {
    350
}

#[derive(Debug, Clone, Deserialize)]
pub struct DemoSong {
    #[allow(dead_code)]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub combi: Option<String>,
    #[serde(rename = "durationMs", default = "default_dur_ms")]
    pub duration_ms: u32,
    #[serde(rename = "embeddedInsts", default)]
    pub embedded_insts: Vec<String>,
    #[serde(default)]
    pub events: Vec<DemoEvent>,
}

fn default_dur_ms() -> u32 {
    30_000
}

pub struct DemoDatabase {
    pub songs: Vec<DemoSong>,
}

impl DemoDatabase {
    pub fn load_embedded() -> Self {
        let raw = include_str!("../../../assets/demo_songs.json");
        let songs = serde_json::from_str::<Vec<DemoSong>>(raw).unwrap_or_default();
        Self { songs }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_all_20_midikey_demo_songs() {
        let db = DemoDatabase::load_embedded();
        assert_eq!(db.songs.len(), 20);
        for s in &db.songs {
            assert!(!s.events.is_empty(), "Demo song {} has no events", s.id);
        }
    }
}

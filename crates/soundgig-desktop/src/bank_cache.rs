//! Fast `.sgig` bank catalog & non-blocking LRU RAM cache (< 1ms cached patch switching).
//!
//! Uses lock-free atomics for RAM telemetry & load-completion notifications so the
//! UI thread NEVER blocks on disk I/O and never incurs per-frame mutex storms.

use soundgig_core::{
    encode_pcm16, load_sgig_file, write_sgig_file, BankMeta, DecodedSample, LoadedBank,
    SampleCodec, SampleEntryMeta,
};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BankCategory {
    #[allow(dead_code)]
    All,
    Piano,
    Synth,
    SoundFont,
    Bank,
}

impl BankCategory {
    pub fn label(self) -> &'static str {
        match self {
            BankCategory::All => "All Categories",
            BankCategory::Piano => "Pianos (Abletunes)",
            BankCategory::Synth => "Synths / EDM",
            BankCategory::SoundFont => "SoundFonts (GM)",
            BankCategory::Bank => "Workstation Banks",
        }
    }
}

#[derive(Debug, Clone)]
pub struct BankEntry {
    pub id: String,
    pub display_name: String,
    pub category: BankCategory,
    pub path: PathBuf,
}

struct CachedItem {
    bank: Arc<LoadedBank>,
    bytes: usize,
    last_used: u64,
}

pub struct BankCache {
    pub banks_dir: PathBuf,
    pub entries: Vec<BankEntry>,
    entry_index: HashMap<String, usize>,
    loaded: Arc<Mutex<HashMap<String, CachedItem>>>,
    loading: Arc<Mutex<HashSet<String>>>,
    pinned: Arc<Mutex<HashSet<String>>>,
    tick: Arc<AtomicU64>,
    total_bytes: Arc<AtomicUsize>,
    version: Arc<AtomicU64>,
    max_ram_bytes: usize,
}

impl BankCache {
    pub fn scan(banks_dir: &Path) -> Self {
        let mut entries = Vec::new();
        if let Ok(rd) = fs::read_dir(banks_dir) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) == Some("sgig") {
                    let id = p
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("unknown")
                        .to_string();
                    let display_name = prettify_id(&id);
                    let category = if id.starts_with("abletunes_") {
                        BankCategory::Piano
                    } else if id.starts_with("sample_")
                        || id.starts_with("animal_")
                        || id.starts_with("bloom_")
                        || id.starts_with("edm_")
                        || id.starts_with("omega_")
                    {
                        BankCategory::Synth
                    } else if id.starts_with("sf_") {
                        BankCategory::SoundFont
                    } else {
                        BankCategory::Bank
                    };
                    entries.push(BankEntry {
                        id,
                        display_name,
                        category,
                        path: p,
                    });
                }
            }
        }
        entries.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        let entry_index: HashMap<String, usize> = entries
            .iter()
            .enumerate()
            .map(|(i, e)| (e.id.clone(), i))
            .collect();
        Self {
            banks_dir: banks_dir.to_path_buf(),
            entries,
            entry_index,
            loaded: Arc::new(Mutex::new(HashMap::new())),
            loading: Arc::new(Mutex::new(HashSet::new())),
            pinned: Arc::new(Mutex::new(HashSet::new())),
            tick: Arc::new(AtomicU64::new(1)),
            total_bytes: Arc::new(AtomicUsize::new(0)),
            version: Arc::new(AtomicU64::new(0)),
            max_ram_bytes: 1024 * 1024 * 1024, // 1 GB Desktop LRU cap
        }
    }

    pub fn set_pinned(&self, ids: HashSet<String>) {
        if let Ok(mut p) = self.pinned.lock() {
            *p = ids;
        }
    }

    /// Lock-free O(1) RAM usage in MB.
    #[inline]
    pub fn total_ram_mb(&self) -> f32 {
        self.total_bytes.load(Ordering::Relaxed) as f32 / (1024.0 * 1024.0)
    }

    /// Lock-free version counter incremented whenever any background load completes.
    #[inline]
    pub fn version(&self) -> u64 {
        self.version.load(Ordering::Acquire)
    }

    /// Single-lock snapshot of `(loaded_ids, loading_ids)` for fast UI status rendering.
    pub fn status_snapshot(&self) -> (HashSet<String>, HashSet<String>) {
        let loaded_ids = self
            .loaded
            .lock()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        let loading_ids = self
            .loading
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default();
        (loaded_ids, loading_ids)
    }

    pub fn get_cached(&self, id: &str) -> Option<Arc<LoadedBank>> {
        let mut map = self.loaded.lock().ok()?;
        if let Some(item) = map.get_mut(id) {
            item.last_used = self.tick.fetch_add(1, Ordering::Relaxed);
            return Some(Arc::clone(&item.bank));
        }
        None
    }

    #[allow(dead_code)]
    pub fn is_loading(&self, id: &str) -> bool {
        self.loading
            .lock()
            .map(|s| s.contains(id))
            .unwrap_or(false)
    }

    /// Non-blocking cache lookup: returns RAM bank immediately if cached, or kicks off
    /// a background load if not yet in RAM (never stalls the UI thread on disk I/O!).
    pub fn get_cached_or_request(&self, id: &str) -> Option<Arc<LoadedBank>> {
        if let Some(b) = self.get_cached(id) {
            return Some(b);
        }
        self.request_load(id);
        None
    }

    /// Preload a bank in a background thread so UI & audio never stall.
    pub fn request_load(&self, id: &str) {
        if self.get_cached(id).is_some() {
            return;
        }
        let Some(&idx) = self.entry_index.get(id) else {
            return;
        };
        let entry = self.entries[idx].clone();
        {
            let Ok(mut set) = self.loading.lock() else {
                return;
            };
            if !set.insert(entry.id.clone()) {
                return;
            }
        }

        let loaded = Arc::clone(&self.loaded);
        let loading = Arc::clone(&self.loading);
        let pinned = Arc::clone(&self.pinned);
        let tick = Arc::clone(&self.tick);
        let total_bytes = Arc::clone(&self.total_bytes);
        let version = Arc::clone(&self.version);
        let max_bytes = self.max_ram_bytes;

        std::thread::spawn(move || {
            match load_sgig_file(&entry.path) {
                Ok(bank) => {
                    let bytes: usize = bank
                        .samples
                        .iter()
                        .map(|s| s.pcm.len() * std::mem::size_of::<i16>())
                        .sum();
                    let now = tick.fetch_add(1, Ordering::Relaxed);
                    if let Ok(mut map) = loaded.lock() {
                        map.insert(
                            entry.id.clone(),
                            CachedItem {
                                bank: Arc::new(bank),
                                bytes,
                                last_used: now,
                            },
                        );
                        // Evict oldest unpinned banks if over LRU budget
                        let pin_set = pinned.lock().map(|g| g.clone()).unwrap_or_default();
                        loop {
                            let total: usize = map.values().map(|v| v.bytes).sum();
                            if total <= max_bytes {
                                total_bytes.store(total, Ordering::Relaxed);
                                break;
                            }
                            let victim = map
                                .iter()
                                .filter(|(k, _)| !pin_set.contains(*k) && *k != &entry.id)
                                .min_by_key(|(_, v)| v.last_used)
                                .map(|(k, _)| k.clone());
                            if let Some(k) = victim {
                                map.remove(&k);
                            } else {
                                total_bytes.store(total, Ordering::Relaxed);
                                break;
                            }
                        }
                    }
                }
                Err(e) => log::warn!("Failed to load {}: {e}", entry.path.display()),
            }
            if let Ok(mut set) = loading.lock() {
                set.remove(&entry.id);
            }
            version.fetch_add(1, Ordering::Release);
        });
    }

    /// Convert a decoded user audio file (WAV/FLAC/MP3/OGG) into a lossless `.sgig` bank,
    /// save it to `banks_dir`, register it immediately in RAM cache, and return `(bank_id, display_name)`.
    pub fn import_pcm_as_bank(
        &mut self,
        raw_name: &str,
        pcm: Arc<Vec<f32>>,
        channels: usize,
        sample_rate: u32,
        root_note: u8,
    ) -> Result<(String, String), String> {
        let ch = channels.clamp(1, 2);
        let frames = pcm.len() / ch;
        if frames < 16 {
            return Err("Sample too short to import".into());
        }
        let slug: String = raw_name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let slug = slug.trim_matches('_');
        let id = format!(
            "user_{}",
            if slug.is_empty() { "sample" } else { slug }
        );
        let display_name = format!("User: {}", raw_name.trim());
        let sgig_path = self.banks_dir.join(format!("{id}.sgig"));

        let entry_meta = SampleEntryMeta {
            name: raw_name.to_string(),
            root_note,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            sample_rate: sample_rate.max(8000),
            channels: ch as u16,
            frames: frames as u32,
            loop_start: None,
            loop_end: None,
            codec: SampleCodec::Pcm16,
            data_offset: 0,
            data_len: 0,
        };
        let meta = BankMeta {
            id: id.clone(),
            name: display_name.clone(),
            category: "User".into(),
            samples: vec![entry_meta.clone()],
        };
        let payload = encode_pcm16(&pcm);
        write_sgig_file(&sgig_path, &meta, &[payload])
            .map_err(|e| format!("Failed to write {}: {e}", sgig_path.display()))?;

        let pcm_i16 = Arc::new(soundgig_core::f32_to_pcm16_vec(&pcm));
        let loaded_bank = Arc::new(LoadedBank {
            meta,
            samples: vec![DecodedSample {
                meta: entry_meta,
                pcm: Arc::clone(&pcm_i16),
            }],
        });
        let bytes = pcm_i16.len() * std::mem::size_of::<i16>();
        let now = self.tick.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut map) = self.loaded.lock() {
            map.insert(
                id.clone(),
                CachedItem {
                    bank: loaded_bank,
                    bytes,
                    last_used: now,
                },
            );
            let total: usize = map.values().map(|v| v.bytes).sum();
            self.total_bytes.store(total, Ordering::Relaxed);
        }

        if let Some(&idx) = self.entry_index.get(&id) {
            self.entries[idx].display_name = display_name.clone();
            self.entries[idx].path = sgig_path;
        } else {
            let idx = self.entries.len();
            self.entries.push(BankEntry {
                id: id.clone(),
                display_name: display_name.clone(),
                category: BankCategory::Bank,
                path: sgig_path,
            });
            self.entry_index.insert(id.clone(), idx);
        }
        self.version.fetch_add(1, Ordering::Release);
        Ok((id, display_name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_sample_import_roundtrip() {
        let dir = std::env::temp_dir().join("soundgig_test_import_banks");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let mut cache = BankCache::scan(&dir);
        let frames = 256usize;
        let pcm: Vec<f32> = (0..frames * 2)
            .map(|i| ((i as f32) * 0.1).sin() * 0.7)
            .collect();
        let (id, name) = cache
            .import_pcm_as_bank("Warm Bell", Arc::new(pcm), 2, 48000, 60)
            .expect("import sample as sgig");
        assert_eq!(id, "user_warm_bell");
        assert_eq!(name, "User: Warm Bell");
        assert!(cache.get_cached(&id).is_some());

        // Reload written .sgig from disk and verify lossless PCM16 metadata
        let reloaded = load_sgig_file(&dir.join("user_warm_bell.sgig")).expect("reload sgig");
        assert_eq!(reloaded.samples.len(), 1);
        assert_eq!(reloaded.samples[0].meta.root_note, 60);
        assert_eq!(reloaded.samples[0].meta.frames, frames as u32);
        let _ = fs::remove_dir_all(&dir);
    }
}

pub fn prettify_id(id: &str) -> String {
    let friendly = match id {
        "sf_acoustic_grand_piano" => Some("Concert Grand Piano"),
        "abletunes_fm_piano" => Some("Abletunes Studio FM Piano (DX7)"),
        "abletunes_upright_piano" => Some("Abletunes Studio Upright Piano"),
        "sf_x5d_velo_roads" => Some("Korg X5D Velo Rhodes"),
        "sf_x5d_super_ep" => Some("Korg X5D Super EP"),
        "sf_x5d_stereo_keys" => Some("Korg X5D Stereo Keys"),
        "sf_electric_piano_1" => Some("Stage Rhodes Electric Piano 1"),
        "sf_electric_piano_2" => Some("DX7 FM Electric Piano 2"),
        "sf_roland_bright_ep" => Some("Roland Bright Electric Piano"),
        "sf_roland_d50_fantasia" => Some("Roland D-50 Fantasia"),
        "sf_roland_space_voice" => Some("Roland SC-55 Space Voice"),
        "sf_roland_u20_choir" => Some("Roland U-20 Choir"),
        "sf_roland_u20_shakuhachi" => Some("Roland U-20 Shakuhachi"),
        "sf_roland_sc55_warm_pad" => Some("Roland SC-55 Warm Pad"),
        "sf_roland_sc55_finger_bass" => Some("Roland SC-55 Finger Bass"),
        "sf_roland_synth_brass" => Some("Roland Synth Brass"),
        "sf_roland_metal_pad" => Some("Roland Metal Pad"),
        "sf_roland_orchestra_hit" => Some("Roland Orchestra Hit"),
        "jns_rhodes" => Some("Juno Vintage Rhodes"),
        "jns_hammond" => Some("Hammond B3 Organ"),
        "sc55_lofi_rhodes" => Some("SC-55 Lo-Fi Rhodes"),
        "sc55_fretless_bass" => Some("SC-55 Fretless Bass"),
        "sc55_breathy_sax" => Some("SC-55 Breathy Alto Sax"),
        "sc55_soft_vibes" => Some("SC-55 Soft Vibes"),
        "bank_mth_std1" => Some("Yamaha MTH Standard Drum Kit 1"),
        "bank_mth_std2" => Some("Yamaha MTH Standard Drum Kit 2"),
        "bank_mth_tr909" => Some("Roland TR-909 Drum Kit"),
        "bank_mth_electronic" => Some("Yamaha MTH Electronic Kit"),
        "bank_mth_ethnic" => Some("Yamaha MTH Ethnic Percussion"),
        _ => None,
    };
    if let Some(f) = friendly {
        return f.to_string();
    }
    let clean = id
        .strip_prefix("sf_")
        .or_else(|| id.strip_prefix("bank_"))
        .or_else(|| id.strip_prefix("sample_"))
        .unwrap_or(id);
    clean
        .split('_')
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut ch = w.chars();
            match ch.next() {
                None => String::new(),
                Some(first) => first.to_uppercase().collect::<String>() + ch.as_str(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

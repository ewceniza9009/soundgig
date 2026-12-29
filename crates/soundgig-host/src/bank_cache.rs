//! Fast `.sgig` bank catalog & non-blocking LRU RAM cache (< 1ms cached patch switching).
//!
//! Uses a bounded background worker pool (4 threads) instead of unbounded `thread::spawn`,
//! surfaces scan/load errors cleanly, and uses lock-free atomics for RAM telemetry.

use soundgig_core::{
    encode_pcm16, load_sgig_file, resample_linear_interleaved, write_sgig_file, BankMeta,
    DecodedSample, LoadedBank, SampleCodec, SampleEntryMeta, CANONICAL_BANK_SAMPLE_RATE,
    MAX_SAMPLE_RATE, MIN_SAMPLE_RATE,
};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};

const LOADER_WORKERS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BankCategory {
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

type LoadCallback = Box<dyn FnOnce(Arc<LoadedBank>) + Send>;

struct LoadJob {
    entry: BankEntry,
    on_loaded: Option<LoadCallback>,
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
    last_error: Arc<Mutex<Option<String>>>,
    work_tx: mpsc::Sender<LoadJob>,
}

impl BankCache {
    pub fn scan(banks_dir: &Path) -> Self {
        let mut entries = Vec::new();
        let mut initial_error: Option<String> = None;
        match fs::read_dir(banks_dir) {
            Ok(rd) => {
                for item in rd {
                    let e = match item {
                        Ok(entry) => entry,
                        Err(err) => {
                            log::warn!("Bank dir entry error in {}: {err}", banks_dir.display());
                            continue;
                        }
                    };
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
            Err(err) => {
                let msg = format!("Failed to scan banks dir {}: {err}", banks_dir.display());
                log::warn!("{msg}");
                initial_error = Some(msg);
            }
        }
        entries.sort_by(|a, b| a.display_name.cmp(&b.display_name));
        let entry_index: HashMap<String, usize> = entries
            .iter()
            .enumerate()
            .map(|(i, e)| (e.id.clone(), i))
            .collect();

        let loaded: Arc<Mutex<HashMap<String, CachedItem>>> = Arc::new(Mutex::new(HashMap::new()));
        let loading: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
        let pinned: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
        let tick = Arc::new(AtomicU64::new(1));
        let total_bytes = Arc::new(AtomicUsize::new(0));
        let version = Arc::new(AtomicU64::new(0));
        let last_error = Arc::new(Mutex::new(initial_error));
        let max_bytes: usize = 1024 * 1024 * 1024; // 1 GB Desktop LRU cap

        let (work_tx, work_rx) = mpsc::channel::<LoadJob>();
        let shared_rx = Arc::new(Mutex::new(work_rx));

        for worker_idx in 0..LOADER_WORKERS {
            let rx = Arc::clone(&shared_rx);
            let loaded_w = Arc::clone(&loaded);
            let loading_w = Arc::clone(&loading);
            let pinned_w = Arc::clone(&pinned);
            let tick_w = Arc::clone(&tick);
            let total_w = Arc::clone(&total_bytes);
            let version_w = Arc::clone(&version);
            let err_w = Arc::clone(&last_error);

            let _ = std::thread::Builder::new()
                .name(format!("sg-bank-loader-{worker_idx}"))
                .spawn(move || loop {
                    let job = {
                        let Ok(guard) = rx.lock() else {
                            break;
                        };
                        match guard.recv() {
                            Ok(j) => j,
                            Err(_) => break,
                        }
                    };
                    let entry = job.entry;
                    let mut callback = job.on_loaded;
                    // Fast path: another worker may have cached this bank while queued.
                    let existing = loaded_w
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&entry.id).map(|it| Arc::clone(&it.bank)));
                    if let Some(bank_arc) = existing {
                        if let Some(cb) = callback.take() {
                            cb(bank_arc);
                        }
                        if let Ok(mut set) = loading_w.lock() {
                            set.remove(&entry.id);
                        }
                        continue;
                    }
                    match load_sgig_file(&entry.path) {
                        Ok(bank) => {
                            let bytes: usize = bank
                                .samples
                                .iter()
                                .map(|s| s.pcm.len() * std::mem::size_of::<i16>())
                                .sum();
                            let bank_arc = Arc::new(bank);
                            let now = tick_w.fetch_add(1, Ordering::Relaxed);
                            if let Ok(mut map) = loaded_w.lock() {
                                map.insert(
                                    entry.id.clone(),
                                    CachedItem {
                                        bank: Arc::clone(&bank_arc),
                                        bytes,
                                        last_used: now,
                                    },
                                );
                                let pin_set =
                                    pinned_w.lock().map(|g| g.clone()).unwrap_or_default();
                                loop {
                                    let total: usize = map.values().map(|v| v.bytes).sum();
                                    if total <= max_bytes {
                                        total_w.store(total, Ordering::Relaxed);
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
                                        total_w.store(total, Ordering::Relaxed);
                                        break;
                                    }
                                }
                            }
                            if let Some(cb) = callback.take() {
                                cb(bank_arc);
                            }
                        }
                        Err(e) => {
                            let msg = format!("Failed to load {}: {e}", entry.path.display());
                            log::warn!("{msg}");
                            if let Ok(mut le) = err_w.lock() {
                                *le = Some(msg);
                            }
                        }
                    }
                    // Bump version before releasing loading_w so any observer seeing
                    // !is_loading(id) strictly happens-after the version increment.
                    if let Ok(mut set) = loading_w.lock() {
                        set.remove(&entry.id);
                        version_w.fetch_add(1, Ordering::Release);
                    } else {
                        version_w.fetch_add(1, Ordering::Release);
                    }
                });
        }

        Self {
            banks_dir: banks_dir.to_path_buf(),
            entries,
            entry_index,
            loaded,
            loading,
            pinned,
            tick,
            total_bytes,
            version,
            last_error,
            work_tx,
        }
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().ok().and_then(|g| g.clone())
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
        let loading_ids = self.loading.lock().map(|s| s.clone()).unwrap_or_default();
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

    pub fn is_loading(&self, id: &str) -> bool {
        self.loading.lock().map(|s| s.contains(id)).unwrap_or(false)
    }

    /// Non-blocking cache lookup: returns RAM bank immediately if cached, or queues
    /// a bounded background load if not yet in RAM.
    pub fn get_cached_or_request(&self, id: &str) -> Option<Arc<LoadedBank>> {
        if let Some(b) = self.get_cached(id) {
            return Some(b);
        }
        self.request_load(id);
        None
    }

    /// Queue a bank on the bounded background loader pool so UI & audio never stall.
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
        if self
            .work_tx
            .send(LoadJob {
                entry: entry.clone(),
                on_loaded: None,
            })
            .is_err()
        {
            if let Ok(mut set) = self.loading.lock() {
                set.remove(&entry.id);
            }
        }
    }

    /// Queue a bank on the bounded 4-worker pool and invoke `on_loaded` once decoded.
    pub fn request_load_with_callback(
        &self,
        id: &str,
        on_loaded: impl FnOnce(Arc<LoadedBank>) + Send + 'static,
    ) {
        if let Some(b) = self.get_cached(id) {
            on_loaded(b);
            return;
        }
        let Some(&idx) = self.entry_index.get(id) else {
            return;
        };
        let entry = self.entries[idx].clone();
        if let Ok(mut set) = self.loading.lock() {
            set.insert(entry.id.clone());
        }
        if self
            .work_tx
            .send(LoadJob {
                entry: entry.clone(),
                on_loaded: Some(Box::new(on_loaded)),
            })
            .is_err()
        {
            if let Ok(mut set) = self.loading.lock() {
                set.remove(&entry.id);
            }
        }
    }

    /// Convert a decoded user audio file (WAV/FLAC/MP3/OGG) into a lossless `.sgig` bank,
    /// enforcing the single SoundGig sample-rate & payload alignment policy (resampling valid
    /// sources deterministically to `CANONICAL_BANK_SAMPLE_RATE` = 48 kHz and rejecting
    /// unsupported rates or misaligned PCM buffers), save it to `banks_dir`, register it
    /// immediately in RAM cache, and return `(bank_id, display_name)`.
    pub fn import_pcm_as_bank(
        &mut self,
        raw_name: &str,
        pcm: Arc<Vec<f32>>,
        channels: usize,
        sample_rate: u32,
        root_note: u8,
    ) -> Result<(String, String), String> {
        if channels == 0 || channels > 2 {
            return Err(format!(
                "Unsupported channel count {channels} for '{raw_name}' (expected 1 or 2)"
            ));
        }
        if !(MIN_SAMPLE_RATE..=MAX_SAMPLE_RATE).contains(&sample_rate) {
            return Err(format!(
                "Unsupported sample rate {sample_rate} Hz for '{raw_name}' (supported: {MIN_SAMPLE_RATE}..={MAX_SAMPLE_RATE} Hz)"
            ));
        }
        if !pcm.len().is_multiple_of(channels) {
            return Err(format!(
                "Misaligned PCM buffer for '{raw_name}': {} samples is not divisible by {channels} channels",
                pcm.len()
            ));
        }
        let src_frames = pcm.len() / channels;
        if src_frames < 16 {
            return Err("Sample too short to import".into());
        }

        // Single canonical sample-rate policy: resample valid non-48 kHz imports deterministically
        // to 48,000 Hz so every imported bank has consistent pitch & frame accounting.
        let target_rate = CANONICAL_BANK_SAMPLE_RATE;
        let normalized_pcm: Vec<f32> = if sample_rate == target_rate {
            (*pcm).clone()
        } else {
            resample_linear_interleaved(&pcm, channels, sample_rate, target_rate)?
        };
        let frames = normalized_pcm.len() / channels;
        if frames < 16 {
            return Err("Resampled audio too short to import".into());
        }

        let slug: String = raw_name
            .to_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let slug = slug.trim_matches('_');
        let id = format!("user_{}", if slug.is_empty() { "sample" } else { slug });
        let display_name = format!("User: {}", raw_name.trim());
        let sgig_path = self.banks_dir.join(format!("{id}.sgig"));

        let payload = encode_pcm16(&normalized_pcm);
        let entry_meta = SampleEntryMeta {
            name: raw_name.to_string(),
            root_note,
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            sample_rate: target_rate,
            channels: channels as u16,
            frames: frames as u32,
            loop_start: None,
            loop_end: None,
            codec: SampleCodec::Pcm16,
            data_offset: 0,
            data_len: payload.len() as u64,
        };
        let meta = BankMeta {
            id: id.clone(),
            name: display_name.clone(),
            category: "User".into(),
            samples: vec![entry_meta.clone()],
        };
        write_sgig_file(&sgig_path, &meta, &[payload])
            .map_err(|e| format!("Failed to write {}: {e}", sgig_path.display()))?;

        let pcm_i16 = Arc::new(soundgig_core::f32_to_pcm16_vec(&normalized_pcm));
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

    /// Scan an additional directory (e.g. persistent `user_banks/`) and register any `.sgig`
    /// files found without touching bundled banks.
    pub fn scan_extra_dir(&mut self, dir: &Path) {
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        let mut changed = false;
        for item in rd.flatten() {
            let p = item.path();
            if p.extension().and_then(|s| s.to_str()) != Some("sgig") {
                continue;
            }
            if self.register_sgig_file(&p, None).is_ok() {
                changed = true;
            }
        }
        if changed {
            self.version.fetch_add(1, Ordering::Release);
        }
    }

    /// Register a single `.sgig` file on disk in `BankCache` and evict any stale cached copy.
    pub fn register_sgig_file(
        &mut self,
        path: &Path,
        display_name: Option<&str>,
    ) -> Result<BankEntry, String> {
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or_else(|| format!("Invalid .sgig path: {}", path.display()))?
            .to_string();
        let name = display_name
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| {
                load_sgig_file(path)
                    .ok()
                    .map(|b| b.meta.name)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| prettify_id(&id))
            });
        let entry = BankEntry {
            id: id.clone(),
            display_name: name,
            category: BankCategory::Bank,
            path: path.to_path_buf(),
        };
        if let Some(&idx) = self.entry_index.get(&id) {
            self.entries[idx] = entry.clone();
        } else {
            let idx = self.entries.len();
            self.entries.push(entry.clone());
            self.entry_index.insert(id.clone(), idx);
        }
        if let Ok(mut map) = self.loaded.lock() {
            if map.remove(&id).is_some() {
                let total: usize = map.values().map(|v| v.bytes).sum();
                self.total_bytes.store(total, Ordering::Relaxed);
            }
        }
        self.version.fetch_add(1, Ordering::Release);
        Ok(entry)
    }

    /// Remove a `user_*` bank from `BankCache` (evicting RAM cache + entry) and delete its `.sgig`
    /// file inside `user_dir`. Refuses non-`user_` IDs and traversal attempts.
    pub fn remove_user_bank(&mut self, user_dir: &Path, id: &str) -> Result<bool, String> {
        let deleted = crate::sf2_import::delete_user_sgig_bank(user_dir, id)?;
        if let Ok(mut map) = self.loaded.lock() {
            if map.remove(id).is_some() {
                let total: usize = map.values().map(|v| v.bytes).sum();
                self.total_bytes.store(total, Ordering::Relaxed);
            }
        }
        if let Some(pos) = self.entry_index.remove(id) {
            self.entries.remove(pos);
            self.entry_index.clear();
            for (i, e) in self.entries.iter().enumerate() {
                self.entry_index.insert(e.id.clone(), i);
            }
            self.version.fetch_add(1, Ordering::Release);
        }
        Ok(deleted)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_sample_import_roundtrip() {
        let dir = std::env::temp_dir().join("soundgig_host_test_import_banks");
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

        let reloaded = load_sgig_file(&dir.join("user_warm_bell.sgig")).expect("reload sgig");
        assert_eq!(reloaded.samples.len(), 1);
        assert_eq!(reloaded.samples[0].meta.root_note, 60);
        assert_eq!(reloaded.samples[0].meta.sample_rate, 48000);
        assert_eq!(reloaded.samples[0].meta.frames, frames as u32);

        // 44.1 kHz import must deterministically resample to canonical 48 kHz
        let frames_44k = 441usize;
        let pcm_44k: Vec<f32> = (0..frames_44k * 2)
            .map(|i| ((i as f32) * 0.08).sin() * 0.6)
            .collect();
        let (id44, _) = cache
            .import_pcm_as_bank("Warm Bell 44k", Arc::new(pcm_44k), 2, 44_100, 60)
            .expect("44.1 kHz import should resample deterministically");
        let reloaded_44 = load_sgig_file(&dir.join(format!("{id44}.sgig"))).expect("reload 44k");
        assert_eq!(reloaded_44.samples[0].meta.sample_rate, 48_000);
        assert_eq!(reloaded_44.samples[0].meta.frames, 480);

        // Unsupported sample rates (< 4000 or > 384000) must be rejected explicitly
        let err_low = cache.import_pcm_as_bank("Too Low", Arc::new(vec![0.1; 64]), 1, 2_000, 60);
        assert!(err_low.is_err(), "2 kHz import must be rejected");
        let err_high =
            cache.import_pcm_as_bank("Too High", Arc::new(vec![0.1; 64]), 1, 500_000, 60);
        assert!(err_high.is_err(), "500 kHz import must be rejected");

        // Misaligned stereo PCM (odd sample count) must be rejected explicitly
        let err_misaligned =
            cache.import_pcm_as_bank("Misaligned", Arc::new(vec![0.1; 65]), 2, 48_000, 60);
        assert!(
            err_misaligned.is_err(),
            "Misaligned stereo PCM must be rejected"
        );

        // Unsupported channel count (0 or 3) must be rejected explicitly
        assert!(cache
            .import_pcm_as_bank("Bad Ch 0", Arc::new(vec![0.1; 64]), 0, 48_000, 60)
            .is_err());
        assert!(cache
            .import_pcm_as_bank("Bad Ch 3", Arc::new(vec![0.1; 96]), 3, 48_000, 60)
            .is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    fn unique_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "soundgig_host_bank_cache_{tag}_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn wait_until(mut cond: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if cond() {
                return true;
            }
            std::thread::yield_now();
        }
        cond()
    }

    #[test]
    fn scan_missing_dir_reports_error_and_no_entries() {
        let dir = std::env::temp_dir().join(format!(
            "soundgig_host_bank_cache_missing_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        let cache = BankCache::scan(&dir);
        assert!(cache.entries.is_empty());
        let err = cache
            .last_error()
            .expect("missing dir must surface an error");
        assert!(err.contains("Failed to scan banks dir"), "{err}");
    }

    #[test]
    fn scan_categorizes_by_prefix_ignores_non_sgig_and_sorts_by_display_name() {
        let dir = unique_dir("scan");
        for name in [
            "abletunes_fm_piano.sgig",
            "sf_acoustic_grand_piano.sgig",
            "edm_lead_one.sgig",
            "bank_mth_std1.sgig",
            "notes.txt",
            "readme.sgig.bak",
        ] {
            fs::write(dir.join(name), b"x").unwrap();
        }
        let cache = BankCache::scan(&dir);
        assert!(cache.last_error().is_none());
        assert_eq!(cache.entries.len(), 4, "only *.sgig files are banks");

        let cat = |id: &str| cache.entries.iter().find(|e| e.id == id).unwrap().category;
        assert_eq!(cat("abletunes_fm_piano"), BankCategory::Piano);
        assert_eq!(cat("sf_acoustic_grand_piano"), BankCategory::SoundFont);
        assert_eq!(cat("edm_lead_one"), BankCategory::Synth);
        assert_eq!(cat("bank_mth_std1"), BankCategory::Bank);

        let names: Vec<&str> = cache
            .entries
            .iter()
            .map(|e| e.display_name.as_str())
            .collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted, "entries must be sorted by display name");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prettify_id_uses_friendly_names_and_title_cases_the_rest() {
        assert_eq!(
            prettify_id("sf_acoustic_grand_piano"),
            "Concert Grand Piano"
        );
        assert_eq!(prettify_id("bank_mth_tr909"), "Roland TR-909 Drum Kit");
        assert_eq!(prettify_id("sf_warm_pad"), "Warm Pad");
        assert_eq!(prettify_id("sample_big__bell"), "Big Bell");
        assert_eq!(prettify_id("plain"), "Plain");
    }

    #[test]
    fn request_load_for_unknown_id_is_a_noop() {
        let dir = unique_dir("unknown");
        let cache = BankCache::scan(&dir);
        cache.request_load("does_not_exist");
        assert!(!cache.is_loading("does_not_exist"));
        assert!(cache.get_cached_or_request("does_not_exist").is_none());
        assert!(cache.status_snapshot().1.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_bank_load_records_error_and_clears_loading_flag() {
        let dir = unique_dir("corrupt");
        fs::write(dir.join("sf_broken.sgig"), b"not a real sgig file").unwrap();
        let cache = BankCache::scan(&dir);
        let before = cache.version();
        cache.request_load("sf_broken");
        assert!(
            wait_until(|| !cache.is_loading("sf_broken") && cache.last_error().is_some()),
            "load failure must surface an error and release the loading slot"
        );
        assert!(cache.last_error().unwrap().contains("Failed to load"));
        assert!(cache.get_cached("sf_broken").is_none());
        assert!(cache.version() > before, "version bumps even on failure");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn background_load_populates_cache_and_fires_callback() {
        let dir = unique_dir("bgload");
        {
            let mut writer = BankCache::scan(&dir);
            let pcm: Vec<f32> = (0..128).map(|i| ((i as f32) * 0.2).sin() * 0.5).collect();
            writer
                .import_pcm_as_bank("Roundtrip", Arc::new(pcm), 1, 48_000, 60)
                .unwrap();
        }
        let cache = BankCache::scan(&dir);
        assert!(cache.get_cached("user_roundtrip").is_none(), "cold cache");

        let (tx, rx) = mpsc::channel();
        cache.request_load_with_callback("user_roundtrip", move |bank| {
            let _ = tx.send(bank.samples.len());
        });
        let n = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("callback must fire after background decode");
        assert_eq!(n, 1);
        assert!(wait_until(|| cache.get_cached("user_roundtrip").is_some()));
        assert!(cache.total_ram_mb() >= 0.0);

        // Warm path: callback fires synchronously from the RAM cache.
        let (tx2, rx2) = mpsc::channel();
        cache.request_load_with_callback("user_roundtrip", move |_| {
            let _ = tx2.send(());
        });
        assert!(rx2.try_recv().is_ok(), "cached bank must call back inline");
        let _ = fs::remove_dir_all(&dir);
    }
}

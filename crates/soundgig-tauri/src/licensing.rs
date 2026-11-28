//! Desktop licensing state: OS-backed vault, native machine code, and entitlement.
//!
//! All authority lives here in Rust. The WebView can only ask for the machine code,
//! import a signed document, or read the resulting entitlement.

use soundgig_host::licensing as sg;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

const VAULT_FILE: &str = "license-vault.bin";
const VAULT_MAGIC: &[u8; 8] = b"SGVAULT1";

pub struct DesktopLicensing {
    machine_hash: String,
    vault_path: PathBuf,
    vault: Mutex<sg::VaultData>,
    use_os_anchor: bool,
}

impl DesktopLicensing {
    pub fn new() -> Result<Self, String> {
        let machine_hash = sg::native_machine_hash()?;
        let vault_path = vault_path()?;
        let now = sg::unix_now();
        let anchor_exists = sg::read_os_vault_anchor();
        let vault = load_vault(&vault_path, now, anchor_exists);
        let state = Self {
            machine_hash,
            vault_path,
            vault: Mutex::new(vault),
            use_os_anchor: true,
        };
        state.persist(&*state.vault.lock().map_err(|e| e.to_string())?)?;
        Ok(state)
    }

    pub fn machine_hash(&self) -> &str {
        &self.machine_hash
    }

    fn persist(&self, vault: &sg::VaultData) -> Result<(), String> {
        use std::io::Write;
        let json = serde_json::to_vec(vault).map_err(|e| e.to_string())?;
        let protected = sg::protect_vault_bytes(&json)?;
        let mut payload = Vec::with_capacity(VAULT_MAGIC.len() + protected.len());
        payload.extend_from_slice(VAULT_MAGIC);
        payload.extend_from_slice(&protected);
        if let Some(parent) = self.vault_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = self.vault_path.with_extension("tmp");
        let mut file = fs::File::create(&tmp).map_err(|e| e.to_string())?;
        file.write_all(&payload).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        fs::rename(&tmp, &self.vault_path).map_err(|e| e.to_string())?;
        if self.use_os_anchor {
            sg::write_os_vault_anchor();
        }
        Ok(())
    }

    pub fn snapshot(&self) -> Result<sg::EntitlementSnapshot, String> {
        let now = sg::unix_now();
        let (snapshot, next, should_persist) = {
            let mut vault = self.vault.lock().map_err(|e| e.to_string())?;
            let (snapshot, next) = sg::compute_entitlement(&vault, &self.machine_hash, now);
            let changed = next.license_json != vault.license_json
                || next.trial_started_unix != vault.trial_started_unix
                || next.tampered != vault.tampered
                || next.last_seen_unix.saturating_sub(vault.last_seen_unix)
                    >= sg::CLOCK_ROLLBACK_SKEW_SECS;
            if changed {
                *vault = next.clone();
            }
            (snapshot, next, changed)
        };
        if should_persist {
            self.persist(&next)?;
        }
        Ok(snapshot)
    }

    pub fn require_feature(&self, feature: &str) -> Result<(), String> {
        let status = self.snapshot()?;
        if sg::feature_allowed(&status.features, feature) {
            Ok(())
        } else {
            Err(format!("{feature} requires a Pro license"))
        }
    }

    pub fn import_json(&self, json: &str) -> Result<sg::EntitlementSnapshot, String> {
        let license = sg::parse_license_json(json)?;
        let now = sg::unix_now();
        let anchor = {
            let vault = self.vault.lock().map_err(|e| e.to_string())?;
            vault.last_seen_unix.max(now)
        };
        sg::verify_license(&license, &self.machine_hash, now, anchor)?;
        {
            let mut vault = self.vault.lock().map_err(|e| e.to_string())?;
            vault.license_json = Some(json.to_string());
            vault.tampered = false;
            vault.last_seen_unix = anchor;
            self.persist(&vault)?;
        }
        self.snapshot()
    }
}

fn vault_path() -> Result<PathBuf, String> {
    let base = std::env::var("LOCALAPPDATA")
        .or_else(|_| std::env::var("APPDATA"))
        .unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().to_string());
    Ok(Path::new(&base).join("SoundGig").join(VAULT_FILE))
}

fn load_vault(path: &Path, now: i64, os_anchor_exists: bool) -> sg::VaultData {
    let Ok(bytes) = fs::read(path) else {
        return if os_anchor_exists {
            sg::VaultData::tampered(now)
        } else {
            sg::VaultData::new(now)
        };
    };
    if bytes.len() <= VAULT_MAGIC.len() || !bytes.starts_with(VAULT_MAGIC) {
        return sg::VaultData::tampered(now);
    }
    let Ok(decoded) = sg::unprotect_vault_bytes(&bytes[VAULT_MAGIC.len()..]) else {
        return sg::VaultData::tampered(now);
    };
    let Ok(json) = std::str::from_utf8(&decoded) else {
        return sg::VaultData::tampered(now);
    };
    sg::VaultData::from_json(json, now)
}

#[tauri::command]
pub fn get_machine_code(state: State<'_, DesktopLicensing>) -> Result<String, String> {
    sg::format_machine_code(state.machine_hash())
}

#[tauri::command]
pub fn get_entitlement(
    state: State<'_, DesktopLicensing>,
) -> Result<sg::EntitlementSnapshot, String> {
    state.snapshot()
}

#[tauri::command]
pub fn has_feature(feature: String, state: State<'_, DesktopLicensing>) -> Result<bool, String> {
    let status = state.snapshot()?;
    Ok(sg::feature_allowed(&status.features, &feature))
}

#[tauri::command]
pub fn import_license_code(
    code: String,
    state: State<'_, DesktopLicensing>,
) -> Result<sg::EntitlementSnapshot, String> {
    import_code_inner(&code, &state)
}

fn import_code_inner(
    code: &str,
    licensing: &DesktopLicensing,
) -> Result<sg::EntitlementSnapshot, String> {
    let license = sg::parse_license_code(code)?;
    let json = serde_json::to_string(&license).map_err(|e| e.to_string())?;
    licensing.import_json(&json)
}

#[tauri::command]
pub fn import_license_file(
    path: String,
    state: State<'_, DesktopLicensing>,
) -> Result<sg::EntitlementSnapshot, String> {
    import_file_inner(&path, &state)
}

fn import_file_inner(
    path: &str,
    licensing: &DesktopLicensing,
) -> Result<sg::EntitlementSnapshot, String> {
    let file = Path::new(path);
    if !file.is_file() {
        return Err("license file not found".to_string());
    }
    if !file
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("sglic"))
    {
        return Err("license file must be a .sglic document".to_string());
    }
    let metadata = fs::metadata(file).map_err(|e| e.to_string())?;
    if metadata.len() > sg::MAX_LICENSE_JSON_BYTES as u64 {
        return Err("license file is too large".to_string());
    }
    let json = fs::read_to_string(file).map_err(|e| e.to_string())?;
    licensing.import_json(&json)
}

#[tauri::command]
pub fn clear_license(
    state: State<'_, DesktopLicensing>,
) -> Result<sg::EntitlementSnapshot, String> {
    {
        let mut vault = state.vault.lock().map_err(|e| e.to_string())?;
        vault.license_json = None;
        state.persist(&vault)?;
    }
    state.snapshot()
}

#[tauri::command]
pub fn load_persistent_trial_vault(
    state: State<'_, DesktopLicensing>,
) -> Result<Option<String>, String> {
    let vault = state.vault.lock().map_err(|e| e.to_string())?;
    serde_json::to_string(&*vault)
        .map(Some)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_persistent_trial_vault(
    _payload: String,
    _state: State<'_, DesktopLicensing>,
) -> Result<(), String> {
    // The native vault is authoritative; the WebView can no longer overwrite it.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_vault_path(label: &str) -> PathBuf {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "soundgig-desktop-vault-{label}-{}-{seq}.bin",
            std::process::id()
        ))
    }

    fn test_state(path: &Path, vault: sg::VaultData) -> DesktopLicensing {
        DesktopLicensing {
            machine_hash: sg::derive_machine_hash("desktop-licensing-test"),
            vault_path: path.to_path_buf(),
            vault: Mutex::new(vault),
            use_os_anchor: false,
        }
    }

    fn cleanup(path: &Path) {
        let _ = fs::remove_file(path);
        let _ = fs::remove_file(path.with_extension("tmp"));
    }

    #[test]
    fn dpapi_vault_round_trips_without_webview_access() {
        let path = temp_vault_path("roundtrip");
        let now = sg::unix_now();
        let vault = sg::VaultData {
            version: sg::VAULT_VERSION,
            license_json: None,
            trial_started_unix: Some(now - 60),
            last_seen_unix: now,
            tampered: false,
        };
        let state = test_state(&path, vault.clone());
        state.persist(&vault).unwrap();
        let loaded = load_vault(&path, now, false);

        assert_eq!(loaded.version, vault.version);
        assert_eq!(loaded.license_json, vault.license_json);
        assert_eq!(loaded.trial_started_unix, vault.trial_started_unix);
        assert_eq!(loaded.last_seen_unix, vault.last_seen_unix);
        assert!(!loaded.tampered);
        cleanup(&path);
    }

    #[test]
    fn missing_vault_with_os_anchor_is_tampered_and_never_resets_trial() {
        let path = temp_vault_path("deleted-with-anchor");
        cleanup(&path);
        let now = sg::unix_now();
        let loaded = load_vault(&path, now, true);
        assert!(loaded.tampered);
        let state = test_state(&path, loaded);
        let status = state.snapshot().unwrap();
        assert!(!status.is_trial);
        assert!(!status.can_play_full);
        assert!(status.is_expired);
        cleanup(&path);
    }

    #[test]
    fn snapshot_grants_trial_then_reverts_to_free() {
        let path = temp_vault_path("trial");
        let now = sg::unix_now();
        let hash = sg::derive_machine_hash("desktop-licensing-test");
        let vault = sg::VaultData {
            version: sg::VAULT_VERSION,
            license_json: None,
            trial_started_unix: Some(now - sg::TRIAL_DURATION_SECS),
            last_seen_unix: now,
            tampered: false,
        };
        let state = test_state(&path, vault);
        let expired = state.snapshot().unwrap();
        assert!(!expired.is_trial);
        assert!(!expired.can_play_full);
        assert!(expired.features.is_empty());
        assert!(state.require_feature(sg::FEATURE_WAV_RECORDER).is_err());

        {
            let mut guard = state.vault.lock().unwrap();
            guard.trial_started_unix = Some(now);
            guard.last_seen_unix = now;
        }
        let trial = state.snapshot().unwrap();
        assert!(trial.is_trial);
        assert_eq!(trial.features.len(), 6);
        assert_eq!(trial.machine_hash, hash);
        assert!(state.require_feature(sg::FEATURE_COMBI4_TIMBRE).is_ok());
        cleanup(&path);
    }

    #[test]
    fn tampered_vault_never_mints_a_fresh_trial() {
        let path = temp_vault_path("tampered");
        let now = sg::unix_now();
        let state = test_state(&path, sg::VaultData::tampered(now));
        let status = state.snapshot().unwrap();
        assert!(!status.is_trial);
        assert!(!status.can_play_full);
        assert!(status.is_expired);
        assert!(state.require_feature(sg::FEATURE_MEDIA_PLAYER).is_err());
        cleanup(&path);
    }

    #[test]
    fn import_rejects_malformed_and_wrong_extension_licenses() {
        let path = temp_vault_path("import");
        let state = test_state(&path, sg::VaultData::new(sg::unix_now()));
        assert!(state.import_json("{}").is_err());
        assert!(state
            .import_json(r#"{"schema":"sglic-v0","license_id":"x"}"#)
            .is_err());
        assert!(import_code_inner("not-a-license", &state).is_err());

        let wrong = temp_vault_path("wrong").with_extension("txt");
        fs::write(&wrong, "{}").unwrap();
        assert!(import_file_inner(&wrong.to_string_lossy(), &state).is_err());
        cleanup(&path);
        cleanup(&wrong);
    }
}

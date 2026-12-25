//! Provider-issued offline licensing primitives shared by Tauri and the Android FFI.
//!
//! This module owns the `.sglic` schema, canonical signing bytes, Ed25519 verification,
//! the six-value `FeatureId` matrix, native machine-code derivation, and vault data
//! shapes. There is deliberately no network path, account, or heartbeat.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

pub const SCHEMA_ID: &str = "sglic-v1";
pub const VAULT_VERSION: u32 = 1;
pub const TRIAL_DURATION_SECS: i64 = 30 * 24 * 60 * 60;
pub const CLOCK_ROLLBACK_SKEW_SECS: i64 = 60;
pub const MAX_LICENSE_JSON_BYTES: usize = 64 * 1024;
pub const MAX_LICENSE_NOTE_BYTES: usize = 256;

pub const FEATURE_COMBI4_TIMBRE: &str = "Combi4Timbre";
pub const FEATURE_SPLIT_ZONES: &str = "SplitZones";
pub const FEATURE_RIG_PERSISTENCE: &str = "RigPersistence";
pub const FEATURE_WAV_RECORDER: &str = "WavRecorder";
pub const FEATURE_MEDIA_PLAYER: &str = "MediaPlayer";
pub const FEATURE_CUSTOM_BANK_IMPORT: &str = "CustomBankImport";

pub const ALL_FEATURES: [&str; 6] = [
    FEATURE_COMBI4_TIMBRE,
    FEATURE_SPLIT_ZONES,
    FEATURE_RIG_PERSISTENCE,
    FEATURE_WAV_RECORDER,
    FEATURE_MEDIA_PLAYER,
    FEATURE_CUSTOM_BANK_IMPORT,
];

pub const PRESET_PRO_ALL: &str = "pro_all";
pub const PRESET_STAGE_LITE: &str = "stage_lite";
const STAGE_LITE_FEATURES: [&str; 3] = [
    FEATURE_COMBI4_TIMBRE,
    FEATURE_SPLIT_ZONES,
    FEATURE_RIG_PERSISTENCE,
];

/// Versioned issuer verifying keys. Only public key material is shipped in the app.
/// New keys are added alongside old ones so previously issued licenses keep working.
pub const ISSUER_PUBLIC_KEYS: [(&str, &str); 1] = [(
    "k1",
    "4558e7a8a64ff321878aeebbb4e4722291c30f93331b872f792c2af6994ed667",
)];

/// The locked six-feature matrix. Serialization uses the exact wire names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FeatureId {
    #[serde(rename = "Combi4Timbre")]
    Combi4Timbre,
    #[serde(rename = "SplitZones")]
    SplitZones,
    #[serde(rename = "RigPersistence")]
    RigPersistence,
    #[serde(rename = "WavRecorder")]
    WavRecorder,
    #[serde(rename = "MediaPlayer")]
    MediaPlayer,
    #[serde(rename = "CustomBankImport")]
    CustomBankImport,
}

impl FeatureId {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Combi4Timbre => FEATURE_COMBI4_TIMBRE,
            Self::SplitZones => FEATURE_SPLIT_ZONES,
            Self::RigPersistence => FEATURE_RIG_PERSISTENCE,
            Self::WavRecorder => FEATURE_WAV_RECORDER,
            Self::MediaPlayer => FEATURE_MEDIA_PLAYER,
            Self::CustomBankImport => FEATURE_CUSTOM_BANK_IMPORT,
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        ALL_FEATURES
            .iter()
            .find(|candidate| **candidate == value)
            .and_then(|name| serde_json::from_str::<Self>(&format!("\"{name}\"")).ok())
    }
}

/// Expands explicit feature ids and/or tier presets into the canonical six-value set.
pub fn expand_features(values: &[String]) -> Result<Vec<FeatureId>, String> {
    if values.is_empty() {
        return Err("license contains no features".to_string());
    }
    let mut out: Vec<FeatureId> = Vec::with_capacity(values.len());
    for raw in values {
        if raw == PRESET_PRO_ALL {
            for name in ALL_FEATURES {
                let feature =
                    FeatureId::parse(name).ok_or_else(|| format!("unknown feature: {name}"))?;
                if !out.contains(&feature) {
                    out.push(feature);
                }
            }
        } else if raw == PRESET_STAGE_LITE {
            for name in STAGE_LITE_FEATURES {
                let feature =
                    FeatureId::parse(name).ok_or_else(|| format!("unknown feature: {name}"))?;
                if !out.contains(&feature) {
                    out.push(feature);
                }
            }
        } else {
            let feature = FeatureId::parse(raw).ok_or_else(|| format!("unknown feature: {raw}"))?;
            if !out.contains(&feature) {
                out.push(feature);
            }
        }
    }
    Ok(out)
}

pub fn feature_allowed(features: &[String], feature: &str) -> bool {
    features.iter().any(|value| value == feature)
}

/// Parses either the full `SG-XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX` display code or
/// a bare 32-hex machine hash into the normalized hash used in `.sglic`.
pub fn normalize_machine_hash(input: &str) -> Result<String, String> {
    let trimmed = input.trim().to_ascii_lowercase();
    let without_prefix = trimmed.strip_prefix("sg-").unwrap_or(&trimmed);
    let hex_only = without_prefix.replace('-', "");
    if hex_only.len() != 32 || !hex_only.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Machine Code must contain 32 hexadecimal characters".to_string());
    }
    Ok(hex_only)
}

/// Renders a normalized machine hash as the short, unambiguous code shown in the UI.
pub fn format_machine_code(machine_hash: &str) -> Result<String, String> {
    let hash = normalize_machine_hash(machine_hash)?;
    Ok(format!(
        "SG-{}-{}-{}-{}",
        &hash[0..8],
        &hash[8..16],
        &hash[16..24],
        &hash[24..32]
    )
    .to_ascii_uppercase())
}

/// Stable domain-separated hash for a raw native machine identifier.
pub fn derive_machine_hash(native_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"soundgig-machine-v1\0");
    hasher.update(native_id.as_bytes());
    hex::encode(&hasher.finalize()[..16])
}

/// Android machine hash: `HMAC-SHA256(key = ANDROID_ID, message = domain)`.
pub fn android_machine_hash(android_id: &str) -> Result<String, String> {
    type HmacSha256 = Hmac<Sha256>;
    let mut mac = HmacSha256::new_from_slice(android_id.as_bytes())
        .map_err(|e| format!("android id cannot be used as HMAC key: {e}"))?;
    mac.update(b"soundgig-license-v1");
    Ok(hex::encode(&mac.finalize().into_bytes()[..16]))
}

#[cfg(windows)]
pub fn native_machine_hash() -> Result<String, String> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    if let Ok(key) =
        RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey("SOFTWARE\\Microsoft\\Cryptography")
    {
        if let Ok(guid) = key.get_value::<String, _>("MachineGuid") {
            if !guid.trim().is_empty() {
                return Ok(derive_machine_hash(&guid));
            }
        }
    }
    let computer = std::env::var("COMPUTERNAME").unwrap_or_default();
    let user = std::env::var("USERNAME").unwrap_or_default();
    if computer.is_empty() && user.is_empty() {
        return Err("unable to read a stable Windows machine identifier".to_string());
    }
    Ok(derive_machine_hash(&format!("{computer}:{user}")))
}

#[cfg(not(windows))]
pub fn native_machine_hash() -> Result<String, String> {
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("HOST"))
        .unwrap_or_else(|_| "soundgig-nonwindows-host".to_string());
    Ok(derive_machine_hash(&host))
}

pub fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// A clock moved backwards cannot extend a signed term beyond the last observed time.
pub fn effective_unix_time(now: i64, anchor: i64) -> i64 {
    if now < anchor.saturating_sub(CLOCK_ROLLBACK_SKEW_SECS) {
        anchor
    } else {
        now
    }
}

/// Verified `.sglic` license payload after signature, machine, and time checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedLicense {
    pub license_id: String,
    pub features: Vec<FeatureId>,
    pub expiry: Option<i64>,
    pub note: Option<String>,
    pub effective_unix: i64,
}

/// Exact on-disk schema. `ed25519_signature` is excluded from canonical signing bytes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct License {
    pub schema: String,
    pub license_id: String,
    pub machine_hash: String,
    pub features: Vec<String>,
    pub not_before: i64,
    pub expiry: Option<i64>,
    pub issuer_key_id: String,
    pub ed25519_signature: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Serialize)]
struct CanonicalLicense<'a> {
    schema: &'a str,
    license_id: &'a str,
    machine_hash: &'a str,
    features: &'a [String],
    not_before: i64,
    expiry: Option<i64>,
    issuer_key_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<&'a str>,
}

impl License {
    /// Canonical UTF-8 bytes signed by the issuer. Field order is fixed by this struct.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, String> {
        let payload = CanonicalLicense {
            schema: &self.schema,
            license_id: &self.license_id,
            machine_hash: &self.machine_hash,
            features: &self.features,
            not_before: self.not_before,
            expiry: self.expiry,
            issuer_key_id: &self.issuer_key_id,
            note: self.note.as_deref(),
        };
        serde_json::to_vec(&payload).map_err(|e| format!("cannot encode canonical license: {e}"))
    }

    pub fn attach_signature(mut self, signature: String) -> Self {
        self.ed25519_signature = signature;
        self
    }
}

pub fn parse_license_json(json: &str) -> Result<License, String> {
    if json.len() > MAX_LICENSE_JSON_BYTES {
        return Err("license document is too large".to_string());
    }
    let license: License =
        serde_json::from_str(json).map_err(|e| format!("invalid license document: {e}"))?;
    validate_license_shape(&license)?;
    Ok(license)
}

pub fn parse_license_code(code: &str) -> Result<License, String> {
    let trimmed = code.trim();
    if trimmed.len() > MAX_LICENSE_JSON_BYTES * 2 {
        return Err("license code is too large".to_string());
    }
    if trimmed.starts_with('{') {
        return parse_license_json(trimmed);
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(trimmed)
        .map_err(|e| format!("invalid base64url license code: {e}"))?;
    if bytes.len() > MAX_LICENSE_JSON_BYTES {
        return Err("license code is too large".to_string());
    }
    let json = std::str::from_utf8(&bytes).map_err(|_| "license code is not UTF-8".to_string())?;
    parse_license_json(json)
}

pub fn encode_license_code(json: &str) -> String {
    URL_SAFE_NO_PAD.encode(json.as_bytes())
}

fn validate_license_shape(license: &License) -> Result<(), String> {
    if license.schema != SCHEMA_ID {
        return Err(format!("unsupported license schema: {}", license.schema));
    }
    if license.license_id.is_empty() || license.license_id.len() > 128 {
        return Err("invalid license id".to_string());
    }
    normalize_machine_hash(&license.machine_hash)?;
    expand_features(&license.features)?;
    if license.not_before < 0 {
        return Err("invalid not_before timestamp".to_string());
    }
    if let Some(expiry) = license.expiry {
        if expiry <= 0 || expiry < license.not_before {
            return Err("invalid expiry timestamp".to_string());
        }
    }
    if license.issuer_key_id.is_empty() || license.issuer_key_id.len() > 32 {
        return Err("invalid issuer key id".to_string());
    }
    if license.ed25519_signature.is_empty() {
        return Err("missing Ed25519 signature".to_string());
    }
    if license
        .note
        .as_ref()
        .is_some_and(|note| note.len() > MAX_LICENSE_NOTE_BYTES)
    {
        return Err("license note is too long".to_string());
    }
    Ok(())
}

fn issuer_verifying_key(hex_key: &str) -> Result<VerifyingKey, String> {
    let bytes = hex::decode(hex_key).map_err(|_| "malformed issuer verifying key".to_string())?;
    let array: [u8; 32] = bytes
        .try_into()
        .map_err(|_| "malformed issuer verifying key".to_string())?;
    VerifyingKey::from_bytes(&array).map_err(|_| "malformed issuer verifying key".to_string())
}

pub fn verify_license(
    license: &License,
    machine_hash: &str,
    now: i64,
    anchor: i64,
) -> Result<VerifiedLicense, String> {
    #[cfg(test)]
    if license.issuer_key_id == "test" {
        return verify_license_with_public_key(
            license,
            machine_hash,
            now,
            anchor,
            "25959c0b0121d39ec0bdc30baaff8b0e4d86033236b8a1319d619d29fded9fda",
        );
    }
    let hex_key = ISSUER_PUBLIC_KEYS
        .iter()
        .find(|(id, _)| *id == license.issuer_key_id)
        .map(|(_, key)| *key)
        .ok_or_else(|| format!("unknown issuer key id: {}", license.issuer_key_id))?;
    verify_license_with_public_key(license, machine_hash, now, anchor, hex_key)
}

/// Verification against an explicitly supplied public key. Used by the private
/// issuer's local round-trip tests; the shipping client always uses
/// [`verify_license`] with the embedded versioned key map.
pub fn verify_license_with_public_key(
    license: &License,
    machine_hash: &str,
    now: i64,
    anchor: i64,
    public_key_hex: &str,
) -> Result<VerifiedLicense, String> {
    validate_license_shape(license)?;
    if normalize_machine_hash(&license.machine_hash)? != normalize_machine_hash(machine_hash)? {
        return Err("license is for another machine".to_string());
    }

    let signature_bytes = URL_SAFE_NO_PAD
        .decode(&license.ed25519_signature)
        .map_err(|_| "invalid Ed25519 signature encoding".to_string())?;
    let signature_array: [u8; 64] = signature_bytes
        .try_into()
        .map_err(|_| "invalid Ed25519 signature length".to_string())?;
    let signature = Signature::from_bytes(&signature_array);
    let verifying_key = issuer_verifying_key(public_key_hex)?;
    verifying_key
        .verify(&license.canonical_bytes()?, &signature)
        .map_err(|_| "license signature verification failed".to_string())?;

    let effective_now = effective_unix_time(now, anchor);
    if effective_now < license.not_before {
        return Err("license is not yet valid".to_string());
    }
    if license.expiry.is_some_and(|expiry| effective_now >= expiry) {
        return Err("license has expired".to_string());
    }

    Ok(VerifiedLicense {
        license_id: license.license_id.clone(),
        features: expand_features(&license.features)?,
        expiry: license.expiry,
        note: license.note.clone(),
        effective_unix: effective_now,
    })
}

pub fn verify_license_json(
    json: &str,
    machine_hash: &str,
    now: i64,
    anchor: i64,
) -> Result<VerifiedLicense, String> {
    let license = parse_license_json(json)?;
    verify_license(&license, machine_hash, now, anchor)
}

/// Native vault record. Only signed `.sglic` text and trial metadata are stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultData {
    pub version: u32,
    pub license_json: Option<String>,
    pub trial_started_unix: Option<i64>,
    pub last_seen_unix: i64,
    #[serde(default)]
    pub tampered: bool,
}

impl VaultData {
    pub fn new(now: i64) -> Self {
        Self {
            version: VAULT_VERSION,
            license_json: None,
            trial_started_unix: None,
            last_seen_unix: now,
            tampered: false,
        }
    }

    /// Corrupt, unknown-version, or oversized records degrade to a non-granting vault.
    pub fn from_json(json: &str, now: i64) -> Self {
        if json.len() > MAX_LICENSE_JSON_BYTES * 2 {
            return Self::tampered(now);
        }
        match serde_json::from_str::<Self>(json) {
            Ok(vault) if vault.version == VAULT_VERSION && vault.last_seen_unix >= 0 => vault,
            _ => Self::tampered(now),
        }
    }

    pub fn tampered(now: i64) -> Self {
        let mut vault = Self::new(now);
        vault.tampered = true;
        vault
    }
}

/// UI-facing entitlement status. All authority comes from native verification.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EntitlementSnapshot {
    pub is_licensed: bool,
    pub is_trial: bool,
    pub is_expired: bool,
    pub can_play_full: bool,
    pub badge_text: String,
    pub badge_class: String,
    pub license_type: String,
    pub licensee: String,
    pub expires: String,
    pub days_remaining: Option<i64>,
    pub features: Vec<String>,
    pub machine_code: String,
    pub machine_hash: String,
    pub reason: Option<String>,
    pub last_seen_unix: i64,
    pub trial_started_unix: Option<i64>,
}

fn days_remaining(expiry: Option<i64>, now: i64) -> Option<i64> {
    expiry.map(|value| ((value - now).max(0) + 86_399) / 86_400)
}

fn expiry_label(expiry: Option<i64>) -> String {
    match expiry {
        None => "Lifetime".to_string(),
        Some(value) => format!("Unix {value}"),
    }
}

/// Computes entitlement and returns the vault state that should be persisted.
pub fn compute_entitlement(
    vault: &VaultData,
    machine_hash: &str,
    now: i64,
) -> (EntitlementSnapshot, VaultData) {
    let mut next = vault.clone();
    next.last_seen_unix = vault.last_seen_unix.max(now);
    let effective_now = effective_unix_time(now, next.last_seen_unix);
    let code = format_machine_code(machine_hash).unwrap_or_else(|_| "SG-UNAVAILABLE".to_string());

    let mut snapshot = EntitlementSnapshot {
        is_licensed: false,
        is_trial: false,
        is_expired: false,
        can_play_full: false,
        badge_text: "FREE".to_string(),
        badge_class: "expired".to_string(),
        license_type: "SoundGig Free".to_string(),
        licensee: "Free Mode".to_string(),
        expires: "Unlimited".to_string(),
        days_remaining: None,
        features: Vec::new(),
        machine_code: code,
        machine_hash: machine_hash.to_ascii_lowercase(),
        reason: None,
        last_seen_unix: next.last_seen_unix,
        trial_started_unix: next.trial_started_unix,
    };

    if vault.tampered {
        snapshot.reason =
            Some("Vault data was tampered with; import a renewed license".to_string());
        snapshot.is_expired = true;
        return (snapshot, next);
    }

    if let Some(ref license_json) = vault.license_json {
        match verify_license_json(license_json, machine_hash, now, next.last_seen_unix) {
            Ok(verified) => {
                snapshot.is_licensed = true;
                snapshot.can_play_full = true;
                snapshot.badge_text = "★ PRO".to_string();
                snapshot.badge_class = "pro".to_string();
                snapshot.license_type = "Provider-issued license".to_string();
                snapshot.licensee = verified
                    .note
                    .clone()
                    .unwrap_or_else(|| verified.license_id.clone());
                snapshot.expires = expiry_label(verified.expiry);
                snapshot.days_remaining = days_remaining(verified.expiry, effective_now);
                snapshot.features = verified
                    .features
                    .into_iter()
                    .map(FeatureId::as_str)
                    .map(str::to_string)
                    .collect();
                return (snapshot, next);
            }
            Err(reason) => {
                snapshot.reason = Some(reason);
                snapshot.is_expired = true;
                return (snapshot, next);
            }
        }
    }

    let trial_start = next.trial_started_unix.unwrap_or(effective_now);
    next.trial_started_unix = Some(trial_start);
    snapshot.trial_started_unix = Some(trial_start);
    if effective_now.saturating_sub(trial_start) < TRIAL_DURATION_SECS {
        snapshot.is_trial = true;
        snapshot.can_play_full = true;
        snapshot.badge_text = format!(
            "⏱ {}D TRIAL",
            days_remaining(Some(trial_start + TRIAL_DURATION_SECS), effective_now).unwrap_or(0)
        );
        snapshot.badge_class = "trial".to_string();
        snapshot.license_type = "30-day Pro trial".to_string();
        snapshot.expires = expiry_label(Some(trial_start + TRIAL_DURATION_SECS));
        snapshot.days_remaining =
            days_remaining(Some(trial_start + TRIAL_DURATION_SECS), effective_now);
        snapshot.features = ALL_FEATURES
            .iter()
            .map(|value| (*value).to_string())
            .collect();
    } else {
        snapshot.is_expired = true;
        snapshot.badge_text = "FREE".to_string();
        snapshot.badge_class = "expired".to_string();
    }

    (snapshot, next)
}

#[cfg(windows)]
pub fn read_os_vault_anchor() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\SoundGig")
        .and_then(|key| key.get_value::<u32, _>("VaultAnchor"))
        .is_ok_and(|v| v != 0)
}

#[cfg(not(windows))]
pub fn read_os_vault_anchor() -> bool {
    false
}

#[cfg(windows)]
pub fn write_os_vault_anchor() {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    if let Ok((key, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey("Software\\SoundGig") {
        let _ = key.set_value("VaultAnchor", &1u32);
    }
}

#[cfg(not(windows))]
pub fn write_os_vault_anchor() {}

/// DPAPI protection on Windows; a pass-through on non-Windows hosts and test targets.
#[cfg(windows)]
pub fn protect_vault_bytes(plain: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let ok = unsafe {
        CryptProtectData(
            &input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Windows DPAPI protection failed".to_string());
    }
    let copy =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        windows_sys::Win32::Foundation::LocalFree(output.pbData as _);
    }
    Ok(copy)
}

#[cfg(windows)]
pub fn unprotect_vault_bytes(blob: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: blob.len() as u32,
        pbData: blob.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Windows DPAPI unprotection failed".to_string());
    }
    let copy =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        windows_sys::Win32::Foundation::LocalFree(output.pbData as _);
    }
    Ok(copy)
}

#[cfg(not(windows))]
pub fn protect_vault_bytes(plain: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plain.to_vec())
}

#[cfg(not(windows))]
pub fn unprotect_vault_bytes(blob: &[u8]) -> Result<Vec<u8>, String> {
    Ok(blob.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    const TEST_KEY_ID: &str = "test";
    const TEST_SEED: [u8; 32] = [
        0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
        0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x10, 0x32, 0x54, 0x76, 0x98, 0xba, 0xdc,
        0xfe, 0x01,
    ];

    fn signing_key() -> SigningKey {
        SigningKey::from_bytes(&TEST_SEED)
    }

    fn signed_license(machine_hash: &str, features: &[&str], expiry: Option<i64>) -> String {
        let mut license = License {
            schema: SCHEMA_ID.to_string(),
            license_id: "test-0001".to_string(),
            machine_hash: machine_hash.to_string(),
            features: features.iter().map(|value| (*value).to_string()).collect(),
            not_before: 1_700_000_000,
            expiry,
            issuer_key_id: TEST_KEY_ID.to_string(),
            ed25519_signature: String::new(),
            note: Some("test".to_string()),
        };
        let signature = signing_key().sign(&license.canonical_bytes().unwrap());
        license = license.attach_signature(URL_SAFE_NO_PAD.encode(signature.to_bytes()));
        serde_json::to_string(&license).unwrap()
    }

    #[test]
    fn verifies_a_signed_license_and_expands_pro_all() {
        let hash = derive_machine_hash("test-machine");
        let json = signed_license(&hash, &[PRESET_PRO_ALL], None);
        let verified = verify_license_json(&json, &hash, 1_800_000_000, 1_800_000_000).unwrap();
        assert_eq!(verified.features.len(), 6);
        assert_eq!(verified.expiry, None);
    }

    #[test]
    fn rejects_wrong_machine_tampered_signature_and_unknown_key() {
        let hash = derive_machine_hash("test-machine");
        let other = derive_machine_hash("other-machine");
        let json = signed_license(&hash, &[FEATURE_WAV_RECORDER], None);
        assert!(verify_license_json(&json, &other, 1_800_000_000, 0).is_err());

        let mut license = parse_license_json(&json).unwrap();
        license.note = Some("tampered".to_string());
        let tampered = serde_json::to_string(&license).unwrap();
        assert!(verify_license_json(&tampered, &hash, 1_800_000_000, 0).is_err());

        let mut license = parse_license_json(&json).unwrap();
        license.issuer_key_id = "k9".to_string();
        let unknown_key = serde_json::to_string(&license).unwrap();
        assert!(verify_license_json(&unknown_key, &hash, 1_800_000_000, 0).is_err());
    }

    #[test]
    fn expiry_and_clock_rollback_are_honest() {
        let hash = derive_machine_hash("test-machine");
        let expiry = 1_800_000_000;
        let json = signed_license(&hash, &[PRESET_PRO_ALL], Some(expiry));
        assert!(verify_license_json(&json, &hash, expiry - 2, 0).is_ok());
        assert!(verify_license_json(&json, &hash, expiry + 1, 0).is_err());
        assert_eq!(effective_unix_time(expiry - 500, expiry + 10), expiry + 10);
    }

    #[test]
    fn machine_code_round_trip_and_android_hash_are_stable() {
        let hash = derive_machine_hash("test-machine");
        let code = format_machine_code(&hash).unwrap();
        assert_eq!(normalize_machine_hash(&code).unwrap(), hash);
        assert_eq!(
            android_machine_hash("android-id-1").unwrap(),
            android_machine_hash("android-id-1").unwrap()
        );
        assert_ne!(
            android_machine_hash("android-id-1").unwrap(),
            android_machine_hash("android-id-2").unwrap()
        );
    }

    #[test]
    fn vault_entitlement_grants_trial_then_reverts_to_free() {
        let hash = derive_machine_hash("test-machine");
        let start = 1_700_000_000;
        let vault = VaultData {
            version: VAULT_VERSION,
            license_json: None,
            trial_started_unix: Some(start),
            last_seen_unix: start,
            tampered: false,
        };
        let (trial, _) = compute_entitlement(&vault, &hash, start + 60);
        assert!(trial.is_trial);
        assert_eq!(trial.features.len(), 6);

        let (free, _) = compute_entitlement(&vault, &hash, start + TRIAL_DURATION_SECS);
        assert!(!free.can_play_full);
        assert!(free.features.is_empty());
    }

    #[test]
    fn tampered_vault_never_mints_a_fresh_trial() {
        let hash = derive_machine_hash("test-machine");
        let vault = VaultData::tampered(1_700_000_000);
        let (status, _) = compute_entitlement(&vault, &hash, 1_700_000_001);
        assert!(!status.is_trial);
        assert!(!status.can_play_full);
        assert!(status.is_expired);
    }

    #[test]
    fn expired_license_never_mints_a_fresh_trial() {
        let hash = derive_machine_hash("test-machine");
        let expiry = 1_800_000_000;
        let json = signed_license(&hash, &[PRESET_PRO_ALL], Some(expiry));
        let vault = VaultData {
            version: VAULT_VERSION,
            license_json: Some(json),
            trial_started_unix: None,
            last_seen_unix: expiry + 1,
            tampered: false,
        };
        let (status, next) = compute_entitlement(&vault, &hash, expiry + 1);
        assert!(!status.is_licensed);
        assert!(!status.is_trial);
        assert!(!status.can_play_full);
        assert!(status.is_expired);
        assert!(status.features.is_empty());
        assert_eq!(next.trial_started_unix, None);
    }

    #[test]
    fn invalid_or_wrong_machine_license_never_mints_a_fresh_trial() {
        let hash = derive_machine_hash("test-machine");
        let other = derive_machine_hash("other-machine");
        let wrong_machine_json = signed_license(&other, &[PRESET_PRO_ALL], None);
        let wrong_vault = VaultData {
            version: VAULT_VERSION,
            license_json: Some(wrong_machine_json),
            trial_started_unix: None,
            last_seen_unix: 1_800_000_000,
            tampered: false,
        };
        let (wrong_status, wrong_next) =
            compute_entitlement(&wrong_vault, &hash, 1_800_000_001);
        assert!(!wrong_status.is_licensed);
        assert!(!wrong_status.is_trial);
        assert!(!wrong_status.can_play_full);
        assert!(wrong_status.is_expired);
        assert!(wrong_status.features.is_empty());
        assert_eq!(wrong_next.trial_started_unix, None);

        let mut bad = parse_license_json(&signed_license(&hash, &[PRESET_PRO_ALL], None)).unwrap();
        bad.note = Some("tampered".to_string());
        let bad_vault = VaultData {
            version: VAULT_VERSION,
            license_json: Some(serde_json::to_string(&bad).unwrap()),
            trial_started_unix: None,
            last_seen_unix: 1_800_000_000,
            tampered: false,
        };
        let (bad_status, bad_next) = compute_entitlement(&bad_vault, &hash, 1_800_000_001);
        assert!(!bad_status.is_licensed);
        assert!(!bad_status.is_trial);
        assert!(!bad_status.can_play_full);
        assert!(bad_status.is_expired);
        assert!(bad_status.features.is_empty());
        assert_eq!(bad_next.trial_started_unix, None);
    }
}

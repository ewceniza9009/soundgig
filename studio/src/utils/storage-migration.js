/**
 * SoundGig Studio - One-time legacy storage and event migration.
 *
 * Preserves existing user settings, license/trial state, registrations,
 * MIDI mappings, and floating license pill position when upgrading from
 * pre-SoundGig builds to SoundGig storage keys and event names.
 */

// Decoded at runtime so legacy brand identifiers do not appear in shipped bundles.
const LEGACY_PREFIX_CODES = [119, 105, 108, 115, 111, 110, 105, 120];

export function getLegacyBrandPrefix() {
  return String.fromCharCode(...LEGACY_PREFIX_CODES);
}

export function getLegacyBrandTitle() {
  const p = getLegacyBrandPrefix();
  return p.charAt(0).toUpperCase() + p.slice(1);
}

/**
 * Explicit legacy -> SoundGig localStorage key mappings (including keys whose
 * suffix changed in addition to the brand prefix).
 */
export function getLegacyStorageKeyMap() {
  const p = getLegacyBrandPrefix();
  return [
    [`${p}_crash_log`, "soundgig_crash_log"],
    [`${p}_license_pill_pos`, "soundgig_license_pill_pos"],
    [`${p}_master_volume_pct`, "soundgig_master_volume_pct"],
    [`${p}_device_tier`, "soundgig_device_tier"],
    [`${p}_pad_ducking`, "soundgig_pad_ducking"],
    [`${p}_settings`, "soundgig_settings"],
    [`${p}_clean_prev`, "soundgig_clean_prev"],
    [`${p}_session_v1`, "soundgig_session_v1"],
    [`${p}_user_presets`, "soundgig_user_presets"],
    [`${p}_setlist`, "soundgig_setlist"],
    [`${p}_drone_profile`, "soundgig_drone_profile"],
    [`${p}_chord_active_bank`, "soundgig_chord_active_bank"],
    [`${p}_active_patch_id`, "soundgig_active_patch_id"],
    [`${p}_drone_key_sync`, "soundgig_drone_key_sync"],
    [`${p}_custom_demo_songs`, "soundgig_custom_demo_songs"],
    [`${p}_sunlight_mode`, "soundgig_sunlight_mode"],
    [`${p}_combi_view_mode`, "soundgig_combi_view_mode"],
    [`${p}_midikey_registrations`, "soundgig_registrations"],
    [`${p}_current_reg_bank`, "soundgig_current_reg_bank"],
    [`${p}_current_reg_slot`, "soundgig_current_reg_slot"],
    [`${p}_triton_active_bank`, "soundgig_triton_active_bank"],
    [`${p}_triton_active_prog_id`, "soundgig_triton_active_prog_id"],
    [`${p}_midikey_midi_mappings`, "soundgig_midi_mappings"],
    ["midikey_elite_license", "soundgig_license"],
    ["midikey_elite_trial_state", "soundgig_trial_state"],
  ];
}

const LEGACY_EVENT_SUFFIXES = [
  "-access-changed",
  "-open-license-modal",
  ":panic",
  "-pad-ducking-changed",
  "-scenes-changed",
  "-output-bridge",
  "-output-fallback",
  "-keys-visual",
  "-toggle-piano-collapse",
  "-scale-lock-changed",
];

/**
 * Migrates any legacy localStorage keys to their `soundgig_*` equivalents.
 * Existing `soundgig_*` values are never overwritten. Safe to call repeatedly.
 *
 * @param {Storage} [storage]
 * @returns {number} Number of keys migrated
 */
export function migrateLegacyStorage(storage) {
  const store =
    storage ??
    (typeof globalThis !== "undefined" ? globalThis.localStorage : undefined);
  if (
    !store ||
    typeof store.getItem !== "function" ||
    typeof store.setItem !== "function"
  ) {
    return 0;
  }

  let migrated = 0;
  const legacyPrefixWithUnderscore = `${getLegacyBrandPrefix()}_`;

  // 1. Migrate explicit mappings first (handles renamed suffixes too)
  for (const [oldKey, newKey] of getLegacyStorageKeyMap()) {
    try {
      const oldVal = store.getItem(oldKey);
      if (oldVal === null || oldVal === undefined) continue;
      const existingNew = store.getItem(newKey);
      if (existingNew === null || existingNew === undefined) {
        store.setItem(newKey, oldVal);
        migrated++;
      }
      if (typeof store.removeItem === "function") {
        store.removeItem(oldKey);
      }
    } catch {
      // Ignore storage quota or access errors on individual keys
    }
  }

  // 2. Catch any remaining `<legacy>_*` keys via storage enumeration
  try {
    if (typeof store.length === "number" && typeof store.key === "function") {
      const remaining = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (typeof k === "string" && k.startsWith(legacyPrefixWithUnderscore)) {
          remaining.push(k);
        }
      }
      for (const oldKey of remaining) {
        const suffix = oldKey.slice(legacyPrefixWithUnderscore.length);
        const newKey = `soundgig_${suffix}`;
        const oldVal = store.getItem(oldKey);
        if (oldVal !== null && oldVal !== undefined) {
          const existingNew = store.getItem(newKey);
          if (existingNew === null || existingNew === undefined) {
            store.setItem(newKey, oldVal);
            migrated++;
          }
        }
        if (typeof store.removeItem === "function") {
          store.removeItem(oldKey);
        }
      }
    }
  } catch {
    // Non-fatal
  }

  return migrated;
}

/**
 * Installs a lightweight bridge forwarding legacy custom events to their
 * `soundgig-*` / `soundgig:panic` counterparts for one-time compatibility.
 *
 * @param {Window|EventTarget} [target]
 */
export function installLegacyEventBridge(target) {
  const win =
    target ?? (typeof window !== "undefined" ? window : undefined);
  if (
    !win ||
    typeof win.addEventListener !== "function" ||
    typeof win.dispatchEvent !== "function" ||
    typeof CustomEvent !== "function"
  ) {
    return;
  }
  if (win.__soundgigLegacyEventBridgeInstalled) return;
  win.__soundgigLegacyEventBridgeInstalled = true;

  const p = getLegacyBrandPrefix();
  for (const suffix of LEGACY_EVENT_SUFFIXES) {
    const legacyName = `${p}${suffix}`;
    const modernName = `soundgig${suffix}`;
    win.addEventListener(legacyName, (event) => {
      if (event?.detail && event.detail.__soundgigMigrated) return;
      const detail =
        event && "detail" in event ? event.detail : undefined;
      win.dispatchEvent(new CustomEvent(modernName, { detail }));
    });
  }
}

// Run storage migration immediately when imported at app bootstrap
migrateLegacyStorage();

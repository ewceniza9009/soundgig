// @ts-check
/**
 * Portable SoundGig Studio Rig Backup (v2) — Windows <-> Android sync.
 *
 * Strictly allow-lists non-sensitive user performance data (Registrations,
 * Saved FX Settings, User Presets, Setlist, MIDI Learn mappings, Custom Demo
 * Songs, Chord Bank). Never touches license/entitlement or device-specific keys.
 */

import { FX_PATCH_MEMORY_KEY } from "./fx-patch-memory.js";
import { SETLIST_STORAGE_KEY } from "./setlist-store.js";
import { SPLIT_PRESETS_STORAGE_KEY } from "./split-preset-store.js";

export const RIG_BACKUP_FORMAT = "soundgig-rig-backup";
export const RIG_BACKUP_VERSION = 2;
export const MAX_RIG_BACKUP_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap

export const RIG_BACKUP_EXTRA_KEYS = Object.freeze({
  fxMemory: FX_PATCH_MEMORY_KEY,
  userPresets: "soundgig_user_presets",
  setlist: "soundgig_setlist",
  setlistV2: SETLIST_STORAGE_KEY,
  favoritePrograms: "soundgig_favorite_programs_v1",
  patchUseCounts: "soundgig_patch_use_counts_v1",
  midiMappings: "soundgig_midi_mappings",
  midiLearnMeta: "soundgig_midi_learn_meta",
  customDemoSongs: "soundgig_custom_demo_songs",
  chordActiveBank: "soundgig_chord_active_bank",
  splitPresets: SPLIT_PRESETS_STORAGE_KEY,
});

/**
 * @param {Storage | null} [storage]
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

/**
 * Builds a portable v2 rig backup object containing registration banks plus
 * all allow-listed user rig storage sections.
 *
 * @param {Record<string, unknown>} banks
 * @param {Storage | null} [storage]
 */
export function buildRigBackupPayload(banks, storage) {
  const store = resolveStorage(storage);
  /** @type {Record<string, string>} */
  const extras = {};

  if (store) {
    for (const [section, key] of Object.entries(RIG_BACKUP_EXTRA_KEYS)) {
      try {
        const val = store.getItem(key);
        if (typeof val === "string" && val.length > 0) {
          extras[section] = val;
        }
      } catch {
        // Ignore storage read errors per section
      }
    }
  }

  return {
    format: RIG_BACKUP_FORMAT,
    version: RIG_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    banks,
    extras,
  };
}

/**
 * Parses and validates either a v2 rig backup bundle or a legacy v1 banks-only
 * `.mkgig` JSON string.
 *
 * @param {string} jsonString
 * @param {(candidate: unknown) => boolean} isValidBanksFn
 * @returns {{ ok: true, version: 1 | 2, banks: Record<string, unknown>, extras: Record<string, string> } | { ok: false, error: string }}
 */
export function parseRigBackupPayload(jsonString, isValidBanksFn) {
  if (typeof jsonString !== "string" || jsonString.length === 0) {
    return { ok: false, error: "Empty backup payload" };
  }
  if (jsonString.length > MAX_RIG_BACKUP_BYTES) {
    return { ok: false, error: "Backup file exceeds 2 MiB safety limit" };
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    return { ok: false, error: "Invalid JSON syntax" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Backup root must be a JSON object" };
  }

  // v2 full rig bundle
  if (parsed.format === RIG_BACKUP_FORMAT && parsed.version === RIG_BACKUP_VERSION) {
    if (!isValidBanksFn(parsed.banks)) {
      return { ok: false, error: "Invalid registration banks in v2 backup" };
    }
    /** @type {Record<string, string>} */
    const safeExtras = {};
    if (parsed.extras && typeof parsed.extras === "object" && !Array.isArray(parsed.extras)) {
      for (const section of Object.keys(RIG_BACKUP_EXTRA_KEYS)) {
        const val = parsed.extras[section];
        if (typeof val === "string" && val.length > 0) {
          safeExtras[section] = val;
        }
      }
    }
    return { ok: true, version: 2, banks: parsed.banks, extras: safeExtras };
  }

  // Legacy v1 banks-only `.mkgig`
  if (isValidBanksFn(parsed)) {
    return { ok: true, version: 1, banks: parsed, extras: {} };
  }

  return { ok: false, error: "Unrecognized SoundGig rig backup format" };
}

/**
 * Writes validated allow-listed extra sections back into storage.
 *
 * @param {Record<string, string>} extras
 * @param {Storage | null} [storage]
 * @returns {number} Number of restored sections
 */
export function applyRigBackupExtras(extras, storage) {
  const store = resolveStorage(storage);
  if (!store || !extras || typeof extras !== "object") return 0;

  let restored = 0;
  for (const [section, key] of Object.entries(RIG_BACKUP_EXTRA_KEYS)) {
    const val = extras[section];
    if (typeof val === "string" && val.length > 0) {
      try {
        store.setItem(key, val);
        restored += 1;
      } catch {
        // Ignore quota/storage errors per section
      }
    }
  }
  return restored;
}

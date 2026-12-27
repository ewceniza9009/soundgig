/**
 * One-Tap Full Gig Backup (Export / Import `.sgbackup.json`)
 *
 * Bundles Rigs, Setlists, Custom Combis, Saved FX Patch Memory, Favorites,
 * Split Presets, and Media Playlist metadata into a single validated JSON file
 * for PC <-> Tablet transfer or pre-update safety.
 */

import { APP_VERSION } from "../version.js";

export const FULL_GIG_BACKUP_SCHEMA = "soundgig-full-gig-backup-v1";

const BACKUP_KEYS = [
  "soundgig_registrations_v1",
  "midikey_registrations",
  "soundgig_setlist_v1",
  "midikey_setlist",
  "soundgig_fx_patch_memory_v2",
  "soundgig_custom_patches_v1",
  "soundgig_favorites_v1",
  "soundgig_split_presets_v1",
  "midikey.mediaPlayer.playlist.v1",
];

export function exportFullGigBackup(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  const data = {};
  let count = 0;
  if (storage) {
    for (const key of BACKUP_KEYS) {
      try {
        const val = storage.getItem(key);
        if (typeof val === "string" && val.length > 0) {
          data[key] = val;
          count += 1;
        }
      } catch {}
    }
  }
  return {
    schema: FULL_GIG_BACKUP_SCHEMA,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    keyCount: count,
    data,
  };
}

export function importFullGigBackup(
  input,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
) {
  if (!storage) {
    return { ok: false, restoredCount: 0, error: "Storage unavailable" };
  }
  let parsed = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      return { ok: false, restoredCount: 0, error: "Invalid JSON backup file" };
    }
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.schema !== FULL_GIG_BACKUP_SCHEMA ||
    !parsed.data ||
    typeof parsed.data !== "object"
  ) {
    return { ok: false, restoredCount: 0, error: "Unrecognized SoundGig backup format" };
  }

  let restoredCount = 0;
  for (const key of BACKUP_KEYS) {
    const val = parsed.data[key];
    if (typeof val === "string" && val.length > 0) {
      try {
        storage.setItem(key, val);
        restoredCount += 1;
      } catch {}
    }
  }
  return { ok: true, restoredCount, error: null };
}

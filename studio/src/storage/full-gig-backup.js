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
  "soundgig_registrations",
  "soundgig_setlist_v2",
  "soundgig_setlist",
  "soundgig_patch_fx_memories_v1",
  "soundgig_user_presets",
  "soundgig_favorite_programs_v1",
  "soundgig_patch_use_counts_v1",
  "soundgig_split_presets_v1",
  "midikey.mediaPlayer.playlist.v1",
  "soundgig_speaker_relief",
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

function safeJsonParse(raw, fallback) {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function isEmptyRegSlot(slot) {
  if (!slot || typeof slot !== "object") return true;
  const hasName = typeof slot.name === "string" && slot.name.trim().length > 0;
  const hasPatch = Boolean(
    slot.activeCombiId ||
      slot.activeSingleInst ||
      slot.synthPatchId ||
      slot.instId ||
      slot.tritonProgId ||
      (Array.isArray(slot.layers) && slot.layers.length > 0),
  );
  return !hasName && !hasPatch;
}

/**
 * Merges a peer/backup gig bundle into local storage without wiping local entries.
 * Returns `{ ok, restoredCount, addedCount, error }`.
 */
export function mergeFullGigBackup(
  input,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
) {
  if (!storage) {
    return { ok: false, restoredCount: 0, addedCount: 0, error: "Storage unavailable" };
  }
  let parsed = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      return { ok: false, restoredCount: 0, addedCount: 0, error: "Invalid JSON backup file" };
    }
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.schema !== FULL_GIG_BACKUP_SCHEMA ||
    !parsed.data ||
    typeof parsed.data !== "object"
  ) {
    return { ok: false, restoredCount: 0, addedCount: 0, error: "Unrecognized SoundGig backup format" };
  }

  let restoredCount = 0;
  let addedCount = 0;

  for (const key of BACKUP_KEYS) {
    const incomingRaw = parsed.data[key];
    if (typeof incomingRaw !== "string" || incomingRaw.length === 0) continue;

    let localRaw = null;
    try {
      localRaw = storage.getItem(key);
    } catch {}

    try {
      if (key === "soundgig_speaker_relief") {
        // Keep device-specific speaker preference if already configured locally.
        if (typeof localRaw === "string" && localRaw.length > 0) continue;
        storage.setItem(key, incomingRaw);
        restoredCount += 1;
        addedCount += 1;
        continue;
      }

      if (key === "soundgig_setlist_v2") {
        const localArr = safeJsonParse(localRaw, []);
        const incomingArr = safeJsonParse(incomingRaw, []);
        if (!Array.isArray(incomingArr)) continue;
        const base = Array.isArray(localArr) ? [...localArr] : [];
        const seenIds = new Set(base.map((s) => s?.id).filter(Boolean));
        const seenKeys = new Set(
          base
            .map((s) =>
              s?.title
                ? `${String(s.title).trim().toLowerCase()}|${s.key || ""}|${s.bank || ""}|${s.slot || ""}`
                : "",
            )
            .filter(Boolean),
        );
        let addedHere = 0;
        for (const song of incomingArr) {
          if (base.length >= 64) break;
          if (!song || typeof song !== "object") continue;
          const sig = song.title
            ? `${String(song.title).trim().toLowerCase()}|${song.key || ""}|${song.bank || ""}|${song.slot || ""}`
            : "";
          if ((song.id && seenIds.has(song.id)) || (sig && seenKeys.has(sig))) {
            continue;
          }
          base.push(song);
          if (song.id) seenIds.add(song.id);
          if (sig) seenKeys.add(sig);
          addedHere += 1;
        }
        storage.setItem(key, JSON.stringify(base));
        restoredCount += 1;
        addedCount += addedHere;
        continue;
      }

      if (key === "soundgig_registrations") {
        const localBanks = safeJsonParse(localRaw, null);
        const incomingBanks = safeJsonParse(incomingRaw, null);
        if (!incomingBanks || typeof incomingBanks !== "object") continue;
        const merged =
          localBanks && typeof localBanks === "object"
            ? { ...localBanks }
            : {};
        let addedHere = 0;
        for (const bank of ["A", "B", "C", "D"]) {
          const inSlots = Array.isArray(incomingBanks[bank]) ? incomingBanks[bank] : [];
          const locSlots = Array.isArray(merged[bank]) ? [...merged[bank]] : [];
          for (let i = 0; i < 8; i++) {
            const loc = locSlots[i];
            const inc = inSlots[i];
            if (isEmptyRegSlot(loc) && !isEmptyRegSlot(inc)) {
              locSlots[i] = inc;
              addedHere += 1;
            }
          }
          if (locSlots.length > 0 || Array.isArray(incomingBanks[bank])) {
            merged[bank] = locSlots;
          }
        }
        storage.setItem(key, JSON.stringify(merged));
        restoredCount += 1;
        addedCount += addedHere;
        continue;
      }

      if (key === "soundgig_patch_fx_memories_v1") {
        const localObj = safeJsonParse(localRaw, null);
        const incomingObj = safeJsonParse(incomingRaw, null);
        if (!incomingObj || typeof incomingObj !== "object" || Array.isArray(incomingObj)) {
          continue;
        }
        const merged =
          localObj && typeof localObj === "object" && !Array.isArray(localObj)
            ? { ...localObj }
            : {};
        let addedHere = 0;
        for (const [patchKey, entry] of Object.entries(incomingObj)) {
          const existing = merged[patchKey];
          if (!existing) {
            merged[patchKey] = entry;
            addedHere += 1;
          } else {
            const inTs = Number(entry?.updatedAt || 0);
            const locTs = Number(existing?.updatedAt || 0);
            if (Number.isFinite(inTs) && Number.isFinite(locTs) && inTs > locTs) {
              merged[patchKey] = entry;
              addedHere += 1;
            }
          }
        }
        storage.setItem(key, JSON.stringify(merged));
        restoredCount += 1;
        addedCount += addedHere;
        continue;
      }

      if (
        key === "soundgig_user_presets" ||
        key === "soundgig_split_presets_v1" ||
        key === "midikey.mediaPlayer.playlist.v1"
      ) {
        const localArr = safeJsonParse(localRaw, []);
        const incomingArr = safeJsonParse(incomingRaw, []);
        if (!Array.isArray(incomingArr)) continue;
        const base = Array.isArray(localArr) ? [...localArr] : [];
        const seenIds = new Set(base.map((item) => item?.id).filter(Boolean));
        let addedHere = 0;
        for (const item of incomingArr) {
          if (!item || typeof item !== "object") continue;
          if (item.id && seenIds.has(item.id)) continue;
          base.push(item);
          if (item.id) seenIds.add(item.id);
          addedHere += 1;
        }
        storage.setItem(key, JSON.stringify(base));
        restoredCount += 1;
        addedCount += addedHere;
        continue;
      }

      if (key === "soundgig_favorite_programs_v1") {
        const localArr = safeJsonParse(localRaw, []);
        const incomingArr = safeJsonParse(incomingRaw, []);
        if (!Array.isArray(incomingArr)) continue;
        const set = new Set(Array.isArray(localArr) ? localArr.filter((v) => typeof v === "string") : []);
        const before = set.size;
        for (const item of incomingArr) {
          if (typeof item === "string") set.add(item);
        }
        storage.setItem(key, JSON.stringify([...set]));
        restoredCount += 1;
        addedCount += set.size - before;
        continue;
      }

      if (key === "soundgig_patch_use_counts_v1") {
        const localObj = safeJsonParse(localRaw, {});
        const incomingObj = safeJsonParse(incomingRaw, {});
        if (!incomingObj || typeof incomingObj !== "object" || Array.isArray(incomingObj)) {
          continue;
        }
        const merged =
          localObj && typeof localObj === "object" && !Array.isArray(localObj)
            ? { ...localObj }
            : {};
        let addedHere = 0;
        for (const [patchId, count] of Object.entries(incomingObj)) {
          const inCount = Number(count) || 0;
          const locCount = Number(merged[patchId]) || 0;
          if (inCount > locCount) {
            merged[patchId] = inCount;
            addedHere += 1;
          }
        }
        storage.setItem(key, JSON.stringify(merged));
        restoredCount += 1;
        addedCount += addedHere;
        continue;
      }

      // Default fallback (e.g. legacy soundgig_setlist): only fill if locally empty.
      if (!localRaw) {
        storage.setItem(key, incomingRaw);
        restoredCount += 1;
        addedCount += 1;
      }
    } catch {}
  }

  return { ok: true, restoredCount, addedCount, error: null };
}

/**
 * Shared patch & backing-track availability resolver for Setlist & Crash Recovery.
 *
 * Recognizes every SoundGig patch namespace:
 * - HUD preset groups (`combi:`, `split:`, etc.)
 * - Triton Workstation programs (`triton:<id>`), VA programs (`va:<id>`), and `TRITON_BANKS`
 * - My User programs (`user_stage:<id>`, `user_split:<id>`, `user_bank:<id>`) & Favorites
 * - Factory combis (`combi:<id>`), instruments/soundbanks (`inst:<id>`), dual layers (`dual:<a>+<b>`)
 * - Factory & user splits (`split:<id>`, `split_user:<id>`, `split:custom`)
 * - Custom saved patches (`custom:<id>`, `custom:unsaved_stack`)
 * - Legacy unprefixed IDs & optional patchName fallback matching
 */

import { COMBI_PRESETS, HD_SOUNDBANKS } from "../audio/multi-layer-engine.js";
import { getTritonProgramById } from "../triton/combi-timbres.js";
import { TRITON_BANKS } from "../triton/triton-soundbanks.js";
import { splitPresetStore } from "../storage/split-preset-store.js";
import { getComponent } from "../components/component-registry.js";

/**
 * Collects mounted + persisted favorite program IDs safely.
 * @returns {Set<string>}
 */
function getPersistedFavoriteIds() {
  const favs = new Set();
  const tritonConsole = getComponent("tritonConsole");
  if (tritonConsole?.favoriteIds) {
    for (const id of tritonConsole.favoriteIds) {
      if (id) favs.add(String(id));
    }
  }
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem("soundgig_favorite_programs_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (id) favs.add(String(id));
          }
        }
      }
    }
  } catch {}
  return favs;
}

/**
 * @param {string} rawId
 * @param {Array<{ id?: string, name?: string }>} [savedPatches]
 * @returns {boolean}
 */
function hasSoundOrTriton(rawId, savedPatches = []) {
  if (!rawId) return false;
  if (HD_SOUNDBANKS?.[rawId]) return true;
  if (getTritonProgramById(rawId)) return true;
  if (COMBI_PRESETS?.[rawId]) return true;

  for (const bank of Object.values(TRITON_BANKS || {})) {
    if (
      Array.isArray(bank?.programs) &&
      bank.programs.some(
        (p) => p?.id === rawId || p?.inst === rawId || p?.pcmKey === rawId,
      )
    ) {
      return true;
    }
  }

  const tritonConsole = getComponent("tritonConsole");
  if (
    tritonConsole?._findMyUserProgramById?.(rawId) ||
    tritonConsole?._findMyUserProgramById?.(`user_bank:${rawId}`) ||
    tritonConsole?._findMyUserProgramById?.(`user_stage:${rawId}`) ||
    tritonConsole?._findMyUserProgramById?.(`user_split:${rawId}`)
  ) {
    return true;
  }

  const myUserPrograms = tritonConsole?.getMyUserPrograms?.();
  if (
    Array.isArray(myUserPrograms) &&
    myUserPrograms.some(
      (p) => p?.id === rawId || p?.inst === rawId || p?._payload?.id === rawId,
    )
  ) {
    return true;
  }

  const allPrograms = tritonConsole?.allPrograms;
  if (Array.isArray(allPrograms) && allPrograms.some((p) => p?.id === rawId)) {
    return true;
  }

  if (
    Array.isArray(savedPatches) &&
    savedPatches.some((p) => p?.id === rawId || `custom:${p?.id}` === rawId)
  ) {
    return true;
  }

  if (
    splitPresetStore
      .getAll()
      .some((p) => p?.id === rawId || `split_user:${p?.id}` === rawId)
  ) {
    return true;
  }

  const favs = getPersistedFavoriteIds();
  if (
    favs.has(rawId) ||
    favs.has(`user_bank:${rawId}`) ||
    favs.has(`user_stage:${rawId}`) ||
    favs.has(`user_split:${rawId}`) ||
    favs.has(`triton:${rawId}`) ||
    favs.has(`custom:${rawId}`)
  ) {
    return true;
  }

  return false;
}

/**
 * Checks whether a saved patchName matches a live patch in saved patches, My User, or Triton banks.
 * @param {string} patchName
 * @param {Array<{ name?: string }>} [savedPatches]
 * @returns {boolean}
 */
function hasMatchingPatchName(patchName, savedPatches = []) {
  const needle = String(patchName || "").trim().toLowerCase();
  if (!needle) return false;

  if (
    Array.isArray(savedPatches) &&
    savedPatches.some(
      (p) => String(p?.name || "").trim().toLowerCase() === needle,
    )
  ) {
    return true;
  }

  const myUserPrograms = getComponent("tritonConsole")?.getMyUserPrograms?.();
  if (
    Array.isArray(myUserPrograms) &&
    myUserPrograms.some(
      (p) => String(p?.name || "").trim().toLowerCase() === needle,
    )
  ) {
    return true;
  }

  for (const bank of Object.values(TRITON_BANKS || {})) {
    if (
      Array.isArray(bank?.programs) &&
      bank.programs.some(
        (p) => String(p?.name || "").trim().toLowerCase() === needle,
      )
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether a saved Setlist `patchId` resolves to a live patch/program.
 * @param {string | null | undefined} patchId
 * @param {{ groups?: Array<{ items?: Array<{ id?: string }> }>, savedPatches?: Array<{ id?: string, name?: string }>, patchName?: string }} [opts]
 * @returns {boolean}
 */
export function isPatchAssetAvailable(patchId, opts = {}) {
  const id = String(patchId || "").trim();
  if (!id) return true;

  const groups = Array.isArray(opts.groups) ? opts.groups : [];
  const savedPatches = Array.isArray(opts.savedPatches) ? opts.savedPatches : [];

  const foundInGroups = groups.some((group) =>
    Array.isArray(group?.items)
      ? group.items.some((item) => item?.id === id)
      : false,
  );
  if (foundInGroups) return true;

  if (id === "split:custom" || id === "custom:unsaved_stack") return true;

  if (id.startsWith("user_stage:") || id.startsWith("user_split:") || id.startsWith("user_bank:")) {
    const colon = id.indexOf(":");
    if (hasSoundOrTriton(id, savedPatches) || hasSoundOrTriton(id.slice(colon + 1), savedPatches)) {
      return true;
    }
  } else if (id.startsWith("triton:")) {
    if (hasSoundOrTriton(id.slice(7), savedPatches)) return true;
  } else if (id.startsWith("va:")) {
    if (hasSoundOrTriton(id.slice(3), savedPatches)) return true;
  } else if (id.startsWith("combi:")) {
    if (COMBI_PRESETS?.[id.slice(6)]) return true;
  } else if (id.startsWith("inst:")) {
    if (hasSoundOrTriton(id.slice(5), savedPatches)) return true;
  } else if (id.startsWith("dual:")) {
    const parts = id
      .slice(5)
      .split("+")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => hasSoundOrTriton(p, savedPatches))) {
      return true;
    }
  } else if (id.startsWith("split_user:")) {
    if (splitPresetStore.getAll().some((p) => `split_user:${p.id}` === id)) {
      return true;
    }
  } else if (id.startsWith("split:")) {
    const factory = splitPresetStore.getFactoryPresets?.() || [];
    if (factory.some((p) => `split:${p.id}` === id)) return true;
  } else if (id.startsWith("custom:")) {
    const raw = id.slice(7);
    if (
      savedPatches.some((p) => p?.id === raw || p?.id === id) ||
      hasSoundOrTriton(id, savedPatches) ||
      hasSoundOrTriton(raw, savedPatches)
    ) {
      return true;
    }
  } else if (hasSoundOrTriton(id, savedPatches)) {
    return true;
  }

  if (opts.patchName && hasMatchingPatchName(opts.patchName, savedPatches)) {
    return true;
  }

  return false;
}

/**
 * Computes deduplicated missing patch & backing-track references for a list of Setlist songs.
 * @param {Array<{ patchId?: string, patchName?: string, backingTrackId?: string, backingTrackName?: string }>} songs
 * @param {{ groups?: Array<{ items?: Array<{ id?: string }> }>, savedPatches?: Array<{ id?: string, name?: string }>, playlist?: Array<{ id?: string }> }} [opts]
 * @returns {Array<{ type: "patch" | "track", id: string, label: string }>}
 */
export function resolveMissingSetlistAssets(songs, opts = {}) {
  const list = Array.isArray(songs) ? songs : [];
  const playlist = Array.isArray(opts.playlist) ? opts.playlist : [];
  const seen = new Set();
  const missing = [];

  for (const song of list) {
    if (!song) continue;
    if (
      song.patchId &&
      !isPatchAssetAvailable(song.patchId, {
        ...opts,
        patchName: song.patchName,
      })
    ) {
      const key = `patch:${song.patchId}`;
      if (!seen.has(key)) {
        seen.add(key);
        missing.push({
          type: /** @type {"patch"} */ ("patch"),
          id: song.patchId,
          label: song.patchName || song.patchId,
        });
      }
    }
    if (
      song.backingTrackId &&
      !playlist.some((track) => track?.id === song.backingTrackId)
    ) {
      const key = `track:${song.backingTrackId}`;
      if (!seen.has(key)) {
        seen.add(key);
        missing.push({
          type: /** @type {"track"} */ ("track"),
          id: song.backingTrackId,
          label: song.backingTrackName || song.backingTrackId,
        });
      }
    }
  }
  return missing;
}

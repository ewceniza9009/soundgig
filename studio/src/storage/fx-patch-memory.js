// @ts-check
/** Per-patch FX snapshots and explicitly saved history. */

import {
  applyFxSnapshot,
  bypassFxForPatch,
  captureFxSnapshot,
  normalizeFxSnapshot,
} from "../audio/fx-rack-snapshot.js";

/**
 * @typedef {import("../audio/fx-rack-snapshot.js").FxSnapshot} FxSnapshot
 * @typedef {{
 *   customPatchId?: string | null,
 *   isSplitMode?: boolean,
 *   splitPresetId?: string | null,
 *   splitLowerInst?: string | null,
 *   splitUpperInst?: string | null,
 *   splitLabel?: string | null,
 *   tritonProgram?: { id?: string, name?: string } | null,
 *   isTritonVaMode?: boolean,
 *   activeTritonVaProg?: { id?: string, name?: string } | null,
 *   isCombiMode?: boolean,
 *   activeCombi?: { id?: string, name?: string } | null,
 *   isDualLayerActive?: boolean,
 *   dualLayerKey?: string | null,
 *   dualLayerLabel?: string | null,
 *   synthPatchId?: string | null,
 *   activeSingleInst?: string | null
 * }} FxPatchIdentityState
 * @typedef {{
 *   id: string,
 *   label: string,
 *   createdAt: number,
 *   snapshot: FxSnapshot,
 *   retained: boolean
 * }} FxHistoryEntry
 * @typedef {{
 *   label: string,
 *   updatedAt: number,
 *   history: FxHistoryEntry[],
 *   workingSnapshot?: FxSnapshot | null,
 *   selectedEntryId?: string | null
 * }} FxPatchRecord
 * @typedef {{
 *   version: number,
 *   patches: Record<string, FxPatchRecord>
 * }} FxPatchMemoryData
 * @typedef {{
 *   getItem(key: string): string | null,
 *   setItem(key: string, value: string): void
 * }} StorageLike
 */

export const FX_PATCH_MEMORY_KEY = "soundgig_patch_fx_memories_v1";
const FX_PATCH_MEMORY_VERSION = 1;
const MAX_PATCHES = 50;
const FX_HISTORY_VERSION = 2;
const MAX_UNRETAINED_HISTORY = 20;
let historyIdSequence = 0;

export class FxPatchMemoryStorageError extends Error {
  /**
   * @param {string} message
   * @param {unknown} [cause]
   */
  constructor(message, cause) {
    super(message);
    this.name = "FxPatchMemoryStorageError";
    this.cause = cause;
  }
}

/**
 * @param {number} now
 * @returns {string}
 */
function createHistoryId(now) {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  historyIdSequence += 1;
  return `fx-${Number(now).toString(36)}-${historyIdSequence.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** @returns {StorageLike | null} */
function defaultStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (e) {
    return null;
  }
}

/**
 * Resolve a stable, user-facing identity for FX memory.
 * @param {FxPatchIdentityState} [state]
 * @returns {string}
 */
export function resolveFxPatchKey(state = {}) {
  if (state.customPatchId) return `custom:${state.customPatchId}`;

  if (state.isSplitMode) {
    if (state.splitPresetId) return `split:${state.splitPresetId}`;
    const lower = state.splitLowerInst || "current_stack";
    const upper = state.splitUpperInst || "current_stack";
    return `split:${lower}+${upper}`;
  }

  const prog = state.tritonProgram;
  if (prog?.id) return `triton:${prog.id}`;

  if (state.isTritonVaMode && state.activeTritonVaProg?.id) {
    return `va:${state.activeTritonVaProg.id}`;
  }

  if (state.isCombiMode && state.activeCombi?.id) {
    return `combi:${state.activeCombi.id}`;
  }

  if (state.isDualLayerActive && state.dualLayerKey) {
    return `dual:${state.dualLayerKey}`;
  }

  if (state.synthPatchId) return `synth:${state.synthPatchId}`;
  if (state.activeSingleInst) return `inst:${state.activeSingleInst}`;
  return "default";
}

/**
 * Human-readable label for the current FX memory chip.
 * @param {FxPatchIdentityState} [state]
 * @returns {string}
 */
export function describeFxPatchIdentity(state = {}) {
  if (state.isSplitMode) {
    if (state.splitLabel) return state.splitLabel;
    return `Split: ${state.splitLowerInst || "Lower"} / ${state.splitUpperInst || "Upper"}`;
  }
  const prog = state.tritonProgram;
  if (prog?.name) return prog.name;
  if (state.isTritonVaMode && state.activeTritonVaProg?.name) {
    return state.activeTritonVaProg.name;
  }
  if (state.isCombiMode && state.activeCombi?.name) return state.activeCombi.name;
  if (state.isDualLayerActive) {
    return state.dualLayerLabel || `Dual: ${state.dualLayerKey || "Layer"}`;
  }
  if (state.activeSingleInst) return state.activeSingleInst;
  return resolveFxPatchKey(state);
}

export class FxPatchMemoryStore {
  /** @param {StorageLike | null} [storage] */
  constructor(storage = defaultStorage()) {
    /** @type {StorageLike | null} */
    this.storage = storage;
    /** @type {unknown} */
    this._readError = null;
    /** @type {FxPatchMemoryData} */
    this._data = this._read();
  }

  /** Reload persisted patch FX memory from storage in place (used by live Global Undo/Redo). */
  reload() {
    this._readError = null;
    this._data = this._read();
    return this._data;
  }

  /** @returns {FxPatchMemoryData} */
  _emptyData() {
    return { version: FX_HISTORY_VERSION, patches: {} };
  }

  /** @returns {FxPatchMemoryData} */
  _read() {
    let raw = null;
    try {
      raw = this.storage?.getItem(FX_PATCH_MEMORY_KEY) || null;
    } catch (e) {
      this._readError = e;
      return this._emptyData();
    }
    if (!raw) return this._emptyData();

    try {
      const parsed = JSON.parse(raw);
      if (!parsed || ![FX_PATCH_MEMORY_VERSION, FX_HISTORY_VERSION].includes(parsed.version)) {
        return this._emptyData();
      }
      if (!parsed.patches || typeof parsed.patches !== "object" || Array.isArray(parsed.patches)) {
        return this._emptyData();
      }

      /** @type {Record<string, FxPatchRecord>} */
      const patches = {};
      for (const [key, entry] of Object.entries(parsed.patches)) {
        if (typeof key !== "string" || !entry || typeof entry !== "object") continue;
        const label = typeof entry.label === "string" ? entry.label.slice(0, 120) : key;
        const updatedAt = Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;

        if (parsed.version === FX_PATCH_MEMORY_VERSION) {
          const snapshot = normalizeFxSnapshot(entry.snapshot);
          if (!snapshot) continue;
          patches[key] = {
            label,
            updatedAt,
            history: [{
              id: `legacy-${updatedAt}`,
              label,
              createdAt: updatedAt,
              snapshot,
              retained: false,
            }],
          };
          continue;
        }

        const rawHistory = Array.isArray(entry.history) ? entry.history : [];
        const history = rawHistory
          .filter((item) => item && typeof item === "object" && typeof item.id === "string")
          .map((item) => ({
            id: item.id.slice(0, 120),
            label: typeof item.label === "string" ? item.label.slice(0, 120) : label,
            createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
            snapshot: normalizeFxSnapshot(item.snapshot),
            retained: item.retained === true,
          }))
          .filter((item) => item.snapshot)
          .sort((a, b) => b.createdAt - a.createdAt);
        const workingSnapshot = normalizeFxSnapshot(entry.workingSnapshot);
        const selectedEntryId =
          typeof entry.selectedEntryId === "string" &&
          history.some((item) => item.id === entry.selectedEntryId)
            ? entry.selectedEntryId
            : null;
        if (history.length === 0 && !workingSnapshot) continue;
        if (history.length > 0) this._pruneHistoryEntries(history);
        patches[key] = {
          label: history[0]?.label || label,
          updatedAt: Number.isFinite(updatedAt) ? updatedAt : (history[0]?.createdAt || workingSnapshot?.capturedAt || 0),
          history,
          workingSnapshot,
          selectedEntryId,
        };
      }
      return { version: FX_HISTORY_VERSION, patches };
    } catch (e) {
      return this._emptyData();
    }
  }

  /** @returns {FxPatchMemoryData} */
  _cloneData() {
    return JSON.parse(JSON.stringify(this._data));
  }

  /** @param {FxPatchMemoryData} nextData */
  _persist(nextData) {
    try {
      if (this._readError) {
        throw new Error("Existing FX history could not be read.");
      }
      if (!this.storage || typeof this.storage.setItem !== "function") {
        throw new Error("Browser storage is unavailable.");
      }
      this.storage.setItem(FX_PATCH_MEMORY_KEY, JSON.stringify(nextData));
    } catch (e) {
      throw new FxPatchMemoryStorageError(
        this._readError
          ? "Could not read existing FX history. No changes were saved."
          : "Could not save FX history. Browser storage may be full or unavailable.",
        this._readError || e,
      );
    }
    this._data = nextData;
  }

  /** @param {FxHistoryEntry[]} history */
  _pruneHistoryEntries(history) {
    while (history.filter((entry) => !entry.retained).length > MAX_UNRETAINED_HISTORY) {
      let oldestIndex = -1;
      for (let i = 0; i < history.length; i += 1) {
        if (history[i].retained) continue;
        if (
          oldestIndex < 0 ||
          history[i].createdAt < history[oldestIndex].createdAt
        ) {
          oldestIndex = i;
        }
      }
      if (oldestIndex < 0) break;
      history.splice(oldestIndex, 1);
    }
  }

  /**
   * @param {FxPatchMemoryData} data
   * @param {string} protectedKey
   */
  _prunePatches(data, protectedKey) {
    while (Object.keys(data.patches).length > MAX_PATCHES) {
      const candidates = Object.entries(data.patches)
        .filter(([key, patch]) =>
          key !== protectedKey && !patch.history.some((entry) => entry.retained),
        )
        .sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0));
      if (candidates.length === 0) {
        throw new FxPatchMemoryStorageError(
          "FX history is full. Unkeep or delete a saved version before saving another patch.",
        );
      }
      delete data.patches[candidates[0][0]];
    }
  }

  /**
   * @param {string} key
   * @returns {boolean}
   */
  has(key) {
    return this.history(key).length > 0;
  }

  /**
   * @param {string} key
   * @returns {FxSnapshot | null}
   */
  getWorkingSnapshot(key) {
    const raw = key ? this._data.patches[key]?.workingSnapshot : null;
    return raw ? normalizeFxSnapshot(raw) : null;
  }

  /**
   * @param {string} key
   * @returns {string | null}
   */
  getSelectedEntryId(key) {
    const patch = key ? this._data.patches[key] : null;
    if (!patch || typeof patch.selectedEntryId !== "string") return null;
    return patch.history.some((item) => item.id === patch.selectedEntryId)
      ? patch.selectedEntryId
      : null;
  }

  /**
   * @param {string} key
   * @returns {boolean}
   */
  hasSavedOrWorking(key) {
    return this.has(key) || this.getWorkingSnapshot(key) !== null;
  }

  /**
   * Persist live working FX snapshot and/or selected history entry ID without mutating saved history.
   * @param {string} key
   * @param {string} label
   * @param {{ workingSnapshot?: any, selectedEntryId?: string | null }} state
   * @param {number} [now]
   * @returns {boolean}
   */
  setWorkingState(key, label, state = {}, now = Date.now()) {
    if (!key) return false;
    const savedAt = Number.isFinite(now) ? now : 0;
    const cleanLabel = typeof label === "string" && label.trim()
      ? label.trim().slice(0, 120)
      : key;
    const nextData = this._cloneData();
    const existing = nextData.patches[key];
    const hasWorkingProp = Object.prototype.hasOwnProperty.call(state, "workingSnapshot");
    const hasSelectedProp = Object.prototype.hasOwnProperty.call(state, "selectedEntryId");
    const workingSnapshot = hasWorkingProp
      ? (state.workingSnapshot ? normalizeFxSnapshot(state.workingSnapshot) : null)
      : (existing?.workingSnapshot ? normalizeFxSnapshot(existing.workingSnapshot) : null);
    const history = existing?.history || [];
    const rawSelectedId = hasSelectedProp ? state.selectedEntryId : existing?.selectedEntryId;
    const selectedEntryId =
      typeof rawSelectedId === "string" && history.some((item) => item.id === rawSelectedId)
        ? rawSelectedId
        : null;

    if (history.length === 0 && !workingSnapshot) {
      if (!existing) return false;
      delete nextData.patches[key];
      this._persist(nextData);
      return true;
    }

    nextData.patches[key] = {
      label: existing?.label || cleanLabel,
      updatedAt: savedAt,
      history,
      workingSnapshot,
      selectedEntryId,
    };
    this._prunePatches(nextData, key);
    this._persist(nextData);
    return true;
  }

  /**
   * Clear live working FX override and selected entry ID while keeping saved history intact.
   * @param {string} key
   * @returns {boolean}
   */
  clearWorkingSnapshot(key) {
    const existing = key ? this._data.patches[key] : null;
    if (!existing) return false;
    if (!existing.workingSnapshot && !existing.selectedEntryId) return false;
    const nextData = this._cloneData();
    const patch = nextData.patches[key];
    if (patch.history.length === 0) {
      delete nextData.patches[key];
    } else {
      patch.workingSnapshot = null;
      patch.selectedEntryId = null;
    }
    this._persist(nextData);
    return true;
  }

  /**
   * @param {string} key
   * @returns {FxSnapshot | null}
   */
  load(key) {
    return this.history(key)[0]?.snapshot || null;
  }

  /**
   * @param {string} key
   * @returns {FxHistoryEntry[]}
   */
  history(key) {
    const history = key ? this._data.patches[key]?.history : null;
    return Array.isArray(history)
      ? history
          .map((entry) => ({
            ...entry,
            snapshot: normalizeFxSnapshot(entry.snapshot),
          }))
          .filter((entry) => entry.snapshot !== null)
      : [];
  }

  /**
   * @param {string} key
   * @param {string} label
   * @param {any} snapshot
   * @param {number} [now]
   * @returns {boolean}
   */
  save(key, label, snapshot, now = Date.now()) {
    if (!key || !snapshot) return false;
    const clean = normalizeFxSnapshot(snapshot);
    if (!clean) return false;
    const savedAt = Number.isFinite(now) ? now : 0;
    const cleanLabel = typeof label === "string" && label.trim()
      ? label.trim().slice(0, 120)
      : key;
    const nextData = this._cloneData();
    const patch = nextData.patches[key] || { label: cleanLabel, updatedAt: 0, history: [] };
    const savedId = createHistoryId(savedAt);
    patch.history.push({
      id: savedId,
      label: cleanLabel,
      createdAt: savedAt,
      snapshot: clean,
      retained: false,
    });
    patch.history.sort((a, b) => b.createdAt - a.createdAt);
    this._pruneHistoryEntries(patch.history);
    patch.label = cleanLabel;
    patch.updatedAt = savedAt;
    patch.workingSnapshot = null;
    patch.selectedEntryId = savedId;
    nextData.patches[key] = patch;
    this._prunePatches(nextData, key);
    this._persist(nextData);
    return true;
  }

  /**
   * Update an existing saved entry's FX snapshot in place (scoped strictly to key).
   * @param {string} key
   * @param {string} id
   * @param {any} snapshot
   * @param {number} [now]
   * @returns {boolean}
   */
  updateHistory(key, id, snapshot, now = Date.now()) {
    const current = key ? this._data.patches[key] : null;
    if (!current || !id || !snapshot) return false;
    const clean = normalizeFxSnapshot(snapshot);
    if (!clean) return false;
    const savedAt = Number.isFinite(now) ? now : 0;
    const nextData = this._cloneData();
    const patch = nextData.patches[key];
    const entry = patch.history.find((item) => item.id === id);
    if (!entry) return false;
    entry.snapshot = clean;
    entry.createdAt = savedAt;
    patch.history.sort((a, b) => b.createdAt - a.createdAt);
    patch.label = patch.history[0].label;
    patch.updatedAt = patch.history[0].createdAt;
    patch.workingSnapshot = null;
    patch.selectedEntryId = id;
    this._persist(nextData);
    return true;
  }

  /**
   * Rename an existing saved entry (scoped strictly to key).
   * @param {string} key
   * @param {string} id
   * @param {string} nextLabel
   * @returns {boolean}
   */
  renameHistory(key, id, nextLabel) {
    const current = key ? this._data.patches[key] : null;
    if (!current || !id || typeof nextLabel !== "string") return false;
    const cleanLabel = nextLabel.trim().slice(0, 120);
    if (!cleanLabel) return false;
    const nextData = this._cloneData();
    const patch = nextData.patches[key];
    const entry = patch.history.find((item) => item.id === id);
    if (!entry || entry.label === cleanLabel) return false;
    entry.label = cleanLabel;
    if (patch.history[0]?.id === id) {
      patch.label = cleanLabel;
    }
    this._persist(nextData);
    return true;
  }

  /**
   * @param {string} key
   * @param {string} id
   * @param {boolean} retained
   * @returns {boolean}
   */
  setRetained(key, id, retained) {
    const current = key ? this._data.patches[key] : null;
    if (!current) return false;
    const nextData = this._cloneData();
    const entry = nextData.patches[key].history.find((item) => item.id === id);
    if (!entry || entry.retained === !!retained) return false;
    entry.retained = !!retained;
    this._pruneHistoryEntries(nextData.patches[key].history);
    this._persist(nextData);
    return true;
  }

  /**
   * @param {string} key
   * @param {string} id
   * @returns {boolean}
   */
  deleteHistory(key, id) {
    const current = key ? this._data.patches[key] : null;
    if (!current) return false;
    const nextData = this._cloneData();
    const patch = nextData.patches[key];
    const remaining = patch.history.filter((item) => item.id !== id);
    if (remaining.length === patch.history.length) return false;
    if (remaining.length === 0 && !patch.workingSnapshot) {
      delete nextData.patches[key];
    } else {
      patch.history = remaining;
      patch.label = remaining[0]?.label || patch.label;
      patch.updatedAt = remaining[0]?.createdAt || patch.updatedAt;
      if (patch.selectedEntryId === id) {
        patch.selectedEntryId = null;
      }
    }
    this._persist(nextData);
    return true;
  }

  /**
   * @param {string} key
   * @returns {boolean}
   */
  clear(key) {
    if (!key || !this._data.patches[key]) return false;
    const nextData = this._cloneData();
    delete nextData.patches[key];
    this._persist(nextData);
    return true;
  }
}

/** Thin controller used by the FX rack UI. */
export class FxPatchMemoryController {
  /**
   * @param {{
   *   fxRack: Record<string, any> | null | undefined,
   *   store?: FxPatchMemoryStore,
   *   getIdentity?: () => FxPatchIdentityState,
   *   getFallbackKeys?: (primaryKey: string) => string[],
   *   now?: () => number
   * }} options
   */
  constructor({
    fxRack,
    store = new FxPatchMemoryStore(),
    getIdentity = () => ({}),
    getFallbackKeys = () => [],
    now = Date.now,
  }) {
    this.fxRack = fxRack;
    this.store = store;
    this.getIdentity = getIdentity;
    this.getFallbackKeys = getFallbackKeys;
    this.now = now;
    this.enabled = true;
    /** @type {FxSnapshot | null} */
    this._preOffSnapshot = null;
    /** @type {string | null} */
    this._lastPatchKey = null;
    /** @type {string | null} */
    this.activeEntryId = null;
    /** @type {boolean} */
    this.dirty = false;
    /** @type {boolean} */
    this._suppressNextPresetRecall = false;
    /** @type {(() => void) | null} */
    this._onCancelPendingLiveEdit = null;
  }

  get key() {
    return resolveFxPatchKey(this.getIdentity());
  }

  get label() {
    return describeFxPatchIdentity(this.getIdentity());
  }

  get activeEntry() {
    if (!this.activeEntryId) return null;
    return this.history.find((entry) => entry.id === this.activeEntryId) || null;
  }

  get chipText() {
    if (!this.enabled) return "PATCH FX: OFF";
    if (this.dirty && this.activeEntry) return "PATCH FX: MODIFIED";
    if (this.store.has(this.key)) return "PATCH FX: SAVED";
    if (this.store.getWorkingSnapshot(this.key)) return "PATCH FX: CUSTOM";
    return "PATCH FX: FACTORY";
  }

  get history() {
    return this.store.history(this.key);
  }

  /**
   * Mark live rack settings as edited since the last load/save.
   */
  markModified() {
    this.dirty = true;
  }

  /**
   * Persist the live working FX knobs/toggles for the current patch so switching
   * patches on MAIN or restarting the app never loses tweaks. Safe on storage failure.
   * @param {string | null} [expectedKey]
   * @returns {boolean}
   */
  persistLiveEdit(expectedKey = null) {
    const currentKey = this.key;
    if (expectedKey && expectedKey !== currentKey) return false;
    if (!this.fxRack) return false;
    this._lastPatchKey = currentKey;
    const now = this.now();
    const snapshot = this.enabled
      ? captureFxSnapshot(this.fxRack, now)
      : this._preOffSnapshot || captureFxSnapshot(this.fxRack, now);
    if (!snapshot) return false;
    try {
      return this.store.setWorkingState(
        currentKey,
        this.label,
        {
          workingSnapshot: snapshot,
          selectedEntryId: this.activeEntryId,
        },
        now,
      );
    } catch (_e) {
      return false;
    }
  }

  /**
   * @param {string} primaryKey
   * @returns {string | null}
   */
  _findExistingKey(primaryKey) {
    if (this.store.hasSavedOrWorking(primaryKey)) return primaryKey;
    const fallbacks =
      typeof this.getFallbackKeys === "function"
        ? this.getFallbackKeys(primaryKey)
        : [];
    if (Array.isArray(fallbacks)) {
      for (const candidate of fallbacks) {
        if (candidate && candidate !== primaryKey && this.store.hasSavedOrWorking(candidate)) {
          return candidate;
        }
      }
    }
    return null;
  }

  /**
   * Synchronize controller state whenever the active patch changes (or on boot).
   * Resets stale OFF/pre-off/active-entry state from the previous patch and
   * automatically recalls the working FX or selected/latest saved FX setting
   * for the newly selected patch if one exists.
   *
   * @param {{ autoRecall?: boolean, forceRecall?: boolean }} [options]
   * @returns {{ changed: boolean, recalled: boolean, key: string }}
   */
  syncForCurrentPatch(options = {}) {
    const currentKey = this.key;
    if (this._suppressNextPresetRecall) {
      return { changed: false, recalled: false, key: currentKey };
    }
    if (currentKey === this._lastPatchKey) {
      if (!options.forceRecall) {
        return { changed: false, recalled: false, key: currentKey };
      }
      this.enabled = true;
      this._preOffSnapshot = null;
      this.activeEntryId = null;
      this.dirty = false;
      if (options.autoRecall !== false && this._findExistingKey(currentKey)) {
        const recalled = this.recall({ preferWorking: true });
        return { changed: false, recalled, key: currentKey };
      }
      return { changed: false, recalled: false, key: currentKey };
    }
    this._lastPatchKey = currentKey;
    this.enabled = true;
    this._preOffSnapshot = null;
    this.activeEntryId = null;
    this.dirty = false;
    if (options.autoRecall !== false && this._findExistingKey(currentKey)) {
      const recalled = this.recall({ preferWorking: true });
      return { changed: true, recalled, key: currentKey };
    }
    return { changed: true, recalled: false, key: currentKey };
  }

  save(label = this.label, expectedKey = null) {
    const currentKey = this.key;
    if (expectedKey && expectedKey !== currentKey) return false;
    this._onCancelPendingLiveEdit?.();
    this._lastPatchKey = currentKey;
    const now = this.now();
    const snapshot = this.enabled
      ? captureFxSnapshot(this.fxRack, now)
      : this._preOffSnapshot || captureFxSnapshot(this.fxRack, now);
    const saved = this.store.save(currentKey, label, snapshot, now);
    if (saved) {
      this.activeEntryId = this.history[0]?.id || null;
      this.dirty = false;
    }
    return saved;
  }

  updateHistory(id, expectedKey = null) {
    const currentKey = this.key;
    if (expectedKey && expectedKey !== currentKey) return false;
    this._onCancelPendingLiveEdit?.();
    this._lastPatchKey = currentKey;
    const now = this.now();
    const snapshot = this.enabled
      ? captureFxSnapshot(this.fxRack, now)
      : this._preOffSnapshot || captureFxSnapshot(this.fxRack, now);
    const updated = this.store.updateHistory(currentKey, id, snapshot, now);
    if (updated) {
      this.activeEntryId = id;
      this.dirty = false;
    }
    return updated;
  }

  renameHistory(id, nextLabel, expectedKey = null) {
    const currentKey = this.key;
    if (expectedKey && expectedKey !== currentKey) return false;
    return this.store.renameHistory(currentKey, id, nextLabel);
  }

  /**
   * @param {{ preferWorking?: boolean }} [options]
   * @returns {boolean}
   */
  recall(options = {}) {
    const currentKey = this.key;
    this._onCancelPendingLiveEdit?.();
    const sourceKey = this._findExistingKey(currentKey) || currentKey;
    const isFallback = sourceKey !== currentKey;
    const preferWorking = options.preferWorking === true;
    this._lastPatchKey = currentKey;

    if (preferWorking) {
      const working = this.store.getWorkingSnapshot(sourceKey);
      if (working) {
        applyFxSnapshot(this.fxRack, working);
        const selectedId = this.store.getSelectedEntryId(sourceKey);
        const entries = this.store.history(sourceKey);
        const validSelected =
          !isFallback && selectedId && entries.some((entry) => entry.id === selectedId)
            ? selectedId
            : null;
        this.enabled = true;
        this._preOffSnapshot = null;
        this.activeEntryId = validSelected;
        this.dirty = Boolean(validSelected);
        return true;
      }
    }

    const entries = this.store.history(sourceKey);
    const selectedId = this.store.getSelectedEntryId(sourceKey);
    const chosen =
      (preferWorking && selectedId
        ? entries.find((item) => item.id === selectedId)
        : null) || entries[0];
    if (!chosen?.snapshot) return false;
    applyFxSnapshot(this.fxRack, chosen.snapshot);
    this.enabled = true;
    this._preOffSnapshot = null;
    this.activeEntryId = isFallback ? null : chosen.id;
    this.dirty = false;
    if (!preferWorking && !isFallback) {
      try {
        this.store.setWorkingState(
          currentKey,
          this.label,
          { workingSnapshot: null, selectedEntryId: chosen.id },
          this.now(),
        );
      } catch (_e) {}
    }
    return true;
  }

  restoreHistory(id) {
    const currentKey = this.key;
    this._onCancelPendingLiveEdit?.();
    this._lastPatchKey = currentKey;
    const entry = this.store.history(currentKey).find((item) => item.id === id);
    if (!entry?.snapshot) return false;
    applyFxSnapshot(this.fxRack, entry.snapshot);
    this.enabled = true;
    this._preOffSnapshot = null;
    this.activeEntryId = entry.id;
    this.dirty = false;
    try {
      this.store.setWorkingState(
        currentKey,
        this.label,
        { workingSnapshot: null, selectedEntryId: entry.id },
        this.now(),
      );
    } catch (_e) {}
    return true;
  }

  setHistoryRetained(id, retained, expectedKey = null) {
    const currentKey = this.key;
    if (expectedKey && expectedKey !== currentKey) return false;
    return this.store.setRetained(currentKey, id, retained);
  }

  deleteHistory(id, expectedKey = null) {
    const currentKey = this.key;
    if (expectedKey && expectedKey !== currentKey) return false;
    const deleted = this.store.deleteHistory(currentKey, id);
    if (deleted && this.activeEntryId === id) {
      this.activeEntryId = null;
      this.dirty = false;
    }
    return deleted;
  }

  reset() {
    this._onCancelPendingLiveEdit?.();
    try {
      this.store.clearWorkingSnapshot(this.key);
    } catch (_e) {}
    this._suppressNextPresetRecall = true;
    try {
      if (typeof this.fxRack?.beginProgramFxUpdate === "function") {
        this.fxRack.beginProgramFxUpdate();
        this.fxRack.endProgramFxUpdate();
      } else {
        this.fxRack?.resetAllEffects?.();
      }
    } finally {
      this._suppressNextPresetRecall = false;
    }
    this.enabled = true;
    this._preOffSnapshot = null;
    this.activeEntryId = null;
    this.dirty = false;
    return true;
  }

  setEnabled(enabled) {
    if (this.enabled === !!enabled) return this.enabled;

    if (!enabled) {
      this._preOffSnapshot = captureFxSnapshot(this.fxRack, this.now());
      bypassFxForPatch(this.fxRack);
    } else {
      const snapshot = this._preOffSnapshot || this.store.load(this.key);
      if (snapshot) applyFxSnapshot(this.fxRack, snapshot);
      else this.reset();
      this._preOffSnapshot = null;
    }

    this.enabled = !!enabled;
    return this.enabled;
  }
}

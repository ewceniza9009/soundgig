/**
 * Per-patch FX memory — deliberately small for PR #20.
 *
 * Stores one saved snapshot per user-facing patch/program. Richer organization
 * is intentionally deferred to a later PR.
 */

import {
  applyFxSnapshot,
  bypassFxForPatch,
  captureFxSnapshot,
  normalizeFxSnapshot,
} from "../audio/fx-rack-snapshot.js";

export const FX_PATCH_MEMORY_KEY = "soundgig_patch_fx_memories_v1";
const FX_PATCH_MEMORY_VERSION = 1;
const MAX_PATCHES = 50;

function defaultStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (e) {
    return null;
  }
}

/** Resolve a stable, user-facing identity for FX memory. */
export function resolveFxPatchKey(state = {}) {
  if (state.customPatchId) return `custom:${state.customPatchId}`;

  const prog = state.tritonProgram;
  if (prog?.id) return `triton:${prog.id}`;

  if (state.isTritonVaMode && state.activeTritonVaProg?.id) {
    return `va:${state.activeTritonVaProg.id}`;
  }

  if (state.isCombiMode && state.activeCombi?.id) {
    return `combi:${state.activeCombi.id}`;
  }

  if (state.synthPatchId) return `synth:${state.synthPatchId}`;
  if (state.activeSingleInst) return `inst:${state.activeSingleInst}`;
  return "default";
}

/** Human-readable label for the current FX memory chip. */
export function describeFxPatchIdentity(state = {}) {
  const prog = state.tritonProgram;
  if (prog?.name) return prog.name;
  if (state.isTritonVaMode && state.activeTritonVaProg?.name) {
    return state.activeTritonVaProg.name;
  }
  if (state.isCombiMode && state.activeCombi?.name) return state.activeCombi.name;
  if (state.activeSingleInst) return state.activeSingleInst;
  return resolveFxPatchKey(state);
}

export class FxPatchMemoryStore {
  constructor(storage = defaultStorage()) {
    this.storage = storage;
    this._data = this._read();
  }

  _emptyData() {
    return { version: FX_PATCH_MEMORY_VERSION, patches: {} };
  }

  _read() {
    let raw = null;
    try {
      raw = this.storage?.getItem(FX_PATCH_MEMORY_KEY) || null;
    } catch (e) {
      raw = null;
    }
    if (!raw) return this._emptyData();

    try {
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== FX_PATCH_MEMORY_VERSION) return this._emptyData();
      if (!parsed.patches || typeof parsed.patches !== "object" || Array.isArray(parsed.patches)) {
        return this._emptyData();
      }

      const patches = {};
      for (const [key, entry] of Object.entries(parsed.patches)) {
        if (typeof key !== "string" || !entry || typeof entry !== "object") continue;
        const snapshot = normalizeFxSnapshot(entry.snapshot);
        if (!snapshot) continue;
        patches[key] = {
          label: typeof entry.label === "string" ? entry.label.slice(0, 120) : key,
          snapshot,
          updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
        };
      }
      return { version: FX_PATCH_MEMORY_VERSION, patches };
    } catch (e) {
      return this._emptyData();
    }
  }

  _persist() {
    try {
      this.storage?.setItem(FX_PATCH_MEMORY_KEY, JSON.stringify(this._data));
    } catch (e) {
      // Storage can be full or blocked; in-memory state still works this session.
    }
  }

  _prune() {
    const entries = Object.entries(this._data.patches);
    if (entries.length <= MAX_PATCHES) return;
    entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    const kept = entries.slice(0, MAX_PATCHES);
    this._data.patches = Object.fromEntries(kept);
  }

  has(key) {
    return !!(key && this._data.patches[key]);
  }

  load(key) {
    const entry = key ? this._data.patches[key] : null;
    return entry?.snapshot || null;
  }

  save(key, label, snapshot, now = Date.now()) {
    if (!key || !snapshot) return false;
    const clean = normalizeFxSnapshot(snapshot);
    if (!clean) return false;
    this._data.patches[key] = {
      label: typeof label === "string" ? label.slice(0, 120) : key,
      snapshot: clean,
      updatedAt: Number.isFinite(now) ? now : 0,
    };
    this._prune();
    this._persist();
    return true;
  }

  clear(key) {
    if (!key || !this._data.patches[key]) return false;
    delete this._data.patches[key];
    this._persist();
    return true;
  }
}

/** Thin controller used by the FX rack UI. Single saved snapshot only. */
export class FxPatchMemoryController {
  constructor({ fxRack, store = new FxPatchMemoryStore(), getIdentity = () => ({}), now = Date.now }) {
    this.fxRack = fxRack;
    this.store = store;
    this.getIdentity = getIdentity;
    this.now = now;
    this.enabled = true;
    this._preOffSnapshot = null;
  }

  get key() {
    return resolveFxPatchKey(this.getIdentity());
  }

  get label() {
    return describeFxPatchIdentity(this.getIdentity());
  }

  get chipText() {
    if (!this.enabled) return "PATCH FX: OFF";
    return this.store.has(this.key) ? "PATCH FX: SAVED" : "PATCH FX: FACTORY";
  }

  save() {
    const snapshot = this.enabled
      ? captureFxSnapshot(this.fxRack, this.now())
      : this._preOffSnapshot || captureFxSnapshot(this.fxRack, this.now());
    return this.store.save(this.key, this.label, snapshot, this.now());
  }

  recall() {
    const snapshot = this.store.load(this.key);
    if (!snapshot) return false;
    applyFxSnapshot(this.fxRack, snapshot);
    this.enabled = true;
    this._preOffSnapshot = null;
    return true;
  }

  reset() {
    if (typeof this.fxRack?.beginProgramFxUpdate === "function") {
      this.fxRack.beginProgramFxUpdate();
      this.fxRack.endProgramFxUpdate();
    } else {
      this.fxRack?.resetAllEffects?.();
    }
    this.enabled = true;
    this._preOffSnapshot = null;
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

// @ts-check
/**
 * SoundGig Studio — Saved Split Combinations Store
 *
 * Persists user-created Lower/Upper keyboard split combinations in localStorage
 * and exports the canonical 5 factory split presets shared by the SPLIT Console
 * and the HUD sound switcher.
 */

export const SPLIT_PRESETS_STORAGE_KEY = "soundgig_split_presets_v1";
export const MAX_SPLIT_PRESETS = 64;
const MAX_NAME_LEN = 80;
const SPLIT_MIN_MIDI = 36; // C2
const SPLIT_MAX_MIDI = 96; // C7

/**
 * @typedef {Object} SplitZonePreset
 * @property {string} inst
 * @property {string} [name]
 * @property {string} fx
 * @property {number} gain
 * @property {number} oct
 */

/**
 * @typedef {Object} SplitPreset
 * @property {string} id
 * @property {string} name
 * @property {number} splitPointMidi
 * @property {SplitZonePreset} lower
 * @property {SplitZonePreset} upper
 * @property {string} [updatedAt]
 */

/**
 * @typedef {{ kind: "user" | "factory", preset: SplitPreset }} ActiveSplitRef
 */

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 */
function clampNum(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * @param {unknown} value
 * @param {string} fallback
 * @param {number} [maxLen]
 */
function cleanString(value, fallback, maxLen = MAX_NAME_LEN) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function generateSplitId() {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
  return `sp_${ts}_${rand}`;
}

/**
 * Canonical 5 built-in factory split presets (shared by gig-hud.js & split-console-ui.js).
 * @type {ReadonlyArray<SplitPreset>}
 */
export const FACTORY_SPLIT_PRESETS = Object.freeze([
  Object.freeze({
    id: "dub_roots",
    name: "Dub Roots (Bass / Reggae Organ)",
    splitPointMidi: 55,
    lower: Object.freeze({ inst: "synth_bass_1", fx: "warm_eq", gain: 1.0, oct: 0 }),
    upper: Object.freeze({ inst: "drawbar_organ", fx: "reggae_dub", gain: 1.0, oct: 0 }),
  }),
  Object.freeze({
    id: "moog_ep",
    name: "Moog Bass / Classic EP",
    splitPointMidi: 60,
    lower: Object.freeze({ inst: "synth_bass_1", fx: "punch_comp", gain: 1.0, oct: 0 }),
    upper: Object.freeze({ inst: "electric_piano_1", fx: "autopan_wide", gain: 1.0, oct: 0 }),
  }),
  Object.freeze({
    id: "slap_brass",
    name: "Slap Bass / Brass Section",
    splitPointMidi: 57,
    lower: Object.freeze({ inst: "m1_slap_bass", fx: "punch_comp", gain: 1.0, oct: 0 }),
    upper: Object.freeze({ inst: "brass_section", fx: "tube_warm", gain: 1.0, oct: 0 }),
  }),
  Object.freeze({
    id: "upright_piano",
    name: "Upright Bass / Grand Piano",
    splitPointMidi: 60,
    lower: Object.freeze({ inst: "acoustic_bass", fx: "warm_eq", gain: 1.0, oct: 0 }),
    upper: Object.freeze({ inst: "acoustic_grand_piano", fx: "clean", gain: 1.0, oct: 0 }),
  }),
  Object.freeze({
    id: "synth_sync",
    name: "Synth Bass / Triton Sync Lead",
    splitPointMidi: 60,
    lower: Object.freeze({ inst: "synth_bass_1", fx: "clean", gain: 1.0, oct: 0 }),
    upper: Object.freeze({ inst: "va:A017", fx: "clean", gain: 1.0, oct: 0 }),
  }),
]);

/**
 * Normalizes a single split zone definition.
 * @param {any} raw
 * @param {string} fallbackInst
 * @returns {SplitZonePreset}
 */
export function normalizeSplitZone(raw, fallbackInst) {
  const inst = cleanString(raw?.inst, fallbackInst, 120);
  const nameRaw = typeof raw?.name === "string" ? raw.name.trim().slice(0, MAX_NAME_LEN) : "";
  const fx = cleanString(raw?.fx, "clean", 64);
  const gain = Number(clampNum(raw?.gain, 0, 1.5, 1.0).toFixed(3));
  const oct = Math.round(clampNum(raw?.oct, -2, 2, 0));
  /** @type {SplitZonePreset} */
  const zone = { inst, fx, gain, oct };
  if (nameRaw) zone.name = nameRaw;
  return zone;
}

/**
 * Normalizes a split preset payload into a safe persisted object.
 * @param {any} raw
 * @returns {SplitPreset}
 */
export function normalizeSplitPreset(raw) {
  const id = cleanString(raw?.id, "", 80) || generateSplitId();
  const name = cleanString(raw?.name, "Custom Split", MAX_NAME_LEN);
  const splitPointMidi = Math.round(
    clampNum(raw?.splitPointMidi, SPLIT_MIN_MIDI, SPLIT_MAX_MIDI, 60),
  );
  const lower = normalizeSplitZone(raw?.lower, "synth_bass_1");
  const upper = normalizeSplitZone(raw?.upper, "current_stack");
  const updatedAt =
    typeof raw?.updatedAt === "string" && raw.updatedAt.trim()
      ? raw.updatedAt.trim()
      : new Date().toISOString();

  return {
    id,
    name,
    splitPointMidi,
    lower,
    upper,
    updatedAt,
  };
}

/**
 * @param {Storage | null} [storage]
 * @returns {Storage | null}
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

export class SplitPresetStore {
  /**
   * @param {Storage | null} [storage]
   */
  constructor(storage) {
    /** @type {Storage | null} */
    this.storage = resolveStorage(storage);
    /** @type {SplitPreset[]} */
    this.presets = [];
    /** @type {string | null} */
    this.activePresetId = null;
    this.load();
  }

  load() {
    this.presets = [];
    if (!this.storage) return this.presets;
    try {
      const raw = this.storage.getItem(SPLIT_PRESETS_STORAGE_KEY);
      if (!raw) return this.presets;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return this.presets;
      const seen = new Set();
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const normalized = normalizeSplitPreset(item);
        if (seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        this.presets.push(normalized);
        if (this.presets.length >= MAX_SPLIT_PRESETS) break;
      }
    } catch {
      this.presets = [];
    }
    return this.presets;
  }

  save() {
    if (!this.storage) return false;
    try {
      this.storage.setItem(SPLIT_PRESETS_STORAGE_KEY, JSON.stringify(this.presets));
      return true;
    } catch {
      return false;
    }
  }

  /** @returns {SplitPreset[]} */
  getAll() {
    return this.presets.map((p) => ({
      ...p,
      lower: { ...p.lower },
      upper: { ...p.upper },
    }));
  }

  /**
   * @param {string} id
   * @returns {SplitPreset | null}
   */
  getById(id) {
    if (!id) return null;
    const match = this.presets.find((p) => p.id === id);
    if (!match) return null;
    return {
      ...match,
      lower: { ...match.lower },
      upper: { ...match.upper },
    };
  }

  /**
   * @param {string} id
   * @returns {SplitPreset | null}
   */
  getFactoryById(id) {
    if (!id) return null;
    const match = FACTORY_SPLIT_PRESETS.find((p) => p.id === id);
    if (!match) return null;
    return {
      ...match,
      lower: { ...match.lower },
      upper: { ...match.upper },
    };
  }

  /**
   * @returns {ActiveSplitRef | null}
   */
  getActivePreset() {
    const ref = this.activePresetId;
    if (!ref || typeof ref !== "string") return null;
    if (ref.startsWith("user:")) {
      const preset = this.getById(ref.slice(5));
      return preset ? { kind: "user", preset } : null;
    }
    if (ref.startsWith("factory:")) {
      const preset = this.getFactoryById(ref.slice(8));
      return preset ? { kind: "factory", preset } : null;
    }
    return null;
  }

  /**
   * @param {string | null} ref
   */
  setActivePresetId(ref) {
    if (typeof ref === "string" && (ref.startsWith("user:") || ref.startsWith("factory:"))) {
      this.activePresetId = ref;
    } else {
      this.activePresetId = null;
    }
  }

  clearActiveIfFactory() {
    if (this.activePresetId?.startsWith("factory:")) {
      this.activePresetId = null;
    }
  }

  /**
   * Captures the live split state from multiLayerEngine.
   * @param {any} engine
   * @param {string} name
   * @returns {Omit<SplitPreset, "id" | "updatedAt">}
   */
  snapshotFromEngine(engine, name) {
    const zones = engine?.splitZones || {};
    return {
      name: cleanString(name, "Custom Split", MAX_NAME_LEN),
      splitPointMidi: Math.round(
        clampNum(engine?.splitPointMidi, SPLIT_MIN_MIDI, SPLIT_MAX_MIDI, 60),
      ),
      lower: normalizeSplitZone(zones.lower, "synth_bass_1"),
      upper: normalizeSplitZone(zones.upper, "current_stack"),
    };
  }

  /**
   * @param {Partial<SplitPreset>} input
   * @returns {SplitPreset | null}
   */
  savePreset(input) {
    if (this.presets.length >= MAX_SPLIT_PRESETS) return null;
    const rawId =
      typeof input?.id === "string" && input.id.trim() ? input.id.trim() : generateSplitId();
    const uniqueId = this.presets.some((p) => p.id === rawId) ? generateSplitId() : rawId;
    const preset = normalizeSplitPreset({
      ...input,
      id: uniqueId,
      updatedAt: new Date().toISOString(),
    });
    this.presets.push(preset);
    this.save();
    this.activePresetId = `user:${preset.id}`;
    return {
      ...preset,
      lower: { ...preset.lower },
      upper: { ...preset.upper },
    };
  }

  /**
   * @param {string} id
   * @param {Partial<SplitPreset>} patch
   * @returns {SplitPreset | null}
   */
  updatePreset(id, patch) {
    const idx = this.presets.findIndex((p) => p.id === id);
    if (idx < 0) return null;
    const current = this.presets[idx];
    const updated = normalizeSplitPreset({
      id: current.id,
      name: patch?.name !== undefined ? patch.name : current.name,
      splitPointMidi:
        patch?.splitPointMidi !== undefined ? patch.splitPointMidi : current.splitPointMidi,
      lower: patch?.lower !== undefined ? patch.lower : current.lower,
      upper: patch?.upper !== undefined ? patch.upper : current.upper,
      updatedAt: new Date().toISOString(),
    });
    this.presets[idx] = updated;
    this.save();
    this.activePresetId = `user:${updated.id}`;
    return {
      ...updated,
      lower: { ...updated.lower },
      upper: { ...updated.upper },
    };
  }

  /**
   * @param {string} id
   * @param {string} newName
   * @returns {SplitPreset | null}
   */
  renamePreset(id, newName) {
    const trimmed = typeof newName === "string" ? newName.trim().slice(0, MAX_NAME_LEN) : "";
    if (!trimmed) return null;
    const idx = this.presets.findIndex((p) => p.id === id);
    if (idx < 0) return null;
    const updated = {
      ...this.presets[idx],
      name: trimmed,
      updatedAt: new Date().toISOString(),
    };
    this.presets[idx] = updated;
    this.save();
    return {
      ...updated,
      lower: { ...updated.lower },
      upper: { ...updated.upper },
    };
  }

  /**
   * @param {string} id
   * @returns {boolean}
   */
  deletePreset(id) {
    const idx = this.presets.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    this.presets.splice(idx, 1);
    if (this.activePresetId === `user:${id}`) {
      this.activePresetId = null;
    }
    this.save();
    return true;
  }

  /**
   * Applies a split preset to multiLayerEngine and marks it active.
   * @param {SplitPreset} preset
   * @param {any} engine
   * @param {"user" | "factory"} [kind]
   * @returns {boolean}
   */
  applyToEngine(preset, engine, kind = "user") {
    if (!preset || !engine) return false;
    const normalized = normalizeSplitPreset(preset);
    engine.toggleSplitMode(true);
    engine.setSplitPointMidi(normalized.splitPointMidi);
    for (const zoneKey of /** @type {const} */ (["lower", "upper"])) {
      const z = normalized[zoneKey];
      if (!z.inst || z.inst === "current_stack") {
        engine.setSplitZoneStack(zoneKey);
      } else {
        engine.setSplitZoneInstrument(zoneKey, z.inst);
      }
      engine.setSplitZoneFx(zoneKey, z.fx || "clean");
      engine.setSplitZoneOctave(zoneKey, z.oct ?? 0);
      engine.setSplitZoneGain(zoneKey, z.gain ?? 1.0);
    }
    this.activePresetId = `${kind}:${normalized.id}`;
    return true;
  }
}

export const splitPresetStore = new SplitPresetStore();

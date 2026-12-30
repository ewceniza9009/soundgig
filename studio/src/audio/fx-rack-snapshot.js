// @ts-check
/**
 * Serializable FX rack snapshots for per-patch FX memory.
 *
 * This module is control-plane only. It is never imported by note paths,
 * schedulers, worklets, or native realtime callbacks.
 */

/**
 * @typedef {number | string} FxParamValue
 * @typedef {{ enabled: boolean, params: Record<string, FxParamValue> }} FxEffectSnapshot
 * @typedef {{
 *   schema: number,
 *   capturedAt: number,
 *   presetTrim: number,
 *   effects: Record<string, FxEffectSnapshot>
 * }} FxSnapshot
 * @typedef {{ batch?: boolean }} ApplyFxSnapshotOptions
 */

export const FX_SNAPSHOT_SCHEMA = 1;

/** @type {ReadonlyArray<[string, ReadonlyArray<[string, string]>]>} */
const EFFECT_ADAPTERS = [
  [
    "pianoAcoustics",
    [
      ["sympatheticAmount", "setSympatheticResonance"],
      ["soundboardAmount", "setSoundboardBloom"],
      ["hammerHardness", "setHammerHardness"],
      ["pedalNoiseAmount", "setPedalNoise"],
      ["lidPosition", "setLidPosition"],
    ],
  ],
  [
    "compressor",
    [
      ["threshold", "setThreshold"],
      ["knee", "setKnee"],
      ["ratio", "setRatio"],
      ["attack", "setAttack"],
      ["release", "setRelease"],
      ["makeup", "setMakeup"],
      ["mix", "setMix"],
    ],
  ],
  ["autoWah", [["mix", "setMix"], ["resonance", "setResonance"], ["sensitivity", "setSensitivity"]]],
  ["talkbox", [["mix", "setMix"]]],
  ["tube", [["drive", "setDrive"], ["tone", "setTone"], ["mix", "setMix"]]],
  [
    "bitcrusher",
    [
      ["bits", "setBits"],
      ["downsampleFreq", "setDownsample"],
      ["drive", "setDrive"],
      ["mix", "setMix"],
    ],
  ],
  ["vinylLoFi", [["mix", "setMix"], ["wowDepth", "setWobble"]]],
  ["stereoWidener", [["width", "setWidth"], ["haasDelayMs", "setHaasDelay"], ["mix", "setMix"]]],
  ["autopan", [["rate", "setRate"], ["depth", "setDepth"], ["mix", "setMix"]]],
  ["phaser", [["rate", "setRate"], ["mix", "setMix"]]],
  ["flanger", [["rate", "setRate"], ["depth", "setDepth"], ["feedback", "setFeedback"], ["mix", "setMix"]]],
  ["chorus", [["rate", "setRate"], ["depth", "setDepth"], ["mix", "setMix"]]],
  ["rotary", [["speedMode", "setSpeed"], ["mix", "setMix"]]],
  ["tremolo", [["rate", "setRate"], ["depth", "setDepth"], ["mix", "setMix"]]],
  ["slapback", [["delayTime", "setDelayTime"], ["tapeTone", "setTone"], ["mix", "setMix"]]],
  ["dubEcho", [["time", "setTime"], ["feedback", "setFeedback"], ["mix", "setMix"]]],
  ["delay", [["bpm", "setBpm"], ["division", "setDivision"], ["feedback", "setFeedback"], ["mix", "setMix"]]],
  ["springReverb", [["toneFreq", "setTone"], ["decay", "setDecay"], ["mix", "setMix"]]],
  ["shimmerReverb", [["decay", "setDecay"], ["shimmerAmount", "setShimmer"], ["mix", "setMix"]]],
  ["gatedReverb", [["gateHoldMs", "setGateTime"], ["mix", "setMix"]]],
  ["reverb", [["decay", "setDecay"], ["preDelayMs", "setPreDelay"], ["dampingHz", "setDamping"], ["mix", "setMix"]]],
  ["tapeSat", [["drive", "setDrive"], ["warmth", "setWarmth"], ["mix", "setMix"]]],
];

/** @type {ReadonlyArray<[string, string]>} */
const MASTER_EQ_PARAMS = [
  ["lowDb", "setLowGain"],
  ["midDb", "setMidGain"],
  ["highDb", "setHighGain"],
];

const STRING_PARAMS = new Set(["lidPosition", "speedMode"]);

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * @param {string} prop
 * @param {unknown} value
 * @returns {FxParamValue | null}
 */
function sanitizeValue(prop, value) {
  if (STRING_PARAMS.has(prop)) return typeof value === "string" ? value : null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

/**
 * Capture a plain, serializable snapshot of the shared master FX rack.
 * @param {Record<string, any> | null | undefined} fxRack
 * @param {number} [now]
 * @returns {FxSnapshot | null}
 */
export function captureFxSnapshot(fxRack, now = Date.now()) {
  if (!fxRack) return null;

  /** @type {Record<string, FxEffectSnapshot>} */
  const effects = {};
  for (const [key, params] of EFFECT_ADAPTERS) {
    const effect = fxRack[key];
    if (!effect) continue;
    /** @type {Record<string, FxParamValue>} */
    const values = {};
    for (const [prop] of params) {
      const value = sanitizeValue(prop, effect[prop]);
      if (value !== null) values[prop] = value;
    }
    effects[key] = { enabled: !!effect.enabled, params: values };
  }

  if (fxRack.masterEq) {
    /** @type {Record<string, FxParamValue>} */
    const values = {};
    for (const [prop] of MASTER_EQ_PARAMS) {
      const value = sanitizeValue(prop, fxRack.masterEq[prop]);
      if (value !== null) values[prop] = value;
    }
    effects.masterEq = { enabled: !!fxRack.masterEq.enabled, params: values };
  }

  const trim = fxRack.presetTrimNode?.gain?.value;
  return {
    schema: FX_SNAPSHOT_SCHEMA,
    capturedAt: Number.isFinite(now) ? now : 0,
    presetTrim: typeof trim === "number" && Number.isFinite(trim) ? clamp(trim, 0.2, 1.5) : 1,
    effects,
  };
}

/**
 * Validate/normalize persisted data. Unknown keys are ignored.
 * @param {any} snapshot
 * @returns {FxSnapshot | null}
 */
export function normalizeFxSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || snapshot.schema !== FX_SNAPSHOT_SCHEMA) return null;

  /** @type {Record<string, FxEffectSnapshot>} */
  const effects = {};
  const sourceEffects = snapshot.effects && typeof snapshot.effects === "object" ? snapshot.effects : {};

  for (const [key, params] of EFFECT_ADAPTERS) {
    const source = sourceEffects[key];
    if (!source || typeof source !== "object") continue;
    /** @type {Record<string, FxParamValue>} */
    const values = {};
    for (const [prop] of params) {
      const value = sanitizeValue(prop, source.params?.[prop]);
      if (value !== null) values[prop] = value;
    }
    effects[key] = { enabled: !!source.enabled, params: values };
  }

  const eqSource = sourceEffects.masterEq;
  if (eqSource && typeof eqSource === "object") {
    /** @type {Record<string, FxParamValue>} */
    const values = {};
    for (const [prop] of MASTER_EQ_PARAMS) {
      const value = sanitizeValue(prop, eqSource.params?.[prop]);
      if (value !== null) values[prop] = value;
    }
    effects.masterEq = { enabled: !!eqSource.enabled, params: values };
  }

  const trim = snapshot.presetTrim;
  return {
    schema: FX_SNAPSHOT_SCHEMA,
    capturedAt: Number.isFinite(snapshot.capturedAt) ? snapshot.capturedAt : 0,
    presetTrim: typeof trim === "number" && Number.isFinite(trim) ? clamp(trim, 0.2, 1.5) : 1,
    effects,
  };
}

/**
 * Apply a snapshot through existing set* methods. This preserves the Rust
 * native-sync wrappers and batches all bypass changes into one chain rebuild.
 * @param {Record<string, any> | null | undefined} fxRack
 * @param {any} snapshot
 * @param {ApplyFxSnapshotOptions} [options]
 * @returns {boolean}
 */
export function applyFxSnapshot(fxRack, snapshot, options = {}) {
  const clean = normalizeFxSnapshot(snapshot);
  if (!clean || !fxRack) return false;

  const batched = options.batch !== false && typeof fxRack.beginFxStateUpdate === "function";
  if (batched) fxRack.beginFxStateUpdate();

  try {
    for (const [key, params] of EFFECT_ADAPTERS) {
      const effect = fxRack[key];
      const saved = clean.effects[key];
      if (!effect) continue;
      if (!saved) {
        if (typeof effect.setBypass === "function") effect.setBypass(true);
        continue;
      }
      for (const [prop, setter] of params) {
        const value = saved.params[prop];
        if (value !== undefined && typeof effect[setter] === "function") {
          try {
            effect[setter](value);
          } catch (e) {}
        }
      }
      if (typeof effect.setBypass === "function") effect.setBypass(!saved.enabled);
    }

    const eq = fxRack.masterEq;
    const savedEq = clean.effects.masterEq;
    if (eq && savedEq) {
      for (const [prop, setter] of MASTER_EQ_PARAMS) {
        const value = savedEq.params[prop];
        if (value !== undefined && typeof eq[setter] === "function") {
          try {
            eq[setter](value);
          } catch (e) {}
        }
      }
      if (typeof eq.setBypass === "function") eq.setBypass(!savedEq.enabled);
    }

    if (typeof fxRack.setPresetTrim === "function") {
      fxRack.setPresetTrim(clean.presetTrim, true);
    }
  } finally {
    if (batched) fxRack.endFxStateUpdate();
  }

  return true;
}

/**
 * Bypass every rack unit without changing any parameter values.
 * @param {Record<string, any> | null | undefined} fxRack
 * @returns {boolean}
 */
export function bypassFxForPatch(fxRack) {
  if (!fxRack) return false;
  const batched = typeof fxRack.beginFxStateUpdate === "function";
  if (batched) fxRack.beginFxStateUpdate();
  try {
    const units = [...(fxRack._chainEffects || []), fxRack.masterEq].filter(Boolean);
    for (const unit of units) {
      if (typeof unit.setBypass === "function") unit.setBypass(true);
    }
  } finally {
    if (batched) fxRack.endFxStateUpdate();
  }
  return true;
}

/**
 * Check whether a numeric value approximately equals a target float.
 * @param {unknown} val
 * @param {number} target
 * @returns {boolean}
 */
function approx(val, target) {
  return typeof val === "number" && Math.abs(val - target) < 1e-4;
}

/**
 * Restore custom Stage patch FX onto the shared master FX rack.
 * Prefers full v2 `fxSnapshot` when present; for legacy v1 patches with only
 * `patchData.fx`, guards against un-gated constructor default mix leaks
 * (`delay: 0.45`, `chorus: 0.25`, `tube: 1.0`, `reverb: 0.12 | 0.22`).
 *
 * Caller is expected to wrap this inside `beginProgramFxUpdate()` /
 * `endProgramFxUpdate()` when performing a full patch swap.
 *
 * @param {Record<string, any> | null | undefined} fxRack
 * @param {Record<string, any> | null | undefined} patchData
 * @returns {boolean}
 */
export function applyCustomPatchFx(fxRack, patchData) {
  if (!fxRack || !patchData || typeof patchData !== "object") return false;
  if (patchData.fxSnapshot) {
    return applyFxSnapshot(fxRack, patchData.fxSnapshot, { batch: false });
  }

  const fx = patchData.fx;
  if (!fx || typeof fx !== "object") return false;

  const isV2 = patchData.fxSchemaVersion === 2;
  const isLegacyBootLeak =
    !isV2 &&
    approx(fx.delay, 0.45) &&
    approx(fx.chorus, 0.25) &&
    approx(fx.tube, 1.0);

  if (typeof fx.reverb === "number") {
    if (!(isLegacyBootLeak && (approx(fx.reverb, 0.12) || approx(fx.reverb, 0.22)))) {
      fxRack.reverb?.setBypass(fx.reverb <= 0);
      fxRack.reverb?.setMix(fx.reverb);
    }
  }
  if (!isLegacyBootLeak && typeof fx.delay === "number") {
    fxRack.delay?.setBypass(fx.delay <= 0);
    fxRack.delay?.setMix(fx.delay);
  }
  if (!isLegacyBootLeak && typeof fx.chorus === "number") {
    fxRack.chorus?.setBypass(fx.chorus <= 0);
    fxRack.chorus?.setMix(fx.chorus);
  }
  if (typeof fx.phaser === "number") {
    fxRack.phaser?.setBypass(fx.phaser <= 0);
    fxRack.phaser?.setMix(fx.phaser);
  }
  if (typeof fx.tube === "number") {
    if (!isLegacyBootLeak && (isV2 || !approx(fx.tube, 1.0))) {
      fxRack.tube?.setBypass(fx.tube <= 0);
      fxRack.tube?.setMix(fx.tube);
    }
  }
  if (fx.eq && typeof fx.eq === "object" && fxRack.masterEq) {
    const low = fx.eq.low ?? 0;
    const mid = fx.eq.mid ?? 0;
    const high = fx.eq.high ?? 0;
    if (typeof fxRack.masterEq.setEq === "function") {
      fxRack.masterEq.setEq(low, mid, high);
    } else {
      if (typeof fxRack.masterEq.setLowGain === "function") fxRack.masterEq.setLowGain(low);
      if (typeof fxRack.masterEq.setMidGain === "function") fxRack.masterEq.setMidGain(mid);
      if (typeof fxRack.masterEq.setHighGain === "function") fxRack.masterEq.setHighGain(high);
    }
  }

  return true;
}

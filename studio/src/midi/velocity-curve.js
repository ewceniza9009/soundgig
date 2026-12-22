/**
 * Velocity Response Curve
 * Springy synth-action keybeds (shallow travel, light springs) and resistive
 * touchscreens make soft hits feel mushy. This lets the player reshape how
 * incoming velocity from PERFORMANCE inputs (hardware MIDI keyboard + touch
 * keys) maps through graduated power curves, WITHOUT touching programmed
 * velocities from pads/arpeggiators/loops or the QWERTY accents.
 *
 *   linear  : v' = v                        (flat, default, honest as played)
 *   punch   : v' = 127*(v/127)^0.62         (early bite — soft hits jump up)
 *   soft    : v' = 127*(v/127)^1.5          (late bloom — soft hits stay soft)
 */

const POWER = {
  linear: 1.0,
  punch: 0.50, // Early bite — gentle touches easily cut through with punchy attack
  soft: 1.85,  // Late bloom — gentle touches stay soft, dark and acoustic; hard touches punch forte
};

const CUSTOM_EXPONENT_KEY = "midikey_vel_curve_exp";
const EXP_MIN = 0.35;
const EXP_MAX = 2.5;
const FIXED_VELOCITY = 100;

let currentCurve = "linear";
let customExponent = 0.9;
const curveListeners = new Set();
try {
  const saved = localStorage.getItem("midikey_vel_curve");
  if (saved === "custom" || saved === "fixed" || POWER[saved] !== undefined) {
    currentCurve = saved;
  }
  const savedExp = Number(localStorage.getItem(CUSTOM_EXPONENT_KEY));
  if (Number.isFinite(savedExp)) {
    customExponent = Math.max(EXP_MIN, Math.min(EXP_MAX, savedExp));
  }
} catch (_e) {}

function notifyCurveListeners() {
  const detail = { curve: currentCurve, exponent: getCurveExponent() };
  for (const cb of curveListeners) {
    try {
      cb(detail);
    } catch (_e) {}
  }
}

export function onVelocityCurveChange(cb) {
  if (typeof cb !== "function") return () => {};
  curveListeners.add(cb);
  return () => {
    curveListeners.delete(cb);
  };
}

function exponentFor(name) {
  if (name === "custom") return customExponent;
  return POWER[name] !== undefined ? POWER[name] : 1.0;
}

export function setVelocityCurve(name) {
  currentCurve =
    name === "custom" || name === "fixed" || POWER[name] !== undefined
      ? name
      : "linear";
  try { localStorage.setItem("midikey_vel_curve", currentCurve); } catch (_e) {}
  notifyCurveListeners();
}

export function getVelocityCurve() {
  return currentCurve;
}

/** Set a free-form response exponent and switch the active curve to "custom". */
export function setCurveExponent(value) {
  const n = Number(value);
  customExponent = Number.isFinite(n)
    ? Math.max(EXP_MIN, Math.min(EXP_MAX, n))
    : 1.0;
  currentCurve = "custom";
  try {
    localStorage.setItem(CUSTOM_EXPONENT_KEY, String(customExponent));
    localStorage.setItem("midikey_vel_curve", currentCurve);
  } catch (_e) {}
  notifyCurveListeners();
  return customExponent;
}

export function getCurveExponent() {
  return exponentFor(currentCurve);
}

/**
 * Map Studio JS velocity curve name/exponent to Rust `VelocityCurve` wire label.
 * Polarity note: JS `punch` (x^0.50) boosts light hits -> Rust `easy` (Soft, x^0.65);
 * JS `soft` (x^1.85) keeps light hits warm -> Rust `heavy` (Hard, x^1.65).
 * @param {string} [name]
 * @param {number} [exp]
 * @returns {"linear" | "easy" | "heavy" | "fixed100" | "exponential"}
 */
export function toNativeVelCurve(name = currentCurve, exp = getCurveExponent()) {
  if (name === "punch") return "easy";
  if (name === "soft") return "heavy";
  if (name === "fixed") return "fixed100";
  if (name === "custom") {
    const e = Number(exp);
    if (Number.isFinite(e)) {
      if (e <= 0.82) return "easy";
      if (e >= 1.8) return "exponential";
      if (e >= 1.2) return "heavy";
    }
    return "linear";
  }
  return "linear";
}

export function shapeVelocity(v) {
  if (currentCurve === "fixed") return FIXED_VELOCITY;
  const raw = Math.max(1, Math.min(127, v | 0));
  const p = exponentFor(currentCurve);
  if (p === 1.0) return raw;
  return Math.max(1, Math.min(127, Math.round(127 * Math.pow(raw / 127, p))));
}

/**
 * Sample normalized (0..1) points along a named velocity response curve for UI visualization.
 * @param {string} [name]
 * @param {number} [steps]
 * @returns {Array<{ x: number, y: number }>}
 */
export function getVelocityCurvePoints(name = currentCurve, steps = 16) {
  const count = Math.max(2, steps | 0);
  if (name === "fixed") {
    const y = FIXED_VELOCITY / 127;
    const pts = [];
    for (let i = 0; i <= count; i++) {
      pts.push({ x: i / count, y });
    }
    return pts;
  }
  const p = exponentFor(name);
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const x = i / count;
    const y = p === 1.0 ? x : Math.pow(x, p);
    pts.push({ x, y });
  }
  return pts;
}

/**
 * Build an SVG polyline `points` attribute string for a compact velocity curve preview.
 * @param {string} [name]
 * @param {number} [width]
 * @param {number} [height]
 * @param {number} [pad]
 */
export function getVelocityCurveSvgPoints(name = currentCurve, width = 28, height = 16, pad = 2) {
  const innerW = Math.max(2, width - pad * 2);
  const innerH = Math.max(2, height - pad * 2);
  return getVelocityCurvePoints(name, 14)
    .map(({ x, y }) => `${(pad + x * innerW).toFixed(1)},${(pad + (1 - y) * innerH).toFixed(1)}`)
    .join(" ");
}

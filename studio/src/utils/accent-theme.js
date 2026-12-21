/**
 * SoundGig Studio — Selectable Accent Color Presets
 * Updates root `data-accent` attribute (CSS custom properties in theme.css)
 * and persists the user's choice in localStorage with zero audio/DSP impact.
 */

export const ACCENT_STORAGE_KEY = "soundgig_accent_color";

export const ACCENT_PRESETS = Object.freeze([
  Object.freeze({ id: "amber", label: "Amber", swatch: "#ff764d" }),
  Object.freeze({ id: "blue", label: "Blue", swatch: "#38bdf8" }),
  Object.freeze({ id: "emerald", label: "Emerald", swatch: "#34d399" }),
  Object.freeze({ id: "violet", label: "Violet", swatch: "#a78bfa" }),
  Object.freeze({ id: "rose", label: "Rose", swatch: "#fb7185" }),
]);

const VALID_ACCENT_IDS = new Set(ACCENT_PRESETS.map((p) => p.id));

export function getAccent() {
  try {
    const raw = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (raw && VALID_ACCENT_IDS.has(raw)) return raw;
  } catch {
    // Ignore storage errors
  }
  return "amber";
}

export function setAccent(id) {
  const next = VALID_ACCENT_IDS.has(id) ? id : "amber";
  if (typeof document !== "undefined" && document.documentElement) {
    if (next === "amber") {
      document.documentElement.removeAttribute("data-accent");
    } else {
      document.documentElement.setAttribute("data-accent", next);
    }
  }
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, next);
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function applyStoredAccent() {
  return setAccent(getAccent());
}

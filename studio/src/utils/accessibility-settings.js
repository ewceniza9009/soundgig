// @ts-check
/**
 * Accessibility preferences for text size, no-motion, and high contrast.
 */

export const A11Y_STORAGE_KEY = "soundgig_accessibility_v1";

const DEFAULTS = Object.freeze({
  textSize: "normal",
  noMotion: false,
  highContrast: false,
});

export function getAccessibilitySettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(A11Y_STORAGE_KEY) || "{}");
    return {
      textSize:
        parsed.textSize === "large" || parsed.textSize === "xl"
          ? parsed.textSize
          : "normal",
      noMotion: parsed.noMotion === true,
      highContrast: parsed.highContrast === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setAccessibilitySetting(key, value) {
  const settings = getAccessibilitySettings();
  if (key === "textSize") {
    settings.textSize =
      value === "large" || value === "xl" ? value : "normal";
  } else if (key === "noMotion" || key === "highContrast") {
    settings[key] = value === true;
  }
  try {
    localStorage.setItem(A11Y_STORAGE_KEY, JSON.stringify(settings));
  } catch {}
  applyAccessibilitySettings(settings);
  return settings;
}

export function applyAccessibilitySettings(settings = getAccessibilitySettings()) {
  if (typeof document === "undefined" || !document.documentElement) return;
  const root = document.documentElement;
  root.setAttribute("data-a11y-text-size", settings.textSize);
  root.toggleAttribute?.("data-a11y-no-motion", settings.noMotion);
  root.toggleAttribute?.("data-a11y-high-contrast", settings.highContrast);
  if (settings.noMotion) {
    root.setAttribute("data-a11y-no-motion", "true");
  } else {
    root.removeAttribute("data-a11y-no-motion");
  }
  if (settings.highContrast) {
    root.setAttribute("data-a11y-high-contrast", "true");
  } else {
    root.removeAttribute("data-a11y-high-contrast");
  }
}

export function applyStoredAccessibility() {
  const settings = getAccessibilitySettings();
  applyAccessibilitySettings(settings);
  return settings;
}

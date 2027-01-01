import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  applyAccessibilitySettings,
  getAccessibilitySettings,
  setAccessibilitySetting,
  A11Y_STORAGE_KEY,
} from "../src/utils/accessibility-settings.js";

describe("Accessibility Settings", () => {
  let store;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
    });
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: () => {},
        removeAttribute: () => {},
        toggleAttribute: () => {},
      },
    });
  });

  it("persists text size, no-motion, and high contrast", () => {
    setAccessibilitySetting("textSize", "xl");
    setAccessibilitySetting("noMotion", true);
    setAccessibilitySetting("highContrast", true);
    const settings = getAccessibilitySettings();
    expect(settings).toEqual({
      textSize: "xl",
      noMotion: true,
      highContrast: true,
    });
    expect(store.has(A11Y_STORAGE_KEY)).toBe(true);
  });

  it("applies root attributes", () => {
    const attrs = new Map();
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (key, value) => attrs.set(key, value),
        removeAttribute: (key) => attrs.delete(key),
        toggleAttribute: () => {},
      },
    });
    applyAccessibilitySettings({
      textSize: "large",
      noMotion: true,
      highContrast: true,
    });
    expect(attrs.get("data-a11y-text-size")).toBe("large");
    expect(attrs.get("data-a11y-no-motion")).toBe("true");
    expect(attrs.get("data-a11y-high-contrast")).toBe("true");
  });
});

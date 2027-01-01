export const KEYBOARD_CHORD_TRACE_STORAGE_KEY = "soundgig_keyboard_chord_trace";

export function isKeyboardChordTraceEnabled() {
  try {
    if (typeof localStorage === "undefined") return true;
    return localStorage.getItem(KEYBOARD_CHORD_TRACE_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function applyKeyboardChordTracePreference(
  enabled = isKeyboardChordTraceEnabled(),
) {
  const next = Boolean(enabled);
  if (typeof document !== "undefined" && document.documentElement?.classList) {
    document.documentElement.classList.toggle(
      "sg-keyboard-chord-trace-off",
      !next,
    );
    if (!next) document.querySelector(".vk-chord-trace")?.remove();
  }
  return next;
}

export function setKeyboardChordTraceEnabled(enabled) {
  const next = Boolean(enabled);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(KEYBOARD_CHORD_TRACE_STORAGE_KEY, next ? "1" : "0");
    }
  } catch {
    // Keep the in-memory preference effective when storage is unavailable.
  }
  return applyKeyboardChordTracePreference(next);
}

export function toggleKeyboardChordTrace() {
  return setKeyboardChordTraceEnabled(!isKeyboardChordTraceEnabled());
}

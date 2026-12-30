export const KEY_RIPPLE_STORAGE_KEY = "soundgig_key_ripple";

export function isKeyRippleEnabled() {
  try {
    if (typeof localStorage === "undefined") return true;
    return localStorage.getItem(KEY_RIPPLE_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function applyKeyRipplePreference(enabled = isKeyRippleEnabled()) {
  const next = Boolean(enabled);
  if (typeof document !== "undefined" && document.documentElement?.classList) {
    document.documentElement.classList.toggle("sg-key-ripple-off", !next);
  }
  return next;
}

export function setKeyRippleEnabled(enabled) {
  const next = Boolean(enabled);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(KEY_RIPPLE_STORAGE_KEY, next ? "1" : "0");
    }
  } catch {
    // Ignore storage errors in private/headless environments
  }
  return applyKeyRipplePreference(next);
}

export function toggleKeyRipple() {
  return setKeyRippleEnabled(!isKeyRippleEnabled());
}

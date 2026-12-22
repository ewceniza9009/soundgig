// @ts-check
/**
 * Shared Stage Lock helper — persists lock state in localStorage and mirrors
 * `data-stage-lock="true"` on `<html>` so CSS dimming and JS handler guards stay in sync.
 */

export const STAGE_LOCK_STORAGE_KEY = "soundgig_stage_lock";

/**
 * @param {Storage | null} [storage]
 * @returns {Storage | null}
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

/**
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function isStageLocked(storage) {
  if (
    typeof document !== "undefined" &&
    document.documentElement?.getAttribute("data-stage-lock") === "true"
  ) {
    return true;
  }
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(STAGE_LOCK_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * @param {boolean} locked
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function setStageLocked(locked, storage) {
  const next = !!locked;
  if (typeof document !== "undefined" && document.documentElement) {
    if (next) {
      document.documentElement.setAttribute("data-stage-lock", "true");
    } else {
      document.documentElement.removeAttribute("data-stage-lock");
    }
  }
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(STAGE_LOCK_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage quota/privacy errors
    }
  }
  return next;
}

/**
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function loadPersistedStageLock(storage) {
  const store = resolveStorage(storage);
  let locked = false;
  if (store) {
    try {
      locked = store.getItem(STAGE_LOCK_STORAGE_KEY) === "1";
    } catch {
      locked = false;
    }
  }
  if (typeof document !== "undefined" && document.documentElement) {
    if (locked) {
      document.documentElement.setAttribute("data-stage-lock", "true");
    } else {
      document.documentElement.removeAttribute("data-stage-lock");
    }
  }
  return locked;
}

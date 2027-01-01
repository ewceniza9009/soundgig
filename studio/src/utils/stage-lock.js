// @ts-check
/**
 * Shared Stage Lock helper — persists lock state in localStorage and mirrors
 * `data-stage-lock="true"` on `<html>` so CSS dimming and JS handler guards stay in sync.
 */

export const STAGE_LOCK_STORAGE_KEY = "soundgig_stage_lock";
export const LIVE_GIG_SAFETY_STORAGE_KEY = "soundgig_live_gig_safety";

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

/**
 * Dedicated live-gig presentation + destructive-control lock.
 * Enabling Safety also enables Stage Lock. Disabling Safety leaves Stage Lock
 * enabled so the user can explicitly unlock from the existing Stage Lock control.
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function isLiveGigSafety(storage) {
  if (
    typeof document !== "undefined" &&
    document.documentElement?.getAttribute("data-live-gig-safety") === "true"
  ) {
    return true;
  }
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(LIVE_GIG_SAFETY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * @param {boolean} enabled
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function setLiveGigSafety(enabled, storage) {
  const next = !!enabled;
  if (typeof document !== "undefined") {
    if (document.documentElement) {
      if (next) {
        document.documentElement.setAttribute("data-live-gig-safety", "true");
      } else {
        document.documentElement.removeAttribute("data-live-gig-safety");
      }
    }
    document.body?.classList?.toggle("live-gig-safety", next);
  }
  if (next) setStageLocked(true, storage);
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(LIVE_GIG_SAFETY_STORAGE_KEY, next ? "1" : "0");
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
export function loadPersistedLiveGigSafety(storage) {
  const store = resolveStorage(storage);
  let enabled = false;
  if (store) {
    try {
      enabled = store.getItem(LIVE_GIG_SAFETY_STORAGE_KEY) === "1";
    } catch {
      enabled = false;
    }
  }
  if (enabled) setStageLocked(true, store);
  if (typeof document !== "undefined") {
    if (document.documentElement) {
      if (enabled) {
        document.documentElement.setAttribute("data-live-gig-safety", "true");
      } else {
        document.documentElement.removeAttribute("data-live-gig-safety");
      }
    }
    document.body?.classList?.toggle("live-gig-safety", enabled);
  }
  return enabled;
}

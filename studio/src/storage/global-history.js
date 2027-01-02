// @ts-check
/** Local, bounded Undo/Redo snapshots for gig state & live FX changes. */

export const GLOBAL_HISTORY_KEY = "soundgig_global_history_v1";
export const GLOBAL_HISTORY_LIMIT = 12;
/** @type {ReturnType<typeof setTimeout> | null} */
let pushTimer = null;
/** @type {GlobalHistoryBridge | null} */
let _bridge = null;
let _isRestoring = false;

/**
 * @typedef {{
 *   ts: string,
 *   data: Record<string, string | null>,
 *   fxSnapshot?: unknown
 * }} GlobalHistoryEntry
 * @typedef {{
 *   captureFx?: () => unknown,
 *   flushPendingFx?: () => void,
 *   flushPendingState?: () => void,
 *   applyState?: (entry: GlobalHistoryEntry, direction: "undo" | "redo") => boolean | void
 * }} GlobalHistoryBridge
 */

const HISTORY_KEYS = [
  "soundgig_session_v1",
  "soundgig_triton_active_bank",
  "soundgig_triton_active_prog_id",
  "soundgig_active_patch_id",
  "soundgig_registrations",
  "soundgig_current_reg_bank",
  "soundgig_current_reg_slot",
  "soundgig_setlist_v2",
  "soundgig_setlist",
  "soundgig_patch_fx_memories_v1",
  "soundgig_user_presets",
  "soundgig_split_presets_v1",
  "soundgig_favorite_programs_v1",
  "soundgig_patch_use_counts_v1",
];

/**
 * @param {GlobalHistoryBridge | null} bridge
 */
export function registerGlobalHistoryBridge(bridge) {
  _bridge = bridge || null;
}

export function isGlobalHistoryRestoring() {
  return _isRestoring;
}

/**
 * @param {Storage} storage
 * @returns {GlobalHistoryEntry}
 */
function capture(storage) {
  try {
    if (typeof _bridge?.flushPendingState === "function") {
      _bridge.flushPendingState();
    } else {
      _bridge?.flushPendingFx?.();
    }
  } catch {}
  /** @type {Record<string, string | null>} */
  const data = {};
  for (const key of HISTORY_KEYS) {
    try {
      data[key] = storage.getItem(key);
    } catch {
      data[key] = null;
    }
  }
  /** @type {unknown} */
  let fxSnapshot = null;
  try {
    fxSnapshot = _bridge?.captureFx ? _bridge.captureFx() : null;
  } catch {
    fxSnapshot = null;
  }
  return { ts: new Date().toISOString(), data, fxSnapshot };
}

/**
 * @param {GlobalHistoryEntry | undefined} entry
 */
function snapshotFingerprint(entry) {
  if (!entry) return "";
  return JSON.stringify({
    data: entry.data,
    fxSnapshot: entry.fxSnapshot ?? null,
  });
}

function readHistory(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(GLOBAL_HISTORY_KEY) || "null");
    if (!parsed || !Array.isArray(parsed.states) || !Number.isInteger(parsed.index)) return null;
    const allStates = parsed.states.filter((item) => item && item.data && typeof item.data === "object");
    if (!allStates.length) return null;
    const offset = Math.max(0, allStates.length - GLOBAL_HISTORY_LIMIT);
    const states = allStates.slice(offset);
    return { states, index: Math.min(states.length - 1, Math.max(0, parsed.index - offset)) };
  } catch {
    return null;
  }
}

function writeHistory(history, storage) {
  try {
    storage.setItem(GLOBAL_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // The history is best-effort and never blocks a gig edit.
  }
  try {
    window.dispatchEvent(new CustomEvent("soundgig-global-history-change", { detail: getGlobalHistoryStatus(storage) }));
  } catch {}
}

export function getGlobalHistoryStatus(storage = globalThis.localStorage) {
  const history = readHistory(storage);
  return {
    canUndo: Boolean(history && history.index > 0),
    canRedo: Boolean(history && history.index < history.states.length - 1),
    index: history?.index ?? 0,
    length: history?.states.length ?? 0,
  };
}

export function initializeGlobalHistory(storage = globalThis.localStorage) {
  const existing = readHistory(storage);
  if (!existing) {
    writeHistory({ states: [capture(storage)], index: 0 }, storage);
  }
  const onSessionEvent = () => {
    if (_isRestoring) return;
    if (pushTimer !== null) {
      clearTimeout(pushTimer);
      pushTimer = null;
      // Capture the completed state before a fast follow-up action mutates it.
      pushGlobalHistoryState(storage);
    }
    pushTimer = setTimeout(() => {
      pushTimer = null;
      if (_isRestoring) return;
      pushGlobalHistoryState(storage);
    }, 180);
  };
  if (typeof window !== "undefined") {
    window.removeEventListener("soundgig-session-event", onSessionEvent);
    window.addEventListener("soundgig-session-event", onSessionEvent);
  }
  return getGlobalHistoryStatus(storage);
}

export function pushGlobalHistoryState(storage = globalThis.localStorage) {
  if (_isRestoring) return getGlobalHistoryStatus(storage);
  const history = readHistory(storage) || { states: [capture(storage)], index: 0 };
  const next = capture(storage);
  if (snapshotFingerprint(history.states[history.index]) === snapshotFingerprint(next)) {
    return getGlobalHistoryStatus(storage);
  }
  const states = [...history.states.slice(0, history.index + 1), next].slice(-GLOBAL_HISTORY_LIMIT);
  writeHistory({ states, index: states.length - 1 }, storage);
  return getGlobalHistoryStatus(storage);
}

/**
 * @param {"undo" | "redo"} direction
 * @param {Storage} [storage]
 * @param {((entry: GlobalHistoryEntry, direction: "undo" | "redo") => unknown)} [reload]
 */
export function stepGlobalHistory(direction, storage = globalThis.localStorage, reload) {
  if (pushTimer !== null) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  const history = readHistory(storage);
  if (!history) return false;
  const index = history.index + (direction === "undo" ? -1 : direction === "redo" ? 1 : 0);
  if (index < 0 || index >= history.states.length || index === history.index) return false;
  const target = history.states[index];
  _isRestoring = true;
  try {
    for (const key of HISTORY_KEYS) {
      const value = target.data[key];
      if (typeof value === "string") storage.setItem(key, value);
      else storage.removeItem(key);
    }
    writeHistory({ ...history, index }, storage);
    if (typeof reload === "function") {
      reload(target, direction);
    } else if (typeof _bridge?.applyState === "function") {
      _bridge.applyState(target, direction);
    } else if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
      window.location.reload();
    }
  } catch {
    return false;
  } finally {
    _isRestoring = false;
  }
  return true;
}

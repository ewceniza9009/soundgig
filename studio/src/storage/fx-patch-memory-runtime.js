/**
 * Control-plane boot/runtime coordinator for per-patch FX memory.
 *
 * Ensures saved per-patch FX auto-recalls and syncs to native Rust immediately
 * on app boot and across all patch switches (MAIN, MY USER, Rig, Setlist, Split,
 * Registration, Custom Patch) even before the lazy-loaded FX tab is ever opened.
 *
 * Never imported by realtime audio, worklets, or note-path modules.
 */

import { audioCore } from "../audio/audio-core.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { synthEngine } from "../audio/synth-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { getComponent } from "../components/component-registry.js";
import { TRITON_BANKS } from "../triton/triton-soundbanks.js";
import { resolveTritonProgram } from "../triton/combi-timbres.js";
import { FxPatchMemoryController } from "./fx-patch-memory.js";

/** @type {Map<string, { id: string, name: string, bank: string }> | null} */
let _uniqueInstToTritonProg = null;
/** @type {Map<string, string> | null} */
let _tritonIdToUniqueInst = null;

function ensureTritonInstMaps() {
  if (_uniqueInstToTritonProg && _tritonIdToUniqueInst) return;
  const progIdsByInst = new Map();
  const sample = new Map();
  for (const [bankId, bank] of Object.entries(TRITON_BANKS || {})) {
    for (const prog of bank?.programs || []) {
      if (!prog?.id) continue;
      let instId = typeof prog.instId === "string" ? prog.instId.trim() : "";
      if (!instId) {
        const resolved = resolveTritonProgram(prog);
        if (resolved?.type === "pcm" && typeof resolved.instKey === "string") {
          instId = resolved.instKey.trim();
        }
      }
      if (!instId) continue;
      let ids = progIdsByInst.get(instId);
      if (!ids) {
        ids = new Set();
        progIdsByInst.set(instId, ids);
      }
      ids.add(prog.id);
      if (!sample.has(instId)) {
        sample.set(instId, { id: prog.id, name: prog.name || prog.id, bank: bankId });
      }
    }
  }
  _uniqueInstToTritonProg = new Map();
  _tritonIdToUniqueInst = new Map();
  for (const [instId, ids] of progIdsByInst.entries()) {
    if (ids.size !== 1) continue;
    const prog = sample.get(instId);
    if (!prog) continue;
    _uniqueInstToTritonProg.set(instId, prog);
    _tritonIdToUniqueInst.set(prog.id, instId);
  }
}

/**
 * Return legacy/alias FX memory keys so FX saved before canonicalization
 * (e.g. under inst:* or stale synth:*) still recalls automatically.
 *
 * @param {string} primaryKey
 * @returns {string[]}
 */
export function resolveFallbackFxPatchKeys(primaryKey) {
  if (!primaryKey || typeof primaryKey !== "string") return [];
  ensureTritonInstMaps();
  if (primaryKey.startsWith("triton:")) {
    const progId = primaryKey.slice(7);
    const instId = _tritonIdToUniqueInst?.get(progId);
    return instId ? [`inst:${instId}`, `synth:${instId}`] : [];
  }
  if (primaryKey.startsWith("inst:")) {
    const instId = primaryKey.slice(5);
    return instId ? [`synth:${instId}`] : [];
  }
  return [];
}

let _syncingRuntime = false;
/** @type {ReturnType<typeof setTimeout> | null} */
let _liveEditTimer = null;
/** @type {string | null} */
let _pendingEditKey = null;
let _lifecycleHooksBound = false;

function cancelPendingLiveFxEdit() {
  if (_liveEditTimer !== null) {
    clearTimeout(_liveEditTimer);
    _liveEditTimer = null;
  }
  _pendingEditKey = null;
}

/**
 * Flush any pending debounced live FX edit immediately (only if the active patch
 * key still matches the patch that triggered the edit).
 */
export function flushPendingLiveFxEdit() {
  if (_liveEditTimer === null || !_pendingEditKey) return false;
  const expectedKey = _pendingEditKey;
  cancelPendingLiveFxEdit();
  const controller = ensureBootFxPatchMemory();
  if (!controller) return false;
  return controller.persistLiveEdit(expectedKey);
}

/**
 * Auto-persist live FX knob/toggle/preset edits for the active patch so
 * switching patches on MAIN or restarting the app never forgets the user's mix.
 *
 * @param {{ immediate?: boolean }} [options]
 */
export function notifyLiveFxEdit(options = {}) {
  const controller = ensureBootFxPatchMemory();
  if (!controller) return false;
  const targetKey = controller.key;
  controller.markModified();
  if (options.immediate) {
    cancelPendingLiveFxEdit();
    return controller.persistLiveEdit(targetKey);
  }
  cancelPendingLiveFxEdit();
  _pendingEditKey = targetKey;
  _liveEditTimer = setTimeout(() => {
    const key = _pendingEditKey;
    _liveEditTimer = null;
    _pendingEditKey = null;
    if (key) {
      try {
        ensureBootFxPatchMemory()?.persistLiveEdit(key);
      } catch (_e) {}
    }
  }, 150);
  return true;
}

function bindFlushLifecycleHooks() {
  if (_lifecycleHooksBound || typeof window === "undefined") return;
  _lifecycleHooksBound = true;
  window.addEventListener("beforeunload", () => flushPendingLiveFxEdit());
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) flushPendingLiveFxEdit();
    });
  }
}

/**
 * Resolve the currently active patch identity for FX memory keying.
 * Matches `FxRackUI._currentFxPatchState()` exactly so boot and UI share one key.
 */
export function resolveCurrentFxPatchState() {
  const isCombi = !!(multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi?.id);
  const isVa = !!multiLayerEngine.isTritonVaMode;
  const isSynth = !!multiLayerEngine.isSynthMode;
  const triton = getComponent("tritonConsole");
  // Only use Triton program identity when NOT in Combi or VA mode — otherwise
  // a stale triton.activeProg hijacks every Combi's FX memory key.
  let tritonProgram =
    !isCombi && !isVa && triton?.activeProg
      ? {
          id: triton.activeProg.id,
          name: triton.activeProg.name,
          bank: triton.activeBankId,
        }
      : null;

  let customPatchId = null;
  if (!tritonProgram && !isCombi && !isVa) {
    try {
      customPatchId = localStorage.getItem("soundgig_active_patch_id") || null;
    } catch (_e) {}
  }

  // Canonicalize Rig/Setlist/HUD single instruments that map 1-to-1 to a unique
  // Triton program (e.g. abletunes_upright <-> A044) so MAIN, RIG, and Setlist
  // always share the exact same FX memory key.
  if (
    !tritonProgram &&
    !isCombi &&
    !isVa &&
    !customPatchId &&
    !isSynth &&
    multiLayerEngine.activeSingleInst
  ) {
    ensureTritonInstMaps();
    const mapped = _uniqueInstToTritonProg?.get(multiLayerEngine.activeSingleInst);
    if (mapped) {
      tritonProgram = mapped;
    }
  }

  // Only pass synthPatchId when truly in Synth mode — otherwise a leftover
  // synthEngine.activePatch hijacks every Rig/Setlist/HUD single instrument.
  const synthPatchId =
    isSynth && !isVa && !isCombi && !tritonProgram
      ? synthEngine.activePatch?.id || null
      : null;

  return {
    tritonProgram,
    isTritonVaMode: isVa,
    activeTritonVaProg: multiLayerEngine.activeTritonVaProg,
    isCombiMode: isCombi,
    activeCombi: multiLayerEngine.activeCombi,
    activeSingleInst: multiLayerEngine.activeSingleInst,
    synthPatchId,
    customPatchId,
  };
}

/**
 * Ensure the shared `FxPatchMemoryController` exists on `audioCore` and that
 * `audioCore.fxRack.onPresetChangeCallback` is wired immediately at boot.
 *
 * @param {{ getIdentity?: () => any, store?: any }} [options]
 * @returns {FxPatchMemoryController | null}
 */
export function ensureBootFxPatchMemory({ getIdentity = resolveCurrentFxPatchState, store } = {}) {
  if (!audioCore.fxRack) audioCore.init();
  if (!audioCore.fxRack) return null;

  if (!audioCore._sharedFxPatchMemory) {
    audioCore._sharedFxPatchMemory = new FxPatchMemoryController({
      fxRack: audioCore.fxRack,
      getIdentity,
      getFallbackKeys: resolveFallbackFxPatchKeys,
      ...(store ? { store } : {}),
    });
  } else {
    if (audioCore._sharedFxPatchMemory.fxRack !== audioCore.fxRack) {
      audioCore._sharedFxPatchMemory.fxRack = audioCore.fxRack;
    }
    if (typeof audioCore._sharedFxPatchMemory.getFallbackKeys !== "function") {
      audioCore._sharedFxPatchMemory.getFallbackKeys = resolveFallbackFxPatchKeys;
    }
  }

  if (!audioCore.fxRack._fxBootCallbackAttached) {
    audioCore.fxRack._fxBootCallbackAttached = true;
    audioCore.fxRack.onPresetChangeCallback = () => {
      syncActivePatchFxMemory({ forceRecall: true });
    };
  }

  bindFlushLifecycleHooks();
  return audioCore._sharedFxPatchMemory;
}

/**
 * Sync the shared per-patch FX memory for the active patch, immediately pushing
 * recalled FX to native Rust (when enabled) and updating the mounted FX tab UI
 * if it has been lazily constructed.
 *
 * @param {{ autoRecall?: boolean, forceRecall?: boolean }} [options]
 * @returns {{ changed: boolean, recalled: boolean, key: string } | null}
 */
export function syncActivePatchFxMemory(options = {}) {
  if (_syncingRuntime) return null;
  _syncingRuntime = true;
  cancelPendingLiveFxEdit();
  try {
    const controller = ensureBootFxPatchMemory();
    if (!controller) return null;
    const result = controller.syncForCurrentPatch({
      autoRecall: options.autoRecall !== false,
      forceRecall: Boolean(options.forceRecall),
    });
    if (result?.recalled && rustBridge.enabled && audioCore.fxRack) {
      rustBridge.syncFxNow(audioCore.fxRack);
    }
    const ui = getComponent("fxRackUI");
    if (ui && typeof ui._renderAfterPatchMemorySync === "function") {
      ui._renderAfterPatchMemorySync(result);
    }
    const triton = getComponent("tritonConsole");
    if (triton && triton.activeSubTab === "IFX/MFX" && typeof triton.syncFxPowerButtons === "function") {
      triton.syncFxPowerButtons();
    }
    return result;
  } finally {
    _syncingRuntime = false;
  }
}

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
import { captureFxSnapshot } from "../audio/fx-rack-snapshot.js";
import { splitPresetStore } from "./split-preset-store.js";
import { FxPatchMemoryController } from "./fx-patch-memory.js";
import { recordSessionEvent } from "./session-timeline.js";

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
/** @type {{ key: string, label: string, snapshot: any, activeEntryId: string | null, now: number } | null} */
let _pendingEdit = null;
let _lifecycleHooksBound = false;

export function cancelPendingLiveFxEdit() {
  if (_liveEditTimer !== null) {
    clearTimeout(_liveEditTimer);
    _liveEditTimer = null;
  }
  _pendingEdit = null;
}

/**
 * Flush any pending debounced live FX edit immediately under the patch key
 * that was active when the knob moved (safe even if a patch switch already started).
 */
export function flushPendingLiveFxEdit() {
  if (!_pendingEdit) return false;
  const pending = _pendingEdit;
  cancelPendingLiveFxEdit();
  const controller = ensureBootFxPatchMemory();
  if (!controller || !pending.snapshot) return false;
  try {
    const saved = controller.store.setWorkingState(
      pending.key,
      pending.label,
      {
        workingSnapshot: pending.snapshot,
        selectedEntryId: pending.activeEntryId,
      },
      pending.now,
    );
    if (saved) recordSessionEvent("fx", `FX settings changed: ${pending.label}`, { patchKey: pending.key });
    return saved;
  } catch (_e) {
    return false;
  }
}

/**
 * Auto-persist live FX knob/toggle/preset edits for the active patch so
 * switching patches on MAIN or restarting the app never forgets the user's mix.
 * Captures the live snapshot eagerly so fast (<150ms) patch switches preserve
 * the user's last tweak under the previous patch key without bleeding into the new one.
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
    const saved = controller.persistLiveEdit(targetKey);
    if (saved) recordSessionEvent("fx", `FX settings changed: ${controller.label}`, { patchKey: targetKey });
    return saved;
  }
  const now = controller.now();
  const snapshot = controller.enabled
    ? captureFxSnapshot(controller.fxRack, now)
    : controller._preOffSnapshot || captureFxSnapshot(controller.fxRack, now);
  cancelPendingLiveFxEdit();
  if (!snapshot) return false;
  _pendingEdit = {
    key: targetKey,
    label: controller.label,
    snapshot,
    activeEntryId: controller.activeEntryId,
    now,
  };
  _liveEditTimer = setTimeout(() => {
    flushPendingLiveFxEdit();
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
  const isSplit = !!multiLayerEngine.isSplitMode;
  const isCombi = !isSplit && !!(multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi?.id);
  const isVa = !isSplit && !!multiLayerEngine.isTritonVaMode;
  const isDual =
    !isSplit &&
    !isCombi &&
    !isVa &&
    Boolean(multiLayerEngine.isDualLayerActive && multiLayerEngine.layers?.[1]?.enabled);
  const isSynth = !isSplit && !isCombi && !isVa && !isDual && !!multiLayerEngine.isSynthMode;
  const triton = getComponent("tritonConsole");
  // Only use Triton program identity when NOT in Split/Dual/Combi/VA mode — otherwise
  // a stale triton.activeProg hijacks those patches' FX memory keys.
  let tritonProgram =
    !isSplit && !isDual && !isCombi && !isVa && triton?.activeProg
      ? {
          id: triton.activeProg.id,
          name: triton.activeProg.name,
          bank: triton.activeBankId,
        }
      : null;

  let customPatchId = null;
  if (!tritonProgram && !isSplit && !isDual && !isCombi && !isVa) {
    try {
      customPatchId = localStorage.getItem("soundgig_active_patch_id") || null;
    } catch (_e) {}
  }

  // Canonicalize Rig/Setlist/HUD single instruments that map 1-to-1 to a unique
  // Triton program (e.g. abletunes_upright <-> A044) so MAIN, RIG, and Setlist
  // always share the exact same FX memory key.
  if (
    !tritonProgram &&
    !isSplit &&
    !isDual &&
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
    isSynth && !isSplit && !isDual && !isVa && !isCombi && !tritonProgram
      ? synthEngine.activePatch?.id || null
      : null;

  const lowerZone = isSplit ? multiLayerEngine.splitZones?.lower : null;
  const upperZone = isSplit ? multiLayerEngine.splitZones?.upper : null;
  const splitPresetId = isSplit ? splitPresetStore?.activePresetId || null : null;
  const splitLowerInst = isSplit ? lowerZone?.inst || "current_stack" : null;
  const splitUpperInst = isSplit ? upperZone?.inst || "current_stack" : null;
  const splitLabel = isSplit
    ? `Split: ${lowerZone?.name || splitLowerInst} / ${upperZone?.name || splitUpperInst}`
    : null;

  const layer0Inst = isDual
    ? multiLayerEngine.activeSingleInst || multiLayerEngine.layers?.[0]?.inst || "acoustic_grand_piano"
    : null;
  const layer1Inst = isDual ? multiLayerEngine.layers?.[1]?.inst || null : null;
  const dualLayerKey = isDual && layer1Inst ? `${layer0Inst}+${layer1Inst}` : null;
  const dualLayerLabel = isDual && layer1Inst
    ? `Dual: ${multiLayerEngine.layers?.[0]?.name || layer0Inst} + ${multiLayerEngine.layers?.[1]?.name || layer1Inst}`
    : null;

  return {
    tritonProgram,
    isSplitMode: isSplit,
    splitPresetId,
    splitLowerInst,
    splitUpperInst,
    splitLabel,
    isTritonVaMode: isVa,
    activeTritonVaProg: multiLayerEngine.activeTritonVaProg,
    isCombiMode: isCombi,
    activeCombi: multiLayerEngine.activeCombi,
    isDualLayerActive: isDual,
    dualLayerKey,
    dualLayerLabel,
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

  audioCore._sharedFxPatchMemory._onCancelPendingLiveEdit = cancelPendingLiveFxEdit;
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
  try {
    const controller = ensureBootFxPatchMemory();
    if (!controller) return null;
    if (_pendingEdit) {
      if (controller._suppressNextPresetRecall) {
        cancelPendingLiveFxEdit();
      } else if (_pendingEdit.key !== controller.key) {
        flushPendingLiveFxEdit();
      } else {
        cancelPendingLiveFxEdit();
      }
    }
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

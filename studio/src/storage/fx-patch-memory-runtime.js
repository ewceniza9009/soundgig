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
import { FxPatchMemoryController } from "./fx-patch-memory.js";

let _syncingRuntime = false;

/**
 * Resolve the currently active patch identity for FX memory keying.
 * Matches `FxRackUI._currentFxPatchState()` exactly so boot and UI share one key.
 */
export function resolveCurrentFxPatchState() {
  const isCombi = !!(multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi?.id);
  const isVa = !!multiLayerEngine.isTritonVaMode;
  const triton = getComponent("tritonConsole");
  // Only use Triton program identity when NOT in Combi or VA mode — otherwise
  // a stale triton.activeProg hijacks every Combi's FX memory key.
  const tritonProgram =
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

  return {
    tritonProgram,
    isTritonVaMode: isVa,
    activeTritonVaProg: multiLayerEngine.activeTritonVaProg,
    isCombiMode: isCombi,
    activeCombi: multiLayerEngine.activeCombi,
    activeSingleInst: multiLayerEngine.activeSingleInst,
    synthPatchId: synthEngine.activePatch?.id || null,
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
      ...(store ? { store } : {}),
    });
  } else if (audioCore._sharedFxPatchMemory.fxRack !== audioCore.fxRack) {
    audioCore._sharedFxPatchMemory.fxRack = audioCore.fxRack;
  }

  if (!audioCore.fxRack._fxBootCallbackAttached) {
    audioCore.fxRack._fxBootCallbackAttached = true;
    audioCore.fxRack.onPresetChangeCallback = () => {
      syncActivePatchFxMemory({ forceRecall: true });
    };
  }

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
    return result;
  } finally {
    _syncingRuntime = false;
  }
}

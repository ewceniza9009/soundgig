// @ts-check
/**
 * Control-plane runtime bridge for live Global Undo/Redo.
 *
 * Restores persisted gig state AND live audio/FX engine state in-place
 * (via `rustBridge.syncPatchNow` / `rustBridge.syncFxNow`) without calling
 * `window.location.reload()`. Keeps the 15-step FX Undo stack coherent.
 */

import { audioCore } from "../audio/audio-core.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import {
  applyFxSnapshot,
  captureFxSnapshot,
} from "../audio/fx-rack-snapshot.js";
import { getComponent } from "../components/component-registry.js";
import { registrationManager } from "../components/registration-manager.js";
import { splitPresetStore } from "./split-preset-store.js";
import { setlistStore } from "./setlist-store.js";
import {
  cancelPendingLiveFxEdit,
  ensureBootFxPatchMemory,
  flushPendingLiveFxEdit,
  syncActivePatchFxMemory,
} from "./fx-patch-memory-runtime.js";
import { registerGlobalHistoryBridge } from "./global-history.js";

/**
 * Reloads persisted registration bank/slot selection and bank data in place.
 */
function reloadRegistrationManager() {
  try {
    const savedBank = localStorage.getItem("soundgig_current_reg_bank");
    const savedSlot = Number.parseInt(
      localStorage.getItem("soundgig_current_reg_slot") || "1",
      10,
    );
    const bank =
      savedBank && ["A", "B", "C", "D"].includes(savedBank) ? savedBank : "A";
    const slot =
      Number.isInteger(savedSlot) && savedSlot >= 1 && savedSlot <= 8
        ? savedSlot
        : 1;
    registrationManager.currentBank = bank;
    registrationManager.currentSlot = slot;
    registrationManager.activeBank = bank;
    registrationManager.activeSlot = slot;
    registrationManager.banks = registrationManager.loadBanks();
    registrationManager.syncUi?.();
  } catch {
    // Non-fatal; HUD refresh will pick up whatever is valid.
  }
}

/**
 * Applies persisted gig state (and optional live FX snapshot) in-place
 * without reloading the WebView. Shared by Global Undo/Redo and Local Sync.
 *
 * @param {{
 *   fxSnapshot?: unknown,
 *   toastMessage?: string
 * }} [opts]
 */
export function applyLiveGigStateRestore(opts = {}) {
  const { fxSnapshot = null, toastMessage = "" } = opts;
  const fxRack = audioCore.fxRack;
  let prevFxSnapshot = null;
  try {
    prevFxSnapshot = fxRack ? captureFxSnapshot(fxRack) : null;
  } catch {
    prevFxSnapshot = null;
  }
  let prevKey = null;
  try {
    prevKey = ensureBootFxPatchMemory()?.key || null;
  } catch {
    prevKey = null;
  }

  // Drop pending debounced edits from the previous state so they cannot resurrect.
  try {
    const mle = /** @type {any} */ (multiLayerEngine);
    clearTimeout(mle._sessTimer);
    mle._sessTimer = null;
  } catch {}
  cancelPendingLiveFxEdit();

  // Reload in-memory stores from restored localStorage.
  reloadRegistrationManager();
  try {
    splitPresetStore.load();
  } catch {}
  try {
    setlistStore.songs = setlistStore.load();
  } catch {}
  try {
    ensureBootFxPatchMemory()?.store?.reload?.();
  } catch {}

  // Restore live engine patch/layers/split session in-place.
  try {
    multiLayerEngine.restoreSession();
    if (rustBridge.enabled) {
      rustBridge.syncPatchNow(multiLayerEngine);
    }
  } catch {}

  // Reconcile Triton activeProg BEFORE FX memory recall and HUD display sync
  // so the top HUD combobox (#hud-live-text / #hud-perf-select) never shows stale state.
  try {
    getComponent("tritonConsole")?.reconcileActiveProgFromRestoredState?.();
  } catch {}

  // Restore live FX deterministically (explicit snapshot wins over stored memory).
  const hasExplicitFx = Boolean(fxSnapshot && fxRack);
  try {
    syncActivePatchFxMemory({
      autoRecall: !hasExplicitFx,
      forceRecall: !hasExplicitFx,
    });
  } catch {}
  if (hasExplicitFx && fxRack) {
    try {
      applyFxSnapshot(fxRack, /** @type {any} */ (fxSnapshot));
      if (rustBridge.enabled) {
        rustBridge.syncFxNow(fxRack);
      }
    } catch {}
  }

  let nextKey = null;
  try {
    nextKey = ensureBootFxPatchMemory()?.key || null;
  } catch {
    nextKey = null;
  }

  // Reconcile mounted UI views without reloading the page.
  try {
    const multi = getComponent("multiLayerConsole");
    if (multi) {
      multi.render?.();
      multi.bindEvents?.();
    }
  } catch {}
  try {
    const split = getComponent("splitConsole");
    split?.syncFromEngine?.();
  } catch {}
  try {
    const hud = getComponent("gigHud");
    hud?.refresh?.();
    hud?.syncRegistrationUi?.();
    hud?.syncSoundDisplay?.();
    hud?.syncSetlistMiniTransport?.();
    if (hud?.setlistDrawer?.isOpen) {
      hud.setlistDrawer._renderContents?.();
    }
  } catch {}
  try {
    const fxUi = getComponent("fxRackUI");
    fxUi?.syncAfterGlobalHistoryRestore?.({
      prevKey,
      nextKey,
      prevFxSnapshot,
    });
  } catch {}

  if (toastMessage) {
    try {
      audioCore._diagToast?.(toastMessage);
    } catch {}
  }
  return true;
}

/**
 * Wires live capture & in-place restore into `global-history.js`.
 */
export function installGlobalHistoryRuntime() {
  registerGlobalHistoryBridge({
    flushPendingFx() {
      flushPendingLiveFxEdit();
    },
    flushPendingState() {
      flushPendingLiveFxEdit();
      try {
        const mle = /** @type {any} */ (multiLayerEngine);
        clearTimeout(mle._sessTimer);
        mle._sessTimer = null;
        mle.saveSessionNow?.();
      } catch {}
    },
    captureFx() {
      try {
        return audioCore.fxRack ? captureFxSnapshot(audioCore.fxRack) : null;
      } catch {
        return null;
      }
    },
    applyState(target, direction) {
      return applyLiveGigStateRestore({
        fxSnapshot: target?.fxSnapshot ?? null,
        toastMessage:
          direction === "undo"
            ? "↶ Undid last gig change"
            : "↷ Redid gig change",
      });
    },
  });
}

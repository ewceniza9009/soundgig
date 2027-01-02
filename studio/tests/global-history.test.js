import { describe, expect, it, afterEach } from "vitest";
import {
  GLOBAL_HISTORY_KEY,
  getGlobalHistoryStatus,
  initializeGlobalHistory,
  isGlobalHistoryRestoring,
  pushGlobalHistoryState,
  registerGlobalHistoryBridge,
  stepGlobalHistory,
} from "../src/storage/global-history.js";
import {
  FX_PATCH_MEMORY_KEY,
  FxPatchMemoryStore,
} from "../src/storage/fx-patch-memory.js";
import { FxRackUI } from "../src/components/fx-rack-ui.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

describe("Global Undo/Redo history", () => {
  afterEach(() => {
    registerGlobalHistoryBridge(null);
  });

  it("captures gig and FX-memory state and restores undo/redo snapshots", () => {
    const storage = memoryStorage();
    storage.setItem("soundgig_session_v1", "initial session");
    storage.setItem("soundgig_patch_fx_memories_v1", "initial fx");
    initializeGlobalHistory(storage);

    storage.setItem("soundgig_session_v1", "updated session");
    storage.setItem("soundgig_patch_fx_memories_v1", "updated fx");
    pushGlobalHistoryState(storage);
    expect(getGlobalHistoryStatus(storage)).toMatchObject({ canUndo: true, canRedo: false });

    let reloads = 0;
    expect(stepGlobalHistory("undo", storage, () => { reloads += 1; })).toBe(true);
    expect(storage.getItem("soundgig_session_v1")).toBe("initial session");
    expect(storage.getItem("soundgig_patch_fx_memories_v1")).toBe("initial fx");
    expect(getGlobalHistoryStatus(storage)).toMatchObject({ canUndo: false, canRedo: true });

    expect(stepGlobalHistory("redo", storage, () => { reloads += 1; })).toBe(true);
    expect(storage.getItem("soundgig_session_v1")).toBe("updated session");
    expect(reloads).toBe(2);
    expect(storage.getItem(GLOBAL_HISTORY_KEY)).toBeTruthy();
  });

  it("flushes pending FX, captures live fxSnapshot diffs, and restores in-place with zero reload", () => {
    const storage = memoryStorage();
    let flushes = 0;
    let currentFx = { reverb: 0.2 };
    const applied = [];

    registerGlobalHistoryBridge({
      flushPendingFx: () => { flushes += 1; },
      captureFx: () => ({ ...currentFx }),
      applyState: (target, direction) => {
        expect(isGlobalHistoryRestoring()).toBe(true);
        // Simulate a session mutation/push during restore — must NOT wipe Redo stack.
        pushGlobalHistoryState(storage);
        applied.push({ direction, fxSnapshot: target.fxSnapshot });
        currentFx = { ...target.fxSnapshot };
        return true;
      },
    });

    initializeGlobalHistory(storage);
    // Pure live FX edit (no localStorage change) still creates a distinct history entry.
    currentFx = { reverb: 0.75 };
    const afterFx = pushGlobalHistoryState(storage);
    expect(afterFx).toMatchObject({ canUndo: true, canRedo: false, length: 2 });
    expect(flushes).toBeGreaterThanOrEqual(2);

    // Undo restores in-place without reloading and keeps Redo intact.
    expect(stepGlobalHistory("undo", storage)).toBe(true);
    expect(isGlobalHistoryRestoring()).toBe(false);
    expect(currentFx).toEqual({ reverb: 0.2 });
    expect(getGlobalHistoryStatus(storage)).toMatchObject({ canUndo: false, canRedo: true });

    // Redo restores the FX edit in-place.
    expect(stepGlobalHistory("redo", storage)).toBe(true);
    expect(currentFx).toEqual({ reverb: 0.75 });
    expect(applied).toEqual([
      { direction: "undo", fxSnapshot: { reverb: 0.2 } },
      { direction: "redo", fxSnapshot: { reverb: 0.75 } },
    ]);
  });

  it("reloads FxPatchMemoryStore in place after storage restore", () => {
    const storage = memoryStorage();
    const store = new FxPatchMemoryStore(storage);
    const snap = {
      schema: 1,
      capturedAt: 1000,
      presetTrim: 1,
      effects: { reverb: { enabled: true, params: { mix: 0.5 } } },
    };
    expect(store.save("triton:A001", "Stage Verb", snap, 100)).toBe(true);
    const savedRaw = storage.getItem(FX_PATCH_MEMORY_KEY);

    // Simulate Global Undo wiping storage back to empty state.
    storage.removeItem(FX_PATCH_MEMORY_KEY);
    store.reload();
    expect(store.history("triton:A001")).toEqual([]);

    // Simulate Global Redo restoring the raw snapshot.
    storage.setItem(FX_PATCH_MEMORY_KEY, savedRaw);
    store.reload();
    expect(store.history("triton:A001")[0]?.label).toBe("Stage Verb");
  });

  it("reconciles FxRackUI 15-step FX Undo stack across same-patch vs cross-patch restores", () => {
    const rack = Object.create(FxRackUI.prototype);
    rack._undoStack = [{ id: "old" }];
    rack._updateUndoButton = () => {};
    rack._syncUiFromRack = () => {};
    rack._syncFxPatchMemory = () => {};

    // Same-patch restore preserves previous live FX snapshot for fine-grained undo.
    rack.syncAfterGlobalHistoryRestore({
      prevKey: "triton:A001",
      nextKey: "triton:A001",
      prevFxSnapshot: { id: "before-global-undo" },
    });
    expect(rack._undoStack).toEqual([{ id: "old" }, { id: "before-global-undo" }]);

    // Cross-patch restore clears FX undo stack so snapshots never leak to another patch.
    rack.syncAfterGlobalHistoryRestore({
      prevKey: "triton:A001",
      nextKey: "combi:ballad_master",
      prevFxSnapshot: { id: "stale" },
    });
    expect(rack._undoStack).toEqual([]);
  });

  it("flushes pending state and round-trips Triton active program & patch keys", () => {
    const storage = memoryStorage();
    let flushStateCalls = 0;
    let flushFxCalls = 0;
    registerGlobalHistoryBridge({
      flushPendingFx: () => { flushFxCalls += 1; },
      flushPendingState: () => {
        flushStateCalls += 1;
        // Simulate flushing a debounced session write right before capture.
        if (!storage.getItem("soundgig_session_v1")) {
          storage.setItem("soundgig_session_v1", "flushed-initial");
        }
      },
      captureFx: () => null,
      applyState: () => true,
    });

    storage.setItem("soundgig_triton_active_bank", "USER_A");
    storage.setItem("soundgig_triton_active_prog_id", "A001");
    storage.setItem("soundgig_active_patch_id", "custom:1");
    initializeGlobalHistory(storage);
    expect(flushStateCalls).toBe(1);
    expect(flushFxCalls).toBe(0);

    storage.setItem("soundgig_session_v1", "second-session");
    storage.setItem("soundgig_triton_active_bank", "COMBI");
    storage.setItem("soundgig_triton_active_prog_id", "ballad_master");
    storage.removeItem("soundgig_active_patch_id");
    pushGlobalHistoryState(storage);

    expect(stepGlobalHistory("undo", storage)).toBe(true);
    expect(storage.getItem("soundgig_session_v1")).toBe("flushed-initial");
    expect(storage.getItem("soundgig_triton_active_bank")).toBe("USER_A");
    expect(storage.getItem("soundgig_triton_active_prog_id")).toBe("A001");
    expect(storage.getItem("soundgig_active_patch_id")).toBe("custom:1");

    expect(stepGlobalHistory("redo", storage)).toBe(true);
    expect(storage.getItem("soundgig_session_v1")).toBe("second-session");
    expect(storage.getItem("soundgig_triton_active_bank")).toBe("COMBI");
    expect(storage.getItem("soundgig_triton_active_prog_id")).toBe("ballad_master");
    expect(storage.getItem("soundgig_active_patch_id")).toBeNull();
  });

  it("clears stale activeCombi on restoreSession and reconciles Triton before HUD sync", async () => {
    const prevLocalStorage = globalThis.localStorage;
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    const storage = memoryStorage();
    globalThis.localStorage = storage;
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      activeElement: null,
    };
    globalThis.window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      localStorage: storage,
    };
    let multiLayerEngine = null;
    let registerComponent = null;
    let audioCore = null;
    let prevInit = null;
    let prevSyncLayerFx = null;
    let prevAudioInit = null;

    try {
      ({ multiLayerEngine } = await import("../src/audio/multi-layer-engine.js"));
      ({ registerComponent } = await import("../src/components/component-registry.js"));
      ({ audioCore } = await import("../src/audio/audio-core.js"));
      const { applyLiveGigStateRestore } = await import("../src/storage/global-history-runtime.js");
      prevInit = multiLayerEngine.init;
      prevSyncLayerFx = multiLayerEngine.syncLayerFx;
      prevAudioInit = audioCore.init;
      multiLayerEngine.init = () => {};
      multiLayerEngine.syncLayerFx = () => {};
      audioCore.init = () => {};

      const layers = [
        { inst: "acoustic_grand_piano", enabled: true, gain: 1, pan: 0, oct: 0 },
        { inst: "string_ensemble_1", enabled: false, gain: 0.5, pan: 0, oct: 0 },
        { inst: "synth_pad_2", enabled: false, gain: 0.5, pan: 0, oct: 0 },
        { inst: "electric_bass_finger", enabled: false, gain: 0.5, pan: 0, oct: 0 },
      ];
      storage.setItem(
        "soundgig_session_v1",
        JSON.stringify({
          layers,
          isCombiMode: false,
          activeCombiId: null,
          activeSingleInst: "electric_piano_1",
          isTritonVaMode: false,
        }),
      );
      multiLayerEngine.isCombiMode = true;
      multiLayerEngine.activeCombi = { id: "stale_combi", name: "Stale Combi" };
      const callOrder = [];
      registerComponent("tritonConsole", {
        activeProg: { id: "OLD", name: "Old Prog" },
        reconcileActiveProgFromRestoredState() {
          callOrder.push("reconcile");
          this.activeProg = null;
        },
      });
      registerComponent("multiLayerConsole", {
        render() {
          callOrder.push("multiRender");
        },
        bindEvents() {
          callOrder.push("multiBindEvents");
        },
      });
      registerComponent("gigHud", {
        refresh() {},
        syncRegistrationUi() {},
        syncSetlistMiniTransport() {},
        syncSoundDisplay() {
          callOrder.push("hudSync");
        },
      });

      applyLiveGigStateRestore();

      expect(multiLayerEngine.isCombiMode).toBe(false);
      expect(multiLayerEngine.activeCombi).toBeNull();
      expect(callOrder.indexOf("reconcile")).toBeGreaterThanOrEqual(0);
      expect(callOrder.indexOf("hudSync")).toBeGreaterThan(callOrder.indexOf("reconcile"));
      const renderIdx = callOrder.indexOf("multiRender");
      expect(renderIdx).toBeGreaterThanOrEqual(0);
      expect(callOrder.indexOf("multiBindEvents")).toBe(renderIdx + 1);
    } finally {
      if (registerComponent) {
        registerComponent("multiLayerConsole", null);
        registerComponent("tritonConsole", null);
        registerComponent("gigHud", null);
      }
      if (multiLayerEngine && prevInit) multiLayerEngine.init = prevInit;
      if (multiLayerEngine && prevSyncLayerFx) multiLayerEngine.syncLayerFx = prevSyncLayerFx;
      if (audioCore && prevAudioInit) audioCore.init = prevAudioInit;
      globalThis.localStorage = prevLocalStorage;
      globalThis.document = prevDocument;
      globalThis.window = prevWindow;
    }
  });
});

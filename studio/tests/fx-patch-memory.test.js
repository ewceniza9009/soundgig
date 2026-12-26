import { describe, it, expect, vi } from "vitest";
import {
  FxPatchMemoryController,
  FxPatchMemoryStorageError,
  FxPatchMemoryStore,
  FX_PATCH_MEMORY_KEY,
  resolveFxPatchKey,
} from "../src/storage/fx-patch-memory.js";

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function fakeEffect(values, setters) {
  const effect = { ...values, enabled: true, setBypass: vi.fn((bypassed) => {
    effect.enabled = !bypassed;
  }) };
  for (const [name, prop] of Object.entries(setters)) {
    effect[name] = vi.fn((value) => {
      effect[prop] = value;
    });
  }
  return effect;
}

function fakeRack() {
  const rack = {
    presetTrimNode: { gain: { value: 1 } },
    setPresetTrim: vi.fn(),
    beginFxStateUpdate: vi.fn(),
    endFxStateUpdate: vi.fn(),
    beginProgramFxUpdate: vi.fn(),
    endProgramFxUpdate: vi.fn(),
    resetAllEffects: vi.fn(),
    compressor: fakeEffect(
      { threshold: -12, ratio: 3, mix: 0.7 },
      { setThreshold: "threshold", setRatio: "ratio", setMix: "mix" },
    ),
    reverb: fakeEffect(
      { decay: 1.8, mix: 0.28 },
      { setDecay: "decay", setMix: "mix" },
    ),
    masterEq: fakeEffect(
      { lowDb: 0, midDb: 0, highDb: 0 },
      { setLowGain: "lowDb", setMidGain: "midDb", setHighGain: "highDb" },
    ),
  };
  rack._chainEffects = [rack.compressor, rack.reverb];
  return rack;
}

describe("per-patch FX memory", () => {
  it("keys Triton programs by user-facing identity, not internal instrument", () => {
    expect(resolveFxPatchKey({
      tritonProgram: { id: "A025", name: "Phantom Of Tine" },
      activeSingleInst: "eos_tx816",
    })).toBe("triton:A025");

    expect(resolveFxPatchKey({ activeSingleInst: "eos_tx816" })).toBe("inst:eos_tx816");
    expect(resolveFxPatchKey({ isCombiMode: true, activeCombi: { id: "tokyo_city_pop" } }))
      .toBe("combi:tokyo_city_pop");
    expect(resolveFxPatchKey({ customPatchId: "custom-7" })).toBe("custom:custom-7");
    expect(resolveFxPatchKey({})).toBe("default");
  });

  it("stores and isolates one snapshot per patch key", () => {
    const storage = fakeStorage();
    const store = new FxPatchMemoryStore(storage);
    const rack = fakeRack();

    rack.compressor.threshold = -20;
    store.save("triton:A025", "Phantom Of Tine", captureSnapshot(rack), 1000);

    rack.compressor.threshold = -6;
    store.save("triton:A044", "Abletunes Upright Studio", captureSnapshot(rack), 2000);

    expect(store.load("triton:A025").effects.compressor.params.threshold).toBe(-20);
    expect(store.load("triton:A044").effects.compressor.params.threshold).toBe(-6);
    expect(store.has("triton:A025")).toBe(true);
    expect(store.clear("triton:A025")).toBe(true);
    expect(store.has("triton:A025")).toBe(false);

    const persisted = JSON.parse(storage.getItem(FX_PATCH_MEMORY_KEY));
    expect(persisted.version).toBe(2);
    expect(Object.keys(persisted.patches)).toEqual(["triton:A044"]);
  });

  it("migrates the existing single saved snapshot into version history", () => {
    const storage = fakeStorage();
    const rack = fakeRack();
    rack.compressor.threshold = -19;
    storage.setItem(FX_PATCH_MEMORY_KEY, JSON.stringify({
      version: 1,
      patches: {
        "triton:A025": {
          label: "Phantom Of Tine",
          snapshot: captureSnapshot(rack),
          updatedAt: 1000,
        },
      },
    }));

    const store = new FxPatchMemoryStore(storage);
    expect(store.history("triton:A025")).toHaveLength(1);
    expect(store.history("triton:A025")[0]).toMatchObject({
      id: "legacy-1000",
      label: "Phantom Of Tine",
      createdAt: 1000,
      retained: false,
    });
    expect(store.load("triton:A025").effects.compressor.params.threshold).toBe(-19);

    store.save("triton:A025", "New take", captureSnapshot(rack), 2000);
    expect(JSON.parse(storage.getItem(FX_PATCH_MEMORY_KEY)).version).toBe(2);
    expect(store.history("triton:A025").map((entry) => entry.label))
      .toEqual(["New take", "Phantom Of Tine"]);
  });

  it("caps unretained versions while preserving kept entries", () => {
    const store = new FxPatchMemoryStore(fakeStorage());
    const rack = fakeRack();

    for (let i = 0; i < 21; i += 1) {
      store.save("triton:A025", `Version ${i}`, captureSnapshot(rack), i + 1);
    }
    expect(store.history("triton:A025")).toHaveLength(20);
    expect(store.history("triton:A025").some((entry) => entry.label === "Version 0"))
      .toBe(false);

    const keptId = store.history("triton:A025")[5].id;
    expect(store.setRetained("triton:A025", keptId, true)).toBe(true);
    for (let i = 21; i < 43; i += 1) {
      store.save("triton:A025", `Version ${i}`, captureSnapshot(rack), i + 1);
    }

    const history = store.history("triton:A025");
    expect(history).toHaveLength(21);
    expect(history.find((entry) => entry.id === keptId).retained).toBe(true);
    expect(history.filter((entry) => !entry.retained)).toHaveLength(20);

    expect(store.setRetained("triton:A025", keptId, false)).toBe(true);
    expect(store.history("triton:A025")).toHaveLength(20);
    expect(store.history("triton:A025").some((entry) => entry.id === keptId)).toBe(false);
  });

  it("restores a selected version and deletion leaves active FX untouched", () => {
    const store = new FxPatchMemoryStore(fakeStorage());
    const rack = fakeRack();
    const controller = new FxPatchMemoryController({
      fxRack: rack,
      store,
      getIdentity: () => ({ tritonProgram: { id: "A025", name: "Phantom Of Tine" } }),
      now: (() => {
        let now = 1000;
        return () => (now += 1000);
      })(),
    });

    rack.compressor.threshold = -19;
    controller.save("Warm");
    rack.compressor.threshold = -8;
    controller.save("Bright");
    const [newest, oldest] = controller.history;

    expect(controller.restoreHistory(oldest.id)).toBe(true);
    expect(rack.compressor.threshold).toBe(-19);

    rack.compressor.threshold = -3;
    expect(controller.deleteHistory(newest.id)).toBe(true);
    expect(rack.compressor.threshold).toBe(-3);
    expect(controller.history.map((entry) => entry.id)).toEqual([oldest.id]);
    expect(store.load(controller.key).effects.compressor.params.threshold).toBe(-19);
  });

  it("reports storage write failures without changing in-memory history", () => {
    const storage = fakeStorage();
    const store = new FxPatchMemoryStore(storage);
    const rack = fakeRack();
    store.save("triton:A025", "Original", captureSnapshot(rack), 1000);
    const before = store.history("triton:A025");
    storage.setItem = () => {
      throw new Error("quota exceeded");
    };

    expect(() => store.save("triton:A025", "Failed", captureSnapshot(rack), 2000))
      .toThrow(FxPatchMemoryStorageError);
    expect(store.history("triton:A025")).toEqual(before);
    expect(() => store.setRetained("triton:A025", before[0].id, true))
      .toThrow(FxPatchMemoryStorageError);
    expect(store.history("triton:A025")[0].retained).toBe(false);
  });

  it("does not overwrite history when storage reads fail", () => {
    const storage = fakeStorage();
    storage.setItem = vi.fn();
    storage.getItem = () => {
      throw new Error("storage denied");
    };
    const store = new FxPatchMemoryStore(storage);

    expect(() => store.save("triton:A025", "Unsaved", captureSnapshot(fakeRack()), 1000))
      .toThrow("Could not read existing FX history");
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("preserves retained patches at the overall patch limit and reports when full", () => {
    const store = new FxPatchMemoryStore(fakeStorage());
    const rack = fakeRack();
    for (let i = 0; i < 50; i += 1) {
      store.save(`patch-${i}`, `Patch ${i}`, captureSnapshot(rack), i + 1);
    }
    const retainedId = store.history("patch-0")[0].id;
    store.setRetained("patch-0", retainedId, true);

    store.save("patch-50", "Patch 50", captureSnapshot(rack), 100);
    expect(store.has("patch-0")).toBe(true);
    expect(store.has("patch-1")).toBe(false);
    expect(store.has("patch-50")).toBe(true);

    for (let i = 2; i <= 50; i += 1) {
      const id = store.history(`patch-${i}`)[0].id;
      store.setRetained(`patch-${i}`, id, true);
    }
    const before = store.has("patch-51");
    expect(() => store.save("patch-51", "Patch 51", captureSnapshot(rack), 200))
      .toThrow(FxPatchMemoryStorageError);
    expect(store.has("patch-51")).toBe(before);
    expect(store.has("patch-0")).toBe(true);
  });

  it("falls back safely on corrupt persisted data", () => {
    const storage = fakeStorage();
    storage.setItem(FX_PATCH_MEMORY_KEY, "{not-json");
    const store = new FxPatchMemoryStore(storage);

    expect(store.load("triton:A025")).toBeNull();
    expect(store.has("triton:A025")).toBe(false);
  });

  it("recalls the correct patch after switching identities", () => {
    const store = new FxPatchMemoryStore(fakeStorage());
    let identity = { tritonProgram: { id: "A025", name: "Phantom Of Tine" } };
    const rackA = fakeRack();
    rackA.compressor.threshold = -14;
    rackA.reverb.mix = 0.39;

    const controllerA = new FxPatchMemoryController({
      fxRack: rackA,
      store,
      getIdentity: () => identity,
      now: () => 1000,
    });
    expect(controllerA.save()).toBe(true);

    identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
    const rackB = fakeRack();
    rackB.compressor.threshold = -3;
    const controllerB = new FxPatchMemoryController({
      fxRack: rackB,
      store,
      getIdentity: () => identity,
      now: () => 2000,
    });
    controllerB.save();

    identity = { tritonProgram: { id: "A025", name: "Phantom Of Tine" } };
    rackA.compressor.threshold = -50;
    rackA.reverb.mix = 0.05;
    expect(controllerA.recall()).toBe(true);

    expect(rackA.compressor.threshold).toBe(-14);
    expect(rackA.reverb.mix).toBe(0.39);
  });

  it("FX off/on is non-destructive and reset uses the clean baseline", () => {
    const store = new FxPatchMemoryStore(fakeStorage());
    const rack = fakeRack();
    rack.compressor.threshold = -16;
    rack.reverb.mix = 0.31;
    const controller = new FxPatchMemoryController({
      fxRack: rack,
      store,
      getIdentity: () => ({ tritonProgram: { id: "A025", name: "Phantom Of Tine" } }),
      now: () => 1000,
    });

    expect(controller.setEnabled(false)).toBe(false);
    expect(rack.compressor.enabled).toBe(false);
    expect(rack.reverb.enabled).toBe(false);
    expect(rack.compressor.threshold).toBe(-16);
    expect(rack.reverb.mix).toBe(0.31);
    expect(controller.chipText).toBe("PATCH FX: OFF");

    expect(controller.setEnabled(true)).toBe(true);
    expect(rack.compressor.enabled).toBe(true);
    expect(rack.reverb.enabled).toBe(true);
    expect(rack.compressor.threshold).toBe(-16);
    expect(rack.reverb.mix).toBe(0.31);

    controller.reset();
    expect(rack.beginProgramFxUpdate).toHaveBeenCalledTimes(1);
    expect(rack.endProgramFxUpdate).toHaveBeenCalledTimes(1);
  });

  it("clears stale OFF state on patch switch and auto-recalls saved FX on return or app reopen", () => {
    const storage = fakeStorage();
    const store = new FxPatchMemoryStore(storage);
    let identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
    const rack = fakeRack();
    const controller = new FxPatchMemoryController({
      fxRack: rack,
      store,
      getIdentity: () => identity,
      now: () => 5000,
    });

    // Save custom FX on A044, then toggle FX OFF
    rack.reverb.mix = 0.44;
    rack.compressor.threshold = -15;
    controller.save("Warm Upright");
    controller.setEnabled(false);
    expect(controller.enabled).toBe(false);

    // Switch to another unsaved patch B001: OFF state and pre-off snapshot must clear
    identity = { tritonProgram: { id: "B001", name: "Clean Grand" } };
    rack.reverb.mix = 0.12;
    const sw1 = controller.syncForCurrentPatch();
    expect(sw1).toEqual({ changed: true, recalled: false, key: "triton:B001" });
    expect(controller.enabled).toBe(true);
    expect(rack.reverb.mix).toBe(0.12);

    // Switch back to A044: saved FX auto-recalls
    identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
    const sw2 = controller.syncForCurrentPatch();
    expect(sw2).toEqual({ changed: true, recalled: true, key: "triton:A044" });
    expect(rack.reverb.mix).toBe(0.44);
    expect(rack.compressor.threshold).toBe(-15);

    // Simulate closing and reopening the app with a fresh store + controller
    const reopenedRack = fakeRack();
    reopenedRack.reverb.mix = 0.1;
    const reopenedController = new FxPatchMemoryController({
      fxRack: reopenedRack,
      store: new FxPatchMemoryStore(storage),
      getIdentity: () => identity,
    });
    const bootSync = reopenedController.syncForCurrentPatch();
    expect(bootSync).toEqual({ changed: true, recalled: true, key: "triton:A044" });
    expect(reopenedRack.reverb.mix).toBe(0.44);
    expect(reopenedRack.compressor.threshold).toBe(-15);
  });

  it("supports editing (update + rename) saved settings and enforces strict patch isolation on switch", () => {
    const storage = fakeStorage();
    const store = new FxPatchMemoryStore(storage);
    let identity = { tritonProgram: { id: "A025", name: "Phantom Of Tine" } };
    const rack = fakeRack();
    let tick = 1000;
    const controller = new FxPatchMemoryController({
      fxRack: rack,
      store,
      getIdentity: () => identity,
      now: () => (tick += 1000),
    });

    rack.reverb.mix = 0.22;
    expect(controller.save("Warm Studio")).toBe(true);
    const savedId = controller.history[0].id;
    expect(controller.activeEntryId).toBe(savedId);
    expect(controller.dirty).toBe(false);
    expect(controller.chipText).toBe("PATCH FX: SAVED");

    // Tweaking a knob marks modified
    rack.reverb.mix = 0.48;
    controller.markModified();
    expect(controller.dirty).toBe(true);
    expect(controller.chipText).toBe("PATCH FX: MODIFIED");

    // Updating overwrites the existing saved setting in place
    expect(controller.updateHistory(savedId, "triton:A025")).toBe(true);
    expect(controller.history).toHaveLength(1);
    expect(controller.history[0].snapshot.effects.reverb.params.mix).toBe(0.48);
    expect(controller.dirty).toBe(false);

    // Renaming updates the label cleanly
    expect(controller.renameHistory(savedId, "Lush Hall", "triton:A025")).toBe(true);
    expect(controller.history[0].label).toBe("Lush Hall");

    // Switching to another patch clears activeEntryId, dirty, and never leaks A025 history
    identity = { tritonProgram: { id: "B001", name: "Techno Rock Organ" } };
    const sw = controller.syncForCurrentPatch();
    expect(sw).toEqual({ changed: true, recalled: false, key: "triton:B001" });
    expect(controller.history).toHaveLength(0);
    expect(controller.activeEntryId).toBeNull();
    expect(controller.dirty).toBe(false);
    expect(controller.chipText).toBe("PATCH FX: FACTORY");

    // Stale async modal actions targeting the previous patch key are rejected
    expect(controller.save("Stale Save", "triton:A025")).toBe(false);
    expect(controller.updateHistory(savedId, "triton:A025")).toBe(false);
    expect(controller.renameHistory(savedId, "Stale Rename", "triton:A025")).toBe(false);
    expect(controller.deleteHistory(savedId, "triton:A025")).toBe(false);
    expect(store.history("triton:A025")[0].label).toBe("Lush Hall");
    expect(store.history("triton:B001")).toHaveLength(0);
  });

  it("forceRecall re-applies saved FX on same-patch re-select while normal sync preserves unsaved tweaks and reset stays clean", () => {
    const store = new FxPatchMemoryStore(fakeStorage());
    const identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
    const rack = fakeRack();
    rack.beginProgramFxUpdate.mockImplementation(() => {
      rack.reverb.mix = 0.08;
      rack.compressor.threshold = 0;
    });
    const controller = new FxPatchMemoryController({
      fxRack: rack,
      store,
      getIdentity: () => identity,
      now: () => 1000,
    });
    rack.endProgramFxUpdate.mockImplementation(() => {
      controller.syncForCurrentPatch({ forceRecall: true });
    });

    rack.reverb.mix = 0.45;
    rack.compressor.threshold = -18;
    expect(controller.save("My Upright")).toBe(true);

    // Live unsaved edit + FX tab open (forceRecall: false) must preserve the edit
    rack.reverb.mix = 0.62;
    controller.markModified();
    const tabOpen = controller.syncForCurrentPatch({ forceRecall: false });
    expect(tabOpen).toEqual({ changed: false, recalled: false, key: "triton:A044" });
    expect(rack.reverb.mix).toBe(0.62);

    // Same-patch re-selection wipes factory FX -> forceRecall restores saved FX
    rack.reverb.mix = 0.12;
    rack.compressor.threshold = -4;
    const reselect = controller.syncForCurrentPatch({ forceRecall: true });
    expect(reselect).toEqual({ changed: false, recalled: true, key: "triton:A044" });
    expect(rack.reverb.mix).toBe(0.45);
    expect(rack.compressor.threshold).toBe(-18);

    // Explicit Reset must stay at clean factory baseline (no auto-recall override)
    controller.reset();
    expect(rack.reverb.mix).toBe(0.08);
    expect(rack.compressor.threshold).toBe(0);
    expect(controller.activeEntryId).toBeNull();
  });

  it("auto-recalls saved FX via boot runtime coordinator without mounting FxRackUI", async () => {
    const { audioCore } = await import("../src/audio/audio-core.js");
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const { ensureBootFxPatchMemory } = await import("../src/storage/fx-patch-memory-runtime.js");

    const origFxRack = audioCore.fxRack;
    const origShared = audioCore._sharedFxPatchMemory;
    const origBridgeEnabled = rustBridge.enabled;
    const syncSpy = vi.spyOn(rustBridge, "syncFxNow").mockImplementation(() => {});

    try {
      const rack = fakeRack();
      const store = new FxPatchMemoryStore(fakeStorage());
      let identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
      audioCore.fxRack = rack;
      audioCore._sharedFxPatchMemory = null;
      rustBridge.enabled = true;

      const controller = ensureBootFxPatchMemory({ getIdentity: () => identity, store });
      expect(controller).toBeTruthy();

      // Save custom FX for Abletunes Upright Studio
      rack.reverb.mix = 0.51;
      rack.compressor.threshold = -17;
      expect(controller.save("Studio Mix")).toBe(true);

      // Simulate preset change wiping the rack to factory values (FX tab never opened!)
      rack.reverb.mix = 0.1;
      rack.compressor.threshold = -2;
      syncSpy.mockClear();
      audioCore.fxRack.onPresetChangeCallback();

      expect(rack.reverb.mix).toBe(0.51);
      expect(rack.compressor.threshold).toBe(-17);
      expect(syncSpy).toHaveBeenCalledWith(rack);
    } finally {
      syncSpy.mockRestore();
      audioCore.fxRack = origFxRack;
      audioCore._sharedFxPatchMemory = origShared;
      rustBridge.enabled = origBridgeEnabled;
    }
  });

  it("auto-persists unsaved live FX edits across MAIN patch switches and app restart", async () => {
    const { audioCore } = await import("../src/audio/audio-core.js");
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const { ensureBootFxPatchMemory, notifyLiveFxEdit } = await import("../src/storage/fx-patch-memory-runtime.js");

    const origFxRack = audioCore.fxRack;
    const origShared = audioCore._sharedFxPatchMemory;
    const origBridgeEnabled = rustBridge.enabled;
    const syncSpy = vi.spyOn(rustBridge, "syncFxNow").mockImplementation(() => {});

    try {
      const storage = fakeStorage();
      const rack = fakeRack();
      let identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
      audioCore.fxRack = rack;
      audioCore._sharedFxPatchMemory = null;
      rustBridge.enabled = true;

      const controller = ensureBootFxPatchMemory({
        getIdentity: () => identity,
        store: new FxPatchMemoryStore(storage),
      });
      // Initial sync on A044 (no saved history yet)
      expect(controller.syncForCurrentPatch()).toEqual({
        changed: true,
        recalled: false,
        key: "triton:A044",
      });

      // User tweaks FX knobs on A044 WITHOUT clicking SAVE NEW
      rack.reverb.mix = 0.63;
      rack.compressor.threshold = -22;
      rack.masterEq.lowDb = 3.5;
      notifyLiveFxEdit({ immediate: true });
      expect(controller.chipText).toBe("PATCH FX: CUSTOM");

      // Switch to Patch B on MAIN tab (wipes rack to B's factory FX)
      identity = { tritonProgram: { id: "B002", name: "Stage EP" } };
      rack.reverb.mix = 0.14;
      rack.compressor.threshold = -6;
      rack.masterEq.lowDb = 0;
      audioCore.fxRack.onPresetChangeCallback();
      expect(rack.reverb.mix).toBe(0.14);

      // Switch back to A044 -> unsaved live FX auto-recalls and pushes to native Rust immediately
      identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
      rack.reverb.mix = 0.12;
      rack.compressor.threshold = -4;
      rack.masterEq.lowDb = 0;
      syncSpy.mockClear();
      audioCore.fxRack.onPresetChangeCallback();
      expect(rack.reverb.mix).toBe(0.63);
      expect(rack.compressor.threshold).toBe(-22);
      expect(rack.masterEq.lowDb).toBe(3.5);
      expect(syncSpy).toHaveBeenCalledWith(rack);

      // Restart simulation: fresh store & controller must still recall A044's working mix
      const restartedRack = fakeRack();
      restartedRack.reverb.mix = 0.1;
      const restartedController = new FxPatchMemoryController({
        fxRack: restartedRack,
        store: new FxPatchMemoryStore(storage),
        getIdentity: () => identity,
      });
      expect(restartedController.syncForCurrentPatch()).toEqual({
        changed: true,
        recalled: true,
        key: "triton:A044",
      });
      expect(restartedRack.reverb.mix).toBe(0.63);
      expect(restartedRack.compressor.threshold).toBe(-22);
      expect(restartedRack.masterEq.lowDb).toBe(3.5);
    } finally {
      syncSpy.mockRestore();
      audioCore.fxRack = origFxRack;
      audioCore._sharedFxPatchMemory = origShared;
      rustBridge.enabled = origBridgeEnabled;
    }
  });

  it("remembers which saved history entry was loaded across patch switches, reverts on RECALL, and clears working override on reset", () => {
    const storage = fakeStorage();
    const store = new FxPatchMemoryStore(storage);
    let identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
    const rack = fakeRack();
    let tick = 1000;
    const controller = new FxPatchMemoryController({
      fxRack: rack,
      store,
      getIdentity: () => identity,
      now: () => (tick += 1000),
    });

    rack.reverb.mix = 0.25;
    controller.save("Warm Hall");
    rack.reverb.mix = 0.55;
    controller.save("Dry Stage");
    const [newest, older] = controller.history;

    // User explicitly loads the OLDER saved version
    expect(controller.restoreHistory(older.id)).toBe(true);
    expect(rack.reverb.mix).toBe(0.25);
    expect(controller.activeEntryId).toBe(older.id);

    // Switch away to Patch B, then back to A044 -> must restore "Warm Hall" (older), NOT "Dry Stage" (newest)
    identity = { tritonProgram: { id: "B001", name: "Clean Grand" } };
    rack.reverb.mix = 0.1;
    controller.syncForCurrentPatch();

    identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
    rack.reverb.mix = 0.12;
    controller.syncForCurrentPatch();
    expect(rack.reverb.mix).toBe(0.25);
    expect(controller.activeEntryId).toBe(older.id);

    // Live edit on top of older version persists across switch, while RECALL reverts to saved newest
    rack.reverb.mix = 0.77;
    controller.markModified();
    controller.persistLiveEdit();
    identity = { tritonProgram: { id: "B001", name: "Clean Grand" } };
    controller.syncForCurrentPatch();
    identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
    controller.syncForCurrentPatch();
    expect(rack.reverb.mix).toBe(0.77);
    expect(controller.chipText).toBe("PATCH FX: MODIFIED");

    // Explicit RECALL (preferWorking: false) reverts back to saved version & clears working override
    expect(controller.recall({ preferWorking: false })).toBe(true);
    expect(rack.reverb.mix).toBe(0.55);
    expect(controller.activeEntryId).toBe(newest.id);
    expect(store.getWorkingSnapshot("triton:A044")).toBeNull();

    // Tweak again then Factory Reset -> clears working override while preserving saved history
    rack.reverb.mix = 0.81;
    controller.persistLiveEdit();
    controller.reset();
    expect(store.getWorkingSnapshot("triton:A044")).toBeNull();
    expect(controller.history).toHaveLength(2);
  });

  it("flushes debounced live-edit snapshot to the previous patch on fast switch without leaking to the new patch", async () => {
    vi.useFakeTimers();
    const { audioCore } = await import("../src/audio/audio-core.js");
    const { ensureBootFxPatchMemory, notifyLiveFxEdit, syncActivePatchFxMemory } =
      await import("../src/storage/fx-patch-memory-runtime.js");

    const origFxRack = audioCore.fxRack;
    const origShared = audioCore._sharedFxPatchMemory;

    try {
      const store = new FxPatchMemoryStore(fakeStorage());
      const rack = fakeRack();
      let identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
      audioCore.fxRack = rack;
      audioCore._sharedFxPatchMemory = null;
      const controller = ensureBootFxPatchMemory({ getIdentity: () => identity, store });

      rack.reverb.mix = 0.9;
      notifyLiveFxEdit({ immediate: false }); // eagerly captured for A044, scheduled in 150ms

      // Switch immediately to B001 before timer fires
      identity = { tritonProgram: { id: "B001", name: "Clean Grand" } };
      rack.reverb.mix = 0.12;
      syncActivePatchFxMemory({ forceRecall: true });

      vi.advanceTimersByTime(300);
      expect(store.getWorkingSnapshot("triton:B001")).toBeNull();
      expect(store.getWorkingSnapshot("triton:A044")?.effects?.reverb?.params?.mix).toBeCloseTo(0.9, 3);

      // Pending edit must be cancelled (never resurrected) when controller.reset() runs
      rack.reverb.mix = 0.77;
      notifyLiveFxEdit({ immediate: false });
      controller.reset();
      vi.advanceTimersByTime(300);
      expect(store.getWorkingSnapshot("triton:B001")).toBeNull();
    } finally {
      vi.useRealTimers();
      audioCore.fxRack = origFxRack;
      audioCore._sharedFxPatchMemory = origShared;
    }
  });

  it("preserves StudioEqLimiter bypassed state and db values across snapshot round-trip", async () => {
    const { StudioEqLimiter } = await import("../src/audio/effects/eq-limiter.js");
    const { captureFxSnapshot, applyFxSnapshot } = await import("../src/audio/fx-rack-snapshot.js");

    const makeParam = (value = 0) => ({
      value,
      setTargetAtTime: vi.fn((v) => {
        paramObj.value = v;
      }),
    });
    let paramObj;
    const makeNode = () => {
      paramObj = makeParam(0);
      return {
        type: "",
        frequency: { value: 0 },
        Q: { value: 1 },
        gain: paramObj,
        connect: vi.fn(),
      };
    };
    const fakeCtx = {
      state: "suspended",
      currentTime: 0,
      createGain: () => ({ gain: makeParam(1), connect: vi.fn() }),
      createBiquadFilter: () => makeNode(),
    };

    const eq = new StudioEqLimiter(fakeCtx);
    expect(eq.lowDb).toBe(0);
    expect(eq.midDb).toBe(0);
    expect(eq.highDb).toBe(0);

    eq.setLowGain(4.0);
    eq.setMidGain(-1.5);
    eq.setHighGain(2.5);
    eq.setBypass(true);
    expect(eq.enabled).toBe(false);
    expect(eq.lowShelf.gain.value).toBe(0);

    const rack = {
      presetTrimNode: { gain: { value: 1 } },
      masterEq: eq,
      _chainEffects: [],
    };
    const snap = captureFxSnapshot(rack, 1234);
    expect(snap.effects.masterEq.enabled).toBe(false);
    expect(snap.effects.masterEq.params).toEqual({
      lowDb: 4.0,
      midDb: -1.5,
      highDb: 2.5,
    });

    // Apply onto a fresh enabled EQ: must stay bypassed AND preserve stored dB gains
    const eq2 = new StudioEqLimiter(fakeCtx);
    const rack2 = {
      presetTrimNode: { gain: { value: 1 } },
      masterEq: eq2,
      _chainEffects: [],
    };
    expect(applyFxSnapshot(rack2, snap)).toBe(true);
    expect(eq2.enabled).toBe(false);
    expect(eq2.lowDb).toBe(4.0);
    expect(eq2.midDb).toBe(-1.5);
    expect(eq2.highDb).toBe(2.5);
    expect(eq2.lowShelf.gain.value).toBe(0);

    // Un-bypassing restores exact dB gains
    eq2.setBypass(false);
    expect(eq2.lowShelf.gain.value).toBe(4.0);
    expect(eq2.midPeak.gain.value).toBe(-1.5);
    expect(eq2.highShelf.gain.value).toBe(2.5);
  });

  it("does not overwrite a newly chosen FX preset when onPresetChangeCallback fires under suppression", async () => {
    const { audioCore } = await import("../src/audio/audio-core.js");
    const { ensureBootFxPatchMemory, notifyLiveFxEdit } =
      await import("../src/storage/fx-patch-memory-runtime.js");

    const origFxRack = audioCore.fxRack;
    const origShared = audioCore._sharedFxPatchMemory;

    try {
      const store = new FxPatchMemoryStore(fakeStorage());
      const rack = fakeRack();
      const identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
      audioCore.fxRack = rack;
      audioCore._sharedFxPatchMemory = null;

      const controller = ensureBootFxPatchMemory({ getIdentity: () => identity, store });
      rack.reverb.mix = 0.2;
      controller.save("Old Saved Mix");

      // Simulate #fx-preset-browser selecting a factory FX preset with suppression
      controller._suppressNextPresetRecall = true;
      try {
        rack.reverb.mix = 0.72;
        audioCore.fxRack.onPresetChangeCallback(); // must NOT revert to 0.2
      } finally {
        controller._suppressNextPresetRecall = false;
      }
      expect(rack.reverb.mix).toBe(0.72);
      notifyLiveFxEdit({ immediate: true });

      // Subsequent patch re-sync retains the newly chosen preset mix
      rack.reverb.mix = 0.1;
      audioCore.fxRack.onPresetChangeCallback();
      expect(rack.reverb.mix).toBe(0.72);
    } finally {
      audioCore.fxRack = origFxRack;
      audioCore._sharedFxPatchMemory = origShared;
    }
  });

  it("canonicalizes Rig/Setlist 1-to-1 instruments, blocks stale synthPatchId hijack, and falls back to legacy keys", async () => {
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const { synthEngine } = await import("../src/audio/synth-engine.js");
    const {
      resolveCurrentFxPatchState,
      resolveFallbackFxPatchKeys,
    } = await import("../src/storage/fx-patch-memory-runtime.js");

    const origIsCombi = multiLayerEngine.isCombiMode;
    const origIsVa = multiLayerEngine.isTritonVaMode;
    const origIsSynth = multiLayerEngine.isSynthMode;
    const origSingle = multiLayerEngine.activeSingleInst;
    const origActiveCombi = multiLayerEngine.activeCombi;
    const origActivePatch = synthEngine.activePatch;

    try {
      // Simulate Rig B-1 / Setlist recall of Abletunes Upright Studio with stale synthEngine.activePatch
      multiLayerEngine.isCombiMode = false;
      multiLayerEngine.isTritonVaMode = false;
      multiLayerEngine.isSynthMode = false;
      multiLayerEngine.activeCombi = null;
      multiLayerEngine.activeSingleInst = "abletunes_upright";
      synthEngine.activePatch = { id: "stale_grand_patch" };

      const rigState = resolveCurrentFxPatchState();
      expect(rigState.synthPatchId).toBeNull();
      expect(rigState.tritonProgram?.id).toBe("A044");
      expect(resolveFxPatchKey(rigState)).toBe("triton:A044");
      expect(resolveFallbackFxPatchKeys("triton:A044")).toEqual([
        "inst:abletunes_upright",
        "synth:abletunes_upright",
      ]);

      // Shared PCM bank (used by multiple Triton programs) must NOT collide onto one Triton ID
      multiLayerEngine.activeSingleInst = "acoustic_grand_piano";
      const sharedState = resolveCurrentFxPatchState();
      expect(sharedState.synthPatchId).toBeNull();
      expect(sharedState.tritonProgram).toBeNull();
      expect(resolveFxPatchKey(sharedState)).toBe("inst:acoustic_grand_piano");
      expect(resolveFallbackFxPatchKeys("inst:acoustic_grand_piano")).toEqual([
        "synth:acoustic_grand_piano",
      ]);

      // Legacy FX saved under inst:abletunes_upright or synth:abletunes_upright still recalls
      const store = new FxPatchMemoryStore(fakeStorage());
      const rack = fakeRack();
      rack.reverb.mix = 0.61;
      store.save("inst:abletunes_upright", "Legacy Upright FX", captureSnapshot(rack), 1000);

      const recalledRack = fakeRack();
      recalledRack.reverb.mix = 0.1;
      const controller = new FxPatchMemoryController({
        fxRack: recalledRack,
        store,
        getIdentity: () => ({
          tritonProgram: { id: "A044", name: "Abletunes Upright Studio" },
        }),
        getFallbackKeys: resolveFallbackFxPatchKeys,
      });
      expect(controller.syncForCurrentPatch()).toEqual({
        changed: true,
        recalled: true,
        key: "triton:A044",
      });
      expect(recalledRack.reverb.mix).toBe(0.61);

      // synthEngine.setPatch returns true only for known patches
      const prevSynthFx = synthEngine.activePatch;
      expect(synthEngine.setPatch("__nonexistent_patch_id__")).toBe(false);
      synthEngine.activePatch = prevSynthFx;
    } finally {
      multiLayerEngine.isCombiMode = origIsCombi;
      multiLayerEngine.isTritonVaMode = origIsVa;
      multiLayerEngine.isSynthMode = origIsSynth;
      multiLayerEngine.activeSingleInst = origSingle;
      multiLayerEngine.activeCombi = origActiveCombi;
      synthEngine.activePatch = origActivePatch;
    }
  });

  it("isolates Split and Dual-Layer FX memory keys from Triton/single patches", () => {
    expect(
      resolveFxPatchKey({
        isSplitMode: true,
        splitPresetId: "factory:dub_roots",
        splitLowerInst: "synth_bass_1",
        splitUpperInst: "drawbar_organ",
        tritonProgram: { id: "A025", name: "Phantom Of Tine" },
      }),
    ).toBe("split:factory:dub_roots");

    expect(
      resolveFxPatchKey({
        isSplitMode: true,
        splitPresetId: null,
        splitLowerInst: "synth_bass_1",
        splitUpperInst: "electric_piano_1",
      }),
    ).toBe("split:synth_bass_1+electric_piano_1");

    expect(
      resolveFxPatchKey({
        isDualLayerActive: true,
        dualLayerKey: "acoustic_grand_piano+string_ensemble_1",
        activeSingleInst: "acoustic_grand_piano",
      }),
    ).toBe("dual:acoustic_grand_piano+string_ensemble_1");
  });

  it("restores 5-8 layer combis and Triton VA sessions in multiLayerEngine.restoreSession", async () => {
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const origLocalStorage = globalThis.localStorage;
    const origLayers = multiLayerEngine.layers;
    const origCombi = multiLayerEngine.isCombiMode;
    const origVa = multiLayerEngine.isTritonVaMode;
    const origVaProg = multiLayerEngine.activeTritonVaProg;
    const origDual = multiLayerEngine.isDualLayerActive;
    const origInit = multiLayerEngine.init;
    const origSyncLayerFx = multiLayerEngine.syncLayerFx;
    const origSyncSplitFx = multiLayerEngine.syncSplitFx;
    const storeMap = new Map();

    globalThis.localStorage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: (k) => storeMap.delete(k),
    };
    multiLayerEngine.init = vi.fn();
    multiLayerEngine.syncLayerFx = vi.fn();
    multiLayerEngine.syncSplitFx = vi.fn();

    try {
      const sixLayers = Array.from({ length: 6 }, (_, i) => ({
        id: i,
        name: `L${i + 1}`,
        inst: "acoustic_grand_piano",
        enabled: true,
        gain: 0.7,
        oct: 0,
      }));
      storeMap.set(
        "soundgig_session_v1",
        JSON.stringify({
          layers: sixLayers,
          isCombiMode: true,
          activeCombiId: "six_layer_custom",
          activeCombiName: "Six Layer Stack",
          isDualLayerActive: false,
          isTritonVaMode: false,
        }),
      );
      const restoredCombi = multiLayerEngine.restoreSession();
      expect(restoredCombi).not.toBeNull();
      expect(multiLayerEngine.layers).toHaveLength(6);
      expect(multiLayerEngine.activeCombi?.id).toBe("six_layer_custom");

      storeMap.set(
        "soundgig_session_v1",
        JSON.stringify({
          layers: sixLayers.slice(0, 4),
          isCombiMode: false,
          isTritonVaMode: true,
          activeTritonVaProgId: "A017",
        }),
      );
      const restoredVa = multiLayerEngine.restoreSession();
      expect(restoredVa).not.toBeNull();
      expect(multiLayerEngine.isTritonVaMode).toBe(true);
      expect(multiLayerEngine.activeTritonVaProg?.id).toBe("A017");
    } finally {
      globalThis.localStorage = origLocalStorage;
      multiLayerEngine.layers = origLayers;
      multiLayerEngine.isCombiMode = origCombi;
      multiLayerEngine.isTritonVaMode = origVa;
      multiLayerEngine.activeTritonVaProg = origVaProg;
      multiLayerEngine.isDualLayerActive = origDual;
      multiLayerEngine.init = origInit;
      multiLayerEngine.syncLayerFx = origSyncLayerFx;
      multiLayerEngine.syncSplitFx = origSyncSplitFx;
    }
  });
});

function captureSnapshot(rack) {
  const snapshot = {
    schema: 1,
    capturedAt: 0,
    presetTrim: 1,
    effects: {
      compressor: {
        enabled: rack.compressor.enabled,
        params: {
          threshold: rack.compressor.threshold,
          ratio: rack.compressor.ratio,
          mix: rack.compressor.mix,
        },
      },
      reverb: {
        enabled: rack.reverb.enabled,
        params: { decay: rack.reverb.decay, mix: rack.reverb.mix },
      },
      masterEq: { enabled: true, params: {} },
    },
  };
  return snapshot;
}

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

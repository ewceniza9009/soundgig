import { describe, it, expect, vi } from "vitest";
import {
  FxPatchMemoryController,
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
    expect(persisted.version).toBe(1);
    expect(Object.keys(persisted.patches)).toEqual(["triton:A044"]);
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

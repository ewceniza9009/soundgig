import { describe, it, expect, vi } from "vitest";
import {
  applyFxSnapshot,
  bypassFxForPatch,
  captureFxSnapshot,
  normalizeFxSnapshot,
} from "../src/audio/fx-rack-snapshot.js";

function fakeEffect(values = {}, setters = {}) {
  const effect = { ...values, enabled: false, setBypass: vi.fn((bypassed) => {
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
    presetTrimNode: { gain: { value: 1.1 } },
    setPresetTrim: vi.fn(),
    beginFxStateUpdate: vi.fn(),
    endFxStateUpdate: vi.fn(),
    _chainEffects: [],
    compressor: fakeEffect(
      { threshold: -18, ratio: 3, mix: 0.7 },
      { setThreshold: "threshold", setRatio: "ratio", setMix: "mix" },
    ),
    chorus: fakeEffect(
      { rate: 0.8, mix: 0.25 },
      { setRate: "rate", setMix: "mix" },
    ),
    reverb: fakeEffect(
      { decay: 1.7, mix: 0.2 },
      { setDecay: "decay", setMix: "mix" },
    ),
    masterEq: fakeEffect(
      { lowDb: 1, midDb: 0, highDb: 2 },
      { setLowGain: "lowDb", setMidGain: "midDb", setHighGain: "highDb" },
    ),
  };
  rack._chainEffects = [rack.compressor, rack.chorus, rack.reverb];
  return rack;
}

describe("FX rack snapshots", () => {
  it("captures only serializable values and omits audio nodes", () => {
    const rack = fakeRack();
    rack.compressor.input = { gain: { value: 2 } };
    rack.compressor.compressionNode = { threshold: { value: -18 } };

    const snapshot = captureFxSnapshot(rack, 1234);
    const json = JSON.stringify(snapshot);

    expect(snapshot.schema).toBe(1);
    expect(snapshot.capturedAt).toBe(1234);
    expect(snapshot.presetTrim).toBe(1.1);
    expect(snapshot.effects.compressor.params.threshold).toBe(-18);
    expect(json).not.toContain("compressionNode");
    expect(json).not.toContain("\"input\"");
  });

  it("applies snapshots through setters with one batch", () => {
    const rack = fakeRack();
    const snapshot = {
      schema: 1,
      presetTrim: 0.9,
      effects: {
        compressor: { enabled: true, params: { threshold: -24, ratio: 5, mix: 0.4 } },
        reverb: { enabled: false, params: { decay: 2.4, mix: 0.3 } },
        masterEq: { enabled: true, params: { lowDb: 2, midDb: -1, highDb: 1 } },
      },
    };

    expect(applyFxSnapshot(rack, snapshot)).toBe(true);
    expect(rack.beginFxStateUpdate).toHaveBeenCalledTimes(1);
    expect(rack.endFxStateUpdate).toHaveBeenCalledTimes(1);
    expect(rack.compressor.setBypass).toHaveBeenCalledWith(false);
    expect(rack.compressor.setThreshold).toHaveBeenCalledWith(-24);
    expect(rack.compressor.setRatio).toHaveBeenCalledWith(5);
    expect(rack.reverb.setBypass).toHaveBeenCalledWith(true);
    expect(rack.reverb.setDecay).toHaveBeenCalledWith(2.4);
    expect(rack.masterEq.setMidGain).toHaveBeenCalledWith(-1);
    expect(rack.setPresetTrim).toHaveBeenCalledWith(0.9, true);
  });

  it("normalizes invalid data and clamps trim", () => {
    const clean = normalizeFxSnapshot({
      schema: 1,
      presetTrim: 99,
      effects: {
        compressor: {
          enabled: 1,
          params: { threshold: "bad", ratio: 6, unknown: true },
        },
        fakeEffect: { enabled: true, params: { mix: 0.5 } },
      },
    });

    expect(clean.presetTrim).toBe(1.5);
    expect(clean.effects.compressor.enabled).toBe(true);
    expect(clean.effects.compressor.params.threshold).toBeUndefined();
    expect(clean.effects.compressor.params.ratio).toBe(6);
    expect(clean.effects.fakeEffect).toBeUndefined();
    expect(normalizeFxSnapshot({ schema: 99, effects: {} })).toBeNull();
  });

  it("bypasses every unit without changing parameters", () => {
    const rack = fakeRack();
    const before = captureFxSnapshot(rack, 1);

    expect(bypassFxForPatch(rack)).toBe(true);
    expect(rack.beginFxStateUpdate).toHaveBeenCalledTimes(1);
    expect(rack.endFxStateUpdate).toHaveBeenCalledTimes(1);
    expect(rack.compressor.enabled).toBe(false);
    expect(rack.chorus.enabled).toBe(false);
    expect(rack.reverb.enabled).toBe(false);
    expect(rack.masterEq.enabled).toBe(false);

    const after = captureFxSnapshot(rack, 2);
    expect(after.effects.compressor.params).toEqual(before.effects.compressor.params);
    expect(after.effects.reverb.params).toEqual(before.effects.reverb.params);
  });
});

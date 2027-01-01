import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FxPatchMemoryStore } from "../src/storage/fx-patch-memory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");
const hudSrc = fs.readFileSync(
  path.join(STUDIO_SRC, "components/gig-hud.js"),
  "utf8",
);
const cssSrc = fs.readFileSync(
  path.join(STUDIO_SRC, "css/workstation-views.css"),
  "utf8",
);

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function fakeEffect(values, setters) {
  const effect = {
    ...values,
    enabled: true,
    setBypass: vi.fn((bypassed) => {
      effect.enabled = !bypassed;
    }),
  };
  for (const [name, prop] of Object.entries(setters)) {
    effect[name] = vi.fn((value) => {
      effect[prop] = value;
    });
  }
  return effect;
}

function fakeStageRack() {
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
    shimmerReverb: fakeEffect(
      { decay: 2.0, shimmerAmount: 0.8, mix: 0 },
      { setDecay: "decay", setShimmer: "shimmerAmount", setMix: "mix" },
    ),
    chorus: fakeEffect(
      { depth: 0.6, mix: 0.4 },
      { setDepth: "depth", setMix: "mix" },
    ),
    masterEq: fakeEffect(
      { lowDb: 0, midDb: 0, highDb: 0 },
      { setLowGain: "lowDb", setMidGain: "midDb", setHighGain: "highDb" },
    ),
  };
  rack._chainEffects = [rack.compressor, rack.reverb];
  return rack;
}

describe("Perform Stage macro faders", () => {
  it("wires all 4 top-HUD macros to live FX edits and native sync without forced patch-FX recall", () => {
    const macroStart = hudSrc.indexOf("const bindMacro = (sliderId");
    const macroEnd = hudSrc.indexOf("this._paintStageMacros = () =>", macroStart);
    expect(macroStart).toBeGreaterThan(-1);
    expect(macroEnd).toBeGreaterThan(macroStart);
    const macroSrc = hudSrc.slice(macroStart, macroEnd);

    for (const slider of ["bright", "space", "shimmer", "warmth"]) {
      expect(macroSrc, `${slider} macro must be bound`).toContain(`macro-slider-${slider}`);
    }
    expect(macroSrc).toContain("notifyLiveFxEdit(");
    expect(macroSrc).toContain("rustBridge.queueFxSync?.(audioCore.fxRack)");
    expect(macroSrc).toContain("rustBridge.syncFxNow?.(audioCore.fxRack)");
    expect(macroSrc).toContain('well.addEventListener("keydown"');
    expect(macroSrc).not.toMatch(/onPresetChangeCallback\?\.\(\)/);
    expect(hudSrc).toContain("this._paintStageMacros?.();");

    const valRule = cssSrc.match(/\.stage-macro-val\s*\{([^}]*)\}/);
    expect(valRule, ".stage-macro-val must lock readout width").toBeTruthy();
    expect(valRule[1]).toContain("flex: 0 0 40px");
    expect(valRule[1]).toContain("font-variant-numeric: tabular-nums");
  });

  it("preserves macro tweaks on patches with working FX history across forced FX memory recall", async () => {
    const { audioCore } = await import("../src/audio/audio-core.js");
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const {
      ensureBootFxPatchMemory,
      notifyLiveFxEdit,
      syncActivePatchFxMemory,
    } = await import("../src/storage/fx-patch-memory-runtime.js");

    const origFxRack = audioCore.fxRack;
    const origShared = audioCore._sharedFxPatchMemory;
    const origBridgeEnabled = rustBridge.enabled;
    const syncSpy = vi.spyOn(rustBridge, "syncFxNow").mockImplementation(() => {});

    try {
      const rack = fakeStageRack();
      let identity = { tritonProgram: { id: "A044", name: "Abletunes Upright Studio" } };
      audioCore.fxRack = rack;
      audioCore._sharedFxPatchMemory = null;
      rustBridge.enabled = true;

      const controller = ensureBootFxPatchMemory({
        getIdentity: () => identity,
        store: new FxPatchMemoryStore(fakeStorage()),
      });
      controller.syncForCurrentPatch();

      // Existing patch FX state (saved as working snapshot before STAGE macro use).
      rack.reverb.setMix(0.28);
      rack.masterEq.setHighGain(0);
      notifyLiveFxEdit({ immediate: true });

      // Old buggy path: onPresetChangeCallback was wired to
      // syncActivePatchFxMemory({ forceRecall: true }) and force-recalled the
      // working snapshot, overwriting the macro tweak before native sync stuck.
      rack.onPresetChangeCallback = () => syncActivePatchFxMemory({ forceRecall: true });
      rack.masterEq.setHighGain(4.5);
      rack.reverb.setMix(0.6);
      rack.onPresetChangeCallback?.();
      expect(rack.masterEq.highDb).toBe(0);
      expect(rack.reverb.mix).toBe(0.28);

      // Fixed path: macro edits register as live per-patch FX edits, so
      // forced recall (from any other control path) preserves them.
      rack.masterEq.setHighGain(4.5);
      rack.reverb.setMix(0.6);
      notifyLiveFxEdit({ immediate: true });
      syncSpy.mockClear();
      syncActivePatchFxMemory({ forceRecall: true });
      expect(rack.masterEq.highDb).toBe(4.5);
      expect(rack.reverb.mix).toBe(0.6);
      expect(syncSpy).toHaveBeenCalledWith(rack);
    } finally {
      audioCore.fxRack = origFxRack;
      audioCore._sharedFxPatchMemory = origShared;
      rustBridge.enabled = origBridgeEnabled;
      syncSpy.mockRestore();
    }
  });
});

import { describe, it, expect, beforeEach } from "vitest";

if (typeof globalThis.localStorage === "undefined") {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

import { TritonWorkstationUI } from "../src/components/triton-workstation-ui.js";
import { TRITON_BANKS } from "../src/triton/triton-soundbanks.js";
import {
  getUserBanks,
  registerUserBank,
  unregisterUserBank,
} from "../src/audio/multi-layer-engine.js";
import { splitPresetStore } from "../src/storage/split-preset-store.js";

describe("MY USER Bank in MAIN", () => {
  beforeEach(() => {
    for (const b of getUserBanks()) unregisterUserBank(b.id);
    for (const s of splitPresetStore.getAll()) splitPresetStore.deletePreset(s.id);
  });

  it("unifies saved Stage Combis, Splits, and imported SF2/WAV banks without modifying USER_A", () => {
    const origUserACount = TRITON_BANKS.USER_A.programs.length;
    registerUserBank({ id: "user_custom_bell", name: "Custom Bell" });
    splitPresetStore.savePreset({
      name: "Night Bass Split",
      splitPoint: 55,
      lower: { inst: "synth_bass_1", fx: "clean", oct: 0, gain: 0.9 },
      upper: { inst: "electric_piano_1", fx: "chorus", oct: 0, gain: 0.85 },
    });

    const ui = Object.create(TritonWorkstationUI.prototype);
    ui._userStagePatches = [
      {
        id: "stage_1",
        name: "My Worship Stack",
        data: { layers: [] },
      },
    ];

    const list = ui.getMyUserPrograms();
    expect(list).toHaveLength(3);
    expect(list.map((p) => p._userKind)).toEqual(["stage_combi", "split", "bank"]);
    expect(list[0].name).toBe("My Worship Stack");
    expect(list[0].num).toBe("U01");
    expect(list[1].name).toBe("Night Bass Split");
    expect(list[1].num).toBe("U02");
    expect(list[2].name).toBe("Custom Bell");
    expect(list[2].num).toBe("U03");

    // Factory USER_A bank must remain completely untouched
    expect(TRITON_BANKS.USER_A.programs.length).toBe(origUserACount);
  });
});

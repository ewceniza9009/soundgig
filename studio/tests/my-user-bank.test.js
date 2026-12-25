import { describe, it, expect, beforeEach, vi } from "vitest";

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
  multiLayerEngine,
  getUserBanks,
  registerUserBank,
  unregisterUserBank,
} from "../src/audio/multi-layer-engine.js";
import { splitPresetStore } from "../src/storage/split-preset-store.js";

function createFakeGridUi() {
  const handlers = new Map();
  const grid = {
    dataset: {},
    contains: () => true,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      handlers.set(type, fn);
    },
  };
  const ui = Object.create(TritonWorkstationUI.prototype);
  ui.activeBankId = "MY_USER";
  ui.browseMode = "BANKS";
  ui.activeProg = null;
  ui.favoriteIds = new Set();
  ui._suppressNextGridClick = false;
  ui._suppressAutoBankSwitch = false;
  ui._bindFavPointerDrag = () => {};
  ui._setProgramGridFocus = () => {};
  ui.updateLcdAndGridHighlight = vi.fn();
  ui._persistSelection = vi.fn();
  ui.container = {
    querySelector(sel) {
      return sel === ".touchview-program-grid" ? grid : null;
    },
    querySelectorAll: () => [],
  };
  ui.bindProgramGrid();

  const clickProg = (progId) => {
    const cell = {
      getAttribute: (name) => (name === "data-prog-id" ? progId : null),
    };
    handlers.get("click")?.({
      target: {
        closest: (sel) => (sel === ".triton-prog-cell" ? cell : null),
      },
      preventDefault() {},
      stopPropagation() {},
    });
  };
  return { ui, clickProg };
}

describe("MY USER Bank in MAIN", () => {
  beforeEach(() => {
    localStorage.clear();
    for (const b of getUserBanks()) unregisterUserBank(b.id);
    for (const s of splitPresetStore.getAll()) splitPresetStore.deletePreset(s.id);
  });

  it("unifies saved Stage Combis, Splits, and imported SF2/WAV banks without modifying USER_A", () => {
    const origUserACount = TRITON_BANKS.USER_A.programs.length;
    registerUserBank({ id: "user_custom_bell", name: "Custom Bell" });
    splitPresetStore.savePreset({
      name: "Night Bass Split",
      splitPointMidi: 55,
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

  it("resolves and applies stage_combi, split, and bank presets on MY USER grid click", () => {
    vi.useFakeTimers();
    const origLayers = multiLayerEngine.layers.map((l) => ({ ...l }));
    const origCombi = multiLayerEngine.activeCombi;
    const origCombiMode = multiLayerEngine.isCombiMode;
    const origSplitMode = multiLayerEngine.isSplitMode;
    const origSplitPoint = multiLayerEngine.splitPointMidi;
    const origSplitZones = {
      lower: { ...multiLayerEngine.splitZones.lower },
      upper: { ...multiLayerEngine.splitZones.upper },
    };
    const origSingle = multiLayerEngine.activeSingleInst;
    const origPcm = multiLayerEngine.pcmEngine;
    const preloadSpy = vi.fn(() => Promise.resolve());
    multiLayerEngine.pcmEngine = {
      preloadInstrument: preloadSpy,
      allNotesOff: vi.fn(),
      setSustainPedal: vi.fn(),
    };

    try {
      registerUserBank({ id: "user_custom_bell", name: "Custom Bell" });
      const savedSplit = splitPresetStore.savePreset({
        name: "Night Bass Split",
        splitPointMidi: 55,
        lower: { inst: "synth_bass_1", fx: "clean", oct: 0, gain: 0.9 },
        upper: { inst: "electric_piano_1", fx: "chorus_lush", oct: 0, gain: 0.85 },
      });
      const stagePatch = {
        id: "stage_1",
        name: "My Worship Stack",
        data: {
          layers: [
            {
              id: 0,
              name: "Grand",
              inst: "acoustic_grand_piano",
              fx: "clean",
              gain: 0.9,
              pan: 0,
              oct: 0,
              minVel: 1,
              maxVel: 127,
              enabled: true,
            },
          ],
        },
      };

      const { ui, clickProg } = createFakeGridUi();
      ui._userStagePatches = [stagePatch];

      // 1. Saved Stage Combi
      clickProg("user_stage:stage_1");
      expect(ui.activeBankId).toBe("MY_USER");
      expect(ui.activeProg?.id).toBe("user_stage:stage_1");
      expect(multiLayerEngine.isCombiMode).toBe(true);
      expect(multiLayerEngine.isSplitMode).toBe(false);
      expect(multiLayerEngine.activeCombi?.id).toBe("stage_1");
      expect(multiLayerEngine.layers[0]?.inst).toBe("acoustic_grand_piano");
      expect(localStorage.getItem("soundgig_active_patch_id")).toBe("stage_1");
      expect(preloadSpy).toHaveBeenCalledWith("acoustic_grand_piano");

      // 2. Saved Split preset (clears stale custom patch id)
      clickProg(`user_split:${savedSplit.id}`);
      expect(ui.activeBankId).toBe("MY_USER");
      expect(ui.activeProg?.id).toBe(`user_split:${savedSplit.id}`);
      expect(multiLayerEngine.isSplitMode).toBe(true);
      expect(multiLayerEngine.splitPointMidi).toBe(55);
      expect(multiLayerEngine.splitZones.lower.inst).toBe("synth_bass_1");
      expect(multiLayerEngine.splitZones.upper.inst).toBe("electric_piano_1");
      expect(localStorage.getItem("soundgig_active_patch_id")).toBeNull();

      // 3. Imported SF2/WAV bank
      clickProg("user_bank:user_custom_bell");
      expect(ui.activeBankId).toBe("MY_USER");
      expect(ui.activeProg?.id).toBe("user_bank:user_custom_bell");
      expect(multiLayerEngine.isSplitMode).toBe(false);
      expect(multiLayerEngine.isCombiMode).toBe(false);
      expect(multiLayerEngine.activeSingleInst).toBe("user_custom_bell");
      expect(localStorage.getItem("soundgig_active_patch_id")).toBeNull();
      expect(ui.updateLcdAndGridHighlight).toHaveBeenCalledTimes(3);
    } finally {
      multiLayerEngine.layers = origLayers;
      multiLayerEngine.activeCombi = origCombi;
      multiLayerEngine.isCombiMode = origCombiMode;
      multiLayerEngine.isSplitMode = origSplitMode;
      multiLayerEngine.splitPointMidi = origSplitPoint;
      multiLayerEngine.splitZones = origSplitZones;
      multiLayerEngine.activeSingleInst = origSingle;
      multiLayerEngine.pcmEngine = origPcm;
      vi.useRealTimers();
    }
  });

  it("supports selectProgramById and FAV browse mode for MY USER presets", () => {
    const origLayers = multiLayerEngine.layers.map((l) => ({ ...l }));
    const origCombi = multiLayerEngine.activeCombi;
    const origCombiMode = multiLayerEngine.isCombiMode;
    const origSplitMode = multiLayerEngine.isSplitMode;
    const origSplitPoint = multiLayerEngine.splitPointMidi;
    const origSplitZones = {
      lower: { ...multiLayerEngine.splitZones.lower },
      upper: { ...multiLayerEngine.splitZones.upper },
    };
    const origSingle = multiLayerEngine.activeSingleInst;
    const origPcm = multiLayerEngine.pcmEngine;
    multiLayerEngine.pcmEngine = {
      preloadInstrument: vi.fn(() => Promise.resolve()),
      allNotesOff: vi.fn(),
      setSustainPedal: vi.fn(),
    };

    try {
      registerUserBank({ id: "user_custom_bell", name: "Custom Bell" });
      const savedSplit = splitPresetStore.savePreset({
        name: "Night Bass Split",
        splitPointMidi: 57,
        lower: { inst: "synth_bass_1", fx: "clean", oct: 0, gain: 0.9 },
        upper: { inst: "electric_piano_1", fx: "clean", oct: 0, gain: 0.85 },
      });
      const { ui, clickProg } = createFakeGridUi();
      ui._userStagePatches = [
        {
          id: "stage_1",
          name: "My Worship Stack",
          data: {
            layers: [
              {
                id: 0,
                name: "Pad",
                inst: "electric_piano_1",
                fx: "clean",
                gain: 0.8,
                pan: 0,
                oct: 0,
                minVel: 1,
                maxVel: 127,
                enabled: true,
              },
            ],
          },
        },
      ];

      ui.selectProgramById("user_stage:stage_1");
      expect(ui.activeBankId).toBe("MY_USER");
      expect(ui.activeProg?.id).toBe("user_stage:stage_1");
      expect(multiLayerEngine.isCombiMode).toBe(true);

      ui.selectProgramById(`user_split:${savedSplit.id}`);
      expect(ui.activeBankId).toBe("MY_USER");
      expect(ui.activeProg?.id).toBe(`user_split:${savedSplit.id}`);
      expect(multiLayerEngine.isSplitMode).toBe(true);

      ui.selectProgramById("user_bank:user_custom_bell");
      expect(ui.activeBankId).toBe("MY_USER");
      expect(ui.activeProg?.id).toBe("user_bank:user_custom_bell");
      expect(multiLayerEngine.activeSingleInst).toBe("user_custom_bell");

      // Favoriting a MY USER preset makes it appear and clickable in FAV mode
      ui.browseMode = "FAV";
      expect(ui.toggleFavorite("user_bank:user_custom_bell")).toBe(true);
      const favGrid = ui.getGridPrograms();
      expect(favGrid.map((p) => p.id)).toContain("user_bank:user_custom_bell");

      multiLayerEngine.activeSingleInst = "acoustic_grand_piano";
      clickProg("user_bank:user_custom_bell");
      expect(multiLayerEngine.activeSingleInst).toBe("user_custom_bell");
      expect(ui.activeBankId).toBe("MY_USER");
    } finally {
      multiLayerEngine.layers = origLayers;
      multiLayerEngine.activeCombi = origCombi;
      multiLayerEngine.isCombiMode = origCombiMode;
      multiLayerEngine.isSplitMode = origSplitMode;
      multiLayerEngine.splitPointMidi = origSplitPoint;
      multiLayerEngine.splitZones = origSplitZones;
      multiLayerEngine.activeSingleInst = origSingle;
      multiLayerEngine.pcmEngine = origPcm;
    }
  });
});

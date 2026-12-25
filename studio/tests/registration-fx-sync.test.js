import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockMultiLayer = {
  isCombiMode: false,
  isTritonVaMode: false,
  isSplitMode: false,
  activeCombi: null,
  activeSingleInst: null,
  activeTritonVaProg: null,
  splitPointMidi: 60,
  splitZones: {
    lower: { inst: "synth_bass_1", name: "Bass", fx: "clean", gain: 1, oct: 0 },
    upper: { inst: "electric_piano_1", name: "EP", fx: "clean", gain: 1, oct: 0 },
  },
  layers: [
    { enabled: true, inst: "acoustic_grand_piano", name: "Piano", gain: 1, oct: 0, fx: "clean" },
  ],
  allNotesOff: vi.fn(),
  setSingleInstrument: vi.fn((instId) => {
    mockMultiLayer.isCombiMode = false;
    mockMultiLayer.isTritonVaMode = false;
    mockMultiLayer.activeCombi = null;
    mockMultiLayer.activeSingleInst = instId;
  }),
  setCombiPreset: vi.fn((id) => {
    mockMultiLayer.isCombiMode = true;
    mockMultiLayer.isTritonVaMode = false;
    mockMultiLayer.activeCombi = { id, name: `Combi:${id}`, category: "COMBI" };
  }),
  setTritonVaProgram: vi.fn((prog) => {
    mockMultiLayer.isCombiMode = false;
    mockMultiLayer.isTritonVaMode = true;
    mockMultiLayer.activeTritonVaProg = prog;
  }),
  toggleCombiMode: vi.fn((on) => {
    mockMultiLayer.isCombiMode = !!on;
  }),
  setDualLayerInstrument: vi.fn(),
  setDualLayerEnabled: vi.fn(),
  toggleSplitMode: vi.fn((on) => {
    mockMultiLayer.isSplitMode = !!on;
  }),
  setSplitPointMidi: vi.fn(),
  setLayerFx: vi.fn(),
  syncLayerFx: vi.fn(),
  syncSplitFx: vi.fn(),
  notifyLayerChange: vi.fn(),
  notifySplitChange: vi.fn(),
};

const mockSynthEngine = {
  setPatch: vi.fn(() => false),
  activePatch: null,
  octave: 0,
};

const mockFxRack = {
  beginProgramFxUpdate: vi.fn(),
  endProgramFxUpdate: vi.fn(),
  onPresetChangeCallback: null,
  reverb: { enabled: true, mix: 0.3, decay: 2.0 },
};

const mockAudioCore = {
  fxRack: mockFxRack,
  _diagToast: vi.fn(),
};

const mockComponents = {
  tritonConsole: {
    activeProg: { id: "A010", name: "Stale Triton Program" },
    selectProgramById: vi.fn(),
    syncLcdFromRigSelection: vi.fn(),
  },
  fxRackUI: {
    syncWithRack: vi.fn(),
  },
};

vi.mock("../src/audio/multi-layer-engine.js", () => ({
  multiLayerEngine: mockMultiLayer,
  COMBI_PRESETS: {
    tokyo_city_pop: { id: "tokyo_city_pop", name: "Tokyo City Pop Stack" },
    ballad_master: { id: "ballad_master", name: "Ballad Master" },
  },
  HD_SOUNDBANKS: {
    electric_piano_1: { name: "Vintage Suitcase EP" },
    acoustic_grand_piano: { name: "Concert Grand" },
  },
  getTimbreDisplayName: (inst, name) => name || inst,
}));

vi.mock("../src/audio/synth-engine.js", () => ({ synthEngine: mockSynthEngine }));
vi.mock("../src/audio/audio-core.js", () => ({ audioCore: mockAudioCore }));
vi.mock("../src/triton/combi-timbres.js", () => ({
  getTritonProgramById: (id) => (id === "A017" ? { id: "A017", name: "Brian's Sync Lead" } : null),
}));
vi.mock("../src/components/component-registry.js", () => ({
  getComponent: (name) => mockComponents[name] || null,
}));
vi.mock("../src/security/license-manager.js", () => ({
  licenseManager: { requirePro: () => true, hasProAccess: () => true },
}));
vi.mock("../src/utils/stage-lock.js", () => ({ isStageLocked: () => false }));
vi.mock("../src/utils/keyboard-note-helper.js", () => ({ announceStatus: vi.fn() }));

describe("RegistrationManager -> FX Rack active patch sync", () => {
  let store;
  let prevLocalStorage;
  let prevWindow;
  let prevDocument;

  beforeEach(() => {
    vi.clearAllMocks();
    store = new Map([["soundgig_active_patch_id", "stale_custom_patch"]]);
    mockComponents.tritonConsole.activeProg = { id: "A010", name: "Stale Triton Program" };
    prevLocalStorage = globalThis.localStorage;
    prevWindow = globalThis.window;
    prevDocument = globalThis.document;
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
    globalThis.window = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    globalThis.document = {
      addEventListener: vi.fn(),
      querySelectorAll: () => [],
      getElementById: () => null,
    };
  });

  afterEach(() => {
    globalThis.localStorage = prevLocalStorage;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  });

  it("clears stale Triton/custom patch state, resets program FX, and syncs FxRackUI on Single PCM rig recall", async () => {
    const { RegistrationManager } = await import("../src/components/registration-manager.js");
    const mgr = new RegistrationManager();

    mgr.recallSlot("A", 2);

    expect(mockComponents.tritonConsole.activeProg).toBeNull();
    expect(store.has("soundgig_active_patch_id")).toBe(false);
    expect(mockMultiLayer.setSingleInstrument).toHaveBeenCalledWith("electric_piano_1");
    expect(mockFxRack.beginProgramFxUpdate).toHaveBeenCalledTimes(1);
    expect(mockFxRack.endProgramFxUpdate).toHaveBeenCalledTimes(1);
    expect(mockComponents.fxRackUI.syncWithRack).toHaveBeenCalledTimes(1);
  });

  it("syncs FxRackUI and assigns fallback activeCombi metadata for custom Combi rig recall", async () => {
    const { RegistrationManager } = await import("../src/components/registration-manager.js");
    const mgr = new RegistrationManager();

    mgr.recallSlot("B", 3);
    expect(mockMultiLayer.setCombiPreset).toHaveBeenCalledWith("tokyo_city_pop");
    expect(mockComponents.tritonConsole.activeProg).toBeNull();
    expect(mockComponents.fxRackUI.syncWithRack).toHaveBeenCalledTimes(1);

    mockComponents.fxRackUI.syncWithRack.mockClear();
    mgr.banks.B[4] = {
      slot: 5,
      name: "My Custom Stack",
      type: "combi",
      isCombiMode: true,
      layers: [],
    };
    mgr.recallSlot("B", 5);
    expect(mockMultiLayer.activeCombi).toEqual({
      id: "rig_B_5",
      name: "My Custom Stack",
      category: "RIG",
    });
    expect(mockComponents.fxRackUI.syncWithRack).toHaveBeenCalledTimes(1);
  });

  it("syncs FxRackUI when recalling a Triton VA rig", async () => {
    const { RegistrationManager } = await import("../src/components/registration-manager.js");
    const mgr = new RegistrationManager();

    mgr.recallSlot("D", 2);
    expect(mockMultiLayer.setTritonVaProgram).toHaveBeenCalledWith({
      id: "A017",
      name: "Brian's Sync Lead",
    });
    expect(mockComponents.fxRackUI.syncWithRack).toHaveBeenCalledTimes(1);
  });

  it("syncs FxRackUI and clears stale Triton state across Setlist / Sound Cockpit applySelectedSound branches", async () => {
    const { GigHudUI } = await import("../src/components/gig-hud.js");
    const fakeHud = Object.create(GigHudUI.prototype);
    fakeHud.syncSoundDisplay = vi.fn();

    for (const sel of ["inst:electric_piano_1", "combi:tokyo_city_pop", "dual:acoustic_grand_piano+string_ensemble_1"]) {
      mockComponents.fxRackUI.syncWithRack.mockClear();
      mockComponents.tritonConsole.activeProg = { id: "A010", name: "Stale Triton Program" };
      store.set("soundgig_active_patch_id", "stale_custom_patch");

      fakeHud.applySelectedSound(sel, { fromSetlist: true });

      expect(mockComponents.tritonConsole.activeProg).toBeNull();
      expect(store.has("soundgig_active_patch_id")).toBe(false);
      expect(mockComponents.fxRackUI.syncWithRack).toHaveBeenCalledTimes(1);
    }

    mockComponents.fxRackUI.syncWithRack.mockClear();
    fakeHud.applySelectedSound("va:A017", { fromSetlist: true });
    expect(mockComponents.fxRackUI.syncWithRack).toHaveBeenCalledTimes(1);
  });

  it("clears stale Triton state and syncs FxRackUI when loading a saved patch from the Setlist sidebar", async () => {
    const { CustomPatchBrowserUI } = await import("../src/components/custom-patch-browser.js");
    const fakeBrowser = Object.create(CustomPatchBrowserUI.prototype);
    fakeBrowser.appCore = { multiLayerEngine: mockMultiLayer, fxRack: mockFxRack };
    fakeBrowser.renderPatchList = vi.fn();
    fakeBrowser.keySync = false;
    mockMultiLayer.resolveBankKey = (k) => k;
    mockMultiLayer.syncPinnedInstruments = vi.fn();
    mockMultiLayer.notifySplitChange = vi.fn();
    mockComponents.tritonConsole.activeProg = { id: "A010", name: "Stale Triton Program" };
    mockComponents.fxRackUI.syncWithRack.mockClear();

    fakeBrowser.handleLoadPatch({
      id: "song_versace",
      name: "Versace Setup",
      data: {
        layers: [{ inst: "electric_piano_1", name: "EP", enabled: true, gain: 1, oct: 0, fx: "clean" }],
        fx: {},
      },
    });

    expect(mockComponents.tritonConsole.activeProg).toBeNull();
    expect(store.get("soundgig_active_patch_id")).toBe("song_versace");
    expect(mockComponents.fxRackUI.syncWithRack).toHaveBeenCalledTimes(1);
  });
});

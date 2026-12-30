import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const readStudioFile = (rel) => fs.readFileSync(path.join(STUDIO_ROOT, rel), "utf8");

function makeEffect(defaults = {}) {
  const unit = {
    enabled: false,
    mix: 0,
    ...defaults,
    setBypass(bypassed) {
      this.enabled = !bypassed;
    },
    setMix(val) {
      this.mix = val;
    },
  };
  for (const key of Object.keys(defaults)) {
    if (key === "enabled" || key === "mix") continue;
    const setterName = `set${key[0].toUpperCase()}${key.slice(1)}`;
    if (typeof unit[setterName] !== "function") {
      unit[setterName] = (v) => {
        unit[key] = v;
      };
    }
  }
  // Ensure common snapshot adapter setters exist
  unit.setRate ||= (v) => { unit.rate = v; };
  unit.setDepth ||= (v) => { unit.depth = v; };
  unit.setFeedback ||= (v) => { unit.feedback = v; };
  unit.setDecay ||= (v) => { unit.decay = v; };
  unit.setShimmer ||= (v) => { unit.shimmerAmount = v; };
  unit.setDrive ||= (v) => { unit.drive = v; };
  unit.setTone ||= (v) => { unit.tone = v; };
  unit.setBits ||= (v) => { unit.bits = v; };
  unit.setDownsample ||= (v) => { unit.downsampleFreq = v; };
  unit.setPreDelay ||= (v) => { unit.preDelayMs = v; };
  unit.setDamping ||= (v) => { unit.dampingHz = v; };
  return unit;
}

function makeFakeRack() {
  const rack = {
    presetTrimNode: { gain: { value: 1 } },
    setPresetTrim(v) {
      this.presetTrimNode.gain.value = v;
    },
    reverb: makeEffect({ mix: 0.12, decay: 1.6, preDelayMs: 18, dampingHz: 4400 }),
    delay: makeEffect({ mix: 0.45, bpm: 120, division: 0.375, feedback: 0.3 }),
    chorus: makeEffect({ mix: 0.25, rate: 1.4, depth: 0.5 }),
    phaser: makeEffect({ mix: 0, rate: 0.6 }),
    tube: makeEffect({ mix: 1.0, drive: 0.4, tone: 12000 }),
    autopan: makeEffect({ mix: 0.5, rate: 2.0, depth: 0.4 }),
    bitcrusher: makeEffect({ mix: 0.65, bits: 8, downsampleFreq: 8000, drive: 1.2 }),
    shimmerReverb: makeEffect({ mix: 0.28, decay: 3.0, shimmerAmount: 0.5 }),
    masterEq: {
      enabled: true,
      lowDb: 0,
      midDb: 0,
      highDb: 0,
      setLowGain(v) { this.lowDb = v; },
      setMidGain(v) { this.midDb = v; },
      setHighGain(v) { this.highDb = v; },
      setEq(l, m, h) { this.lowDb = l; this.midDb = m; this.highDb = h; },
      setBypass(b) { this.enabled = !b; },
    },
    _beginCalls: 0,
    _endCalls: 0,
    beginProgramFxUpdate() {
      this._beginCalls += 1;
      for (const unit of this._chainEffects) {
        unit.setBypass(true);
        unit.mix = 0;
      }
      this.masterEq.setEq(0, 0, 0);
      this.masterEq.setBypass(false);
    },
    endProgramFxUpdate() {
      this._endCalls += 1;
    },
    applyPresetSync: vi.fn(),
    applyPreset: vi.fn(),
  };
  rack._chainEffects = [
    rack.reverb,
    rack.delay,
    rack.chorus,
    rack.phaser,
    rack.tube,
    rack.autopan,
    rack.bitcrusher,
    rack.shimmerReverb,
  ];
  return rack;
}

describe("Custom layered patch FX isolation", () => {
  let lsStore;
  let origLocalStorage;
  let origDocument;
  let origWindow;

  beforeEach(() => {
    lsStore = new Map();
    origLocalStorage = globalThis.localStorage;
    origDocument = globalThis.document;
    origWindow = globalThis.window;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
        setItem: (k, v) => lsStore.set(k, String(v)),
        removeItem: (k) => lsStore.delete(k),
        clear: () => lsStore.clear(),
      },
    });
    const makeStubEl = () => ({
      id: "",
      className: "",
      innerHTML: "",
      textContent: "",
      innerText: "",
      value: "",
      style: { setProperty: () => {} },
      dataset: {},
      classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
      setAttribute() {},
      getAttribute: () => null,
      addEventListener() {},
      removeEventListener() {},
      appendChild(child) { return child; },
      querySelector: () => null,
      querySelectorAll: () => [],
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        getElementById: () => null,
        createElement: () => makeStubEl(),
        body: makeStubEl(),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        innerWidth: 1440,
        innerHeight: 900,
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: origLocalStorage,
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: origDocument,
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: origWindow,
    });
  });

  it("captures dry rack with bypassed non-zero mix defaults as all-off v2 fxSnapshot and loads cleanly", async () => {
    const { CustomPatchBrowserUI } = await import("../src/components/custom-patch-browser.js");
    const rack = makeFakeRack();
    const mle = {
      layers: [{ id: 0, name: "Grand", inst: "acoustic_grand_piano", fx: "clean", gain: 0.9, enabled: true }],
      macros: { swell: 0, shimmer: 0, tone: 0.5, pad: 0.5 },
      snapshots: null,
      activeSnapshotIndex: null,
      resolveBankKey: (k) => k,
      syncLayerFx: vi.fn(),
      syncPinnedInstruments: vi.fn(),
      notifyLayerChange: vi.fn(),
      notifySplitChange: vi.fn(),
    };

    const browser = Object.create(CustomPatchBrowserUI.prototype);
    browser.appCore = { multiLayerEngine: mle, fxRack: rack };
    browser.renderPatchList = vi.fn();
    browser.keySync = false;

    const captured = browser._captureCurrentState("C");
    expect(captured.fxSchemaVersion).toBe(2);
    expect(captured.fx).toEqual({
      reverb: 0,
      delay: 0,
      chorus: 0,
      phaser: 0,
      tube: 0,
      eq: { low: 0, mid: 0, high: 0 },
    });
    for (const unitKey of ["reverb", "delay", "chorus", "phaser", "tube", "autopan", "bitcrusher", "shimmerReverb"]) {
      expect(captured.fxSnapshot.effects[unitKey].enabled).toBe(false);
    }

    // Dirty the rack before reloading
    rack.autopan.setBypass(false);
    rack.bitcrusher.setBypass(false);
    rack.delay.setBypass(false);
    rack.tube.setBypass(false);

    browser.handleLoadPatch({ id: "custom_dry_1", name: "Dry Stack", data: captured });

    for (const unitKey of ["reverb", "delay", "chorus", "phaser", "tube", "autopan", "bitcrusher", "shimmerReverb"]) {
      expect(rack[unitKey].enabled, `${unitKey} must stay bypassed`).toBe(false);
    }
  });

  it("restores only saved FX when reloading a custom patch after switching from a noisy patch", async () => {
    const { CustomPatchBrowserUI } = await import("../src/components/custom-patch-browser.js");
    const rack = makeFakeRack();
    rack.chorus.setBypass(false);
    rack.chorus.setMix(0.35);
    rack.shimmerReverb.setBypass(false);
    rack.shimmerReverb.setMix(0.42);
    rack.shimmerReverb.setShimmer(0.6);
    rack.masterEq.setEq(2, -1, 3);

    const mle = {
      layers: [{ id: 0, name: "EP + Pad", inst: "electric_piano_1", fx: "clean", gain: 0.85, enabled: true }],
      macros: { swell: 0, shimmer: 0.6, tone: 0.65, pad: 0.5 },
      snapshots: null,
      activeSnapshotIndex: null,
      resolveBankKey: (k) => k,
      syncLayerFx: vi.fn(),
      syncPinnedInstruments: vi.fn(),
      notifyLayerChange: vi.fn(),
      notifySplitChange: vi.fn(),
    };

    const browser = Object.create(CustomPatchBrowserUI.prototype);
    browser.appCore = { multiLayerEngine: mle, fxRack: rack };
    browser.renderPatchList = vi.fn();
    browser.keySync = false;

    const savedData = browser._captureCurrentState("G");

    // Simulate switching to a noisy patch with unwanted FX enabled
    rack.autopan.setBypass(false);
    rack.bitcrusher.setBypass(false);
    rack.delay.setBypass(false);
    rack.tube.setBypass(false);
    rack.chorus.setBypass(true);
    rack.shimmerReverb.setBypass(true);
    rack.masterEq.setEq(-4, 5, -6);

    browser.handleLoadPatch({ id: "custom_worship_1", name: "Worship Stack", data: savedData });

    expect(rack.chorus.enabled).toBe(true);
    expect(rack.chorus.mix).toBeCloseTo(0.35);
    expect(rack.shimmerReverb.enabled).toBe(true);
    expect(rack.shimmerReverb.mix).toBeCloseTo(0.42);
    expect(rack.masterEq.lowDb).toBe(2);
    expect(rack.masterEq.midDb).toBe(-1);
    expect(rack.masterEq.highDb).toBe(3);

    expect(rack.autopan.enabled).toBe(false);
    expect(rack.bitcrusher.enabled).toBe(false);
    expect(rack.delay.enabled).toBe(false);
    expect(rack.tube.enabled).toBe(false);
    expect(rack.reverb.enabled).toBe(false);
    expect(rack.phaser.enabled).toBe(false);
  });

  it("ignores legacy v1 boot-default mix leaks while preserving genuinely customized legacy FX", async () => {
    const { applyCustomPatchFx } = await import("../src/audio/fx-rack-snapshot.js");
    const rack = makeFakeRack();

    // Exact legacy v1 un-gated boot default leak signature
    rack.beginProgramFxUpdate();
    applyCustomPatchFx(rack, {
      fx: { reverb: 0.12, delay: 0.45, chorus: 0.25, phaser: 0, tube: 1, eq: { low: 0, mid: 0, high: 0 } },
    });
    rack.endProgramFxUpdate();

    expect(rack.reverb.enabled).toBe(false);
    expect(rack.delay.enabled).toBe(false);
    expect(rack.chorus.enabled).toBe(false);
    expect(rack.tube.enabled).toBe(false);
    expect(rack.phaser.enabled).toBe(false);

    // Genuinely customized legacy v1 FX should still restore
    rack.beginProgramFxUpdate();
    applyCustomPatchFx(rack, {
      fx: { reverb: 0.35, delay: 0.2, chorus: 0.4, phaser: 0, tube: 1, eq: { low: 1.5, mid: 0, high: 2.5 } },
    });
    rack.endProgramFxUpdate();

    expect(rack.reverb.enabled).toBe(true);
    expect(rack.reverb.mix).toBeCloseTo(0.35);
    expect(rack.delay.enabled).toBe(true);
    expect(rack.delay.mix).toBeCloseTo(0.2);
    expect(rack.chorus.enabled).toBe(true);
    expect(rack.chorus.mix).toBeCloseTo(0.4);
    expect(rack.tube.enabled).toBe(false); // Tube default 1.0 still guarded on v1
    expect(rack.masterEq.lowDb).toBe(1.5);
    expect(rack.masterEq.highDb).toBe(2.5);
  });

  it("prevents MultiLayerUI._bindEventsInternal and refreshScenesFromEngine from mutating FX rack", async () => {
    const src = readStudioFile("src/components/multi-layer-ui.js");
    const bindStart = src.indexOf("_bindEventsInternal()");
    const bindEnd = src.indexOf("snapshot-btn", bindStart);
    expect(bindStart).toBeGreaterThan(-1);
    expect(src.slice(bindStart, bindEnd)).not.toContain("this.applyAllMacros()");

    const { MultiLayerUI } = await import("../src/components/multi-layer-ui.js");
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const origMacros = multiLayerEngine.macros;

    try {
      multiLayerEngine.macros = { swell: 0.35, shimmer: 0.2, tone: 0.5, pad: 0.5 };
      const ui = Object.create(MultiLayerUI.prototype);
      ui.container = null;
      ui.updateSnapshotButtons = vi.fn();
      ui.setMacro = vi.fn();

      ui.refreshScenesFromEngine();

      expect(ui.setMacro).not.toHaveBeenCalled();
      expect(ui.updateSnapshotButtons).toHaveBeenCalledTimes(1);
    } finally {
      multiLayerEngine.macros = origMacros;
    }
  });

  it("resets FX rack, macros, and soundgig_active_patch_id when clearAllLayers() runs", async () => {
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const { audioCore } = await import("../src/audio/audio-core.js");
    const origRack = audioCore.fxRack;
    const origLayers = multiLayerEngine.layers;
    const origCombi = multiLayerEngine.activeCombi;
    const origMacros = multiLayerEngine.macros;
    const origPcm = multiLayerEngine.pcmEngine;

    const fakeRack = makeFakeRack();
    fakeRack.shimmerReverb.setBypass(false);
    fakeRack.autopan.setBypass(false);
    audioCore.fxRack = fakeRack;
    multiLayerEngine.pcmEngine = { preloadInstrument: vi.fn(() => Promise.resolve()), allNotesOff: vi.fn(), setSustainPedal: vi.fn() };
    localStorage.setItem("soundgig_active_patch_id", "custom_old_1");

    try {
      multiLayerEngine.clearAllLayers();

      expect(fakeRack._beginCalls).toBe(1);
      expect(fakeRack._endCalls).toBe(1);
      expect(fakeRack.shimmerReverb.enabled).toBe(false);
      expect(fakeRack.autopan.enabled).toBe(false);
      expect(localStorage.getItem("soundgig_active_patch_id")).toBeNull();
      expect(multiLayerEngine.macros.swell).toBe(0);
      expect(multiLayerEngine.macros.shimmer).toBe(0);
      expect(multiLayerEngine.macros.tone).toBe(0.5);
    } finally {
      audioCore.fxRack = origRack;
      multiLayerEngine.layers = origLayers;
      multiLayerEngine.activeCombi = origCombi;
      multiLayerEngine.macros = origMacros;
      multiLayerEngine.pcmEngine = origPcm;
    }
  });

  it("updates mle.activeCombi and soundgig_active_patch_id immediately on handleSavePatch()", async () => {
    const { CustomPatchBrowserUI } = await import("../src/components/custom-patch-browser.js");
    const { CustomModal } = await import("../src/components/custom-modal.js");
    const { patchStorage } = await import("../src/storage/patch-storage-manager.js");
    const { licenseManager } = await import("../src/security/license-manager.js");

    vi.spyOn(licenseManager, "hasProAccess").mockReturnValue(true);
    vi.spyOn(CustomModal, "prompt").mockResolvedValue("Sunday Pads [G]");
    vi.spyOn(patchStorage, "savePatch").mockResolvedValue({
      id: "patch_sunday_1",
      name: "Sunday Pads",
      data: {},
    });

    const mle = {
      layers: [{ id: 0, name: "Pad", inst: "pad_warm", fx: "clean", gain: 0.8, enabled: true }],
      activeCombi: { id: "factory_ballad", name: "Factory Ballad" },
      isCombiMode: false,
      macros: { swell: 0, shimmer: 0, tone: 0.5, pad: 0.5 },
      notifyLayerChange: vi.fn(),
    };
    const rack = makeFakeRack();
    const browser = Object.create(CustomPatchBrowserUI.prototype);
    browser.appCore = { multiLayerEngine: mle, fxRack: rack };
    browser.loadPatches = vi.fn().mockResolvedValue(undefined);

    await browser.handleSavePatch();

    expect(browser.activePatchId).toBe("patch_sunday_1");
    expect(localStorage.getItem("soundgig_active_patch_id")).toBe("patch_sunday_1");
    expect(mle.isCombiMode).toBe(true);
    expect(mle.activeCombi).toEqual({ id: "patch_sunday_1", name: "Sunday Pads" });
    expect(mle.notifyLayerChange).toHaveBeenCalledTimes(1);
    expect(browser.loadPatches).toHaveBeenCalledTimes(1);
  });

  it("restores FX and forces recall in GigHudUI._applySavedCustomPatch fallback before STAGE mounts", async () => {
    const { GigHudUI } = await import("../src/components/gig-hud.js");
    const { audioCore } = await import("../src/audio/audio-core.js");
    const { patchStorage } = await import("../src/storage/patch-storage-manager.js");
    const { registerComponent } = await import("../src/components/component-registry.js");
    const { captureFxSnapshot } = await import("../src/audio/fx-rack-snapshot.js");

    const origRack = audioCore.fxRack;
    const savedRack = makeFakeRack();
    savedRack.chorus.setBypass(false);
    savedRack.chorus.setMix(0.38);
    const fxSnapshot = captureFxSnapshot(savedRack);

    const liveRack = makeFakeRack();
    liveRack.autopan.setBypass(false);
    liveRack.bitcrusher.setBypass(false);
    liveRack.chorus.setBypass(true);
    audioCore.fxRack = liveRack;

    const fxRackUIMock = { syncWithRack: vi.fn() };
    registerComponent("multiLayerConsole", null);
    registerComponent("fxRackUI", fxRackUIMock);

    vi.spyOn(patchStorage, "getAllPatches").mockResolvedValue([
      {
        id: "pre_stage_custom_1",
        name: "Pre-Stage Stack",
        data: {
          layers: [{ id: 0, name: "EP", inst: "electric_piano_1", fx: "clean", gain: 0.9, enabled: true }],
          fxSnapshot,
          fxSchemaVersion: 2,
        },
      },
    ]);

    try {
      const fakeHud = Object.create(GigHudUI.prototype);
      fakeHud.syncSoundDisplay = vi.fn();

      fakeHud._applySavedCustomPatch("pre_stage_custom_1");
      await new Promise((r) => setTimeout(r, 0));

      expect(liveRack._beginCalls).toBe(1);
      expect(liveRack._endCalls).toBe(1);
      expect(liveRack.chorus.enabled).toBe(true);
      expect(liveRack.chorus.mix).toBeCloseTo(0.38);
      expect(liveRack.autopan.enabled).toBe(false);
      expect(liveRack.bitcrusher.enabled).toBe(false);
      expect(fxRackUIMock.syncWithRack).toHaveBeenCalledWith({ forceRecall: true });
    } finally {
      audioCore.fxRack = origRack;
      registerComponent("fxRackUI", null);
    }
  });

  it("captures and restores fxSnapshot on custom Combi Rig slots (A1-D8)", async () => {
    const { RegistrationManager } = await import("../src/components/registration-manager.js");
    const { audioCore } = await import("../src/audio/audio-core.js");
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const origRack = audioCore.fxRack;
    const origCombi = multiLayerEngine.activeCombi;
    const origCombiMode = multiLayerEngine.isCombiMode;
    const origSplitMode = multiLayerEngine.isSplitMode;
    const origVaMode = multiLayerEngine.isTritonVaMode;
    const origLayers = multiLayerEngine.layers;
    const origPcm = multiLayerEngine.pcmEngine;

    const liveRack = makeFakeRack();
    liveRack.shimmerReverb.setBypass(false);
    liveRack.shimmerReverb.setMix(0.33);
    audioCore.fxRack = liveRack;
    multiLayerEngine.pcmEngine = { preloadInstrument: vi.fn(() => Promise.resolve()), allNotesOff: vi.fn(), setSustainPedal: vi.fn() };

    try {
      multiLayerEngine.isCombiMode = true;
      multiLayerEngine.isSplitMode = false;
      multiLayerEngine.isTritonVaMode = false;
      multiLayerEngine.activeCombi = { id: "my_stage_mix", name: "My Stage Mix" };
      multiLayerEngine.layers = [
        { id: 0, name: "Piano", inst: "acoustic_grand_piano", fx: "clean", gain: 0.9, enabled: true },
      ];

      const mgr = new RegistrationManager();
      const snap = mgr.getCurrentSnapshot();
      expect(snap.fxSnapshot).toBeTruthy();
      expect(snap.fxSnapshot.effects.shimmerReverb.enabled).toBe(true);
      expect(snap.fxSnapshot.effects.shimmerReverb.params.mix).toBeCloseTo(0.33);

      // Dirty rack before recalling the saved Rig slot
      liveRack.autopan.setBypass(false);
      liveRack.bitcrusher.setBypass(false);
      liveRack.shimmerReverb.setBypass(true);

      mgr.banks.C[0] = { ...snap, slot: 1 };
      mgr.recallSlot("C", 1);

      expect(liveRack._beginCalls).toBe(1);
      expect(liveRack._endCalls).toBe(1);
      expect(liveRack.shimmerReverb.enabled).toBe(true);
      expect(liveRack.shimmerReverb.mix).toBeCloseTo(0.33);
      expect(liveRack.autopan.enabled).toBe(false);
      expect(liveRack.bitcrusher.enabled).toBe(false);
    } finally {
      audioCore.fxRack = origRack;
      multiLayerEngine.activeCombi = origCombi;
      multiLayerEngine.isCombiMode = origCombiMode;
      multiLayerEngine.isSplitMode = origSplitMode;
      multiLayerEngine.isTritonVaMode = origVaMode;
      multiLayerEngine.layers = origLayers;
      multiLayerEngine.pcmEngine = origPcm;
    }
  });

  it("uses neutral macro fallback in captureLayerScene when engine.macros is null", async () => {
    const { captureLayerScene } = await import("../src/components/multilayer/multilayer-helpers.js");
    const scene = captureLayerScene({ layers: [], macros: null }, 0);
    expect(scene.macros).toEqual({
      swell: 0,
      shimmer: 0,
      tone: 0.5,
      pad: 0.5,
    });
  });

  it("loads SAVED CUSTOM MIXES from patchStorage in SetlistDrawer when STAGE is unmounted", () => {
    const src = readStudioFile("src/components/setlist-drawer.js");
    expect(src).toContain('import { patchStorage } from "../storage/patch-storage-manager.js"');
    expect(src).toContain("this._savedCustomPatches");
    expect(src).toContain("patchStorage");
    expect(src).toContain(".getAllPatches()");
    expect(src).toContain("renderPatchOptions()");
  });

  it("resolves accurate top HUD active sound name across Triton, Split, Combi, and unsaved multi-layer mixes", async () => {
    const { GigHudUI } = await import("../src/components/gig-hud.js");
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const { registerComponent } = await import("../src/components/component-registry.js");

    const origSplit = multiLayerEngine.isSplitMode;
    const origVa = multiLayerEngine.isTritonVaMode;
    const origVaProg = multiLayerEngine.activeTritonVaProg;
    const origDual = multiLayerEngine.isDualLayerActive;
    const origCombiMode = multiLayerEngine.isCombiMode;
    const origCombi = multiLayerEngine.activeCombi;
    const origSingle = multiLayerEngine.activeSingleInst;
    const origLayers = multiLayerEngine.layers;
    const origSplitZones = multiLayerEngine.splitZones;

    try {
      // 1. Triton single program
      multiLayerEngine.isSplitMode = false;
      multiLayerEngine.isTritonVaMode = false;
      multiLayerEngine.isDualLayerActive = false;
      multiLayerEngine.isCombiMode = false;
      multiLayerEngine.activeCombi = null;
      multiLayerEngine.activeSingleInst = "acoustic_grand_piano";
      registerComponent("tritonConsole", { activeProg: { id: "A044", name: "Abletunes Upright" } });
      expect(GigHudUI.prototype.getActiveSoundName.call({})).toBe("Abletunes Upright");

      // 2. Split takes priority even when isCombiMode flag is stale true
      multiLayerEngine.isSplitMode = true;
      multiLayerEngine.isCombiMode = true;
      multiLayerEngine.activeCombi = { id: "stale_combi", name: "Stale Combi" };
      multiLayerEngine.splitZones = {
        lower: { inst: "synth_bass_1", name: "Warm Bass" },
        upper: { inst: "electric_piano_1", name: "Rhodes EP" },
      };
      expect(GigHudUI.prototype.getActiveSoundName.call({})).toBe("Split: Warm Bass / Rhodes EP");

      // 3. Active Combi
      multiLayerEngine.isSplitMode = false;
      multiLayerEngine.activeCombi = { id: "my_stack", name: "Sunday Worship Stack" };
      expect(GigHudUI.prototype.getActiveSoundName.call({})).toBe("Sunday Worship Stack");

      // 4. Unsaved multi-layer mix (isCombiMode && !activeCombi)
      multiLayerEngine.activeCombi = null;
      multiLayerEngine.layers = [
        { id: 0, inst: "acoustic_grand_piano", name: "Grand", enabled: true },
        { id: 1, inst: "pad_warm", name: "Warm Pad", enabled: true },
        { id: 2, inst: "string_ensemble_1", name: "Strings", enabled: true },
      ];
      expect(GigHudUI.prototype.getActiveSoundId.call({})).toBe("custom:unsaved_stack");
      expect(GigHudUI.prototype.getActiveSoundName.call({})).toBe("Grand + Warm Pad +1");
    } finally {
      registerComponent("tritonConsole", null);
      multiLayerEngine.isSplitMode = origSplit;
      multiLayerEngine.isTritonVaMode = origVa;
      multiLayerEngine.activeTritonVaProg = origVaProg;
      multiLayerEngine.isDualLayerActive = origDual;
      multiLayerEngine.isCombiMode = origCombiMode;
      multiLayerEngine.activeCombi = origCombi;
      multiLayerEngine.activeSingleInst = origSingle;
      multiLayerEngine.layers = origLayers;
      multiLayerEngine.splitZones = origSplitZones;
    }
  });

  it("updates dynamic HUD select option text when activeId stays split:custom", async () => {
    const { GigHudUI } = await import("../src/components/gig-hud.js");
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const origSplit = multiLayerEngine.isSplitMode;
    const origSplitZones = multiLayerEngine.splitZones;

    try {
      multiLayerEngine.isSplitMode = true;
      multiLayerEngine.splitZones = {
        lower: { inst: "synth_bass_1", name: "Jazz Bass" },
        upper: { inst: "electric_piano_1", name: "Stage EP" },
      };

      const dynamicOpt = {
        value: "split:custom",
        textContent: "Split: Old Bass / Old EP",
        selected: true,
        remove: vi.fn(),
      };
      const perfSelect = {
        value: "split:custom",
        options: [dynamicOpt],
        selectedIndex: 0,
        querySelector: (sel) => (sel.includes("data-dynamic-active") ? dynamicOpt : null),
        appendChild: vi.fn(),
      };
      const fakeHud = {
        _refs: {
          liveText: { textContent: "", title: "" },
          liveIcon: null,
          perfSelect,
          layerBtn: null,
          layerSelect: null,
        },
        _lastState: {},
        getActiveSoundId: GigHudUI.prototype.getActiveSoundId,
        getActiveSoundName: GigHudUI.prototype.getActiveSoundName,
        getSoundIcon: () => "split",
        isPadSound: () => false,
        syncRegistrationUi: vi.fn(),
        _syncPerformStageDeck: vi.fn(),
      };

      GigHudUI.prototype.syncSoundDisplay.call(fakeHud);

      expect(fakeHud._refs.liveText.textContent).toBe("Split: Jazz Bass / Stage EP");
      expect(dynamicOpt.textContent).toBe("Split: Jazz Bass / Stage EP");
    } finally {
      multiLayerEngine.isSplitMode = origSplit;
      multiLayerEngine.splitZones = origSplitZones;
    }
  });

  it("wires split change listener in GigHudUI and calls gigHud.syncSoundDisplay in RegistrationManager.recallSlot", async () => {
    const hudSrc = readStudioFile("src/components/gig-hud.js");
    expect(hudSrc).toContain("multiLayerEngine.addSplitChangeListener(() => {");

    const { RegistrationManager } = await import("../src/components/registration-manager.js");
    const { registerComponent } = await import("../src/components/component-registry.js");
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const origPcm = multiLayerEngine.pcmEngine;
    multiLayerEngine.pcmEngine = { preloadInstrument: vi.fn(() => Promise.resolve()), allNotesOff: vi.fn(), setSustainPedal: vi.fn() };
    const syncSoundDisplay = vi.fn();
    registerComponent("gigHud", { syncSoundDisplay });

    try {
      const mgr = new RegistrationManager();
      mgr.banks.A[0] = { slot: 1, name: "Piano", type: "single", activeSingleInst: "acoustic_grand_piano" };
      mgr.recallSlot("A", 1);
      expect(syncSoundDisplay).toHaveBeenCalled();
    } finally {
      registerComponent("gigHud", null);
      multiLayerEngine.pcmEngine = origPcm;
    }
  });

  it("preserves Triton VA programs and clears stale activeCombi when entering STAGE with preserveActive", async () => {
    const { multiLayerEngine } = await import("../src/audio/multi-layer-engine.js");
    const origVa = multiLayerEngine.isTritonVaMode;
    const origVaProg = multiLayerEngine.activeTritonVaProg;
    const origCombiMode = multiLayerEngine.isCombiMode;
    const origCombi = multiLayerEngine.activeCombi;
    const origDual = multiLayerEngine.isDualLayerActive;
    const origLayers = multiLayerEngine.layers;
    const origPcm = multiLayerEngine.pcmEngine;
    multiLayerEngine.pcmEngine = { preloadInstrument: vi.fn(() => Promise.resolve()), allNotesOff: vi.fn(), setSustainPedal: vi.fn() };

    try {
      // 1. Active Triton VA program survives visiting STAGE
      multiLayerEngine.isTritonVaMode = true;
      multiLayerEngine.activeTritonVaProg = { id: "A017", name: "Brian's Sync Lead" };
      multiLayerEngine.isCombiMode = false;
      multiLayerEngine.toggleCombiMode(true, { preserveActive: true });
      expect(multiLayerEngine.isTritonVaMode).toBe(true);
      expect(multiLayerEngine.activeTritonVaProg?.id).toBe("A017");

      // 2. Single sound entering STAGE clears stale activeCombi
      multiLayerEngine.isTritonVaMode = false;
      multiLayerEngine.activeTritonVaProg = null;
      multiLayerEngine.isCombiMode = false;
      multiLayerEngine.isDualLayerActive = false;
      multiLayerEngine.activeCombi = { id: "stale_combi", name: "Old Combi" };
      multiLayerEngine.layers = [{ id: 0, inst: "electric_piano_1", name: "EP", enabled: true }];
      multiLayerEngine.toggleCombiMode(true, { preserveActive: true });
      expect(multiLayerEngine.isCombiMode).toBe(true);
      expect(multiLayerEngine.activeCombi).toBeNull();
    } finally {
      multiLayerEngine.isTritonVaMode = origVa;
      multiLayerEngine.activeTritonVaProg = origVaProg;
      multiLayerEngine.isCombiMode = origCombiMode;
      multiLayerEngine.activeCombi = origCombi;
      multiLayerEngine.isDualLayerActive = origDual;
      multiLayerEngine.layers = origLayers;
      multiLayerEngine.pcmEngine = origPcm;
    }
  });

  it("aligns FX rack header preset label priority with GigHudUI", () => {
    const fxUiSrc = readStudioFile("src/components/fx-rack-ui.js");
    expect(fxUiSrc).toContain('getComponent("gigHud")?.getActiveSoundName?.()');
    const splitIdx = fxUiSrc.indexOf("if (ml?.isSplitMode)");
    const combiIdx = fxUiSrc.indexOf("else if (ml?.isCombiMode && ml?.activeCombi)");
    expect(splitIdx).toBeGreaterThan(-1);
    expect(combiIdx).toBeGreaterThan(splitIdx);
  });
});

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
    multiLayerEngine.pcmEngine = { preloadInstrument: vi.fn(), allNotesOff: vi.fn(), setSustainPedal: vi.fn() };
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
});

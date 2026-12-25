import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");

function readCssBundle(relPath) {
  const fullPath = path.join(STUDIO_SRC, relPath);
  const raw = fs.readFileSync(fullPath, "utf8");
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
}

describe("B5 Maintainability Characterization (M-1)", () => {
  let prevWindow;
  let prevLocalStorage;
  let prevDocument;

  beforeEach(() => {
    prevWindow = globalThis.window;
    prevLocalStorage = globalThis.localStorage;
    prevDocument = globalThis.document;

    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
    globalThis.window = {
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    };
    const makeStubEl = (tag = "div") => ({
      tagName: String(tag).toUpperCase(),
      id: "",
      className: "",
      innerHTML: "",
      textContent: "",
      style: {},
      dataset: {},
      classList: {
        add() {},
        remove() {},
        contains: () => false,
        toggle() {},
      },
      setAttribute() {},
      getAttribute: () => null,
      addEventListener() {},
      removeEventListener() {},
      appendChild(child) {
        return child;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    });

    globalThis.document = {
      getElementById: () => null,
      createElement: (tag) => makeStubEl(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      body: {
        appendChild(child) {
          return child;
        },
        classList: {
          add() {},
          remove() {},
          contains: () => false,
          toggle() {},
        },
      },
      documentElement: {
        getAttribute: () => null,
        setAttribute() {},
      },
    };
  });

  afterEach(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  });

  it("characterizes GigHudUI preset catalog, layer groups, and sound identity contracts", async () => {
    const [{ GigHudUI }, { multiLayerEngine }] = await Promise.all([
      import("../src/components/gig-hud.js"),
      import("../src/audio/multi-layer-engine.js"),
    ]);

    const proto = GigHudUI.prototype;
    const presetGroups = proto.getPerformancePresetGroups.call({});
    expect(Array.isArray(presetGroups)).toBe(true);
    expect(presetGroups.length).toBe(6);
    expect(presetGroups.every((g) => g.label && Array.isArray(g.items) && g.items.length > 0)).toBe(true);

    const layerGroups = proto.getLayerSoundbankGroups.call({});
    expect(layerGroups.length).toBe(4);
    expect(layerGroups[0].items.some((i) => i.id === "roland_sc55_warm_pad")).toBe(true);
    expect(layerGroups[2].items.some((i) => i.id === "string_ensemble_1")).toBe(true);

    const sortedBanks = proto.getLayerSoundbanks.call({});
    expect(sortedBanks.length).toBeGreaterThan(20);

    // Sound ID / Name / Icon resolution across modes
    const origSplit = multiLayerEngine.isSplitMode;
    const origVa = multiLayerEngine.isTritonVaMode;
    const origDual = multiLayerEngine.isDualLayerActive;
    const origCombi = multiLayerEngine.isCombiMode;
    const origSingle = multiLayerEngine.activeSingleInst;
    try {
      multiLayerEngine.isSplitMode = true;
      multiLayerEngine.splitZones = {
        lower: { name: "Synth Bass" },
        upper: { name: "Grand Piano" },
      };
      expect(proto.getActiveSoundId.call({})).toBe("split:custom");
      expect(proto.getActiveSoundName.call({})).toBe("Split: Synth Bass / Grand Piano");
      expect(proto.getSoundIcon.call({})).toBe("split");

      multiLayerEngine.isSplitMode = false;
      multiLayerEngine.isTritonVaMode = false;
      multiLayerEngine.isDualLayerActive = false;
      multiLayerEngine.isCombiMode = false;
      multiLayerEngine.activeSingleInst = "acoustic_grand_piano";
      expect(proto.getActiveSoundId.call({})).toBe("inst:acoustic_grand_piano");
      expect(proto.getSoundIcon.call({})).toBe("piano");
    } finally {
      multiLayerEngine.isSplitMode = origSplit;
      multiLayerEngine.isTritonVaMode = origVa;
      multiLayerEngine.isDualLayerActive = origDual;
      multiLayerEngine.isCombiMode = origCombi;
      multiLayerEngine.activeSingleInst = origSingle;
    }
  });

  it("characterizes MultiLayerUI pad classification and scene/macro snapshot contracts", async () => {
    const [{ MultiLayerUI, isPadTimbre }, { multiLayerEngine }] = await Promise.all([
      import("../src/components/multi-layer-ui.js"),
      import("../src/audio/multi-layer-engine.js"),
    ]);

    expect(isPadTimbre("roland_sc55_warm_pad")).toBe(true);
    expect(isPadTimbre("string_ensemble_1", "Triton Stereo Strings")).toBe(true);
    expect(isPadTimbre("acoustic_grand_piano", "Grand Piano")).toBe(false);
    expect(isPadTimbre("", "")).toBe(false);

    // Exercise scene capture, save, and recall on a lightweight MultiLayerUI instance
    const origLayers = multiLayerEngine.layers.map((l) => ({ ...l }));
    const origMacros = multiLayerEngine.macros ? { ...multiLayerEngine.macros } : null;
    const origSnapshots = multiLayerEngine.snapshots ? [...multiLayerEngine.snapshots] : null;
    const origActiveSnap = multiLayerEngine.activeSnapshotIndex;
    const origSetGain = multiLayerEngine.setLayerGain;
    const origToggleLayer = multiLayerEngine.toggleLayer;
    const origSetOct = multiLayerEngine.setLayerOctave;
    const origSetFx = multiLayerEngine.setLayerFx;
    const origSetPan = multiLayerEngine.setLayerPan;
    const origSetAuxSend = multiLayerEngine.setLayerAuxSend;
    const origSetSend = multiLayerEngine.setLayerReverbSend;

    try {
      const ui = Object.create(MultiLayerUI.prototype);
      ui.container = null;
      ui.updateLayerFaders = () => {};
      ui.updateSnapshotButtons = () => {};
      ui.applyAllMacros = () => {};

      multiLayerEngine.setLayerGain = (i, v) => {
        if (multiLayerEngine.layers[i]) multiLayerEngine.layers[i].gain = v;
      };
      multiLayerEngine.toggleLayer = (i, en) => {
        if (multiLayerEngine.layers[i]) multiLayerEngine.layers[i].enabled = en;
      };
      multiLayerEngine.setLayerOctave = (i, v) => {
        if (multiLayerEngine.layers[i]) multiLayerEngine.layers[i].oct = v;
      };
      multiLayerEngine.setLayerFx = () => {};
      multiLayerEngine.setLayerPan = (i, v) => {
        if (multiLayerEngine.layers[i]) multiLayerEngine.layers[i].pan = v;
      };
      multiLayerEngine.setLayerAuxSend = (i, bus, v) => {
        if (!multiLayerEngine.layers[i]) return;
        if (bus === "A") multiLayerEngine.layers[i].reverbSendA = v;
        if (bus === "B") multiLayerEngine.layers[i].reverbSendB = v;
      };
      multiLayerEngine.setLayerReverbSend = (i, bus, v) => {
        if (!multiLayerEngine.layers[i]) return;
        if (bus === "A") multiLayerEngine.layers[i].reverbSendA = v;
        if (bus === "B") multiLayerEngine.layers[i].reverbSendB = v;
      };

      multiLayerEngine.macros = { swell: 0.25, tone: 0.7, shimmer: 0.4 };
      multiLayerEngine.snapshots = [null, null, null, null];
      if (multiLayerEngine.layers[0]) {
        multiLayerEngine.layers[0].gain = 0.85;
        multiLayerEngine.layers[0].enabled = true;
        multiLayerEngine.layers[0].oct = 1;
      }

      ui.saveSnapshot(0);
      expect(multiLayerEngine.snapshots[0]).not.toBeNull();
      expect(multiLayerEngine.snapshots[0].macros).toEqual({
        swell: 0.25,
        tone: 0.7,
        shimmer: 0.4,
      });

      // Mutate layer 0 and macros, then recall scene 0
      if (multiLayerEngine.layers[0]) {
        multiLayerEngine.layers[0].gain = 0.2;
        multiLayerEngine.layers[0].enabled = false;
        multiLayerEngine.layers[0].oct = -1;
      }
      multiLayerEngine.macros = { swell: 0.9, tone: 0.1, shimmer: 0.9 };

      ui.recallSnapshot(0);
      expect(multiLayerEngine.activeSnapshotIndex).toBe(0);
      expect(multiLayerEngine.macros).toEqual({
        swell: 0.25,
        tone: 0.7,
        shimmer: 0.4,
      });
      if (multiLayerEngine.layers[0]) {
        expect(multiLayerEngine.layers[0].gain).toBeCloseTo(0.85, 3);
        expect(multiLayerEngine.layers[0].enabled).toBe(true);
        expect(multiLayerEngine.layers[0].oct).toBe(1);
      }
    } finally {
      origLayers.forEach((l, i) => {
        if (multiLayerEngine.layers[i]) Object.assign(multiLayerEngine.layers[i], l);
      });
      multiLayerEngine.macros = origMacros;
      multiLayerEngine.snapshots = origSnapshots;
      multiLayerEngine.activeSnapshotIndex = origActiveSnap;
      multiLayerEngine.setLayerGain = origSetGain;
      multiLayerEngine.toggleLayer = origToggleLayer;
      multiLayerEngine.setLayerOctave = origSetOct;
      multiLayerEngine.setLayerFx = origSetFx;
      multiLayerEngine.setLayerPan = origSetPan;
      multiLayerEngine.setLayerAuxSend = origSetAuxSend;
      multiLayerEngine.setLayerReverbSend = origSetSend;
    }
  });

  it("characterizes workstation.css full responsibility coverage (shell, HUD, popovers, chords, modals, grooves, demo, system)", () => {
    const css = readCssBundle("css/workstation.css");
    const requiredSelectors = [
      ".gig-hud-bar",
      ".latency-popover",
      ".chord-station-card",
      ".license-modal-backdrop",
      ".floating-license-pill",
      "#groove-station-mount",
      ".demo-station-card",
      ".custom-modal-overlay",
      ".logger-console",
    ];
    for (const sel of requiredSelectors) {
      expect(css).toContain(sel);
    }
  });

  it("characterizes triton.css full responsibility coverage across ordered @import partials", () => {
    const css = readCssBundle("css/triton.css");
    const requiredSelectors = [
      ".triton-prog-cell",
      ".split-visual-map",
      ".layer-strips-rack",
      ".timbre-picker-trigger",
      ".macro-cell.macro-cell-drone",
      ".dsp-modal-overlay",
      "@media (max-height: 460px) and (orientation: landscape)",
    ];
    for (const sel of requiredSelectors) {
      expect(css).toContain(sel);
    }
  });

  it("verifies Kaoss X/Y touch isolation, mini wheel bay removal, Android curve hiding, and emoji-free Combi names", () => {
    const kbJs = fs.readFileSync(
      path.join(STUDIO_SRC, "components/virtual-keyboard.js"),
      "utf8",
    );
    const kbCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/keyboard.css"),
      "utf8",
    );
    const mlEngineFiles = [
      "audio/multi-layer-engine.js",
      "audio/multilayer/combi-presets-signature.js",
      "audio/multilayer/combi-presets-jazz-retro.js",
      "audio/multilayer/combi-presets-stage-icons.js",
    ];
    const mlEngineJs = mlEngineFiles
      .map((rel) => fs.readFileSync(path.join(STUDIO_SRC, rel), "utf8"))
      .join("\n");

    // Mini pitch / mod-air bar removed from keyboard-controls-bar; large WHEELS toggle kept
    expect(kbJs).not.toContain('id="pitch-bend-track"');
    expect(kbJs).not.toContain('id="mod-wheel-track"');
    expect(kbJs).toContain('id="hud-wheels-btn"');

    // Velocity curve strip marked and hidden on Android
    expect(kbJs).toContain("velocity-curve-unit");
    expect(kbCss).toMatch(/html\.sg-android-native\s+\.velocity-curve-unit\s*\{[\s\S]*display:\s*none\s*!important/);

    // Kaoss X/Y Pad isolation: getKeyFromPoint clips to rollContainer + control bays, triggerPointerMove ignores non-piano touches
    expect(kbJs).toContain("if (!prevTouch) return;");
    expect(kbJs).toContain("if (this._isPointInsideControlBay(x, y)) return null;");
    expect(kbJs).toContain("this._markGeomDirty?.();");

    // Combi preset names have no leading OS emojis or stars
    expect(mlEngineJs).not.toMatch(/name:\s*"(?:[\u{1F300}-\u{1FAFF}\u2600-\u27BF★])/u);
  });

  it("characterizes multi-layer-engine.js re-exported catalog and registry surface", async () => {
    const ml = await import("../src/audio/multi-layer-engine.js");
    expect(Object.keys(ml.COMBI_PRESETS).length).toBe(84);
    expect(ml.DEFAULT_COMBI_FX_PRESETS).toBeTruthy();
    expect(Array.isArray(ml.COMBI_TIMBRES)).toBe(true);
    expect(typeof ml.getTimbreDisplayName).toBe("function");
    expect(typeof ml.getUserBanks).toBe("function");
    expect(typeof ml.registerUserBank).toBe("function");
    expect(typeof ml.unregisterUserBank).toBe("function");
  });

  it("characterizes native-pcm-engine.js re-exported catalog, trim, and insert processor surface", async () => {
    const pcm = await import("../src/audio/native-pcm-engine.js");
    expect(pcm.INST_ALIASES).toBeTruthy();
    expect(pcm.LAYER_FX_OPTIONS).toBeTruthy();
    expect(typeof pcm.getInstrumentTrimGain).toBe("function");
    expect(typeof pcm.noteNameToMidi).toBe("function");
    expect(typeof pcm.LayerInsertProcessor).toBe("function");
    expect(typeof pcm.NativePcmEngine).toBe("function");
    expect(pcm.getInstrumentTrimGain("acoustic_grand_piano")).toBe(1.29);
    expect(pcm.noteNameToMidi("C4")).toBe(60);
  });
});

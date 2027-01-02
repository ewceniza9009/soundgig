import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isValidBanksShape } from "../src/security/setlist-validation.js";
import {
  applyRigBackupExtras,
  buildRigBackupPayload,
  parseRigBackupPayload,
  RIG_BACKUP_EXTRA_KEYS,
} from "../src/storage/rig-backup.js";
import {
  FACTORY_SPLIT_PRESETS,
  MAX_SPLIT_PRESETS,
  SPLIT_PRESETS_STORAGE_KEY,
  SplitPresetStore,
} from "../src/storage/split-preset-store.js";

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createMockEngine() {
  return {
    isSplitMode: false,
    splitPointMidi: 60,
    splitZones: {
      lower: { inst: "synth_bass_1", name: "Synth Bass", fx: "warm_eq", gain: 1.0, oct: 0 },
      upper: { inst: "current_stack", name: "Current Stack", fx: "clean", gain: 1.0, oct: 0 },
    },
    toggleSplitMode: vi.fn(),
    setSplitPointMidi: vi.fn(),
    setSplitZoneInstrument: vi.fn(),
    setSplitZoneStack: vi.fn(),
    setSplitZoneFx: vi.fn(),
    setSplitZoneOctave: vi.fn(),
    setSplitZoneGain: vi.fn(),
  };
}

const readSrc = (rel) => readFileSync(resolve(import.meta.dirname, "..", rel), "utf8");

describe("SplitPresetStore", () => {
  it("exposes all 5 canonical factory split presets with valid bounds", () => {
    const ids = FACTORY_SPLIT_PRESETS.map((p) => p.id);
    expect(ids).toEqual(["dub_roots", "moog_ep", "slap_brass", "upright_piano", "synth_sync"]);
    for (const p of FACTORY_SPLIT_PRESETS) {
      expect(p.splitPointMidi).toBeGreaterThanOrEqual(36);
      expect(p.splitPointMidi).toBeLessThanOrEqual(96);
      expect(p.lower.gain).toBeGreaterThanOrEqual(0);
      expect(p.lower.gain).toBeLessThanOrEqual(1.5);
      expect(p.upper.gain).toBeGreaterThanOrEqual(0);
      expect(p.upper.gain).toBeLessThanOrEqual(1.5);
      expect(p.lower.oct).toBeGreaterThanOrEqual(-2);
      expect(p.lower.oct).toBeLessThanOrEqual(2);
      expect(p.upper.oct).toBeGreaterThanOrEqual(-2);
      expect(p.upper.oct).toBeLessThanOrEqual(2);
    }
  });

  it("saves, normalizes, reloads, updates, renames, and deletes split presets", () => {
    const storage = createMemoryStorage();
    const store = new SplitPresetStore(storage);
    const longName = `  ${"W".repeat(120)}  `;

    const saved = store.savePreset({
      name: longName,
      splitPointMidi: 120,
      lower: { inst: "m1_slap_bass", fx: "punch_comp", gain: 9, oct: -5 },
      upper: { inst: "electric_piano_1", fx: "autopan_wide", gain: -1, oct: 7 },
    });

    expect(saved).not.toBeNull();
    if (!saved) return;
    expect(saved.name.length).toBe(80);
    expect(saved.splitPointMidi).toBe(96);
    expect(saved.lower.gain).toBe(1.5);
    expect(saved.lower.oct).toBe(-2);
    expect(saved.upper.gain).toBe(0);
    expect(saved.upper.oct).toBe(2);
    expect(store.activePresetId).toBe(`user:${saved.id}`);

    const reloaded = new SplitPresetStore(storage);
    expect(reloaded.getAll()).toHaveLength(1);
    expect(reloaded.getById(saved.id)?.lower.inst).toBe("m1_slap_bass");

    const updated = reloaded.updatePreset(saved.id, {
      splitPointMidi: 20,
      lower: { inst: "acoustic_bass", fx: "warm_eq", gain: 0.85, oct: 0 },
    });
    expect(updated?.splitPointMidi).toBe(36);
    expect(updated?.lower.inst).toBe("acoustic_bass");
    expect(updated?.lower.gain).toBe(0.85);

    const renamed = reloaded.renamePreset(saved.id, "  Sunday Bass + Rhodes  ");
    expect(renamed?.name).toBe("Sunday Bass + Rhodes");
    expect(new SplitPresetStore(storage).getById(saved.id)?.name).toBe("Sunday Bass + Rhodes");

    reloaded.setActivePresetId(`user:${saved.id}`);
    expect(reloaded.deletePreset(saved.id)).toBe(true);
    expect(reloaded.activePresetId).toBeNull();
    expect(reloaded.getAll()).toHaveLength(0);
    expect(new SplitPresetStore(storage).getAll()).toHaveLength(0);
  });

  it("enforces MAX_SPLIT_PRESETS cap", () => {
    const storage = createMemoryStorage();
    const store = new SplitPresetStore(storage);
    for (let i = 0; i < MAX_SPLIT_PRESETS; i++) {
      expect(store.savePreset({ name: `Split ${i}` })).not.toBeNull();
    }
    expect(store.savePreset({ name: "Overflow Split" })).toBeNull();
    expect(store.getAll()).toHaveLength(MAX_SPLIT_PRESETS);
  });

  it("applies user and current_stack presets to the multi-layer engine", () => {
    const store = new SplitPresetStore(createMemoryStorage());
    const engine = createMockEngine();
    const preset = store.savePreset({
      name: "Bass + Follow Stack",
      splitPointMidi: 58,
      lower: { inst: "synth_bass_1", fx: "punch_comp", gain: 0.9, oct: -1 },
      upper: { inst: "current_stack", fx: "clean", gain: 1.1, oct: 1 },
    });
    expect(preset).not.toBeNull();
    if (!preset) return;

    store.activePresetId = null;
    expect(store.applyToEngine(preset, engine, "user")).toBe(true);
    expect(engine.toggleSplitMode).toHaveBeenCalledWith(true);
    expect(engine.setSplitPointMidi).toHaveBeenCalledWith(58);
    expect(engine.setSplitZoneInstrument).toHaveBeenCalledWith("lower", "synth_bass_1");
    expect(engine.setSplitZoneStack).toHaveBeenCalledWith("upper");
    expect(engine.setSplitZoneFx).toHaveBeenCalledWith("lower", "punch_comp");
    expect(engine.setSplitZoneFx).toHaveBeenCalledWith("upper", "clean");
    expect(engine.setSplitZoneOctave).toHaveBeenCalledWith("lower", -1);
    expect(engine.setSplitZoneOctave).toHaveBeenCalledWith("upper", 1);
    expect(engine.setSplitZoneGain).toHaveBeenCalledWith("lower", 0.9);
    expect(engine.setSplitZoneGain).toHaveBeenCalledWith("upper", 1.1);
    expect(store.activePresetId).toBe(`user:${preset.id}`);
  });

  it("round-trips saved splits inside .mkgig Rig Backup v2", () => {
    expect(RIG_BACKUP_EXTRA_KEYS.splitPresets).toBe(SPLIT_PRESETS_STORAGE_KEY);
    const sourceStorage = createMemoryStorage();
    const store = new SplitPresetStore(sourceStorage);
    store.savePreset({
      name: "Gospel Split",
      splitPointMidi: 57,
      lower: { inst: "synth_bass_1", fx: "warm_eq", gain: 1.0, oct: 0 },
      upper: { inst: "drawbar_organ", fx: "rotary", gain: 1.05, oct: 0 },
    });

    const banks = {
      A: [{ slot: 1, name: "Gospel Rig", type: "combi", activeCombiId: "worship_grand_pad" }],
      B: [],
      C: [],
      D: [],
    };
    const payload = buildRigBackupPayload(banks, sourceStorage);
    const parsed = parseRigBackupPayload(JSON.stringify(payload), isValidBanksShape);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const targetStorage = createMemoryStorage();
    applyRigBackupExtras(parsed.extras, targetStorage);
    const restored = new SplitPresetStore(targetStorage).getAll();
    expect(restored).toHaveLength(1);
    expect(restored[0].name).toBe("Gospel Split");
    expect(restored[0].upper.inst).toBe("drawbar_organ");
  });
});

describe("Saved Splits UI & Recall Wiring", () => {
  it("wires Saved Splits bar controls and CustomModal dialogs in SplitConsoleUI", () => {
    const src = readSrc("src/components/split-console-ui.js");
    expect(src).toContain("splitPresetStore");
    expect(src).toContain("CustomModal");
    expect(src).toContain('id="split-preset-select"');
    expect(src).toContain('id="btn-split-save"');
    expect(src).toContain('id="btn-split-update"');
    expect(src).toContain('id="btn-split-rename"');
    expect(src).toContain('id="btn-split-delete"');
    expect(src).toContain("clearActiveIfFactory");
  });

  it("integrates split_user: recall in GigHudUI and SetlistDrawer without breaking preset group count", () => {
    const hud = readSrc("src/components/gig-hud.js");
    expect(hud).toContain("splitPresetStore");
    expect(hud).toContain("split_user:");
    expect(hud).toContain("SAVED SPLITS");
    expect(hud).toContain('getFactoryById(splitType)');

    const setlist = readSrc("src/components/setlist-drawer.js");
    expect(setlist).toContain("splitPresetStore");
    expect(setlist).toContain("SAVED SPLIT COMBINATIONS");
    expect(setlist).toContain("split_user:");
  });

  it("provides Sunlight Light Mode rules for the Saved Splits bar", () => {
    const lightCss = readSrc("src/css/light-app.css");
    expect(lightCss).toContain('[data-theme="light"] .split-presets-bar');
    expect(lightCss).toContain('[data-theme="light"] .split-preset-select');
    expect(lightCss).toContain('[data-theme="light"] .split-preset-btn-primary');
    expect(lightCss).toContain('[data-theme="light"] .split-preset-btn-danger');
  });

  it("includes LEARN SPLIT, SWAP, per-zone SUSTAIN toggle, and activity LEDs in SplitConsoleUI", () => {
    const src = readSrc("src/components/split-console-ui.js");
    expect(src).toContain('id="btn-split-learn"');
    expect(src).toContain('id="btn-split-swap"');
    expect(src).toContain("split-sustain-btn");
    expect(src).toContain("split-zone-led");
    expect(src).toContain("swapSplitZones");
    expect(src).toContain("setSplitZoneSustain");
  });
});

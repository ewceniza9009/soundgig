import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getLegacyBrandPrefix,
  migrateLegacyStorage,
} from "../src/utils/storage-migration.js";
import { isValidBanksShape } from "../src/security/setlist-validation.js";
import {
  buildRigBackupPayload,
  parseRigBackupPayload,
} from "../src/storage/rig-backup.js";
import {
  SetlistStore,
  transposeChartText,
  buildSetlistTimeline,
  formatSetlistNotesHtml,
} from "../src/storage/setlist-store.js";
import {
  FxPatchMemoryStore,
  resolveFxPatchKey,
} from "../src/storage/fx-patch-memory.js";
import { buildHealthSnapshot } from "../src/utils/performance-health.js";
import { buildCrashRecoverySummary } from "../src/utils/crash-recovery.js";
import { FxRackUI } from "../src/components/fx-rack-ui.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

function makeFxSnapshot(reverbMix = 0.25, chorusMix = 0.0) {
  return {
    schema: 1,
    capturedAt: 1700000000000,
    presetTrim: 1,
    effects: {
      reverb: { enabled: reverbMix > 0, params: { mix: reverbMix } },
      chorus: { enabled: chorusMix > 0, params: { mix: chorusMix } },
    },
  };
}

describe("Live-Gig Workflow Smoke Suite", () => {
  let prevStorage;
  let prevDocument;
  let prevWindow;
  let prevHTMLElement;

  beforeEach(() => {
    prevStorage = globalThis.localStorage;
    prevDocument = globalThis.document;
    prevWindow = globalThis.window;
    prevHTMLElement = globalThis.HTMLElement;
    globalThis.localStorage = createMemoryStorage();
    if (typeof globalThis.HTMLElement === "undefined") {
      globalThis.HTMLElement = class HTMLElement {};
    }
  });

  afterEach(() => {
    globalThis.localStorage = prevStorage;
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    if (prevHTMLElement === undefined) delete globalThis.HTMLElement;
    else globalThis.HTMLElement = prevHTMLElement;
  });

  it("Flow 1: migrates legacy storage, validates banks, and round-trips a v2 gig backup", () => {
    const legacy = getLegacyBrandPrefix();
    const store = createMemoryStorage({
      [`${legacy}_midikey_registrations`]: JSON.stringify({
        A: [{ slot: 1, type: "single", name: "Concert Grand" }],
        B: [],
        C: [],
        D: [],
      }),
    });

    expect(migrateLegacyStorage(store)).toBe(1);
    const banks = JSON.parse(store.getItem("soundgig_registrations"));
    expect(isValidBanksShape(banks)).toBe(true);

    const backup = buildRigBackupPayload(banks, store);
    const parsed = parseRigBackupPayload(JSON.stringify(backup), isValidBanksShape);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.version).toBe(2);
      expect(parsed.banks.A[0].name).toBe("Concert Grand");
    }
  });

  it("Flow 2: persists setlist song with backing track, transposes chords, extracts timeline, and escapes XSS", () => {
    const store = createMemoryStorage();
    const setlist = new SetlistStore(store);
    const rawChart = [
      "[INTRO]",
      "Cue: Soft EP swell",
      "Cmaj7   Am7/G   Fmaj7",
      "When the lights <script>alert(1)</script> go down",
      "<img src=x onerror=alert(2)>",
    ].join("\n");

    setlist.addSong({
      title: "Opening Ballad",
      key: "C",
      bank: "A",
      slot: 1,
      patchId: "triton:001",
      patchName: "Stage Grand",
      backingTrackId: "trk_01",
      backingTrackName: "Opening.wav",
      bpm: 78,
      transpose: 2,
      notes: rawChart,
    });

    const reloaded = new SetlistStore(store);
    expect(reloaded.songs).toHaveLength(1);
    expect(reloaded.songs[0].backingTrackId).toBe("trk_01");
    expect(reloaded.songs[0].backingTrackName).toBe("Opening.wav");

    const transposed = transposeChartText(reloaded.songs[0].notes, 2);
    expect(transposed).toContain("[INTRO]");
    expect(transposed).toContain("Cue: Soft EP swell");
    expect(transposed).toContain("Dmaj7   Bm7/A   Gmaj7");
    expect(transposed).toContain("<script>alert(1)</script>");

    const timeline = buildSetlistTimeline(transposed);
    expect(timeline.sections).toEqual([{ label: "INTRO", line: 0 }]);
    expect(timeline.cues).toEqual([{ text: "Soft EP swell", line: 1 }]);

    const html = formatSetlistNotesHtml(transposed);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img ");
  });

  it("Flow 3: isolates per-patch FX memory across triton, combi, and split keys", () => {
    const store = createMemoryStorage();
    const memory = new FxPatchMemoryStore(store);

    const kTriton = resolveFxPatchKey({ tritonProgram: { id: "A001", name: "Grand" } });
    const kCombi = resolveFxPatchKey({ isCombiMode: true, activeCombi: { id: "ballad_master", name: "Ballad" } });
    const kSplit = resolveFxPatchKey({ isSplitMode: true, splitLowerInst: "bass", splitUpperInst: "ep" });

    expect(kTriton).toBe("triton:A001");
    expect(kCombi).toBe("combi:ballad_master");
    expect(kSplit).toBe("split:bass+ep");

    expect(memory.save(kTriton, "Dry Stage", makeFxSnapshot(0.1, 0.0), 100)).toBe(true);
    expect(memory.save(kCombi, "Wide Hall", makeFxSnapshot(0.6, 0.3), 200)).toBe(true);
    expect(memory.save(kSplit, "Tight Split", makeFxSnapshot(0.2, 0.1), 300)).toBe(true);

    const tritonEntry = memory.history(kTriton)[0];
    expect(tritonEntry.label).toBe("Dry Stage");
    expect(memory.updateHistory(kTriton, tritonEntry.id, makeFxSnapshot(0.15, 0.05), 400)).toBe(true);
    expect(memory.renameHistory(kTriton, tritonEntry.id, "Dry Stage v2")).toBe(true);

    // Other keys remain completely untouched
    expect(memory.history(kTriton)[0].label).toBe("Dry Stage v2");
    expect(memory.history(kCombi)[0].label).toBe("Wide Hall");
    expect(memory.history(kCombi)[0].snapshot.effects.reverb.params.mix).toBeCloseTo(0.6);
    expect(memory.history(kSplit)[0].label).toBe("Tight Split");
  });

  it("Flow 4: persists FX Rack ALL/ACTIVE filter mode and toggles active/bypassed card classes", () => {
    const makeClassList = (initial = []) => {
      const set = new Set(initial);
      return {
        add: (...c) => c.forEach((x) => set.add(x)),
        remove: (...c) => c.forEach((x) => set.delete(x)),
        toggle: (c, force) => {
          const next = force === undefined ? !set.has(c) : Boolean(force);
          if (next) set.add(c);
          else set.delete(c);
          return next;
        },
        contains: (c) => set.has(c),
      };
    };

    const makeBox = (active) => {
      const powerBtn = { classList: makeClassList(active ? ["dev-power-btn", "active"] : ["dev-power-btn"]) };
      return {
        classList: makeClassList(["ableton-device-box"]),
        querySelector: (sel) => (sel === ".dev-power-btn.active" && powerBtn.classList.contains("active") ? powerBtn : null),
      };
    };

    const listeners = new Map();
    const makeBtn = (filter) => ({
      classList: makeClassList(["fx-filter-btn"]),
      attrs: new Map([["data-fx-filter", filter]]),
      textContent: "",
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      addEventListener(ev, fn) { listeners.set(`${filter}:${ev}`, fn); },
    });

    const allBtn = makeBtn("all");
    const activeBtn = makeBtn("active");
    const emptyEl = Object.assign(new globalThis.HTMLElement(), { style: { display: "none" } });
    const boxOn = makeBox(true);
    const boxOff = makeBox(false);

    const container = {
      querySelectorAll(sel) {
        if (sel === ".fx-filter-btn[data-fx-filter]") return [allBtn, activeBtn];
        if (sel === ".ableton-device-box") return [boxOn, boxOff];
        return [];
      },
      querySelector(sel) {
        if (sel === "#fx-filter-all") return allBtn;
        if (sel === "#fx-filter-active") return activeBtn;
        if (sel === "#fx-filter-empty") return emptyEl;
        return null;
      },
    };

    const rack = Object.create(FxRackUI.prototype);
    rack.container = container;
    rack._deviceFilter = "all";
    rack._bindDeviceFilter();
    rack._applyDeviceFilter();

    expect(boxOn.classList.contains("fx-device-active")).toBe(true);
    expect(boxOn.classList.contains("fx-device-bypassed")).toBe(false);
    expect(boxOff.classList.contains("fx-device-bypassed")).toBe(true);
    expect(boxOff.classList.contains("fx-device-filtered-out")).toBe(false);
    expect(activeBtn.textContent).toBe("ACTIVE (1)");

    // Clicking ACTIVE hides bypassed card and persists preference
    listeners.get("active:click")();
    expect(globalThis.localStorage.getItem("soundgig_fx_filter_mode")).toBe("active");
    expect(boxOff.classList.contains("fx-device-filtered-out")).toBe(true);
    expect(boxOn.classList.contains("fx-device-filtered-out")).toBe(false);
  });

  it("Flow 5: builds accurate health and crash recovery summaries", () => {
    const health = buildHealthSnapshot({
      telemetry: {
        audioDevice: "USB-C DAC",
        sharingMode: "Exclusive",
        latencyMs: 6.4,
        xrunCount: 0,
        renderUs: 120.5,
        activeVoices: 4,
        ramMb: 184,
        loadedBanks: 10,
        totalBanks: 364,
      },
      context: { patchName: "Stage Grand", rig: "RIG A-1" },
      crashLog: [{ msg: "WebView killed", ts: "21:00:00" }],
      nativeMode: true,
    });
    expect(health.mode).toBe("NATIVE RUST");
    expect(health.missingBanks).toBe(354);
    expect(health.latency).toBe("6.4 ms");
    expect(health.crash).toBe("WebView killed");
    expect(health.rig).toBe("RIG A-1");

    const summary = buildCrashRecoverySummary(
      {
        activeCombiName: "Worship Stack",
        layers: [{ enabled: true }, { enabled: false }, { enabled: true }],
        split: { enabled: true, pointMidi: 60 },
      },
      5,
      ["missing_bank_1"],
    );
    expect(summary).toEqual({
      sound: "Worship Stack",
      layers: 2,
      split: "ON · 60",
      setlistCount: 5,
      missingAssets: ["missing_bank_1"],
    });
  });

  it("CSS contract: STAGE fader caps are flat-matte and FX cards style active/bypassed states", () => {
    const stageCss = fs.readFileSync(path.join(STUDIO_SRC, "css/triton-stage-console.css"), "utf8");
    const capRule = stageCss.match(/\.stage-fader-cap\s*\{[^}]*\}/)?.[0] || "";
    expect(capRule).not.toContain("linear-gradient");
    expect(capRule).toContain("box-shadow: none");

    const fxCss = fs.readFileSync(path.join(STUDIO_SRC, "css/fx-rack.css"), "utf8");
    expect(fxCss).toContain(".ableton-device-box.fx-device-active");
    expect(fxCss).toContain(".ableton-device-box.fx-device-bypassed");
  });
});

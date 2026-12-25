import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CANONICAL_SOLO_BANK_IDS,
  INSTRUMENT_CATEGORIES,
  classifyPatchInstrument,
  isValidInstrumentCategory,
} from "../src/triton/instrument-categories.js";
import {
  LAYER_PICKER_TABS,
  getLayerPickerCatalog,
  getLayerSoundbankName,
} from "../src/components/hud/hud-preset-catalog.js";
import { HD_SOUNDBANKS } from "../src/audio/multi-layer-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");
const tritonSrc = fs.readFileSync(
  path.join(STUDIO_SRC, "components/triton-workstation-ui.js"),
  "utf8",
);
function readCssBundle(fullPath) {
  const raw = fs.readFileSync(fullPath, "utf8");
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
}

const tritonCss = readCssBundle(path.join(STUDIO_SRC, "css/triton.css"));
const gigHudSrc = fs.readFileSync(
  path.join(STUDIO_SRC, "components/gig-hud.js"),
  "utf8",
);

describe("Android Tablet UX: Instrument Toggle, Patch Search Sheet & HUD PAD Picker", () => {
  let prevWindow;
  let prevDocument;
  let prevLocalStorage;

  beforeEach(() => {
    prevWindow = globalThis.window;
    prevDocument = globalThis.document;
    prevLocalStorage = globalThis.localStorage;

    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
  });

  afterEach(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
  });

  it("classifies 100% of canonical solo programs and Combis into the 11 tight categories", async () => {
    const { TritonWorkstationUI } = await import(
      "../src/components/triton-workstation-ui.js"
    );
    expect(INSTRUMENT_CATEGORIES.length).toBe(11);
    expect(CANONICAL_SOLO_BANK_IDS.length).toBe(6);

    const ui = Object.create(TritonWorkstationUI.prototype);
    const all = ui._getAllCanonicalProgramsWithSource();
    expect(all.length).toBe(436);
    expect(all.some((p) => p.id === "DJ01")).toBe(false);

    for (const item of all) {
      expect(isValidInstrumentCategory(item._instrumentCat)).toBe(true);
    }

    const byId = new Map(all.map((p) => [p.id, p]));
    expect(byId.get("A083")?._instrumentCat).toBe("electric_piano");
    expect(byId.get("A084")?._instrumentCat).toBe("synth_pads");
    expect(byId.get("A085")?._instrumentCat).toBe("synth_pads");
    expect(byId.get("A086")?._instrumentCat).toBe("electric_piano");
    expect(byId.get("A087")?._instrumentCat).toBe("brass");
    expect(byId.get("A088")?._instrumentCat).toBe("organ");
    expect(byId.get("locked_out_heaven_stack")?._instrumentCat).toBe("layered");
    expect(byId.get("locked_out_heaven_split")?._instrumentCat).toBe("layered");
    expect(byId.get("A074")?._instrumentCat).toBe("organ");
    expect(byId.get("A081")?._instrumentCat).toBe("bells");
    expect(byId.get("A058")?._instrumentCat).toBe("bells");
    expect(byId.get("korg_01w_dyno_dx")?._instrumentCat).toBe("layered");
    expect(byId.get("versace_dx7_ballad")?._instrumentCat).toBe("layered");

    expect(
      classifyPatchInstrument({
        id: "X5D_01",
        name: "Grand Piano",
        category: "Acoustic Piano",
        bankId: "KORG_M1",
      }),
    ).toBe("grand_piano");
  });

  it("supports BANKS <-> INSTRUMENTS grouping without changing active sound or filtering the main grid", async () => {
    const { TritonWorkstationUI } = await import(
      "../src/components/triton-workstation-ui.js"
    );
    const ui = Object.create(TritonWorkstationUI.prototype);
    ui.activeBankId = "USER_A";
    ui.browseMode = "BANKS";
    ui.activeInstrumentCat = "grand_piano";
    ui.searchQuery = "dyno";

    // Main grid is completely decoupled from searchQuery so it never gets trapped filtered
    const banksGrid = ui.getGridPrograms();
    expect(banksGrid.length).toBe(77);

    ui.browseMode = "INSTRUMENTS";
    ui.activeInstrumentCat = "electric_piano";
    const epGrid = ui.getGridPrograms();
    expect(epGrid.length).toBeGreaterThan(25);
    expect(epGrid.some((p) => p.id === "A083")).toBe(true);

    // Search sheet supports both canonical IDs and legacy category keys cleanly
    const searchable = ui.getAllSearchablePatches();
    const epLegacy = ui.filterSearchPatches(searchable, "", "ep");
    const epCanonical = ui.filterSearchPatches(searchable, "", "electric_piano");
    expect(epLegacy.length).toBe(epCanonical.length);
  });

  it("Patch Search Sheet renders a single X clear button and resets query/category fresh on open/close", () => {
    expect(tritonSrc).toContain('type="text" inputmode="search" id="triton-sheet-input"');
    expect(tritonSrc).not.toMatch(/id="triton-sheet-input"[^>]*type="search"/);
    expect(tritonCss).toContain(".triton-sheet-input::-webkit-search-cancel-button");
    expect(tritonSrc).toContain("let sheetQuery = \"\";");
    expect(tritonSrc).toContain("let sheetCategory = \"all\";");
    expect(tritonSrc).toContain("this.searchQuery = \"\";");
    expect(tritonSrc).toContain('triton-browse-mode-toggle');
  });

  it("replaces the HUD PAD combobox with a touch picker trigger and deduplicated tab catalog", () => {
    expect(gigHudSrc).toContain('id="hud-layer-select"');
    expect(gigHudSrc).toContain("hud-layer-trigger");
    expect(gigHudSrc).not.toMatch(/<select[^>]*id="hud-layer-select"/);
    expect(gigHudSrc).toContain("openLayerPickerSheet()");
    expect(gigHudSrc).not.toContain('"🌌 PAD ON"');

    expect(LAYER_PICKER_TABS.length).toBe(8);
    const catalog = getLayerPickerCatalog();
    const seen = new Set();
    for (const entry of catalog) {
      expect(seen.has(entry.id)).toBe(false);
      seen.add(entry.id);
    }
    for (const bankId of Object.keys(HD_SOUNDBANKS)) {
      expect(seen.has(bankId)).toBe(true);
    }

    expect(getLayerSoundbankName("roland_sc55_warm_pad")).toBe(
      "Roland SC-55 Warm Pad",
    );
    expect(getLayerSoundbankName("string_ensemble_1")).toBe(
      "Triton Stereo Strings Swell",
    );
  });
});

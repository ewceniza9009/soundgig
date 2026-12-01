import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");
const hudSrc = fs.readFileSync(
  path.join(STUDIO_SRC, "components/gig-hud.js"),
  "utf8",
);
const keyboardSrc = fs.readFileSync(
  path.join(STUDIO_SRC, "components/virtual-keyboard.js"),
  "utf8",
);
function readCssWithImports(fullPath) {
  const raw = fs.readFileSync(fullPath, "utf8");
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
}

const workstationCss = readCssWithImports(
  path.join(STUDIO_SRC, "css/workstation.css"),
);
const keyboardCss = fs.readFileSync(
  path.join(STUDIO_SRC, "css/keyboard.css"),
  "utf8",
);

function createStubElement(tag = "div", id = "", initialClasses = []) {
  const attrs = new Map();
  const classes = new Set(initialClasses);
  const children = [];
  let _text = "";
  let _title = "";

  const el = {
    tagName: tag.toUpperCase(),
    id,
    children,
    parentNode: null,
    get textContent() {
      return _text;
    },
    set textContent(v) {
      _text = String(v);
    },
    get title() {
      return _title;
    },
    set title(v) {
      _title = String(v);
    },
    get className() {
      return Array.from(classes).join(" ");
    },
    set className(v) {
      classes.clear();
      for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c);
    },
    classList: {
      add(...cls) {
        for (const c of cls) classes.add(c);
      },
      remove(...cls) {
        for (const c of cls) classes.delete(c);
      },
      toggle(c, force) {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains(c) {
        return classes.has(c);
      },
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    querySelector(sel) {
      if (sel.startsWith(".")) {
        const cls = sel.slice(1);
        for (const c of children) {
          if (c.classList.contains(cls)) return c;
          const deep = c.querySelector(sel);
          if (deep) return deep;
        }
      }
      if (sel.startsWith("#")) {
        const targetId = sel.slice(1);
        for (const c of children) {
          if (c.id === targetId) return c;
          const deep = c.querySelector(sel);
          if (deep) return deep;
        }
      }
      return null;
    },
  };
  return el;
}

describe("B3 HUD workflow", () => {
  let prevDocument;
  let prevLocalStorage;
  let prevWindow;

  beforeEach(() => {
    prevDocument = globalThis.document;
    prevLocalStorage = globalThis.localStorage;
    prevWindow = globalThis.window;
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
      removeItem: (k) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
    };
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    };
  });

  afterEach(() => {
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.window = prevWindow;
  });

  it("W-1: syncs the active rig chip from registrationManager and opens the tools drawer only when collapsed", async () => {
    const [{ GigHudUI }, { registrationManager }] = await Promise.all([
      import("../src/components/gig-hud.js"),
      import("../src/components/registration-manager.js"),
    ]);

    const prevActiveBank = registrationManager.activeBank;
    const prevActiveSlot = registrationManager.activeSlot;
    const prevBankB = registrationManager.banks.B;

    try {
      registrationManager.banks.B = [
        { name: "Worship Grand" },
        { name: "Neo-Soul Rhodes" },
      ];
      registrationManager.activeBank = "B";
      registrationManager.activeSlot = 2;

      const chip = createStubElement("button", "hud-active-rig-chip", [
        "hud-active-rig-chip",
      ]);
      const code = createStubElement("span", "", ["hud-active-rig-code"]);
      const name = createStubElement("span", "", ["hud-active-rig-name"]);
      chip.appendChild(code);
      chip.appendChild(name);

      let toggleCalls = 0;
      const hud = Object.create(GigHudUI.prototype);
      hud._refs = { activeRigChip: chip };
      hud._lastState = { activeRigCode: null, activeRigName: null };
      hud.toolsExpanded = false;
      hud.toggleToolsDrawer = () => {
        toggleCalls += 1;
        hud.toolsExpanded = !hud.toolsExpanded;
      };

      hud.syncActiveRigChip();
      expect(code.textContent).toBe("RIG B-2");
      expect(name.textContent).toBe("Neo-Soul Rhodes");
      expect(chip.getAttribute("aria-label")).toBe(
        "Active rig: Bank B, slot 2: Neo-Soul Rhodes. Open Stage Tools",
      );
      expect(chip.title).toBe(
        "Active rig: Bank B, slot 2: Neo-Soul Rhodes. Click to open Stage Tools",
      );

      // Clicking chip opens drawer when collapsed, and stays open when already expanded
      hud.openToolsDrawer();
      expect(toggleCalls).toBe(1);
      expect(hud.toolsExpanded).toBe(true);
      hud.openToolsDrawer();
      expect(toggleCalls).toBe(1);

      // Falls back to "Rig <bank>-<slot>" if slot metadata has no custom name
      registrationManager.activeSlot = 5;
      hud.syncActiveRigChip();
      expect(code.textContent).toBe("RIG B-5");
      expect(name.textContent).toBe("Rig B-5");
    } finally {
      registrationManager.activeBank = prevActiveBank;
      registrationManager.activeSlot = prevActiveSlot;
      registrationManager.banks.B = prevBankB;
    }

    // Coarse-pointer touch target, tablet compactness, drawer-open hide, and HTML escaping invariants
    expect(hudSrc).toContain("escapeHtml(activeRig.name)");
    expect(hudSrc).toContain("is-drawer-open");
    expect(workstationCss).toContain(".hud-active-rig-chip::after");
    expect(workstationCss).toContain(".hud-active-rig-chip.is-drawer-open");
  });

  it("W-2: keeps Panic pinned in the keyboard bar and exposes a top-HUD fallback when the keyboard deck is hidden", () => {
    expect(keyboardSrc).toContain('id="master-panic-btn"');
    expect(keyboardSrc).toContain('<div class="panic-unit">');
    expect(hudSrc).toContain('id="hud-panic-btn"');
    expect(keyboardCss).toContain("position: sticky;");
    expect(workstationCss).toContain(".hud-panic-fallback");
    expect(workstationCss).toContain(
      "body.piano-collapsed .keyboard-controls-bar",
    );
    expect(workstationCss).not.toMatch(
      /piano-collapsed[^{]*(\.panic-unit|\.panic-btn|\.keyboard-controls-bar\s*\{[^}]*display:\s*none)/s,
    );
    expect(keyboardCss).not.toMatch(/piano-collapsed[^{]*\.panic/);
  });

  it("W-3: names all active stage tools in the TOOLS button label, title, and dot state", async () => {
    const [
      { GigHudUI },
      { multiLayerEngine },
      { arpeggiator },
      { masterRecorder },
    ] = await Promise.all([
      import("../src/components/gig-hud.js"),
      import("../src/audio/multi-layer-engine.js"),
      import("../src/audio/arpeggiator.js"),
      import("../src/audio/master-recorder.js"),
    ]);

    const prevDual = multiLayerEngine.isDualLayerActive;
    const prevLayer1Enabled = multiLayerEngine.layers[1]?.enabled;
    const prevDuck = multiLayerEngine.isPadDuckingEnabled;
    const prevArp = arpeggiator.enabled;
    const prevRec = masterRecorder.isRecording;

    const toolsBtn = createStubElement("button", "btn-hud-toggle-tools");
    const recBtn = createStubElement("button", "hud-master-rec-btn");
    const byId = new Map([
      ["btn-hud-toggle-tools", toolsBtn],
      ["hud-master-rec-btn", recBtn],
    ]);

    globalThis.document = {
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => createStubElement(tag),
    };

    try {
      const hud = Object.create(GigHudUI.prototype);

      // 1. None active
      multiLayerEngine.isDualLayerActive = false;
      if (multiLayerEngine.layers[1]) multiLayerEngine.layers[1].enabled = false;
      multiLayerEngine.isPadDuckingEnabled = false;
      arpeggiator.enabled = false;
      masterRecorder.isRecording = false;

      hud.syncToolsIndicator();
      expect(toolsBtn.getAttribute("aria-label")).toBe(
        "Toggle Stage Tools Drawer. No active tools",
      );
      expect(toolsBtn.title).toBe("Toggle Stage Tools Drawer. No active tools");
      expect(toolsBtn.querySelector(".tools-active-dot")).toBeNull();

      // 2. All four active (Layer, Arpeggiator, Pad Ducker, Recorder)
      multiLayerEngine.isDualLayerActive = true;
      if (multiLayerEngine.layers[1]) multiLayerEngine.layers[1].enabled = true;
      multiLayerEngine.isPadDuckingEnabled = true;
      arpeggiator.enabled = true;
      masterRecorder.isRecording = true;

      hud.syncToolsIndicator();
      const expectedAll =
        "Toggle Stage Tools Drawer. Active tools: Layer, Arpeggiator, Pad Ducker, Recorder";
      expect(toolsBtn.getAttribute("aria-label")).toBe(expectedAll);
      expect(toolsBtn.title).toBe(expectedAll);
      expect(toolsBtn.querySelector(".tools-active-dot")).not.toBeNull();

      // 3. Clearing tools removes the dot and resets the label
      multiLayerEngine.isDualLayerActive = false;
      multiLayerEngine.isPadDuckingEnabled = false;
      arpeggiator.enabled = false;
      masterRecorder.isRecording = false;

      hud.syncToolsIndicator();
      expect(toolsBtn.getAttribute("aria-label")).toBe(
        "Toggle Stage Tools Drawer. No active tools",
      );
      expect(toolsBtn.querySelector(".tools-active-dot")).toBeNull();
    } finally {
      multiLayerEngine.isDualLayerActive = prevDual;
      if (multiLayerEngine.layers[1]) {
        multiLayerEngine.layers[1].enabled = prevLayer1Enabled;
      }
      multiLayerEngine.isPadDuckingEnabled = prevDuck;
      arpeggiator.enabled = prevArp;
      masterRecorder.isRecording = prevRec;
    }
  });

  it("Search Sheet: filters patches across banks by category and query without inline input", async () => {
    const { TritonWorkstationUI } = await import(
      "../src/components/triton-workstation-ui.js"
    );
    const ui = Object.create(TritonWorkstationUI.prototype);
    const all = ui.getAllSearchablePatches();
    expect(all.length).toBeGreaterThan(50);

    const combis = ui.filterSearchPatches(all, "", "combi");
    expect(combis.length).toBeGreaterThan(0);
    expect(combis.every((p) => p.bankId === "COMBI")).toBe(true);

    const rhodes = ui.filterSearchPatches(all, "piano", "ep");
    expect(rhodes.length).toBeGreaterThan(0);
    expect(
      rhodes.every((p) =>
        `${p.name} ${p.category} ${p.bankLabel}`.toLowerCase().includes("piano"),
      ),
    ).toBe(true);
  });
});

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");

/**
 * Minimal DOM shim with mutation counters so PF-1 tests run in Node without jsdom.
 */
function createTrackedElement(tag = "div", id = "") {
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  const listeners = new Map();
  let _text = "";
  let _title = "";
  let _innerHTML = "";
  const stats = {
    textWrites: 0,
    titleWrites: 0,
    classMutations: 0,
    innerHtmlWrites: 0,
    childInserts: 0,
    childRemoves: 0,
  };

  const el = {
    tagName: tag.toUpperCase(),
    id,
    isConnected: true,
    dataset: {},
    style: {},
    children,
    parentNode: null,
    _stats: stats,
    get textContent() {
      return _text;
    },
    set textContent(v) {
      stats.textWrites += 1;
      _text = String(v);
    },
    get title() {
      return _title;
    },
    set title(v) {
      stats.titleWrites += 1;
      _title = String(v);
    },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(v) {
      stats.innerHtmlWrites += 1;
      _innerHTML = String(v);
      children.length = 0;
    },
    get className() {
      return Array.from(classes).join(" ");
    },
    set className(v) {
      stats.classMutations += 1;
      classes.clear();
      for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c);
    },
    classList: {
      add(...cls) {
        for (const c of cls) {
          if (!classes.has(c)) {
            classes.add(c);
            stats.classMutations += 1;
          }
        }
      },
      remove(...cls) {
        for (const c of cls) {
          if (classes.delete(c)) {
            stats.classMutations += 1;
          }
        }
      },
      toggle(c, force) {
        const want = force === undefined ? !classes.has(c) : !!force;
        if (want) {
          if (!classes.has(c)) {
            classes.add(c);
            stats.classMutations += 1;
          }
          return true;
        }
        if (classes.delete(c)) {
          stats.classMutations += 1;
        }
        return false;
      },
      contains(c) {
        return classes.has(c);
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "data-prog-id") el.dataset.progId = String(v);
    },
    getAttribute(k) {
      if (k === "data-prog-id" && el.dataset.progId !== undefined) {
        return el.dataset.progId;
      }
      return attrs.has(k) ? attrs.get(k) : null;
    },
    append(...nodes) {
      for (const n of nodes) el.appendChild(n);
    },
    appendChild(child) {
      if (child.isFragment) {
        for (const n of child.children.slice()) el.appendChild(n);
        child.children.length = 0;
        return child;
      }
      if (child.parentNode) child.remove();
      child.parentNode = el;
      children.push(child);
      stats.childInserts += 1;
      return child;
    },
    prepend(child) {
      if (child.parentNode) child.remove();
      child.parentNode = el;
      children.unshift(child);
      stats.childInserts += 1;
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.remove();
      child.parentNode = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      stats.childInserts += 1;
      return child;
    },
    replaceChildren(...nodes) {
      for (const c of children) c.parentNode = null;
      children.length = 0;
      for (const n of nodes) el.appendChild(n);
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) {
        el.parentNode.children.splice(idx, 1);
        el.parentNode._stats.childRemoves += 1;
      }
      el.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    _listenerCount(type) {
      return (listeners.get(type) || []).length;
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
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      if (sel.startsWith(".")) {
        const cls = sel.slice(1);
        const walk = (node) => {
          for (const c of node.children) {
            if (c.classList.contains(cls)) out.push(c);
            walk(c);
          }
        };
        walk(el);
      }
      return out;
    },
  };
  return el;
}

describe("PF-1: Event-driven HUD, cached DOM refs & keyed reconciliation", () => {
  let prevDocument;

  beforeEach(() => {
    prevDocument = globalThis.document;
  });

  afterEach(() => {
    globalThis.document = prevDocument;
  });

  it("rustBridge.applyTelemetrySnapshot performs zero DOM mutations on identical snapshots", async () => {
    const midiPill = createTrackedElement("div", "hud-midi-pill");
    const latVal = createTrackedElement("span", "hud-latency-val");
    const latPill = createTrackedElement("div", "hud-latency-pill");
    const memPill = createTrackedElement("span", "hud-mem-logger");
    const byId = new Map([
      ["hud-midi-pill", midiPill],
      ["hud-latency-val", latVal],
      ["hud-latency-pill", latPill],
      ["hud-mem-logger", memPill],
    ]);

    let getByIdCalls = 0;
    globalThis.document = {
      hidden: false,
      getElementById(id) {
        getByIdCalls += 1;
        return byId.get(id) || null;
      },
      createElement: (tag) => createTrackedElement(tag),
      createDocumentFragment: () => ({
        isFragment: true,
        children: [],
        appendChild(n) {
          this.children.push(n);
          return n;
        },
      }),
    };

    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    rustBridge._hudRefs = null;
    rustBridge._lastHudState = {
      midiConnected: null,
      midiTitle: null,
      latText: null,
      latWarm: null,
      latHot: null,
      latTitle: null,
      memText: null,
      memState: null,
    };

    const snap = {
      heldNotesLo: 0,
      heldNotesHi: 0,
      heldNotes2: 0,
      heldNotes3: 0,
      sustainEvent: -1,
      midiConnected: true,
      midiDevice: "Korg Keystage",
      midiActivity: false,
      latencyMs: 5.3,
      audioDevice: "Focusrite USB",
      renderUs: 120,
      activeVoices: 0,
      ramMb: 256,
      ramBudgetMb: 1024,
      loading: false,
    };

    // First snapshot populates HUD pills once
    rustBridge.applyTelemetrySnapshot(snap);
    expect(latVal.textContent).toBe("5.3ms");
    expect(memPill.textContent).toBe("RAM 256/1024MB");
    expect(midiPill.classList.contains("connected")).toBe(true);

    const baseline = {
      getByIdCalls,
      midiClass: midiPill._stats.classMutations,
      midiTitle: midiPill._stats.titleWrites,
      latText: latVal._stats.textWrites,
      latTitle: latPill._stats.titleWrites,
      memText: memPill._stats.textWrites,
      memClass: memPill._stats.classMutations,
    };

    // 100 identical snapshots (simulating idle telemetry) must cause 0 lookups and 0 DOM writes
    for (let i = 0; i < 100; i++) {
      rustBridge.applyTelemetrySnapshot(snap);
    }

    expect(getByIdCalls).toBe(baseline.getByIdCalls);
    expect(midiPill._stats.classMutations).toBe(baseline.midiClass);
    expect(midiPill._stats.titleWrites).toBe(baseline.midiTitle);
    expect(latVal._stats.textWrites).toBe(baseline.latText);
    expect(latPill._stats.titleWrites).toBe(baseline.latTitle);
    expect(memPill._stats.textWrites).toBe(baseline.memText);
    expect(memPill._stats.classMutations).toBe(baseline.memClass);

    // Changing only latency updates only the latency pill, leaving MIDI and RAM untouched
    rustBridge.applyTelemetrySnapshot({ ...snap, latencyMs: 22.4 });
    expect(latVal.textContent).toBe("22.4ms");
    expect(latPill.classList.contains("latency-warm")).toBe(true);
    expect(memPill._stats.textWrites).toBe(baseline.memText);
    expect(midiPill._stats.titleWrites).toBe(baseline.midiTitle);
  });

  it("LoggerUI appends rows incrementally via keyed DOM nodes without innerHTML rebuild", async () => {
    const body = createTrackedElement("div", "logger-body");
    const count = createTrackedElement("span", "logger-count");
    globalThis.document = {
      hidden: false,
      createElement: (tag) => createTrackedElement(tag),
      createDocumentFragment: () => ({
        isFragment: true,
        children: [],
        appendChild(n) {
          this.children.push(n);
          return n;
        },
      }),
    };

    const { LoggerUI } = await import("../src/components/logger-ui.js");
    const logger = Object.create(LoggerUI.prototype);
    logger.logs = [];
    logger._nextLogId = 1;
    logger._logById = new Map();
    logger._rowNodes = new Map();
    logger._lastStatText = {};
    logger._searchTerm = "";
    logger._els = { body, count };

    logger.log("First event", "info");
    const firstRowNode = body.children[0];
    expect(firstRowNode).toBeTruthy();
    expect(body._stats.innerHtmlWrites).toBe(0);

    for (let i = 0; i < 20; i++) {
      logger.log(`Tick event ${i}`, "info");
    }

    // Existing row DOM node must be the exact same object (never destroyed/rebuilt via innerHTML)
    expect(body.children[body.children.length - 1]).toBe(firstRowNode);
    expect(body.children.length).toBe(21);
    expect(body._stats.innerHtmlWrites).toBe(0);
    expect(count.textContent).toBe("21");
  });

  it("TritonWorkstationUI._syncProgramGrid reuses keyed cell DOM nodes and uses a single delegated listener", async () => {
    const container = createTrackedElement("div", "triton-container");
    const grid = createTrackedElement("div");
    grid.classList.add("touchview-program-grid");
    container.appendChild(grid);

    globalThis.document = {
      hidden: false,
      createElement: (tag) => createTrackedElement(tag),
    };

    const { TritonWorkstationUI } = await import(
      "../src/components/triton-workstation-ui.js"
    );
    const ui = Object.create(TritonWorkstationUI.prototype);
    ui.container = container;
    ui.activeBankId = "USER_A";
    ui.activeProg = { id: "A000" };
    ui.isGridCellActive = (p) => p.id === ui.activeProg?.id;

    const progs = [
      { id: "A000", num: "000", name: "Acoustic Grand" },
      { id: "A001", num: "001", name: "Bright Piano" },
      { id: "A002", num: "002", name: "Electric Piano" },
    ];

    ui._syncProgramGrid(progs);
    ui.bindProgramGrid();
    ui.bindProgramGrid(); // idempotent single delegated binding

    expect(grid._listenerCount("click")).toBe(1);
    expect(grid._stats.innerHtmlWrites).toBe(0);
    const grandNode = grid.children[0];
    const epNode = grid.children[2];

    // Filter down to only A000 and A002 -> must reuse exact existing DOM nodes
    ui._syncProgramGrid([progs[0], progs[2]]);
    expect(grid.children.length).toBe(2);
    expect(grid.children[0]).toBe(grandNode);
    expect(grid.children[1]).toBe(epNode);
    expect(grid._stats.innerHtmlWrites).toBe(0);
  });

  it("static guard: PF-1 targets contain no full innerHTML log/grid rebuild regressions", () => {
    const loggerSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/logger-ui.js"),
      "utf8",
    );
    expect(loggerSrc).not.toMatch(/\bbody\.innerHTML\s*=/);

    const tritonSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/triton-workstation-ui.js"),
      "utf8",
    );
    expect(tritonSrc).not.toMatch(/\bgrid\.innerHTML\s*=/);

    const hudSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    expect(hudSrc).toContain("this._shellRendered");
    expect(hudSrc).toContain("_updateLatencyPopoverInPlace");

    const bridgeSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "audio/rust-native-bridge.js"),
      "utf8",
    );
    expect(bridgeSrc).toContain("applyTelemetrySnapshot(");
    expect(bridgeSrc).toContain("_lastHudState");
  });
});

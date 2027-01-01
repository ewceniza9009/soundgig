import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getVelocityCurvePoints,
  getVelocityCurveSvgPoints,
  getVelocityCurve,
  getCurveExponent,
  setCurveExponent,
  setVelocityCurve,
  shapeVelocity,
} from "../src/midi/velocity-curve.js";
import { latencyMeter } from "../src/audio/latency-meter.js";
import { SetlistStore } from "../src/storage/setlist-store.js";
import {
  OnboardingModal,
  ONBOARDING_STEPS,
  ONBOARDING_STORAGE_KEY,
  shouldShowOnboarding,
} from "../src/components/onboarding-modal.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

function createFakeDom() {
  const listeners = new Map();
  const makeEl = (tag) => {
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      disabled: false,
      style: {},
      children: [],
      attributes: new Map(),
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        contains: (n) => classes.has(n),
        toggle: (n, force) => {
          const next = force === undefined ? !classes.has(n) : Boolean(force);
          if (next) classes.add(n);
          else classes.delete(n);
          return next;
        },
      },
      setAttribute(k, v) {
        this.attributes.set(k, String(v));
      },
      getAttribute(k) {
        return this.attributes.get(k) ?? null;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = [...nodes];
      },
      addEventListener() {},
      remove() {
        const idx = body.children.indexOf(this);
        if (idx !== -1) body.children.splice(idx, 1);
      },
      focus() {},
    };
    return el;
  };
  const body = makeEl("body");
  const findById = (node, id) => {
    if (node.id === id) return node;
    for (const c of node.children) {
      const found = findById(c, id);
      if (found) return found;
    }
    return null;
  };
  return {
    body,
    activeElement: null,
    createElement: makeEl,
    getElementById: (id) => findById(body, id),
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };
}

describe("UI/UX Enhancements (P1–P7)", () => {
  const origLocalStorage = globalThis.localStorage;
  const origDocument = globalThis.document;

  beforeEach(() => {
    globalThis.localStorage = createMemoryStorage();
    globalThis.document = createFakeDom();
  });

  afterEach(() => {
    globalThis.localStorage = origLocalStorage;
    globalThis.document = origDocument;
  });

  describe("Velocity curve visual preview", () => {
    it("generates monotonic normalized points with distinct punch/soft shapes", () => {
      const lin = getVelocityCurvePoints("linear", 10);
      const punch = getVelocityCurvePoints("punch", 10);
      const soft = getVelocityCurvePoints("soft", 10);

      expect(lin).toHaveLength(11);
      expect(lin[0]).toEqual({ x: 0, y: 0 });
      expect(lin[10]).toEqual({ x: 1, y: 1 });

      // Midpoint comparison: punch > linear > soft
      expect(punch[5].y).toBeGreaterThan(lin[5].y);
      expect(soft[5].y).toBeLessThan(lin[5].y);

      const svgPts = getVelocityCurveSvgPoints("punch");
      expect(svgPts.split(" ").length).toBe(15);
    });
  });

  describe("Setlist JSON export & import", () => {
    it("round-trips songs via exportJson and importJson", () => {
      const store = new SetlistStore();
      store.songs = [];
      store.addSong({ title: "Worship Opener", key: "G", bpm: 72, bank: "A", slot: 1, transpose: 0 });
      store.addSong({ title: "Praise Anthem", key: "D", bpm: 124, bank: "B", slot: 3, transpose: 2 });

      const json = store.exportJson();
      const parsed = JSON.parse(json);
      expect(parsed.format).toBe("soundgig-setlist");
      expect(parsed.songs).toHaveLength(2);

      const restored = new SetlistStore();
      restored.songs = [];
      const res = restored.importJson(json);
      expect(res.ok).toBe(true);
      expect(res.count).toBe(2);
      expect(restored.songs[0].title).toBe("Worship Opener");
      expect(restored.songs[1].transpose).toBe(2);
    });

    it("rejects empty or malformed JSON gracefully", () => {
      const store = new SetlistStore();
      expect(store.importJson("").ok).toBe(false);
      expect(store.importJson("{not json").ok).toBe(false);
      expect(store.importJson('{"songs": []}').ok).toBe(false);
    });
  });

  describe("First-run Quick-Start Tour modal", () => {
    it("steps through onboarding and persists completion on skip/finish", () => {
      expect(shouldShowOnboarding()).toBe(true);
      const modal = new OnboardingModal();
      modal.open();
      expect(modal.isOpen).toBe(true);
      expect(document.getElementById("sg-onboarding-dialog")).not.toBeNull();
      expect(document.getElementById("sg-onboarding-title")?.textContent).toBe(
        ONBOARDING_STEPS[0].title,
      );

      modal.next();
      expect(modal.stepIndex).toBe(1);
      modal.prev();
      expect(modal.stepIndex).toBe(0);

      modal.skip();
      expect(modal.isOpen).toBe(false);
      expect(document.getElementById("sg-onboarding-dialog")).toBeNull();
      expect(localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe("1");
      expect(shouldShowOnboarding()).toBe(false);
    });

    it("skips 0x0 hidden targets, highlights visible targets sharply, and cleans up on close", () => {
      expect(ONBOARDING_STEPS[3].targetSelector).toContain('.ws-tab-btn[data-view="fx"]');
      expect(ONBOARDING_STEPS[3].targetSelector).not.toContain("#fx-rack-mount");

      const hiddenEl = document.createElement("div");
      hiddenEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
      const visibleEl = document.createElement("button");
      visibleEl.getBoundingClientRect = () => ({ left: 100, top: 20, width: 120, height: 36 });

      const origQuerySelector = document.querySelector;
      let activeTarget = hiddenEl;
      document.querySelector = (sel) => (sel === "#test-target" ? activeTarget : null);
      try {
        const modal = new OnboardingModal();
        modal.open();

        // Hidden 0x0 target: no ghost spotlight, no .has-spotlight class
        modal._paintSpotlight("#test-target");
        expect(document.getElementById("sg-onboarding-spotlight")).toBeNull();
        expect(modal._backdrop?.classList.contains("has-spotlight")).toBe(false);

        // Visible target: spotlight painted around rect and backdrop cleared to cutout
        activeTarget = visibleEl;
        modal._paintSpotlight("#test-target");
        const spot = document.getElementById("sg-onboarding-spotlight");
        expect(spot).not.toBeNull();
        expect(spot.style.left).toBe("94px");
        expect(spot.style.top).toBe("14px");
        expect(spot.style.width).toBe("132px");
        expect(spot.style.height).toBe("48px");
        expect(modal._backdrop?.classList.contains("has-spotlight")).toBe(true);

        modal.close({ markComplete: false });
        expect(document.getElementById("sg-onboarding-spotlight")).toBeNull();
      } finally {
        document.querySelector = origQuerySelector;
      }

      const __dirname = path.dirname(fileURLToPath(import.meta.url));
      const modalsCss = fs.readFileSync(
        path.resolve(__dirname, "../src/css/workstation-modals.css"),
        "utf8",
      );
      expect(modalsCss).toMatch(/\.sg-onboarding-backdrop\s*\{[^}]*z-index:\s*10003;/);
      expect(modalsCss).toMatch(
        /\.sg-onboarding-backdrop\.has-spotlight\s*\{[^}]*background:\s*transparent;[^}]*backdrop-filter:\s*none;/,
      );
      expect(modalsCss).toMatch(
        /#sg-onboarding-spotlight\s*\{[^}]*z-index:\s*10002;[^}]*opacity:\s*1;/,
      );
    });
  });

  describe("P3 latency compact readout", () => {
    it("reports null until a trusted timestamped input is measured, then a number", () => {
      latencyMeter.reset();
      expect(latencyMeter.getCompactSummary()).toBeNull();

      const now = 1000;
      latencyMeter.inputArrived("midi", now - 3.2, now);
      latencyMeter.dispatchDone("midi", now, now + 0.5);
      expect(latencyMeter.getCompactSummary()).toBe(3.2);
      latencyMeter.reset();
    });
  });

  describe("P4 editable velocity curve", () => {
    it("applies a custom exponent to shaping and sampled points", () => {
      setVelocityCurve("linear");
      const linear = shapeVelocity(64);
      const custom = setCurveExponent(0.7);
      expect(custom).toBe(0.7);
      expect(getCurveExponent()).toBe(0.7);
      expect(shapeVelocity(64)).toBeGreaterThan(linear);
      const pts = getVelocityCurvePoints("custom", 4);
      expect(pts[2].y).toBeGreaterThan(0.5);
      expect(getVelocityCurveSvgPoints("custom").split(" ").length).toBe(15);
      setVelocityCurve("custom");
      expect(getVelocityCurve()).toBe("custom");
      setVelocityCurve("linear");
    });
  });
});

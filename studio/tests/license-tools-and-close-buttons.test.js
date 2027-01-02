import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  showBootLoaderPreview,
  showSplashScreenPreview,
} from "../src/utils/boot-splash-preview.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.resolve(STUDIO_ROOT, rel), "utf8");

function createMockDom() {
  const byId = new Map();
  const docListeners = new Map();

  function makeElement(tagName) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const children = [];
    let _id = "";
    let _innerHTML = "";
    let _textContent = "";

    const el = {
      tagName: String(tagName).toUpperCase(),
      parentNode: null,
      children,
      style: {},
      get id() {
        return _id;
      },
      set id(v) {
        if (_id && byId.get(_id) === el) byId.delete(_id);
        _id = String(v);
        if (_id) byId.set(_id, el);
      },
      get innerHTML() {
        return _innerHTML;
      },
      set innerHTML(v) {
        _innerHTML = String(v);
      },
      get textContent() {
        return _textContent;
      },
      set textContent(v) {
        _textContent = String(v);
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
        contains(c) {
          return classes.has(c);
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") el.id = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        if (child.parentNode) child.remove();
        child.parentNode = el;
        children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      remove() {
        if (el.id && byId.get(el.id) === el) byId.delete(el.id);
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      },
      querySelector(sel) {
        if (sel === "#loader-status-text") {
          return {
            textContent: "",
          };
        }
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        for (const fn of (listeners.get(ev.type) || []).slice()) fn(ev);
      },
    };
    return el;
  }

  const body = makeElement("body");
  const documentMock = {
    body,
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => byId.get(id) || null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of (docListeners.get(ev.type) || []).slice()) fn(ev);
    },
  };

  return { documentMock, byId };
}

describe("License Modal Tools 3-column grid & compact layout", () => {
  it("places SHOW BOOT and SHOW SPLASH in the 3rd column of .license-backup-actions", () => {
    const licJs = read("src/components/license-modal.js");
    const match = licJs.match(
      /<div class="key-input-row license-backup-actions">([\s\S]*?)<\/div>/,
    );
    expect(match).toBeTruthy();
    const block = match?.[1] || "";
    const ids = Array.from(block.matchAll(/id="([^"]+)"/g)).map((m) => m[1]);
    expect(ids).toEqual([
      "license-backup-export-btn",
      "license-backup-import-btn",
      "license-show-boot-btn",
      "license-backup-restore-last-btn",
      "license-backup-sync-btn",
      "license-show-splash-btn",
    ]);
    expect(licJs).toContain("showBootLoaderPreview()");
    expect(licJs).toContain("showSplashScreenPreview()");
  });

  it("styles .license-backup-actions and .license-utility-bar as compact 3-column grids", () => {
    const modalsCss = read("src/css/workstation-modals.css");
    expect(modalsCss).toMatch(
      /\.license-backup-actions\s*\{[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/,
    );
    expect(modalsCss).toMatch(
      /\.license-utility-bar\s*\{[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/,
    );
  });
});

describe("Boot loader & splash screen preview helper", () => {
  let prevDocument;
  let prevWindow;
  let prevRaf;

  beforeEach(() => {
    vi.useFakeTimers();
    prevDocument = globalThis.document;
    prevWindow = globalThis.window;
    prevRaf = globalThis.requestAnimationFrame;
    const { documentMock } = createMockDom();
    globalThis.document = documentMock;
    globalThis.window = {
      matchMedia: () => ({ matches: false }),
    };
    globalThis.requestAnimationFrame = (cb) => {
      cb();
      return 1;
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.requestAnimationFrame = prevRaf;
  });

  it("mounts #app-startup-loader with credit & logo and dismisses on click or Escape without propagating", () => {
    const el = showBootLoaderPreview();
    expect(el).toBeTruthy();
    expect(globalThis.document.getElementById("app-startup-loader")).toBe(el);
    expect(el.innerHTML).toContain("ERWIN WILSON CENIZA");
    expect(el.innerHTML).toContain("./soundgig-logo.png");
    expect(el.classList.contains("is-animating")).toBe(true);

    const stopPropagation = vi.fn();
    const preventDefault = vi.fn();
    globalThis.document.dispatchEvent({
      type: "keydown",
      key: "Escape",
      preventDefault,
      stopPropagation,
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(el.classList.contains("fade-out")).toBe(true);

    vi.advanceTimersByTime(300);
    expect(globalThis.document.getElementById("app-startup-loader")).toBeNull();
  });

  it("mounts #app-splash-preview with credit & logo, replaces existing preview, and dismisses on tap", () => {
    showBootLoaderPreview();
    const splash = showSplashScreenPreview();
    expect(globalThis.document.getElementById("app-startup-loader")).toBeNull();
    expect(globalThis.document.getElementById("app-splash-preview")).toBe(splash);
    expect(splash.innerHTML).toContain("ERWIN WILSON CENIZA");
    expect(splash.innerHTML).toContain("./soundgig-logo.png");

    // Calling again replaces instead of duplicating
    const splash2 = showSplashScreenPreview();
    expect(globalThis.document.getElementById("app-splash-preview")).toBe(splash2);
    const overlays = globalThis.document.body.children.filter(
      (c) => c.id === "app-splash-preview",
    );
    expect(overlays.length).toBe(1);

    const stopPropagation = vi.fn();
    splash2.dispatchEvent({ type: "click", stopPropagation });
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(splash2.classList.contains("fade-out")).toBe(true);

    vi.advanceTimersByTime(300);
    expect(globalThis.document.getElementById("app-splash-preview")).toBeNull();
  });
});

describe("Unified plain borderless modal close buttons", () => {
  it("replaces raw × glyphs and text CLOSE label with unified sgIcon('close')", () => {
    const hud = read("src/components/gig-hud.js");
    const looper = read("src/components/looper.js");
    const multiLayer = read("src/components/multi-layer-ui.js");
    const logger = read("src/components/logger-ui.js");

    expect(hud).toMatch(/id="hud-bpm-close"[^>]*>\$\{sgIcon\("close", 15\)\}<\/button>/);
    expect(looper).toMatch(/id="looper-pr-close"[^>]*>\$\{sgIcon\("close", 15\)\}<\/button>/);
    expect(multiLayer).toMatch(/id="sg-lm-close"[^>]*>\$\{sgIcon\("close", 15\)\}<\/button>/);
    expect(logger).toMatch(/id="logger-close"[^>]*>\$\{sgIcon\("close", 15\)\}<\/button>/);
    expect(logger).not.toContain('id="logger-close" type="button" class="logger-close-btn" aria-label="Close Performance Logger" title="Close (Esc)">${sgIcon("close", 14)}<span>CLOSE</span>');
  });

  it("keeps JS-imported modal stylesheets borderless and transparent on close buttons", () => {
    for (const [file, selector] of [
      ["src/css/crash-recovery.css", ".crash-recovery-close"],
      ["src/css/local-sync.css", ".sg-sync-close"],
      ["src/css/performance-health.css", ".sg-health-close"],
      ["src/css/shortcuts-modal.css", ".sg-shortcuts-close"],
    ]) {
      const css = read(file);
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
      expect(m, `${file} should define ${selector}`).toBeTruthy();
      expect(m?.[1]).toContain("border: none");
      expect(m?.[1]).toContain("background: transparent");
    }
  });
});

describe("Designer-grade License modal, switches, previews, and theme sync", () => {
  it("uses custom .license-file-picker, aligned settings cards, activeTab persistence, and avoids duplicate FREE MODE badge", () => {
    const licJs = read("src/components/license-modal.js");
    expect(licJs).toContain('class="license-file-picker"');
    expect(licJs).toContain('id="license-file-input" class="sr-only"');
    expect(licJs).toContain('id="license-file-choose-btn"');
    expect(licJs).toContain('id="license-file-name"');
    expect(licJs).toContain("license-settings-card");
    expect(licJs).toContain("license-setting-row");
    expect(licJs).toContain("this.activeTab");
    expect(licJs).toContain("FREE TIER");
    expect(licJs).toContain("license-ai-field-row");
    expect(licJs).toContain("license-ai-key-actions");
  });

  it("centers .license-utility-btn and horizontal #hud-mem-logger, and scopes form-group/key-input-row rules", () => {
    const modalsCss = read("src/css/workstation-modals.css");
    expect(modalsCss).toMatch(
      /\.license-utility-bar\s+#hud-mem-logger\s*\{[\s\S]*?flex-direction:\s*row;[\s\S]*?justify-content:\s*center;/,
    );
    expect(modalsCss).toMatch(
      /\.license-utility-btn[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;/,
    );
    expect(modalsCss).toContain(".form-group > label");
    expect(modalsCss).toContain('.key-input-row > input:not([type="checkbox"]):not([type="file"])');
    expect(modalsCss).toContain(".license-ai-field-row");
    expect(modalsCss).toContain(".license-ai-key-actions");
  });

  it("fixes Dark-mode checked switch specificity and coarse-pointer 44px close hitboxes", () => {
    const akordCss = read("src/css/akord-theme.css");
    expect(akordCss).toContain(
      'html:not([data-theme="light"]) input[type="checkbox"]:not(.sr-only):checked',
    );
    expect(akordCss).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?inset:\s*-8px;/);
  });

  it("locks scrollbars and scales previews for short landscape phones (max-height: 460px) with accessible light telemetry contrast", () => {
    const loaderCss = read("src/css/startup-loader.css");
    const previewJs = read("src/utils/boot-splash-preview.js");
    expect(loaderCss).toContain("html.sg-preview-lock");
    expect(loaderCss).toContain("@media (max-height: 460px)");
    expect(loaderCss).toMatch(/\[data-theme="light"\]\s*\.loader-tel-val\s*\{[\s\S]*?#047857/);
    expect(previewJs).toContain('"sg-preview-lock"');
  });

  it("syncs body.stage-sunlight-mode on theme updates and spans shortcuts search bar across full grid", () => {
    const mleJs = read("src/audio/multi-layer-engine.js");
    const shortcutsCss = read("src/css/shortcuts-modal.css");
    expect(mleJs).toMatch(
      /if\s*\(key\s*===\s*"theme"\)\s*\{[\s\S]*?classList\?\.toggle\("stage-sunlight-mode",\s*s\.theme\s*===\s*"light"\)/,
    );
    expect(shortcutsCss).toMatch(/\.sg-shortcuts-search\s*\{[\s\S]*?grid-column:\s*1\s*\/\s*-1;/);
  });

  it("hides #floating-license-btn when crowded or when drawer is expanded, and loads modal CSS cleanly via index.html", () => {
    const hudCss = read("src/css/workstation-hud.css");
    const appJs = read("src/app.js");
    const html = read("index.html");
    const modalsCss = read("src/css/workstation-modals.css");

    expect(hudCss).toContain(".floating-license-pill.is-crowded");
    expect(hudCss).toContain(".floating-license-pill.is-docked-in-drawer");
    expect(appJs).toContain("is-docked-in-drawer");
    expect(appJs).toContain("is-crowded");
    expect(appJs).toContain(".ws-tabs-bar");

    const akordIdx = html.indexOf('/src/css/akord-theme.css');
    for (const cssPath of [
      "/src/css/crash-recovery.css",
      "/src/css/local-sync.css",
      "/src/css/performance-health.css",
    ]) {
      const idx = html.indexOf(cssPath);
      expect(idx, `index.html should link ${cssPath}`).toBeGreaterThan(-1);
      expect(idx).toBeLessThan(akordIdx);
    }

    expect(modalsCss).toContain(
      ':root[data-theme="light"] .key-input-row > input:not([type="checkbox"]):not([type="file"])',
    );
    expect(modalsCss).toMatch(
      /\.license-tab-pane\[data-lic-pane="tools"\]\s*\.license-ai-field-row\s*\{[\s\S]*?flex-wrap:\s*nowrap;/,
    );
  });

  it("falls back to getDecodedBufferStats for #license-mem-readout and resets stale HUD memory cache on DOM replacement", () => {
    const licJs = read("src/components/license-modal.js");
    const hudJs = read("src/components/gig-hud.js");

    expect(licJs).toContain("getDecodedBufferStats");
    expect(hudJs).toContain("this._lastMemPillEl !== pill");
    expect(hudJs).toContain("this._lastState.memText = undefined");
    expect(hudJs).toContain("this._lastState.memState = undefined");
  });
});

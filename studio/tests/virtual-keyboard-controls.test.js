import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  VirtualKeyboardUI,
  getChordTracePoint,
} from "../src/components/virtual-keyboard.js";
import {
  KEY_RIPPLE_STORAGE_KEY,
  applyKeyRipplePreference,
  isKeyRippleEnabled,
  setKeyRippleEnabled,
  toggleKeyRipple,
} from "../src/utils/key-ripple.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");
const keyboardSrc = fs.readFileSync(
  path.join(STUDIO_SRC, "components/virtual-keyboard.js"),
  "utf8",
);
const keyboardCss = fs.readFileSync(
  path.join(STUDIO_SRC, "css/keyboard.css"),
  "utf8",
);
const akordThemeCss = fs.readFileSync(
  path.join(STUDIO_SRC, "css/akord-theme.css"),
  "utf8",
);

function createMockElement(id = "", rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }) {
  const classes = new Set();
  const listeners = new Map();
  const attrs = new Map();
  const styleProps = new Map();
  let _rect = { ...rect };

  const el = {
    id,
    value: "",
    textContent: "",
    hidden: false,
    clientWidth: rect.width,
    scrollWidth: rect.width,
    scrollLeft: 0,
    scrollTo: ({ left = 0 }) => {
      el.scrollLeft = left;
    },
    classList: {
      add(...cls) {
        for (const c of cls) classes.add(c);
      },
      remove(...cls) {
        for (const c of cls) classes.delete(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
          return classes.has(c);
        }
        if (force) classes.add(c);
        else classes.delete(c);
        return force;
      },
      contains(c) {
        return classes.has(c);
      },
    },
    style: {
      scrollBehavior: "",
      left: "",
      top: "",
      width: "",
      setProperty(k, v) {
        styleProps.set(k, v);
      },
      getPropertyValue(k) {
        return styleProps.get(k) || "";
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, evt = {}) {
      for (const fn of listeners.get(type) || []) {
        fn({
          preventDefault() {},
          stopPropagation() {},
          cancelable: true,
          target: el,
          ...evt,
        });
      }
    },
    closest(selector) {
      return selector.includes(`#${id}`) ? el : null;
    },
    getBoundingClientRect() {
      return { ..._rect };
    },
    setRect(next) {
      _rect = { ...next };
    },
    querySelectorAll() {
      return [];
    },
  };
  return el;
}

describe("Virtual Keyboard Controls — Felt Pan Rail, Key-Width Popover & Desktop-Only KB", () => {
  let prevDocument;
  let prevWindow;
  let prevStorage;
  let store;
  let elements;
  let windowListeners;

  beforeEach(() => {
    prevDocument = globalThis.document;
    prevWindow = globalThis.window;
    prevStorage = globalThis.localStorage;
    store = new Map();
    elements = new Map();
    windowListeners = new Map();

    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    globalThis.document = {
      getElementById: (id) => elements.get(id) || null,
    };

    globalThis.window = {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener(type, fn) {
        if (!windowListeners.has(type)) windowListeners.set(type, []);
        windowListeners.get(type).push(fn);
      },
      dispatchEvent() {},
    };
  });

  afterEach(() => {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevStorage;
  });

  it("maps chord trace key points into scroll-content coordinates for custom key widths", () => {
    const point = getChordTracePoint(
      { left: 1200, top: 420, width: 62, height: 140 },
      { left: 100, top: 400 },
      900,
      25,
    );
    expect(point).toEqual({ x: 2031, y: 145.8 });
  });

  it("uses a contrast underlay and accent dashed line for chord traces", () => {
    expect(keyboardSrc).toContain('makeLine("vk-chord-trace-shadow")');
    expect(keyboardSrc).toContain('makeLine("vk-chord-trace-highlight")');
    expect(keyboardSrc).toContain('makeLine("vk-chord-trace-line")');
    expect(keyboardCss).toContain("stroke: var(--akord-accent");
    expect(keyboardCss).toContain("stroke-dasharray: 10 6");
    expect(keyboardCss).toContain("stroke: rgba(2, 6, 23, 0.92)");
  });

  it("uses selected accent-derived colors for keyboard ripples", () => {
    expect(akordThemeCss).toContain("--akord-wave-border: rgba(245, 158, 11, 0.85)");
    expect(akordThemeCss).toContain(":root[data-accent=\"blue\"]");
    expect(akordThemeCss).toContain("--akord-wave-border: rgba(56, 189, 248, 0.85)");
    expect(akordThemeCss).toContain("--akord-wave-border: rgba(52, 211, 153, 0.85)");
    expect(akordThemeCss).toContain("--akord-wave-border: rgba(124, 92, 255, 0.85)");
    expect(akordThemeCss).toContain("--akord-wave-border: rgba(251, 113, 133, 0.85)");
  });

  function dispatchWindow(type, evt = {}) {
    for (const fn of windowListeners.get(type) || []) {
      fn({
        preventDefault() {},
        stopPropagation() {},
        cancelable: true,
        ...evt,
      });
    }
  }

  it("pans keys left and right in mini-map style when dragging the crimson felt pan rail", () => {
    const rail = createMockElement("piano-pan-rail", {
      left: 0,
      top: 400,
      right: 400,
      bottom: 420,
      width: 400,
      height: 20,
    });
    const thumb = createMockElement("piano-pan-thumb", {
      left: 0,
      top: 402,
      right: 100,
      bottom: 418,
      width: 100,
      height: 16,
    });
    const roll = createMockElement("piano-roll-container", {
      left: 0,
      top: 420,
      right: 400,
      bottom: 600,
      width: 400,
      height: 180,
    });
    roll.clientWidth = 400;
    roll.scrollWidth = 1600;
    roll.scrollLeft = 0;

    elements.set("piano-pan-rail", rail);
    elements.set("piano-pan-thumb", thumb);
    elements.set("piano-roll-container", roll);

    const dirtySpy = [];
    const ctx = {
      _windowHandlers: [],
      _onWindow(target, type, handler, options) {
        target.addEventListener(type, handler, options);
        this._windowHandlers.push({ target, type, handler, options });
      },
      _markGeomDirty() {
        dirtySpy.push(true);
      },
      _updatePanRailThumb: VirtualKeyboardUI.prototype._updatePanRailThumb,
    };

    VirtualKeyboardUI.prototype.bindPanRail.call(ctx);
    ctx._updatePanRailThumb();

    expect(thumb.style.width).toBe("25.00%");
    expect(thumb.style.left).toBe("0.00%");

    // Drag thumb right by 150px (out of 300px usable rail) -> scrolls halfway (600px of 1200px maxScroll)
    rail.dispatch("mousedown", { button: 0, clientX: 50, target: thumb });
    expect(rail.classList.contains("is-dragging")).toBe(true);

    dispatchWindow("mousemove", { clientX: 200 });
    expect(roll.scrollLeft).toBe(600);
    expect(thumb.style.left).toBe("37.50%");

    // Drag back left by 75px -> scrolls left to 300px
    dispatchWindow("mousemove", { clientX: 125 });
    expect(roll.scrollLeft).toBe(300);

    dispatchWindow("mouseup");
    expect(rail.classList.contains("is-dragging")).toBe(false);
    expect(dirtySpy.length).toBeGreaterThan(0);

    // Tapping track outside thumb centers thumb near tap point (right edge -> maxScroll 1200)
    rail.dispatch("mousedown", { button: 0, clientX: 350, target: rail });
    expect(roll.scrollLeft).toBe(1200);
    dispatchWindow("mouseup");
  });

  it("isolates pan-rail and open key-width popover points from triggering piano keys", () => {
    const rail = createMockElement("piano-pan-rail", {
      left: 0,
      top: 400,
      right: 600,
      bottom: 420,
      width: 600,
      height: 20,
    });
    const popover = createMockElement("key-width-popover", {
      left: 200,
      top: 280,
      right: 436,
      bottom: 392,
      width: 236,
      height: 112,
    });
    elements.set("piano-pan-rail", rail);
    elements.set("key-width-popover", popover);

    expect(
      VirtualKeyboardUI.prototype._isPointInsideControlBay(100, 410),
    ).toBe(true);
    expect(
      VirtualKeyboardUI.prototype._isPointInsideControlBay(300, 320),
    ).toBe(false);

    popover.classList.add("is-open");
    expect(
      VirtualKeyboardUI.prototype._isPointInsideControlBay(300, 320),
    ).toBe(true);
    expect(
      VirtualKeyboardUI.prototype._isPointInsideControlBay(100, 480),
    ).toBe(false);
  });

  it("resizes white/black key CSS variables dynamically and persists key width + presets", () => {
    const roll = createMockElement("piano-roll-container", {
      left: 0,
      top: 420,
      right: 1040,
      bottom: 600,
      width: 1040,
      height: 180,
    });
    roll.clientWidth = 1040;
    roll.scrollWidth = 1664;
    roll.scrollLeft = 312;

    const trigger = createMockElement("hud-key-width-btn", {
      left: 700,
      top: 360,
      right: 775,
      bottom: 384,
      width: 75,
      height: 24,
    });
    const popover = createMockElement("key-width-popover", {
      left: 0,
      top: 0,
      right: 236,
      bottom: 112,
      width: 236,
      height: 112,
    });
    const badge = createMockElement("hud-key-width-badge");
    const readout = createMockElement("key-width-popover-readout");
    const slider = createMockElement("hud-key-width-slider");
    const thumb = createMockElement("piano-pan-thumb");
    const rail = createMockElement("piano-pan-rail");

    const touchBtn = createMockElement("preset-touch");
    touchBtn.setAttribute("data-preset", "touch");
    const compactBtn = createMockElement("preset-compact");
    compactBtn.setAttribute("data-preset", "compact");
    popover.querySelectorAll = () => [touchBtn, compactBtn];

    elements.set("piano-roll-container", roll);
    elements.set("hud-key-width-btn", trigger);
    elements.set("key-width-popover", popover);
    elements.set("hud-key-width-badge", badge);
    elements.set("key-width-popover-readout", readout);
    elements.set("hud-key-width-slider", slider);
    elements.set("piano-pan-thumb", thumb);
    elements.set("piano-pan-rail", rail);

    const ctx = {
      isKeyWidthPopoverOpen: false,
      currentZoomMode: "compact",
      keyWhiteWidth: 32,
      keyElements: new Map(),
      _markGeomDirty() {},
      _updatePanRailThumb: VirtualKeyboardUI.prototype._updatePanRailThumb,
      applyKeyWidth: VirtualKeyboardUI.prototype.applyKeyWidth,
      frameC3C5() {},
      centerOnMiddleC() {},
    };

    // Toggle popup open/close
    VirtualKeyboardUI.prototype.toggleKeyWidthPopover.call(ctx);
    expect(ctx.isKeyWidthPopoverOpen).toBe(true);
    expect(popover.classList.contains("is-open")).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    // Apply custom slider width (50px -> even black 28px / margin -14px)
    ctx.applyKeyWidth(50, { preserveCenter: true, save: true });
    expect(roll.style.getPropertyValue("--key-white-width")).toBe("50px");
    expect(roll.style.getPropertyValue("--key-black-width")).toBe("28px");
    expect(roll.style.getPropertyValue("--key-black-margin")).toBe("-14px");
    expect(badge.textContent).toBe("50px");
    expect(readout.textContent).toBe("50px");
    expect(slider.value).toBe("50");
    expect(store.get("soundgig_key_white_width")).toBe("50");

    // Apply preset ("touch" -> 62px)
    VirtualKeyboardUI.prototype.setZoomMode.call(ctx, "touch", false);
    expect(ctx.keyWhiteWidth).toBe(62);
    expect(touchBtn.classList.contains("active")).toBe(true);
    expect(compactBtn.classList.contains("active")).toBe(false);
    expect(store.get("midikey_zoom_mode")).toBe("touch");

    // Close popup
    VirtualKeyboardUI.prototype.toggleKeyWidthPopover.call(ctx, false);
    expect(ctx.isKeyWidthPopoverOpen).toBe(false);
    expect(popover.hidden).toBe(true);
  });

  it("keeps KB checkbox on desktop and hides .qwerty-toggle-unit on Android & coarse touchscreens", () => {
    expect(keyboardSrc).toContain('class="qwerty-toggle-unit"');
    expect(keyboardSrc).toContain('id="show-qwerty-labels"');
    expect(keyboardSrc).toContain("<span>KB</span>");
    expect(keyboardSrc).not.toContain('id="hud-zoom-select"');

    expect(keyboardCss).toMatch(
      /html\.sg-android-native\s+\.qwerty-toggle-unit\s*\{\s*display:\s*none\s*!important;/,
    );
    expect(keyboardCss).toMatch(
      /@media\s*\(hover:\s*none\)\s+and\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.qwerty-toggle-unit\s*\{\s*display:\s*none\s*!important;/,
    );
  });

  it("pre-allocates GPU water-drop ripple pool for tekla presses with zero idle animations", () => {
    const akordCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/akord-theme.css"),
      "utf8",
    );
    expect(keyboardSrc).toContain('id="vk-ripple-layer"');
    expect(keyboardSrc).toContain('class="vk-water-drop"');
    expect(keyboardSrc).toContain("_spawnKeyWaterDrop(midiNote, el)");
    expect(akordCss).toContain(".vk-water-drop");
    expect(akordCss).toContain("@keyframes vkWaterDropA");
    expect(akordCss).toContain("@keyframes vkWaterDropB");
    expect(akordCss).toContain(".vk-ripple-layer");
    expect(akordCss).toMatch(/--akord-wave-border:\s*rgba\(/i);
    expect(akordCss).toMatch(/--akord-wave-light-border:\s*rgba\(/i);
    expect(akordCss).toContain("var(--akord-wave-border");
    expect(akordCss).toContain("var(--akord-wave-light-border");
    const rippleCssSlice = akordCss.slice(akordCss.indexOf(".vk-ripple-layer"));
    expect(rippleCssSlice).not.toContain("color-mix(");
    expect(akordCss).toMatch(
      /html\.sg-key-ripple-off\s+\.vk-ripple-layer\s*\{\s*display:\s*none\s*!important;/,
    );
    expect(keyboardSrc).toContain('classList?.contains("sg-key-ripple-off")');
    expect(akordCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.vk-ripple-layer\s*\{\s*display:\s*none\s*!important;/,
    );
    expect(akordCss).not.toMatch(/\.vk-water-drop[^{]*\{[^}]*infinite/i);

    const licenseSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/license-modal.js"),
      "utf8",
    );
    expect(licenseSrc).toContain('id="license-key-ripple-btn"');
    expect(licenseSrc).toContain("toggleKeyRipple()");
  });

  it("persists key wave ripple preference and toggles sg-key-ripple-off class", () => {
    const classes = new Set();
    globalThis.document.documentElement = {
      classList: {
        toggle(cls, force) {
          if (force) classes.add(cls);
          else classes.delete(cls);
        },
        contains(cls) {
          return classes.has(cls);
        },
      },
    };

    expect(isKeyRippleEnabled()).toBe(true);
    expect(applyKeyRipplePreference()).toBe(true);
    expect(classes.has("sg-key-ripple-off")).toBe(false);

    expect(toggleKeyRipple()).toBe(false);
    expect(store.get(KEY_RIPPLE_STORAGE_KEY)).toBe("0");
    expect(isKeyRippleEnabled()).toBe(false);
    expect(classes.has("sg-key-ripple-off")).toBe(true);

    expect(setKeyRippleEnabled(true)).toBe(true);
    expect(store.get(KEY_RIPPLE_STORAGE_KEY)).toBe("1");
    expect(isKeyRippleEnabled()).toBe(true);
    expect(classes.has("sg-key-ripple-off")).toBe(false);
  });

  it("uses crisp VectorDrawable for Android OS cold-boot splash instead of raster ic_launcher", () => {
    const resDir = path.resolve(__dirname, "../../android/app/src/main/res");
    const vectorXml = fs.readFileSync(
      path.join(resDir, "drawable/ic_splash_vector.xml"),
      "utf8",
    );
    const launchSplashXml = fs.readFileSync(
      path.join(resDir, "drawable/launch_splash.xml"),
      "utf8",
    );
    const stylesV31Xml = fs.readFileSync(
      path.join(resDir, "values-v31/styles.xml"),
      "utf8",
    );

    expect(vectorXml).toContain("<vector");
    expect(launchSplashXml).toContain("@drawable/ic_splash_vector");
    expect(launchSplashXml).not.toContain("@mipmap/ic_launcher");
    expect(stylesV31Xml).toContain("@drawable/ic_splash_vector");
    expect(stylesV31Xml).not.toContain("@mipmap/ic_launcher");
  });

  it("clears ripple classes on animationend and collapse and skips spawning while hidden", () => {
    expect(keyboardSrc).toContain('rippleLayer.addEventListener("animationend"');
    expect(keyboardSrc).toContain('t.classList.remove("drop-a", "drop-b")');
    expect(keyboardSrc).toContain("this.clearAllRipples();");
    expect(keyboardSrc).toContain(
      'document.body?.classList?.contains("piano-collapsed")',
    );
    expect(keyboardSrc).toContain("document.hidden");

    const drop1 = createMockElement("drop-1");
    const drop2 = createMockElement("drop-2");
    drop1.dataset = { alt: "0" };
    drop2.dataset = { alt: "0" };
    drop1.classList.add("drop-a");
    drop2.classList.add("drop-b");

    const bodyClasses = new Set(["piano-collapsed"]);
    globalThis.document.hidden = false;
    globalThis.document.body = {
      classList: {
        contains: (c) => bodyClasses.has(c),
      },
    };
    globalThis.document.documentElement = {
      classList: {
        contains: () => false,
      },
    };

    const keyEl = createMockElement("key-midi-60");
    keyEl.offsetLeft = 100;
    keyEl.offsetTop = 0;
    keyEl.offsetWidth = 32;
    keyEl.offsetHeight = 120;

    const ctx = {
      _ripplePool: [drop1, drop2],
      _rippleIdx: 0,
      _keyGeomByMidi: new Map(),
      _pendingStrikePoint: null,
    };

    // Must not trigger ripples while piano keyboard is collapsed
    VirtualKeyboardUI.prototype._spawnKeyWaterDrop.call(ctx, 60, keyEl);
    expect(ctx._rippleIdx).toBe(0);

    // clearAllRipples must strip drop-a / drop-b from every pooled node
    VirtualKeyboardUI.prototype.clearAllRipples.call(ctx);
    expect(drop1.classList.contains("drop-a")).toBe(false);
    expect(drop1.classList.contains("drop-b")).toBe(false);
    expect(drop2.classList.contains("drop-a")).toBe(false);
    expect(drop2.classList.contains("drop-b")).toBe(false);

    // Once visible again, spawning activates a pooled ripple cleanly
    bodyClasses.delete("piano-collapsed");
    VirtualKeyboardUI.prototype._spawnKeyWaterDrop.call(ctx, 60, keyEl);
    expect(drop1.classList.contains("drop-a")).toBe(true);
  });
});

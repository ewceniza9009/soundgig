import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeAkordSelectSheet,
  openAkordSelectSheet,
} from "../src/components/akord-select-sheet.js";
import {
  animateDirectionalSlide,
  animateDragLift,
  animateDrawerIn,
  animateDrawerOut,
  animateFavPop,
  animateGridDirectionalSweep,
  animateGridRipple,
  animateInputShake,
  animateLcdSwap,
  animateModalIn,
  animateNumericValues,
  animatePadRecoil,
  animateRibbonFan,
  animateStageDeckEnter,
  animateSvgStrokeDraw,
  animateTabIconPop,
  animateTritonSubTab,
  prefersReducedMotion,
  preloadMotion,
  syncSlidingTabIndicator,
} from "../src/utils/motion.js";
import {
  getPatchTone,
  getPatchToneIcon,
  highlightMatchHtml,
  shouldAutoFocusSearchInput,
} from "../src/utils/search-ui.js";

const readSrc = (rel) => readFileSync(resolve(process.cwd(), "src", rel), "utf8").replace(/\r\n/g, "\n");

function makeNode(tagName, props = {}) {
  const listeners = new Map();
  const children = [];
  const classSet = new Set();
  const attrs = new Map();
  const node = {
    tagName: tagName.toUpperCase(),
    className: "",
    textContent: "",
    disabled: false,
    multiple: false,
    size: 0,
    value: "",
    style: {},
    children,
    options: [],
    classList: {
      add: (...c) => c.forEach((x) => classSet.add(x)),
      remove: (...c) => c.forEach((x) => classSet.delete(x)),
      contains: (x) => classSet.has(x),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    hasAttribute: (k) => attrs.has(k),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const arr = listeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent: (ev) => {
      const arr = [...(listeners.get(ev.type) || [])];
      arr.forEach((fn) => fn(ev));
      return true;
    },
    appendChild: (ch) => {
      children.push(ch);
      return ch;
    },
    append: (...els) => children.push(...els),
    remove: () => {
      node.removed = true;
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 10, right: 210, top: 80, bottom: 112, width: 200, height: 32 }),
    scrollIntoView: vi.fn(),
    focus: vi.fn(),
    ...props,
  };
  return node;
}

describe("Akord Select Popover, Pro Switches, Bare Telemetry & Flat ARP/MIX-ADV", () => {
  afterEach(() => {
    closeAkordSelectSheet();
    vi.unstubAllGlobals();
  });

  it("opens custom select popover, selects an option, updates value, fires change, and respects data-native-select", () => {
    const bodyChildren = [];
    vi.stubGlobal("window", {
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      createElement: (tag) => makeNode(tag),
      querySelector: () => null,
      body: { appendChild: (el) => bodyChildren.push(el) },
    });

    const opt1 = makeNode("option", { value: "a", textContent: "Alpha", selected: true });
    const opt2 = makeNode("option", { value: "b", textContent: "Beta", selected: false });
    const grp = makeNode("optgroup", { label: "Group 1" });
    grp.children = [opt1, opt2];

    const selectEl = makeNode("select", { value: "a" });
    selectEl.setAttribute("aria-label", "Test Picker");
    selectEl.children = [grp];
    selectEl.options = [opt1, opt2];
    const changeSpy = vi.fn();
    selectEl.addEventListener("change", changeSpy);

    const nativeOnly = makeNode("select", { value: "a" });
    nativeOnly.setAttribute("data-native-select", "1");
    expect(openAkordSelectSheet(nativeOnly)).toBeNull();

    const panel = openAkordSelectSheet(selectEl);
    expect(panel).not.toBeNull();
    // children: [header, list]
    const list = panel.children[1];
    expect(list.children[0].className).toBe("ak-select-group");
    expect(list.children[1].classList.contains("is-selected")).toBe(true);
    // Click Beta
    list.children[2].dispatchEvent({ type: "click", stopPropagation: vi.fn() });
    expect(selectEl.value).toBe("b");
    expect(changeSpy).toHaveBeenCalledTimes(1);
    expect(bodyChildren[0].removed).toBe(true);
  });

  it("ignores trailing backdrop click (<260ms), stops propagation, and repositions on resize instead of closing", () => {
    vi.useFakeTimers();
    const bodyChildren = [];
    const winListeners = new Map();
    vi.stubGlobal("window", {
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: (t, fn) => {
        if (!winListeners.has(t)) winListeners.set(t, []);
        winListeners.get(t).push(fn);
      },
      removeEventListener: (t, fn) => {
        const arr = winListeners.get(t);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
    });
    vi.stubGlobal("document", {
      createElement: (tag) => makeNode(tag),
      querySelector: () => null,
      body: { appendChild: (el) => bodyChildren.push(el) },
    });

    const opt = makeNode("option", { value: "x", textContent: "One", selected: true });
    const selectEl = makeNode("select", { value: "x" });
    selectEl.children = [opt];
    selectEl.options = [opt];

    openAkordSelectSheet(selectEl);
    const backdrop = bodyChildren[0];
    const stopSpy = vi.fn();

    // Immediate trailing click (<260ms) does NOT close sheet
    backdrop.dispatchEvent({ type: "click", target: backdrop, stopPropagation: stopSpy });
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(backdrop.removed).toBeUndefined();

    // Resize keeps sheet open
    for (const fn of winListeners.get("resize") || []) fn();
    expect(backdrop.removed).toBeUndefined();

    // Later backdrop click (>=260ms) closes sheet cleanly
    vi.advanceTimersByTime(300);
    backdrop.dispatchEvent({ type: "click", target: backdrop, stopPropagation: stopSpy });
    expect(backdrop.removed).toBe(true);
    vi.useRealTimers();
  });

  it("styles bare engraved telemetry, pro toggle switches, Light Mode Setlist contrast, License modal fixed height, and flat ARP/MIX-ADV", () => {
    const akord = readSrc("css/akord-theme.css");
    const fxCss = readSrc("css/fx-rack.css");
    expect(fxCss).toMatch(/\.fx-patch-chip\s*\{[\s\S]*?background:\s*transparent;/);
    expect(akord).toContain("BARE ENGRAVED NON-CLICKABLE TELEMETRY READOUTS");
    expect(akord).toContain(".setlist-now-meta .setlist-meta-pill:not(:last-child)::after");
    expect(akord).toMatch(/\[data-theme="light"\]\s+\.setlist-ai-btn\s*\{[\s\S]*?background-color:\s*#d97706 !important;/);
    expect(akord).toMatch(/\.license-dialog\s*\{[\s\S]*?height:\s*min\(640px,\s*86dvh\) !important;/);
    expect(akord).toContain(".arp-setup-box,");
    expect(akord).toContain(".sg-lm-section,");
    expect(akord).toContain(".sg-lm-select,");
    expect(akord).toContain('input[type="checkbox"]:not(.sr-only)');
    expect(akord).toContain(".toggle-pill input[type=\"checkbox\"]");
    expect(akord).toContain(".ak-select-panel");
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+body\s+select:not\(\[multiple\]\)\s*\{[\s\S]*?background-image:[\s\S]*?background-repeat:\s*no-repeat !important;/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+body\s+select:not\(\[multiple\]\)\s*\{[\s\S]*?background-image:[\s\S]*?background-repeat:\s*no-repeat !important;/,
    );
  });

  it("enforces high-contrast dark/light ink on stripped bare telemetry, compact velocity select spacing, and subtle UI motion", () => {
    const akord = readSrc("css/akord-theme.css");
    expect(akord).toMatch(/\.triton-lcd-display\s+\.lcd-badge,\s*\.lcd-badge\s*\{[\s\S]*?color:\s*#38bdf8 !important;/);
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+\.keyboard-controls-bar\s+\.velocity-accent-unit\s+\.accent-badge[\s\S]*?\.logger-badge[\s\S]*?color:\s*#38bdf8 !important;/,
    );
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+\.loop-slot-card\.state-playing\s+\.slot-status-pill\s*\{[\s\S]*?color:\s*#34d399 !important;/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.split-status-badge\.on[\s\S]*?color:\s*#047857 !important;/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.split-status-badge\s+\.split-label\s*\{[\s\S]*?color:\s*inherit !important;/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.loop-slot-card\.state-recording\s+\.slot-status-pill\s*\{[\s\S]*?color:\s*#b91c1c !important;/,
    );
    expect(akord).toMatch(
      /#hud-velocity-select\s*\{[\s\S]*?padding-right:\s*16px !important;/,
    );
    expect(akord).toContain("@keyframes sg-view-enter");
    expect(akord).toContain("@keyframes sg-pop-in");
    expect(akord).toContain("@media (prefers-reduced-motion: reduce)");

    expect(typeof preloadMotion).toBe("function");
    expect(typeof animateLcdSwap).toBe("function");
    expect(() => preloadMotion()).not.toThrow();
    expect(() => animateLcdSwap(null)).not.toThrow();
  });

  it("uses zero-dependency native motion (no animejs) with working numeric morphing and sliding tab indicator", () => {
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8"));
    expect(pkg.dependencies?.animejs).toBeUndefined();
    expect(pkg.devDependencies?.animejs).toBeUndefined();

    const motionSrc = readSrc("utils/motion.js");
    expect(motionSrc).not.toContain("animejs");

    const akord = readSrc("css/akord-theme.css");
    expect(akord).toContain(".ws-tabs-buttons .sg-tab-slider");
    expect(akord).toContain(".setlist-ai-btn.is-generating");
    expect(akord).toContain("@keyframes sg-toast-in");

    for (const fn of [
      prefersReducedMotion,
      animateModalIn,
      animateDragLift,
      animateLcdSwap,
      animateNumericValues,
      animateGridRipple,
      animateSvgStrokeDraw,
      animatePadRecoil,
      animateStageDeckEnter,
      syncSlidingTabIndicator,
      animateTabIconPop,
      animateFavPop,
      animateInputShake,
    ]) {
      expect(typeof fn).toBe("function");
    }

    expect(() => animateTabIconPop(null)).not.toThrow();
    expect(() => animateFavPop(null, true)).not.toThrow();
    expect(() => animateInputShake(null)).not.toThrow();

    // Headless Node numeric morph resolves synchronously to target values and calls onComplete
    const frames = [];
    const completeSpy = vi.fn();
    animateNumericValues("fx-test", { a: 0, b: 10 }, { a: 1, b: 2 }, (v) => frames.push(v), 190, completeSpy);
    expect(frames).toEqual([{ a: 1, b: 2 }]);
    expect(completeSpy).toHaveBeenCalledTimes(1);
    expect(() => animateDirectionalSlide(null, 1, "dir-test")).not.toThrow();

    // Sliding tab indicator creates bar, positions from rects, and hides when width is 0
    const created = [];
    let sliderEl = null;
    vi.stubGlobal("document", {
      createElement: (tag) => {
        const node = makeNode(tag);
        created.push(node);
        return node;
      },
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
    });
    const tablist = makeNode("div", {
      getBoundingClientRect: () => ({ left: 100, right: 500, top: 0, bottom: 32, width: 400, height: 32 }),
      querySelector: (sel) => (sel === ".sg-tab-slider" ? sliderEl : null),
      appendChild: (el) => {
        sliderEl = el;
        return el;
      },
    });
    const activeTab = makeNode("button", {
      getBoundingClientRect: () => ({ left: 180, right: 260, top: 0, bottom: 32, width: 80, height: 32 }),
    });
    syncSlidingTabIndicator(tablist, activeTab);
    expect(created.length).toBe(1);
    expect(sliderEl.className).toBe("sg-tab-slider");
    expect(sliderEl.style.width).toBe("68px");
    expect(sliderEl.style.transform).toBe("translateX(86px)");
    expect(sliderEl.style.opacity).toBe("1");

    const hiddenTab = makeNode("button", {
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
    });
    syncSlidingTabIndicator(tablist, hiddenTab);
    expect(sliderEl.style.opacity).toBe("0");

    // Border clientLeft + scrollLeft offset & ResizeObserver re-sync after tab shrinks
    let roCallback = null;
    const observed = [];
    vi.stubGlobal(
      "ResizeObserver",
      class FakeResizeObserver {
        constructor(cb) {
          roCallback = cb;
        }
        observe(el) {
          observed.push(el);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("requestAnimationFrame", (fn) => {
      fn();
      return 1;
    });
    let borderTabRect = { left: 180, right: 260, top: 0, bottom: 32, width: 80, height: 32 };
    let borderSliderEl = null;
    const borderTablist = makeNode("div", {
      clientLeft: 1,
      scrollLeft: 20,
      getBoundingClientRect: () => ({ left: 100, right: 500, top: 0, bottom: 32, width: 400, height: 32 }),
      querySelector: (sel) => (sel === ".sg-tab-slider" ? borderSliderEl : null),
      appendChild: (el) => {
        borderSliderEl = el;
        return el;
      },
    });
    const borderActiveTab = makeNode("button", {
      isConnected: true,
      getBoundingClientRect: () => borderTabRect,
    });
    syncSlidingTabIndicator(borderTablist, borderActiveTab);
    expect(borderSliderEl.style.width).toBe("68px");
    expect(borderSliderEl.style.transform).toBe("translateX(105px)");
    expect(observed).toContain(borderTablist);
    expect(observed).toContain(borderActiveTab);

    borderTabRect = { left: 150, right: 202, top: 0, bottom: 32, width: 52, height: 32 };
    roCallback?.();
    expect(borderSliderEl.style.width).toBe("40px");
    expect(borderSliderEl.style.transform).toBe("translateX(75px)");
    vi.unstubAllGlobals();
  });

  it("keeps Media Deck playing across tab switches, routes every Trance scene (incl. alchemy), and preserves sub-tab scroll positions", () => {
    const appSrc = readSrc("app.js");
    const demoSrc = readSrc("components/demo-station.js");
    const mediaSrc = readSrc("components/media-player-ui.js");
    const grooveSrc = readSrc("components/groove-player-ui.js");
    const chordSrc = readSrc("components/chord-pads.js");
    const tritonSrc = readSrc("components/triton-workstation-ui.js");
    const manifestSrc = readFileSync(
      resolve(process.cwd(), "..", "android", "app", "src", "main", "AndroidManifest.xml"),
      "utf8",
    );

    // Media Deck tab-switch stop fix
    expect(appSrc).toMatch(/if\s*\(\s*this\.demoStation\.isPlaying\s*\|\|\s*this\.demoStation\._isStarting\s*\)\s*\{\s*this\.demoStation\.stop\(\);/);
    expect(demoSrc).toContain("const wasActive = Boolean(");
    expect(demoSrc).toContain("if (triggerEnginePanic && wasActive)");
    expect(manifestSrc).toContain("screenLayout|smallestScreenSize");

    // All 9 Trance scenes routed explicitly (no fallthrough to cyberdrive)
    const sceneMethodMap = {
      cyberdrive: "_drawTranceCyberdrive",
      disco: "_drawTranceDisco",
      neoncity: "_drawTranceNeonCity",
      alchemy: "_drawTranceAlchemy",
      tunnel: "_drawTranceTunnel",
      kaleido: "_drawTranceKaleido",
      aurora: "_drawTranceAurora",
      nebula: "_drawTranceNebula",
      laser: "_drawTranceLaser",
    };
    for (const [scene, method] of Object.entries(sceneMethodMap)) {
      expect(mediaSrc).toMatch(
        new RegExp(`case\\s+"${scene}":\\s*this\\.${method}\\(`),
      );
    }

    // Horizontal sub-tab scroll preservation
    expect(grooveSrc).toContain("prevKitRowScrollLeft");
    expect(grooveSrc).toContain("prevSfxTabsScrollLeft");
    expect(chordSrc).toContain("prevBankScrollLeft");
    expect(tritonSrc).toContain("prevBanksScrollLeft");
  });

  it("styles unified Stage Setlist capsule and wires Setlist drawer open/close/cascade animations", () => {
    const gigHudSrc = readSrc("components/gig-hud.js");
    const setlistSrc = readSrc("components/setlist-drawer.js");
    const akord = readSrc("css/akord-theme.css");

    expect(gigHudSrc).toMatch(/id="stage-setlist-open"[^>]*>\$\{sgIcon\("music",\s*13\)\}<span>SETLIST<\/span>/);
    expect(akord).toMatch(/\.stage-perform-stepper\s*\{[\s\S]*?height:\s*36px !important;/);

    expect(typeof animateDrawerIn).toBe("function");
    expect(typeof animateDrawerOut).toBe("function");
    const doneSpy = vi.fn();
    animateDrawerOut(null, null, doneSpy);
    expect(doneSpy).toHaveBeenCalledTimes(1);

    expect(setlistSrc).toContain("animateDrawerIn(backdrop, panel);");
    expect(setlistSrc).toContain("animateDrawerOut(");
    expect(setlistSrc).toContain('animateGridRipple(panel, ".setlist-song-row", 12);');

    const multiSrc = readSrc("components/multi-layer-ui.js");
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.split-status-badge\.on[\s\S]*?background:\s*transparent !important;/,
    );
    expect(akord).toMatch(
      /\.combi-view-mode-toggle\s+\.view-mode-btn\s*\{[\s\S]*?font-size:\s*0\.68rem !important;[\s\S]*?padding:\s*5px 12px !important;/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+#media-folder-tabs\s+\.media-folder-tab\.active\s*\{[\s\S]*?background:\s*#0284c7 !important;/,
    );
    expect(multiSrc).toContain("syncSlidingTabIndicator(");
  });

  it("enables Oboe USB-OTG Exclusive conversion, hot-plug reopen, and live Cockpit stream telemetry", () => {
    const oboeSrc = readFileSync(
      resolve(process.cwd(), "..", "android", "app", "src", "main", "cpp", "oboe_engine.cpp"),
      "utf8",
    );
    const mainKtSrc = readFileSync(
      resolve(process.cwd(), "..", "android", "app", "src", "main", "java", "com", "soundgig", "app", "MainActivity.kt"),
      "utf8",
    );
    const cockpitSrc = readSrc("components/native-audio-cockpit.js");

    expect(oboeSrc).toContain("setFormatConversionAllowed(true)");
    expect(oboeSrc).toContain("setChannelConversionAllowed(true)");
    expect(oboeSrc).toContain("setSampleRateConversionQuality(");
    expect(oboeSrc).toContain("oboe::AudioFormat::I24");
    expect(oboeSrc).toContain("oboe::AudioFormat::I32");
    expect(oboeSrc).toContain("setSpatializationBehavior(oboe::SpatializationBehavior::Never)");
    expect(oboeSrc).toContain("setPerformanceHintEnabled(true)");
    expect(oboeSrc).toContain("oboe::LatencyTuner");
    expect(oboeSrc).toContain("oboe::OboeExtensions::isMMapUsed");
    expect(oboeSrc).toContain("Java_com_soundgig_app_NativeAudio_restartStream");
    expect(oboeSrc).toContain("Java_com_soundgig_app_NativeAudio_configureAudioRoute");
    expect(oboeSrc).toContain('\\"framesPerBurst\\":%d');
    expect(oboeSrc).toContain('\\"sharingMode\\":\\"%s\\"');
    expect(oboeSrc).toContain('\\"audioFormat\\":\\"%s\\"');
    expect(oboeSrc).toContain('\\"mmap\\":%s');
    expect(oboeSrc).toContain('\\"xrunCount\\":%d');

    expect(mainKtSrc).toContain("registerAudioDeviceCallback(");
    expect(mainKtSrc).toContain("unregisterAudioDeviceCallback(");
    expect(mainKtSrc).toContain("NativeAudio.restartStream()");
    expect(mainKtSrc).toContain("NativeAudio.configureAudioRoute(");

    expect(cockpitSrc).toContain('id="sg-cp-stream-meta"');
    expect(cockpitSrc).toContain("_formatStreamMeta(");
    expect(cockpitSrc).toContain("Ultra-Low (1× Burst · Snappiest)");
    expect(cockpitSrc).toContain("MMAP");
  });

  it("wires bespoke MAIN sub-tab/mode motion, living dual-theme search modals, smooth STAGE Setlist slide, and pad recoil", () => {
    for (const fn of [animateGridDirectionalSweep, animateRibbonFan, animateTritonSubTab]) {
      expect(typeof fn).toBe("function");
      expect(() => fn(null)).not.toThrow();
    }

    expect(getPatchTone("Grand Piano")).toBe("piano");
    expect(getPatchTone("DX7 Tine EP")).toBe("ep");
    expect(getPatchTone("USER A Fat Brass")).toBe("brass");
    expect(getPatchTone("USER A Abletunes Upright Studio")).toBe("piano");
    expect(getPatchTone("My User Bank")).toBe("user");
    expect(getPatchTone("Acoustic Drum Kit")).toBe("drum");
    expect(getPatchToneIcon("piano")).toBe("piano");
    expect(getPatchToneIcon("user")).toBe("spark");
    expect(highlightMatchHtml("<script>Grand</script> Piano", "grand")).toBe(
      '&lt;script&gt;<mark class="sg-search-hit">Grand</mark>&lt;/script&gt; Piano',
    );
    expect(highlightMatchHtml("Warm <Pad>", "")).toBe("Warm &lt;Pad&gt;");

    const tritonSrc = readSrc("components/triton-workstation-ui.js");
    const hudSrc = readSrc("components/gig-hud.js");
    const timbreSrc = readSrc("components/timbre-search-modal.js");
    const multiSrc = readSrc("components/multi-layer-ui.js");
    const chordSrc = readSrc("components/chord-pads.js");
    const grooveSrc = readSrc("components/groove-player-ui.js");
    const akord = readSrc("css/akord-theme.css");

    expect(tritonSrc).toContain("animateTritonSubTab(screen, this.activeSubTab, dir);");
    expect(tritonSrc).toContain("animateRibbonFan(screenEl, dir,");
    expect(tritonSrc).toContain("animateGridDirectionalSweep(");
    expect(tritonSrc).toContain("animateDrawerIn(overlay, panel);");
    expect(tritonSrc).toContain("animateDrawerOut(overlay, panel,");
    expect(tritonSrc).toContain('data-cat-tone="${tone}"');
    expect(tritonSrc).toContain('id="triton-sheet-recents-mount"');
    expect(tritonSrc.indexOf('id="triton-sheet-recents-mount"')).toBeLessThan(
      tritonSrc.indexOf('id="triton-sheet-results"'),
    );

    expect(hudSrc).toContain("animateDrawerIn(overlay, panel);");
    expect(hudSrc).toContain("animateDrawerOut(overlay, panel,");
    expect(hudSrc).toContain('data-cat-tone="${tone}"');
    expect(hudSrc).toContain("highlightMatchHtml(item.name, query)");

    expect(timbreSrc).toContain("animateDrawerIn(this.backdrop, this.dialog);");
    expect(timbreSrc).toContain("animateDrawerOut(this.backdrop, this.dialog,");
    expect(timbreSrc).toContain('data-cat-tone="${tone}"');
    expect(timbreSrc).toContain("highlightMatchHtml(t.name, this.searchQuery)");

    expect(multiSrc).toContain('class="sidebar-toggle-chevron"');
    expect(multiSrc).toContain('sgIcon("chevronRight", 12)');
    expect(multiSrc).toContain("animateGridRipple(");

    expect(chordSrc).toMatch(/this\.playChord\(idx\);\s*animatePadRecoil\(pad\);/);
    expect(chordSrc).toContain('animateGridRipple(\n          this.container?.querySelector?.(".chord-pads-grid")');
    expect(grooveSrc).toContain('animateGridRipple(\n            this.container?.querySelector?.("#sfx-pads-container")');

    expect(akord).toContain(".combi-split-body:not(.is-stage) .combi-sidebar-mount");
    expect(akord).toContain('html[data-theme="light"] .triton-sheet-cat.active');
    expect(akord).toContain('[data-cat-tone="piano"]');
    expect(akord).toContain(".sg-search-hit {");
  });

  it("cancels WAAPI fill:forwards animations after animateDrawerOut completes, prevents Android auto-focus, and unclips .hud-layer-tile", () => {
    const order = [];
    const makeAnim = (name) => {
      const listeners = new Map();
      const anim = {
        cancel: vi.fn(() => order.push(`cancel:${name}`)),
        addEventListener: (type, fn) => listeners.set(type, fn),
        trigger: (type) => listeners.get(type)?.(),
      };
      return anim;
    };
    const backdropAnim = makeAnim("backdrop");
    const panelAnim = makeAnim("panel");
    const backdrop = makeNode("div", {
      isConnected: true,
      animate: vi.fn(() => backdropAnim),
      getAnimations: () => [],
    });
    const panel = makeNode("div", {
      isConnected: true,
      animate: vi.fn(() => panelAnim),
      getAnimations: () => [],
    });
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false }),
    });
    vi.stubGlobal("document", {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
    });

    animateDrawerOut(backdrop, panel, () => order.push("onDone"));
    panelAnim.trigger("finish");
    expect(order).toEqual(["onDone", "cancel:backdrop", "cancel:panel"]);
    expect(backdrop.style.pointerEvents).toBe("");

    // Touch-safe auto-focus guard
    vi.stubGlobal("navigator", { maxTouchPoints: 5, userAgent: "Mozilla/5.0 X11; Linux" });
    expect(shouldAutoFocusSearchInput()).toBe(false);
    vi.stubGlobal("navigator", { maxTouchPoints: 0, userAgent: "Mozilla/5.0 Android 14" });
    expect(shouldAutoFocusSearchInput()).toBe(false);
    vi.stubGlobal("navigator", { maxTouchPoints: 0, userAgent: "Mozilla/5.0 Windows NT 10.0" });
    expect(shouldAutoFocusSearchInput()).toBe(true);

    const gigHudSrc = readSrc("components/gig-hud.js");
    const tritonSrc = readSrc("components/triton-workstation-ui.js");
    const timbreSrc = readSrc("components/timbre-search-modal.js");
    const akord = readSrc("css/akord-theme.css");

    expect(gigHudSrc).toMatch(/id="hud-perf-select"[^>]*data-native-select="1"/);
    expect(gigHudSrc).toContain("layerOpenedAt < 260");
    expect(gigHudSrc).toContain("soundOpenedAt < 260");
    expect(tritonSrc).toContain("openedAt < 260");
    expect(timbreSrc).toContain("_openedAt || 0) < 260");
    expect(akord).toMatch(
      /\.hud-layer-tile\s*\{[\s\S]*?height:\s*auto !important;[\s\S]*?max-height:\s*none !important;/,
    );
    expect(akord).not.toMatch(/\.triton-search-sheet-panel,\s*\.license-dialog,/);
  });

  it("enforces single-divider tekla borders, uniform STAGE|KEYS|TOOLS HUD, size-preserving Rig styling, and 3-digit BPM width", () => {
    const akord = readSrc("css/akord-theme.css");
    expect(akord).toMatch(
      /\.piano-key\.white-key\s*\{[\s\S]*?border-left:\s*none !important;/,
    );
    expect(akord).toMatch(
      /\.piano-key\.white-key\.active\s*\{[\s\S]*?border-bottom:\s*2px solid var\(--akord-accent\) !important;/,
    );
    expect(akord).toMatch(
      /#btn-hud-perform-mode,\s*#btn-hud-toggle-keys,\s*#btn-hud-toggle-tools\s*\{[\s\S]*?height:\s*24px !important;[\s\S]*?padding:\s*0 6px !important;/,
    );
    expect(akord.match(/\/\* 30a\./g)?.length).toBe(1);
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+\.rig-bank-pill,\s*html:not\(\[data-theme="light"\]\)\s+\.rig-slot-pill\s*\{[\s\S]*?background:\s*transparent !important;/,
    );
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+\.rig-bank-pill\.active\s*\{[\s\S]*?box-shadow:\s*inset 0 -2px 0 #f59e0b !important;/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.rig-slot-pill\.active\s*\{[\s\S]*?box-shadow:\s*inset 0 -2px 0 #0284c7 !important;/,
    );
    expect(akord).toMatch(
      /\.bpm-edit-trigger\s+\.bpm-counter,\s*#bpm-val\s*\{[\s\S]*?width:\s*3\.8ch !important;/,
    );
    // Section 30d: Hardware silkscreen non-clickable telemetry readouts & dashed .hud-chord-live
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.rack-tag,[\s\S]*?border-left:\s*2px solid rgba\(100,\s*116,\s*139,\s*0\.45\) !important;/,
    );
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+\.rack-preset-tag,[\s\S]*?border-left-color:\s*#38bdf8 !important;/,
    );
    expect(akord).toMatch(
      /\.keyboard-controls-bar\s+\.hud-chord-live,\s*\.hud-chord-live\s*\{[\s\S]*?height:\s*24px !important;[\s\S]*?border-radius:\s*6px !important;/,
    );
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+\.hud-chord-live\s*\{[\s\S]*?border:\s*1px dashed #475069 !important;/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.hud-chord-live\s*\{[\s\S]*?border:\s*1px dashed #94a3b8 !important;/,
    );
    // Section 30e: Spacious Percussions, SFX & Drumkit pads dual-theme parity (matched to Chord Pads 7px gap)
    expect(akord).toMatch(
      /\.sfx-pads-container\s*\{[\s\S]*?grid-auto-rows:\s*minmax\(76px,\s*auto\) !important;[\s\S]*?gap:\s*7px !important;/,
    );
    expect(akord).toMatch(
      /\.sfx-pads-container\.drum-mpc-grid\s*\{[\s\S]*?gap:\s*7px !important;/,
    );
    expect(akord).toMatch(
      /\.sfx-pad-card\.groove-mpc-pad,\s*\.sfx-pad-card\.groove-mpc-pad\.drum-mpc-pad\s*\{[\s\S]*?padding:\s*8px 10px 8px !important;/,
    );
    expect(akord).toMatch(
      /\.sfx-pad-card\.groove-mpc-pad\s+\.sfx-pad-desc\s*\{[\s\S]*?display:\s*block !important;/,
    );
    expect(akord).toMatch(
      /html:not\(\[data-theme="light"\]\)\s+\.sfx-pad-card\.groove-mpc-pad,[\s\S]*?border-bottom:\s*3px solid var\(--pad-accent/,
    );
    expect(akord).toMatch(
      /html\[data-theme="light"\]\s+\.sfx-pad-card\.groove-mpc-pad,[\s\S]*?border-bottom:\s*3px solid var\(--pad-accent/,
    );
    const demoSrc = readSrc("components/demo-station.js");
    expect(demoSrc).not.toContain("INTERACTIVE SONG CLIPS & LEARNING");
    expect(demoSrc).not.toContain('<div class="demo-station-header">');
    const chordSrc = readSrc("components/chord-pads.js");
    expect(chordSrc).not.toContain("CHORD HARMONY PADS");
    expect(chordSrc).not.toContain('<div class="station-title-group">');
    expect(akord).toMatch(
      /\.sfx-cat-tabs-row\s*\{[\s\S]*?margin-bottom:\s*0 !important;[\s\S]*?padding-bottom:\s*2px !important;/,
    );
    expect(akord).toMatch(
      /\.drumkit-pill-row\s*\{[\s\S]*?padding:\s*1px 0 !important;[\s\S]*?margin-bottom:\s*2px !important;/,
    );
  });
});

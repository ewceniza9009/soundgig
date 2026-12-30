import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FxRackUI } from "../src/components/fx-rack-ui.js";
import {
  renderCompressorCurveSvg,
  renderReverbEnvelopeSvg,
  renderDelayTapsSvg,
  renderLfoWaveSvg,
  renderSaturationCurveSvg,
  renderAdsrCurveSvg,
} from "../src/utils/fx-curve-svg.js";

const readSrc = (rel) => readFileSync(resolve(process.cwd(), "src", rel), "utf8");

describe("FX Tab Upgrades, Live SVG Graphs, Patch Chip Parity & Easy Edit ADSR", () => {
  it("renders valid flat-matte SVG markup for all FX curve helpers in dark and light themes", () => {
    for (const isLight of [false, true]) {
      expect(renderCompressorCurveSvg({ threshold: -18, ratio: 6, makeup: 4, isLight })).toContain(
        'data-comp-handle="1"',
      );
      expect(
        renderReverbEnvelopeSvg({ mode: "hall", decay: 2.5, preDelayMs: 40, dampingHz: 3200, isLight }),
      ).toContain('data-fx-handle="1"');
      expect(
        renderReverbEnvelopeSvg({ mode: "shimmer", decay: 3.0, shimmerAmount: 0.7, isLight }),
      ).toContain('stroke-dasharray="3 2"');
      expect(renderReverbEnvelopeSvg({ mode: "gated", gateHoldMs: 220, isLight })).toContain(
        'data-fx-handle="1"',
      );
      expect(renderDelayTapsSvg({ mix: 0.4, feedback: 0.55, division: 0.375, isLight })).toContain(
        "<circle",
      );
      expect(renderLfoWaveSvg({ rate: 2.2, depth: 0.7, mode: "autopan", isLight })).toContain(
        'data-fx-handle="1"',
      );
      expect(renderSaturationCurveSvg({ drive: 0.65, warmth: 0.7, isLight })).toContain(
        'data-fx-handle="1"',
      );
      expect(
        renderAdsrCurveSvg({ attack: 0.02, decay: 0.5, sustain: 0.6, release: 0.4, isLight }),
      ).toContain("<circle");
    }
  });

  it("includes Shimmer Reverb card, Pre-Delay/Damping/Release controls, and SVG graph slots in fx-rack-ui.js", () => {
    const fxUi = readSrc("components/fx-rack-ui.js");
    expect(fxUi).toContain('id="dev-shimmer-reverb"');
    expect(fxUi).toContain('data-dev="shimmer-reverb"');
    expect(fxUi).toContain('data-param="shimmer-mix"');
    expect(fxUi).toContain('data-param="shimmer-amount"');
    expect(fxUi).toContain('data-param="shimmer-decay"');
    expect(fxUi).toContain('data-param="reverb-predelay"');
    expect(fxUi).toContain('data-param="reverb-damping"');
    expect(fxUi).toContain('data-param="comp-release"');
    expect(fxUi).toContain('id="fx-comp-curve-svg"');
    expect(fxUi).toContain('id="fx-reverb-curve-svg"');
    expect(fxUi).toContain('id="fx-shimmer-curve-svg"');
    expect(fxUi).toContain('id="fx-delay-curve-svg"');
    expect(fxUi).toContain('id="fx-slapback-curve-svg"');
    expect(fxUi).toContain('id="fx-autopan-curve-svg"');
    expect(fxUi).toContain('id="fx-chorus-curve-svg"');
    expect(fxUi).toContain('id="fx-phaser-curve-svg"');
    expect(fxUi).toContain('id="fx-tremolo-curve-svg"');
    expect(fxUi).toContain('id="fx-tube-curve-svg"');
    expect(fxUi).toContain('id="fx-tape-curve-svg"');
    expect(fxUi).toContain("fx-memory-sep");
    expect(fxUi).toContain("_bindCompressorCurveDrag");
    expect(fxUi).toContain("this._bindAllFxGraphDrags()");
    for (const id of [
      "fx-autopan-curve-svg",
      "fx-chorus-curve-svg",
      "fx-reverb-curve-svg",
      "fx-shimmer-curve-svg",
      "fx-delay-curve-svg",
      "fx-tube-curve-svg",
      "fx-phaser-curve-svg",
      "fx-spring-curve-svg",
      "fx-slapback-curve-svg",
      "fx-gated-curve-svg",
      "fx-tremolo-curve-svg",
      "fx-tape-curve-svg",
    ]) {
      expect(fxUi).toContain(`{ id: "${id}"`);
    }
    const akordCss = readSrc("css/akord-theme.css");
    expect(akordCss).toContain("grid-auto-rows: max-content !important;");
    expect(akordCss).toMatch(
      /\.ableton-device-box\s+\.dev-body\s*\{[\s\S]*?flex:\s*1 1 auto !important;/,
    );
    expect(akordCss).toMatch(
      /\.ableton-device-box\.fx-card-with-graph\s+\.dev-body\s*\{[\s\S]*?flex-direction:\s*column !important;/,
    );
  });

  it("serializes reverb_predelay_ms, reverb_damping, and comp_release_ms to Rust native bridge", () => {
    const bridge = readSrc("audio/rust-native-bridge.js");
    expect(bridge).toContain("reverb_predelay_ms:");
    expect(bridge).toContain("reverb_damping:");
    expect(bridge).toContain("comp_release_ms:");
    const snap = readSrc("audio/fx-rack-snapshot.js");
    expect(snap).toContain('"preDelayMs"');
    expect(snap).toContain('"dampingHz"');
  });

  it("aligns fx-patch-chip to 26px borderless read-only pill with status dot", () => {
    const fxCss = readSrc("css/fx-rack.css");
    const akordCss = readSrc("css/akord-theme.css");
    expect(fxCss).toMatch(/\.fx-patch-chip\s*\{[\s\S]*?height:\s*26px;[\s\S]*?cursor:\s*default;/);
    expect(fxCss).toContain(".fx-patch-chip::before");
    expect(akordCss).toMatch(/\.fx-memory-bar\s+\.fx-patch-chip\s*\{[\s\S]*?height:\s*26px !important;/);
    expect(akordCss).toMatch(/\.rack-tag,[\s\S]*?cursor:\s*default !important;/);
  });

  it("adds DECAY, SUSTAIN, and live ADSR curve to Easy Edit view", () => {
    const triton = readSrc("components/triton-workstation-ui.js");
    expect(triton).toContain('id="easy-decay-slider"');
    expect(triton).toContain('id="easy-sustain-slider"');
    expect(triton).toContain('id="easy-adsr-svg"');
    expect(triton).toContain("renderAdsrCurveSvg");
  });

  it("supports two-finger up/down & left/right FX rack scrolling and aborts/reverts accidental touch knob edits", () => {
    const fxUi = readSrc("components/fx-rack-ui.js");
    expect(fxUi).toContain("this._bindTwoFingerScroll();");
    expect(fxUi).toContain("this._activeKnobAbort?.();");
    expect(fxUi).toContain("this._activeGraphAbort?.();");
    expect(fxUi).toContain("_twoFingerCooldownUntil");

    const listeners = new Map();
    const classes = new Set();
    const scrollBay = {
      dataset: {},
      scrollLeft: 100,
      scrollTop: 200,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
      },
      addEventListener: (type, fn, opts) => {
        listeners.set(type, { fn, opts });
      },
    };
    const knobAbort = vi.fn();
    const graphAbort = vi.fn();
    const fakeUi = {
      container: {
        querySelector: (sel) => (sel === ".devices-scroll-bay" ? scrollBay : null),
      },
      _twoFingerPanning: false,
      _twoFingerCooldownUntil: 0,
      _activeKnobAbort: knobAbort,
      _activeGraphAbort: graphAbort,
      _twoFingerMomentumRaf: 0,
    };

    FxRackUI.prototype._bindTwoFingerScroll.call(fakeUi);
    expect(scrollBay.dataset.twoFingerBound).toBe("1");
    expect(listeners.get("touchstart")?.opts?.capture).toBe(true);
    expect(listeners.get("touchmove")?.opts?.passive).toBe(false);

    // Single-finger touch MUST NOT pan or abort normal 1-finger knob control
    const p1Prevent = vi.fn();
    listeners.get("touchstart").fn({
      changedTouches: [{ identifier: 1, clientX: 50, clientY: 80 }],
      cancelable: true,
      preventDefault: p1Prevent,
    });
    expect(fakeUi._twoFingerPanning).toBe(false);
    expect(knobAbort).not.toHaveBeenCalled();
    expect(p1Prevent).not.toHaveBeenCalled();

    listeners.get("touchmove").fn({
      changedTouches: [{ identifier: 1, clientX: 70, clientY: 100 }],
      cancelable: true,
      preventDefault: p1Prevent,
    });
    expect(scrollBay.scrollLeft).toBe(100);
    expect(scrollBay.scrollTop).toBe(200);

    // Second finger lands -> activates 2-finger pan, aborts & reverts knob/graph drag
    const p2Prevent = vi.fn();
    listeners.get("touchstart").fn({
      changedTouches: [{ identifier: 2, clientX: 150, clientY: 120 }],
      cancelable: true,
      preventDefault: p2Prevent,
    });
    expect(fakeUi._twoFingerPanning).toBe(true);
    expect(classes.has("is-two-finger-panning")).toBe(true);
    expect(knobAbort).toHaveBeenCalledTimes(1);
    expect(graphAbort).toHaveBeenCalledTimes(1);
    expect(p2Prevent).toHaveBeenCalledTimes(1);
    // Initial midpoint: ((70+150)/2, (100+120)/2) = (110, 110)

    // Move both fingers left 30px and up 40px -> scrolls right +30px and down +40px
    const movePrevent = vi.fn();
    listeners.get("touchmove").fn({
      changedTouches: [
        { identifier: 1, clientX: 40, clientY: 60 },
        { identifier: 2, clientX: 120, clientY: 80 },
      ],
      cancelable: true,
      preventDefault: movePrevent,
    });
    expect(scrollBay.scrollLeft).toBe(130);
    expect(scrollBay.scrollTop).toBe(240);
    expect(movePrevent).toHaveBeenCalledTimes(1);

    // Lifting one finger exits pan mode and activates cooldown against stray knob tweaks
    const beforeEnd = Date.now();
    listeners.get("touchend").fn({
      changedTouches: [{ identifier: 2, clientX: 120, clientY: 80 }],
    });
    expect(fakeUi._twoFingerPanning).toBe(false);
    expect(classes.has("is-two-finger-panning")).toBe(false);
    expect(fakeUi._twoFingerCooldownUntil).toBeGreaterThan(beforeEnd);
  });

  it("wires FX undo pill, setlist chart transpose/auto-scroll/share controls, and Akord boot reveal", () => {
    const fxUi = readSrc("components/fx-rack-ui.js");
    expect(fxUi).toContain('id="fx-undo-btn"');
    expect(fxUi).toContain("_pushUndoSnapshot");
    expect(fxUi).toContain("this._undoStack = []");

    const setlistUi = readSrc("components/setlist-drawer.js");
    expect(setlistUi).toContain('id="btn-setlist-tr-down"');
    expect(setlistUi).toContain('id="btn-setlist-tr-up"');
    expect(setlistUi).toContain('id="btn-setlist-autoscroll"');
    expect(setlistUi).toContain('id="btn-setlist-share-chart"');

    const indexHtml = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
    expect(indexHtml).toContain('id="loader-telemetry"');
    expect(indexHtml).toContain("loader-wave-bars");
  });
});

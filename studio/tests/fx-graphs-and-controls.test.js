import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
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
      /\.ableton-device-box\.fx-card-with-graph\s*\{[\s\S]*?overflow:\s*visible !important;/,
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
});

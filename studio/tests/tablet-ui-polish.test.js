import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MediaPlayerEngine } from "../src/audio/media-player-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");
const readSrc = (rel) => fs.readFileSync(path.join(STUDIO_SRC, rel), "utf8");

describe("Tablet UI Polish (Demo Station, FX Rack, Media Player)", () => {
  it("Demo Station removes hardcoded 100vh - 275px height cap and pins headers while scrolling song list only", () => {
    const css = readSrc("css/workstation-demo-theory.css");

    expect(css).not.toContain("calc(100vh - 275px)");
    expect(css).toMatch(
      /\.demo-station-card\s*\{[\s\S]*?flex:\s*1\s+1\s+auto;[\s\S]*?min-height:\s*0;[\s\S]*?height:\s*100%;[\s\S]*?overflow:\s*hidden;/,
    );
    expect(css).toMatch(
      /\.demo-main-view\s*\{[\s\S]*?flex:\s*1\s+1\s+auto;[\s\S]*?min-height:\s*0;[\s\S]*?overflow:\s*hidden;/,
    );
    expect(css).toMatch(/\.demo-station-header\s*\{[\s\S]*?flex-shrink:\s*0;/);
    expect(css).toMatch(/\.demo-toolbar\s*\{[\s\S]*?flex-shrink:\s*0;/);
    expect(css).toMatch(
      /\.demo-song-list\s*\{[\s\S]*?flex:\s*1\s+1\s+auto;[\s\S]*?min-height:\s*0;[\s\S]*?overflow-y:\s*auto;/,
    );
    expect(css).toMatch(
      /\.demo-theory-view\s*\{[\s\S]*?flex:\s*1\s+1\s+auto;[\s\S]*?min-height:\s*0;[\s\S]*?overflow-y:\s*auto;/,
    );
  });

  it("FX Rack uses horizontal strip when vkeyboard is shown, overlay popover for saved history, and ALL/ACTIVE click filter", () => {
    const fxCss = readSrc("css/fx-rack.css");
    const fxUi = readSrc("components/fx-rack-ui.js");

    expect(fxCss).toMatch(
      /#app-root:not\(\.piano-collapsed\)\s+\.devices-scroll-bay\s*\{[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*row;[\s\S]*?overflow-x:\s*auto;/,
    );
    expect(fxCss).toMatch(
      /\.fx-history\[open\]\s+\.fx-history-list\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?z-index:\s*40;/,
    );
    expect(fxCss).toMatch(/html\.sg-android-native\s+\.knob-face\s*\{[\s\S]*?width:\s*34px;/);

    expect(fxUi).toContain('id="fx-filter-all"');
    expect(fxUi).toContain('id="fx-filter-active"');
    expect(fxUi).toContain("fx-device-filtered-out");
    expect(fxUi).not.toContain('btn.addEventListener("touchstart"');
  });

  it("Media Player UI exposes rta/scope/mirror OLED visualizer modes and drives animation via rAF tick", () => {
    const mpUi = readSrc("components/media-player-ui.js");
    const mpCss = readSrc("css/media-player.css");

    expect(mpUi).toContain('const VIZ_MODES = ["rta", "scope", "mirror"]');
    expect(mpUi).toContain("mediaPlayer.setOnTime(() => this._syncTimeReadout())");
    expect(mpUi).toContain("this._drawLiveVisualizer()");
    expect(mpUi).toContain("mediaPlayer.getStereoLevels()");
    expect(mpUi).not.toContain("_drawTransient");

    expect(mpCss).toContain(".media-oled-stage");
    expect(mpCss).toContain(".media-viz-switch");
    expect(mpCss).toContain(".media-meter-peak");
    expect(mpCss).toMatch(/html\.sg-android-native\s+\.media-dropzone\s*\{\s*display:\s*none\s*!important;/);
  });
});

describe("MediaPlayerEngine Passive Analyser & Stereo Levels", () => {
  let prevAudioContext;
  let prevWindow;
  let prevLocalStorage;

  beforeEach(() => {
    prevWindow = globalThis.window;
    prevAudioContext = globalThis.window?.AudioContext;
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
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
      if (prevAudioContext !== undefined) {
        globalThis.window.AudioContext = prevAudioContext;
      }
    }
    globalThis.localStorage = prevLocalStorage;
  });

  it("attaches passive AnalyserNode and ChannelSplitter without connecting analysers to destination", () => {
    const connections = [];
    const destination = { id: "dest" };
    class MockAudioContext {
      constructor() {
        this.destination = destination;
      }
      createMediaElementSource() {
        return { connect: (t) => connections.push(["source", t]) };
      }
      createGain() {
        return { gain: { value: 1 }, connect: (t) => connections.push(["gain", t]) };
      }
      createDynamicsCompressor() {
        return {
          threshold: { value: 0 },
          knee: { value: 0 },
          ratio: { value: 0 },
          attack: { value: 0 },
          release: { value: 0 },
          connect: (t) => connections.push(["compressor", t]),
        };
      }
      createAnalyser() {
        const node = {
          fftSize: 2048,
          frequencyBinCount: 1024,
          smoothingTimeConstant: 0.8,
          minDecibels: -100,
          maxDecibels: -30,
          connect: (t) => connections.push(["analyser", t]),
          getByteFrequencyData(buf) {
            buf.fill(180);
          },
          getByteTimeDomainData(buf) {
            for (let i = 0; i < buf.length; i++) {
              buf[i] = i % 2 === 0 ? 192 : 64;
            }
          },
        };
        return node;
      }
      createChannelSplitter() {
        return {
          connect: (t, ch) => connections.push([`splitter-${ch}`, t]),
        };
      }
    }

    globalThis.window = /** @type {any} */ ({ AudioContext: MockAudioContext });
    const player = new MediaPlayerEngine();
    player.audioEl = /** @type {any} */ ({ volume: 1 });
    player._ensureAudioGraph();

    expect(player.analyser).toBeTruthy();
    expect(player._analyserL).toBeTruthy();
    expect(player._analyserR).toBeTruthy();
    // Analysers must stay purely passive (never connected to destination).
    expect(connections.some(([src, dst]) => src === "analyser" && dst === destination)).toBe(false);

    // Paused returns zeroes / null.
    player.isPlaying = false;
    expect(player.getWaveformData()).toBeNull();
    expect(player.getFrequencyData()).toBeNull();
    expect(player.getStereoLevels()).toEqual({ left: 0, right: 0, peakL: 0, peakR: 0 });

    // Playing reads live buffers and returns bounded [0, 1] stereo levels.
    player.isPlaying = true;
    const freq = player.getFrequencyData();
    const wave = player.getWaveformData();
    const levels = player.getStereoLevels();
    expect(freq && freq[0]).toBe(180);
    expect(wave && wave[0]).toBe(192);
    expect(levels.left).toBeGreaterThan(0);
    expect(levels.left).toBeLessThanOrEqual(1);
    expect(levels.right).toBeGreaterThan(0);
    expect(levels.right).toBeLessThanOrEqual(1);
    expect(levels.peakL).toBeGreaterThan(0);
    expect(levels.peakL).toBeLessThanOrEqual(1);
    expect(levels.peakR).toBeGreaterThan(0);
    expect(levels.peakR).toBeLessThanOrEqual(1);
  });

  it("gracefully falls back for getStereoLevels() when AudioContext is unavailable", () => {
    const player = new MediaPlayerEngine();
    player.volume = 1.0;
    player.isPlaying = false;
    expect(player.getStereoLevels()).toEqual({ left: 0, right: 0, peakL: 0, peakR: 0 });

    player.isPlaying = true;
    const levels = player.getStereoLevels();
    expect(levels.left).toBeGreaterThanOrEqual(0);
    expect(levels.left).toBeLessThanOrEqual(1);
    expect(levels.right).toBeGreaterThanOrEqual(0);
    expect(levels.right).toBeLessThanOrEqual(1);
  });
});

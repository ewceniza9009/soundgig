import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MediaPlayerEngine } from "../src/audio/media-player-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");
const readSrc = (rel) => {
  const fullPath = path.join(STUDIO_SRC, rel);
  const raw = fs.readFileSync(fullPath, "utf8");
  if (!rel.endsWith(".css")) return raw;
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
};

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
    expect(fxCss).toMatch(/html\.sg-android-native\s+\.knob-face\s*\{[\s\S]*?width:\s*40px;/);

    expect(fxUi).toContain('id="fx-filter-all"');
    expect(fxUi).toContain('id="fx-filter-active"');
    expect(fxUi).toContain("fx-device-filtered-out");
    expect(fxUi).not.toContain('btn.addEventListener("touchstart"');
  });

  it("Media Player UI exposes scope/trance OLED visualizer modes with cyberpunk/disco scenes and drives animation via rAF tick", () => {
    const mpUi = readSrc("components/media-player-ui.js");
    const mpCss = readSrc("css/media-player.css");

    expect(mpUi).toContain('const VIZ_MODES = ["scope", "trance"]');
    expect(mpUi).toContain('"cyberdrive"');
    expect(mpUi).toContain('"disco"');
    expect(mpUi).toContain('"neoncity"');
    expect(mpUi).toContain("_drawTranceCyberdrive");
    expect(mpUi).toContain("_drawTranceDisco");
    expect(mpUi).toContain("_drawTranceNeonCity");
    expect(mpUi).toContain("media-pl-header-compact");
    expect(mpUi).toContain("media-pl-search-row");
    expect(mpUi).toContain('id="media-trance-preset"');
    expect(mpUi).toContain('<option value="random"');
    expect(mpUi).toContain("_pickNextRandomTrance");
    expect(mpUi).toContain("mediaPlayer.setOnTime(() => this._syncTimeReadout())");
    expect(mpUi).toContain("this._drawLiveVisualizer()");
    expect(mpUi).toContain("mediaPlayer.getStereoLevels()");
    expect(mpUi).not.toContain("_drawTransient");

    expect(mpCss).toContain(".media-oled-stage");
    expect(mpCss).toContain(".media-viz-switch");
    expect(mpCss).toContain(".media-meter-peak");
    expect(mpCss).toMatch(/html\.sg-android-native\s+\.media-dropzone\s*\{\s*display:\s*none\s*!important;/);
    expect(mpCss).toMatch(
      /input\[type="search"\]\.media-pl-search,[\s\S]*?\.media-pl-search\s*\{[\s\S]*?padding:\s*6px\s+12px\s+6px\s+32px;/,
    );
    expect(mpCss).toMatch(
      /\.media-player-panel\s*\{[\s\S]*?min-height:\s*0;[\s\S]*?overflow:\s*hidden;/,
    );
    expect(mpCss).toMatch(
      /#app-root:not\(\.piano-collapsed\)\s+\.media-oled-stage\s*\{[\s\S]*?min-height:\s*54px;/,
    );
    expect(mpCss).toMatch(
      /#app-root:not\(\.piano-collapsed\)\s+\.media-tbtn-play\s*\{[\s\S]*?height:\s*44px;/,
    );
  });

  it("exposes compact MORE toggle on Virtual Keyboard HUD without removing any controls", () => {
    const kb = readSrc("components/virtual-keyboard.js");
    expect(kb).toContain('id="hud-kb-more-btn"');
    expect(kb).toContain("kb-secondary-unit");
    expect(kb).toContain("soundgig_kb_hud_compact");
    expect(kb).toContain("_syncKbMoreIndicator");
    for (const id of [
      "hud-xy-btn",
      "hud-wheels-btn",
      "hud-scale-root",
      "hud-velocity-select",
      "hud-curve-select",
      "hud-key-width-btn",
      "sustain-latch-btn",
      "master-panic-btn",
    ]) {
      expect(kb).toContain(`id="${id}"`);
    }
  });

  it("wires FabFilter-style draggable EQ curve nodes and live STAGE sync", () => {
    const fxUi = readSrc("components/fx-rack-ui.js");
    expect(fxUi).toContain("_bindEqCurveDrag");
    expect(fxUi).toContain("setPointerCapture");
    expect(fxUi).toContain("flushPendingLiveFxEdit");
    expect(fxUi).toContain("rustBridge.syncFxNow");

    const hud = readSrc("components/gig-hud.js");
    expect(hud).toContain("stage-rig-slot-btn");
    expect(hud).toContain('id="stage-setlist-prev"');
    expect(hud).toContain('id="stage-setlist-next"');
    expect(hud).toContain('id="stage-pad-toggle"');
    expect(hud).toContain('id="stage-duck-toggle"');
    expect(hud).toContain('id="stage-meter-bar-l"');
    expect(hud).toMatch(/syncSoundDisplay\(\)[\s\S]*?this\._syncPerformStageDeck\(\)/);
    expect(hud).toMatch(/syncRegistrationUi\(\)[\s\S]*?this\._syncPerformStageDeck\(\)/);
    expect(hud).toMatch(/syncSetlistMiniTransport\(\)[\s\S]*?this\._syncPerformStageDeck\(\)/);
  });

  it("preserves active patch on STAGE tab switch, balances ballad_master, compacts Triton header, and themes Light Mode groove BPM pills", () => {
    const appSrc = readSrc("app.js");
    expect(appSrc).toContain(
      "multiLayerEngine.toggleCombiMode(true, { preserveActive: true })",
    );

    const sigSrc = readSrc("audio/multilayer/combi-presets-signature.js");
    const bmMatch = sigSrc.match(/ballad_master:\s*\{[\s\S]*?layers:\s*\[([\s\S]*?)\],\s*\},/);
    expect(bmMatch).toBeTruthy();
    const layerBlocks = bmMatch[1].split(/\{\s*id:/).slice(1);
    const enabledGainSum = layerBlocks.reduce((sum, blk) => {
      if (!/enabled:\s*true/.test(blk)) return sum;
      const g = blk.match(/gain:\s*([0-9.]+)/);
      return sum + (g ? Number(g[1]) : 0);
    }, 0);
    expect(enabledGainSum).toBeLessThanOrEqual(1.6);

    const akordCss = readSrc("css/akord-theme.css");
    expect(akordCss).toContain(".triton-top-header");
    expect(akordCss).toContain(".triton-realtime-bay,");
    expect(akordCss).toContain(".triton-lcd-display");
    expect(akordCss).toContain('[data-theme="light"] #groove-station-mount .track-bpm-pill');
  });

  it("FX Rack prevents overlapping cards when vkeyboard is hidden", () => {
    const fxCss = readSrc("css/fx-rack.css");
    const boxRule = fxCss.match(/(?:^|\n)\.ableton-device-box\s*\{[^}]*\}/)?.[0] || "";
    expect(boxRule).not.toContain("contain:");
    expect(boxRule).toContain("box-sizing: border-box");
    expect(fxCss).toMatch(/\.devices-scroll-bay\s*\{[\s\S]*?grid-auto-rows:\s*minmax\(118px,\s*auto\)/);
    expect(fxCss).toMatch(/#app-root\.piano-collapsed\s+\.devices-scroll-bay\s*\{[\s\S]*?display:\s*grid;/);
  });

  it("Chord Pads use hardware LED layout with harmonic voicing labels and no rainbow stripes", () => {
    const chordJs = readSrc("components/chord-pads.js");
    const chordCss = readSrc("css/workstation-responsive-chords.css");

    expect(chordJs).toContain("formatChordVoicing");
    expect(chordJs).toContain("pad-voicing");
    expect(chordJs).toContain("chord-q-${quality}");
    expect(chordCss).toContain(".pad-voicing");
    expect(chordCss).toContain(".chord-pad.chord-q-minor");
    expect(chordCss).not.toContain(".chord-pad:nth-child(4n");
  });

  it("Split Console makes the visual 88-key split divider draggable across keys", () => {
    const splitJs = readSrc("components/split-console-ui.js");
    const tritonCss = readSrc("css/triton.css");

    expect(splitJs).toContain('id="split-visual-map"');
    expect(splitJs).toContain('role="slider"');
    expect(splitJs).toContain("_midiFromClientX");
    expect(splitJs).toContain("multiLayerEngine.setSplitPointMidi");
    expect(tritonCss).toMatch(/\.split-visual-map\s*\{[\s\S]*?touch-action:\s*none;/);
    expect(tritonCss).toContain(".split-visual-map.dragging");
  });

  it("enforces uniform compact header badges, titles, and single-row Split controls across PLAYER, SPLIT, and DEMO", () => {
    const mpCss = readSrc("css/media-player.css");
    const tritonCss = readSrc("css/triton.css");
    const demoCss = readSrc("css/workstation-demo-theory.css");

    expect(mpCss).toMatch(/\.media-header-left\s*\{[^}]*align-items:\s*center/);
    expect(mpCss).toMatch(
      /\.media-header-badge\s*\{[^}]*display:\s*inline-flex;[^}]*height:\s*22px;[^}]*font-size:\s*10px;/,
    );
    expect(mpCss).toMatch(/\.media-station-title\s*\{[^}]*font-size:\s*13px;/);

    expect(tritonCss).toMatch(/\.split-cards-row\s*\{[^}]*align-items:\s*start;/);
    expect(tritonCss).toMatch(/\.split-card-row\s*\{[^}]*flex-wrap:\s*nowrap;/);
    expect(tritonCss).toMatch(/input\[type="range"\]\.split-vol\s*\{[^}]*width:\s*0;/);
    expect(tritonCss).toMatch(/\.split-console-title\s*\{[^}]*font-size:\s*13px;/);
    expect(tritonCss).toMatch(/\.split-card-title\s*\{[^}]*font-size:\s*13px;/);

    expect(demoCss).toMatch(
      /\.demo-station-practice-btn\s*\{[^}]*font-size:\s*11px;[^}]*height:\s*26px;/,
    );
    expect(demoCss).toMatch(
      /\.demo-station-play-btn\s*\{[^}]*height:\s*26px;[^}]*font-size:\s*11px;/,
    );
    expect(demoCss).toMatch(/\.tutor-badge\s*\{[^}]*height:\s*22px;[^}]*font-size:\s*10px;/);

    // Global 8-tab header title/badge scale, Dark Mode slider parity, and Light Mode pill contrast
    const themeCss = readSrc("css/theme.css");
    const groovesCss = readSrc("css/workstation-grooves.css");
    const fxCss = readSrc("css/fx-rack.css");
    const lightCss = readSrc("css/light-app.css");

    expect(themeCss).toMatch(
      /\.combi-main-title,[\s\S]*?\.tutor-song-title\s*\{[^}]*font-size:\s*13px;/,
    );
    expect(themeCss).toMatch(
      /\.combi-pill,[\s\S]*?\.media-header-badge\s*\{[^}]*height:\s*22px;[^}]*font-size:\s*10px;/,
    );
    expect(themeCss).toContain(
      ':root:not([data-theme="light"]) input[type="range"]:not(.sr-only):not(.media-seek)',
    );

    expect(tritonCss).toMatch(/\.combi-pill\s*\{[^}]*height:\s*22px;[^}]*font-size:\s*10px;/);
    expect(tritonCss).toMatch(/\.perform-pad-select\s*\{[^}]*text-overflow:\s*ellipsis;/);
    expect(tritonCss).toMatch(/\.perform-fx-bay select\s*\{[^}]*text-overflow:\s*ellipsis;/);

    expect(groovesCss).toMatch(/\.groove-header-left\s*\{[^}]*align-items:\s*center;/);
    expect(groovesCss).toMatch(
      /\.groove-header-badge\s*\{[^}]*height:\s*22px;[^}]*font-size:\s*10px;/,
    );
    expect(groovesCss).toMatch(/\.groove-station-title\s*\{[^}]*font-size:\s*13px;/);

    expect(fxCss).toMatch(/\.rack-title\s*\{[^}]*font-size:\s*13px;/);
    expect(fxCss).toMatch(/\.rack-tag\s*\{[^}]*height:\s*22px;[^}]*font-size:\s*10px;/);

    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+\.combi-pill\s*\{[^}]*background:\s*#ede9fe\s*!important;[^}]*color:\s*#5b21b6\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+\.station-badge,[\s\S]*?background:\s*#e0f2fe\s*!important;[^}]*color:\s*#075985\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+\.groove-header-badge,[\s\S]*?background:\s*#dcfce7\s*!important;[^}]*color:\s*#166534\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+\.media-header-badge,[\s\S]*?background:\s*#fef3c7\s*!important;[^}]*color:\s*#92400e\s*!important;/,
    );
    expect(lightCss).toContain('[data-theme="light"] .fx-history-btn');
    expect(lightCss).toContain('[data-theme="light"] .setlist-meta-editor');
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+\.rig-bank-pill\.active,[\s\S]*?background:\s*#0369a1\s*!important;[^}]*color:\s*#ffffff\s*!important;/,
    );
  });

  it("wires SETTINGS access from Native Audio & MIDI Cockpit to the detailed MIDI/Settings modal on desktop and Android", () => {
    const cockpitJs = readSrc("components/native-audio-cockpit.js");
    const gigHudJs = readSrc("components/gig-hud.js");
    const popoversCss = readSrc("css/workstation-popovers.css");

    expect(cockpitJs).toContain("setOnOpenDetailedModal(cb)");
    expect(cockpitJs).toContain('id="sg-cp-open-detailed"');

    expect(gigHudJs).toContain("nativeAudioCockpit.setOnOpenDetailedModal(");
    expect(gigHudJs).toContain("openDetailedAudioMidiModal()");
    expect(gigHudJs).toContain('id="hud-latency-native-back"');
    expect(gigHudJs).toContain("pop.style.maxHeight");

    expect(popoversCss).toMatch(
      /\.latency-pop-columns\s*\{[^}]*-webkit-overflow-scrolling:\s*touch;/,
    );
    expect(popoversCss).toMatch(
      /@media\s*\(max-width:\s*720px\)\s*\{\s*\.latency-pop-columns\s*\{\s*grid-template-columns:\s*1fr;/,
    );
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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  batterySaver,
  BATTERY_SAVER_STORAGE_KEY,
} from "../src/utils/battery-saver.js";
import { MediaPlayerEngine } from "../src/audio/media-player-engine.js";

function createFakeRoot() {
  const attrs = new Map();
  const classes = new Set();
  return {
    attrs,
    classes,
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    classList: {
      add(c) {
        classes.add(c);
      },
      remove(c) {
        classes.delete(c);
      },
      contains(c) {
        return classes.has(c);
      },
    },
  };
}

describe("Gig Battery Saver", () => {
  let prevDoc;
  let prevStorage;
  let store;
  let root;

  beforeEach(() => {
    prevDoc = globalThis.document;
    prevStorage = globalThis.localStorage;
    store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
    root = createFakeRoot();
    globalThis.document = { documentElement: root };
    batterySaver._initialized = false;
    batterySaver._enabled = false;
    batterySaver.init();
  });

  afterEach(() => {
    batterySaver.setEnabled(false);
    globalThis.document = prevDoc;
    globalThis.localStorage = prevStorage;
  });

  it("is opt-in by default and persists toggle state + DOM attributes", () => {
    expect(batterySaver.isEnabled()).toBe(false);
    expect(root.getAttribute("data-battery-saver")).toBeNull();
    expect(root.classList.contains("sg-battery-saver")).toBe(false);

    const changes = [];
    const unsub = batterySaver.subscribe((v) => changes.push(v));

    expect(batterySaver.toggle()).toBe(true);
    expect(store.get(BATTERY_SAVER_STORAGE_KEY)).toBe("1");
    expect(root.getAttribute("data-battery-saver")).toBe("true");
    expect(root.classList.contains("sg-battery-saver")).toBe(true);
    expect(changes).toEqual([true]);

    expect(batterySaver.setEnabled(false)).toBe(false);
    expect(store.get(BATTERY_SAVER_STORAGE_KEY)).toBe("0");
    expect(root.getAttribute("data-battery-saver")).toBeNull();
    expect(root.classList.contains("sg-battery-saver")).toBe(false);
    expect(changes).toEqual([true, false]);

    unsub();
  });

  it("restores persisted Battery Saver state on init", () => {
    store.set(BATTERY_SAVER_STORAGE_KEY, "1");
    batterySaver._initialized = false;
    batterySaver._enabled = false;
    expect(batterySaver.init()).toBe(true);
    expect(root.getAttribute("data-battery-saver")).toBe("true");
  });

  it("backs off telemetry, visualizer, and meter intervals while keeping MIDI Learn responsive", () => {
    // Normal mode
    expect(batterySaver.getTelemetryPollMs({ isAndroid: true, isLearning: false })).toBe(250);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: true, isLearning: false, isActive: true })).toBe(250);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: true, isLearning: false, isActive: false })).toBe(1000);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: true, isLearning: true })).toBe(60);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: false, isActive: true })).toBe(33);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: false, isActive: false })).toBe(250);
    expect(batterySaver.getMediaVisualizerIntervalMs()).toBe(16);
    expect(batterySaver.getHudVuIntervalMs()).toBe(500);
    expect(batterySaver.getChannelMeterIntervalMs()).toBe(50);

    // Battery Saver ON
    batterySaver.setEnabled(true);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: true, isLearning: false })).toBe(1000);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: true, isLearning: true })).toBe(60);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: false, isActive: true })).toBe(120);
    expect(batterySaver.getTelemetryPollMs({ isAndroid: false, isActive: false })).toBe(1000);
    expect(batterySaver.getMediaVisualizerIntervalMs()).toBe(125);
    expect(batterySaver.getHudVuIntervalMs()).toBe(2000);
    expect(batterySaver.getChannelMeterIntervalMs()).toBe(200);
  });

  it("suspends idle MediaPlayer AudioContext on pause when Battery Saver is enabled", () => {
    const player = new MediaPlayerEngine();
    const ctx = {
      state: "running",
      suspend: vi.fn(async () => {
        ctx.state = "suspended";
      }),
    };
    player._audioContext = ctx;
    player.audioEl = { pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn() };
    player.isPlaying = true;

    // Normal mode: pause does not force-suspend
    player.pause();
    expect(ctx.suspend).not.toHaveBeenCalled();

    // Battery Saver ON: pause suspends idle context
    batterySaver.setEnabled(true);
    player.isPlaying = true;
    player.pause();
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
  });

  it("exposes sg_trim_cache and sg_media_playback_state on ALLOWED_NATIVE_COMMANDS", async () => {
    const { ALLOWED_NATIVE_COMMANDS } = await import(
      "../src/audio/rust-native-bridge.js"
    );
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_trim_cache")).toBe(true);
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_media_playback_state")).toBe(true);
  });

  it("avoids idle 144Hz GPU loops on MAIN, STAGE, and off-tab Media Player", () => {
    const akord = readFileSync(resolve(process.cwd(), "src/css/akord-theme.css"), "utf8").replace(/\r\n/g, "\n");
    expect(akord).toContain(".lcd-arp-indicator.active");
    expect(akord).not.toMatch(/\.lcd-arp-indicator\s*\{/);

    const hud = readFileSync(resolve(process.cwd(), "src/components/gig-hud.js"), "utf8");
    expect(hud).toContain("this._stageMeterTimer");
    expect(hud).toContain("barL.style.transform = `scaleY(");
    expect(hud).toContain("const isSilent =");

    const playerUi = readFileSync(resolve(process.cwd(), "src/components/media-player-ui.js"), "utf8");
    expect(playerUi).toContain("_scheduleNextTick(");
    expect(playerUi).toContain("if (!canvasVisible)");
  });
});

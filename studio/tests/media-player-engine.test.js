import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MediaPlayerEngine } from "../src/audio/media-player-engine.js";

describe("MediaPlayerEngine", () => {
  let player;

  beforeEach(() => {
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
    player = new MediaPlayerEngine();
  });

  it("extracts track metadata and extension accurately", () => {
    const meta = player._trackMeta({ name: "Live_Backing_Track.FLAC", type: "audio/flac" });
    expect(meta.name).toBe("Live_Backing_Track.FLAC");
    expect(meta.ext).toBe("flac");
    expect(meta.mime).toBe("audio/flac");
  });

  it("reorders and removes playlist entries while maintaining currentIndex", () => {
    player.playlist = [
      { id: "a", name: "Song A.mp3", url: null, source: "blob" },
      { id: "b", name: "Song B.wav", url: null, source: "blob" },
      { id: "c", name: "Song C.flac", url: null, source: "blob" },
    ];
    player.currentIndex = 0;

    player.reorder(0, 2);
    expect(player.playlist.map((t) => t.id)).toEqual(["b", "c", "a"]);
    expect(player.currentIndex).toBe(2);

    player.remove("b");
    expect(player.playlist.map((t) => t.id)).toEqual(["c", "a"]);
    expect(player.currentIndex).toBe(1);
  });

  it("defaults the media deck to a boosted gain and clamps user values", () => {
    expect(player.volume).toBeGreaterThan(1);

    player.setVolume(5);
    expect(player.volume).toBeLessThanOrEqual(2);

    player.setVolume(-1);
    expect(player.volume).toBe(0);

    player.setVolume(1.5);
    expect(player.volume).toBeCloseTo(1.5);
  });

  // Regression: browsing a song (native file picker) or minimizing the window
  // hides the WebView. The media engine's own AudioContext / <audio> element can
  // be suspended while hidden; nothing resumed them on the way back, so the
  // Player tab was silent until the user tapped Play again.
  it("restores a suspended media context and element after hide/show", async () => {
    const listeners = { visibilitychange: [], focus: [], pageshow: [] };
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevAudio = globalThis.Audio;

    class FakeAudio {
      constructor() {
        this.paused = true;
        this.src = "";
      }
      addEventListener() {}
      removeAttribute() {}
      load() {}
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
    }
    globalThis.document = {
      hidden: false,
      addEventListener: (type, fn) => listeners[type].push(fn),
    };
    globalThis.window = {
      addEventListener: (type, fn) => listeners[type].push(fn),
    };
    globalThis.Audio = FakeAudio;

    try {
      player.init();
      expect(listeners.visibilitychange).toHaveLength(1);

      const ctx = { state: "suspended", resume: vi.fn(async () => { ctx.state = "running"; }) };
      player._audioContext = ctx;
      player._wantsPlayback = true;
      player.isPlaying = false; // simulates Android WebView firing <audio> "pause" while hidden
      player.audioEl.paused = true;

      globalThis.document.hidden = true;
      for (const fn of listeners.visibilitychange) fn();
      expect(ctx.resume).not.toHaveBeenCalled();

      globalThis.document.hidden = false;
      for (const fn of listeners.visibilitychange) fn();
      await Promise.resolve();
      expect(ctx.resume).toHaveBeenCalledTimes(1);
      expect(player.audioEl.paused).toBe(false);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.Audio = prevAudio;
    }
  });

  it("does not auto-resume playback after restore when the user paused", async () => {
    const listeners = { visibilitychange: [], focus: [], pageshow: [] };
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevAudio = globalThis.Audio;

    class FakeAudio {
      constructor() {
        this.paused = true;
      }
      addEventListener() {}
      removeAttribute() {}
      load() {}
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
    }
    globalThis.document = {
      hidden: false,
      addEventListener: (type, fn) => listeners[type].push(fn),
    };
    globalThis.window = {
      addEventListener: (type, fn) => listeners[type].push(fn),
    };
    globalThis.Audio = FakeAudio;

    try {
      player.init();
      const ctx = { state: "suspended", resume: vi.fn(async () => { ctx.state = "running"; }) };
      player._audioContext = ctx;
      player._wantsPlayback = false;
      player.isPlaying = false;
      player.audioEl.paused = true;
      const play = vi.spyOn(player.audioEl, "play");

      globalThis.document.hidden = false;
      for (const fn of listeners.visibilitychange) fn();
      for (const fn of listeners.focus) fn();
      await Promise.resolve();
      expect(ctx.resume).not.toHaveBeenCalled();
      expect(play).not.toHaveBeenCalled();
      expect(player.audioEl.paused).toBe(true);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.Audio = prevAudio;
    }
  });

  it("includes all 5 live stage Player tab upgrades and cue marker persistence", () => {
    const uiSrc = readFileSync(resolve(process.cwd(), "src/components/media-player-ui.js"), "utf8");
    expect(uiSrc).toContain('id="btn-media-skip-back"');
    expect(uiSrc).toContain('id="btn-media-skip-fwd"');
    expect(uiSrc).toContain('id="btn-media-ab-a"');
    expect(uiSrc).toContain('id="btn-media-ab-b"');
    expect(uiSrc).toContain('id="btn-media-ab-clear"');
    expect(uiSrc).toContain('id="btn-media-duck"');
    expect(uiSrc).toContain('id="btn-media-fadeout"');
    expect(uiSrc).toContain('id="btn-media-add-cue"');
    expect(uiSrc).toContain('id="btn-media-link-setlist"');
    expect(uiSrc).toContain("soundgig_media_cues_v1");
    expect(uiSrc).toContain('id="btn-media-stop-end"');
    expect(uiSrc).toContain('id="media-seek-ab-range"');
    expect(uiSrc).toContain('id="media-seek-cue-pins"');
  });

  it("persists stopAtEnd, loopMode, and rate in soundgig_media_prefs_v1 and stops instead of advancing", () => {
    player.playlist = [
      { id: "a", name: "Song A.mp3", url: null, source: "blob" },
      { id: "b", name: "Song B.wav", url: null, source: "blob" },
    ];
    player.currentIndex = 0;
    player.isPlaying = true;
    player._wantsPlayback = true;
    player.audioEl = { pause: vi.fn(), currentTime: 42, loop: false, playbackRate: 1 };

    player.setStopAtEnd(true);
    player.setLoop("all");
    player.setRate(1.25);

    const reloaded = new MediaPlayerEngine();
    expect(reloaded.stopAtEnd).toBe(true);
    expect(reloaded.loopMode).toBe("all");
    expect(reloaded.rate).toBe(1.25);

    const nextSpy = vi.spyOn(player, "next");
    player._handleEnded();
    expect(nextSpy).not.toHaveBeenCalled();
    expect(player.isPlaying).toBe(false);
    expect(player.audioEl.pause).toHaveBeenCalledTimes(1);
    expect(player.audioEl.currentTime).toBe(0);
  });
});

import { describe, it, expect, beforeEach } from "vitest";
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
});

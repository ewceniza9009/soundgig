import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SetlistStore,
  normalizeSetlistSong,
} from "../src/storage/setlist-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

describe("Song Mode v2", () => {
  it("normalizes legacy songs with safe backward-compatible v2 defaults", () => {
    const legacy = normalizeSetlistSong({
      id: "song_legacy",
      title: "Amazing Grace",
      key: "G",
      bank: "A",
      slot: 2,
      bpm: 72,
      transpose: 0,
      notes: "[Verse]\nG  C  G",
    });
    expect(legacy).toMatchObject({
      id: "song_legacy",
      title: "Amazing Grace",
      fxPreset: "",
      fxSnapshot: null,
      splitPresetId: "",
      clickEnabled: false,
    });
  });

  it("round-trips fxPreset, fxSnapshot, splitPresetId, and clickEnabled in SetlistStore", () => {
    const storage = memoryStorage();
    const store = new SetlistStore(storage);
    const snap = {
      schema: 1,
      presetTrim: 1.0,
      effects: { reverb: { enabled: true, params: { mix: 0.42 } } },
    };
    const added = store.addSong({
      title: "Oceans",
      key: "D",
      bpm: 66,
      fxPreset: "worship_shimmer",
      fxSnapshot: snap,
      splitPresetId: "factory:bass_piano",
      clickEnabled: true,
    });
    expect(added).toBeTruthy();

    const reloaded = new SetlistStore(storage);
    expect(reloaded.songs[0]).toMatchObject({
      title: "Oceans",
      fxPreset: "worship_shimmer",
      fxSnapshot: snap,
      splitPresetId: "factory:bass_piano",
      clickEnabled: true,
    });
  });

  it("drops oversized or non-object fxSnapshot payloads safely", () => {
    const huge = normalizeSetlistSong({
      title: "Too Big",
      fxSnapshot: { blob: "x".repeat(20_000) },
    });
    expect(huge?.fxSnapshot).toBeNull();

    const arr = normalizeSetlistSong({
      title: "Bad Type",
      fxSnapshot: [1, 2, 3],
    });
    expect(arr?.fxSnapshot).toBeNull();
  });

  it("wires atomic recall and auto-scroll active lyric-line highlighting in setlist-drawer.js", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../src/components/setlist-drawer.js"),
      "utf8",
    );
    expect(src).toContain("song.splitPresetId");
    expect(src).toContain("song.fxSnapshot || song.fxPreset");
    expect(src).toContain("cancelPendingLiveFxEdit()");
    expect(src).toContain("applyFxSnapshot(audioCore.fxRack, song.fxSnapshot)");
    expect(src).toContain("_manualLinePinUntil");
    expect(src).toContain("setlist-edit-fx-preset");
    expect(src).toContain("setlist-edit-split-preset");
    expect(src).toContain("setlist-edit-click");
  });
});

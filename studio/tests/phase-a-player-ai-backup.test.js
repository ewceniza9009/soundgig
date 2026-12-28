import { describe, it, expect, beforeEach } from "vitest";
import { inferTrackGroup } from "../src/audio/media-player-engine.js";
import {
  clearGeminiApiKey,
  generateChordChart,
  generateOfflineChordChart,
  getGeminiApiKey,
  getKeyChordChips,
  setGeminiApiKey,
} from "../src/utils/ai-chord-chart.js";
import {
  FULL_GIG_BACKUP_SCHEMA,
  exportFullGigBackup,
  importFullGigBackup,
} from "../src/storage/full-gig-backup.js";

describe("Phase A: Playlist Folders, AI/Offline Chord Charts & Full Gig Backup", () => {
  beforeEach(() => {
    if (typeof globalThis.localStorage === "undefined") {
      const store = new Map();
      globalThis.localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear(),
      };
    }
    clearGeminiApiKey();
  });

  it("infers backing vs songs folder from filenames and explicit preference", () => {
    expect(inferTrackGroup("Versace_On_The_Floor_Backing_Track.mp3")).toBe("backing");
    expect(inferTrackGroup("Worship_Click_Track.wav")).toBe("backing");
    expect(inferTrackGroup("Bruno Mars - Versace on the Floor.mp3")).toBe("songs");
    expect(inferTrackGroup("Any Song.mp3", "backing")).toBe("backing");
  });

  it("generates transposed diatonic chord chips and offline chord charts", async () => {
    const chipsD = getKeyChordChips("D");
    expect(chipsD.map((c) => c.chord)).toEqual(["D", "Em", "F#m", "G", "A", "Bm"]);

    const chart = generateOfflineChordChart({
      title: "Versace on the Floor",
      key: "D",
      style: "R&B",
    });
    expect(chart).toContain("Versace on the Floor");
    expect(chart).toContain("[Chorus]");
    expect(chart).toContain("Dmaj7");

    // Without API key, generateChordChart falls back cleanly to offline generator
    const res = await generateChordChart({
      title: "Versace on the Floor",
      key: "D",
      prompt: "R&B ballad",
    });
    expect(res.source).toBe("offline");
    expect(res.text).toContain("[Verse 1]");

    setGeminiApiKey("AIzaTestKey123");
    expect(getGeminiApiKey()).toBe("AIzaTestKey123");
    clearGeminiApiKey();
    expect(getGeminiApiKey()).toBe("");
  });

  it("exports and imports a validated full gig backup bundle", () => {
    const map = new Map();
    const fakeStorage = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
    };
    fakeStorage.setItem("soundgig_setlist_v2", JSON.stringify([{ id: "s1", title: "Song 1" }]));
    fakeStorage.setItem("soundgig_registrations", JSON.stringify({ A: [] }));
    fakeStorage.setItem("soundgig_patch_fx_memories_v1", JSON.stringify({ v: 2 }));

    const bundle = exportFullGigBackup(fakeStorage);
    expect(bundle.schema).toBe(FULL_GIG_BACKUP_SCHEMA);
    expect(bundle.keyCount).toBe(3);

    map.clear();
    const restored = importFullGigBackup(JSON.stringify(bundle), fakeStorage);
    expect(restored.ok).toBe(true);
    expect(restored.restoredCount).toBe(3);
    expect(fakeStorage.getItem("soundgig_setlist_v2")).toContain("Song 1");
    expect(fakeStorage.getItem("soundgig_registrations")).toContain("A");
    expect(fakeStorage.getItem("soundgig_patch_fx_memories_v1")).toContain("2");

    const bad = importFullGigBackup("{not json", fakeStorage);
    expect(bad.ok).toBe(false);
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inferTrackGroup } from "../src/audio/media-player-engine.js";
import {
  clearGeminiApiKey,
  extractSongQuery,
  generateChordChart,
  generateOfflineChordChart,
  getGeminiApiKey,
  getKeyChordChips,
  normalizeStageChartFormat,
  setGeminiApiKey,
} from "../src/utils/ai-chord-chart.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
import {
  FULL_GIG_BACKUP_SCHEMA,
  exportFullGigBackup,
  importFullGigBackup,
} from "../src/storage/full-gig-backup.js";
import { transposeChartText } from "../src/storage/setlist-store.js";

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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts real song/artist query from prompt and ignores generic placeholder titles", () => {
    expect(extractSongQuery("Song 1", "lyrics and chords by simply red - stars")).toBe("simply red - stars");
    expect(extractSongQuery("Untitled Song", "piano chords for goodness of god")).toBe("goodness of god");
    expect(extractSongQuery("Versace on the Floor", "R&B chords")).toBe("Versace on the Floor");
    expect(extractSongQuery("Stars - Simply Red", "lyrics, chords and cues")).toBe("Stars - Simply Red");
  });

  it("auto-fetches verified lyrics from LRCLIB and passes them verbatim to Gemini", async () => {
    setGeminiApiKey("AIzaTestKey123");
    const calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
        if (String(url).includes("lrclib.net/api/search")) {
          return {
            ok: true,
            json: async () => [
              {
                trackName: "Stars",
                artistName: "Simply Red",
                plainLyrics: "Anyone who ever held you\nWould tell you the way that I'm feeling",
              },
            ],
          };
        }
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: "[Verse 1]\nAm7         D7\nAnyone who ever held you",
                    },
                  ],
                },
              },
            ],
          }),
        };
      }),
    );

    const res = await generateChordChart({
      title: "Song 1",
      key: "Am",
      prompt: "lyrics and chords by simply red - stars",
    });

    expect(res.source).toBe("gemini");
    expect(res.note).toContain("verified lyrics (Simply Red - Stars)");
    expect(calls[0].url).toContain("lrclib.net/api/search?q=simply%20red%20stars");
    const sentPrompt = calls[1].body.contents[0].parts[0].text;
    expect(sentPrompt).toContain("Anyone who ever held you");
    expect(sentPrompt).toContain("Would tell you the way that I'm feeling");
    vi.unstubAllGlobals();
  });

  it("rejects hallucinated lyrics from Gemini and preserves exact LRCLIB lyrics", async () => {
    setGeminiApiKey("AIzaTestKey123");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("lrclib.net/api/search")) {
          return {
            ok: true,
            json: async () => [
              {
                trackName: "Stars",
                artistName: "Simply Red",
                plainLyrics: "Anyone who ever held you\nWould tell you the way I'm feeling\nAnyone who ever wanted you",
              },
            ],
          };
        }
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: "[Verse 1]\nGmaj7\nIf I could fly to heaven I'd bring you back tonight",
                    },
                  ],
                },
              },
            ],
          }),
        };
      }),
    );

    const res = await generateChordChart({
      title: "Song 1",
      key: "G",
      prompt: "lyrics and chords by simply red - stars",
    });

    expect(res.source).toBe("gemini");
    expect(res.text).toContain("Anyone who ever held you");
    expect(res.text).not.toContain("If I could fly to heaven");
    expect(res.note).toContain("exact lyrics were preserved");
    vi.unstubAllGlobals();
  });

  it("allows https://lrclib.net in Studio CSP, Tauri CSP, and Android WebView allow-list", () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, "studio/index.html"), "utf8");
    const tauri = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "crates/soundgig-tauri/tauri.conf.json"), "utf8"));
    const kt = fs.readFileSync(
      path.join(REPO_ROOT, "android/app/src/main/java/com/soundgig/app/MainActivity.kt"),
      "utf8",
    );
    expect(html).toContain("https://lrclib.net");
    expect(tauri.app.security.csp["connect-src"]).toContain("https://lrclib.net");
    expect(kt).toContain("isAllowedLyricsUrl");
    expect(kt).toContain("https://lrclib.net/api/");
  });

  it("normalizes AI output to Bruno Mars stage chord chart format (section pills & callout bars)", () => {
    const raw = [
      "Sound Palette: Warm electric piano (Rhodes), smooth synth pads",
      "Tempo: approx. 95 BPM",
      "(Intro - Soft EP Rhodes & Synth Pad)",
      "Gmaj7 | Cmaj7 | Gmaj7 | Cmaj7",
      "(Groove establishes)",
      '(Verse 1 - Vocal cue: "Anyone who ever held you...")',
      "Am7 | D7",
      "**Chorus**",
      "Gmaj7 | Cmaj7",
    ].join("\n");

    const formatted = normalizeStageChartFormat(raw);
    expect(formatted).toContain("Patch: Warm electric piano (Rhodes), smooth synth pads");
    expect(formatted).toContain("Cue: Tempo: approx. 95 BPM");
    expect(formatted).toContain("[INTRO]");
    expect(formatted).toContain("Cue: Soft EP Rhodes & Synth Pad");
    expect(formatted).toContain("Cue: Groove establishes");
    expect(formatted).toContain("[VERSE 1]");
    expect(formatted).toContain('Cue: "Anyone who ever held you..."');
    expect(formatted).toContain("[CHORUS]");
  });

  it("transposes chord lines and slash chords without altering headers, cues, or lyrics", () => {
    const chart = [
      "[VERSE 1]",
      "Patch: Warm EP + Pad",
      "Cue: Bring strings up on chorus",
      "Gmaj7 | Cmaj7 | D/F#",
      "Dmaj7 | Em7 | F#m7 | Gmaj7 (2x, soft EP swells)",
      "A million stars shine bright tonight",
      "I wanna hold you close",
    ].join("\n");

    const up2 = transposeChartText(chart, 2);
    expect(up2).toContain("[VERSE 1]");
    expect(up2).toContain("Patch: Warm EP + Pad");
    expect(up2).toContain("Cue: Bring strings up on chorus");
    expect(up2).toContain("Amaj7 | Dmaj7 | E/G#");
    expect(up2).toContain("Emaj7 | F#m7 | G#m7 | Amaj7 (2x, soft EP swells)");
    expect(up2).toContain("A million stars shine bright tonight");
    expect(up2).toContain("I wanna hold you close");

    const down1 = transposeChartText("Bb | Eb/G | Cm7", -1);
    expect(down1).toBe("A | D/F# | Bm7");
  });
});

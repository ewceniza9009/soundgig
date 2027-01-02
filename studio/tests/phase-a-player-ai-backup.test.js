import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inferTrackGroup } from "../src/audio/media-player-engine.js";
import {
  NVIDIA_MODELS,
  clearGeminiApiKey,
  clearNvidiaApiKey,
  extractChartMetadata,
  extractSongQuery,
  generateChordChart,
  generateOfflineChordChart,
  getGeminiApiKey,
  getKeyChordChips,
  getNvidiaModel,
  hasConfiguredAiKey,
  normalizeStageChartFormat,
  preservesVerifiedLyrics,
  setAiProvider,
  setGeminiApiKey,
  setNvidiaApiKey,
  setNvidiaModel,
  testAiConnection,
} from "../src/utils/ai-chord-chart.js";
import { rustBridge } from "../src/audio/rust-native-bridge.js";
import { downloadBlob } from "../src/utils/download-blob.js";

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
    clearNvidiaApiKey();
    setAiProvider("gemini");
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

  it("sends x-goog-api-key header with no-referrer and parses JSON 403 error message with guidance", async () => {
    setGeminiApiKey("AIzaTestKey123");
    const calls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        calls.push({ url: String(url), init });
        if (String(url).includes("lrclib.net/api/search")) {
          return { ok: true, json: async () => [] };
        }
        return {
          ok: false,
          status: 403,
          text: async () =>
            JSON.stringify({
              error: {
                code: 403,
                message: "Unrestricted standard API keys are rejected.",
                status: "PERMISSION_DENIED",
              },
            }),
        };
      }),
    );

    const res = await generateChordChart({
      title: "Test Song",
      key: "G",
      prompt: "chords",
    });

    const geminiCalls = calls.filter((c) => c.url.includes("generativelanguage.googleapis.com"));
    expect(geminiCalls.length).toBe(1);
    expect(geminiCalls[0].url).not.toContain("?key=");
    expect(geminiCalls[0].init?.referrerPolicy).toBe("no-referrer");
    expect(geminiCalls[0].init?.headers?.["x-goog-api-key"]).toBe("AIzaTestKey123");
    expect(res.source).toBe("offline");
    expect(res.note).toContain("HTTP 403: Unrestricted standard API keys are rejected.");
    expect(res.note).toContain("aistudio.google.com/api-keys");
    vi.unstubAllGlobals();
  });

  it("falls back through gemini-3.5-flash-lite and gemini-2.5-flash on model-level 404/403", async () => {
    setGeminiApiKey("AIzaTestKey123");
    const hitModels = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        const u = String(url);
        if (u.includes("lrclib.net/api/search")) {
          return { ok: true, json: async () => [] };
        }
        const m = u.match(/models\/([^:]+):generateContent/);
        const model = m ? m[1] : "";
        hitModels.push(model);
        if (model === "gemini-3.8-flash") {
          return {
            ok: false,
            status: 404,
            text: async () => JSON.stringify({ error: { message: "Model not found" } }),
          };
        }
        if (model === "gemini-3.5-flash-lite") {
          return {
            ok: false,
            status: 403,
            text: async () => JSON.stringify({ error: { message: "Caller does not have access to this model" } }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [{ text: "[INTRO]\n| Gmaj7 | Cmaj7 |" }],
                },
              },
            ],
          }),
        };
      }),
    );

    const res = await generateChordChart({
      title: "Test Song",
      key: "G",
      prompt: "chords",
    });

    expect(hitModels).toEqual([
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-2.5-flash",
    ]);
    expect(res.source).toBe("gemini");
    expect(res.note).toContain("gemini-2.5-flash");
    vi.unstubAllGlobals();
  });

  it("routes NVIDIA NIM through native bridge proxy, strips <think> blocks, deduplicates artist title, and falls back", async () => {
    expect(NVIDIA_MODELS.map((m) => m.id)).toContain("google/gemma-3-12b-it");
    expect(getNvidiaModel()).toBe("google/gemma-3-12b-it");
    setAiProvider("nvidia");
    setNvidiaModel("nvidia/nemotron-3.5-lightning-30b-a3b");
    setNvidiaApiKey("nvapi-test-123");
    expect(hasConfiguredAiKey()).toBe(true);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("lrclib.net/api/search")) {
          return {
            ok: true,
            json: async () => [
              {
                artistName: "Bruno Mars",
                trackName: "Bruno Mars - Versace on the Floor",
                plainLyrics: "Let's take our time tonight girl",
              },
            ],
          };
        }
        throw new Error("Should not call fetch for NVIDIA when rustBridge.enabled is true");
      }),
    );

    const origEnabled = rustBridge.enabled;
    const hitModels = [];
    rustBridge.enabled = true;
    const proxySpy = vi.spyOn(rustBridge, "aiChatCompletion").mockImplementation(async ({ model, apiKey }) => {
      expect(apiKey).toBe("nvapi-test-123");
      hitModels.push(model);
      if (model === "nvidia/nemotron-3.5-lightning-30b-a3b") {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            choices: [{ message: { content: "<think>still thinking without closing tag" } }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          choices: [
            {
              message: {
                content: "<think>planning chords</think>\n[INTRO]\n| Dmaj7 | Em7 |\nLet's take our time tonight girl",
              },
            },
          ],
        }),
      };
    });

    try {
      const res = await generateChordChart({
        title: "Versace - Bruno Mars",
        key: "D",
        prompt: "chords",
      });
      expect(hitModels).toEqual([
        "nvidia/nemotron-3.5-lightning-30b-a3b",
        "google/gemma-3-12b-it",
      ]);
      expect(res.source).toBe("nvidia");
      expect(res.text).toContain("[INTRO]");
      expect(res.text).not.toContain("<think>");
      expect(res.note).toContain("NVIDIA NIM (google/gemma-3-12b-it)");
      expect(res.note).toContain("verified lyrics (Bruno Mars - Versace on the Floor)");
      expect(res.note).not.toContain("Bruno Mars - Bruno Mars");
    } finally {
      proxySpy.mockRestore();
      rustBridge.enabled = origEnabled;
      vi.unstubAllGlobals();
    }
  });

  it("falls back across providers when preferred NVIDIA fails and Gemini key is saved, and supports testAiConnection()", async () => {
    setAiProvider("nvidia");
    setNvidiaModel("google/gemma-3-12b-it");
    setNvidiaApiKey("nvapi-bad");
    setGeminiApiKey("AQ-valid-gemini");

    const origEnabled = rustBridge.enabled;
    rustBridge.enabled = true;
    const proxySpy = vi.spyOn(rustBridge, "aiChatCompletion").mockImplementation(async ({ provider }) => {
      if (provider === "nvidia") {
        return {
          ok: true,
          status: 401,
          body: JSON.stringify({ detail: "Invalid API key" }),
        };
      }
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          candidates: [
            { content: { parts: [{ text: "[INTRO]\n| Gmaj7 | Cmaj7 |" }] } },
          ],
        }),
      };
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("lrclib.net/api/search")) {
          return { ok: true, json: async () => [] };
        }
        return {
          ok: true,
          json: async () => ({
            candidates: [
              { content: { parts: [{ text: "[INTRO]\n| Gmaj7 | Cmaj7 |" }] } },
            ],
          }),
        };
      }),
    );

    try {
      const check = await testAiConnection("nvidia");
      expect(check.ok).toBe(false);
      expect(check.message).toContain("Invalid API key");

      const res = await generateChordChart({
        title: "Test Song",
        key: "G",
        prompt: "chords",
      });
      expect(res.source).toBe("gemini");
      expect(res.text).toContain("[INTRO]");
    } finally {
      proxySpy.mockRestore();
      rustBridge.enabled = origEnabled;
      vi.unstubAllGlobals();
    }
  });

  it("strips pasted quotes/whitespace from Gemini keys and routes Gemini through native bridge proxy when enabled", async () => {
    setGeminiApiKey(' "AIzaQuoted123" ');
    expect(getGeminiApiKey()).toBe("AIzaQuoted123");
    setAiProvider("gemini");

    const origEnabled = rustBridge.enabled;
    rustBridge.enabled = true;
    const proxySpy = vi.spyOn(rustBridge, "aiChatCompletion").mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({
        candidates: [
          { content: { parts: [{ text: "OK" }] } },
        ],
      }),
    });

    try {
      const check = await testAiConnection("gemini");
      expect(check.ok).toBe(true);
      expect(proxySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "gemini",
          apiKey: "AIzaQuoted123",
        }),
      );
    } finally {
      proxySpy.mockRestore();
      rustBridge.enabled = origEnabled;
    }
  });

  it("parses NVIDIA array content parts, recovers chart from reasoning_content, strips Bearer prefix, and uses maxTokens 4096", async () => {
    expect(NVIDIA_MODELS.map((m) => m.id)).toContain("minimaxai/minimax-m3.1-flash");
    setAiProvider("nvidia");
    setNvidiaModel("google/gemma-3-12b-it");
    setNvidiaApiKey(' "Bearer nvapi-clean-456" ');

    const origEnabled = rustBridge.enabled;
    rustBridge.enabled = true;
    const calls = [];
    const proxySpy = vi.spyOn(rustBridge, "aiChatCompletion").mockImplementation(async (args) => {
      calls.push(args);
      if (calls.length === 1) {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: [
                    { type: "text", text: "[INTRO]\n" },
                    { type: "text", text: "| C | G | Am | F |" },
                  ],
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: {
                content: null,
                reasoning_content:
                  "Thinking about the chords for this ballad.\n\n[INTRO]\n| Dmaj7 | Em7 | F#m7 | Gmaj7 |\n[VERSE 1]\n| Dmaj7 | Em7 |",
              },
            },
          ],
        }),
      };
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("lrclib.net/api/search")) {
          return { ok: true, json: async () => [] };
        }
        throw new Error("Should use native proxy");
      }),
    );

    try {
      const first = await generateChordChart({ title: "Array Test", key: "C", prompt: "chords" });
      expect(first.source).toBe("nvidia");
      expect(first.text).toContain("| C | G | Am | F |");
      expect(calls[0].apiKey).toBe("nvapi-clean-456");
      expect(calls[0].maxTokens).toBe(4096);
      expect(calls[0].temperature).toBe(0.2);

      const second = await generateChordChart({ title: "Reasoning Recovery", key: "D", prompt: "chords" });
      expect(second.source).toBe("nvidia");
      expect(second.text).toContain("[INTRO]");
      expect(second.text).toContain("| Dmaj7 | Em7 | F#m7 | Gmaj7 |");
      expect(second.text).not.toContain("Thinking about");
    } finally {
      proxySpy.mockRestore();
      rustBridge.enabled = origEnabled;
      vi.unstubAllGlobals();
    }
  });

  it("reports diagnostic empty_response with per-model errors and falls back in testAiConnection for NVIDIA", async () => {
    setAiProvider("nvidia");
    setNvidiaModel("qwen/qwen4-35b-a3b");
    setNvidiaApiKey("nvapi-diag-789");

    const origEnabled = rustBridge.enabled;
    rustBridge.enabled = true;
    const probeCalls = [];
    const proxySpy = vi.spyOn(rustBridge, "aiChatCompletion").mockImplementation(async (args) => {
      probeCalls.push({ model: args.model, maxTokens: args.maxTokens });
      if (args.model === "qwen/qwen4-35b-a3b") {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            choices: [
              {
                finish_reason: "length",
                message: {
                  content: null,
                  reasoning_content: "Let me analyze the prompt carefully without writing a chart.",
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        body: JSON.stringify({
          choices: [{ message: { content: "OK" } }],
        }),
      };
    });

    try {
      const check = await testAiConnection("nvidia");
      expect(check.ok).toBe(true);
      expect(check.model).toBe("google/gemma-3-12b-it");
      expect(check.message).toContain("google/gemma-3-12b-it");
      expect(probeCalls[0]).toEqual({ model: "qwen/qwen4-35b-a3b", maxTokens: 256 });
      expect(probeCalls[1]).toEqual({ model: "google/gemma-3-12b-it", maxTokens: 256 });
    } finally {
      proxySpy.mockRestore();
      rustBridge.enabled = origEnabled;
    }

    // All models failing preserves earlier candidate errors + diagnostic suffix
    const failSpy = vi.spyOn(rustBridge, "aiChatCompletion").mockImplementation(async ({ model }) => {
      if (model === "qwen/qwen4-35b-a3b") {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            choices: [
              {
                finish_reason: "length",
                message: {
                  content: null,
                  reasoning_content: "Just thinking, no chart yet.",
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 404,
        body: JSON.stringify({ detail: "Model unavailable" }),
      };
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("lrclib.net/api/search")) {
          return { ok: true, json: async () => [] };
        }
        throw new Error("Should use native proxy");
      }),
    );
    rustBridge.enabled = true;
    try {
      const res = await generateChordChart({ title: "Fail Diag", key: "C", prompt: "chords" });
      expect(res.source).toBe("offline");
      expect(res.note).toContain("qwen/qwen4-35b-a3b: empty_response (finish=length, reasoning_only)");
      expect(res.note).toContain("google/gemma-3-12b-it: HTTP 404: Model unavailable");
    } finally {
      failSpy.mockRestore();
      rustBridge.enabled = origEnabled;
      vi.unstubAllGlobals();
    }
  });

  it("requests per-section live cues, original key when blank, 4096 tokens with lyrics, and tolerates inline chord brackets", async () => {
    expect(
      preservesVerifiedLyrics(
        "[VERSE 1]\n[D]Anyone who ever [G]held you\nWould tell you the [A]way that I'm feeling",
        "Anyone who ever held you\nWould tell you the way that I'm feeling",
      ),
    ).toBe(true);

    setAiProvider("gemini");
    setGeminiApiKey("AIzaCueTest123");
    const sent = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url).includes("lrclib.net/api/search")) {
          return {
            ok: true,
            json: async () => [
              {
                artistName: "Bruno Mars",
                trackName: "Versace on the Floor",
                plainLyrics: "Let's take our time tonight girl\nAbove us all the stars are watchin",
              },
            ],
          };
        }
        sent.push(JSON.parse(String(init?.body || "{}")));
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: "[INTRO]\nCue: Warm Rhodes swell\n| Dmaj7 | Em7 |\n[VERSE 1]\nCue: Soft groove entry\nLet's take our time tonight girl\nAbove us all the stars are watchin",
                    },
                  ],
                },
              },
            ],
          }),
        };
      }),
    );

    try {
      const res = await generateChordChart({
        title: "Versace on the Floor",
        key: "",
        prompt: "chords lyrics and cues",
      });
      expect(res.source).toBe("gemini");
      expect(sent[0]?.generationConfig?.maxOutputTokens).toBe(4096);
      const promptText = sent[0]?.contents?.[0]?.parts?.[0]?.text || "";
      expect(promptText).toContain("Original recorded key");
      expect(promptText).toContain("REQUIRED PER-SECTION CUES");
      for (const sec of ["[INTRO]", "[VERSE 1]", "[PRE-CHORUS]", "[CHORUS]", "[BRIDGE]", "[OUTRO]"]) {
        expect(promptText).toContain(sec);
      }
      expect(promptText).toContain("NEVER output only a single tempo cue at the top");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("provides draggable resizable Setlist side pane with 2-line readable song rows", () => {
    const drawer = fs.readFileSync(
      path.join(REPO_ROOT, "studio/src/components/setlist-drawer.js"),
      "utf8",
    );
    const css = fs.readFileSync(
      path.join(REPO_ROOT, "studio/src/css/workstation-popovers.css"),
      "utf8",
    );
    expect(drawer).toContain('id="setlist-pane-resizer"');
    expect(drawer).toContain("soundgig_setlist_side_width");
    expect(drawer).toContain("--setlist-side-w");
    expect(drawer).toContain("setlist-song-content");
    expect(drawer).toContain("setlist-song-meta-row");
    expect(drawer).toContain("key: active.key || \"\"");
    expect(css).toContain(".setlist-pane-resizer");
    expect(css).toContain("var(--setlist-side-w, 256px) 10px minmax(0, 1fr)");
    expect(css).toContain("var(--setlist-side-w, 224px) 10px minmax(0, 1fr)");
  });

  it("extracts key/BPM metadata from AI charts and wires SAVE KEY + printable gig sheet", () => {
    expect(extractChartMetadata("Note: Key: Eb · 87 BPM · R&B")).toEqual({
      key: "Eb",
      bpm: 87,
    });
    expect(extractChartMetadata("Note: Tempo 120 bpm, F#m feel")).toEqual({
      key: null,
      bpm: 120,
    });
    expect(extractChartMetadata("No metadata here 999 BPM")).toEqual({
      key: null,
      bpm: null,
    });

    const drawer = fs.readFileSync(
      path.join(REPO_ROOT, "studio/src/components/setlist-drawer.js"),
      "utf8",
    );
    expect(drawer).toContain("extractChartMetadata");
    expect(drawer).toContain('id="btn-setlist-save-tr"');
    expect(drawer).toContain('id="btn-setlist-print-sheet"');
    expect(drawer).toContain("buildPrintableGigSheetHtml");
  });

  it("exports files through window.__SOUNDGIG_ANDROID__.invoke('sg_export_file') on Android", async () => {
    const origWindow = globalThis.window;
    const origFileReader = globalThis.FileReader;
    const invokeSpy = vi.fn((cmd, argsJson) => {
      const parsed = JSON.parse(argsJson);
      expect(cmd).toBe("sg_export_file");
      expect(parsed.filename).toBe("SoundGig-GigBackup-2027-01-02.sgbackup.json");
      expect(parsed.base64Data).toBe("e30=");
      return JSON.stringify({
        ok: true,
        path: "Downloads/SoundGig/SoundGig-GigBackup-2027-01-02.sgbackup.json",
      });
    });
    globalThis.window = /** @type {Window & typeof globalThis} */ ({
      __SOUNDGIG_ANDROID__: { invoke: invokeSpy },
    });
    globalThis.FileReader = class {
      readAsDataURL() {
        this.result = "data:application/json;base64,e30=";
        this.onload?.();
      }
    };
    try {
      const saved = await downloadBlob(
        "SoundGig-GigBackup-2027-01-02.sgbackup.json",
        new Blob(["{}"], { type: "application/json" }),
      );
      expect(invokeSpy).toHaveBeenCalledTimes(1);
      expect(saved).toBe("Downloads/SoundGig/SoundGig-GigBackup-2027-01-02.sgbackup.json");
    } finally {
      globalThis.window = origWindow;
      globalThis.FileReader = origFileReader;
    }
  });
});

/**
 * Smart Chord Chart & Lyrics Generator for Setlist Stage Mode.
 *
 * Uses the user's own Gemini AI Studio API key (stored locally in localStorage)
 * when present and online, with an automatic 100% offline music-theory fallback
 * so live performers are never blocked on stage without internet.
 */

const GEMINI_KEY_STORAGE = "soundgig_gemini_api_key";
const GEMINI_MODEL_STORAGE = "soundgig_gemini_model";
export const GEMINI_MODELS = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Recommended · Fast)" },
  { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash (Fast)" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Fastest)" },
  { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (Best Quality · Preview)" },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Legacy · Stable)" },
];
const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export function getGeminiModel() {
  try {
    const saved = (localStorage.getItem(GEMINI_MODEL_STORAGE) || "").trim();
    if (GEMINI_MODELS.some((m) => m.id === saved)) return saved;
  } catch {}
  return DEFAULT_GEMINI_MODEL;
}

export function setGeminiModel(modelId) {
  const clean = GEMINI_MODELS.some((m) => m.id === modelId) ? modelId : DEFAULT_GEMINI_MODEL;
  try {
    localStorage.setItem(GEMINI_MODEL_STORAGE, clean);
    return true;
  } catch {
    return false;
  }
}

const NOTES_SHARP = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const KEY_INDEX = {
  C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5,
  "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11,
};

export function getGeminiApiKey() {
  try {
    return (localStorage.getItem(GEMINI_KEY_STORAGE) || "").trim();
  } catch {
    return "";
  }
}

export function setGeminiApiKey(key) {
  const clean = String(key || "").trim();
  try {
    if (clean) {
      localStorage.setItem(GEMINI_KEY_STORAGE, clean);
    } else {
      localStorage.removeItem(GEMINI_KEY_STORAGE);
    }
    return true;
  } catch {
    return false;
  }
}

export function clearGeminiApiKey() {
  return setGeminiApiKey("");
}

function transposeChord(rootIdx, semitones, suffix = "") {
  const idx = ((rootIdx + semitones) % 12 + 12) % 12;
  return `${NOTES_SHARP[idx]}${suffix}`;
}

export function getKeyChordChips(key = "C") {
  const cleanKey = String(key || "C").replace(/m$/i, "").trim();
  const r = KEY_INDEX[cleanKey] ?? 0;
  return [
    { roman: "I", chord: transposeChord(r, 0, "") },
    { roman: "ii", chord: transposeChord(r, 2, "m") },
    { roman: "iii", chord: transposeChord(r, 4, "m") },
    { roman: "IV", chord: transposeChord(r, 5, "") },
    { roman: "V", chord: transposeChord(r, 7, "") },
    { roman: "vi", chord: transposeChord(r, 9, "m") },
  ];
}

export function generateOfflineChordChart({ title = "Untitled Song", key = "C", style = "pop" } = {}) {
  const cleanKey = String(key || "C").replace(/m$/i, "").trim();
  const r = KEY_INDEX[cleanKey] ?? 0;
  const I = transposeChord(r, 0);
  const Imaj7 = transposeChord(r, 0, "maj7");
  const ii = transposeChord(r, 2, "m7");
  const iii = transposeChord(r, 4, "m7");
  const IV = transposeChord(r, 5);
  const IVmaj7 = transposeChord(r, 5, "maj7");
  const V = transposeChord(r, 7);
  const V7 = transposeChord(r, 7, "7");
  const vi = transposeChord(r, 9, "m7");

  const normStyle = String(style || "pop").toLowerCase();
  if (normStyle.includes("r&b") || normStyle.includes("soul")) {
    return [
      `# ${title} (Key: ${cleanKey} • R&B / Neo-Soul)`,
      `[Intro]`,
      `| ${Imaj7} | ${iii} | ${IVmaj7} | ${V7} |`,
      ``,
      `[Verse 1]`,
      `| ${Imaj7} | ${vi} | ${ii} | ${V7} |`,
      `| ${iii} | ${vi} | ${ii} | ${V7} |`,
      ``,
      `[Chorus]`,
      `| ${IVmaj7} | ${iii} | ${ii} | ${Imaj7} |`,
      `| ${IVmaj7} | ${V7} | ${vi} | ${V7} |`,
      ``,
      `[Bridge]`,
      `| ${ii} | ${iii} | ${IVmaj7} | ${V7} |`,
      ``,
      `[Outro]`,
      `| ${Imaj7} | ${IVmaj7} | ${Imaj7} ||`,
    ].join("\n");
  }

  if (normStyle.includes("worship") || normStyle.includes("gospel")) {
    return [
      `# ${title} (Key: ${cleanKey} • Worship / Gospel)`,
      `[Intro]`,
      `| ${I} | ${IV} | ${vi} | ${V} |`,
      ``,
      `[Verse 1]`,
      `| ${I} | ${I}/${transposeChord(r, 4)} | ${IV} | ${V} |`,
      `| ${vi} | ${V} | ${IV} | ${V} |`,
      ``,
      `[Chorus]`,
      `| ${I} | ${V} | ${vi} | ${IV} |`,
      `| ${I} | ${V} | ${IV} | ${I} |`,
      ``,
      `[Bridge]`,
      `| ${IV} | ${V} | ${vi} | ${I}/${transposeChord(r, 4)} |`,
      `| ${IV} | ${V} | ${I} | ${I} |`,
    ].join("\n");
  }

  return [
    `# ${title} (Key: ${cleanKey})`,
    `[Intro]`,
    `| ${I} | ${V} | ${vi} | ${IV} |`,
    ``,
    `[Verse 1]`,
    `| ${I} | ${V} | ${vi} | ${IV} |`,
    `| ${ii} | ${V} | ${I} | ${V} |`,
    ``,
    `[Chorus]`,
    `| ${IV} | ${V} | ${iii} | ${vi} |`,
    `| ${ii} | ${V} | ${I} | ${I} |`,
    ``,
    `[Bridge]`,
    `| ${vi} | ${IV} | ${I} | ${V} |`,
    ``,
    `[Outro]`,
    `| ${I} | ${IV} | ${I} ||`,
  ].join("\n");
}

export async function generateChordChart({
  title = "",
  key = "C",
  prompt = "",
  style = "pop",
} = {}) {
  const apiKey = getGeminiApiKey();
  const cleanTitle = String(title || "").trim() || "Untitled Song";
  const cleanKey = String(key || "C").trim() || "C";

  if (!apiKey) {
    return {
      text: generateOfflineChordChart({ title: cleanTitle, key: cleanKey, style }),
      source: "offline",
      note: "Generated offline (add a Gemini AI Studio API key in License/Settings for AI lyrics & chords).",
    };
  }

  const userInstructions = String(prompt || "").trim()
    || "Generate an accurate live-stage chord chart for this exact song with section headers ([Intro], [Verse 1], [Pre-Chorus], [Chorus], [Bridge], [Outro]), exact chord progressions per bar, tempo/feel cues, and short 3-5 word vocal entry cues for each section.";

  const fullPrompt = [
    `You are a professional live keyboardist's stage chart assistant.`,
    `Song Title / Artist: "${cleanTitle}"`,
    `Preferred Key: ${cleanKey}`,
    `User Request: ${userInstructions}`,
    `IMPORTANT RULES:`,
    `1. Base the chord progression, structure, key changes/modulations, and cues STRICTLY on the real song "${cleanTitle}".`,
    `2. If the user pastes lyrics inside User Request, preserve every pasted lyric line verbatim and align exact chords cleanly above each line. Otherwise, NEVER invent fake or random lyrics — provide accurate bar-by-bar chords with brief section entry cues (e.g. "(Vocal cue: ...)" or instrumental/dynamic cues like "Soft EP Rhodes", "Strings swell", "Key change +1").`,
    `3. Output clean plain text only (no markdown code fences, no intro/outro chatter).`,
  ].join("\n");

  const tryModel = async (modelId) => {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
    try {
      const res = await fetch(`${endpoint}?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller?.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: fullPrompt }] }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 1200 },
        }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        const detail = errBody ? ` (${errBody.slice(0, 80)})` : "";
        throw new Error(`HTTP ${res.status}${detail}`);
      }
      const json = await res.json();
      const candidate = json?.candidates?.[0];
      const aiText = candidate?.content?.parts
        ?.map((p) => p?.text || "")
        .join("")
        .trim();
      if (!aiText) {
        if (candidate?.finishReason === "RECITATION") {
          throw new Error(
            "Gemini blocked verbatim copyrighted lyrics — paste your lyrics to align chords, or ask for chords & cues",
          );
        }
        throw new Error(candidate?.finishReason ? `empty_response (${candidate.finishReason})` : "empty_response");
      }
      return aiText;
    } catch (e) {
      if (e?.name === "AbortError") {
        throw new Error("request timed out (15s)");
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  try {
    const primaryModel = getGeminiModel();
    let usedModel = primaryModel;
    let aiText = "";
    try {
      aiText = await tryModel(primaryModel);
    } catch (firstErr) {
      const msg = String(firstErr?.message || "");
      if (primaryModel !== "gemini-3.5-flash-lite" && (msg.includes("503") || msg.includes("429") || msg.includes("404"))) {
        usedModel = "gemini-3.5-flash-lite";
        aiText = await tryModel(usedModel);
      } else {
        throw firstErr;
      }
    }
    return {
      text: aiText,
      source: "gemini",
      note: `Generated with Gemini AI Studio (${usedModel}).`,
    };
  } catch (err) {
    return {
      text: generateOfflineChordChart({ title: cleanTitle, key: cleanKey, style }),
      source: "offline",
      note: `Gemini unavailable (${err instanceof Error ? err.message : "offline"}) — used offline chart generator.`,
    };
  }
}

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

export function extractSongQuery(title = "", prompt = "") {
  const genericTitleRe = /^(untitled(\s+song)?|song\s*\d+)$/i;
  const rawTitle = String(title || "").trim();
  const realTitle = rawTitle && !genericTitleRe.test(rawTitle) ? rawTitle : "";

  const cleanedPrompt = String(prompt || "")
    .replace(/\b(in\s+key\s+(?:of\s+)?[A-G][#b]?m?)\b/gi, " ")
    .replace(/\b(chord\s*charts?|chords?|lyrics?|cues?|vocals?|structure|sections?|tempo|feel|dynamics|arrangement|notes?|tips?|patch|rig|style|key|song|guitar|piano|keyboard|tabs?|generate|give\s+me|create|write|make|please|with|for|by|the\s+song|accurate|full|exact|pop|rock|jazz|soul|r&b|gospel|worship|ballad|acoustic)\b/gi, " ")
    .replace(/\band\b/gi, (m, offset, str) => {
      const before = str.slice(0, offset).trim();
      const after = str.slice(offset + m.length).trim();
      return !before || !after ? " " : m;
    })
    .replace(/^\s*[-–—:,]+\s*|\s*[-–—:,]+\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (realTitle) return realTitle;
  return cleanedPrompt;
}

export async function fetchRealLyrics(query) {
  const cleanQuery = String(query || "")
    .replace(/[-–—/]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!cleanQuery || typeof fetch !== "function") return null;

  const url = `https://lrclib.net/api/search?q=${encodeURIComponent(cleanQuery)}`;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
  try {
    const res = await fetch(url, { signal: controller?.signal });
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;

    const tokens = cleanQuery
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2);
    const withLyrics = rows.filter(
      (r) => r && typeof r.plainLyrics === "string" && r.plainLyrics.trim().length > 0,
    );
    if (withLyrics.length === 0) return null;

    let best = withLyrics[0];
    let bestScore = -1;
    for (const row of withLyrics) {
      const hay = `${row.artistName || ""} ${row.trackName || ""}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = row;
      }
    }

    return {
      lyrics: best.plainLyrics.trim(),
      trackName: String(best.trackName || "").trim(),
      artistName: String(best.artistName || "").trim(),
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function preservesVerifiedLyrics(aiText, verifiedLyrics) {
  const hay = String(aiText || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ");
  const lines = String(verifiedLyrics || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 10)
    .slice(0, 6);
  if (lines.length === 0) return true;
  let hits = 0;
  for (const line of lines) {
    const norm = line
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (norm && hay.includes(norm)) hits += 1;
  }
  const required = lines.length >= 4 ? 2 : Math.max(1, Math.ceil(lines.length * 0.4));
  return hits >= required;
}

const SECTION_HEAD_RE = /^(intro|verse(?:\s*\d+)?|pre[\s-]*chorus(?:\s*\d+)?|chorus(?:\s*\d+)?|post[\s-]*chorus(?:\s*\d+)?|bridge(?:\s*\d+)?|solo(?:\s*section)?|instrumental|interlude|outro|tag|ending|ref\.?|vamp|coda|breakdown)(?:\s*[-–—:]\s*(.+))?$/i;

export function normalizeStageChartFormat(rawText) {
  const cleaned = String(rawText || "")
    .replace(/^```[a-z]*\s*$/gim, "")
    .trim();
  if (!cleaned) return "";

  const out = [];
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      out.push("");
      continue;
    }

    // Already canonical [SECTION]
    if (/^\[[^\]]{1,40}\]$/.test(trimmed)) {
      out.push(`[${trimmed.slice(1, -1).trim().toUpperCase()}]`);
      continue;
    }

    // Already canonical callout
    if (/^(cue|note|patch|rig|tip)\s*:/i.test(trimmed)) {
      out.push(trimmed);
      continue;
    }

    // Sound Palette / Instruments -> Patch:
    const patchMatch = trimmed.match(/^(?:sound\s*palette|instruments?|sound|voice|tone)\s*:\s*(.+)$/i);
    if (patchMatch) {
      out.push(`Patch: ${patchMatch[1].trim()}`);
      continue;
    }

    // Tempo / Feel / Groove / Key / BPM -> Note: / Cue:
    const metaMatch = trimmed.match(/^(?:tempo|feel|groove|style|bpm|key|song\s*title\s*\/?\s*artist)\s*:\s*(.+)$/i);
    if (metaMatch) {
      const label = trimmed.slice(0, trimmed.indexOf(":")).trim();
      out.push(/^song/i.test(label) ? `Note: ${metaMatch[1].trim()}` : `Cue: ${label}: ${metaMatch[1].trim()}`);
      continue;
    }

    // Unwrap (Intro - Soft EP Rhodes) or **Verse 1** or Intro: ...
    const unwrapped = trimmed
      .replace(/^\*\*|\*\*$/g, "")
      .replace(/^\((.+)\)$/, "$1")
      .trim();
    const secMatch = unwrapped.match(SECTION_HEAD_RE);
    if (secMatch) {
      const secName = secMatch[1].trim().toUpperCase().replace(/\s+/g, " ");
      out.push(`[${secName}]`);
      if (secMatch[2] && secMatch[2].trim()) {
        const desc = secMatch[2].trim().replace(/^(?:vocal\s*cue|cue)\s*:\s*/i, "");
        out.push(`Cue: ${desc}`);
      }
      continue;
    }

    // Standalone parenthesized performance direction: (Groove establishes)
    if (/^\([^()]{3,80}\)$/.test(trimmed)) {
      out.push(`Cue: ${trimmed.slice(1, -1).trim()}`);
      continue;
    }

    out.push(rawLine);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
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

  const songQuery = extractSongQuery(cleanTitle, prompt);
  const fetched = songQuery ? await fetchRealLyrics(songQuery) : null;
  const resolvedTitle =
    fetched && (fetched.artistName || fetched.trackName)
      ? [fetched.artistName, fetched.trackName].filter(Boolean).join(" - ")
      : songQuery || cleanTitle;

  const userInstructions = String(prompt || "").trim()
    || "Generate an accurate live-stage chord chart for this exact song with section headers ([Intro], [Verse 1], [Pre-Chorus], [Chorus], [Bridge], [Outro]), exact chord progressions per bar, tempo/feel cues, and short 3-5 word vocal entry cues for each section.";

  const fullPrompt = fetched?.lyrics
    ? [
        `You are a professional live keyboardist's stage chart assistant.`,
        `Song: "${resolvedTitle}"`,
        `Preferred Key: ${cleanKey}`,
        `User Request: ${userInstructions}`,
        `VERIFIED LYRICS (keep EVERY lyric line verbatim in exact order — do NOT alter, omit, or invent lyrics):`,
        fetched.lyrics,
        ``,
        `STRICT OUTPUT FORMAT (follow this exact style):`,
        `Patch: <recommended keyboard/layer patch>`,
        `Cue: <tempo, feel & dynamics>`,
        `[INTRO]`,
        `<chords separated by | >`,
        `[VERSE 1]`,
        `<chords aligned above each exact lyric line>`,
        `[CHORUS]`,
        `<chords aligned above each exact lyric line>`,
        `Tip: <short playing tip>`,
        ``,
        `IMPORTANT RULES:`,
        `1. Put section headers strictly in square brackets on their own line: [INTRO], [VERSE 1], [PRE-CHORUS], [CHORUS], [BRIDGE], [OUTRO] (NEVER use parentheses).`,
        `2. Start every performance direction with "Patch:", "Rig:", "Cue:", "Note:", or "Tip:".`,
        `3. Keep every lyric line verbatim in key ${cleanKey}. Output clean plain text only (no markdown code fences, no intro/outro chatter).`,
      ].join("\n")
    : [
        `You are a professional live keyboardist's stage chart assistant.`,
        `Song Title / Artist: "${resolvedTitle}"`,
        `Preferred Key: ${cleanKey}`,
        `User Request: ${userInstructions}`,
        `STRICT OUTPUT FORMAT (follow this exact style):`,
        `Patch: <recommended keyboard/layer patch>`,
        `Cue: <tempo, feel & dynamics>`,
        `[INTRO]`,
        `| Gmaj7 | Cmaj7 | Gmaj7 | Cmaj7 |`,
        `[VERSE 1]`,
        `| ... | ... | ... | ... |`,
        `Tip: <short playing tip>`,
        `IMPORTANT RULES:`,
        `1. Base the chord progression, structure, and key changes STRICTLY on the real song "${resolvedTitle}".`,
        `2. Put section headers strictly in square brackets on their own line: [INTRO], [VERSE 1], [PRE-CHORUS], [CHORUS], [BRIDGE], [OUTRO] (NEVER use parentheses).`,
        `3. Start every performance direction with "Patch:", "Rig:", "Cue:", "Note:", or "Tip:".`,
        `4. DO NOT write or invent any song lyrics. Output ONLY section headers, callout cues, and bar-by-bar chord progressions.`,
        `5. Output clean plain text only (no markdown code fences, no intro/outro chatter).`,
      ].join("\n");

  const maxOutputTokens = fetched?.lyrics ? 2048 : 1600;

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
          generationConfig: { temperature: 0.1, maxOutputTokens },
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
    if (fetched?.lyrics && !preservesVerifiedLyrics(aiText, fetched.lyrics)) {
      return {
        text: `Note: ${resolvedTitle} (Key: ${cleanKey})\nPatch: Warm EP / Pad matching song feel\n\n${fetched.lyrics}`,
        source: "gemini",
        note: `Verified lyrics loaded (${resolvedTitle}) — model altered lyrics, so exact lyrics were preserved.`,
      };
    }
    return {
      text: normalizeStageChartFormat(aiText),
      source: "gemini",
      note: fetched?.lyrics
        ? `Generated with Gemini (${usedModel}) + verified lyrics (${resolvedTitle}).`
        : `Generated with Gemini AI Studio (${usedModel}).`,
    };
  } catch (err) {
    return {
      text: generateOfflineChordChart({ title: resolvedTitle, key: cleanKey, style }),
      source: "offline",
      note: `Gemini unavailable (${err instanceof Error ? err.message : "offline"}) — used offline chart generator.`,
    };
  }
}

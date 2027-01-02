/**
 * Smart Chord Chart & Lyrics Generator for Setlist Stage Mode.
 *
 * Uses the user's own Gemini AI Studio or NVIDIA NIM API key (stored locally in
 * localStorage) when present and online, with an automatic 100% offline
 * music-theory fallback so live performers are never blocked on stage.
 */

import { rustBridge } from "../audio/rust-native-bridge.js";

const AI_PROVIDER_STORAGE = "soundgig_ai_provider";
const GEMINI_KEY_STORAGE = "soundgig_gemini_api_key";
const GEMINI_MODEL_STORAGE = "soundgig_gemini_model";
const NVIDIA_KEY_STORAGE = "soundgig_nvidia_api_key";
const NVIDIA_MODEL_STORAGE = "soundgig_nvidia_model";

export const AI_PROVIDERS = [
  { id: "gemini", label: "Google Gemini AI Studio" },
  { id: "nvidia", label: "NVIDIA NIM (Free Tier · nvapi-...)" },
];

export const GEMINI_MODELS = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Recommended · Fast)" },
  { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash (Fast)" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (Fastest)" },
  { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (Best Quality · Preview)" },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Legacy · Stable)" },
];
const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

export const NVIDIA_MODELS = [
  { id: "google/gemma-3-12b-it", label: "Google Gemma 3 12B (Recommended · Fast & Clean)" },
  { id: "google/gemma-3-4b-it", label: "Google Gemma 3 4B (Fastest)" },
  { id: "minimaxai/minimax-m3.1-flash", label: "MiniMax M3.1 Flash (Fast & Clean)" },
  { id: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "NVIDIA Nemotron 3.5 Lightning (Reasoning)" },
  { id: "qwen/qwen4-35b-a3b", label: "Qwen 4 35B-A3B (Fast · Detailed)" },
  { id: "z-ai/glm-5.3-flash", label: "GLM 5.3 Flash (Fast)" },
  { id: "moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro (Best Quality)" },
];
const DEFAULT_NVIDIA_MODEL = "google/gemma-3-12b-it";

export function getAiProvider() {
  try {
    const saved = (localStorage.getItem(AI_PROVIDER_STORAGE) || "").trim();
    if (AI_PROVIDERS.some((p) => p.id === saved)) return saved;
    if (getNvidiaApiKey() && !getGeminiApiKey()) return "nvidia";
  } catch {}
  return "gemini";
}

export function setAiProvider(providerId) {
  const clean = AI_PROVIDERS.some((p) => p.id === providerId) ? providerId : "gemini";
  try {
    localStorage.setItem(AI_PROVIDER_STORAGE, clean);
    return true;
  } catch {
    return false;
  }
}

function normalizeApiKey(key) {
  return String(key || "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim()
    .replace(/^bearer\s+/i, "")
    .trim();
}

export function getNvidiaApiKey() {
  try {
    return normalizeApiKey(localStorage.getItem(NVIDIA_KEY_STORAGE));
  } catch {
    return "";
  }
}

export function setNvidiaApiKey(key) {
  const clean = normalizeApiKey(key);
  try {
    if (clean) {
      localStorage.setItem(NVIDIA_KEY_STORAGE, clean);
    } else {
      localStorage.removeItem(NVIDIA_KEY_STORAGE);
    }
    return true;
  } catch {
    return false;
  }
}

export function clearNvidiaApiKey() {
  return setNvidiaApiKey("");
}

export function getNvidiaModel() {
  try {
    const saved = (localStorage.getItem(NVIDIA_MODEL_STORAGE) || "").trim();
    if (NVIDIA_MODELS.some((m) => m.id === saved)) return saved;
  } catch {}
  return DEFAULT_NVIDIA_MODEL;
}

export function setNvidiaModel(modelId) {
  const clean = NVIDIA_MODELS.some((m) => m.id === modelId) ? modelId : DEFAULT_NVIDIA_MODEL;
  try {
    localStorage.setItem(NVIDIA_MODEL_STORAGE, clean);
    return true;
  } catch {
    return false;
  }
}

export function hasConfiguredAiKey() {
  return Boolean(getGeminiApiKey() || getNvidiaApiKey());
}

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
    return normalizeApiKey(localStorage.getItem(GEMINI_KEY_STORAGE));
  } catch {
    return "";
  }
}

export function setGeminiApiKey(key) {
  const clean = normalizeApiKey(key);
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
    .replace(/\[[A-G][#b]?[^\]]{0,10}\]/g, " ")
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

function parseAiErrorBody(status, errBody) {
  let parsedMsg = "";
  try {
    const errJson = JSON.parse(errBody);
    parsedMsg = String(errJson?.detail || errJson?.error?.message || errJson?.title || "").trim();
  } catch {}
  const detail = parsedMsg
    ? `: ${parsedMsg.slice(0, 180)}`
    : errBody
      ? `: ${errBody.replace(/\s+/g, " ").trim().slice(0, 140)}`
      : "";
  return `HTTP ${status}${detail}`;
}

function extractNvidiaChartFromReasoning(reasoning) {
  const clean = String(reasoning || "").trim();
  if (!clean) return "";
  if (!/(?:^|\n)(?:Patch:|Cue:|Note:|\[(?:INTRO|VERSE|CHORUS))/i.test(clean)) {
    return "";
  }
  const fullStarts = [...clean.matchAll(/(?:^|\n)(?=Patch:|\[INTRO\]|\[VERSE(?:\s*1)?\])/gi)];
  for (let i = fullStarts.length - 1; i >= 0; i--) {
    const startIdx = fullStarts[i].index + (fullStarts[i][0].startsWith("\n") ? 1 : 0);
    const candidate = clean.slice(startIdx).trim();
    if (
      candidate.length >= 40 &&
      (candidate.includes("|") || /\[(?:CHORUS|VERSE)/i.test(candidate))
    ) {
      return candidate;
    }
  }
  const fallbackMatch = clean.match(/(?:^|\n)(?=Cue:|Note:|\[(?:INTRO|VERSE|CHORUS))/i);
  if (fallbackMatch && typeof fallbackMatch.index === "number") {
    const startIdx = fallbackMatch.index + (fallbackMatch[0].startsWith("\n") ? 1 : 0);
    const candidate = clean.slice(startIdx).trim();
    if (candidate.length >= 40 && (candidate.includes("[") || candidate.includes("|"))) {
      return candidate;
    }
  }
  return "";
}

function extractNvidiaText(json) {
  const topError = String(json?.error?.message || json?.detail || json?.title || "").trim();
  if (topError) {
    throw new Error(topError.slice(0, 180));
  }
  const choice = json?.choices?.[0];
  const content = choice?.message?.content;
  let rawText = "";
  if (typeof content === "string") {
    rawText = content;
  } else if (Array.isArray(content)) {
    rawText = content
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part?.text === "string") return part.text;
        if (typeof part?.content === "string") return part.content;
        return "";
      })
      .join("");
  } else if (typeof choice?.text === "string") {
    rawText = choice.text;
  }

  let stripped = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const unclosedIdx = stripped.search(/<think>/i);
  if (unclosedIdx !== -1) {
    stripped = stripped.slice(0, unclosedIdx);
  }
  stripped = stripped.trim();
  if (stripped) return stripped;

  const reasoning = String(
    choice?.message?.reasoning_content || choice?.message?.reasoning || "",
  ).trim();
  if (reasoning) {
    const recovered = extractNvidiaChartFromReasoning(reasoning);
    if (recovered) return recovered;
  }

  if (!choice) {
    const keys = Object.keys(json || {}).slice(0, 4).join(",") || "none";
    throw new Error(`empty_response (no_choices, keys=${keys})`);
  }
  const tags = [`finish=${choice?.finish_reason || "none"}`];
  if (reasoning) {
    tags.push("reasoning_only");
  }
  throw new Error(`empty_response (${tags.join(", ")})`);
}

async function callGeminiOnce(modelId, apiKey, promptText, maxOutputTokens) {
  let status = 0;
  let rawBody = "";
  if (rustBridge.enabled) {
    const res = await rustBridge.aiChatCompletion({
      provider: "gemini",
      apiKey,
      model: modelId,
      prompt: promptText,
      maxTokens: maxOutputTokens,
      temperature: 0.1,
    });
    if (!res?.ok) {
      throw new Error(res?.error || "native_ai_proxy_failed");
    }
    status = Number(res.status) || 0;
    rawBody = String(res.body || "");
  } else {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        signal: controller?.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens },
        }),
      });
      status = typeof res.status === "number" ? res.status : res.ok ? 200 : 500;
      if (typeof res.text === "function") {
        rawBody = await res.text().catch(() => "");
      } else if (typeof res.json === "function") {
        const parsed = await res.json().catch(() => null);
        rawBody = parsed ? JSON.stringify(parsed) : "";
      }
    } catch (e) {
      if (e?.name === "AbortError") {
        throw new Error("request timed out (15s)");
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  if (status < 200 || status >= 300) {
    throw new Error(parseAiErrorBody(status, rawBody));
  }
  let json = {};
  try {
    json = JSON.parse(rawBody || "{}");
  } catch {
    throw new Error("invalid_json_response");
  }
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
}

async function callNvidiaOnce(modelId, apiKey, promptText, maxOutputTokens) {
  let status = 0;
  let rawBody = "";
  if (rustBridge.enabled) {
    const res = await rustBridge.aiChatCompletion({
      provider: "nvidia",
      apiKey,
      model: modelId,
      prompt: promptText,
      maxTokens: maxOutputTokens,
      temperature: 0.2,
    });
    if (!res?.ok) {
      throw new Error(res?.error || "native_ai_proxy_failed");
    }
    status = Number(res.status) || 0;
    rawBody = String(res.body || "");
  } else {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 35000) : null;
    try {
      const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
        method: "POST",
        referrerPolicy: "no-referrer",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller?.signal,
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: promptText }],
          temperature: 0.2,
          max_tokens: maxOutputTokens,
          stream: false,
        }),
      });
      status = typeof res.status === "number" ? res.status : res.ok ? 200 : 500;
      if (typeof res.text === "function") {
        rawBody = await res.text().catch(() => "");
      } else if (typeof res.json === "function") {
        const parsed = await res.json().catch(() => null);
        rawBody = parsed ? JSON.stringify(parsed) : "";
      }
    } catch (e) {
      if (e?.name === "AbortError") {
        throw new Error("request timed out (35s)");
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  if (status < 200 || status >= 300) {
    throw new Error(parseAiErrorBody(status, rawBody));
  }
  let json = {};
  try {
    json = JSON.parse(rawBody || "{}");
  } catch {
    throw new Error("invalid_json_response");
  }
  return extractNvidiaText(json);
}

function getProviderCandidates(providerId) {
  const isNvidia = providerId === "nvidia";
  const primaryModel = isNvidia ? getNvidiaModel() : getGeminiModel();
  return isNvidia
    ? [
        ...new Set([
          primaryModel,
          "google/gemma-3-12b-it",
          "google/gemma-3-4b-it",
          "minimaxai/minimax-m3.1-flash",
          "z-ai/glm-5.3-flash",
          "qwen/qwen4-35b-a3b",
        ]),
      ]
    : [...new Set([primaryModel, "gemini-3.5-flash-lite", "gemini-2.5-flash", "gemini-flash-lite-latest"])];
}

function canFallbackProviderModel(isNvidia, msg) {
  if (isNvidia) {
    return !/\bHTTP (401|403)\b/.test(msg);
  }
  return (
    msg.includes("503") ||
    msg.includes("429") ||
    msg.includes("404") ||
    (msg.includes("403") &&
      !/leaked|blocked|unrestricted|invalid|verification|billing|referrer|suspended/i.test(msg))
  );
}

/**
 * Sends a tiny connectivity check against the selected (or specified) AI provider.
 * @param {string} [providerOverride]
 * @returns {Promise<{ ok: boolean, provider: string, model: string, message: string }>}
 */
export async function testAiConnection(providerOverride) {
  const provider =
    providerOverride === "nvidia" || providerOverride === "gemini"
      ? providerOverride
      : getAiProvider();
  const isNvidia = provider === "nvidia";
  const apiKey = isNvidia ? getNvidiaApiKey() : getGeminiApiKey();
  const model = isNvidia ? getNvidiaModel() : getGeminiModel();
  if (!apiKey) {
    return {
      ok: false,
      provider,
      model,
      message: isNvidia ? "Paste an nvapi-... key first." : "Paste a Gemini API key first.",
    };
  }
  const maxTokens = isNvidia ? 256 : 64;
  if (!isNvidia) {
    try {
      await callGeminiOnce(model, apiKey, "Reply OK", maxTokens);
      return {
        ok: true,
        provider,
        model,
        message: `✓ Connected (Gemini · ${model})`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "unknown_error");
      return {
        ok: false,
        provider,
        model,
        message: `Connection failed (Gemini · ${model}): ${msg}`,
      };
    }
  }
  const probeModels = [
    ...new Set([model, "google/gemma-3-12b-it", "google/gemma-3-4b-it", "minimaxai/minimax-m3.1-flash"]),
  ].slice(0, 3);
  const failures = [];
  for (let i = 0; i < probeModels.length; i++) {
    const candidate = probeModels[i];
    try {
      await callNvidiaOnce(candidate, apiKey, "Reply OK", maxTokens);
      return {
        ok: true,
        provider,
        model: candidate,
        message: `✓ Connected (NVIDIA NIM · ${candidate})`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "unknown_error");
      failures.push(`${candidate}: ${msg}`);
      if (!canFallbackProviderModel(true, msg) || i === probeModels.length - 1) {
        return {
          ok: false,
          provider,
          model,
          message: `Connection failed (NVIDIA NIM · ${model}): ${failures.length > 1 ? failures.join("; ") : msg}`,
        };
      }
    }
  }
  return {
    ok: false,
    provider,
    model,
    message: `Connection failed (NVIDIA NIM · ${model}): ${failures.join("; ")}`,
  };
}

export async function generateChordChart({
  title = "",
  key = "",
  prompt = "",
  style = "pop",
} = {}) {
  const preferredProvider = getAiProvider();
  const geminiKey = getGeminiApiKey();
  const nvidiaKey = getNvidiaApiKey();
  /** @type {Array<{ id: "gemini" | "nvidia", apiKey: string }>} */
  const providerOrder = (
    preferredProvider === "nvidia" ? ["nvidia", "gemini"] : ["gemini", "nvidia"]
  )
    .map((id) => ({
      id: /** @type {"gemini" | "nvidia"} */ (id),
      apiKey: id === "nvidia" ? nvidiaKey : geminiKey,
    }))
    .filter((entry) => Boolean(entry.apiKey));
  const cleanTitle = String(title || "").trim() || "Untitled Song";
  const cleanKey = String(key || "").trim();
  const offlineKey = cleanKey || "C";

  if (providerOrder.length === 0) {
    return {
      text: generateOfflineChordChart({ title: cleanTitle, key: offlineKey, style }),
      source: "offline",
      note: "Generated offline (add a Gemini AI Studio or NVIDIA NIM API key in License/Tools for AI lyrics & chords).",
    };
  }

  const songQuery = extractSongQuery(cleanTitle, prompt);
  const fetched = songQuery ? await fetchRealLyrics(songQuery) : null;
  const resolvedTitle = (() => {
    if (fetched && (fetched.artistName || fetched.trackName)) {
      const artist = fetched.artistName.trim();
      const track = fetched.trackName.trim();
      if (artist && track) {
        if (track.toLowerCase().startsWith(artist.toLowerCase())) return track;
        return `${artist} - ${track}`;
      }
      return artist || track;
    }
    return songQuery || cleanTitle;
  })();

  const userInstructions = String(prompt || "").trim()
    || "Generate an accurate live-stage chord chart for this exact song with section headers ([INTRO], [VERSE 1], [PRE-CHORUS], [CHORUS], [BRIDGE], [OUTRO]), exact chord progressions, and specific per-section live stage cues.";

  const keyDirective = cleanKey
    ? `Preferred Key: ${cleanKey}`
    : `Key: Original recorded key of "${resolvedTitle}" (state the exact original key and any real modulation/key change)`;
  const keyRuleText = cleanKey ? `key ${cleanKey}` : "the original recorded key";

  const fullPrompt = fetched?.lyrics
    ? [
        `You are a professional live keyboardist's stage chart assistant.`,
        `Song: "${resolvedTitle}"`,
        keyDirective,
        `User Request: ${userInstructions}`,
        `VERIFIED LYRICS (keep EVERY lyric line verbatim in exact order — do NOT alter, omit, or invent lyrics):`,
        fetched.lyrics,
        ``,
        `STRICT OUTPUT FORMAT (follow this exact style):`,
        `Patch: <recommended primary keyboard sound/layer>`,
        `Note: <exact key, BPM, groove/feel, and any key change / modulation>`,
        `[INTRO]`,
        `Cue: <specific intro cue — instruments, dynamics, count-in, or hook>`,
        `<chords separated by | >`,
        `[VERSE 1]`,
        `Cue: <specific verse cue — groove entry, dynamic level, comping style>`,
        `<chords on their own line directly above each exact lyric line>`,
        `[PRE-CHORUS]`,
        `Cue: <specific pre-chorus cue — build, pad/strings swell, push into chorus>`,
        `<chords on their own line directly above each exact lyric line>`,
        `[CHORUS]`,
        `Cue: <specific chorus cue — full texture, layer/patch switch, accents>`,
        `<chords on their own line directly above each exact lyric line>`,
        `[BRIDGE]`,
        `Cue: <specific bridge cue — breakdown, stops/hits, modulation or climax>`,
        `<chords on their own line directly above each exact lyric line>`,
        `[OUTRO]`,
        `Cue: <specific outro cue — fade, ritardando, final hold>`,
        `<chords separated by | >`,
        `Tip: <one concise stage playing tip specific to this song>`,
        ``,
        `IMPORTANT RULES:`,
        `1. Put section headers strictly in square brackets on their own line: [INTRO], [VERSE 1], [PRE-CHORUS], [CHORUS], [BRIDGE], [OUTRO] (NEVER use parentheses).`,
        `2. REQUIRED PER-SECTION CUES: Put a specific "Cue:" line immediately under EVERY section header ([INTRO], [VERSE 1], [PRE-CHORUS], [CHORUS], [BRIDGE], [OUTRO]) with real live-band directions for that section (dynamics, swells, drum/bass drops, stops/hits, patch/layer switches, modulation/key-change warnings, vocal entry cues). NEVER output only a single tempo cue at the top.`,
        `3. Start every performance direction with "Patch:", "Rig:", "Cue:", "Note:", or "Tip:".`,
        `4. Place chords on their own line directly ABOVE each lyric line (never inserted inside lyric words). Keep every lyric line verbatim in ${keyRuleText}. Output clean plain text only (no markdown code fences, no intro/outro chatter).`,
      ].join("\n")
    : [
        `You are a professional live keyboardist's stage chart assistant.`,
        `Song Title / Artist: "${resolvedTitle}"`,
        keyDirective,
        `User Request: ${userInstructions}`,
        `STRICT OUTPUT FORMAT (follow this exact style):`,
        `Patch: <recommended primary keyboard sound/layer>`,
        `Note: <exact key, BPM, groove/feel, and any key change / modulation>`,
        `[INTRO]`,
        `Cue: <specific intro cue — instruments, dynamics, count-in, or hook>`,
        `| Gmaj7 | Cmaj7 | Gmaj7 | Cmaj7 |`,
        `[VERSE 1]`,
        `Cue: <specific verse cue — groove entry, dynamic level, comping style>`,
        `| ... | ... | ... | ... |`,
        `[PRE-CHORUS]`,
        `Cue: <specific pre-chorus cue — build, pad/strings swell, push into chorus>`,
        `| ... | ... | ... | ... |`,
        `[CHORUS]`,
        `Cue: <specific chorus cue — full texture, layer/patch switch, accents>`,
        `| ... | ... | ... | ... |`,
        `[BRIDGE]`,
        `Cue: <specific bridge cue — breakdown, stops/hits, modulation or climax>`,
        `| ... | ... | ... | ... |`,
        `[OUTRO]`,
        `Cue: <specific outro cue — fade, ritardando, final hold>`,
        `| ... | ... | ... | ... |`,
        `Tip: <one concise stage playing tip specific to this song>`,
        `IMPORTANT RULES:`,
        `1. Base the chord progression, structure, and key changes STRICTLY on the real song "${resolvedTitle}" in ${keyRuleText}.`,
        `2. REQUIRED PER-SECTION CUES: Put a specific "Cue:" line immediately under EVERY section header ([INTRO], [VERSE 1], [PRE-CHORUS], [CHORUS], [BRIDGE], [OUTRO]) with real live-band directions for that section (dynamics, swells, drum/bass drops, stops/hits, patch/layer switches, modulation/key-change warnings, vocal entry cues). NEVER output only a single tempo cue at the top.`,
        `3. Start every performance direction with "Patch:", "Rig:", "Cue:", "Note:", or "Tip:".`,
        `4. DO NOT write or invent any song lyrics. Output ONLY section headers, callout cues, and bar-by-bar chord progressions.`,
        `5. Output clean plain text only (no markdown code fences, no intro/outro chatter).`,
      ].join("\n");

  const maxOutputTokens = fetched?.lyrics ? 4096 : 2400;

  const errors = [];
  for (const entry of providerOrder) {
    const isNvidia = entry.id === "nvidia";
    const providerLabel = isNvidia ? "NVIDIA NIM" : "Gemini";
    const candidates = getProviderCandidates(entry.id);
    const providerMaxTokens = isNvidia ? 4096 : maxOutputTokens;
    const modelFailures = [];
    try {
      let usedModel = candidates[0];
      let aiText = "";
      /** @type {unknown} */
      let lastErr = null;
      for (let i = 0; i < candidates.length; i++) {
        usedModel = candidates[i];
        try {
          aiText = isNvidia
            ? await callNvidiaOnce(usedModel, entry.apiKey, fullPrompt, providerMaxTokens)
            : await callGeminiOnce(usedModel, entry.apiKey, fullPrompt, providerMaxTokens);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          const msg = String(err instanceof Error ? err.message : err || "");
          modelFailures.push(`${usedModel}: ${msg}`);
          if (!canFallbackProviderModel(isNvidia, msg) || i === candidates.length - 1) {
            if (modelFailures.length > 1) {
              throw new Error(modelFailures.join("; "));
            }
            throw err;
          }
        }
      }
      if (lastErr) throw lastErr;
      if (fetched?.lyrics && !preservesVerifiedLyrics(aiText, fetched.lyrics)) {
        return {
          text: `Note: ${resolvedTitle} (Key: ${offlineKey})\nPatch: Warm EP / Pad matching song feel\n\n${fetched.lyrics}`,
          source: isNvidia ? "nvidia" : "gemini",
          note: `Verified lyrics loaded (${resolvedTitle}) — model altered lyrics, so exact lyrics were preserved.`,
        };
      }
      return {
        text: normalizeStageChartFormat(aiText),
        source: isNvidia ? "nvidia" : "gemini",
        note: fetched?.lyrics
          ? `Generated with ${providerLabel} (${usedModel}) + verified lyrics (${resolvedTitle}).`
          : isNvidia
            ? `Generated with NVIDIA NIM (${usedModel}).`
            : `Generated with Gemini AI Studio (${usedModel}).`,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "offline";
      const hint = isNvidia
        ? errMsg.includes("HTTP 401") || errMsg.includes("HTTP 403")
          ? " — Check your nvapi-... key at build.nvidia.com."
          : ""
        : errMsg.includes("HTTP 403")
          ? " — Check your key at aistudio.google.com/api-keys (use a new Auth key or restrict to Gemini API with no website/referrer restriction, and verify your project)."
          : "";
      errors.push(`${providerLabel} unavailable (${errMsg})${hint}`);
    }
  }
  return {
    text: generateOfflineChordChart({ title: resolvedTitle, key: offlineKey, style }),
    source: "offline",
    note: `${errors.join(" | ")} — used offline chart generator.`,
  };
}

/**
 * Extracts musical key and BPM from an AI-generated stage chart header/note.
 * @param {string} chartText
 * @returns {{ key: string | null, bpm: number | null }}
 */
export function extractChartMetadata(chartText) {
  const text = String(chartText || "");
  if (!text) return { key: null, bpm: null };
  const keyMatch = text.match(/\bKey\s*:\s*([A-G][#b]?m?)\b/i);
  const rawKey = keyMatch ? keyMatch[1] : null;
  const key = rawKey
    ? `${rawKey[0].toUpperCase()}${rawKey.slice(1).replace(/M$/, "m")}`
    : null;
  const bpmMatch = text.match(/\b(?:Tempo[:\s]+)?(\d{2,3})\s*BPM\b/i);
  const bpmNum = bpmMatch ? Number(bpmMatch[1]) : Number.NaN;
  const bpm = Number.isFinite(bpmNum) && bpmNum >= 40 && bpmNum <= 240 ? Math.round(bpmNum) : null;
  return { key, bpm };
}

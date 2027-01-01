// @ts-check
/**
 * Shared visual semantics & XSS-safe match highlighting for SoundGig Studio
 * patch / sound / layer / timbre search modals.
 */

import { escapeHtml } from "./escape-html.js";

const PATCH_SEARCH_ALIASES = Object.freeze({
  warm: ["warm", "mellow", "soft", "rhodes", "electric piano"],
  bright: ["bright", "bell", "crystal", "sparkle"],
  dark: ["dark", "deep", "noir", "ambient"],
  worship: ["worship", "church", "gospel", "choir", "strings", "pad"],
  ballad: ["ballad", "piano", "strings", "soft", "pad"],
  rnb: ["r&b", "rnb", "rhodes", "electric piano", "ep", "soul"],
  bass: ["bass", "low", "sub", "808"],
  lead: ["lead", "solo", "mono", "synth"],
  pad: ["pad", "ambient", "swell", "strings"],
  rhodes: ["rhodes", "electric piano", "ep", "tine"],
  ep: ["ep", "electric piano", "rhodes", "wurli", "clav"],
});

export function expandPatchSearchTerms(query = "") {
  const normalized = String(query || "").trim().toLowerCase();
  if (!normalized) return [];
  return PATCH_SEARCH_ALIASES[normalized] || [normalized];
}

/**
 * Classifies a patch/sound label into a semantic color tone token used by
 * `[data-cat-tone="..."]` CSS rules in both Dark and Light modes.
 * @param {string} [text]
 * @returns {"piano" | "ep" | "organ" | "brass" | "wind" | "strings" | "synth" | "bell" | "drum" | "combi" | "split" | "user"}
 */
export function getPatchTone(text = "") {
  const s = String(text || "").toLowerCase();
  if (/my user|user_bank|imported/.test(s)) return "user";
  if (/\bsplit\b/.test(s)) return "split";
  if (/\bcombi\b|\blayer/.test(s)) return "combi";
  if (/drum|perc|kit|\bsfx\b|fx|chaos|tabla|conga|bongo|timpani/.test(s)) return "drum";
  if (/bell|mallet|pluck|kalimba|marimba|vibra|celesta|glock|music box/.test(s)) return "bell";
  if (/organ|b3|drawbar|hammond|rotary|church|pipe/.test(s)) return "organ";
  if (/\bep\b|e\.?\s*piano|electric piano|tine|rhodes|roads|wurli|clav|dx7|fm piano/.test(s)) return "ep";
  if (/piano|grand|upright|acoustic piano|ivory|steinway|bosendorfer/.test(s)) return "piano";
  if (/brass|horn|trumpet|tromb|tuba|fanfare/.test(s)) return "brass";
  if (/woodwind|wind|\bsax\b|flute|oboe|clarinet|bassoon|pipe|pan/.test(s)) return "wind";
  if (/string|choir|vocal|vox|ooh|ahh|guitar|bass|cello|violin|harp/.test(s)) return "strings";
  if (/pad|synth|lead|ambient|swell|shimmer|\bva\b|saw|arp|sweep|atmo|universe|fantasia/.test(s)) return "synth";
  return "synth";
}

/**
 * Returns a verified `sgIcon(...)` name for a semantic patch tone.
 * @param {string} tone
 * @returns {string}
 */
export function getPatchToneIcon(tone) {
  switch (tone) {
    case "piano":
      return "piano";
    case "ep":
      return "zap";
    case "organ":
      return "music";
    case "brass":
      return "volume";
    case "wind":
      return "wind";
    case "strings":
      return "layers";
    case "synth":
      return "synth";
    case "bell":
      return "bell";
    case "drum":
      return "drum";
    case "combi":
      return "sliders";
    case "split":
      return "split";
    case "user":
      return "spark";
    default:
      return "music";
  }
}

/**
 * XSS-safe HTML highlight helper: escapes all text via `escapeHtml` and wraps
 * case-insensitive matches of `query` in `<mark class="sg-search-hit">…</mark>`.
 * @param {string} text
 * @param {string} query
 * @returns {string}
 */
export function highlightMatchHtml(text, query) {
  const raw = String(text ?? "");
  const q = String(query ?? "").trim();
  if (!q) return escapeHtml(raw);

  const lowerRaw = raw.toLowerCase();
  const lowerQ = q.toLowerCase();
  let out = "";
  let pos = 0;

  while (pos < raw.length) {
    const idx = lowerRaw.indexOf(lowerQ, pos);
    if (idx === -1) {
      out += escapeHtml(raw.slice(pos));
      break;
    }
    if (idx > pos) {
      out += escapeHtml(raw.slice(pos, idx));
    }
    out += `<mark class="sg-search-hit">${escapeHtml(raw.slice(idx, idx + q.length))}</mark>`;
    pos = idx + q.length;
  }

  return out;
}

/**
 * Returns true only on non-touch desktop environments so Android tablets
 * (including those with USB-OTG/stylus reporting fine pointer) never auto-pop
 * the soft keyboard when opening a patch/sound search modal.
 * @returns {boolean}
 */
export function shouldAutoFocusSearchInput() {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia?.("(pointer: coarse)")?.matches) return false;
  } catch {}
  if (typeof navigator !== "undefined") {
    if ((navigator.maxTouchPoints || 0) > 0) return false;
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "")) {
      return false;
    }
  }
  return true;
}

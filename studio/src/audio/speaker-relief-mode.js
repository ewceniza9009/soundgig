// @ts-check
/**
 * Speaker Relief mode policy (`off` | `auto` | `on`).
 *
 * `off` (default) keeps the DSP bit-for-bit bypassed on all outputs.
 * `auto` enables the opt-in 95 Hz HPF + -3 dB trim only when the active
 * native route is explicitly `"Built-in Speaker"`, leaving USB DACs, wired
 * headphones, line-out, HDMI, and unknown routes untouched.
 */

export const SPEAKER_RELIEF_STORAGE_KEY = "soundgig_speaker_relief";

/** @typedef {"off" | "auto" | "on"} SpeakerReliefMode */

/**
 * @param {unknown} raw
 * @returns {SpeakerReliefMode}
 */
export function normalizeSpeakerReliefMode(raw) {
  const val = String(raw ?? "").trim().toLowerCase();
  if (val === "1" || val === "on" || val === "true") return "on";
  if (val === "auto") return "auto";
  return "off";
}

/**
 * @param {Storage | null} [storage]
 * @returns {SpeakerReliefMode}
 */
export function readSpeakerReliefMode(
  storage = typeof localStorage !== "undefined" ? localStorage : null,
) {
  if (!storage) return "off";
  try {
    return normalizeSpeakerReliefMode(storage.getItem(SPEAKER_RELIEF_STORAGE_KEY));
  } catch {
    return "off";
  }
}

/**
 * @param {SpeakerReliefMode | string} mode
 * @param {Storage | null} [storage]
 * @returns {SpeakerReliefMode}
 */
export function writeSpeakerReliefMode(
  mode,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
) {
  const normalized = normalizeSpeakerReliefMode(mode);
  const encoded = normalized === "on" ? "1" : normalized === "auto" ? "auto" : "0";
  if (storage) {
    try {
      storage.setItem(SPEAKER_RELIEF_STORAGE_KEY, encoded);
    } catch {}
  }
  return normalized;
}

/**
 * @param {SpeakerReliefMode | string} mode
 * @param {string | null | undefined} audioRoute
 * @returns {boolean}
 */
export function resolveSpeakerReliefActive(mode, audioRoute) {
  const normalized = normalizeSpeakerReliefMode(mode);
  if (normalized === "on") return true;
  if (normalized === "off") return false;
  return String(audioRoute || "").trim() === "Built-in Speaker";
}

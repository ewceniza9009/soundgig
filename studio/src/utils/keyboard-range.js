/**
 * Physical MIDI Keyboard Range Presets, Name Auto-Detection, and Octave Folding
 * Used by the Interactive Piano Tutor so songs fit 25/37/49/61/76/88-key controllers.
 */

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** @type {Record<number, { keys: number, low: number, high: number, label: string }>} */
export const KEYBOARD_SIZE_PRESETS = {
  88: { keys: 88, low: 21, high: 108, label: "88 (A0–C8)" },
  76: { keys: 76, low: 28, high: 103, label: "76 (E1–G7)" },
  61: { keys: 61, low: 36, high: 96, label: "61 (C2–C7)" },
  49: { keys: 49, low: 36, high: 84, label: "49 (C2–C6)" },
  37: { keys: 37, low: 48, high: 84, label: "37 (C3–C6)" },
  25: { keys: 25, low: 48, high: 72, label: "25 (C3–C5)" },
};

export const KEYBOARD_SIZE_LIST = [88, 76, 61, 49, 37, 25];

/**
 * Format a MIDI note number (0..127) as scientific pitch notation (e.g. 36 -> "C2").
 * @param {number} midi
 * @returns {string}
 */
export function midiToNoteName(midi) {
  const n = Math.max(0, Math.min(127, Math.round(midi)));
  return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
}

/**
 * Format a keyboard range summary (e.g. "49 (C2–C6)").
 * @param {number} low
 * @param {number} high
 * @returns {string}
 */
export function formatMidiRange(low, high) {
  const lo = Math.max(21, Math.min(108, Math.round(low)));
  const hi = Math.max(lo, Math.min(108, Math.round(high)));
  const count = hi - lo + 1;
  return `${count} (${midiToNoteName(lo)}–${midiToNoteName(hi)})`;
}

/**
 * Normalize an arbitrary range object into safe MIDI piano bounds [21, 108].
 * @param {{ low?: number, high?: number, keys?: number | null } | null | undefined} range
 * @returns {{ keys: number, low: number, high: number }}
 */
export function normalizeKeyRange(range) {
  if (!range || typeof range !== "object") {
    return { keys: 88, low: 21, high: 108 };
  }
  const rawLow = Number.isFinite(range.low) ? Math.round(range.low) : 21;
  const rawHigh = Number.isFinite(range.high) ? Math.round(range.high) : 108;
  const low = Math.max(21, Math.min(108, Math.min(rawLow, rawHigh)));
  const high = Math.max(low, Math.min(108, Math.max(rawLow, rawHigh)));
  const keys = high - low + 1;
  return { keys, low, high };
}

/**
 * Guess standard MIDI controller key count from a USB MIDI device name.
 * Uses strict boundary matching so model numbers like "P-125" or "DX7" are not misread.
 * @param {string | null | undefined} deviceName
 * @returns {number | null}
 */
export function detectKeyboardSizeFromMidiName(deviceName) {
  if (typeof deviceName !== "string" || !deviceName.trim()) return null;
  const name = deviceName.trim();

  // Common compact controller suffixes: MPK249, MPK49, LPK25, SL88, S49, S61, S88, A49
  const suffixMatch = name.match(
    /(?:^|[\s\-_/(])(?:mpk2?|lpk|sl|mk|s|a|q|v|vi|ks|keystation|oxygen|launchkey|keylab|minilab|komplete\s*kontrol\s*s?)(88|76|61|49|37|25)(?=$|[\s\-_/).]|mk|e\b|pro|mini|ii|iii|iv)/i,
  );
  if (suffixMatch) {
    const n = Number(suffixMatch[1]);
    if (KEYBOARD_SIZE_PRESETS[n]) return n;
  }

  // Standalone key-count token: "Launchkey 49 MK3", "Roland A-49", "Keystation 61es", "49-key"
  const tokenMatch = name.match(
    /(?:^|[\s\-_/(])(88|76|61|49|37|25)(?=$|[\s\-_/).]|e\b|es\b|mk|pro|key|keys|mini)/i,
  );
  if (tokenMatch) {
    const n = Number(tokenMatch[1]);
    if (KEYBOARD_SIZE_PRESETS[n]) return n;
  }

  return null;
}

/**
 * Octave-fold a MIDI note into [low, high] while preserving its pitch class (C stays C).
 * Falls back to clamping only if the range is narrower than one octave (< 12 semitones).
 * @param {number} midiNote
 * @param {number} low
 * @param {number} high
 * @returns {number}
 */
export function foldNoteToRange(midiNote, low, high) {
  let n = Math.round(midiNote);
  const lo = Math.min(low, high);
  const hi = Math.max(low, high);
  if (hi - lo < 11) {
    return Math.max(lo, Math.min(hi, n));
  }
  while (n < lo) n += 12;
  while (n > hi) n -= 12;
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

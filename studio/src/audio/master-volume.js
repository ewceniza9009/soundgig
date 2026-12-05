// @ts-check
/**
 * Shared master-volume mapping for every SoundGig host.
 *
 * The Web Audio bus and both native engines (Tauri/WASAPI and Android/Oboe)
 * receive the same linear gain multiplier. 3.4 is the shared ceiling; the
 * engine limiter/soft-clip stage handles the extra headroom.
 *
 * Keep MASTER_GAIN_MAX in sync with the native MAX_MASTER_GAIN constants.
 */
export const MASTER_GAIN_MAX = 3.4;
export const DEFAULT_MASTER_VOLUME_PCT = 80;

/**
 * Convert a normalized `[0, 1]` slider position into the shared linear master gain.
 * @param {number} norm
 * @returns {number}
 */
export function masterGainFromNorm(norm) {
  const x = Math.max(0, Math.min(1, Number(norm) || 0));
  // Perceptual taper: lifts the middle of the slider while preserving a
  // hard ceiling at the top. 50% -> 2.21x, 80% -> 2.85056x, 100% -> 3.4x.
  const gain = (MASTER_GAIN_MAX * 0.5) * (2.0 * x + 2.4 * x * Math.pow(1 - x, 2));
  return Math.max(0, Math.min(MASTER_GAIN_MAX, gain));
}

/**
 * Convert a `[0, 100]` master-volume percentage into the shared linear master gain.
 * @param {number} pct
 * @returns {number}
 */
export function masterGainFromPercent(pct) {
  return masterGainFromNorm((Number(pct) || 0) / 100);
}

/**
 * WAV import root-note helpers.
 *
 * The native pickers report the WAV `smpl` unity note (when the file has one) as
 * `rootNote`. The import modal pre-selects it so tuned samples import in tune
 * without the user having to know the root, and always offers that note in the
 * dropdown even when it is not one of the common presets.
 */

export const DEFAULT_WAV_ROOT_NOTE = 60;

const COMMON_ROOT_NOTES = [36, 48, 57, 60, 62, 64, 67, 69, 72];

/**
 * @param {{ rootNote?: unknown } | null | undefined} picked
 * @returns {number | null} MIDI note 1..127 when the file declares one, else null.
 */
export function detectedWavRootNote(picked) {
  const n = Number(picked?.rootNote);
  return Number.isInteger(n) && n >= 1 && n <= 127 ? n : null;
}

/**
 * @param {number} selected Currently selected root note (always included).
 * @returns {number[]} Ascending, de-duplicated MIDI notes for the dropdown.
 */
export function wavRootNoteOptions(selected) {
  const set = new Set(COMMON_ROOT_NOTES);
  const n = Number(selected);
  if (Number.isInteger(n) && n >= 0 && n <= 127) set.add(n);
  return [...set].sort((a, b) => a - b);
}

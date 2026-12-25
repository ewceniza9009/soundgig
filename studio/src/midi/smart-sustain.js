/**
 * Smart Auto-Re-Pedal Sustain state machine (`off` | `auto` | `hold`).
 *
 * Pure control-plane logic with zero DSP/RT/FFI coupling: callers trigger
 * FIFO `setSustainPedal(false)` -> `setSustainPedal(true)` before `noteOn`
 * when `onNoteOn()` returns `true` so old harmonies fade naturally without
 * smearing into new chords or solo melodies.
 */

export const SUSTAIN_MODES = /** @type {const} */ (["off", "auto", "hold"]);

/**
 * Normalize an incoming note or note array to finite integer MIDI numbers.
 * @param {number | number[]} notes
 * @returns {number[]}
 */
function normalizeNoteList(notes) {
  const arr = Array.isArray(notes) ? notes : [notes];
  const out = [];
  for (const n of arr) {
    if (typeof n === "number" && Number.isFinite(n)) {
      out.push(Math.round(n));
    }
  }
  return out;
}

export class SmartSustainController {
  /**
   * @param {{ chordWindowMs?: number }} [opts]
   */
  constructor(opts = {}) {
    /** @type {"off" | "auto" | "hold"} */
    this.mode = "off";
    /** @type {Set<number>} */
    this.heldNotes = new Set();
    /** @type {Set<number>} */
    this.sustainedNotes = new Set();
    this.lastChordClusterAt = Number.NEGATIVE_INFINITY;
    this.chordWindowMs =
      typeof opts.chordWindowMs === "number" && Number.isFinite(opts.chordWindowMs)
        ? opts.chordWindowMs
        : 80;
  }

  /**
   * Set sustain mode (`"off" | "auto" | "hold"`).
   * @param {string} mode
   * @returns {"off" | "auto" | "hold"}
   */
  setMode(mode) {
    const next =
      mode === "auto" || mode === "hold" || mode === "off" ? mode : "off";
    this.mode = next;
    if (next === "off") {
      this.sustainedNotes.clear();
    }
    return this.mode;
  }

  /**
   * Cycle sustain mode: `off` -> `auto` -> `hold` -> `off`.
   * @returns {"off" | "auto" | "hold"}
   */
  cycleMode() {
    if (this.mode === "off") return this.setMode("auto");
    if (this.mode === "auto") return this.setMode("hold");
    return this.setMode("off");
  }

  /** @returns {boolean} */
  isLatched() {
    return this.mode === "auto" || this.mode === "hold";
  }

  /** @param {boolean} isDown */
  onSustainPedalChange(isDown) {
    if (!isDown) {
      this.sustainedNotes.clear();
    }
  }

  reset() {
    this.heldNotes.clear();
    this.sustainedNotes.clear();
    this.lastChordClusterAt = Number.NEGATIVE_INFINITY;
  }

  /**
   * Record an incoming note-on event (or chord cluster) and report whether
   * the caller should lift and re-press the sustain pedal before sounding it.
   *
   * @param {number | number[]} notes
   * @param {{ now?: number, splitMidi?: number, isSmartChord?: boolean }} [opts]
   * @returns {boolean}
   */
  onNoteOn(notes, opts = {}) {
    const noteList = normalizeNoteList(notes);
    if (noteList.length === 0) return false;

    const now =
      typeof opts.now === "number" && Number.isFinite(opts.now)
        ? opts.now
        : typeof performance !== "undefined"
          ? performance.now()
          : Date.now();
    const split =
      typeof opts.splitMidi === "number" && Number.isFinite(opts.splitMidi)
        ? opts.splitMidi
        : 60;

    let shouldRepedal = false;
    if (this.mode === "auto" && this.sustainedNotes.size > 0) {
      const inChordWindow = now - this.lastChordClusterAt <= this.chordWindowMs;
      if (!inChordWindow) {
        let hasLowerSustained = false;
        for (const n of this.sustainedNotes) {
          if (n < split) {
            hasLowerSustained = true;
            break;
          }
        }
        let hasLowerHeld = false;
        for (const n of this.heldNotes) {
          if (n < split) {
            hasLowerHeld = true;
            break;
          }
        }
        const incomingHasLower = noteList.some((n) => n < split);
        const incomingIsChord =
          Boolean(opts.isSmartChord) || noteList.length >= 2;

        // 1. Smart Chord tap or simultaneous multi-note chord dispatch
        // 2. New left-hand / bass chord root struck after lifting left hand
        // 3. Melody-only playing (no lower chord sustained/held) after lifting fingers
        if (
          incomingIsChord ||
          (incomingHasLower && !hasLowerHeld) ||
          (!hasLowerSustained && !hasLowerHeld && this.heldNotes.size === 0)
        ) {
          shouldRepedal = true;
        }
      }
    }

    if (shouldRepedal) {
      this.sustainedNotes.clear();
      this.lastChordClusterAt = now;
    } else if (this.heldNotes.size === 0) {
      this.lastChordClusterAt = now;
    }

    for (const n of noteList) {
      this.heldNotes.add(n);
      this.sustainedNotes.delete(n);
    }

    return shouldRepedal;
  }

  /**
   * Record released note(s), moving them into `sustainedNotes` while pedal is active.
   *
   * @param {number | number[]} notes
   * @param {{ sustainActive?: boolean }} [opts]
   */
  onNoteOff(notes, opts = {}) {
    const noteList = normalizeNoteList(notes);
    const sustainActive =
      opts.sustainActive !== undefined ? Boolean(opts.sustainActive) : this.isLatched();
    for (const n of noteList) {
      this.heldNotes.delete(n);
      if (sustainActive) {
        this.sustainedNotes.add(n);
      }
    }
  }
}

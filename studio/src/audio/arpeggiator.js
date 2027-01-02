/**
 * SOUNDGIG Live Groove Arpeggiator Engine
 * Features:
 * - Sub-millisecond Web Audio clock scheduling
 * - Tap Tempo & Master BPM synchronization
 * - Rhythmic Rates: 1/4, 1/8, 1/16, 1/8T (triplet), Gospel Swing
 * - Patterns: UP, DOWN, UP_DOWN, RANDOM, CHORD_STRUM, GOSPEL_ROLL
 * - Octave Range (1, 2, or 3 octaves) & Gate length control
 * - Real-time visual note callback for on-screen key illumination
 */

import { audioCore } from "./audio-core.js";
import { multiLayerEngine } from "./multi-layer-engine.js";
import { noteScheduler } from "./lookahead-scheduler.js";
import { rustBridge } from "./rust-native-bridge.js";

export const ARP_PATTERNS = {
  UP: "up",
  DOWN: "down",
  UP_DOWN: "up_down",
  RANDOM: "random",
  CHORD_STRUM: "chord_strum",
  GOSPEL_ROLL: "gospel_roll",
};

export const ARP_RATES = {
  "1/4": 1.0,
  "1/8": 0.5,
  "1/16": 0.25,
  "1/8T": 0.3333,
  "1/16T": 0.1667,
  "gospel_swing": 0.5,
};

const NATIVE_ARP_PATTERNS = new Set([
  "up",
  "down",
  "up_down",
  "random",
  "chord_strum",
  "gospel_roll",
]);
const NATIVE_ARP_RATES = new Set([
  "1/4",
  "1/8",
  "1/16",
  "1/8T",
  "1/16T",
  "gospel_swing",
]);
const ARP_PREFS_STORAGE_KEY = "soundgig_arp_prefs_v1";

export class Arpeggiator {
  constructor() {
    this.enabled = false;
    this.bpm = 120;
    const saved = this._loadPrefs();
    this.rate = saved.rate;
    this.pattern = saved.pattern;
    this.octaves = saved.octaves; // 1, 2, or 3 octaves
    this.gate = 0.75; // Note duration ratio (50% to 90%)
    this.swing = saved.swing; // Gospel swing offset ratio (0 to 0.75)

    this.heldNotes = new Set(); // Currently physically held MIDI notes
    this.currentSequence = [];
    this.seqIndex = 0;

    this.timerId = null;
    this.nextNoteTime = 0;
    this.activeArpNotes = new Map(); // midiNote -> release audio time

    this.onNoteTriggerCallback = null; // (midi, isPressed, vel) => {}
    this.onStateChangeCallback = null; // (enabled, bpm, rate, pattern) => {}
    this.onStepCallback = null; // (stepIndex, sequenceLength) => {}
    this._stateListeners = new Set();
    this._refill = null;
    this._visualTimers = [];
  }

  _loadPrefs() {
    const defaults = {
      rate: "1/8",
      pattern: ARP_PATTERNS.UP,
      octaves: 1,
      swing: 0.25,
    };
    try {
      if (typeof localStorage === "undefined") return defaults;
      const raw = localStorage.getItem(ARP_PREFS_STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return defaults;
      const rate =
        typeof parsed.rate === "string" && ARP_RATES[parsed.rate] !== undefined
          ? parsed.rate
          : defaults.rate;
      const pattern =
        typeof parsed.pattern === "string" &&
        Object.values(ARP_PATTERNS).includes(parsed.pattern)
          ? parsed.pattern
          : defaults.pattern;
      const octRaw = Number(parsed.octaves);
      const octaves = Number.isFinite(octRaw)
        ? Math.max(1, Math.min(3, Math.round(octRaw)))
        : defaults.octaves;
      const swingRaw = Number(parsed.swing);
      const swing = Number.isFinite(swingRaw)
        ? Math.max(0, Math.min(0.75, swingRaw))
        : defaults.swing;
      return { rate, pattern, octaves, swing };
    } catch {
      return defaults;
    }
  }

  _savePrefs() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(
        ARP_PREFS_STORAGE_KEY,
        JSON.stringify({
          rate: this.rate,
          pattern: this.pattern,
          octaves: this.octaves,
          swing: this.swing,
        }),
      );
    } catch {}
  }

  addStateChangeListener(listener) {
    if (typeof listener === "function") this._stateListeners.add(listener);
    return () => this._stateListeners.delete(listener);
  }

  _notifyStateChange() {
    if (this.onStateChangeCallback) {
      try {
        this.onStateChangeCallback(this.enabled, this.bpm, this.rate, this.pattern);
      } catch {}
    }
    for (const listener of this._stateListeners) {
      try {
        listener(this.enabled, this.bpm, this.rate, this.pattern);
      } catch {}
    }
  }

  isNativeDelegated() {
    return !!(
      rustBridge.enabled &&
      NATIVE_ARP_PATTERNS.has(this.pattern) &&
      NATIVE_ARP_RATES.has(this.rate)
    );
  }

  isNativeArpActive() {
    return !!(this.enabled && this.isNativeDelegated());
  }

  _syncNative() {
    if (rustBridge.enabled && typeof rustBridge.syncArp === "function") {
      rustBridge.syncArp(this);
    }
  }

  setEnabled(enabled) {
    const next = enabled !== undefined ? !!enabled : !this.enabled;
    if (this.enabled === next) return;
    this.enabled = next;

    if (!this.enabled) {
      if (this.isNativeDelegated()) {
        for (const item of this.heldNotes) {
          multiLayerEngine.noteOff(item.midi);
        }
        this.heldNotes.clear();
      }
      this.stop();
    } else if (this.isNativeDelegated()) {
      this.stop();
    } else if (this.heldNotes.size > 0) {
      this.start();
    }

    this._syncNative();

    this._notifyStateChange();
  }

  setBpm(bpm) {
    this.bpm = Math.max(40, Math.min(260, Math.round(bpm)));
    this._syncNative();
    this._notifyStateChange();
  }

  setRate(rateKey) {
    if (ARP_RATES[rateKey] !== undefined) {
      this.rate = rateKey;
      this._savePrefs();
      if (this.isNativeDelegated()) {
        this.stop();
      } else if (this.enabled && this.heldNotes.size > 0 && !this._refill) {
        this.start();
      }
      this._syncNative();
      this._notifyStateChange();
    }
  }

  setPattern(patternKey) {
    if (Object.values(ARP_PATTERNS).includes(patternKey)) {
      this.pattern = patternKey;
      this._savePrefs();
      this.rebuildSequence();
      if (this.isNativeDelegated()) {
        this.stop();
      } else if (this.enabled && this.heldNotes.size > 0 && !this._refill) {
        this.start();
      }
      this._syncNative();
      this._notifyStateChange();
    }
  }

  setOctaves(oct) {
    this.octaves = Math.max(1, Math.min(3, Math.round(oct)));
    this._savePrefs();
    this.rebuildSequence();
    this._syncNative();
  }

  setSwing(swing) {
    const num = Number(swing);
    this.swing = Number.isFinite(num) ? Math.max(0, Math.min(0.75, num)) : 0.25;
    this._savePrefs();
    this._syncNative();
  }

  /**
   * Called by keyboard/MIDI engine when a key is pressed
   */
  handleNoteOn(midiNote, velocity = 95) {
    // heldNotes stores objects, so `add` never dedupes: a re-strike (or two
    // physical keys snapped to the same pitch by scale lock) stacked entries
    // that one note-off could never drain, leaving size > 0 forever and the
    // arp running after every key was released.
    this._dropHeldNote(midiNote);
    this.heldNotes.add({ midi: midiNote, vel: velocity });
    this.rebuildSequence();

    if (this.isNativeDelegated()) {
      multiLayerEngine.noteOn(midiNote, velocity);
      return;
    }

    if (this.enabled && !this._refill) {
      this.start();
    }
  }

  /**
   * Called by keyboard/MIDI engine when a key is released
   */
  handleNoteOff(midiNote) {
    this._dropHeldNote(midiNote);

    if (this.isNativeDelegated()) {
      multiLayerEngine.noteOff(midiNote);
      return;
    }

    if (this.heldNotes.size === 0) {
      this.stop();
    } else {
      this.rebuildSequence();
    }
  }

  _dropHeldNote(midiNote) {
    for (const item of this.heldNotes) {
      if (item.midi === midiNote) this.heldNotes.delete(item);
    }
  }

  rebuildSequence() {
    if (this.heldNotes.size === 0) {
      this.currentSequence = [];
      this.seqIndex = 0;
      return;
    }

    const sortedNotes = Array.from(this.heldNotes).sort((a, b) => a.midi - b.midi);
    const expandedNotes = [];

    // Expand through octave range
    for (let oct = 0; oct < this.octaves; oct++) {
      sortedNotes.forEach(item => {
        const transposed = item.midi + oct * 12;
        if (transposed <= 108) {
          expandedNotes.push({ midi: transposed, vel: item.vel });
        }
      });
    }

    if (this.pattern === ARP_PATTERNS.UP) {
      this.currentSequence = expandedNotes;
    } else if (this.pattern === ARP_PATTERNS.DOWN) {
      this.currentSequence = [...expandedNotes].reverse();
    } else if (this.pattern === ARP_PATTERNS.UP_DOWN) {
      const up = [...expandedNotes];
      const down = expandedNotes.slice(1, -1).reverse();
      this.currentSequence = up.concat(down);
    } else if (this.pattern === ARP_PATTERNS.RANDOM) {
      this.currentSequence = expandedNotes;
    } else if (this.pattern === ARP_PATTERNS.CHORD_STRUM) {
      // Strum rolls the chord bottom-up with micro-offsets
      this.currentSequence = expandedNotes;
    } else if (this.pattern === ARP_PATTERNS.GOSPEL_ROLL) {
      // Gospel Roll: Root, Grace note (+2 or +3), 5th, Octave, 3rd
      const root = expandedNotes[0];
      const fifth = expandedNotes.find(n => n.midi === root.midi + 7) || expandedNotes[Math.min(1, expandedNotes.length - 1)];
      const grace = { midi: root.midi + 3, vel: Math.round(root.vel * 0.85) };
      this.currentSequence = [root, grace, fifth, ...expandedNotes.slice(1)];
    } else {
      this.currentSequence = expandedNotes;
    }

    if (this.seqIndex >= this.currentSequence.length) {
      this.seqIndex = 0;
    }
  }

  start() {
    this.stop(false);
    if (this.currentSequence.length === 0) return;

    const now = audioCore.now();
    this.nextNoteTime = now + 0.01;
    if (!this._refill) {
      this._refill = () => this.scheduleAhead();
    }
    noteScheduler.addRefill(this._refill);
    this.scheduleAhead();
    noteScheduler.start();
  }

  stop(clearHeld = true) {
    if (this._refill) {
      noteScheduler.removeRefill(this._refill);
      this._refill = null;
    }
    noteScheduler.discard("arp");
    if (clearHeld && rustBridge.enabled && typeof rustBridge.clearScheduled === "function") {
      rustBridge.clearScheduled();
    }
    this._visualTimers.forEach(t => clearTimeout(t));
    this._visualTimers = [];
    this.nextNoteTime = 0;

    // Silence any lingering arpeggiator notes and clear their visual pressed state
    for (const [midi] of this.activeArpNotes.entries()) {
      multiLayerEngine.noteOff(midi);
      if (this.onNoteTriggerCallback) {
        try { this.onNoteTriggerCallback(midi, false, 0); } catch (e) {}
      }
    }
    this.activeArpNotes.clear();
    if (clearHeld) {
      this.heldNotes.clear();
      this.currentSequence = [];
      this.seqIndex = 0;
    }
  }

  /**
   * Re-fill the lookahead queue with upcoming arp steps. Called once by start()
   * and then once per scheduler tick, so steps are placed up to
   * scheduleAheadSec away on the audio clock rather than fired "now" —
   * main-thread jank can no longer shift the audible time of each step.
   */
  scheduleAhead() {
    if (!this.enabled || this.currentSequence.length === 0) {
      return;
    }

    const now = audioCore.now();
    // Prevent catch-up note bursts if the main thread stalled or BPM changed
    if (this.nextNoteTime < now - 0.05) {
      this.nextNoteTime = now + 0.01;
    }
    const horizon = now + noteScheduler.scheduleAheadSec;
    const secondsPerBeat = 60.0 / this.bpm;
    let safety = 0;

    while (this.nextNoteTime < horizon && safety < 8) {
      let stepDuration = secondsPerBeat * (ARP_RATES[this.rate] || 0.5);

      // Apply Gospel Swing rhythm on alternate eighth/sixteenth beats
      const isSwingBeat = this.seqIndex % 2 === 1;
      if (this.rate === "gospel_swing" || isSwingBeat) {
        stepDuration += (isSwingBeat ? 1 : -1) * (stepDuration * this.swing * 0.4);
      }

      // Pick target note from sequence
      let target;
      let stepIndex = 0;
      if (this.pattern === ARP_PATTERNS.RANDOM) {
        stepIndex = Math.floor(Math.random() * this.currentSequence.length);
        target = this.currentSequence[stepIndex];
      } else {
        stepIndex = this.seqIndex % this.currentSequence.length;
        target = this.currentSequence[stepIndex];
        this.seqIndex = (this.seqIndex + 1) % this.currentSequence.length;
      }

      if (this.onStepCallback) {
        try {
          this.onStepCallback(stepIndex, this.currentSequence.length);
        } catch {}
      }

      if (target) {
        const midi = target.midi;
        const vel = target.vel || 95;
        const noteDuration = Math.max(0.06, stepDuration * this.gate);
        const when = this.nextNoteTime;

        // Trigger sound in multiLayerEngine at the exact audio-clock time
        noteScheduler.noteOn(midi, vel, when, "arp");
        noteScheduler.noteOff(midi, when + noteDuration, "arp");
        this.activeArpNotes.set(midi, when + noteDuration);

        // Visual note-on and paired note-off aligned to the step duration
        const delayMs = Math.max(0, (when - now) * 1000);
        const offDelayMs = Math.max(delayMs + 20, (when + noteDuration - now) * 1000);
        const visOnTimer = setTimeout(() => {
          if (this.enabled && this.onNoteTriggerCallback) {
            try { this.onNoteTriggerCallback(midi, true, vel); } catch (e) {}
          }
        }, delayMs);
        const visOffTimer = setTimeout(() => {
          if (this.activeArpNotes.get(midi) === when + noteDuration) {
            this.activeArpNotes.delete(midi);
          }
          if (this.onNoteTriggerCallback) {
            try { this.onNoteTriggerCallback(midi, false, 0); } catch (e) {}
          }
        }, offDelayMs);
        this._visualTimers.push(visOnTimer, visOffTimer);
      }

      this.nextNoteTime += stepDuration;
      safety++;
    }
  }
}

export const arpeggiator = new Arpeggiator();

// Exactly one registration — panic() runs hooks AND the window event.
if (typeof multiLayerEngine?.registerPanicHook === "function") {
  multiLayerEngine.registerPanicHook(() => arpeggiator.stop());
} else if (typeof window !== "undefined") {
  window.addEventListener("soundgig:panic", () => arpeggiator.stop());
}

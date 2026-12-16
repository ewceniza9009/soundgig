import { describe, it, expect } from "vitest";
import {
  KEYBOARD_SIZE_PRESETS,
  detectKeyboardSizeFromMidiName,
  foldNoteToRange,
  formatMidiRange,
  normalizeKeyRange,
} from "../src/utils/keyboard-range.js";
import { PianoTutorCanvas } from "../src/components/piano-tutor-canvas.js";

describe("Tutor Keyboard Range & Auto-Detection", () => {
  it("detects standard 25/37/49/61/76/88 key counts from USB MIDI names without false positives", () => {
    expect(detectKeyboardSizeFromMidiName("Keystation 49 MK3")).toBe(49);
    expect(detectKeyboardSizeFromMidiName("Launchkey 49 MK3 MIDI")).toBe(49);
    expect(detectKeyboardSizeFromMidiName("Akai MPK249")).toBe(49);
    expect(detectKeyboardSizeFromMidiName("LPK25")).toBe(25);
    expect(detectKeyboardSizeFromMidiName("Oxygen Pro 25")).toBe(25);
    expect(detectKeyboardSizeFromMidiName("Arturia KeyStep 37")).toBe(37);
    expect(detectKeyboardSizeFromMidiName("Komplete Kontrol S61 MK2")).toBe(61);
    expect(detectKeyboardSizeFromMidiName("Roland A-49")).toBe(49);
    expect(detectKeyboardSizeFromMidiName("Nord Stage 76")).toBe(76);
    expect(detectKeyboardSizeFromMidiName("Studiologic SL88 Grand")).toBe(88);

    // Must NOT misread unrelated model numbers
    expect(detectKeyboardSizeFromMidiName("Yamaha P-125")).toBeNull();
    expect(detectKeyboardSizeFromMidiName("DX7 MIDI")).toBeNull();
    expect(detectKeyboardSizeFromMidiName("USB MIDI Interface")).toBeNull();
    expect(detectKeyboardSizeFromMidiName("")).toBeNull();
  });

  it("octave-folds out-of-range notes into a 49-key range while preserving pitch class", () => {
    const { low, high } = KEYBOARD_SIZE_PRESETS[49]; // 36 (C2) .. 84 (C6)

    // Too low: A0 (21) -> A2 (45), C1 (24) -> C2 (36)
    const foldedLowA = foldNoteToRange(21, low, high);
    expect(foldedLowA).toBe(45);
    expect(foldedLowA % 12).toBe(21 % 12);

    const foldedLowC = foldNoteToRange(24, low, high);
    expect(foldedLowC).toBe(36);
    expect(foldedLowC % 12).toBe(0);

    // Too high: C7 (96) -> C6 (84), E7 (100) -> E5 (76)
    const foldedHighC = foldNoteToRange(96, low, high);
    expect(foldedHighC).toBe(84);
    expect(foldedHighC % 12).toBe(0);

    const foldedHighE = foldNoteToRange(100, low, high);
    expect(foldedHighE).toBe(76);
    expect(foldedHighE % 12).toBe(100 % 12);

    // Already in range: unchanged
    expect(foldNoteToRange(60, low, high)).toBe(60);
    expect(formatMidiRange(low, high)).toBe("49 (C2–C6)");
    expect(normalizeKeyRange({ low: 84, high: 36 })).toEqual({ keys: 49, low: 36, high: 84 });
  });

  it("PianoTutorCanvas folds out-of-range tiles and deduplicates octave-folded collisions in 'fold' mode", () => {
    const tutor = new PianoTutorCanvas(null, null, {
      keyRange: KEYBOARD_SIZE_PRESETS[49], // 36..84
      outOfRangeMode: "fold",
    });

    tutor.loadSong({
      durationMs: 10000,
      events: [
        { time: 500, note: 24, vel: 90, dur: 400 }, // C1 -> folds to C2 (36)
        { time: 500, note: 36, vel: 90, dur: 400 }, // C2 -> collides with folded C1, deduplicated!
        { time: 1000, note: 60, vel: 90, dur: 400 }, // C4 -> stays 60
        { time: 1500, note: 98, vel: 90, dur: 400 }, // D7 -> folds to D5 (74)
      ],
    });

    expect(tutor.events.map((e) => e.note)).toEqual([36, 60, 74]);
    expect(tutor.events.every((e) => e.note >= 36 && e.note <= 84)).toBe(true);
    expect(tutor.accompanimentEvents).toHaveLength(0);
  });

  it("PianoTutorCanvas moves out-of-range notes to accompaniment in 'auto' mode", () => {
    const tutor = new PianoTutorCanvas(null, null, {
      keyRange: KEYBOARD_SIZE_PRESETS[49], // 36..84
      outOfRangeMode: "auto",
    });

    tutor.loadSong({
      durationMs: 10000,
      events: [
        { time: 500, note: 24, vel: 90, dur: 400 }, // below 36 -> accompaniment
        { time: 1000, note: 60, vel: 90, dur: 400 }, // in range -> practiced
        { time: 1500, note: 98, vel: 90, dur: 400 }, // above 84 -> accompaniment
      ],
    });

    expect(tutor.events.map((e) => e.note)).toEqual([60]);
    expect(tutor.accompanimentEvents.map((e) => e.note)).toEqual([24, 98]);
  });
});

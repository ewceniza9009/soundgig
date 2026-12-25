import { describe, it, expect, vi } from "vitest";
import { SmartSustainController } from "../src/midi/smart-sustain.js";
import { qwertyKeyboard } from "../src/midi/qwerty-keyboard.js";
import { multiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { synthEngine } from "../src/audio/synth-engine.js";

describe("SmartSustainController", () => {
  it("cycles off -> auto -> hold -> off and clears sustained notes on off", () => {
    const sc = new SmartSustainController();
    expect(sc.mode).toBe("off");
    expect(sc.isLatched()).toBe(false);

    expect(sc.cycleMode()).toBe("auto");
    expect(sc.isLatched()).toBe(true);

    sc.onNoteOn(48, { now: 0 });
    sc.onNoteOff(48);
    expect(sc.sustainedNotes.has(48)).toBe(true);

    expect(sc.cycleMode()).toBe("hold");
    expect(sc.isLatched()).toBe(true);
    expect(sc.sustainedNotes.has(48)).toBe(true);

    expect(sc.cycleMode()).toBe("off");
    expect(sc.isLatched()).toBe(false);
    expect(sc.sustainedNotes.size).toBe(0);
  });

  it("re-pedals once on a new 3-finger chord change in AUTO mode", () => {
    const sc = new SmartSustainController({ chordWindowMs: 80 });
    sc.setMode("auto");

    // Chord 1: C3 + E3 + G3 within 40 ms
    expect(sc.onNoteOn(48, { now: 100 })).toBe(false);
    expect(sc.onNoteOn(52, { now: 120 })).toBe(false);
    expect(sc.onNoteOn(55, { now: 140 })).toBe(false);
    sc.onNoteOff([48, 52, 55]);

    // Chord 2: F3 + A3 + C4 within 40 ms, 500 ms later
    expect(sc.onNoteOn(53, { now: 640 })).toBe(true);
    expect(sc.onNoteOn(57, { now: 660 })).toBe(false);
    expect(sc.onNoteOn(60, { now: 680 })).toBe(false);
    sc.onNoteOff([53, 57, 60]);

    expect([...sc.sustainedNotes].sort((a, b) => a - b)).toEqual([53, 57, 60]);
  });

  it("protects sustained left-hand chord while playing right-hand melody notes", () => {
    const sc = new SmartSustainController({ chordWindowMs: 80 });
    sc.setMode("auto");

    // Left-hand chord C3 + G3
    sc.onNoteOn(48, { now: 0 });
    sc.onNoteOn(55, { now: 15 });
    sc.onNoteOff([48, 55]);

    // Right-hand melody (>= 60): must NOT kill the left-hand chord
    expect(sc.onNoteOn(64, { now: 300 })).toBe(false);
    sc.onNoteOff(64);
    expect(sc.onNoteOn(67, { now: 600 })).toBe(false);
    sc.onNoteOff(67);
    expect(sc.onNoteOn(69, { now: 900 })).toBe(false);
    sc.onNoteOff(69);

    expect(sc.sustainedNotes.has(48)).toBe(true);
    expect(sc.sustainedNotes.has(55)).toBe(true);

    // New left-hand root F3: MUST re-pedal cleanly
    expect(sc.onNoteOn(53, { now: 1200 })).toBe(true);
    expect(sc.sustainedNotes.size).toBe(0);
    expect(sc.heldNotes.has(53)).toBe(true);
  });

  it("respects custom splitMidi when classifying lower chord vs upper melody", () => {
    const sc = new SmartSustainController({ chordWindowMs: 80 });
    sc.setMode("auto");

    // With splitMidi = 55, MIDI 50 is lower (chord zone), MIDI 57 is upper (melody zone)
    sc.onNoteOn(50, { now: 0, splitMidi: 55 });
    sc.onNoteOff(50);

    expect(sc.onNoteOn(57, { now: 300, splitMidi: 55 })).toBe(false);
    sc.onNoteOff(57);
    expect(sc.sustainedNotes.has(50)).toBe(true);

    expect(sc.onNoteOn(53, { now: 600, splitMidi: 55 })).toBe(true);
  });

  it("re-pedals lifted solo melody notes on long patches while keeping fast intervals together", () => {
    const sc = new SmartSustainController({ chordWindowMs: 80 });
    sc.setMode("auto");

    // Single right-hand notes with no lower chord sustained
    expect(sc.onNoteOn(72, { now: 0 })).toBe(false);
    sc.onNoteOff(72);
    expect(sc.onNoteOn(74, { now: 300 })).toBe(true);
    sc.onNoteOff(74);
    expect(sc.onNoteOn(76, { now: 600 })).toBe(true);
    // Fast harmonic interval within 40 ms stays together (no re-pedal on second note)
    expect(sc.onNoteOn(79, { now: 640 })).toBe(false);
    sc.onNoteOff([76, 79]);
    expect([...sc.sustainedNotes].sort((a, b) => a - b)).toEqual([76, 79]);
  });

  it("always re-pedals on Smart Chord triggers in AUTO mode", () => {
    const sc = new SmartSustainController({ chordWindowMs: 80 });
    sc.setMode("auto");

    expect(sc.onNoteOn([48, 60, 64, 67, 71], { now: 0, isSmartChord: true })).toBe(false);
    sc.onNoteOff([48, 60, 64, 67, 71]);

    // Even when a higher voicing starts >= 60, Smart Chord re-pedals cleanly
    expect(sc.onNoteOn([60, 64, 67, 71], { now: 500, isSmartChord: true })).toBe(true);
  });

  it("never auto-re-pedals in HOLD or OFF modes", () => {
    const sc = new SmartSustainController({ chordWindowMs: 80 });
    sc.setMode("hold");
    sc.onNoteOn([48, 52, 55], { now: 0 });
    sc.onNoteOff([48, 52, 55]);
    expect(sc.onNoteOn([53, 57, 60], { now: 500, isSmartChord: true })).toBe(false);
    expect(sc.sustainedNotes.has(48)).toBe(true);

    sc.setMode("off");
    expect(sc.sustainedNotes.size).toBe(0);
    sc.onNoteOn(48, { now: 600 });
    sc.onNoteOff(48);
    expect(sc.sustainedNotes.size).toBe(0);
    expect(sc.onNoteOn(53, { now: 900 })).toBe(false);
  });

  it("clears sustained notes on reset() and onSustainPedalChange(false)", () => {
    const sc = new SmartSustainController();
    sc.setMode("auto");
    sc.onNoteOn(48, { now: 0 });
    sc.onNoteOff(48);
    expect(sc.sustainedNotes.size).toBe(1);

    sc.onSustainPedalChange(false);
    expect(sc.sustainedNotes.size).toBe(0);

    sc.onNoteOn(50, { now: 200 });
    sc.onNoteOff(50);
    sc.reset();
    expect(sc.heldNotes.size).toBe(0);
    expect(sc.sustainedNotes.size).toBe(0);
  });

  it("keeps AUTO SUS active when onSustainForceOffCallback fires during smart re-pedal", () => {
    const calls = [];
    const prevCallback = multiLayerEngine.onSustainForceOffCallback;
    const mlSpy = vi
      .spyOn(multiLayerEngine, "setSustainPedal")
      .mockImplementation((down) => {
        calls.push(!!down);
        if (!down && multiLayerEngine.onSustainForceOffCallback) {
          multiLayerEngine.onSustainForceOffCallback();
        }
      });
    const sySpy = vi
      .spyOn(synthEngine, "setSustainPedal")
      .mockImplementation(() => {});

    // Mirror VirtualKeyboard's guarded force-off callback
    multiLayerEngine.onSustainForceOffCallback = () => {
      if (qwertyKeyboard._isRepedaling) return;
      qwertyKeyboard.smartSustain.reset();
      qwertyKeyboard.sustainPedal = false;
      qwertyKeyboard.sustainLatched = false;
    };

    try {
      qwertyKeyboard.smartSustain.reset();
      qwertyKeyboard.setSustainMode("auto");
      expect(qwertyKeyboard.sustainMode).toBe("auto");

      // Play and release chord 1
      qwertyKeyboard.prepareSmartSustainForNotes([48, 52, 55], { now: 100 });
      qwertyKeyboard.notifySmartSustainNoteOff([48, 52, 55]);

      calls.length = 0;
      // Strike chord 2 -> triggers re-pedal (false -> true) without turning AUTO SUS off
      const repedaled = qwertyKeyboard.prepareSmartSustainForNotes([53, 57, 60], {
        now: 600,
      });
      expect(repedaled).toBe(true);
      expect(calls).toEqual([false, true]);
      expect(qwertyKeyboard.sustainMode).toBe("auto");
      expect(qwertyKeyboard.sustainLatched).toBe(true);
      expect(qwertyKeyboard.sustainPedal).toBe(true);
      expect(qwertyKeyboard._isRepedaling).toBe(false);

      // Force-off OUTSIDE re-pedal (e.g. preset switch) still clears AUTO SUS
      multiLayerEngine.onSustainForceOffCallback();
      expect(qwertyKeyboard.sustainMode).toBe("off");
      expect(qwertyKeyboard.sustainLatched).toBe(false);
    } finally {
      multiLayerEngine.onSustainForceOffCallback = prevCallback;
      mlSpy.mockRestore();
      sySpy.mockRestore();
      qwertyKeyboard.smartSustain.reset();
      qwertyKeyboard.sustainPedal = false;
    }
  });
});

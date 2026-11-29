import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { audioCore } from "../src/audio/audio-core.js";
import { multiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { noteScheduler } from "../src/audio/lookahead-scheduler.js";
import { Arpeggiator } from "../src/audio/arpeggiator.js";

describe("Arpeggiator — never mutes notes & works on monotonic native clock", () => {
  let arp;
  let fakeNowSec;
  let origNow;
  let origNoteOn;
  let origNoteOff;
  let noteOns;
  let noteOffs;

  beforeEach(() => {
    vi.useFakeTimers();
    fakeNowSec = 50.0;
    noteOns = [];
    noteOffs = [];

    origNow = audioCore.now.bind(audioCore);
    audioCore.now = () => fakeNowSec;

    origNoteOn = multiLayerEngine.noteOn.bind(multiLayerEngine);
    origNoteOff = multiLayerEngine.noteOff.bind(multiLayerEngine);
    multiLayerEngine.noteOn = (note, vel, when) => {
      noteOns.push({ note, vel, when });
    };
    multiLayerEngine.noteOff = (note, when) => {
      noteOffs.push({ note, when });
    };

    arp = new Arpeggiator();
  });

  afterEach(() => {
    arp.setEnabled(false);
    noteScheduler.stop();
    audioCore.now = origNow;
    multiLayerEngine.noteOn = origNoteOn;
    multiLayerEngine.noteOff = origNoteOff;
    vi.useRealTimers();
  });

  it("plays arpeggiated notes when enabled and keys are held (even without AudioContext)", () => {
    arp.setEnabled(true);
    arp.handleNoteOn(60, 100);
    arp.handleNoteOn(64, 100);
    arp.handleNoteOn(67, 100);

    // Advance 900ms at 120 BPM (1/8 note = 250ms) -> must trigger multiple arp steps
    for (let i = 0; i < 36; i++) {
      fakeNowSec += 0.025;
      vi.advanceTimersByTime(25);
    }

    expect(noteOns.length).toBeGreaterThanOrEqual(3);
    expect(noteOns.map((e) => e.note)).toContain(60);
    expect(noteOns.map((e) => e.note)).toContain(64);
    expect(noteOns.map((e) => e.note)).toContain(67);

    // Releasing all keys stops the arpeggiator cleanly
    arp.handleNoteOff(60);
    arp.handleNoteOff(64);
    arp.handleNoteOff(67);
    const countAtStop = noteOns.length;

    for (let i = 0; i < 20; i++) {
      fakeNowSec += 0.025;
      vi.advanceTimersByTime(25);
    }
    expect(noteOns.length).toBe(countAtStop);
  });
});

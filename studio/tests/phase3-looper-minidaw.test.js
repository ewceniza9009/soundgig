import { describe, it, expect, beforeEach } from "vitest";
import { ClipLooper } from "../src/components/looper.js";

if (typeof globalThis.document === "undefined") {
  globalThis.document = {
    hidden: false,
    getElementById: () => null,
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => ({
      setAttribute() {},
      addEventListener() {},
      classList: { add() {}, remove() {}, toggle() {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      innerHTML: "",
    }),
    body: { appendChild() {} },
  };
}

describe("Phase 3 — Looper Mini-DAW (Quantize, Piano-Roll API & Scenes)", () => {
  let looper;

  beforeEach(() => {
    looper = new ClipLooper("nonexistent-container", { bpm: 120 });
    const t0 = looper.tracks[0];
    t0.state = "stopped";
    t0.loopLen = 2.0;
    t0.events = [
      { type: "on", note: 60, velocity: 100, time: 0.14 }, // near 0.125 (1/16 at 120bpm)
      { type: "off", note: 60, time: 0.39 }, // dur = 0.25s
      { type: "on", note: 64, velocity: 90, time: 0.52 }, // near 0.5
      { type: "off", note: 64, time: 0.77 },
    ];
    looper.tracks[1].state = "stopped";
    looper.tracks[1].loopLen = 2.0;
    looper.tracks[1].events = [
      { type: "on", note: 67, velocity: 85, time: 0.0 },
      { type: "off", note: 67, time: 0.5 },
    ];
  });

  it("quantizes off-grid notes to 1/16 and 1/8 while preserving durations", () => {
    const res16 = looper.quantizeTrack(0, "1/16");
    expect(res16.ok).toBe(true);
    expect(res16.count).toBe(2);
    const notes16 = looper.getTrackNotes(0);
    expect(notes16[0].startSec).toBeCloseTo(0.125, 3);
    expect(notes16[0].durationSec).toBeCloseTo(0.25, 3);
    expect(notes16[1].startSec).toBeCloseTo(0.5, 3);

    const res8 = looper.quantizeTrack(0, "1/8");
    expect(res8.ok).toBe(true);
    const notes8 = looper.getTrackNotes(0);
    expect(notes8[0].startSec).toBeCloseTo(0.25, 3);
  });

  it("supports getTrackNotes, updateTrackNote (clamp & nudge), and deleteTrackNote", () => {
    const notes = looper.getTrackNotes(0);
    expect(notes).toHaveLength(2);
    expect(notes[0].note).toBe(60);

    looper.updateTrackNote(0, notes[0].index, { velocity: 150, startSec: 0.25 });
    const updated = looper.getTrackNotes(0);
    const c4 = updated.find((n) => n.note === 60);
    expect(c4.velocity).toBe(127);
    expect(c4.startSec).toBeCloseTo(0.25, 3);
    expect(c4.durationSec).toBeCloseTo(0.25, 3);

    looper.deleteTrackNote(0, c4.index);
    const afterDel = looper.getTrackNotes(0);
    expect(afterDel).toHaveLength(1);
    expect(afterDel[0].note).toBe(64);
    expect(looper.tracks[0].events.some((e) => e.note === 60)).toBe(false);
  });

  it("saves and recalls song section scenes (A/B) without losing events", () => {
    looper.tracks[0].muted = false;
    looper.tracks[1].muted = true;
    looper.saveScene("A");

    looper.tracks[0].muted = true;
    looper.tracks[1].muted = false;
    looper.saveScene("B");

    looper.recallScene("A");
    expect(looper.activeScene).toBe("A");
    expect(looper.tracks[0].muted).toBe(false);
    expect(looper.tracks[1].muted).toBe(true);

    looper.recallScene("B");
    expect(looper.activeScene).toBe("B");
    expect(looper.tracks[0].muted).toBe(true);
    expect(looper.tracks[1].muted).toBe(false);
    expect(looper.tracks[0].events.length).toBeGreaterThan(0);
  });
});

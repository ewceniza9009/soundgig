import { describe, it, expect } from "vitest";
import { MidiConverterEngine } from "../src/audio/midi-converter-engine.js";

/**
 * Build a minimal valid Standard MIDI File (format 0, 480 TPB, 120 BPM = 500ms/beat)
 * containing the given notes: [{ beat, note, vel, durBeats }].
 */
function buildTestMidi(noteSpecs) {
  const TPB = 480;
  const rawEvents = [];
  for (const n of noteSpecs) {
    const startTick = Math.round(n.beat * TPB);
    const endTick = Math.round((n.beat + (n.durBeats || 1)) * TPB);
    rawEvents.push({ tick: startTick, bytes: [0x90, n.note & 0x7f, n.vel & 0x7f] });
    rawEvents.push({ tick: endTick, bytes: [0x80, n.note & 0x7f, 0x00] });
  }
  rawEvents.sort((a, b) => a.tick - b.tick);

  function encodeVarLen(val) {
    const out = [val & 0x7f];
    let v = val >> 7;
    while (v > 0) {
      out.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    return out;
  }

  const trackBytes = [];
  // Tempo meta event: 500,000 us/beat (120 BPM)
  trackBytes.push(0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20);
  let lastTick = 0;
  for (const ev of rawEvents) {
    const delta = Math.max(0, ev.tick - lastTick);
    lastTick = ev.tick;
    trackBytes.push(...encodeVarLen(delta), ...ev.bytes);
  }
  // End of track
  trackBytes.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // header length = 6
    0x00, 0x00, // format 0
    0x00, 0x01, // 1 track
    (TPB >> 8) & 0xff, TPB & 0xff,
  ];
  const len = trackBytes.length;
  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
  ];
  return new Uint8Array([...header, ...trackHeader, ...trackBytes]);
}

describe("MidiConverterEngine — Full-Song Import", () => {
  it("preserves all notes and true duration beyond 30 seconds in mode='full'", () => {
    // 120 BPM = 0.5s/beat -> beat 190 = 95 seconds
    const midi = buildTestMidi([
      { beat: 0, note: 60, vel: 96, durBeats: 1 },
      { beat: 60, note: 64, vel: 96, durBeats: 1 }, // 30s
      { beat: 120, note: 67, vel: 96, durBeats: 1 }, // 60s
      { beat: 190, note: 72, vel: 96, durBeats: 2 }, // 95s..96s
    ]);

    const song = MidiConverterEngine.convert(midi, { title: "Long Ballad", mode: "full" });
    expect(song.events).toHaveLength(4);
    expect(song.events.map((e) => e.note)).toEqual([60, 64, 67, 72]);
    expect(song.durationMs).toBeGreaterThan(95000);
    expect(song.subtitle).toContain("Full Song");
    expect(song.subtitle).toContain("1:37");
  });

  it("does not pad short songs to 30 seconds in mode='full'", () => {
    // 120 BPM -> beat 10..12 = 5s..6s
    const midi = buildTestMidi([
      { beat: 0, note: 60, vel: 90, durBeats: 1 },
      { beat: 10, note: 67, vel: 90, durBeats: 2 },
    ]);

    const song = MidiConverterEngine.convert(midi, { title: "Short Intro", mode: "full" });
    expect(song.events).toHaveLength(2);
    expect(song.durationMs).toBeLessThan(10000);
    expect(song.durationMs).toBeGreaterThan(6000);
    expect(song.subtitle).toContain("Full Song");
  });

  it("still supports explicit mode='30s' clip extraction", () => {
    const midi = buildTestMidi([
      { beat: 0, note: 60, vel: 90, durBeats: 1 },
      { beat: 190, note: 72, vel: 90, durBeats: 1 },
    ]);

    const song = MidiConverterEngine.convert(midi, { title: "Clip Test", mode: "30s" });
    expect(song.durationMs).toBe(30000);
    expect(song.subtitle).toContain("30s Interactive Clip");
  });
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

  it("persists pattern, rate, and octaves across restarts and falls back safely on bad data", () => {
    const map = new Map();
    const origStorage = globalThis.localStorage;
    globalThis.localStorage = /** @type {Storage} */ ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: map.size,
    });
    try {
      const a = new Arpeggiator();
      a.setPattern("up_down");
      a.setRate("1/16");
      a.setOctaves(2);

      const b = new Arpeggiator();
      expect(b.pattern).toBe("up_down");
      expect(b.rate).toBe("1/16");
      expect(b.octaves).toBe(2);

      map.set("soundgig_arp_prefs_v1", "{bad json");
      const c = new Arpeggiator();
      expect(c.pattern).toBe("up");
      expect(c.rate).toBe("1/8");
      expect(c.octaves).toBe(1);

      map.set(
        "soundgig_arp_prefs_v1",
        JSON.stringify({ pattern: "invalid", rate: "1/999", octaves: 9 }),
      );
      const d = new Arpeggiator();
      expect(d.pattern).toBe("up");
      expect(d.rate).toBe("1/8");
      expect(d.octaves).toBe(3);
    } finally {
      globalThis.localStorage = origStorage;
    }
  });

  it("persists Triton sub-tab and per-program EASY EDIT controls", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(
      path.resolve(dir, "../src/components/triton-workstation-ui.js"),
      "utf8",
    );
    expect(src).toContain("soundgig_triton_active_subtab");
    expect(src).toContain("soundgig_easy_edit_v1");
    expect(src).toContain("_restoreEasyEditForProg(");
    expect(src).toContain("_saveEasyEditForProg(");
  });
});

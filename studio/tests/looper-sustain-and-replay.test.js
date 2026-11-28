import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { audioCore } from "../src/audio/audio-core.js";
import { multiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { ClipLooper } from "../src/components/looper.js";

describe("Session Clip Looper — sustain capture, infinite looping & replay", () => {
  let looper;
  let played;
  let stopped;
  let fakeNowSec;
  let origNow;
  let origPcm;

  beforeEach(() => {
    vi.useFakeTimers();
    played = [];
    stopped = [];
    fakeNowSec = 100.0;

    origNow = audioCore.now.bind(audioCore);
    audioCore.now = () => fakeNowSec;

    origPcm = multiLayerEngine.pcmEngine;
    multiLayerEngine.activeSingleInst = "acoustic_grand_piano";
    multiLayerEngine.isCombiMode = false;
    multiLayerEngine.isTritonVaMode = false;
    multiLayerEngine.sustainPedalActive = false;
    multiLayerEngine.pcmEngine = {
      decodedBuffers: new Map([["acoustic_grand_piano", {}]]),
      setLooperTrackFx: vi.fn(),
      setLooperTrackGain: vi.fn(),
      setLooperTrackSustain: vi.fn(),
      pinLooperInstruments: vi.fn(),
      unpinLooperInstruments: vi.fn(),
      clearLooperTrack: vi.fn(),
      playLooperNote: (trackId, slot, inst, note, vel, gain, when) => {
        played.push({ trackId, inst, note, vel, at: fakeNowSec, when });
        return true;
      },
      stopLooperNote: (trackId, slot, inst, note, when) => {
        stopped.push({ trackId, inst, note, at: fakeNowSec, when });
      },
    };

    globalThis.document = {
      getElementById: () => null,
    };
    looper = new ClipLooper("test-looper-root", {
      bpm: 120,
      countInBars: 0,
      snapToBeats: false,
      startLeadSec: 0.05,
    });
  });

  afterEach(() => {
    if (looper) looper.stopAllPlayback();
    audioCore.now = origNow;
    multiLayerEngine.pcmEngine = origPcm;
    vi.useRealTimers();
  });

  it("holds notes released while sustain is down until sustain pedal releases", () => {
    const resolved = looper._resolvePlaybackEvents(
      [
        { type: "sustain", down: true, time: 0.0 },
        { type: "on", note: 60, vel: 100, time: 0.1 },
        { type: "on", note: 64, vel: 100, time: 0.1 },
        { type: "off", note: 60, time: 0.25 },
        { type: "off", note: 64, time: 0.25 },
        { type: "sustain", down: false, time: 1.8 },
      ],
      2.0,
      true,
    );

    const offs = resolved.filter((e) => e.type === "off");
    expect(offs).toHaveLength(2);
    // Neither note should be released at 0.25s; both must release at 1.8s when sustain lifts.
    expect(offs.every((e) => Math.abs(e.time - 1.8) < 1e-6)).toBe(true);
  });

  it("holds sustained notes to the loop seam if sustain is still down at STOP", () => {
    const resolved = looper._resolvePlaybackEvents(
      [
        { type: "sustain", down: true, time: 0.0 },
        { type: "on", note: 67, vel: 95, time: 0.1 },
        { type: "off", note: 67, time: 0.2 },
      ],
      2.0,
      true,
    );

    const offs = resolved.filter((e) => e.type === "off");
    expect(offs).toHaveLength(1);
    expect(offs[0].note).toBe(67);
    expect(offs[0].time).toBeCloseTo(2.0 - looper.seamGuardSec, 4);
  });

  it("loops across multiple iterations and replays cleanly when paused and resumed later", () => {
    // Record a 1.0s clip with sustain held
    multiLayerEngine.sustainPedalActive = true;
    looper.toggleRecord(0); // starts immediately (countInBars = 0)

    fakeNowSec += 0.1;
    looper.tracks[0].events.push({ type: "on", note: 60, vel: 100, time: 0.1 });
    fakeNowSec += 0.15;
    looper.tracks[0].events.push({ type: "off", note: 60, time: 0.25 });
    fakeNowSec += 0.55;
    looper.tracks[0].events.push({ type: "sustain", down: false, time: 0.8 });
    fakeNowSec += 0.2; // elapsed = 1.0s

    looper.stopRecording(0); // transitions to playing
    expect(looper.tracks[0].state).toBe("playing");

    // Advance through 2 full iterations (2.3s total)
    const stepAdvance = (ms) => {
      const steps = Math.ceil(ms / 25);
      for (let i = 0; i < steps; i++) {
        fakeNowSec += 0.025;
        vi.advanceTimersByTime(25);
      }
    };

    stepAdvance(2300);
    // Must have looped at least twice (not stopped after 1 iteration!)
    expect(played.length).toBeGreaterThanOrEqual(2);
    expect(stopped.length).toBeGreaterThanOrEqual(2);

    // Pause the track
    looper.togglePlay(0);
    expect(looper.tracks[0].state).toBe("stopped");
    const playedAtPause = played.length;

    // Wait 5 seconds while paused — ZERO ghost notes may fire
    stepAdvance(5000);
    expect(played.length).toBe(playedAtPause);

    // Press PLAY again later — must replay cleanly!
    looper.togglePlay(0);
    expect(looper.tracks[0].state).toBe("playing");
    stepAdvance(1300);
    expect(played.length).toBeGreaterThan(playedAtPause);
  });
});

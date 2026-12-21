import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { audioCore } from "../src/audio/audio-core.js";
import { multiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { ClipLooper, LOOPER_TRACK_COUNT } from "../src/components/looper.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PCM_ENGINE_PATH = path.resolve(__dirname, "../src/audio/native-pcm-engine.js");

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

  it("supports 12 synchronized tracks and records/plays cleanly on track 12 (index 11)", () => {
    expect(LOOPER_TRACK_COUNT).toBe(12);
    expect(looper.tracks).toHaveLength(12);

    const pcmSrc = fs.readFileSync(PCM_ENGINE_PATH, "utf8");
    expect(pcmSrc).toContain("const MAX_LOOPER_TRACKS = 12;");

    looper.toggleRecord(11);
    fakeNowSec += 0.1;
    looper.tracks[11].events.push({ type: "on", note: 62, vel: 100, time: 0.1 });
    fakeNowSec += 0.3;
    looper.tracks[11].events.push({ type: "off", note: 62, time: 0.4 });
    fakeNowSec += 0.6;
    looper.stopRecording(11);

    expect(looper.tracks[11].state).toBe("playing");
    vi.advanceTimersByTime(1100);
    expect(played.some((e) => e.trackId === 11 && e.note === 62)).toBe(true);
  });

  it("hardening: rejects zero-note sustain-only ghost clips, captures downbeat pre-roll, mutes in phase, and bounds-checks invalid IDs", () => {
    // 1. Sustain-only clip with 0 note-on events resets to empty
    looper.toggleRecord(1);
    looper.tracks[1].events.push({ type: "sustain", down: true, time: 0.1 });
    fakeNowSec += 0.5;
    looper.stopRecording(1);
    expect(looper.tracks[1].state).toBe("empty");
    expect(looper.tracks[1].events).toHaveLength(0);

    // 2. Downbeat pre-roll (-30ms) clamps cleanly to time=0 instead of dropping
    looper.toggleRecord(2);
    fakeNowSec -= 0.03;
    looper._captureEvent({ type: "on", note: 64, vel: 95 });
    expect(looper.tracks[2].events.some((e) => e.type === "on" && e.note === 64 && e.time === 0)).toBe(true);
    fakeNowSec += 0.6;
    looper._captureEvent({ type: "off", note: 64 });
    fakeNowSec += 0.5;
    looper.stopRecording(2);
    expect(looper.tracks[2].state).toBe("playing");

    // 3. Per-track Mute stops audio triggers without stopping loop phase
    const beforeMute = played.length;
    looper.toggleMute(2);
    expect(looper.tracks[2].muted).toBe(true);
    for (let i = 0; i < 60; i++) {
      fakeNowSec += 0.025;
      vi.advanceTimersByTime(25);
    }
    expect(played.length).toBe(beforeMute);
    looper.toggleMute(2);
    for (let i = 0; i < 60; i++) {
      fakeNowSec += 0.025;
      vi.advanceTimersByTime(25);
    }
    expect(played.length).toBeGreaterThan(beforeMute);

    // 4. Out-of-bounds track IDs are safe no-ops & stopAllPlayback cancels active count-ins
    expect(() => looper.toggleRecord(-1)).not.toThrow();
    expect(() => looper.togglePlay(99)).not.toThrow();
    expect(() => looper.toggleMute(42)).not.toThrow();
    expect(() => looper.clearTrack(-5)).not.toThrow();

    looper.countInBars = 1;
    looper.toggleRecord(3);
    expect(looper.tracks[3].state).toBe("counting");
    looper.stopAllPlayback();
    expect(looper.tracks[3].state).toBe("empty");
    expect(looper.tracks[3].countIn).toBeNull();
  });

  it("supports WAIT first-note auto-start mode, mode cycling, and armed cancel", () => {
    const waitLooper = new ClipLooper("test-wait-looper", {
      bpm: 120,
      snapToBeats: false,
      startLeadSec: 0.05,
    });
    expect(waitLooper.countInMode).toBe("wait");
    expect(waitLooper._countInLabel()).toBe("WAIT");

    // Cycle WAIT -> OFF -> 1B -> WAIT
    waitLooper._cycleCountInMode();
    expect(waitLooper.countInMode).toBe("off");
    expect(waitLooper.countInBars).toBe(0);
    waitLooper._cycleCountInMode();
    expect(waitLooper.countInMode).toBe("1b");
    expect(waitLooper.countInBars).toBe(1);
    waitLooper._cycleCountInMode();
    expect(waitLooper.countInMode).toBe("wait");
    expect(waitLooper.countInBars).toBe(0);

    // Arm track 0: waits silently with no recording started
    waitLooper.toggleRecord(0);
    expect(waitLooper.armedTrackId).toBe(0);
    expect(waitLooper.recordingTrackId).toBeNull();
    expect(waitLooper.tracks[0].state).toBe("armed");

    // Stray sustain or note-off before first note-on does NOT trigger recording
    fakeNowSec = 102.0;
    waitLooper._captureEvent({ type: "sustain", down: true, time: 0 });
    waitLooper._captureEvent({ type: "off", note: 60, time: 0 });
    expect(waitLooper.armedTrackId).toBe(0);
    expect(waitLooper.tracks[0].state).toBe("armed");

    // First note-on triggers recording immediately and captures at t=0
    fakeNowSec = 103.5;
    waitLooper._captureEvent({ type: "on", note: 60, vel: 100, time: 0 });
    expect(waitLooper.armedTrackId).toBeNull();
    expect(waitLooper.recordingTrackId).toBe(0);
    expect(waitLooper.tracks[0].state).toBe("recording");
    expect(waitLooper.recordStartTime).toBe(103.5);
    const firstOn = waitLooper.tracks[0].events.find((e) => e.type === "on");
    expect(firstOn).toBeTruthy();
    expect(firstOn.time).toBe(0);

    // Cleanly cancel when armed
    waitLooper.stopRecording(0);
    waitLooper.toggleRecord(1);
    expect(waitLooper.armedTrackId).toBe(1);
    waitLooper.toggleRecord(1);
    expect(waitLooper.armedTrackId).toBeNull();
    expect(waitLooper.tracks[1].state).toBe("empty");

    waitLooper.stopAllPlayback();
  });
});

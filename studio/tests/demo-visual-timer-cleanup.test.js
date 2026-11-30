import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { audioCore } from "../src/audio/audio-core.js";
import { MultiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { synthEngine } from "../src/audio/synth-engine.js";

describe("Demo visual timers — cancelled at panic boundaries", () => {
  let engine;
  let originalNow;
  let originalEnsureRunning;
  let originalSynthCallback;

  beforeEach(() => {
    vi.useFakeTimers();

    originalNow = audioCore.now.bind(audioCore);
    originalEnsureRunning = audioCore.ensureRunning.bind(audioCore);
    originalSynthCallback = synthEngine.onNoteChangeCallback;

    audioCore.now = () => 10;
    audioCore.ensureRunning = () => {};
    synthEngine.onNoteChangeCallback = null;

    engine = new MultiLayerEngine();
    engine.isCombiMode = false;
    engine.isSplitMode = false;
    engine.isTritonVaMode = false;
    engine.isSynthMode = false;
    engine.settings = { ...engine.settings, heldNoteSec: 0 };
    engine.pcmEngine = {
      playNote: vi.fn(),
      stopNote: vi.fn(),
      allNotesOff: vi.fn(),
      setSustainPedal: vi.fn(),
      setPitchBend: vi.fn(),
      setModWheel: vi.fn(),
    };
    engine.onNoteChangeCallback = vi.fn();
    engine.setSustainPedal = vi.fn();
    engine.setPitchBend = vi.fn();
    engine.setModWheel = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    audioCore.now = originalNow;
    audioCore.ensureRunning = originalEnsureRunning;
    synthEngine.onNoteChangeCallback = originalSynthCallback;
  });

  it("does not fire a scheduled key press after panic", () => {
    engine.noteOn(60, 95, 10.2);
    expect(engine._scheduledVisualTimers.size).toBe(1);

    engine.panic();
    vi.advanceTimersByTime(500);

    // Panic releases the held note synchronously; the stale scheduled press
    // must never arrive afterwards.
    expect(engine.onNoteChangeCallback).not.toHaveBeenCalledWith(60, true, 95);
    expect(engine._scheduledVisualTimers.size).toBe(0);
  });

  it("does not fire a scheduled key release after panic", () => {
    engine.noteOff(60, 10.2);
    expect(engine._scheduledVisualTimers.size).toBe(1);

    engine.panic();
    vi.advanceTimersByTime(500);

    expect(engine.onNoteChangeCallback).not.toHaveBeenCalled();
    expect(engine._scheduledVisualTimers.size).toBe(0);
  });

  it("uses audioCore.now() for scheduled visual delay", () => {
    const nowSpy = vi.fn(() => 10);
    audioCore.now = nowSpy;

    engine.noteOn(60, 95, 11);
    expect(nowSpy).toHaveBeenCalled();

    vi.advanceTimersByTime(900);
    expect(engine.onNoteChangeCallback).not.toHaveBeenCalledWith(60, true, 95);

    vi.advanceTimersByTime(100);
    expect(engine.onNoteChangeCallback).toHaveBeenCalledWith(60, true, 95);
  });
});

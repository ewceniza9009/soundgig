import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  synthesizerYouEngine,
  SYNTHESIZER_YOU_EFFECTS,
  SY_NATIVE_MIDI_MAP,
} from "../src/audio/synthesizer-you-samples.js";
import { SampleGroovePlayer } from "../src/audio/sample-groove-player.js";

describe("Grooves & Synthesizer You Native Rust Audio Routing", () => {
  let playBankNote;
  let stopBankNote;
  let stopOneShots;
  let clearScheduled;

  beforeEach(() => {
    playBankNote = vi.fn(() => true);
    stopBankNote = vi.fn();
    stopOneShots = vi.fn();
    clearScheduled = vi.fn();
    globalThis.window = {
      __SOUNDGIG_NATIVE__: true,
      rustBridge: {
        enabled: true,
        playBankNote,
        stopBankNote,
        stopOneShots,
        clearScheduled,
      },
      addEventListener: vi.fn(),
    };
  });

  afterEach(() => {
    delete globalThis.window;
  });

  it("routes all 19 Synthesizer You FX pads natively to sample_synthesizer_you with verified MIDI keys", async () => {
    expect(SYNTHESIZER_YOU_EFFECTS.length).toBeGreaterThanOrEqual(19);
    for (const fx of SYNTHESIZER_YOU_EFFECTS) {
      const midi = SY_NATIVE_MIDI_MAP[fx.id];
      expect(typeof midi).toBe("number");
      expect(midi).toBeGreaterThanOrEqual(36);
      expect(midi).toBeLessThanOrEqual(58);
      await synthesizerYouEngine.trigger(fx.id, 115, 1.0);
    }
    expect(playBankNote).toHaveBeenCalledTimes(SYNTHESIZER_YOU_EFFECTS.length);
    for (const call of playBankNote.mock.calls) {
      expect(call[0]).toBe("sample_synthesizer_you");
    }
  });

  it("plays Synthesizer You 80s 4-bar groove loop (MIDI 56) and studio kit beats natively", () => {
    const player = new SampleGroovePlayer();
    player.selectTrack(0); // Synthesizer You
    player.scheduleStep(0, 1.0);
    expect(playBankNote).toHaveBeenCalledWith(
      "sample_synthesizer_you",
      56,
      122,
      expect.any(Number),
      1.0,
      expect.any(Number),
    );

    playBankNote.mockClear();
    player.selectTrack(1); // 90s House Anthem Beat
    player.scheduleStep(0, 2.0);
    // Should trigger TR-909 kick + Juno synth bass natively
    const insts = playBankNote.mock.calls.map((c) => c[0]);
    expect(insts).toContain("bank_mth_tr909");
    expect(insts).toContain("juno_80s_synthbass");
  });
});

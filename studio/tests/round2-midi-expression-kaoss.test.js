import { describe, expect, it } from "vitest";
import { audioCore } from "../src/audio/audio-core.js";
import { multiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { rustBridge } from "../src/audio/rust-native-bridge.js";

describe("Round 2: Kaoss resonance and native expressive aftertouch", () => {
  it("forwards both cutoff scale and resonance Q to rustBridge.filterCutoff", () => {
    const prevEnabled = rustBridge.enabled;
    const prevFilterCutoff = rustBridge.filterCutoff;
    const calls = [];
    rustBridge.enabled = true;
    rustBridge.filterCutoff = (scale, q) => {
      calls.push({ scale, q });
    };
    try {
      audioCore.setMasterFilter(1800, 4.25);
      expect(calls).toHaveLength(1);
      expect(calls[0].scale).toBeCloseTo(0.1, 5);
      expect(calls[0].q).toBeCloseTo(4.25, 5);
    } finally {
      rustBridge.enabled = prevEnabled;
      rustBridge.filterCutoff = prevFilterCutoff;
    }
  });

  it("routes vertical key slide and channel aftertouch to native modWheel and resets on release", () => {
    const prevEnabled = rustBridge.enabled;
    const prevModWheel = rustBridge.modWheel;
    const prevNoteOff = rustBridge.noteOff;
    const prevInit = multiLayerEngine.init;
    const calls = [];
    rustBridge.enabled = true;
    rustBridge.modWheel = (amt) => calls.push(amt);
    rustBridge.noteOff = () => {};
    multiLayerEngine.init = () => {};
    try {
      multiLayerEngine._modWheelBase = 0.1;
      multiLayerEngine._lastSlideModSent = 0.1;
      multiLayerEngine.heldNotes.add(60);

      // Slide up to top of key (y = 0.0 -> full slide * 0.65)
      multiLayerEngine.setNoteExpression(60, 0.0);
      expect(calls.at(-1)).toBeCloseTo(0.65, 5);

      // Web MIDI channel pressure forwards max(base, norm * 0.65)
      multiLayerEngine.setAftertouch(127);
      expect(calls.at(-1)).toBeCloseTo(0.65, 5);

      // Releasing the last held note restores base mod wheel
      multiLayerEngine.noteOff(60);
      expect(calls.at(-1)).toBeCloseTo(0.1, 5);
    } finally {
      multiLayerEngine.heldNotes.clear();
      multiLayerEngine._modWheelBase = 0;
      multiLayerEngine._lastSlideModSent = 0;
      multiLayerEngine.init = prevInit;
      rustBridge.enabled = prevEnabled;
      rustBridge.modWheel = prevModWheel;
      rustBridge.noteOff = prevNoteOff;
    }
  });
});

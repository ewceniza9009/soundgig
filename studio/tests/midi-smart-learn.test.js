import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  matchControllerProfile,
  MIDI_CONTROLLER_PROFILES,
  MIDI_LEARN_TARGETS,
  GUIDED_AUTO_LEARN_ORDER,
} from "../src/midi/midi-controller-profiles.js";

// Lightweight in-memory localStorage & window stubs for Node Vitest environment
const _store = new Map();
globalThis.localStorage = {
  getItem: (k) => (_store.has(k) ? _store.get(k) : null),
  setItem: (k, v) => _store.set(k, String(v)),
  removeItem: (k) => _store.delete(k),
  clear: () => _store.clear(),
};
if (typeof globalThis.window === "undefined") {
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

const { MidiLearnManager } = await import("../src/midi/midi-learn.js");
const { rustBridge } = await import("../src/audio/rust-native-bridge.js");

describe("Smart MIDI Controller Profiles", () => {
  it("detects popular Android-gig and desktop USB MIDI controllers", () => {
    expect(matchControllerProfile("M-VAVE SMK-25 II").id).toBe("mvave_smk");
    expect(matchControllerProfile("Nektar SE49").id).toBe("nektar_se");
    expect(matchControllerProfile("Keystation 61 MK3").id).toBe("maudio_keystation");
    expect(matchControllerProfile("MPK mini 3").id).toBe("akai_mpk");
    expect(matchControllerProfile("Arturia MiniLab 3").id).toBe("arturia_minilab");
    expect(matchControllerProfile("Launchkey Mini MK3").id).toBe("novation_launchkey");
    expect(matchControllerProfile("KORG nanoKONTROL2").id).toBe("korg_nano");
    expect(matchControllerProfile("Unknown Generic Keyboard").id).toBe("generic");
    expect(matchControllerProfile("No MIDI Device").id).toBe("generic");
  });

  it("has no duplicate CC assignments within any profile and avoids GM pedal CCs", () => {
    const reserved = new Set([1, 64, 66, 67, 120, 121, 123]);
    for (const profile of MIDI_CONTROLLER_PROFILES) {
      const seen = new Set();
      for (const [paramId, m] of Object.entries(profile.mappings)) {
        expect(reserved.has(m.cc), `${profile.id}.${paramId} uses reserved CC ${m.cc}`).toBe(false);
        expect(seen.has(m.cc), `${profile.id} duplicates CC ${m.cc}`).toBe(false);
        seen.add(m.cc);
      }
    }
  });

  it("ensures every guided wizard step exists in MIDI_LEARN_TARGETS", () => {
    const validIds = new Set(MIDI_LEARN_TARGETS.map((t) => t.id));
    for (const id of GUIDED_AUTO_LEARN_ORDER) {
      expect(validIds.has(id)).toBe(true);
    }
  });
});

describe("MidiLearnManager — Smart Auto-Learn & Native Android/Windows Bridge", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("auto-applies the matched controller profile on first plug-in and respects custom overrides", () => {
    const mgr = new MidiLearnManager();
    const matched = mgr.onControllerDetected("M-VAVE SMK-25 II");
    expect(matched?.id).toBe("mvave_smk");
    expect(mgr.activeProfileId).toBe("mvave_smk");
    expect(mgr.mappings.master_vol.cc).toBe(30);
    expect(mgr.mappings.fx_reverb.cc).toBe(33);

    // User manually learns master_vol -> CC 42
    mgr.startLearning("master_vol");
    mgr.handleControlChange(0, 42, 100);
    expect(mgr.mappings.master_vol.cc).toBe(42);
    expect(mgr.userCustomized).toBe(true);

    // Re-detecting another device does not clobber user's custom mapping
    mgr.onControllerDetected("Nektar SE49");
    expect(mgr.mappings.master_vol.cc).toBe(42);
  });

  it("walks through Guided Smart Auto-Learn, ignores sustain pedal, and debounces duplicate CC", () => {
    const mgr = new MidiLearnManager();
    mgr.startGuidedLearn(["master_vol", "fx_reverb", "rig_next"]);
    expect(mgr.isGuidedActive()).toBe(true);
    expect(mgr.learningParam.id).toBe("master_vol");

    // Stepping on sustain pedal (CC 64) should NOT bind during guided wizard
    expect(mgr.handleControlChange(0, 64, 127)).toBe(false);
    expect(mgr.learningParam.id).toBe("master_vol");

    // Twisting knob CC 21 binds master_vol and advances to fx_reverb
    expect(mgr.handleControlChange(0, 21, 64)).toBe(true);
    expect(mgr.mappings.master_vol.cc).toBe(21);
    expect(mgr.learningParam.id).toBe("fx_reverb");

    // Immediate trailing value from the same knob CC 21 is debounced
    expect(mgr.handleControlChange(0, 21, 70)).toBe(true);
    expect(mgr.learningParam.id).toBe("fx_reverb");

    // Twisting a second knob CC 22 binds fx_reverb and advances to rig_next
    expect(mgr.handleControlChange(0, 22, 80)).toBe(true);
    expect(mgr.mappings.fx_reverb.cc).toBe(22);
    expect(mgr.learningParam.id).toBe("rig_next");

    // Skip final step finishes wizard cleanly
    mgr.skipGuidedStep();
    expect(mgr.isGuidedActive()).toBe(false);
    expect(mgr.learningParam).toBe(null);
  });

  it("forwards Android/Windows telemetry ccEvents, programChange, and controller detection through rustBridge", () => {
    const mgr = new MidiLearnManager();
    const ccSpy = vi.spyOn(mgr, "handleControlChange");
    const pcSpy = vi.spyOn(mgr, "handleProgramChange");
    const detSpy = vi.spyOn(mgr, "onControllerDetected");

    rustBridge.setMidiControlSink(mgr);
    rustBridge._lastDetectedMidiDevice = "";

    rustBridge.applyTelemetrySnapshot({
      midiConnected: true,
      midiDevice: "Nektar SE61",
      ccEvents: [
        [74, 96],
        [91, 64],
      ],
      programChange: 2,
    });

    expect(detSpy).toHaveBeenCalledWith("Nektar SE61");
    expect(ccSpy).toHaveBeenCalledWith(0, 74, 96);
    expect(ccSpy).toHaveBeenCalledWith(0, 91, 64);
    expect(pcSpy).toHaveBeenCalledWith(2);
    expect(mgr.lastSeenCc?.cc).toBe(91);
    expect(mgr.lastSeenCc?.value).toBe(64);
  });
});

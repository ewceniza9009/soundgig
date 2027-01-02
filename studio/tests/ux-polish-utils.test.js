import { describe, it, expect } from "vitest";
import {
  DEFAULT_WAV_ROOT_NOTE,
  detectedWavRootNote,
  wavRootNoteOptions,
} from "../src/utils/wav-root-note.js";
import { describeOutputMode } from "../src/utils/audio-output-mode.js";
import { describeBridgeError } from "../src/utils/bridge-error-message.js";
import { shouldPromptSoundbankDownload } from "../src/utils/soundbank-prompt.js";

describe("WAV import root note", () => {
  it("uses the declared smpl root note and ignores unset/invalid values", () => {
    expect(detectedWavRootNote({ rootNote: 33 })).toBe(33);
    expect(detectedWavRootNote({ rootNote: 127 })).toBe(127);
    expect(detectedWavRootNote({ rootNote: 0 })).toBeNull();
    expect(detectedWavRootNote({ rootNote: 200 })).toBeNull();
    expect(detectedWavRootNote({ rootNote: "x" })).toBeNull();
    expect(detectedWavRootNote({})).toBeNull();
    expect(detectedWavRootNote(null)).toBeNull();
    expect(DEFAULT_WAV_ROOT_NOTE).toBe(60);
  });

  it("always offers the detected root in the dropdown, sorted and de-duplicated", () => {
    const opts = wavRootNoteOptions(33);
    expect(opts).toContain(33);
    expect(opts).toContain(60);
    expect([...opts].sort((a, b) => a - b)).toEqual(opts);
    expect(new Set(opts).size).toBe(opts.length);
    expect(wavRootNoteOptions(60).filter((n) => n === 60)).toHaveLength(1);
  });
});

describe("Audio output mode note", () => {
  it("explains Shared fallback and stays quiet for unknown devices", () => {
    expect(describeOutputMode("Android Oboe AAudio (Shared)")).toMatch(/Shared \(fallback\)/);
    expect(
      describeOutputMode("Android Oboe AAudio (Shared)", { audioRoute: "USB DAC" }),
    ).toMatch(/Shared \(fallback\) on USB DAC/);
    expect(describeOutputMode("Android Oboe AAudio (Exclusive)")).toMatch(/Exclusive/);
    expect(
      describeOutputMode("Android Oboe AAudio (Exclusive)", {
        audioFormat: "I24",
        mmap: true,
      }),
    ).toBe("Exclusive I24 (MMAP · lowest latency)");
    expect(describeOutputMode("Native Rust WASAPI")).toBeNull();
    expect(describeOutputMode(undefined)).toBeNull();
  });
});

describe("Bridge error messages", () => {
  it("points bank-load failures at the Soundbank Library repair flow", () => {
    expect(describeBridgeError("sg_sync_patch", "async_patch_load_failed")).toMatch(
      /Soundbank Library.*Repair/,
    );
  });

  it("keeps generic prefixes and truncates long errors", () => {
    expect(describeBridgeError("sg_sync_fx", "fx_bus_rejected")).toBe(
      "FX sync failed: fx_bus_rejected",
    );
    expect(describeBridgeError("unknown_cmd", "")).toBe("Audio command failed");
    expect(describeBridgeError("sg_sync_fx", "x".repeat(500)).length).toBeLessThanOrEqual(160);
  });
});

describe("Soundbank first-run hint", () => {
  it("prompts only for starter-only installs that have never installed a pack", () => {
    expect(shouldPromptSoundbankDownload({ installedCount: 5, packs: {} }, false)).toBe(true);
    expect(shouldPromptSoundbankDownload({ installedCount: 5 }, false)).toBe(true);
    expect(shouldPromptSoundbankDownload({ installedCount: 364, packs: {} }, false)).toBe(false);
    expect(
      shouldPromptSoundbankDownload({ installedCount: 5, packs: { core: { intact: true } } }, false),
    ).toBe(false);
    expect(
      shouldPromptSoundbankDownload({ installedCount: 5, downloading: true, packs: {} }, false),
    ).toBe(false);
    expect(shouldPromptSoundbankDownload({ installedCount: 5, packs: {} }, true)).toBe(false);
    expect(shouldPromptSoundbankDownload(null, false)).toBe(false);
  });
});

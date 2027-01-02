import { describe, expect, it } from "vitest";
import {
  SPEAKER_RELIEF_STORAGE_KEY,
  normalizeSpeakerReliefMode,
  readSpeakerReliefMode,
  resolveSpeakerReliefActive,
  writeSpeakerReliefMode,
} from "../src/audio/speaker-relief-mode.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

describe("Speaker Relief mode policy", () => {
  it("normalizes legacy boolean and mode values safely with OFF default", () => {
    expect(normalizeSpeakerReliefMode(null)).toBe("off");
    expect(normalizeSpeakerReliefMode("0")).toBe("off");
    expect(normalizeSpeakerReliefMode("off")).toBe("off");
    expect(normalizeSpeakerReliefMode("invalid")).toBe("off");
    expect(normalizeSpeakerReliefMode("auto")).toBe("auto");
    expect(normalizeSpeakerReliefMode("AUTO")).toBe("auto");
    expect(normalizeSpeakerReliefMode("1")).toBe("on");
    expect(normalizeSpeakerReliefMode("on")).toBe("on");
  });

  it("reads and writes modes to storage", () => {
    const storage = memoryStorage();
    expect(readSpeakerReliefMode(storage)).toBe("off");
    expect(writeSpeakerReliefMode("auto", storage)).toBe("auto");
    expect(storage.getItem(SPEAKER_RELIEF_STORAGE_KEY)).toBe("auto");
    expect(readSpeakerReliefMode(storage)).toBe("auto");
    expect(writeSpeakerReliefMode("on", storage)).toBe("on");
    expect(storage.getItem(SPEAKER_RELIEF_STORAGE_KEY)).toBe("1");
    expect(writeSpeakerReliefMode("off", storage)).toBe("off");
    expect(storage.getItem(SPEAKER_RELIEF_STORAGE_KEY)).toBe("0");
  });

  it("only engages AUTO mode on Built-in Speaker and leaves external routes bypassed", () => {
    expect(resolveSpeakerReliefActive("off", "Built-in Speaker")).toBe(false);
    expect(resolveSpeakerReliefActive("on", "USB DAC")).toBe(true);
    expect(resolveSpeakerReliefActive("auto", "Built-in Speaker")).toBe(true);
    expect(resolveSpeakerReliefActive("auto", "USB DAC")).toBe(false);
    expect(resolveSpeakerReliefActive("auto", "Wired Headphones")).toBe(false);
    expect(resolveSpeakerReliefActive("auto", "Wired Headset")).toBe(false);
    expect(resolveSpeakerReliefActive("auto", "Line Out")).toBe(false);
    expect(resolveSpeakerReliefActive("auto", "HDMI Audio")).toBe(false);
    expect(resolveSpeakerReliefActive("auto", "")).toBe(false);
    expect(resolveSpeakerReliefActive("auto", undefined)).toBe(false);
  });
});

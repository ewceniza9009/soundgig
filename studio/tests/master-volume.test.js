import { describe, it, expect } from "vitest";
import {
  MASTER_GAIN_MAX,
  masterGainFromNorm,
  masterGainFromPercent,
} from "../src/audio/master-volume.js";

describe("Shared master-volume gain map", () => {
  it("uses the same 3.4 ceiling everywhere", () => {
    expect(MASTER_GAIN_MAX).toBe(3.4);
    expect(masterGainFromPercent(100)).toBe(3.4);
    expect(masterGainFromNorm(1)).toBe(3.4);
  });

  it("boosts the middle and default of the slider", () => {
    expect(masterGainFromPercent(50)).toBeCloseTo(2.21, 4);
    expect(masterGainFromPercent(80)).toBeCloseTo(2.85056, 4);
  });

  it("clamps invalid and out-of-range values safely", () => {
    expect(masterGainFromPercent(0)).toBe(0);
    expect(masterGainFromPercent(-20)).toBe(0);
    expect(masterGainFromPercent(120)).toBe(3.4);
    expect(masterGainFromPercent(Number.NaN)).toBe(0);
  });
});

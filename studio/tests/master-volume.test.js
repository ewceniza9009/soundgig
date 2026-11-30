import { describe, it, expect } from "vitest";
import {
  MASTER_GAIN_MAX,
  masterGainFromNorm,
  masterGainFromPercent,
} from "../src/audio/master-volume.js";

describe("Shared master-volume gain map", () => {
  it("uses the same 2.2 ceiling everywhere", () => {
    expect(MASTER_GAIN_MAX).toBe(2.2);
    expect(masterGainFromPercent(100)).toBe(2.2);
    expect(masterGainFromNorm(1)).toBe(2.2);
  });

  it("boosts the middle and default of the slider", () => {
    expect(masterGainFromPercent(50)).toBeCloseTo(1.43, 4);
    expect(masterGainFromPercent(80)).toBeCloseTo(1.84448, 4);
  });

  it("clamps invalid and out-of-range values safely", () => {
    expect(masterGainFromPercent(0)).toBe(0);
    expect(masterGainFromPercent(-20)).toBe(0);
    expect(masterGainFromPercent(120)).toBe(2.2);
    expect(masterGainFromPercent(Number.NaN)).toBe(0);
  });
});

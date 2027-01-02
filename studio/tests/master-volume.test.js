import fs from "node:fs";
import path from "node:path";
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

  it("wires the wide Master Volume popover and preset controls in GigHudUI and CSS", () => {
    const hud = fs.readFileSync(path.resolve(process.cwd(), "src/components/gig-hud.js"), "utf8");
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/css/workstation-popovers.css"), "utf8");
    expect(hud).toContain('pop.id = "hud-volume-popover"');
    expect(hud).toContain('id="hud-vol-pop-slider"');
    expect(hud).toContain("hud-vol-pop-preset");
    expect(css).toContain(".hud-volume-popover");
    expect(css).toContain(".hud-vol-pop-slider");
  });
});

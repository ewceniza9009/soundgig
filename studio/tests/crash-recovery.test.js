import { describe, it, expect } from "vitest";
import { buildCrashRecoverySummary } from "../src/utils/crash-recovery.js";

describe("Crash Recovery", () => {
  it("summarizes recovered sound, layers, split, setlist, and missing assets", () => {
    const summary = buildCrashRecoverySummary(
      {
        activeCombiName: "Worship Stack",
        layers: [
          { enabled: true },
          { enabled: false },
          { enabled: true },
          { enabled: true },
        ],
        split: { enabled: true, pointMidi: 60 },
      },
      12,
      [{ type: "patch", label: "Missing EP" }],
    );
    expect(summary.sound).toBe("Worship Stack");
    expect(summary.layers).toBe(3);
    expect(summary.split).toBe("ON · 60");
    expect(summary.setlistCount).toBe(12);
    expect(summary.missingAssets).toEqual([
      { type: "patch", label: "Missing EP" },
    ]);
  });
});

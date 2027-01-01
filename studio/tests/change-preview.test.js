import { describe, expect, it } from "vitest";
import { buildRigChangePreview, getMissingRigReferences } from "../src/utils/change-preview.js";

describe("Rig change preview", () => {
  it("shows exact layer, split, FX, transpose and unchanged master-volume fields", () => {
    const preview = buildRigChangePreview(
      { name: "Old Rig", isSplitMode: false, layers: [], masterOctave: 0, fxSnapshot: { effects: {} } },
      {
        name: "Bass and EP",
        isSplitMode: true,
        splitPointMidi: 60,
        masterOctave: 1,
        layers: [{ enabled: true, name: "Bass", inst: "bass_1" }, { enabled: true, name: "EP", inst: "ep_1" }],
        fxSnapshot: { effects: { compressor: { enabled: true }, reverb: { enabled: false } } },
      },
    );
    expect(preview).toContain("Bass + EP");
    expect(preview).toContain("lower 0–59, upper 60–127");
    expect(preview).toContain("compressor");
    expect(preview).toContain("TRANSPOSE: 0 → 1 octaves");
    expect(preview).toContain("MASTER VOLUME: No change");
  });

  it("lists missing saved patch references", () => {
    const missing = getMissingRigReferences(
      { activeCombiId: "gone", layers: [{ enabled: true, inst: "lost", name: "Lost" }] },
      { combis: {}, instruments: {} },
    );
    expect(missing).toEqual(["Combi: gone", "Layer: Lost (lost)"]);
  });
});

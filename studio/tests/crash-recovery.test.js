import { describe, it, expect } from "vitest";
import { buildCrashRecoverySummary } from "../src/utils/crash-recovery.js";
import {
  isPatchAssetAvailable,
  resolveMissingSetlistAssets,
} from "../src/utils/patch-asset-resolver.js";
import { getTritonVaPrograms } from "../src/triton/combi-timbres.js";
import { TRITON_BANKS } from "../src/triton/triton-soundbanks.js";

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

  it("recognizes triton, va, inst, dual, combi, split, and custom patches without false positives", () => {
    const sampleProg = getTritonVaPrograms()[0];
    const sampleBankProg = Object.values(TRITON_BANKS)
      .flatMap((b) => b?.programs || [])
      .find((p) => p?.id);
    expect(sampleProg?.id).toBeTruthy();
    expect(sampleBankProg?.id).toBeTruthy();

    expect(isPatchAssetAvailable(`triton:${sampleProg.id}`)).toBe(true);
    expect(isPatchAssetAvailable(`triton:${sampleBankProg.id}`)).toBe(true);
    expect(isPatchAssetAvailable(`va:${sampleProg.id}`)).toBe(true);
    expect(isPatchAssetAvailable("inst:acoustic_grand_piano")).toBe(true);
    expect(isPatchAssetAvailable("dual:acoustic_grand_piano+string_ensemble_1")).toBe(true);
    expect(isPatchAssetAvailable("combi:neo_soul_chill")).toBe(true);
    expect(isPatchAssetAvailable("split:custom")).toBe(true);
    expect(isPatchAssetAvailable("custom:unsaved_stack")).toBe(true);
    expect(
      isPatchAssetAvailable("custom:my_saved_pad", {
        savedPatches: [{ id: "my_saved_pad" }],
      }),
    ).toBe(true);

    expect(isPatchAssetAvailable("custom:deleted_patch_999", { savedPatches: [] })).toBe(false);
    expect(isPatchAssetAvailable("triton:nonexistent_xyz")).toBe(false);

    // User stage / user bank / Favorites / patchName fallback (e.g. Phat Pad)
    expect(
      isPatchAssetAvailable("custom:legacy_phat_id", {
        savedPatches: [{ id: "new_phat_id", name: "Phat Pad" }],
        patchName: "Phat Pad",
      }),
    ).toBe(true);
    expect(
      isPatchAssetAvailable("user_stage:saved_combo_1", {
        savedPatches: [{ id: "saved_combo_1", name: "Saved Combo 1" }],
      }),
    ).toBe(true);
    expect(
      isPatchAssetAvailable("user_bank:sf2_phat_pad", {
        savedPatches: [{ id: "sf2_phat_pad", name: "Phat Pad" }],
      }),
    ).toBe(true);
    expect(
      isPatchAssetAvailable("inst:sf2_phat_pad", {
        savedPatches: [{ id: "sf2_phat_pad", name: "Phat Pad" }],
      }),
    ).toBe(true);

    const origStorage = globalThis.localStorage;
    const map = new Map([
      ["soundgig_favorite_programs_v1", JSON.stringify(["user_bank:fav_phat_pad"])],
    ]);
    globalThis.localStorage = /** @type {Storage} */ ({
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: map.size,
    });
    try {
      expect(isPatchAssetAvailable("triton:fav_phat_pad")).toBe(true);
      expect(isPatchAssetAvailable("user_bank:fav_phat_pad")).toBe(true);
    } finally {
      globalThis.localStorage = origStorage;
    }

    const missing = resolveMissingSetlistAssets(
      [
        { patchId: `triton:${sampleProg.id}`, patchName: sampleProg.name },
        { patchId: "custom:deleted_patch_999", patchName: "Old Deleted Pad" },
        { patchId: "custom:deleted_patch_999", patchName: "Old Deleted Pad" },
        { backingTrackId: "trk_missing_1", backingTrackName: "Missing Click.mp3" },
      ],
      { groups: [], savedPatches: [], playlist: [] },
    );
    expect(missing).toEqual([
      { type: "patch", id: "custom:deleted_patch_999", label: "Old Deleted Pad" },
      { type: "track", id: "trk_missing_1", label: "Missing Click.mp3" },
    ]);
  });
});

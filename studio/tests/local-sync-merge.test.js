import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FULL_GIG_BACKUP_SCHEMA,
  mergeFullGigBackup,
} from "../src/storage/full-gig-backup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

describe("Local Sync live merge import", () => {
  it("merges setlists, registrations, FX memory, favorites, use counts, and preserves local speaker relief", () => {
    const storage = memoryStorage();
    storage.setItem(
      "soundgig_setlist_v2",
      JSON.stringify([{ id: "s1", title: "Local Song", key: "G", bank: "A", slot: 1 }]),
    );
    storage.setItem(
      "soundgig_registrations",
      JSON.stringify({
        A: [
          { name: "Local Rig 1", activeSingleInst: "piano" },
          {},
        ],
      }),
    );
    storage.setItem(
      "soundgig_patch_fx_memories_v1",
      JSON.stringify({
        "triton:A001": { updatedAt: 200, label: "Newer Local" },
      }),
    );
    storage.setItem("soundgig_favorite_programs_v1", JSON.stringify(["A001"]));
    storage.setItem("soundgig_patch_use_counts_v1", JSON.stringify({ A001: 5 }));
    storage.setItem("soundgig_speaker_relief", "auto");

    const incoming = {
      schema: FULL_GIG_BACKUP_SCHEMA,
      data: {
        soundgig_setlist_v2: JSON.stringify([
          { id: "s1", title: "Local Song", key: "G", bank: "A", slot: 1 },
          { id: "s2", title: "Peer Song", key: "C", bank: "A", slot: 2 },
        ]),
        soundgig_registrations: JSON.stringify({
          A: [
            { name: "Peer Should Not Overwrite", activeSingleInst: "organ" },
            { name: "Peer Fills Empty Slot", activeSingleInst: "ep" },
          ],
        }),
        soundgig_patch_fx_memories_v1: JSON.stringify({
          "triton:A001": { updatedAt: 100, label: "Older Peer" },
          "triton:A002": { updatedAt: 150, label: "Added Peer" },
        }),
        soundgig_favorite_programs_v1: JSON.stringify(["A001", "A002"]),
        soundgig_patch_use_counts_v1: JSON.stringify({ A001: 2, A002: 7 }),
        soundgig_speaker_relief: "1",
      },
    };

    const res = mergeFullGigBackup(incoming, storage);
    expect(res.ok).toBe(true);
    expect(res.addedCount).toBeGreaterThanOrEqual(5);

    const songs = JSON.parse(storage.getItem("soundgig_setlist_v2"));
    expect(songs.map((s) => s.id)).toEqual(["s1", "s2"]);

    const regs = JSON.parse(storage.getItem("soundgig_registrations"));
    expect(regs.A[0].name).toBe("Local Rig 1");
    expect(regs.A[1].name).toBe("Peer Fills Empty Slot");

    const fxMem = JSON.parse(storage.getItem("soundgig_patch_fx_memories_v1"));
    expect(fxMem["triton:A001"].label).toBe("Newer Local");
    expect(fxMem["triton:A002"].label).toBe("Added Peer");

    expect(JSON.parse(storage.getItem("soundgig_favorite_programs_v1"))).toEqual(["A001", "A002"]);
    expect(JSON.parse(storage.getItem("soundgig_patch_use_counts_v1"))).toEqual({ A001: 5, A002: 7 });
    expect(storage.getItem("soundgig_speaker_relief")).toBe("auto");
  });

  it("rejects invalid JSON or unrecognized schema safely", () => {
    const storage = memoryStorage();
    expect(mergeFullGigBackup("{bad", storage).ok).toBe(false);
    expect(mergeFullGigBackup({ schema: "wrong", data: {} }, storage).ok).toBe(false);
  });

  it("local-sync-modal.js restores live in-place with zero window.location.reload()", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../src/components/local-sync-modal.js"),
      "utf8",
    );
    expect(src).not.toContain("window.location.reload");
    expect(src).toContain("mergeFullGigBackup");
    expect(src).toContain("applyLiveGigStateRestore");
    expect(src).toContain("pushGlobalHistoryState");
  });
});

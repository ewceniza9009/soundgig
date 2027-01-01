import { describe, expect, it } from "vitest";
import {
  GLOBAL_HISTORY_KEY,
  getGlobalHistoryStatus,
  initializeGlobalHistory,
  pushGlobalHistoryState,
  stepGlobalHistory,
} from "../src/storage/global-history.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

describe("Global Undo/Redo history", () => {
  it("captures gig and FX-memory state and restores undo/redo snapshots", () => {
    const storage = memoryStorage();
    storage.setItem("soundgig_session_v1", "initial session");
    storage.setItem("soundgig_patch_fx_memories_v1", "initial fx");
    initializeGlobalHistory(storage);

    storage.setItem("soundgig_session_v1", "updated session");
    storage.setItem("soundgig_patch_fx_memories_v1", "updated fx");
    pushGlobalHistoryState(storage);
    expect(getGlobalHistoryStatus(storage)).toMatchObject({ canUndo: true, canRedo: false });

    let reloads = 0;
    expect(stepGlobalHistory("undo", storage, () => { reloads += 1; })).toBe(true);
    expect(storage.getItem("soundgig_session_v1")).toBe("initial session");
    expect(storage.getItem("soundgig_patch_fx_memories_v1")).toBe("initial fx");
    expect(getGlobalHistoryStatus(storage)).toMatchObject({ canUndo: false, canRedo: true });

    expect(stepGlobalHistory("redo", storage, () => { reloads += 1; })).toBe(true);
    expect(storage.getItem("soundgig_session_v1")).toBe("updated session");
    expect(reloads).toBe(2);
    expect(storage.getItem(GLOBAL_HISTORY_KEY)).toBeTruthy();
  });
});

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  clearSessionTimeline,
  getSessionTimeline,
  recordSessionEvent,
  exportSessionTimeline,
  SESSION_TIMELINE_KEY,
} from "../src/storage/session-timeline.js";

describe("Session Timeline", () => {
  let store;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    clearSessionTimeline();
  });

  it("records newest-first control-plane events", () => {
    recordSessionEvent("patch", "Patch selected", { id: "stage_ep" });
    recordSessionEvent("rig", "Rig recalled", { bank: "A", slot: 2 });
    const timeline = getSessionTimeline();
    expect(timeline).toHaveLength(2);
    expect(timeline[0].type).toBe("rig");
    expect(timeline[1].type).toBe("patch");
    expect(store.has(SESSION_TIMELINE_KEY)).toBe(true);
  });

  it("exports a versioned timeline and clears persisted events", () => {
    recordSessionEvent("backup", "Snapshot saved");
    const payload = exportSessionTimeline();
    expect(payload.schema).toBe("soundgig-session-timeline-v1");
    expect(payload.events).toHaveLength(1);
    clearSessionTimeline();
    expect(getSessionTimeline()).toEqual([]);
  });
});

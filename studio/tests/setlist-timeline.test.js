import { describe, it, expect } from "vitest";
import { buildSetlistTimeline } from "../src/storage/setlist-store.js";

describe("Setlist Notes Timeline", () => {
  it("returns ordered section and cue markers", () => {
    const timeline = buildSetlistTimeline(
      "[Intro]\nCue: Bring pad in\nGmaj7\n[Chorus]\nCue: Swell strings",
    );
    expect(timeline.sections).toEqual([
      { label: "Intro", line: 0 },
      { label: "Chorus", line: 3 },
    ]);
    expect(timeline.cues).toEqual([
      { text: "Bring pad in", line: 1 },
      { text: "Swell strings", line: 4 },
    ]);
  });
});

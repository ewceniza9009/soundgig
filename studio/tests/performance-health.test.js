import { describe, it, expect } from "vitest";
import { buildHealthSnapshot } from "../src/utils/performance-health.js";

describe("Performance Health Dashboard", () => {
  it("builds a read-only live health snapshot", () => {
    const snapshot = buildHealthSnapshot({
      telemetry: {
        audioDevice: "USB Audio",
        sharingMode: "Exclusive",
        latencyMs: 8.4,
        xrunCount: 2,
        renderUs: 19.2,
        activeVoices: 12,
        ramMb: 145,
        loadedBanks: 5,
        totalBanks: 364,
        patchLoading: false,
        midiConnected: true,
        midiTitle: "USB MIDI",
      },
      context: {
        patchName: "Stage EP",
        rig: "A-2",
      },
      batteryLevel: 0.72,
      crashLog: [{ ts: "12:00", msg: "test crash" }],
    });
    expect(snapshot.mode).toBe("WEB AUDIO");
    expect(snapshot.output).toBe("USB Audio");
    expect(snapshot.latency).toBe("8.4 ms");
    expect(snapshot.xruns).toBe(2);
    expect(snapshot.banks).toBe("5/364 cached");
    expect(snapshot.missingBanks).toBe(359);
    expect(snapshot.patch).toBe("Stage EP");
    expect(snapshot.midi).toBe("USB MIDI");
    expect(snapshot.battery).toBe("72%");
    expect(snapshot.crash).toBe("test crash");
    expect(snapshot.rig).toBe("A-2");
  });
});

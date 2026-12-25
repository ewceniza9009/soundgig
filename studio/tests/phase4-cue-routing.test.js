import { describe, it, expect, vi } from "vitest";
import { ALLOWED_NATIVE_COMMANDS, rustBridge } from "../src/audio/rust-native-bridge.js";

describe("Phase 4 — Live Band Split-Mono Click/Cue Routing", () => {
  it("allow-lists sg_set_cue_routing in ALLOWED_NATIVE_COMMANDS", () => {
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_set_cue_routing")).toBe(true);
  });

  it("clamps BPM (40..240) and gain (0..1) when forwarding to native bridge", async () => {
    const prevEnabled = rustBridge.enabled;
    const prevInvoke = rustBridge._invoke;
    const spy = vi.fn().mockResolvedValue(null);
    rustBridge.enabled = true;
    rustBridge._invoke = spy;
    try {
      await rustBridge.setCueRouting({
        splitMonoCue: true,
        clickEnabled: true,
        clickBpm: 999,
        clickGain: 2.5,
      });
      expect(spy).toHaveBeenCalledWith("sg_set_cue_routing", {
        splitMonoCue: true,
        clickEnabled: true,
        clickBpm: 240,
        clickGain: 1,
      });

      await rustBridge.setCueRouting({
        splitMonoCue: false,
        clickEnabled: true,
        clickBpm: 10,
        clickGain: -0.5,
      });
      expect(spy).toHaveBeenLastCalledWith("sg_set_cue_routing", {
        splitMonoCue: false,
        clickEnabled: true,
        clickBpm: 40,
        clickGain: 0,
      });
    } finally {
      rustBridge.enabled = prevEnabled;
      rustBridge._invoke = prevInvoke;
    }
  });
});

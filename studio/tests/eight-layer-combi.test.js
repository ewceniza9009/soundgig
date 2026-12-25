import { describe, it, expect, beforeEach } from "vitest";
import { multiLayerEngine, MAX_COMBI_LAYERS } from "../src/audio/multi-layer-engine.js";
import { rustBridge } from "../src/audio/rust-native-bridge.js";

describe("Dynamic 4 → 8 Combi Layers", () => {
  beforeEach(() => {
    multiLayerEngine.isCombiMode = true;
    while (multiLayerEngine.layers.length > 4) {
      multiLayerEngine.removeLayer(multiLayerEngine.layers.length - 1);
    }
    multiLayerEngine.layers.forEach((l) => {
      l.enabled = true;
    });
  });

  it("expands cleanly up to 8 layers, refuses a 9th, and refuses removing L1-L4", () => {
    expect(MAX_COMBI_LAYERS).toBe(8);
    expect(multiLayerEngine.layers.length).toBe(4);

    for (let i = 4; i < 8; i++) {
      const added = multiLayerEngine.addLayer({ name: `Extra ${i + 1}` });
      expect(added).not.toBeNull();
      expect(added.id).toBe(i);
    }
    expect(multiLayerEngine.layers.length).toBe(8);
    expect(multiLayerEngine.addLayer()).toBeNull();

    const payload = rustBridge._buildBaseLayers(multiLayerEngine, 0, 127);
    expect(payload.length).toBe(8);

    expect(multiLayerEngine.removeLayer(0)).toBe(false);
    expect(multiLayerEngine.removeLayer(3)).toBe(false);
    expect(multiLayerEngine.removeLayer(4)).toBe(true);
    expect(multiLayerEngine.layers.length).toBe(7);
    expect(multiLayerEngine.layers.map((l) => l.id)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

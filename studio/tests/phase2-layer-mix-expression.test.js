import { describe, it, expect, beforeEach } from "vitest";
import { multiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { rustBridge } from "../src/audio/rust-native-bridge.js";

describe("Phase 2 — Per-Layer Native Mix (3-Band EQ + FX Send) & Expression Routing", () => {
  beforeEach(() => {
    multiLayerEngine.isCombiMode = true;
    const l0 = multiLayerEngine.layers[0];
    l0.enabled = true;
    l0.sustain = true;
    l0.expressionEnabled = true;
    l0.modWheelEnabled = true;
    l0.fxSend = 1.0;
    l0.eqLowDb = 0;
    l0.eqMidDb = 0;
    l0.eqHighDb = 0;
  });

  it("sets and clamps per-layer sustain, expression, mod wheel, FX send, and 3-band EQ", () => {
    multiLayerEngine.setLayerSustain(0, false);
    multiLayerEngine.setLayerExpression(0, false);
    multiLayerEngine.setLayerModWheel(0, false);
    multiLayerEngine.setLayerFxSend(0, 1.8);
    expect(multiLayerEngine.layers[0].fxSend).toBe(1.0);
    multiLayerEngine.setLayerFxSend(0, -0.4);
    expect(multiLayerEngine.layers[0].fxSend).toBe(0.0);
    multiLayerEngine.setLayerFxSend(0, 0.35);

    multiLayerEngine.setLayerEqBand(0, "low", -18);
    multiLayerEngine.setLayerEqBand(0, "mid", 4);
    multiLayerEngine.setLayerEqBand(0, "high", 22);
    expect(multiLayerEngine.layers[0].eqLowDb).toBe(-12);
    expect(multiLayerEngine.layers[0].eqMidDb).toBe(4);
    expect(multiLayerEngine.layers[0].eqHighDb).toBe(12);

    expect(multiLayerEngine.layers[0].sustain).toBe(false);
    expect(multiLayerEngine.layers[0].expressionEnabled).toBe(false);
    expect(multiLayerEngine.layers[0].modWheelEnabled).toBe(false);
    expect(multiLayerEngine.layers[0].fxSend).toBeCloseTo(0.35);
  });

  it("forwards Phase 2 mix & expression fields in rustBridge._buildBaseLayers", () => {
    multiLayerEngine.setLayerSustain(0, false);
    multiLayerEngine.setLayerExpression(0, false);
    multiLayerEngine.setLayerModWheel(0, true);
    multiLayerEngine.setLayerFxSend(0, 0.45);
    multiLayerEngine.setLayerEqBand(0, "low", -3);
    multiLayerEngine.setLayerEqBand(0, "mid", 2);
    multiLayerEngine.setLayerEqBand(0, "high", 5);

    const payload = rustBridge._buildBaseLayers(multiLayerEngine, 0, 127);
    expect(payload.length).toBeGreaterThan(0);
    const l0 = payload[0];
    expect(l0.sustainEnabled).toBe(false);
    expect(l0.expressionEnabled).toBe(false);
    expect(l0.modWheelEnabled).toBe(true);
    expect(l0.fxSend).toBeCloseTo(0.45);
    expect(l0.eqLowDb).toBe(-3);
    expect(l0.eqMidDb).toBe(2);
    expect(l0.eqHighDb).toBe(5);
  });
});

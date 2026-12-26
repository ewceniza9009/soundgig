import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { FxRackManager } from "../src/audio/fx-rack-manager.js";

const source = (relativePath) =>
  readFileSync(path.resolve(process.cwd(), relativePath), "utf8");

function fakeAudioParam() {
  return {
    value: 1,
    cancelScheduledValues: vi.fn(),
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  };
}

function fakeEffect() {
  const cache = new Map();
  return new Proxy(
    {},
    {
      get: (_, prop) => {
        if (!cache.has(prop)) cache.set(prop, vi.fn());
        return cache.get(prop);
      },
    },
  );
}

describe("FX preset switching — stale state cannot bleed into programs", () => {
  let rack;

  beforeEach(() => {
    vi.useFakeTimers();
    const param = fakeAudioParam();
    const chainEffect = { setBypass: vi.fn() };
    rack = {
      ctx: { currentTime: 10 },
      input: { gain: param },
      output: { gain: param },
      presetTrimNode: { gain: fakeAudioParam() },
      _chainEffects: [chainEffect],
      _presetRequestId: 0,
      _unmuteTimer: null,
      _bootstrapping: false,
      _bypassBatch: false,
      _bypassBatchQueue: [],
      _currentPreset: undefined,
      resetAllEffects: vi.fn(),
      _flushBypassBatch: vi.fn(),
      muteOutput: vi.fn(),
      unmuteOutput: vi.fn(),
      setPresetTrim: vi.fn(),
      onPresetChangeCallback: vi.fn(),
      compressor: fakeEffect(),
      autoWah: fakeEffect(),
      talkbox: fakeEffect(),
      bitcrusher: fakeEffect(),
      vinylLoFi: fakeEffect(),
      stereoWidener: fakeEffect(),
      flanger: fakeEffect(),
      tremolo: fakeEffect(),
      slapback: fakeEffect(),
      dubEcho: fakeEffect(),
      springReverb: fakeEffect(),
      shimmerReverb: fakeEffect(),
      gatedReverb: fakeEffect(),
      tapeSat: fakeEffect(),
      tube: fakeEffect(),
      autopan: fakeEffect(),
      chorus: fakeEffect(),
      phaser: fakeEffect(),
      rotary: fakeEffect(),
      delay: fakeEffect(),
      reverb: fakeEffect(),
      masterEq: fakeEffect(),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resets and batches the full rack for EOS program selection", () => {
    FxRackManager.prototype.beginProgramFxUpdate.call(rack);

    expect(rack._presetRequestId).toBe(1);
    expect(rack._bootstrapping).toBe(true);
    expect(rack._bypassBatch).toBe(true);
    expect(rack.resetAllEffects).toHaveBeenCalledTimes(1);
    expect(rack._chainEffects[0].setBypass).toHaveBeenCalledWith(true);

    FxRackManager.prototype.endProgramFxUpdate.call(rack);
    expect(rack._bootstrapping).toBe(false);
    expect(rack._bypassBatch).toBe(false);
    expect(rack._flushBypassBatch).toHaveBeenCalled();

    vi.advanceTimersByTime(25);
    expect(rack.unmuteOutput).toHaveBeenCalledTimes(1);
  });

  it("prevents a stale preset switch from taking over the rack", async () => {
    const pending = FxRackManager.prototype.applyPreset.call(
      rack,
      "dub_space_echo",
    );
    expect(rack._bootstrapping).toBe(true);

    FxRackManager.prototype.beginProgramFxUpdate.call(rack);
    await vi.advanceTimersByTimeAsync(0);
    await pending;

    expect(rack._currentPreset).not.toBe("dub_space_echo");
    expect(rack.onPresetChangeCallback).not.toHaveBeenCalled();
    // The newer program update still owns the shared bootstrapping flags.
    expect(rack._bootstrapping).toBe(true);
  });

  it("restores gain when patch memory overlaps a preset switch", async () => {
    const pending = FxRackManager.prototype.applyPreset.call(
      rack,
      "dub_space_echo",
    );

    // A patch-memory recall/bypass invalidates the stale preset and owns the
    // short mute window. The stale preset must not leave output at zero.
    FxRackManager.prototype.beginFxStateUpdate.call(rack);
    await vi.advanceTimersByTimeAsync(0);
    await pending;

    expect(rack._currentPreset).not.toBe("dub_space_echo");
    expect(rack._bootstrapping).toBe(true);
    expect(rack.muteOutput).toHaveBeenCalledTimes(2);
    expect(rack.unmuteOutput).not.toHaveBeenCalled();

    FxRackManager.prototype.endFxStateUpdate.call(rack);
    expect(rack._bootstrapping).toBe(false);
    vi.advanceTimersByTime(25);
    expect(rack.unmuteOutput).toHaveBeenCalledTimes(1);
  });

  it("wires the Yamaha EOS path through the full rack reset", () => {
    const src = source("src/components/triton-workstation-ui.js");
    expect(src).toContain("beginProgramFxUpdate()");
    expect(src).toContain("endProgramFxUpdate()");
    expect(src).toContain('eosType === "deeproads"');
  });

  it("applies factory presets synchronously via applyPresetSync and invalidates in-flight async switches", async () => {
    rack._applyPresetSettings = FxRackManager.prototype._applyPresetSettings;
    rack.beginProgramFxUpdate = FxRackManager.prototype.beginProgramFxUpdate;
    rack._deferPresetChangeCallback = false;

    // Kick off a slow async applyPreset first
    const pendingAsync = FxRackManager.prototype.applyPreset.call(rack, "dub_space_echo");

    // Synchronously override with shimmer_ethereal
    FxRackManager.prototype.applyPresetSync.call(rack, "shimmer_ethereal");
    expect(rack._currentPreset).toBe("shimmer_ethereal");
    expect(rack._bootstrapping).toBe(false);
    expect(rack._bypassBatch).toBe(false);
    expect(rack.shimmerReverb.setBypass).toHaveBeenCalledWith(false);
    expect(rack.onPresetChangeCallback).toHaveBeenCalledTimes(1);

    // Let the stale async preset resume — it must NOT overwrite shimmer_ethereal
    await vi.advanceTimersByTimeAsync(0);
    await pendingAsync;
    expect(rack._currentPreset).toBe("shimmer_ethereal");
    expect(rack.onPresetChangeCallback).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(25);
    expect(rack.unmuteOutput).toHaveBeenCalledTimes(1);
  });
});

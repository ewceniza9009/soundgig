import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("RustNativeBridge", () => {
  let mockAndroid;

  beforeEach(() => {
    vi.resetModules();
    mockAndroid = {
      noteOn: vi.fn(),
      noteOff: vi.fn(),
      sustain: vi.fn(),
      pitchBend: vi.fn(),
      modWheel: vi.fn(),
      filterCutoff: vi.fn(),
      invoke: vi.fn(() => "null"),
    };
    globalThis.window = {
      __SOUNDGIG_ANDROID__: mockAndroid,
    };
    globalThis.document = {
      documentElement: { classList: { add: vi.fn() } },
    };
  });

  afterEach(() => {
    delete globalThis.window;
    delete globalThis.document;
  });

  it("uses zero-JSON primitive Android fast paths and clamps MIDI ranges", async () => {
    const { rustBridge, isNativeRust } = await import("../src/audio/rust-native-bridge.js");
    expect(isNativeRust).toBe(true);

    rustBridge.noteOn(200, 500);
    expect(mockAndroid.noteOn).toHaveBeenCalledWith(127, 127);

    rustBridge.noteOn(-5, 0);
    expect(mockAndroid.noteOn).toHaveBeenCalledWith(0, 1);

    rustBridge.noteOff(64);
    expect(mockAndroid.noteOff).toHaveBeenCalledWith(64);

    rustBridge.sustain(true);
    expect(mockAndroid.sustain).toHaveBeenCalledWith(true);

    rustBridge.filterCutoff(0.42);
    expect(mockAndroid.filterCutoff).toHaveBeenCalledWith(0.42);
  });

  it("applies the same boosted master-volume taper as the Web Audio output", async () => {
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");

    rustBridge.setMasterVolumePct(80);
    let call = mockAndroid.invoke.mock.calls.find(([cmd]) => cmd === "sg_set_master_volume");
    expect(JSON.parse(call[1]).gain).toBeCloseTo(2.85056, 4);

    rustBridge.setMasterVolumePct(100);
    call = mockAndroid.invoke.mock.calls.findLast(([cmd]) => cmd === "sg_set_master_volume");
    expect(JSON.parse(call[1]).gain).toBeCloseTo(3.4, 4);
  });

  it("maps Workstation Device Rack knobs and toggles accurately in syncFxNow", async () => {
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");

    const fxRack = {
      reverb: { enabled: true, mix: 0.55, decay: 3.5 },
      delay: { enabled: true, mix: 0.4, bpm: 120, division: 0.375, feedback: 0.48 },
      chorus: { enabled: true, mix: 0.5, depth: 0.8 },
      tremolo: { enabled: true, depth: 0.7, mix: 1.0, rate: 5.5 },
      autopan: { enabled: true, depth: 0.8, mix: 0.9, rate: 2.0 },
      rotary: { enabled: true, speedMode: "fast", mix: 0.8 },
      masterEq: {
        enabled: true,
        lowShelf: { gain: { value: 4.5 } },
        midPeak: { gain: { value: -2.0 } },
        highShelf: { gain: { value: 3.0 } },
      },
      tapeSat: { enabled: true, drive: 0.6, mix: 0.9 },
      compressor: { enabled: true, mix: 0.8, ratio: 6 },
      bitcrusher: { enabled: true, mix: 0.7, bits: 6 },
      shimmerReverb: { enabled: true, mix: 0.5, shimmerAmount: 0.8 },
      stereoWidener: { enabled: true, width: 1.6, mix: 1.0 },
      tube: { enabled: true, drive: 0.5, mix: 0.8 },
    };

    rustBridge.syncFxNow(fxRack);
    const fxCall = mockAndroid.invoke.mock.calls.find(([cmd]) => cmd === "sg_sync_fx");
    expect(fxCall).toBeTruthy();

    const parsed = JSON.parse(fxCall[1]);
    expect(parsed.fx.eq_low_db).toBeCloseTo(4.5, 3);
    expect(parsed.fx.eq_mid_db).toBeCloseTo(-2.0, 3);
    expect(parsed.fx.eq_high_db).toBeCloseTo(3.0, 3);
    expect(parsed.fx.rotary_speed).toBeGreaterThanOrEqual(0.65);
    expect(parsed.fx.delay_ms).toBeCloseTo(375, 1);
    expect(parsed.fx.delay_mix).toBeCloseTo(0.4, 3);
    expect(parsed.fx.reverb_mix).toBeCloseTo(0.55, 3);
    expect(parsed.fx.autopan_depth).toBeGreaterThan(0.5);
    expect(parsed.fx.tape_sat).toBeGreaterThan(0.4);
    expect(parsed.fx.comp_amount).toBeGreaterThan(0.4);
    expect(parsed.fx.lofi_amount).toBeGreaterThan(0.3);
  });

  it("surfaces Android sg_sync_fx rejections with a console warning and returns result", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockAndroid.invoke.mockImplementation((cmd) => {
      if (cmd === "sg_sync_fx") {
        return JSON.stringify({ ok: false, error: "native_set_fx_rejected" });
      }
      return "null";
    });
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");

    const result = await rustBridge.syncFxNow({ reverb: { enabled: true, mix: 0.3, decay: 2.0 } });
    expect(result).toEqual({ ok: false, error: "native_set_fx_rejected" });
    expect(warnSpy).toHaveBeenCalledWith(
      "[SoundGig Native Bridge] sg_sync_fx rejected:",
      "native_set_fx_rejected",
    );
    warnSpy.mockRestore();
  });

  it("emits control-plane errors to onError subscribers without breaking note paths", async () => {
    const errors = [];
    mockAndroid.invoke.mockImplementation((cmd) => {
      if (cmd === "sg_sync_fx") {
        return JSON.stringify({ ok: false, error: "fx_bus_rejected" });
      }
      return "null";
    });
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const unsub = rustBridge.onError((evt) => errors.push(evt));

    await rustBridge.syncFxNow({ reverb: { enabled: true, mix: 0.3, decay: 2.0 } });
    expect(errors).toEqual([{ cmd: "sg_sync_fx", error: "fx_bus_rejected" }]);

    unsub();
    await rustBridge.syncFxNow({ reverb: { enabled: true, mix: 0.2, decay: 2.0 } });
    expect(errors).toHaveLength(1);
  });

  it("updates #license-mem-readout when #hud-mem-logger mounts or re-renders after initial HUD ref caching", async () => {
    let memEl = null;
    const makeMemPill = () => {
      const classes = new Set();
      const readout = { textContent: "MEM --" };
      return {
        isConnected: true,
        textContent: "",
        readout,
        querySelector: (sel) => (sel === "#license-mem-readout" ? readout : null),
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          contains: (c) => classes.has(c),
        },
      };
    };

    const midiPill = {
      isConnected: true,
      title: "",
      classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn(), contains: () => false },
    };
    const latVal = { isConnected: true, textContent: "" };
    const latPill = {
      isConnected: true,
      title: "",
      classList: { toggle: vi.fn() },
    };

    globalThis.document = {
      documentElement: { classList: { add: vi.fn(), toggle: vi.fn() } },
      getElementById: (id) => {
        if (id === "hud-midi-pill") return midiPill;
        if (id === "hud-latency-val") return latVal;
        if (id === "hud-latency-pill") return latPill;
        if (id === "hud-mem-logger") return memEl;
        return null;
      },
    };

    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");

    // 1. First telemetry snapshot runs before License Modal has ever been opened (memPill = null)
    rustBridge.applyTelemetrySnapshot({ ramMb: 120, ramBudgetMb: 512, loading: false });
    expect(rustBridge.telemetry.ramMb).toBe(120);

    // 2. License Modal opens and mounts #hud-mem-logger
    memEl = makeMemPill();
    rustBridge.syncMemoryPill();
    expect(memEl.readout.textContent).toBe("RAM 120/512MB");
    expect(memEl.classList.contains("good")).toBe(true);

    // 3. License Modal re-renders with a new #hud-mem-logger DOM node (old node disconnected)
    memEl.isConnected = false;
    const secondMemEl = makeMemPill();
    memEl = secondMemEl;
    rustBridge.applyTelemetrySnapshot({ ramMb: 410, ramBudgetMb: 512, loading: false });
    expect(secondMemEl.readout.textContent).toBe("RAM 410/512MB");
    expect(secondMemEl.classList.contains("warn")).toBe(true);
  });

  it("settles pickUserSound and removes listener when Android bridge returns null or error", async () => {
    const listeners = new Map();
    globalThis.window.addEventListener = vi.fn((type, fn) => {
      listeners.set(type, fn);
    });
    globalThis.window.removeEventListener = vi.fn((type, fn) => {
      if (listeners.get(type) === fn) listeners.delete(type);
    });
    mockAndroid.invoke.mockImplementation((cmd) => {
      if (cmd === "sg_pick_user_sound") return "null";
      return "null";
    });
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");

    const nullRes = await rustBridge.pickUserSound();
    expect(nullRes).toEqual({ ok: false, error: "picker_unavailable" });
    expect(globalThis.window.removeEventListener).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);

    mockAndroid.invoke.mockImplementation((cmd) => {
      if (cmd === "sg_pick_user_sound") {
        return JSON.stringify({ ok: false, error: "Custom bank import requires a Pro license" });
      }
      return "null";
    });
    const errRes = await rustBridge.pickUserSound();
    expect(errRes).toEqual({ ok: false, error: "Custom bank import requires a Pro license" });
    expect(globalThis.window.removeEventListener).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  });

  it("throttles repeated control errors per command without dropping distinct concurrent errors", async () => {
    const errors = [];
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    rustBridge.onError((evt) => errors.push(evt));

    rustBridge._emitControlError("sg_sync_fx", "fx_err_1");
    rustBridge._emitControlError("sg_sync_fx", "fx_err_2");
    rustBridge._emitControlError("sg_sync_patch", "patch_err_1");

    expect(errors).toEqual([
      { cmd: "sg_sync_fx", error: "fx_err_1" },
      { cmd: "sg_sync_patch", error: "patch_err_1" },
    ]);
  });

  it("sanitizes NaN and Infinity layer fields in _buildBaseLayers", async () => {
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const layers = rustBridge._buildBaseLayers(
      {
        isCombiMode: true,
        resolveBankKey: (k) => k,
        layers: [
          {
            enabled: true,
            inst: "acoustic_grand_piano",
            gain: Number.NaN,
            pan: Number.POSITIVE_INFINITY,
            oct: Number.NaN,
            minNote: Number.NaN,
            maxNote: Number.POSITIVE_INFINITY,
            minVel: Number.NaN,
            maxVel: Number.NEGATIVE_INFINITY,
            fxSend: Number.NaN,
            cutoffHz: Number.POSITIVE_INFINITY,
            hpfHz: Number.NaN,
            eqLowDb: Number.NaN,
            eqMidDb: Number.POSITIVE_INFINITY,
            eqHighDb: Number.NEGATIVE_INFINITY,
            attackS: Number.NaN,
            releaseS: Number.POSITIVE_INFINITY,
          },
        ],
      },
      0,
      127,
    );
    expect(layers).toHaveLength(1);
    const l = layers[0];
    expect(l.gain).toBe(0.85);
    expect(l.pan).toBe(0);
    expect(l.oct).toBe(0);
    expect(l.keyLow).toBe(0);
    expect(l.keyHigh).toBe(127);
    expect(l.velLow).toBe(1);
    expect(l.velHigh).toBe(127);
    expect(l.fxSend).toBe(1.0);
    expect(l.cutoffHz).toBe(18000);
    expect(l.hpfHz).toBe(0);
    expect(l.eqLowDb).toBe(0);
    expect(l.eqMidDb).toBe(0);
    expect(l.eqHighDb).toBe(0);
    expect(l.attackS).toBe(0.004);
    expect(l.releaseS).toBe(0.34);
  });

  it("cancels a pending queueFxSync microtask when syncFxNow runs immediately", async () => {
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const fxRack = { reverb: { enabled: true, mix: 0.35, decay: 2.0 } };

    mockAndroid.invoke.mockClear();
    rustBridge.queueFxSync(fxRack);
    rustBridge.syncFxNow(fxRack);
    await Promise.resolve();
    await Promise.resolve();

    const fxCalls = mockAndroid.invoke.mock.calls.filter(([cmd]) => cmd === "sg_sync_fx");
    expect(fxCalls).toHaveLength(1);
  });

  it("flushes a post-syncFxNow queueFxSync called in the same tick", async () => {
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const rackA = { reverb: { enabled: true, mix: 0.2, decay: 2.0 } };
    const rackB = { reverb: { enabled: true, mix: 0.85, decay: 3.0 } };

    mockAndroid.invoke.mockClear();
    rustBridge.queueFxSync(rackA);
    rustBridge.syncFxNow(rackA);
    rustBridge.queueFxSync(rackB);
    await Promise.resolve();
    await Promise.resolve();

    const fxCalls = mockAndroid.invoke.mock.calls.filter(([cmd]) => cmd === "sg_sync_fx");
    expect(fxCalls).toHaveLength(2);
    expect(JSON.parse(fxCalls[0][1]).fx.reverb_mix).toBeCloseTo(0.2, 3);
    expect(JSON.parse(fxCalls[1][1]).fx.reverb_mix).toBeCloseTo(0.85, 3);
  });

  it("dedupes queuePatchSync with syncPatchNow and flushes subsequent same-tick queuePatchSync", async () => {
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    const mleA = { activeSingleInst: "acoustic_grand_piano", resolveBankKey: (k) => k };
    const mleB = { activeSingleInst: "electric_piano_1", resolveBankKey: (k) => k };

    mockAndroid.invoke.mockClear();
    rustBridge.queuePatchSync(mleA);
    rustBridge.syncPatchNow(mleA);
    rustBridge.queuePatchSync(mleB);
    await Promise.resolve();
    await Promise.resolve();

    const patchCalls = mockAndroid.invoke.mock.calls.filter(([cmd]) => cmd === "sg_sync_patch");
    expect(patchCalls).toHaveLength(2);
    expect(JSON.parse(patchCalls[0][1]).payload.name).toBe("acoustic_grand_piano");
    expect(JSON.parse(patchCalls[1][1]).payload.name).toBe("electric_piano_1");
  });

  it("emits sg_sync_patch rejection warnings/errors while silencing benign stale_*_seq drops", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errors = [];
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    rustBridge.onError((evt) => errors.push(evt));

    mockAndroid.invoke.mockImplementation((cmd) => {
      if (cmd === "sg_sync_patch") return JSON.stringify({ ok: false, error: "entitlement_required" });
      if (cmd === "sg_sync_fx") return JSON.stringify({ ok: false, error: "stale_fx_seq" });
      return "null";
    });
    const mle = { activeSingleInst: "acoustic_grand_piano", resolveBankKey: (k) => k };
    await rustBridge.syncPatchNow(mle);
    await rustBridge.syncFxNow({ reverb: { enabled: true, mix: 0.2, decay: 2.0 } });

    expect(errors).toEqual([{ cmd: "sg_sync_patch", error: "entitlement_required" }]);
    expect(warnSpy).toHaveBeenCalledWith(
      "[SoundGig Native Bridge] sg_sync_patch rejected:",
      "entitlement_required",
    );
    expect(warnSpy).not.toHaveBeenCalledWith(
      "[SoundGig Native Bridge] sg_sync_fx rejected:",
      "stale_fx_seq",
    );

    mockAndroid.invoke.mockImplementation((cmd) => {
      if (cmd === "sg_sync_patch") return JSON.stringify({ ok: false, error: "stale_patch_seq" });
      return "null";
    });
    await rustBridge.syncPatchNow(mle);
    expect(errors).toHaveLength(1);
    warnSpy.mockRestore();
  });

  it("surfaces Android async ioExec patchLoadError telemetry once via onError and warning", async () => {
    globalThis.document.documentElement.classList.toggle = vi.fn();
    globalThis.document.getElementById = () => null;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errors = [];
    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    rustBridge.onError((evt) => errors.push(evt));

    rustBridge.applyTelemetrySnapshot({ patchLoadError: null });
    expect(errors).toHaveLength(0);

    rustBridge.applyTelemetrySnapshot({ patchLoadError: "async_patch_load_failed" });
    expect(errors).toEqual([{ cmd: "sg_sync_patch", error: "async_patch_load_failed" }]);
    expect(warnSpy).toHaveBeenCalledWith(
      "[SoundGig Native Bridge] sg_sync_patch async load failed:",
      "async_patch_load_failed",
    );
    warnSpy.mockRestore();
  });

  it("toggles .is-loading on #hud-sound-cockpit diff-only from telemetry.loading", async () => {
    const soundCockpit = { isConnected: true, classList: { toggle: vi.fn() } };
    globalThis.document.documentElement.classList.toggle = vi.fn();
    globalThis.document.getElementById = (id) =>
      id === "hud-sound-cockpit" ? soundCockpit : null;

    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    rustBridge.applyTelemetrySnapshot({ loading: true });
    rustBridge.applyTelemetrySnapshot({ loading: true });
    rustBridge.applyTelemetrySnapshot({ loading: false });

    expect(soundCockpit.classList.toggle).toHaveBeenCalledTimes(2);
    expect(soundCockpit.classList.toggle).toHaveBeenNthCalledWith(1, "is-loading", true);
    expect(soundCockpit.classList.toggle).toHaveBeenNthCalledWith(2, "is-loading", false);
  });

  it("adds Bluetooth/wired-audio hint to Android latency tooltip when latency exceeds 35ms", async () => {
    const latVal = { isConnected: true, textContent: "" };
    const latPill = { isConnected: true, title: "", classList: { toggle: vi.fn() } };
    globalThis.document.documentElement.classList.toggle = vi.fn();
    globalThis.document.getElementById = (id) =>
      id === "hud-latency-val" ? latVal : id === "hud-latency-pill" ? latPill : null;

    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    rustBridge.applyTelemetrySnapshot({
      latencyMs: 62.5,
      audioDevice: "Android Oboe AAudio (Low-Latency)",
      renderUs: 140,
      activeVoices: 4,
    });
    expect(latPill.title).toContain("High latency (check Bluetooth / use wired audio)");
  });

  it("tracks patchLoading from telemetry snapshots and updates the fixed-width HUD badge", async () => {
    const badge = { textContent: "", setAttribute: vi.fn() };
    globalThis.document.documentElement.classList.toggle = vi.fn();
    globalThis.document.getElementById = (id) =>
      id === "hud-patch-loading-badge" ? badge : null;

    const { rustBridge } = await import("../src/audio/rust-native-bridge.js");
    rustBridge.applyTelemetrySnapshot({ patchLoading: true });
    expect(rustBridge.patchLoading).toBe(true);
    expect(badge.textContent).toBe("LOADING");
    expect(badge.setAttribute).toHaveBeenCalledWith("aria-hidden", "false");

    rustBridge.applyTelemetrySnapshot({ patchLoading: false });
    expect(rustBridge.patchLoading).toBe(false);
    expect(badge.textContent).toBe("");
    expect(badge.setAttribute).toHaveBeenCalledWith("aria-hidden", "true");
  });
});

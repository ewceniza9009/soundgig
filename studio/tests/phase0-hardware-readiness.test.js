import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Arpeggiator } from "../src/audio/arpeggiator.js";
import { multiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { ALLOWED_NATIVE_COMMANDS, rustBridge } from "../src/audio/rust-native-bridge.js";
import { parseTonicRootKey, tonicDroneEngine } from "../src/audio/tonic-drone-engine.js";
import {
  getVelocityCurve,
  onVelocityCurveChange,
  setCurveExponent,
  setVelocityCurve,
  shapeVelocity,
  toNativeVelCurve,
} from "../src/midi/velocity-curve.js";
import {
  isStageLocked,
  loadPersistedStageLock,
  setStageLocked,
  STAGE_LOCK_STORAGE_KEY,
} from "../src/utils/stage-lock.js";

const readSrc = (rel) => readFileSync(resolve(import.meta.dirname, "..", rel), "utf8");

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

describe("Phase 0 — Velocity Curve, Native Sync & Android USB MIDI Readiness", () => {
  afterEach(() => {
    setVelocityCurve("linear");
  });

  it("supports fixed 100 preset, maps curve polarity accurately to Rust, and notifies listeners", () => {
    const events = [];
    const unsub = onVelocityCurveChange((detail) => events.push(detail));
    try {
      setVelocityCurve("fixed");
      expect(getVelocityCurve()).toBe("fixed");
      expect(shapeVelocity(1)).toBe(100);
      expect(shapeVelocity(127)).toBe(100);
      expect(toNativeVelCurve("fixed")).toBe("fixed100");
      expect(toNativeVelCurve("punch")).toBe("easy");
      expect(toNativeVelCurve("soft")).toBe("heavy");
      expect(toNativeVelCurve("linear")).toBe("linear");

      setCurveExponent(0.7);
      expect(toNativeVelCurve("custom", 0.7)).toBe("easy");
      expect(toNativeVelCurve("custom", 1.45)).toBe("heavy");
      expect(toNativeVelCurve("custom", 2.0)).toBe("exponential");
      expect(toNativeVelCurve("custom", 1.0)).toBe("linear");
      expect(events.length).toBeGreaterThanOrEqual(2);
    } finally {
      unsub();
    }
  });

  it("exposes MIDI Velocity Curve in NativeAudioCockpit and re-shows keyboard strip on Android with USB MIDI", () => {
    const cockpit = readSrc("src/components/native-audio-cockpit.js");
    expect(cockpit).toContain('id="sg-cp-vel-curve"');
    expect(cockpit).toContain("setVelocityCurve");

    const kbCss = readSrc("src/css/keyboard.css");
    expect(kbCss).toMatch(
      /html\.sg-android-native\s+\.velocity-curve-unit\s*\{[\s\S]*display:\s*none\s*!important/,
    );
    expect(kbCss).toMatch(
      /html\.sg-android-native\.sg-has-usb-midi\s+\.velocity-curve-unit\s*\{[\s\S]*display:\s*inline-flex\s*!important/,
    );
  });
});

describe("Phase 0 — Real Stage Lock & Rig Backup Label Clarity", () => {
  afterEach(() => {
    setStageLocked(false);
  });

  it("persists and restores Stage Lock state cleanly", () => {
    const storage = createMemoryStorage();
    expect(loadPersistedStageLock(storage)).toBe(false);
    expect(setStageLocked(true, storage)).toBe(true);
    expect(storage.getItem(STAGE_LOCK_STORAGE_KEY)).toBe("1");
    expect(isStageLocked(storage)).toBe(true);

    // Simulate page reload by clearing DOM attribute and restoring from storage
    if (typeof document !== "undefined") {
      document.documentElement.removeAttribute("data-stage-lock");
    }
    expect(loadPersistedStageLock(storage)).toBe(true);
    expect(isStageLocked(storage)).toBe(true);
    expect(setStageLocked(false, storage)).toBe(false);
    expect(storage.getItem(STAGE_LOCK_STORAGE_KEY)).toBe("0");
  });

  it("guards Rig save/export/import, Shift+F1-F8, and Setlist add/delete/import handlers", () => {
    const hud = readSrc("src/components/gig-hud.js");
    expect(hud).toContain("loadPersistedStageLock()");
    expect(hud).toContain("Export Full Rig Backup (.mkgig)");
    expect(hud).toContain("Import Full Rig Backup (.mkgig)");
    expect(hud).toContain("isStageLocked()");
    expect(hud).toContain("isLiveGigSafety()");
    // HEALTH/SAFE moved to SYSTEM popover in top HUD
    expect(hud).toContain("btn-hud-system-popover");
    expect(hud).toContain("_renderSystemPopover");
    expect(hud).toContain("_closeSystemPopover");
    expect(hud).toContain("hud-system-popover");
    expect(hud).not.toMatch(/const\s+isStageLocked\s*=\s*isStageLocked\(/);
    expect(hud).toContain("const stageLocked = isStageLocked();");
    expect(hud).toContain("z-index: 10060");
    expect(hud).toContain('if (sysBtn && !this._systemPopoverBound)');
    expect(hud).not.toContain('sgIcon("activity"');
    expect(hud).toContain("sys-live-safety-toggle");
    expect(hud).toContain("sys-stage-lock-toggle");
    expect(hud).toContain("sys-health-btn");
    expect(hud).not.toContain("sys-license-btn");
    expect(hud).not.toContain("sys-fullscreen-btn");
    expect(hud).toContain("window.innerWidth - popW - 8");
    const renderSysStart = hud.indexOf("_renderSystemPopover() {");
    const renderSysSlice = hud.slice(renderSysStart, renderSysStart + 600);
    const closeIdx = renderSysSlice.indexOf("this._closeSystemPopover();");
    const expandedIdx = renderSysSlice.indexOf('toggle.setAttribute("aria-expanded", "true");');
    expect(closeIdx).toBeGreaterThan(-1);
    expect(expandedIdx).toBeGreaterThan(closeIdx);
    expect(hud).toContain("date: BUILD_DATE");
    expect(hud).toContain("saveAutoGigBackupBeforeRiskyChange");
    expect(hud).toContain("recordSessionEvent");
    // Compact HUD keeps the active rig chip and tucked action capsule instead of the old history strip.
    expect(hud).toContain("hud-active-rig-chip");
    expect(hud).toContain("hud-rig-actions-toggle");

    const reg = readSrc("src/components/registration-manager.js");
    expect(reg).toContain("if (isStageLocked())");

    const setlist = readSrc("src/components/setlist-drawer.js");
    expect(setlist).toContain("_resolveMissingAssets(active)");
    expect(setlist).toContain("data-missing-action");
    expect(setlist).toContain("saveAutoGigBackupBeforeRiskyChange()");
    expect(setlist).toContain("previewRecallIndex(index)");
    expect(setlist).toContain("if (isStageLocked()) return;");
    expect(setlist).toContain("this._stageMode = true;");
    const lockGuardCount = (setlist.match(/if \(isStageLocked\(\)\) return;/g) || []).length;
    expect(lockGuardCount).toBeGreaterThanOrEqual(16);

    const browser = readSrc("src/components/custom-patch-browser.js");
    for (const fn of ["handleSavePatch", "handleRenamePatch", "handleUpdatePatch", "handleDeletePatch"]) {
      const idx = browser.indexOf(`async ${fn}(`);
      expect(idx).toBeGreaterThan(-1);
      expect(browser.slice(idx, idx + 180)).toContain("if (isStageLocked())");
    }

    const stageUi = readSrc("src/components/multi-layer-ui.js");
    const initBtnIdx = stageUi.indexOf("#init-layers-btn");
    expect(initBtnIdx).toBeGreaterThan(-1);
    expect(stageUi.slice(initBtnIdx, initBtnIdx + 200)).toContain("if (isStageLocked()) return;");

    const splitUi = readSrc("src/components/split-console-ui.js");
    for (const btnId of ["#btn-split-save", "#btn-split-update", "#btn-split-rename", "#btn-split-delete"]) {
      const idx = splitUi.indexOf(`querySelector("${btnId}")?.addEventListener`);
      expect(idx).toBeGreaterThan(-1);
      expect(splitUi.slice(idx, idx + 140)).toContain("if (isStageLocked()) return;");
    }

    const hudCss = readSrc("src/css/workstation-hud.css");
    expect(hudCss).toContain(":not(#btn-hud-system-popover)");
    expect(hudCss).toContain("body.live-gig-safety #btn-hud-system-popover");
    for (const sel of [
      "#btn-setlist-stage-mode",
      ".setlist-drag-grip",
      "[data-move-up]",
      "[data-move-down]",
      "#save-patch-btn",
      ".patch-rename-btn",
      ".patch-update-btn",
      ".patch-del-btn",
      "#init-layers-btn",
      "#btn-split-save",
      "#btn-split-update",
      "#btn-split-rename",
      "#btn-split-delete",
    ]) {
      expect(hudCss).toContain(`html[data-stage-lock="true"] ${sel}`);
    }
  });

  it("layers Akord custom select popover above License and Search modals", () => {
    const akordCss = readSrc("src/css/akord-theme.css");
    const backdropMatch = akordCss.match(/\.ak-select-backdrop\s*\{[\s\S]*?z-index:\s*(\d+)/);
    const panelMatch = akordCss.match(/\.ak-select-panel\s*\{[\s\S]*?z-index:\s*(\d+)/);
    expect(backdropMatch).toBeTruthy();
    expect(panelMatch).toBeTruthy();
    const backdropZ = Number(backdropMatch[1]);
    const panelZ = Number(panelMatch[1]);
    expect(backdropZ).toBeGreaterThan(100000);
    expect(panelZ).toBeGreaterThan(backdropZ);
  });
});

describe("Phase 0 — Song Key to Tonic Pad Root Sync", () => {
  afterEach(() => {
    tonicDroneEngine.activeKey = null;
    tonicDroneEngine.preparedKey = null;
  });

  it("normalizes free-form musical key strings into canonical Tonic Pad keys", () => {
    expect(parseTonicRootKey("G")).toBe("G");
    expect(parseTonicRootKey("Em")).toBe("E");
    expect(parseTonicRootKey("F#m")).toBe("F#");
    expect(parseTonicRootKey("Db major")).toBe("C#");
    expect(parseTonicRootKey("Bb min")).toBe("Bb");
    expect(parseTonicRootKey("G#")).toBe("Ab");
    expect(parseTonicRootKey("  eb  ")).toBe("Eb");
    expect(parseTonicRootKey("")).toBeNull();
    expect(parseTonicRootKey("123")).toBeNull();
  });

  it("prepares key silently when stopped and crossfades when already active", () => {
    tonicDroneEngine.activeKey = null;
    const playSpy = vi.spyOn(tonicDroneEngine, "playDrone").mockImplementation(() => {});
    try {
      expect(tonicDroneEngine.syncToSongKey("G")).toBe("G");
      expect(tonicDroneEngine.preparedKey).toBe("G");
      expect(playSpy).not.toHaveBeenCalled();

      tonicDroneEngine.activeKey = "C";
      expect(tonicDroneEngine.syncToSongKey("F#m")).toBe("F#");
      expect(tonicDroneEngine.preparedKey).toBe("F#");
      expect(playSpy).toHaveBeenCalledWith("F#", { crossfadeSec: 1.6, forceRetrigger: true });
    } finally {
      playSpy.mockRestore();
    }
  });
});

describe("Phase 0 — Triton ARP UI & Native sg_set_arp Bridge Sync", () => {
  it("allow-lists sg_set_arp and wires Triton ARP selectors to arpeggiator", () => {
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_set_arp")).toBe(true);
    const triton = readSrc("src/components/triton-workstation-ui.js");
    expect(triton).toContain("arpeggiator.setPattern");
    expect(triton).toContain("arpeggiator.setRate");
  });

  it("delegates supported patterns to native Rust without starting a duplicate JS timer", () => {
    const prevEnabled = rustBridge.enabled;
    const prevSyncArp = rustBridge.syncArp;
    const prevNoteOn = multiLayerEngine.noteOn;
    const prevNoteOff = multiLayerEngine.noteOff;
    const syncArp = vi.fn();
    const noteOn = vi.fn();
    const noteOff = vi.fn();

    rustBridge.enabled = true;
    rustBridge.syncArp = syncArp;
    multiLayerEngine.noteOn = noteOn;
    multiLayerEngine.noteOff = noteOff;

    const arp = new Arpeggiator();
    try {
      arp.setPattern("up_down");
      arp.setRate("1/16");
      arp.setEnabled(true);
      expect(arp.isNativeDelegated()).toBe(true);
      expect(arp.isNativeArpActive()).toBe(true);
      expect(syncArp).toHaveBeenCalled();

      arp.handleNoteOn(60, 100);
      expect(noteOn).toHaveBeenCalledWith(60, 100);
      expect(arp._refill).toBeNull();

      arp.handleNoteOff(60);
      expect(noteOff).toHaveBeenCalledWith(60);

      // Native Rust ARP now has parity for gospel_roll and gospel_swing
      arp.setPattern("gospel_roll");
      arp.setRate("gospel_swing");
      expect(arp.isNativeDelegated()).toBe(true);
      expect(arp.isNativeArpActive()).toBe(true);
    } finally {
      arp.setEnabled(false);
      rustBridge.enabled = prevEnabled;
      rustBridge.syncArp = prevSyncArp;
      multiLayerEngine.noteOn = prevNoteOn;
      multiLayerEngine.noteOff = prevNoteOff;
    }
  });
});

describe("Piano bar velocity control & simultaneous slider + key touch", () => {
  it("lets touch velocity be DYN or a fixed PP-SFZ level and shows live velocity", () => {
    const kb = readSrc("src/components/virtual-keyboard.js");
    expect(kb).toContain('<option value="dynamic" selected>DYN</option>');
    expect(kb).toContain("touchFixedVelocity");
    expect(kb).toContain("showLiveVelocity(velocity)");
    const midi = readSrc("src/midi/midi-manager.js");
    expect(midi).toContain("showLiveVelocity");
  });

  it("never preventDefaults touchmoves from fingers that are not playing a piano key", () => {
    const kb = readSrc("src/components/virtual-keyboard.js");
    expect(kb).toContain("movesPianoFinger");
    expect(kb).toContain("if (!this.activeTouches.has(t.identifier)) continue;");
    const fx = readSrc("src/components/fx-rack-ui.js");
    expect(fx).toContain("knobTouchId");
    expect(fx).not.toContain('e.type === "touchmove" ? e.touches?.[0] : e');
  });
});

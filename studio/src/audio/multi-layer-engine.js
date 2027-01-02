/**
 * Workstation Multi-Layer (COMBI) & Triton Program Sound Engine
 * Driven by NativePcmEngine with pre-decoded RAM AudioBuffers for TRUE 0.00ms touch-to-sound latency.
 * Stacks up to 4 simultaneous genuine 24-bit PCM instrument layers on every keypress
 * with independent volume faders, octave transpositions, and Korg IFX/MFX effects.
 */

import {
  NativePcmEngine,
  getInstrumentTrimGain,
  INST_ALIASES,
} from "./native-pcm-engine.js";
import { audioCore } from "./audio-core.js";
import { synthEngine, INSTRUMENT_PATCHES } from "./synth-engine.js";
import {
  tritonVaEngine,
  TritonVirtualAnalogEngine,
} from "./triton-va-engine.js";
import { getTritonProgramById } from "../triton/combi-timbres.js";
import { SynthWorkletNode } from "./worklet/synth-worklet-node.js";
import { PcmWorkletNode } from "./worklet/pcm-worklet-node.js";
import { HD_SOUNDBANKS, isPadSound } from "./soundbanks.js";
import { midiOutManager } from "../midi/midi-out.js";
import { registerBudgetProvider, onMemoryEvict } from "./memory-manager.js";
import { rustBridge } from "./rust-native-bridge.js";

export { HD_SOUNDBANKS, isPadSound };

export const MAX_COMBI_LAYERS = 8;

export {
  COMBI_TIMBRES,
  getTimbreDisplayName,
  getUserBanks,
  registerUserBank,
  unregisterUserBank,
} from "./multilayer/timbre-registry.js";
import {
  DEFAULT_COMBI_FX_PRESETS,
  COMBI_PRESETS,
} from "./multilayer/combi-presets.js";

export { DEFAULT_COMBI_FX_PRESETS, COMBI_PRESETS };

export class MultiLayerEngine {
  constructor() {
    this.pcmEngine = null;
    this.activeCombi = COMBI_PRESETS.ballad_master;
    this.isCombiMode = true; // Signature Synthage + Triton Strings Combi active on boot!
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.activeSingleInst = "acoustic_grand_piano";
    this.synthPatch = null;
    this.layers = JSON.parse(JSON.stringify(this.activeCombi.layers));
    this._resolveLayerVaProgs(this.layers);
    this.isDualLayerActive = false; // Dedicated dual-layer toggle state for live stage performance

    // Keyboard split: two fully assignable zones. Notes below splitPointMidi hit the
    // LOWER zone; notes at/above hit the UPPER zone. Each zone carries its own
    // instrument, insert FX, gain and octave shift, routed through dedicated split
    // insert buses (lower/upper) exactly like a combi rack strip.
    this.isSplitMode = false;
    this.splitPointMidi = 60; // Middle C split
    this.splitZones = {
      lower: {
        inst: "synth_bass_1",
        name: "Moog Prodigy Punch Bass",
        fx: "clean",
        gain: 1.0,
        oct: 0,
        sustain: true,
      },
      upper: { inst: null, name: null, fx: "clean", gain: 1.0, oct: 0, sustain: true }, // inst null = follow current stack
    };
    this.onSplitChangeCallback = null;
    this.splitChangeListeners = new Set();

    this.onPanicCallback = null;
    this._panicHooks = new Set();
    this._noteHooks = new Set();

    this.onLayerChangeCallback = null;
    this.layerChangeListeners = new Set();
    this.onLayerActivityCallback = null;
    this._layerActivityListeners = new Set();
    this._vaEngines = new Map(); // VA oscillator engine per combi layer program

    // Sound-loading feedback: fires true while a newly selected preset's
    // instruments are still decoding, false when playback-ready. Consumed by
    // the HUD live-text display so a still-decoding preset never reads as
    // "laggy silence".
    this.onSoundLoadingCallback = null;

    // AudioWorklet bridge: live VA notes route here for zero-jank playback
    this._workletNode = null;
    this._workletReady = false;

    // PCM AudioWorklet: sample playback on the audio thread
    this._pcmWorkletNode = null;
    this._pcmWorkletReady = false;

    // Held-note max sustain (no pedal): notes ring while keys are held, then
    // fade after heldNoteSec. Sustain pedal state tracked here for the timers.
    this.sustainPedalActive = false;
    this.heldNotes = new Set();
    this._heldNoteTimers = new Map();

    // Scheduled visual callbacks must not outlive the song/scheduler generation
    // that created them. Demo switching panics the audio engine, so visuals are
    // canceled through the same lifecycle instead of lingering as raw timers.
    this._scheduledVisualTimers = new Set();
    this._visualGeneration = 0;

    // Ambient Pad Sidechain Ducking: smoothly dips Layer 1 (pad/strings) when Layer 0 (piano/lead) plays.
    // Modern stage workstation standard (MainStage / Sunday Keys): active by default so ambient pads never blast.
    this.isPadDuckingEnabled = true;
    try {
      if (typeof localStorage !== "undefined") {
        const stored = localStorage.getItem("soundgig_pad_ducking");
        if (stored !== null) {
          this.isPadDuckingEnabled = stored === "1";
        }
      }
    } catch (e) {}
    this.activeLeadNotes = 0;
    this.padDuckingListeners = new Set();

    // User settings (persisted to localStorage)
    this.settings = {
      // Sustain
      sustainHoldSec: 7, // pedal held: auto-release timeout (3–30s)
      sustainDecayTau: 2.4, // pedal held: decay rate (0.5–8s)
      heldNoteSec: 15, // NO pedal, key held: rings for this long, then fades (2–60s)
      // Audio
      polyphonyCap:
        typeof navigator !== "undefined" &&
        /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
          ? 48
          : 96, // max simultaneous voices (16–128)
      masterVolumePct: 80, // default master volume on load (0–100)
      // Keyboard
      defaultOctave: 4, // starting octave (1–7)
      defaultVelocity: 95, // default note velocity (1–127)
      // UI
      theme: "dark", // "dark" or "light"
      tabRestore: true, // remember last active tab on reload
      lastTab: "triton", // default active view: Triton Workstation Main Bay
    };
    try {
      if (typeof localStorage !== "undefined") {
        const raw = JSON.parse(localStorage.getItem("soundgig_settings"));
        if (raw && typeof raw === "object") {
          const s = this.settings;
          if (typeof raw.sustainHoldSec === "number")
            s.sustainHoldSec = Math.max(3, Math.min(30, raw.sustainHoldSec));
          if (typeof raw.sustainDecayTau === "number")
            s.sustainDecayTau = Math.max(0.5, Math.min(8, raw.sustainDecayTau));
          if (typeof raw.heldNoteSec === "number")
            s.heldNoteSec = Math.max(2, Math.min(60, raw.heldNoteSec));
          if (typeof raw.polyphonyCap === "number")
            s.polyphonyCap = Math.max(16, Math.min(128, raw.polyphonyCap));
          if (typeof raw.masterVolumePct === "number")
            s.masterVolumePct = Math.max(0, Math.min(100, raw.masterVolumePct));
          if (typeof raw.defaultOctave === "number")
            s.defaultOctave = Math.max(1, Math.min(7, raw.defaultOctave));
          if (typeof raw.defaultVelocity === "number")
            s.defaultVelocity = Math.max(1, Math.min(127, raw.defaultVelocity));
          if (raw.theme === "dark" || raw.theme === "light")
            s.theme = raw.theme;
          if (typeof raw.tabRestore === "boolean")
            s.tabRestore = raw.tabRestore;
          if (
            typeof raw.lastTab === "string" &&
            raw.lastTab &&
            raw.lastTab !== "keys"
          ) {
            s.lastTab = raw.lastTab;
          } else {
            s.lastTab = "triton";
          }
        }
      }
    } catch (e) {}

    this._masterPct = this.settings.masterVolumePct ?? 80;
    try {
      if (typeof localStorage !== "undefined") {
        const savedVol = localStorage.getItem("soundgig_master_volume_pct");
        if (savedVol !== null) {
          const parsed = parseInt(savedVol, 10);
          if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) {
            this._masterPct = parsed;
            this.settings.masterVolumePct = parsed;
          }
        }
      }
    } catch (e) {}
  }

  updateSetting(key, value) {
    const s = this.settings;
    switch (key) {
      case "sustainHoldSec":
        s.sustainHoldSec = Math.max(3, Math.min(30, Number(value) || 7));
        break;
      case "sustainDecayTau":
        s.sustainDecayTau = Math.max(0.5, Math.min(8, Number(value) || 2.4));
        break;
      case "heldNoteSec":
        s.heldNoteSec = Math.max(2, Math.min(60, Number(value) || 15));
        break;
      case "polyphonyCap":
        s.polyphonyCap = Math.max(16, Math.min(128, Number(value) || 64));
        break;
      case "masterVolumePct":
        s.masterVolumePct = Math.max(0, Math.min(100, Number(value) || 50));
        break;
      case "defaultOctave":
        s.defaultOctave = Math.max(1, Math.min(7, Number(value) || 4));
        break;
      case "defaultVelocity":
        s.defaultVelocity = Math.max(1, Math.min(127, Number(value) || 95));
        break;
      case "theme":
        s.theme = value === "light" ? "light" : "dark";
        break;
      case "tabRestore":
        s.tabRestore = !!value;
        break;
      case "lastTab":
        s.lastTab = value && value !== "keys" ? String(value) : "triton";
        break;
    }
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_settings", JSON.stringify(s));
      }
    } catch (e) {}
    // Apply immediately where needed
    if (key === "masterVolumePct" && audioCore) {
      try {
        audioCore.setMasterVolume(s.masterVolumePct / 100);
      } catch (e) {}
    }
    if (key === "polyphonyCap" && this.pcmEngine) {
      if (typeof this.pcmEngine.setPolyphonyCap === "function") {
        this.pcmEngine.setPolyphonyCap(s.polyphonyCap);
      } else {
        this.pcmEngine.MAX_VOICES = s.polyphonyCap;
      }
      if (
        this._pcmWorkletNode &&
        typeof this._pcmWorkletNode.setPolyphonyCap === "function"
      ) {
        this._pcmWorkletNode.setPolyphonyCap(s.polyphonyCap);
      }
    }
    if (key === "sustainDecayTau" && this._workletReady && this._workletNode) {
      try {
        this._workletNode.setParam("sustainTau", s.sustainDecayTau);
      } catch (e) {}
    }
    if (
      key === "sustainHoldSec" ||
      key === "sustainDecayTau" ||
      key === "heldNoteSec"
    ) {
      if (this._pcmWorkletNode && this._pcmWorkletNode.setSustainSettings) {
        this._pcmWorkletNode.setSustainSettings(
          s.sustainHoldSec,
          s.sustainDecayTau,
          s.heldNoteSec,
        );
      }
      if (this.pcmEngine && this.pcmEngine.updateSustainSettings) {
        this.pcmEngine.updateSustainSettings(
          s.sustainHoldSec,
          s.sustainDecayTau,
          s.heldNoteSec,
        );
      }
    }
    if (key === "theme") {
      document.documentElement.setAttribute("data-theme", s.theme);
      document.body?.classList?.toggle("stage-sunlight-mode", s.theme === "light");
    }
  }

  togglePadDucking(enabled) {
    this.isPadDuckingEnabled =
      enabled !== undefined ? !!enabled : !this.isPadDuckingEnabled;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(
          "soundgig_pad_ducking",
          this.isPadDuckingEnabled ? "1" : "0",
        );
      }
    } catch (e) {}

    // If disabled while notes are sustained, restore all secondary layers (1, 2, 3) and reset lead counter
    if (!this.isPadDuckingEnabled) {
      this.activeLeadNotes = 0;
      if (this.pcmEngine && this.pcmEngine.layerInserts) {
        const ctx = audioCore.ctx;
        if (ctx) {
          for (let i = 1; i < 4; i++) {
            if (this.pcmEngine.layerInserts[i]) {
              this.pcmEngine.layerInserts[i].input.gain.setTargetAtTime(
                1.0,
                ctx.currentTime,
                0.05,
              );
            }
          }
        }
      }
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("soundgig-pad-ducking-changed", {
          detail: { enabled: this.isPadDuckingEnabled },
        }),
      );
    }
    for (const cb of this.padDuckingListeners) {
      try {
        cb(this.isPadDuckingEnabled);
      } catch (e) {}
    }
  }

  addPadDuckingListener(cb) {
    if (typeof cb === "function") this.padDuckingListeners.add(cb);
  }

  removePadDuckingListener(cb) {
    this.padDuckingListeners.delete(cb);
  }

  setMasterFilter(cutoffHz, resonance = 1.0) {
    audioCore.setMasterFilter(cutoffHz, resonance);
  }

  setSpaceSend(amount) {
    audioCore.setSpaceSend(amount);
  }

  getVaEngineFor(prog, gain = 1, slotIdx = 0) {
    const key = "va_slot_" + slotIdx;
    let eng = this._vaEngines.get(key);
    if (!eng) {
      eng = new TritonVirtualAnalogEngine();
      eng._sustainSettings = this.settings;
      this.init();
      let dest = null;
      if (this.pcmEngine) {
        if (slotIdx >= 0 && slotIdx < 4 && this.pcmEngine.layerInserts?.[slotIdx]) {
          dest = this.pcmEngine.layerInserts[slotIdx].input;
        } else if (slotIdx === 4 && this.pcmEngine.splitZoneInserts?.lower) {
          dest = this.pcmEngine.splitZoneInserts.lower.input;
        } else if (slotIdx === 5 && this.pcmEngine.splitZoneInserts?.upper) {
          dest = this.pcmEngine.splitZoneInserts.upper.input;
        }
      }
      eng.init(dest);
      this._vaEngines.set(key, eng);
    }
    eng.setProgram(prog);
    this._syncWorkletParams(prog);
    if (typeof gain === "number" && gain > 0 && eng.config) {
      eng.config.masterGain = 0.82 * Math.min(1.15, Math.max(0.5, gain));
    }
    return eng;
  }

  vaAllNotesOff() {
    this._vaEngines.forEach((eng) => {
      try {
        eng.allNotesOff();
      } catch (err) {
        /* voice pool may be mid-init */
      }
    });
  }

  allNotesOff(preserveLooper = false) {
    this.setSustainPedal(false);
    if (this.pcmEngine) {
      try { this.pcmEngine.allNotesOff(preserveLooper); } catch (e) {}
    }
    try { tritonVaEngine.allNotesOff(); } catch (e) {}
    tritonVaEngine.sustainPedal = false;
    this.vaAllNotesOff();
    try { synthEngine.panic(); } catch (e) {}
    if (this._workletReady && this._workletNode) {
      try { this._workletNode.allNotesOff(); } catch (e) {}
    }
    this._clearHeldNoteState();
  }

  isPadSound(instKey) {
    return isPadSound(instKey);
  }

  addLayerChangeListener(cb) {
    if (typeof cb === "function") this.layerChangeListeners.add(cb);
  }

  removeLayerChangeListener(cb) {
    this.layerChangeListeners.delete(cb);
  }

  notifyLayerChange() {
    if (rustBridge.enabled) {
      rustBridge.queuePatchSync(this);
    }
    if (this.onLayerChangeCallback) {
      try {
        this.onLayerChangeCallback(this.layers);
      } catch (e) {}
    }
    for (const cb of this.layerChangeListeners) {
      try {
        cb(this.layers);
      } catch (e) {}
    }
    this.saveSessionSoon();
  }

  setMasterVolumePct(pct) {
    this._masterPct = Math.max(0, Math.min(100, Math.round(pct)));
    this.settings.masterVolumePct = this._masterPct;
    if (rustBridge.enabled) {
      rustBridge.setMasterVolumePct(this._masterPct);
    }
    try {
      audioCore.setMasterVolume(this._masterPct / 100);
    } catch (e) {}
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_master_volume_pct", String(this._masterPct));
        localStorage.setItem("soundgig_settings", JSON.stringify(this.settings));
      }
    } catch (e) {}
    this.saveSessionSoon();
  }

  // ---- Crash/refresh-proof session: autosaved working state, restored on boot ----
  markCleanShutdown() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem("soundgig_clean_prev", "1");
    } catch (e) {}
  }

  checkCrashRecovery() {
    try {
      if (typeof localStorage === "undefined") return false;
      const clean = localStorage.getItem("soundgig_clean_prev") === "1";
      localStorage.removeItem("soundgig_clean_prev");
      return !clean;
    } catch (e) {
      return false;
    }
  }

  saveSessionSoon() {
    try {
      clearTimeout(this._sessTimer);
    } catch (e) {}
    this._sessTimer = setTimeout(() => this.saveSessionNow(), 400);
  }

  // ---- Combi Scenes (8 fixed mix-variation slots) & performance macros ----
  _sanitizeSnapshots(snaps) {
    return Array.from({ length: 8 }, (_, i) => {
      const s = Array.isArray(snaps) ? snaps[i] : null;
      if (!s || !Array.isArray(s.gains) || !Array.isArray(s.enabled))
        return null;
      return JSON.parse(JSON.stringify(s));
    });
  }

  setSnapshots(snaps, activeIdx = null) {
    this.snapshots = this._sanitizeSnapshots(snaps);
    this.activeSnapshotIndex =
      Number.isInteger(activeIdx) && this.snapshots[activeIdx]
        ? activeIdx
        : null;
    this._notifyScenesChanged();
    this.saveSessionSoon();
  }

  setMacros(macros) {
    if (!macros || typeof macros !== "object") return;
    this.macros = { swell: 0, shimmer: 0, tone: 0.5, pad: 0.5, ...macros };
    this._notifyScenesChanged();
    this.saveSessionSoon();
  }

  _notifyScenesChanged() {
    try {
      window.dispatchEvent(new CustomEvent("soundgig-scenes-changed"));
    } catch (e) {}
  }

  saveSessionNow() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(
        "soundgig_session_v1",
        JSON.stringify({
          layers: this.layers,
          isCombiMode: this.isCombiMode,
          activeCombiId: this.activeCombi?.id || null,
          activeCombiName: this.activeCombi?.name || null,
          activeSingleInst: this.activeSingleInst,
          isTritonVaMode: !!this.isTritonVaMode,
          activeTritonVaProgId: this.activeTritonVaProg?.id || null,
          isDualLayerActive: !!this.isDualLayerActive,
          masterPct: this._masterPct ?? this.settings.masterVolumePct ?? 80,
          split: {
            enabled: this.isSplitMode,
            pointMidi: this.splitPointMidi,
            zones: this.splitZones,
          },
          snapshots: this.snapshots || null,
          activeSnapshotIndex: this.activeSnapshotIndex ?? null,
          macros: this.macros || null,
        }),
      );
    } catch (e) {}
  }

  restoreSession() {
    try {
      clearTimeout(this._sessTimer);
      this._sessTimer = null;
    } catch (e) {}
    try {
      if (typeof localStorage === "undefined") return null;
      const raw = localStorage.getItem("soundgig_session_v1");
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (
        !s ||
        !Array.isArray(s.layers) ||
        s.layers.length < 4 ||
        s.layers.length > 8
      )
        return null;
      if (!s.layers.every((l) => l && typeof l.inst === "string")) return null;
      this.layers = s.layers;
      this._resolveLayerVaProgs(this.layers);
      this.isDualLayerActive = !!s.isDualLayerActive;
      this.isTritonVaMode = false;
      this.activeTritonVaProg = null;
      if (s.isTritonVaMode && s.activeTritonVaProgId) {
        const vaProg = getTritonProgramById(s.activeTritonVaProgId);
        if (vaProg) {
          this.isTritonVaMode = true;
          this.isCombiMode = false;
          this.isSynthMode = true;
          this.activeTritonVaProg = vaProg;
          tritonVaEngine.setProgram(vaProg);
          this._syncWorkletParams(vaProg);
        }
      }
      if (!this.isTritonVaMode) {
        this.isCombiMode = s.isCombiMode !== false;
        this.isSynthMode = false;
        this.activeCombi = null;
        if (this.isCombiMode && s.activeCombiId) {
          this.activeCombi = COMBI_PRESETS[s.activeCombiId] || {
            id: s.activeCombiId,
            name: s.activeCombiName || "Restored Stack",
            layers: this.layers,
          };
        } else if (!this.isCombiMode && s.activeSingleInst) {
          this.activeSingleInst = s.activeSingleInst;
        }
      }
      if (typeof s.masterPct === "number") {
        this._masterPct = Math.max(0, Math.min(100, Math.round(s.masterPct)));
      }
      if (s.split && typeof s.split === "object") {
        this.isSplitMode = !!s.split.enabled;
        if (typeof s.split.pointMidi === "number") {
          this.splitPointMidi = Math.max(
            21,
            Math.min(108, Math.round(s.split.pointMidi)),
          );
        }
        if (s.split.zones && s.split.zones.lower)
          this.splitZones.lower = {
            ...this.splitZones.lower,
            ...s.split.zones.lower,
          };
        if (s.split.zones && s.split.zones.upper)
          this.splitZones.upper = {
            ...this.splitZones.upper,
            ...s.split.zones.upper,
          };
      }
      if (Array.isArray(s.snapshots)) {
        this.snapshots = this._sanitizeSnapshots(s.snapshots);
        this.activeSnapshotIndex =
          Number.isInteger(s.activeSnapshotIndex) &&
          this.snapshots[s.activeSnapshotIndex]
            ? s.activeSnapshotIndex
            : null;
      }
      if (s.macros && typeof s.macros === "object") {
        this.macros = {
          swell: 0,
          shimmer: 0,
          tone: 0.5,
          pad: 0.5,
          ...s.macros,
        };
      }
      this.init();
      this.syncLayerFx();
      this.syncSplitFx();
      return s;
    } catch (e) {
      return null;
    }
  }

  init() {
    if (!this.pcmEngine) {
      const ctx = audioCore.init();
      if (ctx) {
        // Route through FX Rack Input so Tube Overdrive, Distortion, Chorus, Rotary work on ALL sounds!
        this.pcmEngine = new NativePcmEngine(ctx, audioCore.fxRack.input);
        this._wireMemoryProviders();
      }
    }
    if (this.pcmEngine) {
      this.pcmEngine.MAX_VOICES = this.settings.polyphonyCap;
      this.pcmEngine._sustainSettings = this.settings;
      if (this.pcmEngine.updateSustainSettings) {
        this.pcmEngine.updateSustainSettings(
          this.settings.sustainHoldSec,
          this.settings.sustainDecayTau,
          this.settings.heldNoteSec,
        );
      }
      this.syncLayerFx();
      this.syncSplitFx();
    }
    // Thread sustain settings to VA engines
    tritonVaEngine._sustainSettings = this.settings;
    this._vaEngines.forEach((eng) => {
      eng._sustainSettings = this.settings;
    });

    // Bring up the audio worklets (VA synth + native PCM) on the high-priority
    // audio thread. This MUST run or every PCM/VA note silently falls back to
    // the main thread, which chokes under layered/combi or swept material
    // (choppy + dropped notes). Idempotent, so safe to call repeatedly.
    this._initWorklet().catch((e) =>
      console.warn("[MLE] _initWorklet failed:", e),
    );
  }

  /**
   * Registers the PCM engine with the memory manager so decoded sample RAM is
   * actually reclaimed under pressure (and monitored even without
   * performance.memory). The engine's own safe eviction guarantees only cold,
   * unpinned instruments are dropped — never the current preset or sounding
   * voices — so this adds no hiss/lag risk.
   */
  _wireMemoryProviders() {
    if (this._memoryWired) return;
    this._memoryWired = true;
    const getEngine = () => this.pcmEngine;
    const provider = () => {
      const eng = getEngine();
      if (!eng || typeof eng.getDecodedBufferStats !== "function") return null;
      const s = eng.getDecodedBufferStats();
      return { bytes: s.bytes, budget: s.budget };
    };
    const onEvict = (force = true) => {
      const eng = getEngine();
      if (!eng || typeof eng._safeEvictDecodedBuffers !== "function") return;
      try {
        eng._safeEvictDecodedBuffers(!!force);
      } catch (e) {}
    };
    registerBudgetProvider(provider);
    onMemoryEvict(() => onEvict(true));
    this.memoryProvider = provider;
  }

  /** Total active PCM voices (used by the Performance Logger's spike context). */
  getActiveVoiceCount() {
    try {
      return this.pcmEngine?.activeVoices?.size || 0;
    } catch (e) {
      return 0;
    }
  }

  async _initWorklet() {
    if (this._workletReady || this._workletNode) return this._workletNode;
    const ctx = audioCore.ctx;
    if (!ctx) return null;
    try {
      // Route through the FX Rack input (same as NativePcmEngine) so the worklet
      // gets the rack, masterFilter, busPad trim and DC blocker before the
      // limiter. Connecting straight to hardwareLimiter previously slammed the
      // limiter with an un-trimmed 16-voice sum - no busPad headroom, no DC
      // blocker - which read as constant limiter grab/release buzz.
      const dest =
        (audioCore.fxRack && audioCore.fxRack.input) ||
        audioCore.dcBlocker ||
        audioCore.masterGain ||
        ctx.destination;
      this._workletNode = new SynthWorkletNode(ctx, dest);
      // Synchronous visual feedback is dispatched directly from noteOn/noteOff with 0.00ms latency.
      // We explicitly avoid queuing asynchronous postMessage visual callbacks across threads to prevent visual lag.
      this._workletNode.onVisualCallback = null;
      const ok = await this._workletNode.init();
      if (ok) {
        this._workletReady = true;
        try {
          this._workletNode.setParam(
            "sustainTau",
            this.settings.sustainDecayTau,
          );
        } catch (e) {}
      } else {
        this._workletNode = null;
      }
    } catch (e) {
      console.warn("[MLE] Worklet init failed:", e);
      this._workletNode = null;
    }

    // PCM AudioWorklet: routes sample playback to the audio thread
    try {
      const pcmDest =
        (audioCore.fxRack && audioCore.fxRack.input) ||
        audioCore.dcBlocker ||
        audioCore.masterGain ||
        (audioCore.ctx && audioCore.ctx.destination);
      this._pcmWorkletNode = new PcmWorkletNode(
        audioCore.ctx,
        pcmDest,
        this.pcmEngine?.layerInserts || null,
      );
      const pcmOk = await this._pcmWorkletNode.init();
      if (pcmOk) {
        this._pcmWorkletReady = true;
        this._pcmWorkletNode.setSustainSettings(
          this.settings.sustainHoldSec,
          this.settings.sustainDecayTau,
          this.settings.heldNoteSec,
        );
        if (typeof this._pcmWorkletNode.setPolyphonyCap === "function") {
          this._pcmWorkletNode.setPolyphonyCap(this.settings.polyphonyCap);
        }
        // Connect to NativePcmEngine so playNote routes to worklet
        if (this.pcmEngine) {
          this.pcmEngine.pcmWorkletNode = this._pcmWorkletNode;
          if (this.pcmEngine.layerInserts && typeof this._pcmWorkletNode.connectLayerOutputs === "function") {
            this._pcmWorkletNode.connectLayerOutputs(this.pcmEngine.layerInserts);
          }
          if (this.pcmEngine.updateSustainSettings) {
            this.pcmEngine.updateSustainSettings(
              this.settings.sustainHoldSec,
              this.settings.sustainDecayTau,
              this.settings.heldNoteSec,
            );
          }
          if (this.pcmEngine.flushPendingPrewarms) {
            this.pcmEngine.flushPendingPrewarms();
          }
        }
        this.syncLayerFx();
        // Pre-load decoded sample buffers into worklet
        this._loadBuffersToWorklet();
      } else {
        this._pcmWorkletNode = null;
      }
    } catch (e) {
      console.warn("[MLE] PCM Worklet init failed:", e);
      this._pcmWorkletNode = null;
    }

    return this._workletNode;
  }

  _loadBuffersToWorklet() {
    if (!this._pcmWorkletReady || !this._pcmWorkletNode || !this.pcmEngine)
      return;
    try {
      const decodedBuffers = this.pcmEngine.decodedBuffers;
      if (!decodedBuffers) return;
      const w = this._pcmWorkletNode;
      decodedBuffers.forEach((instMap, instId) => {
        const baseId =
          (instId && INST_ALIASES && INST_ALIASES[instId]) || instId;
        instMap.forEach((buf, anchorKey) => {
          if (!buf) return;
          w.ensureBuffer(baseId, anchorKey, buf);
        });
      });
    } catch (e) {
      console.warn("[MLE] Failed to load buffers to PCM worklet:", e);
    }
  }

  _syncWorkletParams(prog) {
    if (!this._workletReady || !this._workletNode || !prog) return;
    const WAVE_MAP = { sawtooth: 0, square: 1, triangle: 2, sine: 3 };
    const wave1 = WAVE_MAP[prog.osc1] ?? 0;
    const wave2 = WAVE_MAP[prog.osc2] ?? 1;
    this._workletNode.setParam("wave1", wave1);
    this._workletNode.setParam("wave2", wave2);
    this._workletNode.setParam("ratio1", prog.r1 || 1.0);
    this._workletNode.setParam("ratio2", prog.r2 || 1.0);
    const isBass = /(bass|sub)/i.test(
      (prog.category || "") + " " + (prog.name || ""),
    );
    this._workletNode.setParam("subLevel", isBass ? 0.35 : 0.0);
    if (prog.cutoff != null)
      this._workletNode.setParam(
        "cutoff",
        Math.min(18000, Math.max(800, prog.cutoff * 1.5)),
      );
    if (prog.Q != null)
      this._workletNode.setParam(
        "resonance",
        Math.min(4.0, Math.max(0.5, prog.Q * 1.5)),
      );
    if (prog.attack != null)
      this._workletNode.setParam("attack", Math.max(0.003, prog.attack));
    if (prog.decay != null) this._workletNode.setParam("decay", prog.decay);
    if (prog.sustain != null)
      this._workletNode.setParam("sustain", prog.sustain);
    if (prog.release != null)
      this._workletNode.setParam("release", Math.max(0.06, prog.release));
  }

  _syncWorkletParamsByInst(instKey) {
    if (!this._workletReady || !this._workletNode || !instKey) return;
    const resolved = this.resolveBankKey(instKey);
    const instDef = HD_SOUNDBANKS[resolved];
    if (!instDef) return;
    // Sync basic parameters from the instrument definition
    if (instDef.category)
      this._workletNode.setParam("category", instDef.category);
    if (instDef.name) this._workletNode.setParam("name", instDef.name);
    // Map common wave/params based on instrument category
    const cat = (instDef.category || "").toLowerCase();
    if (cat.includes("bass") || cat.includes("sub")) {
      this._workletNode.setParam("subLevel", 0.35);
    } else {
      this._workletNode.setParam("subLevel", 0.0);
    }
  }

  resolveBankKey(instKey) {
    if (!instKey) return "acoustic_grand_piano";
    const BANK_MAP = {
      synthage_grand: "acoustic_grand_piano",
      whitney_ballad: "acoustic_grand_piano",
      triton_dyno_ep: "electric_piano_1",
      triton_warm_strings: "string_ensemble_1",
      m1_rock_organ: "drawbar_organ",
      fantom_nylon_pluck: "acoustic_guitar_nylon",
      moog_punch_bass: "synth_bass_1",
      supersaw_lead: "brass_section",
      abletunes_fm_dx7: "abletunes_fm_piano",
      fat_brass_horns: "brass_section",
      alto_sax: "alto_sax",
      breathy_alto_sax: "alto_sax",
      sax_genuine_solo: "alto_sax",
      sax_sensual: "tenor_sax",
      sax_blues_growl: "tenor_sax",
      sax_funk_stab: "alto_sax",
      sax_fall: "soprano_sax",
      sax_scoop: "alto_sax",
      sax_solo: "alto_sax",
      trombone: "trombone",
      harmonica: "alto_sax",
      m1_fresh_air: "electric_piano_1",
      m1_universe: "string_ensemble_1",
      m1_choir: "choir_aahs",
      m1_ooh_ahh: "choir_aahs",
      ooh_ahh: "choir_aahs",
      choir_aahs: "choir_aahs",
      voice_oohs: "voice_oohs",
      tubular_bells: "tubular_bells",
      wind_chimes: "wind_chimes",
      crystal_chimes: "crystal_chimes",
      m1_piano_16: "acoustic_grand_piano",
      m1_organ_2: "drawbar_organ",
      m1_slap_bass: "slap_bass_1",
      m1_symphonic: "string_ensemble_1",
      m1_guitar_1: "acoustic_guitar_steel",
      m1_fretless: "sc55_fretless_bass",
      m1_pan_flute: "roland_u20_shakuhachi",
      pan_flute: "roland_u20_shakuhachi",
      m1_flute: "flute",
      flute: "flute",
      m1_bottle_bell: "vibraphone",
      m1_kalimba: "kalimba",
      kalimba: "kalimba",
      juno_kalimba_lofi: "kalimba",
      m1_12string: "x5d_12_string",
      m1_koto: "x5d_warm_koto",
      m1_bell_ring: "vibraphone",
      taiko_drum: "taiko_drum",
      percussion_taiko: "taiko_drum",
      thunder_taiko: "taiko_drum",
    };
    return BANK_MAP[instKey] || instKey;
  }

  setSingleInstrument(instKey, envOpts = null) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    if (this._workletReady && this._workletNode)
      this._workletNode.allNotesOff();
    this._clearHeldNoteState();

    this.isSplitMode = false;
    this.isCombiMode = false;
    this.activeCombi = null;
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    const resolved = this.resolveBankKey(instKey);
    this.activeSingleInst = resolved;
    // Budget guard: if decoded RAM is near budget, skip the eager preload and
    // let this instrument lazy-decode on first note (prevents OOM on low-RAM).
    let preloadEnabled = true;
    if (
      this.pcmEngine &&
      typeof this.pcmEngine.getDecodedBufferStats === "function"
    ) {
      const stats = this.pcmEngine.getDecodedBufferStats();
      const currentBytes = stats?.bytes || 0;
      const budget = stats?.budget || this.pcmEngine._getDecodedMemoryBudget();
      if (currentBytes + 1024 * 1024 > budget * 0.8) preloadEnabled = false;
    }
    // Fire-and-forget preload - don't block UI thread
    if (preloadEnabled && this.pcmEngine) {
      const p = this.pcmEngine.preloadInstrument(resolved);
      this._trackSoundLoading([p], HD_SOUNDBANKS[resolved]?.name || resolved);
    }

    if (Array.isArray(this.layers)) {
      for (const l of this.layers) {
        if (l) l.solo = false;
      }
    }

    // Synchronize Layer 0 with the active single instrument and scrub any stale Combi/Split/VA fields
    if (this.layers[0]) {
      this.layers[0].inst = resolved;
      delete this.layers[0].vaProg;
      delete this.layers[0].minNote;
      delete this.layers[0].maxNote;
      this.layers[0].name =
        HD_SOUNDBANKS[resolved]?.name ||
        HD_SOUNDBANKS[instKey]?.name ||
        resolved;
      this.layers[0].gain = 1.0;
      this.layers[0].pan = 0;
      this.layers[0].oct = 0;
      this.layers[0].minVel = 1;
      this.layers[0].maxVel = 127;
      this.layers[0].muted = false;
      this.layers[0].solo = false;
      this.layers[0].enabled = true;
      if (envOpts && typeof envOpts.attackS === "number") {
        this.layers[0].attackS = envOpts.attackS;
      } else {
        delete this.layers[0].attackS;
      }
      if (envOpts && typeof envOpts.releaseS === "number") {
        this.layers[0].releaseS = envOpts.releaseS;
      } else {
        delete this.layers[0].releaseS;
      }
      if (envOpts && typeof envOpts.cutoffHz === "number") {
        this.layers[0].cutoffHz = envOpts.cutoffHz;
      } else {
        delete this.layers[0].cutoffHz;
      }
    }

    // If dual layer is active and layer 1 is enabled, stay in Combi mode so Layer 0 + Layer 1 play together!
    if (this.isDualLayerActive && this.layers[1]?.enabled) {
      this.isCombiMode = true;
      if (this.layers[2]) this.layers[2].enabled = false;
      if (this.layers[3]) this.layers[3].enabled = false;
    } else {
      this.isCombiMode = false;
      if (this.layers[1]) this.layers[1].enabled = false;
      if (this.layers[2]) this.layers[2].enabled = false;
      if (this.layers[3]) this.layers[3].enabled = false;
    }

    // Sync worklet parameters to prevent state drift without full recreation
    if (this._workletReady && this._workletNode && this.activeSingleInst) {
      this._syncWorkletParamsByInst(this.activeSingleInst);
    }

    this.syncPinnedInstruments();
    this.init();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  setDualLayerEnabled(enabled) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    this._clearHeldNoteState();

    this.isDualLayerActive =
      enabled !== undefined ? !!enabled : !this.isDualLayerActive;
    this.isSynthMode = false;

    if (Array.isArray(this.layers)) {
      for (const l of this.layers) {
        if (l) l.solo = false;
      }
    }

    if (this.isDualLayerActive) {
      const wasCombi = !!this.activeCombi;
      this.activeCombi = null;

      if (this.isTritonVaMode && this.activeTritonVaProg && this.layers[0]) {
        // Keep active solo VA sound as Layer 0 and layer the Pad underneath in Combi mode
        const vaProg = this.activeTritonVaProg;
        this.layers[0].inst = `va:${vaProg.id}`;
        this.layers[0].vaProg = vaProg;
        this.layers[0].name = vaProg.name || vaProg.id;
        delete this.layers[0].minNote;
        delete this.layers[0].maxNote;
        delete this.layers[0].attackS;
        delete this.layers[0].releaseS;
        delete this.layers[0].cutoffHz;
        this.layers[0].gain = 1.0;
        this.layers[0].pan = 0;
        this.layers[0].oct = 0;
        this.layers[0].minVel = 1;
        this.layers[0].maxVel = 127;
        this.layers[0].muted = false;
        this.layers[0].solo = false;
        this.layers[0].enabled = true;
        this.isTritonVaMode = false;
      } else if (wasCombi && this.layers[0]?.inst) {
        // Switching from a Combi into Dual Layer: preserve Layer 0's sound without split traps
        const raw0 = this.layers[0].inst;
        if (raw0.startsWith("va:")) {
          const prog = this.layers[0].vaProg || getTritonProgramById(raw0.slice(3));
          if (prog) {
            this.layers[0].vaProg = prog;
            this.layers[0].name = prog.name || raw0;
          } else {
            delete this.layers[0].vaProg;
          }
        } else {
          const resolved0 = this.resolveBankKey(raw0);
          this.layers[0].inst = resolved0;
          this.activeSingleInst = resolved0;
          this.layers[0].name = HD_SOUNDBANKS[resolved0]?.name || resolved0;
          delete this.layers[0].vaProg;
        }
        delete this.layers[0].minNote;
        delete this.layers[0].maxNote;
        this.layers[0].minVel = 1;
        this.layers[0].maxVel = 127;
        this.layers[0].oct = 0;
        this.layers[0].muted = false;
        this.layers[0].solo = false;
        this.layers[0].gain = Math.max(0.85, this.layers[0].gain || 1.0);
        this.layers[0].enabled = true;
      } else {
        // Ensure Layer 0 matches current single PCM instrument with clean full-range state
        const rawFallback =
          this.activeSingleInst ||
          (this.layers[0]?.inst && !this.layers[0].inst.startsWith("va:")
            ? this.layers[0].inst
            : null) ||
          "acoustic_grand_piano";
        const primaryInst = this.resolveBankKey(rawFallback);
        this.activeSingleInst = primaryInst;
        if (this.layers[0]) {
          this.layers[0].inst = primaryInst;
          delete this.layers[0].vaProg;
          delete this.layers[0].minNote;
          delete this.layers[0].maxNote;
          this.layers[0].name = HD_SOUNDBANKS[primaryInst]?.name || primaryInst;
          this.layers[0].gain = 1.0;
          this.layers[0].pan = 0;
          this.layers[0].oct = 0;
          this.layers[0].minVel = 1;
          this.layers[0].maxVel = 127;
          this.layers[0].muted = false;
          this.layers[0].solo = false;
          this.layers[0].enabled = true;
        }
      }

      // Normalize Layer 1 (2nd sound / pad) so split/velocity leftovers never mask it
      if (this.layers[1]) {
        if (!this.layers[1].inst) {
          this.layers[1].inst = "string_ensemble_1";
          this.layers[1].name =
            HD_SOUNDBANKS["string_ensemble_1"]?.name || "String Ensemble 1";
        }
        if (this.layers[1].inst.startsWith("va:")) {
          const prog1 =
            this.layers[1].vaProg || getTritonProgramById(this.layers[1].inst.slice(3));
          if (prog1) this.layers[1].vaProg = prog1;
          else delete this.layers[1].vaProg;
        } else {
          delete this.layers[1].vaProg;
        }
        delete this.layers[1].minNote;
        delete this.layers[1].maxNote;
        delete this.layers[1].attackS;
        delete this.layers[1].releaseS;
        delete this.layers[1].cutoffHz;
        this.layers[1].minVel = 1;
        this.layers[1].maxVel = 127;
        this.layers[1].oct = 0;
        this.layers[1].muted = false;
        this.layers[1].solo = false;
        this.layers[1].gain = this.layers[1].gain > 0.1 ? this.layers[1].gain : 0.85;
        this.layers[1].enabled = true;
        if (this.isPadSound(this.layers[1].inst || this.layers[1].name)) {
          try {
            if (typeof localStorage === "undefined" || localStorage.getItem("soundgig_pad_ducking") !== "0") {
              this.isPadDuckingEnabled = true;
            }
          } catch (e) {}
        }
      }
      // Disable layers 2 & 3 so dual layer is clean 2-instrument layer
      if (this.layers[2]) this.layers[2].enabled = false;
      if (this.layers[3]) this.layers[3].enabled = false;

      this.isCombiMode = true;
    } else {
      if (this.layers[1]) {
        this.layers[1].enabled = false;
      }
      this.isCombiMode = false;
      this.activeCombi = null;
      if (this.layers[0]?.inst?.startsWith("va:") && this.layers[0]?.vaProg) {
        this.isTritonVaMode = true;
        this.activeTritonVaProg = this.layers[0].vaProg;
      }
    }

    this.syncPinnedInstruments();
    this.init();
    this.notifyLayerChange();
  }

  setDualLayerInstrument(instKey) {
    if (this.layers[1]) {
      delete this.layers[1].minNote;
      delete this.layers[1].maxNote;
      delete this.layers[1].attackS;
      delete this.layers[1].releaseS;
      delete this.layers[1].cutoffHz;
      this.layers[1].minVel = 1;
      this.layers[1].maxVel = 127;
      this.layers[1].oct = 0;
      this.layers[1].muted = false;
      this.layers[1].solo = false;
      this.layers[1].gain = 0.85;
    }
    if (instKey.startsWith("va:")) {
      const prog = getTritonProgramById(instKey.slice(3));
      if (prog && this.layers[1]) {
        this.layers[1].inst = instKey;
        this.layers[1].vaProg = prog;
        this.layers[1].name = prog.name;
      }
    } else {
      const resolved = this.resolveBankKey(instKey);
      if (this.layers[1]) {
        this.layers[1].inst = resolved;
        delete this.layers[1].vaProg;
        this.layers[1].name =
          HD_SOUNDBANKS[resolved]?.name ||
          HD_SOUNDBANKS[instKey]?.name ||
          resolved;
      }
      if (this.pcmEngine) {
        this.pcmEngine.preloadInstrument(resolved);
      }
    }
    if (this.isPadSound(instKey)) {
      this.isPadDuckingEnabled = true;
    }
    this.setDualLayerEnabled(true);
  }

  setSynthProgram(patchConfig) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    this._clearHeldNoteState();

    this.isSplitMode = false;
    this.isSynthMode = true;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.isCombiMode = false;
    this.synthPatch = patchConfig;
    synthEngine.activePatch = patchConfig;
    this.init();
    this.notifySplitChange();
  }

  setTritonVaProgram(prog) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    tritonVaEngine.sustainPedal = false;
    this.vaAllNotesOff();
    synthEngine.panic();
    this._clearHeldNoteState();

    this.isSplitMode = false;
    this.isTritonVaMode = true;
    this.isCombiMode = false;
    this.isSynthMode = true;
    this.activeTritonVaProg = prog;
    audioCore.init();
    tritonVaEngine.setProgram(prog);
    this._syncWorkletParams(prog);
    if ((prog.id === "A045" || prog.ifx === "Talkbox") && audioCore.fxRack) {
      if (typeof audioCore.fxRack.applyPresetSync === "function") {
        audioCore.fxRack.applyPresetSync("talkbox_vocal");
      } else {
        audioCore.fxRack.applyPreset("talkbox_vocal");
      }
    }
    this.init();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  toggleCombiMode(enabled, { preserveActive = false } = {}) {
    const wasCombiMode = this.isCombiMode;
    const nextCombiMode = enabled !== undefined ? enabled : !this.isCombiMode;
    if (
      nextCombiMode &&
      preserveActive &&
      this.isTritonVaMode &&
      this.activeTritonVaProg
    ) {
      this.init();
      this.notifyLayerChange();
      return;
    }
    this.isCombiMode = nextCombiMode;
    if (this.isCombiMode) {
      this.isSplitMode = false;
      this.isSynthMode = false;
      this.isTritonVaMode = false;
      this.activeTritonVaProg = null;
      this.setSustainPedal(false);
      if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
      tritonVaEngine.allNotesOff();
      this.vaAllNotesOff();
      synthEngine.panic();
      this._clearHeldNoteState();

      // If single-instrument mode had disabled layers 1..3 and overwritten layer 0,
      // restore the active Combi preset (or default Combi) so all layers play —
      // unless preserveActive is set (e.g., visiting the STAGE tab), in which case
      // keep the user's current active patch intact to prevent sudden patch/volume jumps.
      const enabledCount = Array.isArray(this.layers)
        ? this.layers.filter((l) => l && l.enabled && l.inst).length
        : 0;
      if (enabledCount <= 1 && !this.isDualLayerActive && !(preserveActive && enabledCount >= 1)) {
        const targetCombiId =
          (this.activeCombi && COMBI_PRESETS[this.activeCombi.id]
            ? this.activeCombi.id
            : null) || "ballad_master";
        if (COMBI_PRESETS[targetCombiId]) {
          this.setCombiPreset(targetCombiId, { seamless: true });
          return;
        }
      } else if (preserveActive && !wasCombiMode && !this.isDualLayerActive) {
        this.activeCombi = null;
      }
    }
    this.init();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  syncLayerFx() {
    if (this.pcmEngine && this.pcmEngine.layerInserts) {
      this.layers.forEach((layer, idx) => {
        const bus = this.pcmEngine.layerInserts[idx];
        if (bus) {
          bus.setEffect(layer.fx || "clean");
          if (typeof bus.setPan === "function") {
            bus.setPan(layer.pan || 0);
          }
          if (typeof bus.setEq === "function") {
            bus.setEq(layer.eq || null);
          }
          if (typeof bus.setComp === "function") {
            bus.setComp(layer.comp || null);
          }
          if (typeof bus.setAuxSends === "function") {
            bus.setAuxSends(layer.reverbSendA || 0, layer.reverbSendB || 0);
          }
        }
      });
    }
  }

  /**
   * Re-attaches resolved Triton VA programs to layers whose `inst` is a
   * "va:<progId>" key. Every path that assigns `this.layers` from a cloned or
   * deserialized source MUST call this: `vaProg` is a live program object, so
   * JSON cloning and session restore both drop it. Without it a VA layer falls
   * through to playNote("va:A045"), which is not a PCM bank and is silently
   * discarded - the layer goes quiet instead of erroring.
   */
  _resolveLayerVaProgs(layers) {
    if (!Array.isArray(layers)) return;
    for (const layer of layers) {
      if (layer && layer.inst && layer.inst.startsWith("va:")) {
        const prog = getTritonProgramById(layer.inst.slice(3));
        if (prog) layer.vaProg = prog;
        else delete layer.vaProg;
      }
    }
  }

  /**
   * Collects fire-and-forget preload promises for a preset's layers. Only
   * instruments that are NOT already decoded are tracked — already-decoded
   * layers resolve instantly and must not flash a "loading" state. VA layers
   * resolve their Triton program inline (no async work).
   */
  _collectPreloadPromises(layers, enabled) {
    const promises = [];
    if (!enabled) return promises;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (layer.inst && layer.inst.startsWith("va:")) {
        const prog = getTritonProgramById(layer.inst.slice(3));
        if (prog) layer.vaProg = prog;
      } else if (layer.inst && this.pcmEngine) {
        const resolved = this.resolveBankKey(layer.inst);
        const decoded = this.pcmEngine.decodedBuffers?.get(resolved);
        if (decoded && decoded.size > 0) continue;
        promises.push(
          this.pcmEngine.preloadInstrument(resolved).catch(() => {}),
        );
      }
    }
    return promises;
  }

  /**
   * Notifies the onSoundLoadingCallback while a selected preset's instruments
   * decode (true → false). The end callback re-syncs the display to the
   * CURRENT state, so a preset switched mid-load shows correctly.
   */
  _trackSoundLoading(promises, presetName) {
    const pending = (promises || []).filter(
      (p) => p && typeof p.then === "function",
    );
    if (pending.length === 0) return;
    if (typeof this.onSoundLoadingCallback === "function") {
      try {
        this.onSoundLoadingCallback(true, presetName);
      } catch (e) {}
    }
    Promise.all(pending).finally(() => {
      if (typeof this.onSoundLoadingCallback === "function") {
        try {
          this.onSoundLoadingCallback(false, presetName);
        } catch (e) {}
      }
    });
  }

  /**
   * Speculative preload (P1): decodes a preset's instruments BEFORE it is
   * selected — wired to pointerenter/pointerdown on preset chips. Fire-and-
   * forget, budget-guarded, deduped by preloadInstrument, and never touches
   * the live layer state. Starting the fetch/decode a beat earlier (hover on
   * desktop, press-first on touch) removes most of the perceived lag when a
   * still-decoding preset is tapped.
   */
  preloadCombi(presetId) {
    const combi = COMBI_PRESETS[presetId];
    if (!combi || !Array.isArray(combi.layers)) return;
    let preloadEnabled = true;
    if (
      this.pcmEngine &&
      typeof this.pcmEngine.getDecodedBufferStats === "function"
    ) {
      const stats = this.pcmEngine.getDecodedBufferStats();
      const currentBytes = stats?.bytes || 0;
      const budget = stats?.budget || this.pcmEngine._getDecodedMemoryBudget();
      const pcmLayers = combi.layers.filter(
        (l) => l.inst && !l.inst.startsWith("va:"),
      ).length;
      if (currentBytes + pcmLayers * 1024 * 1024 > budget * 0.8)
        preloadEnabled = false;
    }
    if (!preloadEnabled) return;
    for (let i = 0; i < combi.layers.length; i++) {
      const layer = combi.layers[i];
      if (!layer.inst || layer.inst.startsWith("va:")) continue;
      if (this.pcmEngine) {
        this.pcmEngine
          .preloadInstrument(this.resolveBankKey(layer.inst))
          .catch(() => {});
      }
    }
  }

  async setCombiPreset(presetId, { seamless = true } = {}) {
    if (!COMBI_PRESETS[presetId]) return;

    try {
      localStorage.removeItem("soundgig_active_patch_id");
    } catch (e) {}

    const newCombi = COMBI_PRESETS[presetId];

    if (!seamless) {
      // Hard reset requested (e.g. panic or clean init)
      this.setSustainPedal(false);
      if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
      tritonVaEngine.allNotesOff();
      this.vaAllNotesOff();
      synthEngine.panic();
      if (this._workletReady && this._workletNode)
        this._workletNode.allNotesOff();
      this._clearHeldNoteState();
    } else {
      // Seamless transition: existing sounding notes continue ringing & release naturally
      // Clean up held note tracking for new strokes only
      if (typeof this._cleanOrphanHeldNotes === "function") {
        this._cleanOrphanHeldNotes();
      }
    }

    this.activeCombi = newCombi;
    this.isCombiMode = true;
    this.isSplitMode = false;
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.isDualLayerActive = false;
    // Preserve worklet nodes across combi changes — only update layer state,
    // don't recreate worklets which causes 2-4s main-thread blocks on Android.
    this.layers = JSON.parse(JSON.stringify(this.activeCombi.layers));
    // Guard: always guarantee exactly 4 layers in combi mode
    while (this.layers.length < 4) {
      const idx = this.layers.length;
      this.layers.push({
        id: idx,
        name: idx === 3 ? "Sub / Bass Layer" : `Layer ${idx + 1}`,
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: idx === 3 ? -1 : 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      });
    }
    this.layers.forEach((l) => {
      l.solo = false;
    });
    this._resolveLayerVaProgs(this.layers);

    // Budget guard: if decoded RAM is near budget, skip eager preloads and
    // let layer instruments lazy-decode on first note (prevents OOM on low-RAM).
    let preloadEnabled = true;
    if (
      this.pcmEngine &&
      typeof this.pcmEngine.getDecodedBufferStats === "function"
    ) {
      const stats = this.pcmEngine.getDecodedBufferStats();
      const currentBytes = stats?.bytes || 0;
      const budget = stats?.budget || this.pcmEngine._getDecodedMemoryBudget();
      const pcmLayers = this.layers.filter(
        (l) => l.inst && !l.inst.startsWith("va:"),
      ).length;
      if (currentBytes + pcmLayers * 1024 * 1024 > budget * 0.8)
        preloadEnabled = false;
    }
    // Fire-and-forget preloads - don't block UI thread
    const preloadPromises = this._collectPreloadPromises(
      this.layers,
      preloadEnabled,
    );
    // Surface "sound loading" on the HUD until every layer is playback-ready —
    // a still-decoding preset shows progress instead of silent lag.
    this._trackSoundLoading(preloadPromises, this.activeCombi.name);

    // NO init() call - engine already initialized at startup
    // Only sync layer FX
    this.syncLayerFx();

    // Always apply FX preset synchronously when switching combi presets so
    // patch sync and per-patch FX memory recall never observe a transient dry rack.
    if (audioCore.fxRack) {
      const fxPreset =
        this.activeCombi.fxPreset ||
        DEFAULT_COMBI_FX_PRESETS[this.activeCombi.id] ||
        null;
      if (typeof audioCore.fxRack.applyPresetSync === "function") {
        audioCore.fxRack.applyPresetSync(fxPreset);
      } else {
        audioCore.fxRack.applyPreset(fxPreset);
      }
    }

    if (INSTRUMENT_PATCHES[presetId]) {
      synthEngine.activePatch = INSTRUMENT_PATCHES[presetId];
    }
    this.syncPinnedInstruments();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  setLayerFx(layerIndex, fxId) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].fx = fxId || "clean";
      this.init();
      if (
        this.pcmEngine &&
        this.pcmEngine.layerInserts &&
        this.pcmEngine.layerInserts[layerIndex]
      ) {
        this.pcmEngine.layerInserts[layerIndex].setEffect(fxId);
      }
      this.notifyLayerChange();
    }
  }

  setLayerSustain(layerIndex, enabled) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].sustain = Boolean(enabled);
      this.notifyLayerChange();
    }
  }

  setLayerExpression(layerIndex, enabled) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].expressionEnabled = Boolean(enabled);
      this.notifyLayerChange();
    }
  }

  setLayerModWheel(layerIndex, enabled) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].modWheelEnabled = Boolean(enabled);
      this.notifyLayerChange();
    }
  }

  setLayerFxSend(layerIndex, send) {
    if (this.layers[layerIndex]) {
      const v = Number(send);
      this.layers[layerIndex].fxSend = Number.isFinite(v)
        ? Math.max(0, Math.min(1, v))
        : 1.0;
      this.notifyLayerChange();
    }
  }

  setLayerEqBand(layerIndex, band, db) {
    if (!this.layers[layerIndex]) return;
    const key =
      band === "low"
        ? "eqLowDb"
        : band === "mid"
          ? "eqMidDb"
          : band === "high"
            ? "eqHighDb"
            : null;
    if (!key) return;
    const v = Number(db);
    this.layers[layerIndex][key] = Number.isFinite(v)
      ? Math.max(-12, Math.min(12, v))
      : 0;
    this.notifyLayerChange();
  }

  addLayer(preset = {}) {
    if (!Array.isArray(this.layers)) this.layers = [];
    if (this.layers.length >= MAX_COMBI_LAYERS) return null;
    const idx = this.layers.length;
    const layer = {
      id: idx,
      name: `Layer ${idx + 1}`,
      inst: "roland_sc55_warm_pad",
      fx: "clean",
      gain: 0.55,
      pan: 0,
      oct: 0,
      minVel: 1,
      maxVel: 127,
      enabled: true,
      sustain: true,
      expressionEnabled: true,
      modWheelEnabled: true,
      fxSend: 1.0,
      eqLowDb: 0,
      eqMidDb: 0,
      eqHighDb: 0,
      ...preset,
    };
    layer.id = idx;
    this.layers.push(layer);
    this.isCombiMode = true;
    this.isSynthMode = false;
    this.syncPinnedInstruments?.();
    this.notifyLayerChange?.();
    return layer;
  }

  removeLayer(layerIndex) {
    if (!Array.isArray(this.layers)) return false;
    if (layerIndex < 4 || layerIndex >= this.layers.length) return false;
    this.layers.splice(layerIndex, 1);
    for (let i = 0; i < this.layers.length; i++) {
      if (this.layers[i]) this.layers[i].id = i;
    }
    this.syncPinnedInstruments?.();
    this.notifyLayerChange?.();
    return true;
  }

  toggleLayer(layerIndex, enabled) {
    if (layerIndex === 1 && !this.isCombiMode) {
      this.setDualLayerEnabled(enabled);
      return;
    }
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].enabled =
        enabled !== undefined ? enabled : !this.layers[layerIndex].enabled;
      this.isCombiMode = true;
      this.isSynthMode = false;
      this.syncPinnedInstruments();
      this.init();
      this.notifyLayerChange();
    }
  }

  toggleLayerSolo(layerIndex) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].solo = !this.layers[layerIndex].solo;
      this.notifyLayerChange();
    }
  }

  _notifyLayerActivity(layerIndex, velocity, gain) {
    if (this.layers[layerIndex]) {
      const velNorm = Math.max(0.05, Math.min(1.0, (velocity || 95) / 127));
      this.layers[layerIndex].activityLevel = Math.min(1.0, velNorm * Math.max(0.15, gain ?? 0.85));
      this.layers[layerIndex]._activityTime = Date.now();
    }
    if (this.onLayerActivityCallback) {
      try {
        this.onLayerActivityCallback(layerIndex, velocity, gain);
      } catch (e) {}
    }
    for (const cb of this._layerActivityListeners) {
      try {
        cb(layerIndex, velocity, gain);
      } catch (e) {}
    }
  }

  setLayerGain(layerIndex, gain) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].gain = Math.max(0, Math.min(1.5, gain));
      this.notifyLayerChange();
    }
  }

  setLayerPan(layerIndex, pan) {
    if (this.layers[layerIndex]) {
      const p = Math.max(-1, Math.min(1, Number(pan) || 0));
      this.layers[layerIndex].pan = p;
      this.init();
      const bus = this.pcmEngine?.layerInserts?.[layerIndex];
      if (bus && typeof bus.setPan === "function") {
        bus.setPan(p);
      }
      this.notifyLayerChange();
    }
  }

  setLayerEq(layerIndex, eqState) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].eq = eqState ? { ...eqState } : null;
      this.init();
      const bus = this.pcmEngine?.layerInserts?.[layerIndex];
      if (bus && typeof bus.setEq === "function") {
        bus.setEq(this.layers[layerIndex].eq);
      }
      this.saveSessionSoon();
    }
  }

  setLayerComp(layerIndex, compState) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].comp = compState ? { ...compState } : null;
      this.init();
      const bus = this.pcmEngine?.layerInserts?.[layerIndex];
      if (bus && typeof bus.setComp === "function") {
        bus.setComp(this.layers[layerIndex].comp);
      }
      this.saveSessionSoon();
    }
  }

  getLayerCompReductionDb(layerIndex) {
    const bus = this.pcmEngine?.layerInserts?.[layerIndex];
    if (bus && typeof bus.getCompReductionDb === "function") {
      return bus.getCompReductionDb();
    }
    return 0;
  }

  setLayerAuxSend(layerIndex, sendA, sendB) {
    const layer = this.layers[layerIndex];
    if (!layer) return;
    if (sendA !== undefined && sendA !== null) {
      layer.reverbSendA = Math.max(0, Math.min(1, Number(sendA) || 0));
    }
    if (sendB !== undefined && sendB !== null) {
      layer.reverbSendB = Math.max(0, Math.min(1, Number(sendB) || 0));
    }
    this.init();
    const bus = this.pcmEngine?.layerInserts?.[layerIndex];
    if (bus && typeof bus.setAuxSends === "function") {
      bus.setAuxSends(layer.reverbSendA || 0, layer.reverbSendB || 0);
    }
    this.saveSessionSoon();
  }

  setLayerOctave(layerIndex, oct) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].oct = Math.max(-2, Math.min(2, oct));
      this.notifyLayerChange();
    }
  }

  setLayerKeyRange(layerIndex, minNote, maxNote) {
    const layer = this.layers[layerIndex];
    if (!layer) return;
    const lo = Math.max(0, Math.min(127, Math.round(Number(minNote) || 0)));
    const hi = Math.max(0, Math.min(127, Math.round(Number(maxNote) || 127)));
    layer.minNote = Math.min(lo, hi);
    layer.maxNote = Math.max(lo, hi);
    this.notifyLayerChange();
  }

  setLayerVelRange(layerIndex, minVel, maxVel) {
    const layer = this.layers[layerIndex];
    if (!layer) return;
    const lo = Math.max(1, Math.min(127, Math.round(Number(minVel) || 1)));
    const hi = Math.max(1, Math.min(127, Math.round(Number(maxVel) || 127)));
    layer.minVel = Math.min(lo, hi);
    layer.maxVel = Math.max(lo, hi);
    this.notifyLayerChange();
  }

  setLayerInstrument(layerIndex, instKey) {
    // If not in Combi mode, changing layer 1 triggers the simple Dual Layer feature
    if (layerIndex === 1 && !this.isCombiMode) {
      this.setDualLayerInstrument(instKey);
      return;
    }
    if (!this.layers[layerIndex]) return;

    if (!instKey) {
      this.layers[layerIndex].inst = null;
      delete this.layers[layerIndex].vaProg;
      this.layers[layerIndex].name = "Empty Layer";
      this.syncPinnedInstruments();
      this.notifyLayerChange();
      return;
    }

    if (instKey.startsWith("va:")) {
      const prog = getTritonProgramById(instKey.slice(3));
      if (prog) {
        this.layers[layerIndex].inst = instKey;
        this.layers[layerIndex].vaProg = prog;
        this.layers[layerIndex].name = prog.name;
      }
    } else {
      const resolvedKey = this.resolveBankKey(instKey);
      this.layers[layerIndex].inst = resolvedKey;
      delete this.layers[layerIndex].vaProg;
      this.layers[layerIndex].name =
        HD_SOUNDBANKS[resolvedKey]?.name ||
        HD_SOUNDBANKS[instKey]?.name ||
        instKey;
      if (this.pcmEngine) {
        this.pcmEngine.preloadInstrument(resolvedKey);
      }
    }
    this.isCombiMode = true;
    this.isSynthMode = false;
    this.syncPinnedInstruments();
    this.init();
    this.notifyLayerChange();
  }

  clearAllLayers() {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    if (this._workletReady && this._workletNode)
      this._workletNode.allNotesOff();
    this._clearHeldNoteState();

    this.isCombiMode = true;
    this.isSplitMode = false;
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.isDualLayerActive = false;

    this.layers = [
      {
        id: 0,
        name: "Stage Grand Piano",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
        solo: false,
      },
      {
        id: 1,
        name: "Empty Layer",
        inst: null,
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
        solo: false,
      },
      {
        id: 2,
        name: "Empty Layer",
        inst: null,
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
        solo: false,
      },
      {
        id: 3,
        name: "Empty Layer",
        inst: null,
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
        solo: false,
      },
    ];

    this.activeCombi = {
      id: "init",
      name: "Init Program",
      category: "User Custom",
      layers: JSON.parse(JSON.stringify(this.layers)),
    };

    try {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem("soundgig_active_patch_id");
      }
    } catch (_e) {}

    this.macros = {
      swell: 0,
      shimmer: 0,
      tone: 0.5,
      pad: this.macros?.pad ?? 0.5,
    };
    this._notifyScenesChanged();

    if (audioCore.fxRack && typeof audioCore.fxRack.beginProgramFxUpdate === "function") {
      audioCore.fxRack.beginProgramFxUpdate();
      audioCore.fxRack.endProgramFxUpdate?.();
    }

    if (this.pcmEngine) {
      this.pcmEngine.preloadInstrument("acoustic_grand_piano");
    }
    this.syncLayerFx();
    this.syncPinnedInstruments();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  toggleSplitMode(enabled) {
    this.isSplitMode = enabled !== undefined ? enabled : !this.isSplitMode;
    this.notifySplitChange();
  }

  notifySplitChange() {
    if (rustBridge.enabled) {
      rustBridge.queuePatchSync(this);
    }
    if (this.onSplitChangeCallback) {
      try {
        this.onSplitChangeCallback(this.isSplitMode);
      } catch (e) {}
    }
    for (const cb of this.splitChangeListeners) {
      try {
        cb(this.isSplitMode);
      } catch (e) {}
    }
    this.saveSessionSoon();
  }

  addSplitChangeListener(cb) {
    if (typeof cb === "function") this.splitChangeListeners.add(cb);
  }

  removeSplitChangeListener(cb) {
    this.splitChangeListeners.delete(cb);
  }

  splitZone(zoneKey) {
    return this.splitZones[zoneKey === "upper" ? "upper" : "lower"];
  }

  /**
   * Recomputes the PCM engine's "never evict" pin set from whatever sound is
   * currently selected (single instrument, combi layers, split zones). This is
   * what guarantees the budget evictor never drops the sound being performed —
   * only long-idle instruments — so no hiss/lag/decoded-notes regressions.
   */
  syncPinnedInstruments() {
    if (
      !this.pcmEngine ||
      typeof this.pcmEngine.setPinnedInstruments !== "function"
    )
      return;
    const ids = new Set();
    if (this.activeSingleInst) {
      ids.add(this.resolveBankKey(this.activeSingleInst));
    }
    if (this.isCombiMode && this.layers) {
      for (const layer of this.layers) {
        if (
          layer &&
          layer.enabled &&
          layer.inst &&
          !layer.inst.startsWith("va:")
        ) {
          ids.add(this.resolveBankKey(layer.inst));
        }
      }
    }
    if (this.isSplitMode && this.splitZones) {
      for (const key of Object.keys(this.splitZones)) {
        const zone = this.splitZones[key];
        if (zone && zone.inst && !zone.inst.startsWith("va:")) {
          ids.add(this.resolveBankKey(zone.inst));
        }
      }
    }
    this.pcmEngine.setPinnedInstruments(ids);
    if (typeof this.pcmEngine._safeEvictDecodedBuffers === "function") {
      this.pcmEngine._safeEvictDecodedBuffers(true);
    }
  }

  setSplitPointMidi(midi) {
    this.splitPointMidi = Math.max(21, Math.min(108, Math.round(midi)));
    this.notifySplitChange();
  }

  setSplitZoneInstrument(zoneKey, instKey) {
    const zone = this.splitZone(zoneKey);
    if (!zone || !instKey) return;
    if (instKey.startsWith("va:")) {
      const prog = getTritonProgramById(instKey.slice(3));
      if (prog) {
        zone.inst = "va:" + prog.id;
        zone.name = prog.name;
        zone.vaProg = prog;
      }
    } else {
      const resolved = this.resolveBankKey(instKey);
      zone.inst = resolved;
      delete zone.vaProg;
      zone.name =
        HD_SOUNDBANKS[resolved]?.name ||
        HD_SOUNDBANKS[instKey]?.name ||
        instKey;
    }
    this.init();
    this.notifySplitChange();
  }

  setSplitZoneStack(zoneKey) {
    // "Follow current stack": upper zone plays the active combi/single program
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.inst = null;
    zone.name = "Current Stack";
    delete zone.vaProg;
    this.notifySplitChange();
  }

  setSplitZoneFx(zoneKey, fxId) {
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.fx = fxId || "clean";
    this.init();
    if (
      this.pcmEngine &&
      this.pcmEngine.splitZoneInserts &&
      this.pcmEngine.splitZoneInserts[zoneKey]
    ) {
      this.pcmEngine.splitZoneInserts[zoneKey].setEffect(zone.fx);
    }
    this.notifySplitChange();
  }

  setSplitZoneGain(zoneKey, gain) {
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.gain = Math.max(0, Math.min(1.5, gain));
    this.notifySplitChange();
  }

  setSplitZoneOctave(zoneKey, oct) {
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.oct = Math.max(-2, Math.min(2, oct));
    this.notifySplitChange();
  }

  setSplitZoneSustain(zoneKey, enabled) {
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.sustain = Boolean(enabled);
    this.notifySplitChange();
  }

  swapSplitZones() {
    const lower = this.splitZones.lower;
    const upper = this.splitZones.upper;
    if (!lower || !upper) return;
    this.splitZones.lower = { ...upper };
    this.splitZones.upper = { ...lower };
    this.syncSplitFx();
    this.notifySplitChange();
  }

  syncSplitFx() {
    if (this.pcmEngine && this.pcmEngine.splitZoneInserts) {
      ["lower", "upper"].forEach((key) => {
        const zone = this.splitZones[key];
        if (zone && this.pcmEngine.splitZoneInserts[key]) {
          this.pcmEngine.splitZoneInserts[key].setEffect(zone.fx || "clean");
        }
      });
    }
  }

  noteOn(midiNote, velocity = 95, when = 0) {
    if (!rustBridge.enabled) {
      if (!this.pcmEngine) this.init();
      audioCore.ensureRunning();
    }

    try {
      midiOutManager.noteOn(midiOutManager.channel, midiNote, velocity);
    } catch (e) {}

    // 1:1 Instant Synchronous Visual Key Trigger (True 0.00ms touch-to-visual response)
    if (this.onNoteChangeCallback) {
      if (when === 0) {
        try {
          this.onNoteChangeCallback(midiNote, true, velocity);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => this.onNoteChangeCallback(midiNote, true, velocity),
          this._visualDelayMs(when),
        );
      }
    }
    if (
      synthEngine.onNoteChangeCallback &&
      synthEngine.onNoteChangeCallback !== this.onNoteChangeCallback
    ) {
      if (when === 0) {
        try {
          synthEngine.onNoteChangeCallback(midiNote, true, velocity);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => synthEngine.onNoteChangeCallback(midiNote, true, velocity),
          this._visualDelayMs(when),
        );
      }
    }

    // Interactive Note Hooks (Piano Tutor & learning monitors).
    // Hook contract: hook(note, pressed, velocity, when) — `when` lets consumers
    // distinguish LIVE user input (when === 0) from scheduled players (looper,
    // arpeggiator, demo) which pass a future time > 0. Backward compatible: older
    // hooks simply ignore the extra argument.
    if (this._noteHooks && this._noteHooks.size > 0) {
      if (when === 0) {
        for (const hook of this._noteHooks) {
          try {
            hook(midiNote, true, velocity, when);
          } catch (e) {}
        }
      } else {
        this._scheduleVisual(
          () => {
            if (!this._noteHooks) return;
            for (const hook of this._noteHooks) {
              try {
                hook(midiNote, true, velocity, when);
              } catch (e) {}
            }
          },
          this._visualDelayMs(when),
        );
      }
    }

    const now = when > 0 ? when : audioCore.ctx ? audioCore.ctx.currentTime : 0;

    // Live held-note tracking: a key held with no sustain pedal rings for
    // heldNoteSec, then fades. Scheduled (when > 0) notes arm the timer at
    // their scheduled play time.
    this.heldNotes.add(midiNote);
    this._armHeldNoteTimer(midiNote, now);

    // Native Rust DSP fast path: bypass ALL WebAudio PCM/VA/Synth synthesis
    if (rustBridge.enabled) {
      rustBridge.noteOn(
        midiNote,
        velocity,
        when,
        audioCore.now(),
      );
      return;
    }

    if (audioCore.fxRack?.talkbox && audioCore.fxRack.talkbox.enabled) {
      audioCore.fxRack.talkbox.triggerVocalAttack(velocity);
    }

    // Split zone: route through the dedicated zone bus (triggers assigned instrument
    // or the current stack, so each half gets its own insert FX like a combi strip)
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");

      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5).noteOn(
            transposedMidi,
            velocity,
            when,
          );
        } else if (this.pcmEngine) {
          const dest =
            this.pcmEngine.splitZoneInserts &&
            this.pcmEngine.splitZoneInserts[isLower ? "lower" : "upper"]
              ? this.pcmEngine.splitZoneInserts[isLower ? "lower" : "upper"]
                  .input
              : null;
          this.pcmEngine.playNote(
            zone.inst,
            transposedMidi,
            velocity,
            zone.gain,
            null,
            dest,
            when,
          );
        }
        return;
      }
      // current-stack zone: fall through to normal routing (combi/single/VA)
    }

    // Triton VA mode: real oscillator engine plays the program's own waveforms
    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOn(midiNote, velocity, when);
      return;
    }

    // ALL MODES use PCM samples — never raw oscillator voices
    if (this.isCombiMode) {
      // Ambient Pad dynamic ducking: when lead strikes, dip background pad layers (1-3) smoothly
      // so lead melody is clean and pronounced, independent of sustain pedal or held keys
      if (this.isPadDuckingEnabled && this.layers[0]?.enabled && velocity > 20) {
        if (this.pcmEngine && this.pcmEngine.layerInserts) {
          const ctx = audioCore.ctx;
          if (ctx) {
            const duckTime = now > 0 ? now : ctx.currentTime;
            for (let j = 1; j < 4; j++) {
              if (this.pcmEngine.layerInserts[j]) {
                const param = this.pcmEngine.layerInserts[j].input.gain;
                param.cancelScheduledValues(duckTime);
                param.setValueAtTime(param.value, duckTime);
                // Smooth musical breathing: dip down to 0.36 (-8.8 dB) over 18ms,
                // hold through the lead note attack, then breathe back smoothly over 380ms
                param.setTargetAtTime(0.36, duckTime, 0.018);
                param.setTargetAtTime(1.0, duckTime + 0.12, 0.38);
              }
            }
          }
        }
      }

      // Equal-Loudness RMS Preset Normalizer: compute per-layer RMS power using
      // calibrated trim gains. Boosts quiet presets and normalizes dense stacks
      // so all presets across the app maintain a consistent, solid volume level.
      const TARGET_RMS = 1.1;
      let sumPower = 0;
      for (let i = 0; i < this.layers.length; i++) {
        const layer = this.layers[i];
        if (!layer.enabled) continue;
        if (velocity < (layer.minVel || 1) || velocity > (layer.maxVel || 127))
          continue;
        const g = layer.gain ?? 1.0;
        const t = layer.vaProg ? 0.82 : getInstrumentTrimGain(layer.inst);
        sumPower += g * t * (g * t);
      }
      const rms = Math.sqrt(sumPower);
      // Directly scale combis to target RMS reference without dampening quiet presets
      const combiScale =
        rms > 0.05 ? Math.max(0.6, Math.min(1.65, TARGET_RMS / rms)) : 1.0;

      // Chord headroom: only attenuate dense 5+ note clusters; 1–4 note chords
      // retain full volume and power without choking.
      const polyHeadroom =
        this.heldNotes.size > 4
          ? Math.min(1.0, 2.0 / Math.sqrt(this.heldNotes.size))
          : 1.0;

      // COMBI MODE: Synchronous sample-0 trigger on all enabled PCM layers
      const hasSolo = this.layers.some((l) => l.solo);
      for (let i = 0; i < this.layers.length; i++) {
        const layer = this.layers[i];
        if (!layer.enabled) continue;
        if (hasSolo && !layer.solo) continue;
        if (velocity < (layer.minVel || 1) || velocity > (layer.maxVel || 127))
          continue;
        if (layer.minNote != null && midiNote < layer.minNote) continue;
        if (layer.maxNote != null && midiNote > layer.maxNote) continue;
        const isLeadLayer = i === 0;
        const isBassLayer =
          !isLeadLayer &&
          /(bass|sub)/i.test((layer.name || "") + " " + (layer.inst || ""));
        if (isBassLayer && midiNote > (layer.maxNote || 60)) continue;

        // Velocity decoupling: ambient pad layers are capped and compressed so emotional
        // fortissimo strikes on piano never cause harsh, overpowering pad blasts
        const isPadVoice = i > 0 && this.isPadSound(layer.inst || layer.name);
        const effectiveVelocity = isPadVoice
          ? Math.round(20 + Math.min(48, velocity * 0.48))
          : velocity;

        // Stage workstation standard: background pad/string layers sit at a balanced,
        // warm cushion level (-4.2 dB, 0.62x) behind the lead instrument so they
        // compliment without smothering the melody.
        const layerRoleTrim = isPadVoice ? 0.62 : 1.0;
        const effectiveGain =
          (layer.gain ?? 1.0) * combiScale * polyHeadroom * layerRoleTrim;
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + layer.oct * 12),
        );
        if (layer.vaProg && (!layer.inst || layer.inst.startsWith("va:"))) {
          this.getVaEngineFor(layer.vaProg, effectiveGain, i).noteOn(
            transposedMidi,
            effectiveVelocity,
            when,
          );
        } else if (layer.inst && layer.inst.startsWith("va:")) {
          // A VA layer whose program failed to resolve must NOT fall through to
          // playNote() - "va:A045" is not a PCM bank and would be dropped
          // silently, making the layer look like a broken preset.
          const prog = getTritonProgramById(layer.inst.slice(3));
          if (prog) {
            this.getVaEngineFor(prog, effectiveGain, i).noteOn(
              transposedMidi,
              effectiveVelocity,
              when,
            );
          }
        } else if (this.pcmEngine && layer.inst) {
          this.pcmEngine.playNote(
            this.resolveBankKey(layer.inst),
            transposedMidi,
            effectiveVelocity,
            effectiveGain,
            i,
            null,
            when,
          );
        }
        this._notifyLayerActivity(i, effectiveVelocity, effectiveGain);
      }
    } else {
      // SINGLE PROGRAM MODE: Normalized to match combi loudness reference
      const singleTrim = getInstrumentTrimGain(this.activeSingleInst);
      const singleGain =
        singleTrim > 0.05 ? Math.min(1.4, 1.1 / singleTrim) : 1.0;
      if (this.pcmEngine) {
        this.pcmEngine.playNote(
          this.activeSingleInst,
          midiNote,
          velocity,
          singleGain,
          null,
          null,
          when,
        );
      }
    }
  }

  noteOff(midiNote, when = 0) {
    audioCore.ensureRunning();

    try {
      midiOutManager.noteOff(midiOutManager.channel, midiNote);
    } catch (e) {}

    // 1:1 Instant Synchronous Visual Key Release
    if (this.onNoteChangeCallback) {
      if (when === 0) {
        try {
          this.onNoteChangeCallback(midiNote, false, 0);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => this.onNoteChangeCallback(midiNote, false, 0),
          this._visualDelayMs(when),
        );
      }
    }
    if (
      synthEngine.onNoteChangeCallback &&
      synthEngine.onNoteChangeCallback !== this.onNoteChangeCallback
    ) {
      if (when === 0) {
        try {
          synthEngine.onNoteChangeCallback(midiNote, false, 0);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => synthEngine.onNoteChangeCallback(midiNote, false, 0),
          this._visualDelayMs(when),
        );
      }
    }

    // Interactive Note Hooks (Piano Tutor & learning monitors)
    if (this._noteHooks && this._noteHooks.size > 0) {
      if (when === 0) {
        for (const hook of this._noteHooks) {
          try {
            hook(midiNote, false, 0, when);
          } catch (e) {}
        }
      } else {
        this._scheduleVisual(
          () => {
            if (!this._noteHooks) return;
            for (const hook of this._noteHooks) {
              try {
                hook(midiNote, false, 0, when);
              } catch (e) {}
            }
          },
          this._visualDelayMs(when),
        );
      }
    }

    // Key lifted: stop the held-note timer; the note's tail is now governed by
    // the normal release / sustain-pedal path.
    this.heldNotes.delete(midiNote);
    this._clearHeldNoteTimer(midiNote);

    if (rustBridge.enabled) {
      rustBridge.noteOff(
        midiNote,
        when,
        audioCore.now(),
      );
      if (this.heldNotes.size === 0 && (this._lastSlideModSent || 0) > (this._modWheelBase || 0)) {
        this._lastSlideModSent = this._modWheelBase || 0;
        rustBridge.modWheel(this._lastSlideModSent);
      }
      return;
    }



    // Split zone release mirrors the noteOn routing (zone bus + VA/PCM)
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");
      const bypassSustain = this.sustainPedalActive && zone?.sustain === false;

      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          const va = this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5);
          if (bypassSustain && typeof va.forceNoteOff === "function") {
            va.forceNoteOff(transposedMidi, when);
          } else {
            va.noteOff(transposedMidi, when);
          }
        } else if (this.pcmEngine) {
          if (bypassSustain && typeof this.pcmEngine.fastStopNote === "function") {
            this.pcmEngine.fastStopNote(zone.inst, transposedMidi, when, isLower ? 4 : 5);
          } else {
            this.pcmEngine.stopNote(zone.inst, transposedMidi, when);
          }
        }
        return;
      }
      // current-stack zone: fall through to normal routing (combi/single/VA)
    }

    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOff(midiNote, when);
      return;
    }
    if (this.isSynthMode) {
      synthEngine.noteOff(midiNote);
      if (synthEngine.isDualLayer) {
        synthEngine.releaseLayerVoice(midiNote);
      }
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (layer.minNote != null && midiNote < layer.minNote) continue;
          if (layer.maxNote != null && midiNote > layer.maxNote) continue;
          const isBassLayer =
            i > 0 &&
            /(bass|sub)/i.test((layer.name || "") + " " + (layer.inst || ""));
          if (isBassLayer && midiNote > (layer.maxNote || 60)) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          if (layer.vaProg) {
            this.getVaEngineFor(layer.vaProg, layer.gain, i).noteOff(
              transposedMidi,
              when,
            );
          } else {
            this.pcmEngine.stopNote(layer.inst, transposedMidi, when, i);
          }
        }
      } else {
        this.pcmEngine.stopNote(this.activeSingleInst, midiNote, when);
      }
    }
  }

  fastNoteOff(midiNote, when = 0) {
    audioCore.ensureRunning();

    if (this.onNoteChangeCallback) {
      try {
        this.onNoteChangeCallback(midiNote, false, 0);
      } catch (e) {}
    }
    if (
      synthEngine.onNoteChangeCallback &&
      synthEngine.onNoteChangeCallback !== this.onNoteChangeCallback
    ) {
      try {
        synthEngine.onNoteChangeCallback(midiNote, false, 0);
      } catch (e) {}
    }

    this.heldNotes.delete(midiNote);
    this._clearHeldNoteTimer(midiNote);



    // Split zone release
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");

      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5).noteOff(
            transposedMidi,
            when,
          );
        } else if (this.pcmEngine) {
          if (typeof this.pcmEngine.fastStopNote === "function") {
            this.pcmEngine.fastStopNote(zone.inst, transposedMidi, when);
          } else {
            this.pcmEngine.stopNote(zone.inst, transposedMidi, when);
          }
        }
        return;
      }
    }

    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOff(midiNote, when);
      return;
    }
    if (this.isSynthMode) {
      synthEngine.noteOff(midiNote);
      if (synthEngine.isDualLayer) {
        synthEngine.releaseLayerVoice(midiNote);
      }
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (layer.minNote != null && midiNote < layer.minNote) continue;
          if (layer.maxNote != null && midiNote > layer.maxNote) continue;
          const isBassLayer =
            i > 0 &&
            /(bass|sub)/i.test((layer.name || "") + " " + (layer.inst || ""));
          if (isBassLayer && midiNote > (layer.maxNote || 60)) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          if (layer.vaProg) {
            this.getVaEngineFor(layer.vaProg, layer.gain, i).noteOff(
              transposedMidi,
              when,
            );
          } else {
            if (typeof this.pcmEngine.fastStopNote === "function") {
              this.pcmEngine.fastStopNote(layer.inst, transposedMidi, when, i);
            } else {
              this.pcmEngine.stopNote(layer.inst, transposedMidi, when);
            }
          }
        }
      } else {
        if (typeof this.pcmEngine.fastStopNote === "function") {
          this.pcmEngine.fastStopNote(
            this.activeSingleInst,
            midiNote,
            when,
            null,
          );
        } else {
          this.pcmEngine.stopNote(this.activeSingleInst, midiNote, when);
        }
      }
    }
  }

  setNoteExpression(midiNote, relativeY) {
    if (rustBridge.enabled) {
      const y = Number.isFinite(relativeY) ? Math.max(0, Math.min(1, relativeY)) : 1;
      const slide = y < 0.85 ? (0.85 - y) / 0.85 : 0;
      const base = this._modWheelBase || 0;
      const effectiveMod = Math.max(base, slide * 0.65);
      const prev = this._lastSlideModSent || 0;
      if (Math.abs(effectiveMod - prev) >= 0.02 || effectiveMod === base) {
        this._lastSlideModSent = effectiveMod;
        rustBridge.modWheel(effectiveMod);
      }
      return;
    }
    if (!this.pcmEngine) this.init();

    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");
      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (this.pcmEngine)
          this.pcmEngine.setNoteExpression(transposedMidi, relativeY);
        return;
      }
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (!layer.enabled) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          this.pcmEngine.setNoteExpression(transposedMidi, relativeY);
        }
      } else {
        this.pcmEngine.setNoteExpression(midiNote, relativeY);
      }
    }
  }

  // Held-note auto-release (no pedal): after heldNoteSec, fade a note whose key
  // is still held down. startTime lets scheduled notes arm at play time.
  _armHeldNoteTimer(midiNote, startTime = null) {
    this._clearHeldNoteTimer(midiNote);
    if (this.sustainPedalActive) return;
    const sec = this.settings?.heldNoteSec;
    if (typeof sec !== "number" || !(sec > 0)) return;
    const ctxTime = audioCore.ctx ? audioCore.ctx.currentTime : 0;
    const scheduledDelay =
      startTime != null && startTime > ctxTime
        ? (startTime - ctxTime) * 1000
        : 0;
    this._heldNoteTimers.set(
      midiNote,
      setTimeout(
        () => {
          this._heldNoteTimers.delete(midiNote);
          if (this.sustainPedalActive) return;
          if (!this.heldNotes.has(midiNote)) return;
          if (
            !audioCore.ctx ||
            audioCore.ctx.state === "suspended" ||
            audioCore.ctx.state === "interrupted"
          )
            return;
          this._stopNoteSound(midiNote, 0);
        },
        sec * 1000 + scheduledDelay,
      ),
    );
  }

  _clearHeldNoteTimer(midiNote) {
    const t = this._heldNoteTimers.get(midiNote);
    if (t) {
      clearTimeout(t);
      this._heldNoteTimers.delete(midiNote);
    }
  }

  _clearAllHeldNoteTimers() {
    this._heldNoteTimers.forEach((t) => clearTimeout(t));
    this._heldNoteTimers.clear();
  }

  _clearHeldNoteState() {
    this._clearAllHeldNoteTimers();
    this.heldNotes.clear();
    if (rustBridge.enabled && (this._lastSlideModSent || 0) > (this._modWheelBase || 0)) {
      this._lastSlideModSent = this._modWheelBase || 0;
      rustBridge.modWheel(this._lastSlideModSent);
    }
  }

  // Scheduled visual releases/presses share the scheduler clock. In native mode
  // audioCore.now() is the monotonic performance clock, not ctx.currentTime.
  _visualDelayMs(when) {
    const now = audioCore.now();
    return Math.max(0, (when - now) * 1000);
  }

  _scheduleVisual(callback, delayMs) {
    const generation = this._visualGeneration;
    const timerId = setTimeout(() => {
      this._scheduledVisualTimers.delete(timerId);
      if (generation !== this._visualGeneration) return;
      try {
        callback();
      } catch (e) {}
    }, Math.max(0, delayMs));
    this._scheduledVisualTimers.add(timerId);
    return timerId;
  }

  _clearScheduledVisuals() {
    this._visualGeneration += 1;
    this._scheduledVisualTimers.forEach((timerId) => clearTimeout(timerId));
    this._scheduledVisualTimers.clear();
  }

  // Audio-only note stop: mirrors noteOff() routing but never touches visuals or
  // pad-ducking bookkeeping - used for the held-note auto-fade so a still-pressed
  // key stays lit while its sound rings out.
  _stopNoteSound(midiNote, when = 0) {
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");
      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5).noteOff(
            transposedMidi,
            when,
          );
        } else if (this.pcmEngine) {
          this.pcmEngine.stopNote(zone.inst, transposedMidi, when);
        }
        return;
      }
    }

    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOff(midiNote, when);
      return;
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (!layer.enabled) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          if (layer.vaProg) {
            this.getVaEngineFor(layer.vaProg, layer.gain, i).noteOff(
              transposedMidi,
              when,
            );
          } else {
            this.pcmEngine.stopNote(layer.inst, transposedMidi, when, i);
          }
        }
      } else {
        this.pcmEngine.stopNote(this.activeSingleInst, midiNote, when);
      }
    }
  }

  setSustainPedal(isDown, when = 0) {
    if (!this.pcmEngine) this.init();
    audioCore.ensureRunning();
    this.sustainPedalActive = !!isDown;
    if (rustBridge.enabled) {
      rustBridge.sustain(this.sustainPedalActive);
    }
    // Pedal governs sustained notes: cancel held-note timers while down, re-arm
    // them for keys still physically held once the pedal lifts.
    if (isDown) {
      this._clearAllHeldNoteTimers();
    } else {
      this.heldNotes.forEach((n) => this._armHeldNoteTimer(n));
    }
    // Notify worklet for live VA sustain handling
    if (this._workletReady && this._workletNode) {
      this._workletNode.setSustainPedal(isDown);
    }
    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.setSustainPedal(isDown, when);
    }
    if (this.pcmEngine) {
      this.pcmEngine.setSustainPedal(isDown, when);
      if (this.isCombiMode || this.isSplitMode) {
        this._vaEngines.forEach((eng) => {
          try {
            eng.setSustainPedal(isDown, when);
          } catch (err) {}
        });
      }
    }
    // Notify UI when sustain is force-cleared (e.g. during preset switch)
    if (!isDown && this.onSustainForceOffCallback) {
      try {
        this.onSustainForceOffCallback();
      } catch (e) {}
    }
    if (this.onSustainChangeCallback) {
      try {
        this.onSustainChangeCallback(!!isDown);
      } catch (e) {}
    }
  }

  setSostenutoPedal(isDown) {
    if (!this.pcmEngine) this.init();
    this.sostenutoPedalActive = !!isDown;
    if (rustBridge.enabled) {
      rustBridge.sostenuto(this.sostenutoPedalActive);
      return;
    }
    if (this.pcmEngine && typeof this.pcmEngine.setSostenutoPedal === "function") {
      this.pcmEngine.setSostenutoPedal(isDown);
    }
  }

  setSoftPedal(isDown) {
    if (!this.pcmEngine) this.init();
    this.softPedalActive = !!isDown;
    if (rustBridge.enabled) {
      rustBridge.softPedal(this.softPedalActive);
      return;
    }
    if (this.pcmEngine && typeof this.pcmEngine.setSoftPedal === "function") {
      this.pcmEngine.setSoftPedal(isDown);
    }
  }

  setExpression(amount) {
    if (!this.pcmEngine) this.init();
    this.expressionAmount = Math.max(0, Math.min(1.0, Number.isFinite(amount) ? amount : 1.0));
    if (rustBridge.enabled) {
      rustBridge.expression(this.expressionAmount);
      return;
    }
    if (this.pcmEngine && typeof this.pcmEngine.setExpression === "function") {
      this.pcmEngine.setExpression(this.expressionAmount);
    }
  }

  setAftertouch(pressure) {
    if (!this.pcmEngine) this.init();
    const norm = Math.max(0, Math.min(1.0, (Number(pressure) || 0) / 127));
    this.aftertouchAmount = norm;
    // Route channel pressure to subtle filter brilliance / vibrato expression
    const baseMod = this._modWheelBase || this.pcmEngine?.modWheelAmount || 0;
    const effectiveMod = Math.max(baseMod, norm * 0.65);
    if (rustBridge.enabled) {
      this._lastSlideModSent = effectiveMod;
      rustBridge.modWheel(effectiveMod);
      return;
    }
    if (this.pcmEngine) this.pcmEngine.setModWheel(effectiveMod);
    tritonVaEngine.setModWheel(effectiveMod);
    this._vaEngines.forEach((eng) => {
      try {
        eng.setModWheel(effectiveMod);
      } catch (e) {}
    });
  }

  resetAllControllers() {
    this.setPitchBend(0);
    this.setModWheel(0);
    this.setExpression(1.0);
    this.setSustainPedal(false);
    this.setSostenutoPedal(false);
    this.setSoftPedal(false);
    this.aftertouchAmount = 0;
  }

  setPitchBend(semitones) {
    if (!this.pcmEngine) this.init();
    if (rustBridge.enabled) {
      rustBridge.pitchBend(semitones);
      return;
    }
    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.setPitchBend(semitones);
    }
    synthEngine.setPitchBend(semitones);
    if (this.pcmEngine) {
      this.pcmEngine.setPitchBend(semitones);
      this._vaEngines.forEach((eng) => {
        try {
          eng.setPitchBend(semitones);
        } catch (err) {}
      });
    }
  }

  registerPanicHook(fn) {
    if (typeof fn === "function") {
      this._panicHooks.add(fn);
      return () => this._panicHooks.delete(fn);
    }
    return () => {};
  }

  unregisterPanicHook(fn) {
    this._panicHooks.delete(fn);
  }

  registerNoteHook(fn) {
    // Contract: fn(note, pressed, velocity, when).
    // when === 0 means LIVE input (qwerty / on-screen keyboard / MIDI hardware);
    // when > 0 means scheduled playback (looper / arpeggiator / demo). A returned
    // unsubscribe function is provided.
    if (typeof fn === "function") {
      if (!this._noteHooks) this._noteHooks = new Set();
      this._noteHooks.add(fn);
      return () => this._noteHooks.delete(fn);
    }
    return () => {};
  }

  unregisterNoteHook(fn) {
    if (this._noteHooks) {
      this._noteHooks.delete(fn);
    }
  }

  setModWheel(amount) {
    if (!this.pcmEngine) this.init();
    const norm = Math.max(0, Math.min(1, Number.isFinite(Number(amount)) ? Number(amount) : 0));
    this._modWheelBase = norm;
    this._lastSlideModSent = norm;
    if (rustBridge.enabled) {
      rustBridge.modWheel(norm);
      return;
    }
    if (this.pcmEngine) this.pcmEngine.setModWheel(amount);
    synthEngine.setModWheel(amount);
    tritonVaEngine.setModWheel(amount);
    if (this.isCombiMode) {
      this._vaEngines.forEach((eng) => {
        try {
          eng.setModWheel(amount);
        } catch (err) {}
      });
    }
  }

  panic() {
    if (rustBridge.enabled) {
      rustBridge.panic();
    }
    // Cancel any not-yet-fired visual callbacks from the previous playback
    // generation before clearing the current key snapshot.
    this._clearScheduledVisuals();
    this.activeLeadNotes = 0;
    this.setSustainPedal(false);
    this.setPitchBend(0);
    this.setModWheel(0);

    // Hard-mute master output immediately so zero residue/tails can leak
    if (audioCore?.hardSilence) {
      try {
        audioCore.hardSilence();
      } catch (e) {}
    }

    // 1. Notify all registered panic hooks (demo player, looper, schedulers, groove, etc.)
    if (this._panicHooks) {
      this._panicHooks.forEach((hook) => {
        try {
          hook();
        } catch (e) {}
      });
    }
    if (this.onPanicCallback) {
      try {
        this.onPanicCallback();
      } catch (e) {}
    }
    if (typeof window !== "undefined") {
      try {
        window.dispatchEvent(new CustomEvent("soundgig:panic"));
      } catch (e) {}
    }

    // 2. Clear visual note styling for all active keys
    if (this.onNoteChangeCallback) {
      this.heldNotes.forEach((note) => {
        try {
          this.onNoteChangeCallback(note, false, 0);
        } catch (e) {}
      });
    }

    // 3. Silence all PCM engine voices & stop SFX generator
    if (this.pcmEngine) {
      this.pcmEngine.allNotesOff(false);
      if (
        this.pcmEngine.sfxGenerator &&
        typeof this.pcmEngine.sfxGenerator.stopAll === "function"
      ) {
        try {
          this.pcmEngine.sfxGenerator.stopAll();
        } catch (e) {}
      }
      this.pcmEngine.pitchBendSemitones = 0;
      this.pcmEngine.modWheelAmount = 0;
    }

    // 4. Silence all synth & VA voices
    synthEngine.panic();
    tritonVaEngine.allNotesOff();
    tritonVaEngine.sustainPedal = false;
    this.vaAllNotesOff();
    if (this._workletReady && this._workletNode)
      this._workletNode.allNotesOff();
    this._clearHeldNoteState();

    // 5. Instantly kill FX Rack tails & feedback buffers WITHOUT stripping or
    // resetting the active patch's FX settings (native EngineCommand::Panic also
    // flushes chorus/delay/reverb buffers while preserving patch.fx).
    if (audioCore.fxRack) {
      try {
        audioCore.fxRack.muteOutput();
        audioCore.fxRack.delay?.flush?.();
        audioCore.fxRack.dubEcho?.flush?.();
        setTimeout(() => {
          try {
            audioCore.fxRack.unmuteOutput();
          } catch (e) {}
        }, 35);
      } catch (e) {}
    }

    // 6. Recover audio graph if context crashed
    if (audioCore.recoverAudioGraph) {
      try {
        audioCore.recoverAudioGraph();
      } catch (e) {}
    }
  }

  // ---- User presets + gig setlist (localStorage: sync, offline, zero deps) ----
  getUserPresets() {
    try {
      const raw =
        typeof localStorage !== "undefined"
          ? localStorage.getItem("soundgig_user_presets")
          : null;
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  saveUserPresets(list) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_user_presets", JSON.stringify(list));
      }
    } catch (e) {}
  }

  saveUserPreset(name) {
    const clean = (name || "My Stack").trim().slice(0, 40) || "My Stack";
    const list = this.getUserPresets();
    const entry = {
      id: "user_" + Date.now(),
      name: clean,
      layers: JSON.parse(JSON.stringify(this.layers)),
    };
    list.push(entry);
    this.saveUserPresets(list);
    this.notifyLayerChange();
    return entry;
  }

  applyUserPreset(id) {
    const found = this.getUserPresets().find((p) => p.id === id);
    if (!found || !Array.isArray(found.layers)) return false;
    this.activeCombi = { id: found.id, name: found.name, layers: found.layers };
    this.isCombiMode = true;
    this.isSynthMode = false;
    this.layers = JSON.parse(JSON.stringify(found.layers));
    this._resolveLayerVaProgs(this.layers);
    // Preserve custom user-saved fader balances; only default if gain is missing/invalid.
    this.layers.forEach((layer) => {
      if (typeof layer.gain !== "number" || Number.isNaN(layer.gain)) {
        layer.gain = 0.85;
      } else {
        layer.gain = Math.max(0, Math.min(1.5, layer.gain));
      }
    });
    this.init();
    this.syncLayerFx();
    this.notifyLayerChange();
    return true;
  }

  deleteUserPreset(id) {
    this.saveUserPresets(this.getUserPresets().filter((p) => p.id !== id));
    this.notifyLayerChange();
  }

  getSetlist() {
    try {
      const raw =
        typeof localStorage !== "undefined"
          ? localStorage.getItem("soundgig_setlist")
          : null;
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  saveSetlist(list) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_setlist", JSON.stringify(list));
      }
    } catch (e) {}
    this.notifyLayerChange();
  }

  currentStackSnapshot() {
    const activeId = this.activeCombi?.id || "";
    const isUser =
      this.isCombiMode &&
      typeof activeId === "string" &&
      activeId.startsWith("user_");
    if (isUser) {
      return {
        kind: "user",
        id: activeId,
        name: this.activeCombi?.name || "User Mix",
      };
    }
    if (this.isCombiMode) {
      return {
        kind: "combi",
        id: activeId,
        name: this.activeCombi?.name || "Layer Mix",
      };
    }
    return {
      kind: "single",
      id: this.activeSingleInst,
      name: HD_SOUNDBANKS[this.activeSingleInst]?.name || this.activeSingleInst,
    };
  }

  applySetlistEntry(entry) {
    if (!entry) return false;
    if (entry.kind === "user") return this.applyUserPreset(entry.id);
    if (entry.kind === "single") {
      this.setSingleInstrument(entry.id);
      return true;
    }
    if (COMBI_PRESETS[entry.id]) {
      this.setCombiPreset(entry.id);
      return true;
    }
    return false;
  }

  moveSetlistEntry(fromIdx, delta) {
    const list = this.getSetlist();
    const toIdx = fromIdx + delta;
    if (
      fromIdx < 0 ||
      fromIdx >= list.length ||
      toIdx < 0 ||
      toIdx >= list.length
    )
      return;
    const [item] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, item);
    this.saveSetlist(list);
  }

  removeSetlistEntry(idx) {
    const list = this.getSetlist();
    if (idx < 0 || idx >= list.length) return;
    list.splice(idx, 1);
    this.saveSetlist(list);
  }
}

export const multiLayerEngine = new MultiLayerEngine();

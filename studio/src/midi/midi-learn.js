/**
 * SoundGig Studio - Universal MIDI Learn & Smart Auto-Learn Engine
 *
 * Works across Android (touchscreen + USB-OTG), Windows (Tauri/WASAPI), and
 * Browser (WebMIDI). Supports:
 * - Smart controller profile auto-detection on USB plug-in
 * - 1-tap Guided Smart Auto-Learn wizard (with duplicate-CC debounce)
 * - Tap-to-Learn & desktop right-click Learn for individual gig controls
 * - Live CC monitor & native Rust FX/mixer/rig control-plane dispatch
 */

import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { registrationManager } from "../components/registration-manager.js";
import { getComponent } from "../components/component-registry.js";
import { CustomModal } from "../components/custom-modal.js";
import { DEFAULT_MIDI_MAPPINGS } from "./default-midi-mappings.js";
import {
  GUIDED_AUTO_LEARN_ORDER,
  MIDI_CONTROLLER_PROFILES,
  MIDI_LEARN_TARGETS,
  getControllerProfileById,
  getTargetMeta,
  matchControllerProfile,
} from "./midi-controller-profiles.js";

const RESERVED_GUIDED_CCS = new Set([64, 66, 67, 120, 121, 123]);
const GUIDED_DUPLICATE_DEBOUNCE_MS = 450;

export class MidiLearnManager {
  constructor() {
    this.storageKey = "soundgig_midi_mappings";
    this.metaStorageKey = "soundgig_midi_learn_meta";
    this.learningParam = null;
    this.guidedQueue = [];
    this.guidedIndex = -1;
    this._lastGuidedBindCc = -1;
    this._lastGuidedBindAt = 0;
    this._triggerState = new Map();
    this.lastSeenCc = null;
    this.lastMapped = null;
    this.detectedDeviceName = "";
    this.onMappingChange = null;
    this._listeners = new Set();
    this._lastCutoff = 18000;
    this._lastReso = 1.0;

    const meta = this._loadMeta();
    this.autoDetectEnabled = meta.autoDetectEnabled !== false;
    this.activeProfileId = meta.activeProfileId || "generic";
    this.userCustomized = !!meta.userCustomized;
    this._lastAutoDetectedDevice = meta.lastAutoDetectedDevice || "";

    this.mappings = this.loadMappings();

    this.initContextMenuListeners();
    if (typeof rustBridge?.setMidiControlSink === "function") {
      rustBridge.setMidiControlSink(this);
    }

  }

  getUserProfiles() {
    try {
      const parsed = JSON.parse(localStorage.getItem("soundgig_midi_user_profiles_v1") || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  saveUserProfile(name) {
    const label = String(name || "").trim().slice(0, 40);
    if (!label) return null;
    const profiles = this.getUserProfiles();
    const id = `user_${Date.now()}`;
    const profile = {
      id,
      name: label,
      mappings: { ...this.mappings },
      savedAt: new Date().toISOString(),
    };
    profiles.unshift(profile);
    try {
      localStorage.setItem(
        "soundgig_midi_user_profiles_v1",
        JSON.stringify(profiles.slice(0, 12)),
      );
      this._notify();
      return profile;
    } catch {
      return null;
    }
  }

  loadUserProfile(id) {
    const profile = this.getUserProfiles().find((p) => p.id === id);
    if (!profile?.mappings) return false;
    this.mappings = this._cloneMappings(profile.mappings);
    this.userCustomized = true;
    this.activeProfileId = id;
    this.saveMappings();
    this._saveMeta();
    this._notify();
    return true;
  }

  deleteUserProfile(id) {
    const next = this.getUserProfiles().filter((p) => p.id !== id);
    try {
      localStorage.setItem("soundgig_midi_user_profiles_v1", JSON.stringify(next));
      this._notify();
      return true;
    } catch {
      return false;
    }
  }

  _loadMeta() {
    try {
      const raw = localStorage.getItem(this.metaStorageKey);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return {};
  }

  _saveMeta() {
    try {
      localStorage.setItem(
        this.metaStorageKey,
        JSON.stringify({
          autoDetectEnabled: this.autoDetectEnabled,
          activeProfileId: this.activeProfileId,
          userCustomized: this.userCustomized,
          lastAutoDetectedDevice: this._lastAutoDetectedDevice,
        }),
      );
    } catch (e) {
      console.warn("[SOUNDGIG MIDI] Could not persist MIDI meta:", e);
    }
  }

  subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _notify() {
    if (typeof this.onMappingChange === "function") {
      try {
        this.onMappingChange();
      } catch (e) {}
    }
    for (const fn of this._listeners) {
      try {
        fn(this.getStatusSnapshot());
      } catch (e) {}
    }
  }

  isLearningActive() {
    return !!this.learningParam;
  }

  isGuidedActive() {
    return this.guidedIndex >= 0 && this.guidedIndex < this.guidedQueue.length;
  }

  getStatusSnapshot() {
    const profile = getControllerProfileById(this.activeProfileId);
    return {
      learningParamId: this.learningParam?.id || null,
      guidedActive: this.isGuidedActive(),
      guidedIndex: this.guidedIndex,
      guidedTotal: this.guidedQueue.length,
      autoDetectEnabled: this.autoDetectEnabled,
      activeProfileId: this.activeProfileId,
      activeProfileName: profile.name,
      userCustomized: this.userCustomized,
      detectedDeviceName: this.detectedDeviceName,
      lastSeenCc: this.lastSeenCc,
      lastMapped: this.lastMapped,
      mappings: { ...this.mappings },
    };
  }

  loadMappings() {
    try {
      const stored = localStorage.getItem(this.storageKey);
      if (stored) return JSON.parse(stored);
    } catch (e) {
      console.warn("[SOUNDGIG MIDI] Could not parse saved MIDI mappings:", e);
    }

    // Default factory mappings (see default-midi-mappings.js).
    return { ...DEFAULT_MIDI_MAPPINGS };
  }

  saveMappings() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.mappings));
    } catch (e) {
      console.warn("[SOUNDGIG MIDI] Could not persist MIDI mappings:", e);
    }
  }

  /**
   * Smart Auto-Detect: called when a USB MIDI controller connects or changes.
   * Automatically applies the matching controller profile when Auto-Detect is on
   * and the user has not locked in custom mappings for this controller.
   */
  onControllerDetected(deviceName) {
    const clean = typeof deviceName === "string" ? deviceName.trim() : "";
    if (!clean || clean === "No MIDI" || clean === "No MIDI Device") {
      if (this.detectedDeviceName) {
        this.detectedDeviceName = "";
        this._notify();
      }
      return null;
    }

    const deviceChanged = clean !== this.detectedDeviceName;
    this.detectedDeviceName = clean;

    if (!this.autoDetectEnabled) {
      if (deviceChanged) this._notify();
      return null;
    }

    const matched = matchControllerProfile(clean);
    const isNewDevice = clean !== this._lastAutoDetectedDevice;
    if (isNewDevice && (!this.userCustomized || matched.id !== "generic")) {
      this._lastAutoDetectedDevice = clean;
      if (!this.userCustomized) {
        this.activeProfileId = matched.id;
        this.mappings = this._cloneMappings(matched.mappings);
        this.saveMappings();
      }
      this._saveMeta();
      this._notify();
      return matched;
    }

    if (deviceChanged) this._notify();
    return matched;
  }

  setAutoDetect(enabled) {
    this.autoDetectEnabled = !!enabled;
    this._saveMeta();
    if (this.autoDetectEnabled && this.detectedDeviceName && !this.userCustomized) {
      const matched = matchControllerProfile(this.detectedDeviceName);
      this.activeProfileId = matched.id;
      this.mappings = this._cloneMappings(matched.mappings);
      this.saveMappings();
      this._saveMeta();
    }
    this._notify();
  }

  applyProfile(profileId) {
    const profile = getControllerProfileById(profileId);
    this.cancelLearning();
    this.activeProfileId = profile.id;
    this.userCustomized = false;
    this.mappings = this._cloneMappings(profile.mappings);
    this.saveMappings();
    this._saveMeta();
    this._notify();
    return profile;
  }

  resetMappings() {
    return this.applyProfile(this.activeProfileId || "generic");
  }

  clearMapping(paramId) {
    if (!paramId || !this.mappings[paramId]) return;
    delete this.mappings[paramId];
    this.userCustomized = true;
    this.saveMappings();
    this._saveMeta();
    this._notify();
  }

  _cloneMappings(src) {
    const out = {};
    for (const [k, v] of Object.entries(src || {})) {
      out[k] = { ...v };
    }
    return out;
  }

  startLearning(paramId, element = null) {
    if (this.learningParam?.element) {
      this.learningParam.element.classList.remove("midi-learning-active");
    }
    this.guidedQueue = [];
    this.guidedIndex = -1;
    this.learningParam = { id: paramId, element };
    if (element) {
      element.classList.add("midi-learning-active");
    }
    rustBridge?.wakeTelemetry?.();
    console.log(
      `MIDI Learn active for parameter: "${paramId}". Move any hardware MIDI knob/fader now.`,
    );
    this._notify();
  }

  /**
   * 1-tap Smart Auto-Learn guided wizard for touchscreens (Android & Desktop).
   * Walks through the core gig controls in order; moving any hardware knob
   * binds it and automatically advances to the next parameter.
   */
  startGuidedLearn(order = GUIDED_AUTO_LEARN_ORDER) {
    this.cancelLearning();
    const list = Array.isArray(order) && order.length > 0 ? [...order] : [...GUIDED_AUTO_LEARN_ORDER];
    this.guidedQueue = list;
    this.guidedIndex = 0;
    this._lastGuidedBindCc = -1;
    this._lastGuidedBindAt = 0;
    this.learningParam = { id: list[0], element: null };
    rustBridge?.wakeTelemetry?.();
    this._notify();
  }

  skipGuidedStep() {
    if (!this.isGuidedActive()) return;
    this._advanceGuided();
  }

  stopGuidedLearn() {
    this.cancelLearning();
  }

  _advanceGuided() {
    this.guidedIndex += 1;
    if (this.guidedIndex >= this.guidedQueue.length) {
      this.guidedQueue = [];
      this.guidedIndex = -1;
      this.learningParam = null;
    } else {
      this.learningParam = { id: this.guidedQueue[this.guidedIndex], element: null };
      rustBridge?.wakeTelemetry?.();
    }
    this._notify();
  }

  cancelLearning() {
    if (this.learningParam?.element) {
      this.learningParam.element.classList.remove("midi-learning-active");
    }
    this.learningParam = null;
    this.guidedQueue = [];
    this.guidedIndex = -1;
    this._lastGuidedBindCc = -1;
    this._lastGuidedBindAt = 0;
    this._notify();
  }

  /**
   * Called by midiManager (WebMIDI) and rustBridge (Android & Windows native)
   * whenever a Control Change message (status 0xB0-0xBF) is received.
   */
  handleControlChange(channel, ccNumber, value) {
    const cc = ccNumber & 0x7f;
    const val = value & 0x7f;
    const now = Date.now();
    this.lastSeenCc = { cc, value: val, channel, ts: now };

    // 1. If currently in MIDI Learn mode (single or guided wizard), bind this CC!
    if (this.learningParam) {
      if (this.isGuidedActive()) {
        // Ignore sustain/pedal/all-notes-off CCs during guided knob wizard
        if (RESERVED_GUIDED_CCS.has(cc)) {
          this._notify();
          return false;
        }
        // Ignore trailing CC values from the knob the user JUST turned for the previous step
        if (
          cc === this._lastGuidedBindCc &&
          now - this._lastGuidedBindAt < GUIDED_DUPLICATE_DEBOUNCE_MS
        ) {
          return true;
        }
      }

      const paramId = this.learningParam.id;
      const el = this.learningParam.element;

      // Remove duplicate CC binding on other params so one knob controls one target cleanly
      for (const [otherId, m] of Object.entries(this.mappings)) {
        if (otherId !== paramId && m && m.cc === cc) {
          delete this.mappings[otherId];
        }
      }

      this.mappings[paramId] = {
        cc,
        channel: "all",
        min: 0,
        max: 100,
      };
      this.userCustomized = true;
      this.saveMappings();
      this._saveMeta();

      if (el) {
        el.classList.remove("midi-learning-active");
        el.classList.add("midi-learn-success");
        setTimeout(() => el?.classList.remove("midi-learn-success"), 1500);
      }

      console.log(`Mapped parameter "${paramId}" to MIDI CC #${cc} (Ch ${channel + 1})`);

      if (this.isGuidedActive()) {
        this._lastGuidedBindCc = cc;
        this._lastGuidedBindAt = now;
        this._advanceGuided();
      } else {
        this.learningParam = null;
        this._notify();
      }
      return true;
    }

    // 2. Normal playback dispatch: check if CC matches any mapped parameter
    let handled = false;
    for (const [paramId, mapping] of Object.entries(this.mappings)) {
      if (
        mapping &&
        mapping.cc === cc &&
        (mapping.channel === undefined ||
          mapping.channel === "all" ||
          mapping.channel === channel)
      ) {
        this.applyParameterValue(paramId, val);
        this.lastMapped = {
          paramId,
          cc,
          channel,
          value: val,
          ts: now,
        };
        handled = true;
      }
    }

    // Notify cockpit live CC monitor if any listeners are subscribed
    if (this._listeners.size > 0) {
      this._notify();
    }
    return handled;
  }

  /**
   * Handle incoming hardware Program Change (0..127) -> recall Stage Rig slot 1..8.
   */
  handleProgramChange(program) {
    if (typeof program !== "number" || program < 0 || program > 127) return false;
    const bank = registrationManager.activeBank || registrationManager.currentBank || "A";
    const slot = (program % 8) + 1;
    try {
      registrationManager.recallSlot?.(bank, slot);
      return true;
    } catch (e) {
      return false;
    }
  }

  _stepRig(delta) {
    const bank = registrationManager.activeBank || registrationManager.currentBank || "A";
    const cur = registrationManager.activeSlot || registrationManager.currentSlot || 1;
    const next = ((cur - 1 + delta + 8) % 8) + 1;
    try {
      registrationManager.recallSlot?.(bank, next);
    } catch (e) {}
  }

  _stepSetlist(delta) {
    const now = Date.now();
    if (now - (this._lastSetlistStepTs || 0) < 180) return;
    this._lastSetlistStepTs = now;
    try {
      const hud = getComponent("gigHud");
      hud?.stepSetlistSong?.(delta);
    } catch (_e) {}
  }

  _isRisingEdge(paramId, midiVal) {
    const wasHigh = !!this._triggerState.get(paramId);
    const isHigh = midiVal >= 64;
    this._triggerState.set(paramId, isHigh);
    return isHigh && !wasHigh;
  }

  applyParameterValue(paramId, midiVal) {
    const normalized = Math.max(0, Math.min(1, midiVal / 127)); // 0.0 to 1.0
    const fx = audioCore?.fxRack;

    if (paramId === "master_vol") {
      const pct = Math.round(normalized * 100);
      multiLayerEngine.setMasterVolumePct(pct);
      if (typeof document !== "undefined") {
        const slider = document.getElementById("hud-master-vol");
        const readout = document.getElementById("hud-master-vol-val");
        if (slider) {
          slider.value = String(pct);
          slider.setAttribute("aria-valuenow", String(pct));
        }
        if (readout) readout.innerText = `${pct}%`;
      }
    } else if (paramId.startsWith("layer_") && paramId.endsWith("_vol")) {
      const layerIdx = parseInt(paramId.split("_")[1], 10) - 1;
      if (multiLayerEngine.layers[layerIdx]) {
        const gain = Math.round(normalized * 150) / 100;
        multiLayerEngine.setLayerGain(layerIdx, gain);
      }
    } else if (paramId === "fx_reverb" && fx?.reverb) {
      const active = normalized > 0.02;
      fx.reverb.setBypass(!active);
      fx.reverb.setMix(normalized);
    } else if (paramId === "fx_delay" && fx?.delay) {
      const active = normalized > 0.02;
      fx.delay.setBypass(!active);
      fx.delay.setMix(normalized * 0.75);
    } else if (paramId === "fx_chorus" && fx?.chorus) {
      const active = normalized > 0.02;
      fx.chorus.setBypass(!active);
      fx.chorus.setMix(normalized * 0.85);
    } else if (paramId === "fx_shimmer" && fx?.shimmerReverb) {
      const active = normalized > 0.02;
      fx.shimmerReverb.setBypass(!active);
      fx.shimmerReverb.setShimmer?.(normalized);
      fx.shimmerReverb.setMix?.(active ? Math.max(0.15, normalized * 0.75) : 0);
    } else if (paramId === "fx_cutoff") {
      this._lastCutoff = 200 + Math.pow(normalized, 2) * 17800;
      audioCore.setMasterFilter(this._lastCutoff, this._lastReso);
      if (rustBridge?.enabled) {
        rustBridge.filterCutoff(0.25 + normalized * 1.5);
      }
    } else if (paramId === "fx_resonance") {
      this._lastReso = 0.5 + normalized * 8.0;
      audioCore.setMasterFilter(this._lastCutoff, this._lastReso);
    } else if (paramId === "rig_next") {
      if (this._isRisingEdge(paramId, midiVal)) {
        this._stepRig(1);
      }
    } else if (paramId === "rig_prev") {
      if (this._isRisingEdge(paramId, midiVal)) {
        this._stepRig(-1);
      }
    } else if (paramId === "setlist_next") {
      if (this._isRisingEdge(paramId, midiVal)) {
        this._stepSetlist(1);
      }
    } else if (paramId === "setlist_prev") {
      if (this._isRisingEdge(paramId, midiVal)) {
        this._stepSetlist(-1);
      }
    } else if (paramId === "midi_panic") {
      if (this._isRisingEdge(paramId, midiVal)) {
        multiLayerEngine.panic();
      }
    } else if (typeof document !== "undefined") {
      const target = document.querySelector(`[data-midi-param="${paramId}"]`);
      if (target) {
        const inputEl =
          target.tagName === "INPUT"
            ? target
            : target.querySelector("input[type='range']");
        if (inputEl) {
          const min = parseFloat(inputEl.min ?? "0") || 0;
          const max = parseFloat(inputEl.max ?? "100") || 100;
          const scaled = min + normalized * (max - min);
          inputEl.value = String(scaled);
          inputEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    }
  }

  initContextMenuListeners() {
    if (typeof document === "undefined") return;
    // Context menu listener for any element with data-midi-param (desktop shortcut)
    document.addEventListener("contextmenu", async (e) => {
      const target = e.target.closest?.("[data-midi-param]");
      if (target) {
        e.preventDefault();
        const paramId = target.getAttribute("data-midi-param");
        const currentMapping = this.mappings[paramId];
        const msg = currentMapping
          ? `Currently mapped to CC #${currentMapping.cc}. Learn new MIDI CC?`
          : "Learn MIDI Controller CC for this knob?";
        const confirmed = await CustomModal.confirm("MIDI Learn", msg);
        if (confirmed) {
          this.startLearning(paramId, target);
        }
      }
    });
  }
}

export {
  GUIDED_AUTO_LEARN_ORDER,
  MIDI_CONTROLLER_PROFILES,
  MIDI_LEARN_TARGETS,
  getTargetMeta,
};

export const midiLearnManager = new MidiLearnManager();

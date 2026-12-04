/**
 * SoundGig Studio - Universal MIDI Learn & Hardware Controller Binding Engine
 * Allows mapping physical MIDI knobs, faders, and pads to any UI control via right-click / MIDI Learn.
 */

import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { DEFAULT_MIDI_MAPPINGS } from "./default-midi-mappings.js";

export class MidiLearnManager {
  constructor() {
    this.storageKey = "soundgig_midi_mappings";
    this.learningParam = null;
    this.mappings = this.loadMappings();
    this.onMappingChange = null;
    this._lastCutoff = 18000;
    this._lastReso = 1.0;

    this.initContextMenuListeners();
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

  startLearning(paramId, element) {
    this.learningParam = { id: paramId, element };
    if (element) {
      element.classList.add("midi-learning-active");
    }
    console.log(`MIDI Learn active for parameter: "${paramId}". Move any hardware MIDI knob/fader now.`);
  }

  cancelLearning() {
    if (this.learningParam?.element) {
      this.learningParam.element.classList.remove("midi-learning-active");
    }
    this.learningParam = null;
  }

  /**
   * Called by midiManager whenever a Control Change message (status 0xB0-0xBF) is received
   */
  handleControlChange(channel, ccNumber, value) {
    // 1. If currently in MIDI Learn mode, bind this CC!
    if (this.learningParam) {
      const paramId = this.learningParam.id;
      this.mappings[paramId] = {
        cc: ccNumber,
        channel,
        min: 0,
        max: 100,
      };
      this.saveMappings();

      if (this.learningParam.element) {
        this.learningParam.element.classList.remove("midi-learning-active");
        this.learningParam.element.classList.add("midi-learn-success");
        setTimeout(() => this.learningParam.element?.classList.remove("midi-learn-success"), 1500);
      }

      console.log(`✓ Mapped parameter "${paramId}" to MIDI CC #${ccNumber} (Ch ${channel + 1})`);
      this.learningParam = null;
      if (this.onMappingChange) this.onMappingChange();
      return true;
    }

    // 2. Normal playback dispatch: check if CC matches any mapped parameter
    let handled = false;
    for (const [paramId, mapping] of Object.entries(this.mappings)) {
      if (mapping.cc === ccNumber && (mapping.channel === undefined || mapping.channel === "all" || mapping.channel === channel)) {
        this.applyParameterValue(paramId, value);
        handled = true;
      }
    }
    return handled;
  }

  applyParameterValue(paramId, midiVal) {
    const normalized = Math.max(0, Math.min(1, midiVal / 127)); // 0.0 to 1.0

    if (paramId === "master_vol") {
      const pct = Math.round(normalized * 100);
      multiLayerEngine.setMasterVolumePct(pct);
      if (typeof document !== "undefined") {
        const slider = document.getElementById("hud-master-vol");
        const readout = document.getElementById("hud-master-vol-val");
        if (slider) {
          slider.value = pct;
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
    } else if (paramId === "fx_cutoff") {
      this._lastCutoff = 200 + Math.pow(normalized, 2) * 17800;
      audioCore.setMasterFilter(this._lastCutoff, this._lastReso);
    } else if (paramId === "fx_resonance") {
      this._lastReso = 0.5 + normalized * 8.0;
      audioCore.setMasterFilter(this._lastCutoff, this._lastReso);
    } else if (typeof document !== "undefined") {
      const target = document.querySelector(`[data-midi-param="${paramId}"]`);
      if (target) {
        const inputEl = target.tagName === "INPUT" ? target : target.querySelector("input[type='range']");
        if (inputEl) {
          const min = parseFloat(inputEl.min ?? "0") || 0;
          const max = parseFloat(inputEl.max ?? "100") || 100;
          const scaled = min + normalized * (max - min);
          inputEl.value = scaled;
          inputEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    }
  }

  initContextMenuListeners() {
    if (typeof document === "undefined") return;
    // Context menu listener for any element with data-midi-param
    document.addEventListener("contextmenu", e => {
      const target = e.target.closest?.("[data-midi-param]");
      if (target) {
        e.preventDefault();
        const paramId = target.getAttribute("data-midi-param");
        const currentMapping = this.mappings[paramId];
        const msg = currentMapping ? `Currently mapped to CC #${currentMapping.cc}. Learn new MIDI CC?` : "Learn MIDI Controller CC for this knob?";
        if (confirm(msg)) {
          this.startLearning(paramId, target);
        }
      }
    });
  }
}

export const midiLearnManager = new MidiLearnManager();

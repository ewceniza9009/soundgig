/**
 * Web MIDI API Manager
 * Handles plug-and-play USB MIDI controllers, hotplugging, velocity response,
 * sustain pedals (CC 64), pitch bend (14-bit), modulation wheels (CC 1),
 * MIDI Learn controller mapping, and Program Change registration switching.
 */

import { Capacitor } from "@capacitor/core";
import { synthEngine } from "../audio/synth-engine.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { latencyMeter } from "../audio/latency-meter.js";
import { shapeVelocity } from "./velocity-curve.js";
import { audioCore } from "../audio/audio-core.js";
import { midiLearnManager } from "./midi-learn.js";
import { registrationManager } from "../components/registration-manager.js";
import { scaleLock } from "./scale-lock.js";
import { arpeggiator } from "../audio/arpeggiator.js";
import { midiOutManager } from "./midi-out.js";
import { nativeMidiBridge } from "./native-midi-bridge.js";
import { getComponent } from "../components/component-registry.js";

export class MidiManager {
  constructor() {
    this.midiAccess = null;
    this.connectedDevices = [];
    this.selectedInputId = "all";
    this.onDeviceChangeCallback = null;
    this.isSupported = typeof navigator !== "undefined" && !!navigator.requestMIDIAccess;
    this._activeMidiNotes = new Map();
    this._snappedNoteCounts = new Map();
    this._runningStatus = 0;
    this._inSysex = false;
  }

  async init() {
    if (typeof window !== "undefined" && window.__SOUNDGIG_NATIVE__) {
      // Hardware USB MIDI is handled natively by Rust (`midir`) directly into
      // `soundgig-core` at 0ms WebView latency. Do not bind WebMIDI simultaneously
      // or every keypress would double-trigger.
      return true;
    }
    if (!this.isSupported) {
      // Android System WebView has NO Web MIDI API — use the native Capacitor
      // MIDI bridge (android.media.midi) feeding this SAME handleMidiMessage
      // pipeline, so USB/Bluetooth MIDI keyboards work exactly like desktop
      // WebView and Tauri.
      if (Capacitor.isNativePlatform()) {
        const ok = await nativeMidiBridge.init((devices) => {
          if (this.connectedDevices.length > devices.length) {
            this.clearActiveNotes();
          }
          this.connectedDevices = devices;
          if (this.onDeviceChangeCallback) {
            this.onDeviceChangeCallback(devices);
          }
        });
        if (ok) {
          nativeMidiBridge.setHandler((event) => this.handleMidiMessage(event));
          // MIDI OUT: native output ports (android.media.midi)
          await midiOutManager.init();
          return true;
        }
      }
      console.warn("Web MIDI API not supported in this browser environment.");
      return false;
    }

    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      this.updateDeviceList();

      // Listen for hotplug connect / disconnect (use both addEventListener and onstatechange for test compatibility)
      const handleStateChange = (event) => {
        if (event && event.port && event.port.state === "disconnected") {
          this.clearActiveNotes();
        }
        this.updateDeviceList();
        if (this.onDeviceChangeCallback) {
          this.onDeviceChangeCallback(this.connectedDevices);
        }
      };
      this.midiAccess.onstatechange = handleStateChange;
      if (typeof this.midiAccess.addEventListener === "function") {
        this.midiAccess.addEventListener("statechange", handleStateChange);
      }

      this.bindInputs();

      // Initialize MIDI OUT
      await midiOutManager.init();

      return true;
    } catch (err) {
      console.warn("Web MIDI permission denied or unavailable:", err);
      return false;
    }
  }

  updateDeviceList() {
    if (!this.midiAccess) return;
    this.connectedDevices = [];

    for (const input of this.midiAccess.inputs.values()) {
      this.connectedDevices.push({
        id: input.id,
        name: input.name || `MIDI Device ${input.id}`,
        manufacturer: input.manufacturer || "Generic",
        state: input.state,
      });
    }

    // Update MIDI OUT outputs
    midiOutManager.updateOutputList();

    if (this.connectedDevices.length > 0) {
      midiLearnManager.onControllerDetected(this.connectedDevices[0].name);
    }

    this.bindInputs();
  }

  // MIDI OUT delegation
  getMidiOutputList() {
    return midiOutManager.getOutputList();
  }

  getSelectedMidiOutputs() {
    return midiOutManager.getSelectedOutputs();
  }

  selectMidiOutput(id, add = false) {
    midiOutManager.selectOutput(id, add);
  }

  deselectMidiOutput(id) {
    midiOutManager.deselectOutput(id);
  }

  clearMidiOutputs() {
    midiOutManager.clearOutputs();
  }

  clearActiveNotes() {
    const uniqueSnapped = new Set(this._activeMidiNotes.values());
    for (const snapped of uniqueSnapped) {
      try {
        if (arpeggiator.enabled) {
          arpeggiator.handleNoteOff(snapped);
        } else {
          multiLayerEngine.noteOff(snapped);
        }
      } catch (err) {}
    }
    this._activeMidiNotes.clear();
    this._snappedNoteCounts.clear();
    this._runningStatus = 0;
    this._inSysex = false;
  }

  bindInputs() {
    if (!this.midiAccess) return;

    for (const input of this.midiAccess.inputs.values()) {
      input.onmidimessage = this.handleMidiMessage.bind(this);
    }
  }

  _noteOnWithRefCount(rawNote, velocity) {
    // When native Rust audio is active, Rust applies vel_curve and scale quantization
    // identically for both WebMIDI and direct USB-MIDI — skip JS shaping to avoid double-curving.
    const shaped = rustBridge.enabled ? Math.max(1, Math.min(127, velocity | 0)) : shapeVelocity(velocity);
    const snapped =
      !rustBridge.enabled && scaleLock.isLocked
        ? scaleLock.snapToScale(rawNote)
        : rawNote;
    if (snapped === null || snapped === undefined) return;

    // If this physical key was already down without a Note Off, decrement its previous ref count
    if (this._activeMidiNotes.has(rawNote)) {
      const prevSnapped = this._activeMidiNotes.get(rawNote);
      const prevCount = this._snappedNoteCounts.get(prevSnapped) || 1;
      if (prevCount <= 1) {
        this._snappedNoteCounts.delete(prevSnapped);
      } else {
        this._snappedNoteCounts.set(prevSnapped, prevCount - 1);
      }
    }

    this._activeMidiNotes.set(rawNote, snapped);
    this._snappedNoteCounts.set(snapped, (this._snappedNoteCounts.get(snapped) || 0) + 1);
    getComponent("virtualKeyboard")?.showLiveVelocity?.(shaped);

    if (arpeggiator.enabled) {
      arpeggiator.handleNoteOn(snapped, shaped);
    } else {
      multiLayerEngine.noteOn(snapped, shaped);
    }
  }

  _noteOffWithRefCount(rawNote) {
    const hadRaw = this._activeMidiNotes.has(rawNote);
    const snapped = hadRaw
      ? this._activeMidiNotes.get(rawNote)
      : (!rustBridge.enabled && scaleLock.isLocked ? scaleLock.snapToScale(rawNote) : rawNote);
    this._activeMidiNotes.delete(rawNote);

    if (snapped === null || snapped === undefined) return;

    if (hadRaw) {
      const count = this._snappedNoteCounts.get(snapped) || 1;
      if (count > 1) {
        // Another physical key is still holding this same snapped pitch
        this._snappedNoteCounts.set(snapped, count - 1);
        return;
      }
      this._snappedNoteCounts.delete(snapped);
    }

    if (arpeggiator.enabled) {
      arpeggiator.handleNoteOff(snapped);
    } else {
      multiLayerEngine.noteOff(snapped);
    }
  }

  handleMidiMessage(event) {
    if (!event) return;
    if (
      this.selectedInputId &&
      this.selectedInputId !== "all" &&
      event.target?.id &&
      event.target.id !== this.selectedInputId
    ) {
      return;
    }

    const data = event.data;
    if (!data || data.length === 0) return;

    // Real input-path measurement: event.timeStamp is stamped at USB/driver
    // delivery, so the delta to NOW is the true MIDI-in latency.
    const __latT0 = latencyMeter.inputArrived("midi", event.timeStamp);

    let i = 0;
    const len = data.length;
    const pendingData = [];

    const readNextDataByte = () => {
      while (i < len) {
        const b = data[i++];
        if (b >= 0xf8) {
          // System Real-Time (0xF8..0xFF) can be interleaved anywhere mid-message!
          if (b === 0xff) {
            synthEngine.panic();
            multiLayerEngine.panic();
          }
          continue;
        }
        return b;
      }
      return null;
    };

    while (i < len) {
      const byte = data[i++];

      // 1. System Real-Time (0xF8 - 0xFF): 1-byte, does not affect Running Status
      if (byte >= 0xf8) {
        if (byte === 0xff) {
          synthEngine.panic();
          multiLayerEngine.panic();
        }
        continue;
      }

      // 2. SysEx / System Common (0xF0 - 0xF7): clears Running Status
      if (byte >= 0xf0) {
        this._runningStatus = 0;
        if (byte === 0xf0) {
          this._inSysex = true;
          continue;
        }
        if (byte === 0xf7) {
          this._inSysex = false;
          continue;
        }
        // Skip System Common data bytes (0xF1, 0xF3: 1 byte; 0xF2: 2 bytes)
        if (byte === 0xf2) {
          readNextDataByte();
          readNextDataByte();
        } else if (byte === 0xf1 || byte === 0xf3) {
          readNextDataByte();
        }
        continue;
      }

      if (this._inSysex) continue;

      let statusByte;
      let d1;
      if (byte & 0x80) {
        statusByte = byte;
        this._runningStatus = statusByte;
        d1 = readNextDataByte();
        if (d1 === null) break;
        if (d1 & 0x80) {
          // Unexpected status byte interrupted incomplete message; re-process it
          i--;
          continue;
        }
      } else {
        // Running Status data byte
        if (!this._runningStatus) continue;
        statusByte = this._runningStatus;
        d1 = byte;
      }

      const command = statusByte >> 4;
      const channel = statusByte & 0x0f;

      // 2-byte Channel Voice messages: Program Change (0xC) and Channel Aftertouch (0xD)
      if (command === 0xc || command === 0xd) {
        this._dispatchChannelMessage(command, channel, d1, 0, __latT0);
        continue;
      }

      // 3-byte Channel Voice messages: 0x8, 0x9, 0xA, 0xB, 0xE
      const d2 = readNextDataByte();
      if (d2 === null) break;
      if (d2 & 0x80) {
        i--;
        continue;
      }
      pendingData.length = 0;
      this._dispatchChannelMessage(command, channel, d1, d2, __latT0);
    }
  }

  _dispatchChannelMessage(command, channel, data1, data2, __latT0) {
    switch (command) {
      case 0x9: // Note On
        if (data2 > 0) {
          this._noteOnWithRefCount(data1, data2);
        } else {
          this._noteOffWithRefCount(data1);
        }
        latencyMeter.dispatchDone("midi", __latT0);
        break;

      case 0x8: // Note Off
        this._noteOffWithRefCount(data1);
        latencyMeter.dispatchDone("midi", __latT0);
        break;

      case 0xa: // Polyphonic Key Pressure (Aftertouch)
        multiLayerEngine.setAftertouch?.(data2);
        break;

      case 0xb: { // Control Change (CC)
        const ccNumber = data1;
        const ccValue = data2;

        // 1. Dispatch to Universal MIDI Learn Manager first
        try {
          midiLearnManager.handleControlChange(channel, ccNumber, ccValue);
        } catch (e) {}

        if (ccNumber === 64) {
          // Damper / Sustain Pedal (0-63 Off, 64-127 On)
          const isDown = ccValue >= 64;
          synthEngine.setSustainPedal(isDown);
          multiLayerEngine.setSustainPedal(isDown);
          if (typeof document !== "undefined") {
            const susBtn = document.getElementById("hud-sustain-btn");
            if (susBtn) susBtn.classList.toggle("active", isDown);
          }
        } else if (ccNumber === 66) {
          // Sostenuto Pedal
          multiLayerEngine.setSostenutoPedal?.(ccValue >= 64);
        } else if (ccNumber === 67) {
          // Soft Pedal (Una Corda)
          multiLayerEngine.setSoftPedal?.(ccValue >= 64);
        } else if (ccNumber === 1) {
          // Modulation Wheel
          const modNorm = ccValue / 127;
          synthEngine.setModWheel(modNorm);
          multiLayerEngine.setModWheel(modNorm);
          getComponent("virtualKeyboard")?.syncModWheel?.(modNorm);
        } else if (ccNumber === 7) {
          // Volume CC: Control master audio core & native engine volume
          const pct = Math.round((ccValue / 127) * 100);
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
        } else if (ccNumber === 10) {
          // Pan CC (0 = Left, 64 = Center, 127 = Right)
          const pan = Math.max(-1, Math.min(1, (ccValue - 64) / 63));
          multiLayerEngine.setLayerPan?.(channel < 4 ? channel : 0, pan);
        } else if (ccNumber === 11) {
          // Expression Pedal CC
          multiLayerEngine.setExpression?.(ccValue / 127);
        } else if (ccNumber === 121) {
          // Reset All Controllers
          multiLayerEngine.resetAllControllers?.();
          synthEngine.setPitchBend(0);
          synthEngine.setModWheel(0);
          synthEngine.setSustainPedal(false);
        } else if (ccNumber === 120 || ccNumber === 123) {
          // All Sound Off / All Notes Off
          this._activeMidiNotes.clear();
          this._snappedNoteCounts.clear();
          synthEngine.panic();
          multiLayerEngine.panic();
          if (audioCore.fxRack?.delay) audioCore.fxRack.delay.flush();
        }
        break;
      }

      case 0xc: { // Program Change (PC 0-127) for stage foot controllers
        try {
          const slotNum = (data1 % 8) + 1;
          const bankLetters = ["A", "B", "C", "D"];
          const bankIdx = Math.floor(data1 / 8) % 4;
          registrationManager.recallSlot(bankLetters[bankIdx], slotNum);
        } catch (e) {}
        break;
      }

      case 0xd: { // Channel Aftertouch
        multiLayerEngine.setAftertouch?.(data1);
        break;
      }

      case 0xe: { // Pitch Bend (14-bit precision)
        const lsb = data1;
        const msb = data2;
        const bendValue = (msb << 7) | lsb; // 0 to 16383, 8192 is center
        const semitones = ((bendValue - 8192) / 8192) * 2; // +/- 2 semitones standard
        synthEngine.setPitchBend(semitones);
        multiLayerEngine.setPitchBend(semitones);
        getComponent("virtualKeyboard")?.syncPitchBend?.(semitones);
        break;
      }
    }
  }
}

export const midiManager = new MidiManager();

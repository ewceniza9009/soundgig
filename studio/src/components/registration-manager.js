/**
 * SoundGig Studio - Stage Registration Memory & Live Setlist Manager
 * Provides 4 Banks × 8 Slots (32 Live Rig Snapshots) for instant 1-touch sound switching during live gigs.
 * Saves/Restores: Triton VA Programs (Brian's Sync, leads), Combi 4-timbre stacks, Rompler instruments, Splits, FX, Transpose.
 */

import { synthEngine } from "../audio/synth-engine.js";
import { multiLayerEngine, COMBI_PRESETS, HD_SOUNDBANKS } from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { captureFxSnapshot, applyFxSnapshot } from "../audio/fx-rack-snapshot.js";
import { getTritonProgramById } from "../triton/combi-timbres.js";
import { licenseManager } from "../security/license-manager.js";
import { isValidBanksShape } from "../security/setlist-validation.js";
import {
  applyRigBackupExtras,
  buildRigBackupPayload,
  parseRigBackupPayload,
} from "../storage/rig-backup.js";
import { getComponent } from "./component-registry.js";
import { isStageLocked } from "../utils/stage-lock.js";
import { saveAutoGigBackupBeforeRiskyChange } from "../storage/auto-gig-backup.js";
import { announceStatus } from "../utils/keyboard-note-helper.js";
import { recordSessionEvent } from "../storage/session-timeline.js";
import { buildRigChangePreview, getMissingRigReferences } from "../utils/change-preview.js";
import { CustomModal } from "./custom-modal.js";

export class RegistrationManager {
  constructor() {
    this.storageKey = "soundgig_registrations";
    this.currentBank = localStorage.getItem("soundgig_current_reg_bank") || "A"; // A, B, C, D
    this.currentSlot = parseInt(localStorage.getItem("soundgig_current_reg_slot") || "1", 10); // 1-8
    this.activeBank = this.currentBank;
    this.activeSlot = this.currentSlot;
    this.banks = this.loadBanks();
    this.onRecallCallback = null;

    this.bindKeyboardShortcuts();
  }

  loadBanks() {
    try {
      const stored = localStorage.getItem(this.storageKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (isValidBanksShape(parsed)) {
          return parsed;
        }
      }
    } catch (e) {
      console.warn("Could not load registration banks:", e);
    }
    return this.getDefaultBanks();
  }

  saveBanks() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.banks));
      return true;
    } catch (e) {
      console.warn("Could not save registration banks:", e);
      return false;
    }
  }

  getDefaultBanks() {
    // Curated factory live gig templates across 4 Banks (A, B, C, D) × 8 Slots
    return {
      A: [
        { slot: 1, name: "Concert Grand & Triton Strings", type: "combi", activeCombiId: "ballad_master", isCombiMode: true, isSplitMode: false },
        { slot: 2, name: "Vintage Suitcase Stage EP", type: "single", activeSingleInst: "electric_piano_1", isCombiMode: false, isSplitMode: false },
        {
          slot: 3,
          name: "Split: Moog Bass & Dyno EP",
          type: "single",
          activeSingleInst: "electric_piano_1",
          isCombiMode: false,
          isSplitMode: true,
          splitPointMidi: 60,
          splitZones: {
            lower: { inst: "synth_bass_1", name: "Moog Punch Bass", fx: "punch_comp", gain: 1.0, oct: 0 },
            upper: { inst: "electric_piano_1", name: "Suitcase EP", fx: "autopan_wide", gain: 1.0, oct: 0 },
          },
        },
        { slot: 4, name: "Korg M1 House Organ 2", type: "single", activeSingleInst: "m1_organ_2", isCombiMode: false, isSplitMode: false },
        { slot: 5, name: "🎷 Sensual Breathy Alto Sax", type: "single", activeSingleInst: "sax_sensual", isCombiMode: false, isSplitMode: false },
        { slot: 6, name: "Korg M1 Universe Celestial Pad", type: "single", activeSingleInst: "m1_universe", isCombiMode: false, isSplitMode: false },
        {
          slot: 7,
          name: "Split: 90s Slap Bass & Lead",
          type: "single",
          activeSingleInst: "brass_section",
          isCombiMode: false,
          isSplitMode: true,
          splitPointMidi: 57,
          splitZones: {
            lower: { inst: "m1_slap_bass", name: "Korg M1 Slap Bass", fx: "punch_comp", gain: 1.0, oct: 0 },
            upper: { inst: "brass_section", name: "Triton Fat Brass", fx: "tube_warm", gain: 1.0, oct: 0 },
          },
        },
        { slot: 8, name: "Triton Stereo Strings Tutti", type: "single", activeSingleInst: "string_ensemble_1", isCombiMode: false, isSplitMode: false },
      ],
      B: [
        { slot: 1, name: "Abletunes Studio Upright Piano", type: "single", activeSingleInst: "abletunes_upright", isCombiMode: false, isSplitMode: false },
        { slot: 2, name: "Abletunes Studio FM Piano DX7", type: "single", activeSingleInst: "abletunes_fm_piano", isCombiMode: false, isSplitMode: false },
        { slot: 3, name: "Tokyo City Pop Stack", type: "combi", activeCombiId: "tokyo_city_pop", isCombiMode: true, isSplitMode: false },
        { slot: 4, name: "Chicago Blues & Rock Stack", type: "combi", activeCombiId: "chicago_blues_rock", isCombiMode: true, isSplitMode: false },
        { slot: 5, name: "Acid Jazz Groove Stack", type: "combi", activeCombiId: "acid_jazz_groove", isCombiMode: true, isSplitMode: false },
        { slot: 6, name: "Miles Harmon Mute Trumpet", type: "single", activeSingleInst: "muted_trumpet", isCombiMode: false, isSplitMode: false },
        { slot: 7, name: "Blue Note Jazz Trio", type: "combi", activeCombiId: "blue_note_trio", isCombiMode: true, isSplitMode: false },
        { slot: 8, name: "Jazz-Funk Soul Stack", type: "combi", activeCombiId: "jazz_funk_soul", isCombiMode: true, isSplitMode: false },
      ],
      C: [
        { slot: 1, name: "Sunday Pipe Praise Stack", type: "combi", activeCombiId: "sunday_pipe_praise", isCombiMode: true, isSplitMode: false },
        { slot: 2, name: "Cathedral Pipe Organ", type: "single", activeSingleInst: "church_organ", isCombiMode: false, isSplitMode: false },
        { slot: 3, name: "Cathedral Choir Aahs", type: "single", activeSingleInst: "choir_aahs", isCombiMode: false, isSplitMode: false },
        { slot: 4, name: "Korg M1 03 Ooh-Ahh Formant", type: "single", activeSingleInst: "m1_ooh_ahh", isCombiMode: false, isSplitMode: false },
        { slot: 5, name: "Neo-Classical Ambient Stack", type: "combi", activeCombiId: "neo_classical_ambient", isCombiMode: true, isSplitMode: false },
        { slot: 6, name: "Cool Mallet Vibraphone", type: "single", activeSingleInst: "vibraphone", isCombiMode: false, isSplitMode: false },
        { slot: 7, name: "Fender Strat Clean Chords", type: "single", activeSingleInst: "electric_guitar_clean", isCombiMode: false, isSplitMode: false },
        { slot: 8, name: "Fantom Acoustic Nylon Pluck", type: "single", activeSingleInst: "acoustic_guitar_nylon", isCombiMode: false, isSplitMode: false },
      ],
      D: [
        { slot: 1, name: "🎷 Expressive Solo Alto Sax", type: "single", activeSingleInst: "sax_genuine_solo", isCombiMode: false, isSplitMode: false },
        { slot: 2, name: "Brian's Sync Lead", type: "triton_va", tritonProgId: "A017", isCombiMode: false, isSplitMode: false },
        { slot: 3, name: "Smooth Sine Lead", type: "triton_va", tritonProgId: "A010", isCombiMode: false, isSplitMode: false },
        { slot: 4, name: "🎷 Dirty Blues Sax Growl", type: "single", activeSingleInst: "sax_blues_growl", isCombiMode: false, isSplitMode: false },
        { slot: 5, name: "🎷 Expressive Pitch Scoop Sax", type: "single", activeSingleInst: "sax_scoop", isCombiMode: false, isSplitMode: false },
        { slot: 6, name: "🎷 Funk Brass & Sax Stab", type: "single", activeSingleInst: "sax_funk_stab", isCombiMode: false, isSplitMode: false },
        { slot: 7, name: "Synthesizer You Neo-Soul Stack", type: "combi", activeCombiId: "synthesizer_you", isCombiMode: true, isSplitMode: false },
        { slot: 8, name: "TR-808 Analog Drum Kit", type: "single", activeSingleInst: "tr808_kit", isCombiMode: false, isSplitMode: false },
      ],
    };
  }

  getCurrentSnapshot() {
    const isTritonVa = multiLayerEngine.isTritonVaMode && !!multiLayerEngine.activeTritonVaProg;
    const isCombi = multiLayerEngine.isCombiMode && !isTritonVa;
    const isSplit = multiLayerEngine.isSplitMode;

    let snapshotName = "Custom Rig";
    if (isTritonVa) {
      snapshotName = multiLayerEngine.activeTritonVaProg.name || "Triton VA Lead";
    } else if (isCombi) {
      snapshotName = multiLayerEngine.activeCombi?.name || "Combi Stack";
    } else if (isSplit) {
      const lowerName = multiLayerEngine.splitZones?.lower?.name || "Bass";
      const upperName = multiLayerEngine.splitZones?.upper?.name || "Lead";
      snapshotName = `Split: ${lowerName} / ${upperName}`;
    } else {
      const instKey = multiLayerEngine.activeSingleInst || synthEngine.activePatch?.id || "acoustic_grand_piano";
      snapshotName = HD_SOUNDBANKS[instKey]?.name || instKey;
    }

    return {
      name: snapshotName,
      savedAt: new Date().toISOString(),
      type: isTritonVa ? "triton_va" : (isCombi ? "combi" : "single"),
      // Triton VA Program
      isTritonVaMode: isTritonVa,
      tritonProgId: isTritonVa
        ? multiLayerEngine.activeTritonVaProg.id
        : (!isCombi && !isSplit ? (getComponent("tritonConsole")?.activeProg?.id || null) : null),
      tritonProg: isTritonVa ? JSON.parse(JSON.stringify(multiLayerEngine.activeTritonVaProg)) : null,
      // Single Rompler
      activeSingleInst: multiLayerEngine.activeSingleInst || synthEngine.activePatch?.id || "acoustic_grand_piano",
      synthPatchId: synthEngine.activePatch?.id || "acoustic_grand_piano",
      masterOctave: synthEngine.octave || 0,
      masterVolumePct: multiLayerEngine.settings?.masterVolumePct ?? 80,
      // Combi 4-Timbre
      isCombiMode: isCombi,
      activeCombiId: multiLayerEngine.activeCombi?.id || null,
      layers: multiLayerEngine.layers.map(l => ({
        enabled: !!l.enabled,
        inst: l.inst,
        name: l.name,
        gain: l.gain ?? l.volume ?? 1.0,
        oct: l.oct ?? l.octave ?? 0,
        pan: l.pan ?? 0,
        fx: l.fx || "clean",
        minVel: l.minVel ?? 1,
        maxVel: l.maxVel ?? 127,
        reverbSendA: l.reverbSendA ?? 0.35,
        reverbSendB: l.reverbSendB ?? 0.2,
        eq: l.eq ? { ...l.eq } : null,
        comp: l.comp ? { ...l.comp } : null,
      })),
      // Split Mode
      isSplitMode: isSplit,
      splitPointMidi: multiLayerEngine.splitPointMidi || 60,
      splitZones: JSON.parse(JSON.stringify(multiLayerEngine.splitZones || {})),
      // Full Master FX rack snapshot so Rig slots are self-contained on recall
      fxSnapshot: captureFxSnapshot(audioCore.fxRack),
    };
  }

  saveCurrentToSlot(bank, slotNumber, customName = null) {
    if (!licenseManager.requirePro("Saving Custom Stage Rigs")) {
      return null;
    }
    const slotIdx = slotNumber - 1;
    if (!this.banks[bank] || slotIdx < 0 || slotIdx > 7) return;

    const snapshot = this.getCurrentSnapshot();
    const existingName = this.banks[bank][slotIdx]?.name || `Rig ${bank}-${slotNumber}`;
    snapshot.name = customName || snapshot.name || existingName;
    snapshot.slot = slotNumber;

    const prevSlot = this.banks[bank][slotIdx];
    this.banks[bank][slotIdx] = snapshot;
    if (!this.saveBanks()) {
      this.banks[bank][slotIdx] = prevSlot;
      if (audioCore && typeof audioCore._diagToast === "function") {
        audioCore._diagToast("Could not save Rig — storage may be full or unavailable");
      }
      return null;
    }

    if (snapshot.type === "combi" && !COMBI_PRESETS[snapshot.activeCombiId] && snapshot.fxSnapshot) {
      try {
        const rigMemKey = `combi:${snapshot.activeCombiId || `rig_${bank}_${slotNumber}`}`;
        const sharedMem = audioCore._sharedFxPatchMemory;
        if (sharedMem?.store?.hasSavedOrWorking?.(rigMemKey)) {
          sharedMem.store.setWorkingState(
            rigMemKey,
            snapshot.name,
            { workingSnapshot: snapshot.fxSnapshot, selectedEntryId: null },
            Date.now(),
          );
        }
      } catch (_e) {}
    }

    if (audioCore && typeof audioCore._diagToast === "function") {
      audioCore._diagToast(`Saved Rig ${bank}-${slotNumber}: "${snapshot.name}"`);
    }
    console.log(`Saved Live Rig to Bank ${bank} Slot ${slotNumber}: "${snapshot.name}"`);
    return snapshot;
  }

  recallSlot(bank, slotNumber) {
    const slotIdx = slotNumber - 1;
    const item = this.banks[bank]?.[slotIdx];
    if (!item) return;
    recordSessionEvent("rig", `Rig recalled: ${bank}-${slotNumber}`, {
      bank,
      slot: slotNumber,
      name: item.name || "",
    });
    announceStatus(`Rig recalled: ${bank}-${slotNumber}: ${item.name || "Rig"}`);
    saveAutoGigBackupBeforeRiskyChange();
    try {
      const key = "soundgig_recent_rigs_v1";
      const parsed = JSON.parse(localStorage.getItem(key) || "[]");
      const recent = Array.isArray(parsed) ? parsed : [];
      const next = [
        { bank, slot: slotNumber, name: item.name || `Rig ${bank}-${slotNumber}` },
        ...recent.filter((r) => !(r?.bank === bank && r?.slot === slotNumber)),
      ].slice(0, 8);
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}

    this.currentBank = bank;
    this.currentSlot = slotNumber;
    this.activeBank = bank;
    this.activeSlot = slotNumber;
    try {
      localStorage.setItem("soundgig_current_reg_bank", bank);
      localStorage.setItem("soundgig_current_reg_slot", String(slotNumber));
    } catch (e) {
      console.warn("Could not persist current registration slot:", e);
    }

    try {
      try { multiLayerEngine.allNotesOff(); } catch (err) {}

      // 1. Triton VA Program (e.g. Brian's Sync A017, Smooth Sine A010)
      if (item.type === "triton_va" || item.isTritonVaMode || item.tritonProg) {
        const prog = item.tritonProg || getTritonProgramById(item.tritonProgId);
        if (prog) {
          multiLayerEngine.setTritonVaProgram(prog);
          getComponent("tritonConsole")?.selectProgramById?.(prog.id);
        }
      }
      // 2. Combi 4-Timbre Stack
      else if (item.type === "combi" || (item.isCombiMode && (item.activeCombiId || Array.isArray(item.layers)))) {
        try { localStorage.removeItem("soundgig_active_patch_id"); } catch (_e) {}
        const triton = getComponent("tritonConsole");
        if (triton) triton.activeProg = null;
        const isFactoryCombi = Boolean(item.activeCombiId && COMBI_PRESETS[item.activeCombiId]);
        if (isFactoryCombi) {
          multiLayerEngine.setCombiPreset(item.activeCombiId);
        } else {
          multiLayerEngine.toggleCombiMode(true, { preserveActive: true });
          multiLayerEngine.activeCombi = {
            id: item.activeCombiId || `rig_${bank}_${slotNumber}`,
            name: item.name || `Rig ${bank}-${slotNumber}`,
            category: "RIG",
          };
        }
        if (Array.isArray(item.layers)) {
          item.layers.forEach((l, idx) => {
            const target = multiLayerEngine.layers[idx];
            if (target) {
              target.enabled = !!l.enabled;
              if (l.inst) target.inst = l.inst;
              if (l.name) target.name = l.name;
              if (l.gain !== undefined) target.gain = l.gain;
              if (l.oct !== undefined) target.oct = l.oct;
              if (l.pan !== undefined) multiLayerEngine.setLayerPan?.(idx, l.pan);
              if (l.fx !== undefined) multiLayerEngine.setLayerFx(idx, l.fx);
              if (l.minVel !== undefined) target.minVel = l.minVel;
              if (l.maxVel !== undefined) target.maxVel = l.maxVel;
              if (l.reverbSendA !== undefined || l.reverbSendB !== undefined) {
                multiLayerEngine.setLayerAuxSend?.(idx, l.reverbSendA, l.reverbSendB);
              }
              if (l.eq) multiLayerEngine.setLayerEq?.(idx, { ...l.eq });
              if (l.comp) multiLayerEngine.setLayerComp?.(idx, { ...l.comp });
            }
          });
          multiLayerEngine.syncLayerFx?.();
          multiLayerEngine.notifyLayerChange();
        }
        if (!isFactoryCombi && audioCore.fxRack?.beginProgramFxUpdate) {
          audioCore.fxRack.beginProgramFxUpdate();
          try {
            if (item.fxSnapshot) {
              applyFxSnapshot(audioCore.fxRack, item.fxSnapshot, { batch: false });
            }
          } finally {
            audioCore.fxRack.endProgramFxUpdate?.();
          }
        }
      }
      // 3. Single Rompler / Acoustic Instrument (or PCM Triton program saved to a Rig slot)
      else {
        const triton = getComponent("tritonConsole");
        const savedTritonProg =
          item.tritonProgId && !item.isSplitMode && !item.split
            ? getTritonProgramById(item.tritonProgId)
            : null;
        if (savedTritonProg && triton?.selectProgramById) {
          try { localStorage.removeItem("soundgig_active_patch_id"); } catch (_e) {}
          triton.selectProgramById(savedTritonProg.id);
        } else {
          try { localStorage.removeItem("soundgig_active_patch_id"); } catch (_e) {}
          if (triton) triton.activeProg = null;
          const instId = item.activeSingleInst || item.instId || item.synthPatchId || item.synth || "acoustic_grand_piano";
          multiLayerEngine.setSingleInstrument(instId);
          const hadSynthPatch = synthEngine.setPatch(instId);
          if (!hadSynthPatch && audioCore.fxRack) {
            if (typeof audioCore.fxRack.beginProgramFxUpdate === "function") {
              audioCore.fxRack.beginProgramFxUpdate();
              audioCore.fxRack.endProgramFxUpdate();
            } else {
              audioCore.fxRack.onPresetChangeCallback?.();
            }
          }
        }
      }

      // 4. Restore Split Mode
      if (item.isSplitMode || item.split) {
        multiLayerEngine.toggleSplitMode(true);
        if (item.splitPointMidi) multiLayerEngine.setSplitPointMidi(item.splitPointMidi);
        if (item.splitZones) {
          if (item.splitZones.lower) {
            multiLayerEngine.splitZones.lower = { ...multiLayerEngine.splitZones.lower, ...item.splitZones.lower };
          }
          if (item.splitZones.upper) {
            multiLayerEngine.splitZones.upper = { ...multiLayerEngine.splitZones.upper, ...item.splitZones.upper };
          }
          multiLayerEngine.syncSplitFx();
          multiLayerEngine.notifySplitChange();
        }
      } else {
        multiLayerEngine.toggleSplitMode(false);
      }

      // 4b. Sync Triton LCD description + clear stale browse highlight
      try {
        getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      } catch (e) {}

      // 4c. Sync top HUD sound combobox after split/mode flags settle
      try {
        getComponent("gigHud")?.syncSoundDisplay?.();
      } catch (_e) {}

      // 4d. Sync FX Rack active preset label, layer FX line, knobs & per-patch FX memory
      try {
        getComponent("fxRackUI")?.syncWithRack?.({ forceRecall: true });
      } catch (_e) {}

      // 5. Toast Feedback
      if (audioCore && typeof audioCore._diagToast === "function") {
        audioCore._diagToast(`Rig ${bank}-${slotNumber}: ${item.name || "Active"}`);
      }

      if (this.onRecallCallback) {
        this.onRecallCallback({ bank, slot: slotNumber, preset: item });
      }
      this.syncUi();
    } catch (e) {
      console.warn("Error recalling registration slot:", e);
    }
  }

  async previewSlot(bank, slotNumber) {
    const item = this.banks[bank]?.[slotNumber - 1];
    if (!item) return false;
    const current = this.getCurrentSnapshot();
    let preview = buildRigChangePreview(current, item);
    const missing = getMissingRigReferences(item, {
      instruments: HD_SOUNDBANKS,
      combis: COMBI_PRESETS,
      programs: new Set(item.tritonProgId && getTritonProgramById(item.tritonProgId) ? [item.tritonProgId] : []),
    });
    preview += `\nASSETS: ${missing.length ? `Missing references — ${missing.join("; ")}` : "All listed references found"}`;
    const confirmed = await CustomModal.confirm(
      `Rig preview: ${item.name || `${bank}-${slotNumber}`}`,
      preview,
      { confirmLabel: "RECALL RIG", cancelLabel: "CANCEL" },
    );
    if (!confirmed) return false;
    this.recallSlot(bank, slotNumber);
    return true;
  }

  selectBank(bank) {
    if (!bank || !["A", "B", "C", "D"].includes(bank)) return;
    this.currentBank = bank;
    try {
      localStorage.setItem("soundgig_current_reg_bank", bank);
    } catch (e) {}

    this.syncUi();

    if (audioCore && typeof audioCore._diagToast === "function") {
      audioCore._diagToast(`Bank ${bank} Selected`);
    }
  }

  syncUi() {
    try {
      const gigHud = getComponent("gigHud");
      if (gigHud && typeof gigHud.syncRegistrationUi === "function") {
        gigHud.syncRegistrationUi();
        return;
      }
      const bankBtns = document.querySelectorAll(".rig-bank-pill");
      bankBtns.forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-bank") === this.currentBank);
      });
      const currentBankSlots = this.banks[this.currentBank] || [];
      const slotBtns = document.querySelectorAll(".rig-slot-pill");
      slotBtns.forEach((sBtn) => {
        const num = parseInt(sBtn.getAttribute("data-slot"), 10);
        const slotData = currentBankSlots[num - 1];
        const slotTitle = slotData?.name || `Rig ${this.currentBank}-${num}`;
        sBtn.title = `Rig ${this.currentBank}-${num}: ${slotTitle} (Press F${num}, Shift+F${num} to Store)`;
        const isSlotActive = this.activeBank === this.currentBank && this.activeSlot === num;
        sBtn.classList.toggle("active", isSlotActive);
      });
      const saveBtn = document.getElementById("hud-rig-save-btn");
      if (saveBtn) {
        saveBtn.title = `Store Current Sound & FX to Active Slot (Shift+F${this.currentSlot || 1})`;
      }
    } catch (e) {}
  }

  bindKeyboardShortcuts() {
    window.addEventListener("keydown", e => {
      // Only handle if not typing in an input
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;

      // 1. Function Keys F9..F12 switch Banks A, B, C, D
      const fBankMap = { F9: "A", F10: "B", F11: "C", F12: "D" };
      const matchedBank = fBankMap[e.code] || fBankMap[e.key?.toUpperCase()];
      if (matchedBank) {
        e.preventDefault();
        this.selectBank(matchedBank);
        return;
      }

      // 2. Function Keys F1..F8 map to Rig Slots 1 through 8
      let slotNum = null;
      const fKeyMatch = (e.code || "").match(/^F([1-8])$/);
      if (fKeyMatch) {
        slotNum = parseInt(fKeyMatch[1]);
      } else if (e.key && e.key.match(/^F([1-8])$/i)) {
        slotNum = parseInt(e.key.replace(/^F/i, ""));
      }

      if (slotNum !== null) {
        // Shift + F1..F8 OR Alt + F1..F8 saves current rig to slot instantly
        if (e.shiftKey || e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          if (isStageLocked()) {
            announceStatus("Stage Lock active — unlock to store rig");
            return;
          }
          const saved = this.saveCurrentToSlot(this.currentBank, slotNum);
          if (this.onRecallCallback) {
            this.onRecallCallback({ bank: this.currentBank, slot: slotNum, preset: saved });
          }
          return;
        }

        // Plain F1..F8 recalls slot in current bank
        if (!e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          this.recallSlot(this.currentBank, slotNum);
        }
      }
    });
  }

  exportSetlist() {
    if (!licenseManager.requirePro("Exporting Stage Rigs & Setlist")) return;
    const payload = buildRigBackupPayload(this.banks);
    const dataStr =
      "data:text/json;charset=utf-8," +
      encodeURIComponent(JSON.stringify(payload, null, 2));
    const dlAnchor = document.createElement("a");
    dlAnchor.setAttribute("href", dataStr);
    dlAnchor.setAttribute(
      "download",
      `SoundGig_RigBackup_${new Date().toISOString().slice(0, 10)}.mkgig`,
    );
    dlAnchor.click();
  }

  importSetlist(jsonString) {
    if (!licenseManager.requirePro("Importing Stage Rigs & Setlist")) return false;
    try {
      const result = parseRigBackupPayload(jsonString, isValidBanksShape);
      if (!result.ok) {
        console.error("Invalid setlist format:", result.error);
        return false;
      }
      this.banks = result.banks;
      this.saveBanks();
      if (result.version === 2) {
        applyRigBackupExtras(result.extras);
      }
      return true;
    } catch (e) {
      console.error("Invalid setlist format:", e);
    }
    return false;
  }
}

export const registrationManager = new RegistrationManager();

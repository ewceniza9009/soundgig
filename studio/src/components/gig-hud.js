/**
 * SoundGig Studio - Live Gig HUD & Stage Performance Dashboard
 * Floating lightweight latency analysis popover (anchored, non-blocking),
 * GIG mode, sound & layer selectors, Rig snapshots, WAV recorder, and workspace tabs.
 */

import { synthEngine } from "../audio/synth-engine.js";
import {
  multiLayerEngine,
  HD_SOUNDBANKS,
  COMBI_PRESETS,
  isPadSound,
} from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { applyCustomPatchFx } from "../audio/fx-rack-snapshot.js";
import { saveAutoGigBackupBeforeRiskyChange } from "../storage/auto-gig-backup.js";
import { mediaPlayer } from "../audio/media-player-engine.js";
import { sampleCache } from "../audio/sample-cache.js";
import { licenseManager } from "../security/license-manager.js";
import { masterRecorder } from "../audio/master-recorder.js";
import { arpeggiator } from "../audio/arpeggiator.js";
import {
  readSpeakerReliefMode,
  resolveSpeakerReliefActive,
  writeSpeakerReliefMode,
} from "../audio/speaker-relief-mode.js";
import { registrationManager } from "./registration-manager.js";
import {
  getTritonProgramById,
  resolveTritonProgram,
} from "../triton/combi-timbres.js";
import { midiManager } from "../midi/midi-manager.js";
import { midiOutManager } from "../midi/midi-out.js";
import {
  APP_VERSION,
  BUILD_DATE,
  BUILD_NUMBER,
  getFullVersionString,
} from "../version.js";
import { getComponent } from "./component-registry.js";
import { escapeHtml, escapeAttr } from "../utils/escape-html.js";
import { describeOutputMode } from "../utils/audio-output-mode.js";
import { describeBridgeError } from "../utils/bridge-error-message.js";
import {
  SOUNDBANK_HINT_STORAGE_KEY,
  SOUNDBANK_HINT_TEXT,
  shouldPromptSoundbankDownload,
} from "../utils/soundbank-prompt.js";
import {
  animateDrawerIn,
  animateDrawerOut,
  animateGridDirectionalSweep,
  animateGridRipple,
  animateInputShake,
  animateStageDeckEnter,
  animateTextCrossfade,
} from "../utils/motion.js";
import {
  getPatchTone,
  getPatchToneIcon,
  highlightMatchHtml,
  shouldAutoFocusSearchInput,
} from "../utils/search-ui.js";
import { latencyMeter, runLoopbackBench } from "../audio/latency-meter.js";
import { LoggerUI } from "./logger-ui.js";
import { CustomModal } from "./custom-modal.js";
import { PerformanceHealthModal } from "./performance-health-modal.js";
import { recordSessionEvent } from "../storage/session-timeline.js";
import { getGlobalHistoryStatus, stepGlobalHistory } from "../storage/global-history.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { getDeviceConfig } from "../audio/device-capabilities.js";
import { nativeAudioCockpit } from "./native-audio-cockpit.js";
import {
  setTextIfChanged,
  toggleClassIfChanged,
  announceStatus,
} from "../utils/keyboard-note-helper.js";
import { sgIcon, setSvgIconIfChanged } from "../utils/icons.js";
import { batterySaver } from "../utils/battery-saver.js";
import { ShortcutsModal } from "./shortcuts-modal.js";
import { SetlistDrawer } from "./setlist-drawer.js";
import { setlistStore } from "../storage/setlist-store.js";
import { patchStorage } from "../storage/patch-storage-manager.js";
import { splitPresetStore } from "../storage/split-preset-store.js";
import { notifyLiveFxEdit } from "../storage/fx-patch-memory-runtime.js";
import { tonicDroneEngine } from "../audio/tonic-drone-engine.js";
import {
  isStageLocked,
  isLiveGigSafety,
  loadPersistedLiveGigSafety,
  loadPersistedStageLock,
  setStageLocked,
  setLiveGigSafety,
} from "../utils/stage-lock.js";

import {
  getPerformancePresetGroups as getHudPerformancePresetGroups,
  getLayerSoundbanks as getHudLayerSoundbanks,
  getLayerSoundbankGroups as getHudLayerSoundbankGroups,
  LAYER_PICKER_TABS,
  getLayerPickerCatalog,
  getLayerSoundbankName,
  getHudLastPresetGroupIndex,
  setHudLastPresetGroupIndex,
} from "./hud/hud-preset-catalog.js";
export class GigHudUI {
  constructor(containerId, onOpenLicenseModal) {
    this.container = document.getElementById(containerId);
    this.onOpenLicenseModal = onOpenLicenseModal;
    this.bpm = 120;
    this.lastTapTimes = [];
    this._latencySmoothed = null;
    this.gigMode = localStorage.getItem("midikey_gig_mode") === "1";

    if (typeof window !== "undefined") {
      window.SOUNDGIG_VERSION = {
        version: APP_VERSION,
        build: BUILD_NUMBER,
        date: BUILD_DATE,
      };
      console.log(
        `%c[SoundGig Studio]%c ${getFullVersionString()}`,
        "color: #ff764d; font-weight: bold;",
        "color: #94a3b8;",
      );
    }

    this.sunlightMode = localStorage.getItem("soundgig_sunlight_mode") === "1";
    this._vuRunning = false;
    this.vuAnimationId = null;
    this._shellRendered = false;
    this._refs = {};
    this._lastState = {
      liveText: null,
      liveIcon: null,
      layerLabel: null,
      layerActive: null,
      layerPad: null,
      layerBankId: null,
      activeRigCode: null,
      activeRigName: null,
      memText: null,
      memState: null,
      latText: null,
      latWarm: null,
      latHot: null,
    };
    this._popoverState = null;
    this.shortcutsModal = new ShortcutsModal();
    this.setlistDrawer = new SetlistDrawer({
      getContext: () => ({
        title: this._lastState.liveText || "Live Song",
        bank: registrationManager.currentBank || "A",
        slot: registrationManager.currentSlot || 1,
        patchId: this.getActiveSoundId?.() || "",
        patchName: this.getActiveSoundName?.() || "",
        bpm: Number.isFinite(this.bpm) ? this.bpm : null,
        transpose: getComponent("virtualKeyboard")?.transposeSemitones || 0,
      }),
      getPatchGroups: () => this.getPerformancePresetGroups?.() || [],
      onApplyPatch: (patchId) => {
        if (patchId) this.applySelectedSound(patchId, { fromSetlist: true });
      },
      onRecall: (song) => {
        if (song?.bpm) {
          this.bpm = song.bpm;
          const bpmEl = document.getElementById("bpm-val");
          if (bpmEl) bpmEl.textContent = String(song.bpm);
          arpeggiator.setBpm?.(song.bpm);
        }
        if (song?.key) {
          tonicDroneEngine.syncToSongKey(song.key);
        }
        if (typeof song?.clickEnabled === "boolean" && rustBridge.enabled) {
          let cue = {
            splitMonoCue: false,
            clickEnabled: false,
            clickBpm: song.bpm || this.bpm || 120,
            clickGain: 0.5,
          };
          try {
            const saved = JSON.parse(localStorage.getItem("soundgig_cue_routing") || "null");
            if (saved && typeof saved === "object") cue = { ...cue, ...saved };
          } catch {}
          const nextCue = {
            ...cue,
            clickEnabled: song.clickEnabled,
            clickBpm: song.bpm || cue.clickBpm || this.bpm || 120,
          };
          try {
            localStorage.setItem("soundgig_cue_routing", JSON.stringify(nextCue));
          } catch {}
          rustBridge.setCueRouting(nextCue);
        }
        this.syncRegistrationUi?.();
        this.syncSoundDisplay();
        this.syncSetlistMiniTransport();
        this.syncModifierChips();
      },
    });
    this.healthModal = new PerformanceHealthModal({
      getContext: () => ({
        patchName: this.getActiveSoundName(),
        rig: `${registrationManager.currentBank}-${registrationManager.currentSlot}`,
      }),
    });
    const savedTools = localStorage.getItem("midikey_tools_expanded_v2");
    if (savedTools !== null) {
      this.toolsExpanded = savedTools === "1";
    } else {
      this.toolsExpanded = false;
    }
    this.rigActionsExpanded =
      localStorage.getItem("midikey_rig_actions_expanded_v1") === "1";

    // Restore last-selected preset group index (single canonical storage key)
    this.presetGroupIndex = getHudLastPresetGroupIndex();
    setHudLastPresetGroupIndex(this.presetGroupIndex);

    if (this.sunlightMode) {
      document.body.classList.add("stage-sunlight-mode");
    }

    this.render();
    this._cacheDomRefs();
    this.bindPillInteractions();
    this.bindRecorder();
    this.bindRegistration();
    this.syncToolsIndicator();

    // Bidirectional sync: keep HUD sound dropdown updated with whatever sound is loaded
    multiLayerEngine.addLayerChangeListener(() => {
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      this.updateMemoryLogger();
    });
    multiLayerEngine.addSplitChangeListener(() => {
      this.syncSoundDisplay();
      this.syncToolsIndicator();
    });

    // Sound-loading feedback (P1): a newly selected preset whose instruments
    // are still decoding shows an instant "loading" readout on the live badge
    // instead of silent lag; the end callback re-syncs to the current state.
    multiLayerEngine.onSoundLoadingCallback = (loading, presetName) => {
      const liveText = this._refs.liveText || document.getElementById("hud-live-text");
      const liveIcon = this._refs.liveIcon || document.getElementById("hud-live-icon");
      if (!liveText) return;
      if (loading) {
        const nextText = `⏳ Loading ${presetName || "preset"}…`;
        setTextIfChanged(liveText, this._lastState, "liveText", nextText);
        setSvgIconIfChanged(liveIcon, this._lastState, "liveIcon", "loader", 13);
      } else {
        this.syncSoundDisplay();
        this.updateMemoryLogger();
      }
    };

    if (!this.gigMode) {
      this.startVuMonitor();
    }
    this.startMemoryLogger();
  }

  _cacheDomRefs() {
    if (!this.container) return;
    const byId = (id) =>
      this.container.querySelector(`#${id}`) || document.getElementById(id);
    this._refs = {
      liveText: byId("hud-live-text"),
      liveIcon: byId("hud-live-icon"),
      perfSelect: byId("hud-perf-select"),
      layerBtn: byId("btn-toggle-layer"),
      layerSelect: byId("hud-layer-select"),
      memPill: byId("hud-mem-logger"),
      latencyPill: byId("hud-latency-pill"),
      latencyVal: byId("hud-latency-val"),
      midiPill: byId("hud-midi-pill"),
      toolsBtn: byId("btn-hud-toggle-tools"),
      toolsDrawer: byId("hud-tools-drawer"),
      toolsIcon: this.container.querySelector(".tools-btn-icon"),
      activeRigChip: byId("hud-active-rig-chip"),
      clockBtn: byId("btn-midi-clock"),
      sunBtn: byId("hud-sunlight-btn"),
      themeIcon: byId("hud-theme-icon"),
      themeLabel: byId("hud-theme-label"),
      volSlider: byId("hud-master-vol"),
      volReadout: byId("hud-master-vol-val"),
      rigBankBtns: Array.from(this.container.querySelectorAll(".rig-bank-pill")),
      rigSlotBtns: Array.from(this.container.querySelectorAll(".rig-slot-pill")),
      rigSaveBtn: byId("hud-rig-save-btn"),
    };
  }

  syncLiveGigSafety() {
    const enabled = isLiveGigSafety();
    const btn = document.getElementById("hud-live-safety-btn");
    const label = document.getElementById("hud-live-safety-label");
    btn?.classList.toggle("active", enabled);
    btn?.setAttribute("aria-pressed", enabled ? "true" : "false");
    if (label) label.textContent = enabled ? "LOCKED" : "SAFE";
  }

  syncStageLockButton() {
    const btn = document.getElementById("hud-stage-lock-btn");
    const active = isStageLocked();
    btn?.classList.toggle("active", active);
    btn?.setAttribute("aria-pressed", active ? "true" : "false");
    const label = btn?.querySelector("#hud-stage-lock-label");
    if (label) label.textContent = active ? "ON" : "LOCK";
  }

  refresh() {
    // PF-1: Render static HUD shell once; subsequent refreshes patch cached DOM nodes in place.
    if (this._shellRendered && this.container?.firstElementChild) {
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      this.syncSetlistMiniTransport();
      this.syncModifierChips();
      this.syncToolsLicensePill();
      this.updateMemoryLogger();
      return;
    }
    this.render();
    this._cacheDomRefs();
    this.bindPillInteractions();
    this.bindRecorder();
    this.bindRegistration();
    // Initial render created the DOM, so restart the VU loop to capture nodes.
    this.stopVuMonitor();
    if (!this.gigMode) {
      this.startVuMonitor();
    }
  }

  getPerformancePresetGroups() {
    return getHudPerformancePresetGroups();
  }

  getActiveSoundId() {
    if (multiLayerEngine.isSplitMode) {
      const activeSplit = splitPresetStore.getActivePreset();
      if (activeSplit?.kind === "user") {
        return `split_user:${activeSplit.preset.id}`;
      }
      if (activeSplit?.kind === "factory") {
        return `split:${activeSplit.preset.id}`;
      }
      return "split:custom";
    }
    if (
      multiLayerEngine.isTritonVaMode &&
      multiLayerEngine.activeTritonVaProg
    ) {
      return `va:${multiLayerEngine.activeTritonVaProg.id}`;
    }
    if (
      multiLayerEngine.isDualLayerActive &&
      multiLayerEngine.layers[1]?.enabled
    ) {
      const id0 =
        multiLayerEngine.activeSingleInst ||
        multiLayerEngine.layers[0]?.inst ||
        "acoustic_grand_piano";
      const id1 = multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
      return `dual:${id0}+${id1}`;
    }
    if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
      const cid = multiLayerEngine.activeCombi.id;
      return COMBI_PRESETS[cid] ? `combi:${cid}` : `custom:${cid}`;
    }
    if (multiLayerEngine.isCombiMode && !multiLayerEngine.activeCombi) {
      const enabledLayers = (multiLayerEngine.layers || []).filter(
        (l) => l && l.enabled && l.inst,
      );
      if (enabledLayers.length > 1) {
        return "custom:unsaved_stack";
      }
      if (enabledLayers.length === 1) {
        const tritonProg = getComponent("tritonConsole")?.activeProg;
        if (
          tritonProg?.id &&
          enabledLayers[0].inst === multiLayerEngine.activeSingleInst
        ) {
          return `triton:${tritonProg.id}`;
        }
        return `inst:${enabledLayers[0].inst}`;
      }
    }
    const tritonProg = getComponent("tritonConsole")?.activeProg;
    if (tritonProg?.id && !multiLayerEngine.isCombiMode) {
      return `triton:${tritonProg.id}`;
    }
    const id =
      multiLayerEngine.activeSingleInst ||
      synthEngine.activePatch?.id ||
      "acoustic_grand_piano";
    return `inst:${id}`;
  }

  getActiveSoundName() {
    if (multiLayerEngine.isSplitMode) {
      const activeSplit = splitPresetStore.getActivePreset();
      if (activeSplit?.preset?.name) {
        return `Split: ${activeSplit.preset.name}`;
      }
      const lower = multiLayerEngine.splitZones?.lower?.name || "Bass";
      const upper = multiLayerEngine.splitZones?.upper?.name || "Upper";
      return `Split: ${lower} / ${upper}`;
    }
    if (
      multiLayerEngine.isTritonVaMode &&
      multiLayerEngine.activeTritonVaProg
    ) {
      return multiLayerEngine.activeTritonVaProg.name;
    }
    if (
      multiLayerEngine.isDualLayerActive &&
      multiLayerEngine.layers[1]?.enabled
    ) {
      const id0 =
        multiLayerEngine.activeSingleInst ||
        multiLayerEngine.layers[0]?.inst ||
        "acoustic_grand_piano";
      const id1 = multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
      const name0 =
        HD_SOUNDBANKS[id0]?.name ||
        multiLayerEngine.layers[0]?.name ||
        getLayerSoundbankName(id0);
      const name1 =
        HD_SOUNDBANKS[id1]?.name ||
        multiLayerEngine.layers[1]?.name ||
        getLayerSoundbankName(id1);
      return `${name0} + ${name1}`;
    }
    if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
      return multiLayerEngine.activeCombi.name;
    }
    if (multiLayerEngine.isCombiMode && !multiLayerEngine.activeCombi) {
      const enabledLayers = (multiLayerEngine.layers || []).filter(
        (l) => l && l.enabled && l.inst,
      );
      const label = (l) =>
        l.name || HD_SOUNDBANKS[l.inst]?.name || getLayerSoundbankName(l.inst);
      if (enabledLayers.length > 1) {
        const extra =
          enabledLayers.length > 2 ? ` +${enabledLayers.length - 2}` : "";
        return `${label(enabledLayers[0])} + ${label(enabledLayers[1])}${extra}`;
      }
      if (enabledLayers.length === 1) {
        const tritonProg = getComponent("tritonConsole")?.activeProg;
        if (
          tritonProg?.name &&
          enabledLayers[0].inst === multiLayerEngine.activeSingleInst
        ) {
          return tritonProg.name;
        }
        return label(enabledLayers[0]);
      }
    }
    const tritonProg = getComponent("tritonConsole")?.activeProg;
    if (tritonProg?.name && !multiLayerEngine.isCombiMode) {
      return tritonProg.name;
    }
    const id =
      multiLayerEngine.activeSingleInst ||
      synthEngine.activePatch?.id ||
      "acoustic_grand_piano";
    return HD_SOUNDBANKS[id]?.name || getLayerSoundbankName(id);
  }

  getSoundIcon() {
    if (multiLayerEngine.isSplitMode) return "split";
    if (
      multiLayerEngine.isDualLayerActive &&
      multiLayerEngine.layers[1]?.enabled
    ) {
      return "layers";
    }
    if (
      multiLayerEngine.activeTritonVaProg?.id === "A045" ||
      multiLayerEngine.activeCombi?.id === "talkbox_funk_master"
    )
      return "mic";
    if (multiLayerEngine.isTritonVaMode) return "synth";
    if (multiLayerEngine.isCombiMode) return "layers";
    const inst = (multiLayerEngine.activeSingleInst || "").toLowerCase();
    if (inst.includes("choir") || inst.includes("ooh_ahh")) return "mic";
    if (inst.includes("drum") || inst.includes("808")) return "drum";
    return "piano";
  }

  getLayerSoundbanks() {
    return getHudLayerSoundbanks();
  }

  isPadSound(instKey) {
    return isPadSound(instKey);
  }

  getLayerSoundbankGroups() {
    return getHudLayerSoundbankGroups();
  }

  getActiveRigDisplay() {
    const bank =
      registrationManager.activeBank || registrationManager.currentBank || "A";
    const slot =
      registrationManager.activeSlot || registrationManager.currentSlot || 1;
    const name =
      registrationManager.banks[bank]?.[slot - 1]?.name ||
      `Rig ${bank}-${slot}`;
    return { bank, slot, name };
  }

  syncToolsLicensePill() {
    const btn = document.getElementById("hud-tools-license-btn");
    const label = document.getElementById("hud-tools-license-label");
    if (!btn || !label) return;
    const access = licenseManager.getAccessStatus();
    label.textContent = access.badgeText;
    btn.className = `hud-tools-license-pill ${access.badgeClass}`;
  }

  render() {
    if (!this.container) return;

    const access = licenseManager.getAccessStatus();
    const presetGroups = this.getPerformancePresetGroups();
    const activeSoundId = this.getActiveSoundId();
    const activeSoundName = this.getActiveSoundName();
    const soundIcon = this.getSoundIcon();

    const isLayerActive =
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false);
    const activeLayerBank =
      multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
    const activeLayerName = getLayerSoundbankName(activeLayerBank);
    const isLayerPad = this.isPadSound(activeLayerBank);
    const layerBtnLabel = isLayerActive
      ? isLayerPad
        ? "PAD ON"
        : "LAYER ON"
      : isLayerPad
        ? "PAD"
        : "LAYER";

    const curBank = registrationManager.currentBank || "A";
    const curSlot = registrationManager.currentSlot || 1;
    const activeRig = this.getActiveRigDisplay();
    const activeRigDescription =
      `Active rig: Bank ${activeRig.bank}, slot ${activeRig.slot}: ${activeRig.name}`;
    const currentBankSlots = registrationManager.banks[curBank] || [];
    const curTheme = multiLayerEngine.settings?.theme;
    void curTheme;
    const shortcutsHelpButton = getDeviceConfig().isAndroid
      ? ""
      : '<button class="ws-tab-btn shortcuts-help-btn" id="btn-hud-shortcuts" aria-label="Keyboard Shortcuts" aria-haspopup="dialog" title="Keyboard Shortcuts (?)">?</button>';

    this.container.innerHTML = `
      <div class="gig-hud-wrapper">
        <!-- 1. PRIMARY TOP BAR (Balanced 3-column workstation cockpit) -->
        <header class="gig-hud-bar" role="banner" aria-label="SoundGig Performance HUD">
          <!-- LEFT: Brand & Live Performance Readout + Stacks Selector -->
          <div class="hud-section hud-left-group">
            <div class="brand-logo">
              <span class="brand-mark" aria-hidden="true">
                <img src="./soundgig-logo.png" width="22" height="22" alt="" style="width:22px;height:22px;border-radius:6px;object-fit:contain;display:block;overflow:hidden;" />
              </span>
              <span class="brand-lockup">
                <span class="brand-logo-main"><span class="logo-accent">SOUNDGIG</span><span class="brand-sub">PRO</span></span>
                <span class="brand-credit-note">by EWC</span>
              </span>
            </div>

            <!-- Integrated Master Sound Cockpit (Touch-friendly searchable sheet trigger) -->
            <div class="hud-sound-cockpit" id="hud-sound-cockpit" role="button" tabindex="0" aria-haspopup="dialog" aria-label="Choose Active Sound or Performance Preset" title="Tap to search Signature Combis, Keyboard Splits & Solo Rigs">
              <span class="sound-cockpit-icon" id="hud-live-icon" aria-hidden="true">${sgIcon(soundIcon, 13)}</span>
              <span class="sound-cockpit-text" id="hud-live-text">${escapeHtml(activeSoundName)}</span>
              <select class="hud-perf-select" id="hud-perf-select" data-native-select="1" aria-label="Active Sound and Performance Preset" title="Switch Signature Combis, Keyboard Splits & Solo Rigs">
                ${presetGroups
                  .map(
                    (grp) => `
                  <optgroup label="${escapeAttr(grp.label)}">
                    ${grp.items
                      .map(
                        (s) => `
                      <option value="${escapeAttr(s.id)}" ${s.id === activeSoundId ? "selected" : ""}>
                        ${escapeHtml(s.name)}
                      </option>
                    `,
                      )
                      .join("")}
                  </optgroup>
                `,
                  )
                  .join("")}
              </select>
              <span class="sound-cockpit-chevron" aria-hidden="true">${sgIcon("chevronDown", 11)}</span>
            </div>
            <button type="button" class="hud-active-rig-chip ${this.toolsExpanded ? "is-drawer-open" : ""}" id="hud-active-rig-chip" aria-label="${escapeAttr(`${activeRigDescription}. Open Stage Tools`)}" title="${escapeAttr(`${activeRigDescription}. Click to open Stage Tools`)}">
              <span class="hud-active-rig-code">RIG ${escapeHtml(activeRig.bank)}-${escapeHtml(activeRig.slot)}</span>
              <span class="hud-active-rig-name">${escapeHtml(activeRig.name)}</span>
              <span id="hud-patch-loading-badge" aria-hidden="true"></span>
            </button>
            <div class="hud-modifier-chips" id="hud-modifier-chips" aria-label="Active Stage Modifiers">
              <span class="hud-mod-chip hud-mod-transpose" id="hud-mod-transpose" role="status" hidden></span>
              <button type="button" class="hud-mod-chip hud-mod-fx-dirty" id="hud-mod-fx-dirty" aria-label="FX has unsaved edits. Open FX Rack" title="FX has unsaved edits — click to open FX Rack" hidden>FX*</button>
            </div>
          </div>
          <!-- CENTER: Workspace Navigation Engine (Fills the center void) -->
          <div class="hud-section hud-center-group">
            <nav class="ws-tabs-bar" id="hud-workspace-tabs" aria-label="Workspace Views">
              <select class="ws-tabs-dropdown" id="hud-ws-tabs-select" aria-label="Switch Workspace View" title="Switch Workspace View">
                <option value="triton">MAIN</option>
                <option value="combi">STAGE</option>
                <option value="split">SPLIT</option>
                <option value="fx">FX RACK</option>
                <option value="chords">CHORDS</option>
                <option value="grooves">GROOVES</option>
                <option value="demo">DEMO</option>
                <option value="player">PLAYER</option>
              </select>
              <div class="ws-tabs-buttons" role="tablist" aria-label="Workspace Tabs">
                <button class="ws-tab-btn active" data-view="triton" role="tab" aria-selected="true" title="Main Workstation Console">${sgIcon("synth", 13)}<span class="ws-tab-label">MAIN</span></button>
                <button class="ws-tab-btn" data-view="combi" role="tab" aria-selected="false" title="SoundGig Stage Console &amp; 4-Timbre Mixer">${sgIcon("layers", 13)}<span class="ws-tab-label">STAGE</span></button>
                <button class="ws-tab-btn" data-view="split" role="tab" aria-selected="false" title="Split Keyboard Console">${sgIcon("split", 13)}<span class="ws-tab-label">SPLIT</span></button>
                <button class="ws-tab-btn" data-view="fx" role="tab" aria-selected="false" title="Master FX Rack">${sgIcon("sliders", 13)}<span class="ws-tab-label">FX</span></button>
                <button class="ws-tab-btn" data-view="chords" role="tab" aria-selected="false" title="Chord Harmony Pads">${sgIcon("music", 13)}<span class="ws-tab-label">CHORDS</span></button>
                <button class="ws-tab-btn" data-view="grooves" role="tab" aria-selected="false" title="Backing Grooves">${sgIcon("drum", 13)}<span class="ws-tab-label">GROOVES</span></button>
                <button class="ws-tab-btn" data-view="demo" role="tab" aria-selected="false" title="30s Interactive Song Clips">${sgIcon("play", 13)}<span class="ws-tab-label">DEMO</span></button>
                <button class="ws-tab-btn" data-view="player" role="tab" aria-selected="false" title="Media Player">${sgIcon("headphones", 13)}<span class="ws-tab-label">PLAYER</span></button>
              </div>
            </nav>
          </div>

          <!-- RIGHT: Master Volume, Keys, Tools Drawer Toggle, Shortcuts & Fullscreen -->
          <div class="hud-section hud-right-group">
            <!-- Master Volume Console (Proper studio fader + readout) -->
            <div class="hud-volume-unit" data-midi-param="master_vol" title="Master Volume (Tap icon or % for wide slider · Right-click to MIDI Learn)">
              <span class="hud-vol-icon" id="hud-vol-pop-trigger" role="button" tabindex="0" aria-haspopup="dialog" aria-expanded="false" aria-label="Open wide Master Volume slider" title="Tap for wide Master Volume slider">${sgIcon("volume", 13)}</span>
              <input type="range" id="hud-master-vol" min="0" max="100" value="${multiLayerEngine.settings?.masterVolumePct ?? 80}" class="hud-vol-slider" aria-label="Master Volume" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${multiLayerEngine.settings?.masterVolumePct ?? 80}" />
              <span class="hud-vol-readout" id="hud-master-vol-val" role="button" tabindex="0" aria-haspopup="dialog" aria-expanded="false" title="Tap for wide Master Volume slider">${multiLayerEngine.settings?.masterVolumePct ?? 80}%</span>
            </div>

            <div class="hud-quick-actions">
              <button type="button" class="hud-btn panic-btn hud-panic-fallback" id="hud-panic-btn" aria-label="Panic: Silence All Notes" title="Silence All Notes (ESC)">PANIC</button>
              <button class="hud-tools-toggle hud-perform-toggle" id="btn-hud-perform-mode" aria-label="Toggle Perform Stage Mode" aria-pressed="false" title="1-Tap Perform Stage Mode (Big Readout + 4 Live Stage Macros)">
                <span aria-hidden="true">${sgIcon("spark", 12)}</span>
                <span class="tools-btn-label">STAGE</span>
              </button>
              <button class="ws-tab-btn keys-toggle-btn active" id="btn-hud-toggle-keys" aria-label="Toggle Piano Keyboard" aria-pressed="true" title="Toggle Piano Keyboard (F4)">${sgIcon("piano", 12)} <span>KEYS</span></button>
              <button class="hud-tools-toggle ${this.toolsExpanded ? "active" : ""}" id="btn-hud-toggle-tools" aria-label="Toggle Stage Tools Drawer" aria-expanded="${this.toolsExpanded ? "true" : "false"}" aria-controls="hud-tools-drawer" aria-pressed="${this.toolsExpanded ? "true" : "false"}" title="Toggle Rig Snapshots, Sound Layers, Arp & Transport">
                <span class="tools-btn-icon" aria-hidden="true">${sgIcon(this.toolsExpanded ? "chevronUp" : "sliders", 12)}</span>
                <span class="tools-btn-label">${this.toolsExpanded ? "LESS" : "MORE"}</span>
                ${isLayerActive || arpeggiator.enabled || multiLayerEngine.isPadDuckingEnabled ? `<span class="tools-active-dot" aria-hidden="true"></span>` : ""}
              </button>

            </div>
          </div>
        </header>

        <div class="hud-bridge-error-toast" id="hud-bridge-error-toast" role="status" aria-live="polite" hidden>
          <span class="hud-bridge-error-text" id="hud-bridge-error-text"></span>
          <button type="button" class="hud-bridge-error-dismiss" id="hud-bridge-error-dismiss" aria-label="Dismiss error message">&times;</button>
        </div>

        <!-- 2. COLLAPSIBLE SECONDARY STAGE TOOLS SHELF -->
        <div class="hud-tools-drawer ${this.toolsExpanded ? "expanded" : "collapsed"}" id="hud-tools-drawer" role="region" aria-label="Stage Tools Shelf">
          <div class="tools-drawer-inner">
            <!-- Bay 1: Live Stage Rig Quick Bar -->
            <div class="hud-drawer-bay rig-bay">
              <div class="hud-rig-widget" role="group" aria-label="Live Stage Rig Snapshots" title="Live Stage Rig Snapshot (Press F1-F8 to switch, Shift+F1-F8 or STORE to save)">
                <div class="rig-bank-pills" role="group" aria-label="Rig Banks">
                  <button class="rig-bank-pill ${curBank === "A" ? "active" : ""}" data-bank="A" aria-label="Rig Bank A" aria-pressed="${curBank === "A" ? "true" : "false"}" title="Bank A: Pop / Ballad Stage Set (F9)">A</button>
                  <button class="rig-bank-pill ${curBank === "B" ? "active" : ""}" data-bank="B" aria-label="Rig Bank B" aria-pressed="${curBank === "B" ? "true" : "false"}" title="Bank B: Studio & Groove Set (F10)">B</button>
                  <button class="rig-bank-pill ${curBank === "C" ? "active" : ""}" data-bank="C" aria-label="Rig Bank C" aria-pressed="${curBank === "C" ? "true" : "false"}" title="Bank C: Gospel & Worship Set (F11)">C</button>
                  <button class="rig-bank-pill ${curBank === "D" ? "active" : ""}" data-bank="D" aria-label="Rig Bank D" aria-pressed="${curBank === "D" ? "true" : "false"}" title="Bank D: Solo Leads & Sax Set (F12)">D</button>
                </div>
                <div class="rig-slot-pills" role="group" aria-label="Rig Slots">
                  ${[1, 2, 3, 4, 5, 6, 7, 8]
                    .map((num) => {
                      const slotData = currentBankSlots[num - 1];
                      const slotTitle =
                        slotData?.name || `Rig ${curBank}-${num}`;
                      const isSlotActive =
                        (registrationManager.activeBank || curBank) ===
                          curBank &&
                        (registrationManager.activeSlot || curSlot) === num;
                      return `
                          <button class="rig-slot-pill ${isSlotActive ? "active" : ""}" data-slot="${num}" aria-label="Rig Slot ${num}: ${escapeAttr(slotTitle)}" aria-pressed="${isSlotActive ? "true" : "false"}" title="Rig ${curBank}-${num}: ${escapeHtml(slotTitle)} (Press F${num}, Shift+F${num} to Store)">${num}</button>
                        `;
                    })
                    .join("")}
                </div>
                <button type="button" class="rig-actions-toggle" id="hud-rig-actions-toggle" aria-expanded="${this.rigActionsExpanded ? "true" : "false"}" aria-controls="hud-rig-actions-capsule" title="Show or hide preview, undo, redo, save, import, and export actions">
                  <span class="rig-actions-toggle-icon" aria-hidden="true">${sgIcon(this.rigActionsExpanded ? "chevronUp" : "plus", 11)}</span>
                  <span class="rig-actions-toggle-label">${this.rigActionsExpanded ? "LESS" : "ACTIONS"}</span>
                </button>
                <div class="rig-actions-capsule" id="hud-rig-actions-capsule" ${this.rigActionsExpanded ? "" : "hidden"}>
                  <button type="button" class="rig-save-btn rig-icon-action" id="hud-rig-preview-btn" aria-label="Preview selected rig changes" title="Preview sound, layers, split, FX, and missing references before recall">${sgIcon("eye", 13)}</button>
                  <button type="button" class="rig-save-btn rig-icon-action" id="hud-global-undo" aria-label="Global Undo" title="Global Undo: last gig change (Ctrl+Z)">${sgIcon("undo", 13)}</button>
                  <button type="button" class="rig-save-btn rig-icon-action" id="hud-global-redo" aria-label="Global Redo" title="Global Redo: last gig change (Ctrl+Y)">${sgIcon("redo", 13)}</button>
                  <button class="rig-save-btn" id="hud-rig-save-btn" aria-label="Store Current Rig to Active Slot" title="Store Current Sound & FX to Active Slot (Shift+F${curSlot})">${sgIcon("save", 12)}</button>
                  <button class="rig-save-btn" id="hud-setlist-export" aria-label="Export Full Rig Backup (.mkgig)" title="Export Full Rig Backup — Rigs, Splits, FX &amp; Setlist (.mkgig)">${sgIcon("download", 12)}</button>
                  <button class="rig-save-btn" id="hud-setlist-import-btn" aria-label="Import Full Rig Backup (.mkgig)" title="Import Full Rig Backup — Rigs, Splits, FX &amp; Setlist (.mkgig)">${sgIcon("upload", 12)}</button>
                </div>
                <!-- Stage Lock placed directly beside the Rig save/export/import actions it locks -->
                <button type="button" class="hud-stage-lock-btn" id="hud-stage-lock-btn" aria-label="Toggle Stage Lock Mode" aria-pressed="false" title="Stage Lock: freeze Rig save/import/export, Setlist edit/add/delete/reorder, and Patch/Split save/delete/clear during live gigs">
                  ${sgIcon("lock", 12)}
                  <span id="hud-stage-lock-label">LOCK</span>
                </button>
                <input type="file" id="hud-setlist-import" accept=".mkgig,application/json,.json" hidden />
              </div>
            </div>

            <!-- Bay 2: Sound Layer 2 & Pad Ducking -->
            <div class="hud-drawer-bay layer-bay">
              <div class="hud-layer-box">
                <button class="layer-toggle-btn ${isLayerActive ? "active" : ""} ${isLayerPad ? "is-pad" : ""}" id="btn-toggle-layer" aria-label="Toggle 2nd Sound Layer" aria-pressed="${isLayerActive ? "true" : "false"}" title="${isLayerPad ? "Toggle Background Ambient Pad Layer" : "Toggle 2nd Sound Layer"}">
                  ${layerBtnLabel}
                </button>
                <button type="button" class="hud-layer-select hud-layer-trigger ${isLayerActive ? "active" : ""}" id="hud-layer-select" data-value="${escapeAttr(activeLayerBank)}" aria-haspopup="dialog" aria-label="2nd Layer Instrument" title="${escapeAttr(`Choose 2nd Layer Instrument: ${activeLayerName}`)}">
                  <span class="hud-layer-trigger-label">${escapeHtml(activeLayerName)}</span>
                  <span class="hud-layer-trigger-caret" aria-hidden="true">${sgIcon("chevronDown", 10)}</span>
                </button>
              </div>

              <!-- Ambient Pad Sidechain Ducking Toggle -->
              <button class="duck-toggle-btn ${multiLayerEngine.isPadDuckingEnabled ? "active" : ""}" id="btn-toggle-duck" aria-label="Toggle Ambient Pad Sidechain Ducker" aria-pressed="${multiLayerEngine.isPadDuckingEnabled ? "true" : "false"}" title="Auto Ambient Pad Sidechain Ducker (Smoothly dips background pad/strings when piano strikes)">
                <span class="duck-led" aria-hidden="true"></span>
                DUCK
              </button>
            </div>

            <!-- Bay 3: Master Lossless WAV Recorder & Arpeggiator -->
            <div class="hud-drawer-bay transport-bay">
              <button class="hud-rec-btn" id="hud-master-rec-btn" aria-label="Record Master Bus to Lossless WAV" aria-pressed="false" title="Record Master Bus to Lossless WAV">
                <span class="rec-dot" aria-hidden="true"></span>
                <span class="rec-label" id="hud-rec-label">REC</span>
              </button>

              <div class="tempo-control-box">
                <button class="arp-btn ${arpeggiator.enabled ? "active" : ""}" id="btn-toggle-arp" aria-label="Toggle Arpeggiator" aria-pressed="${arpeggiator.enabled ? "true" : "false"}" title="Live Groove Arpeggiator (Rhythmic Chord Rolls)">
                  <span class="arp-led" aria-hidden="true"></span>
                  ARP
                </button>
                <button class="tempo-tap-btn" id="btn-tap-tempo" aria-label="Tap Tempo" title="Tap Tempo">TAP</button>
                <button type="button" class="bpm-edit-trigger" id="btn-bpm-edit" aria-haspopup="dialog" aria-expanded="false" aria-label="Edit Tempo BPM" title="Tap to adjust BPM">
                  <span class="bpm-counter" id="bpm-val">${this.bpm}</span>
                  <span class="bpm-label">BPM</span>
                </button>
              </div>
            </div>

            <div class="hud-drawer-bay hud-secondary-shortcuts" role="group" aria-label="Secondary performance controls">
              <button type="button" class="hud-tools-toggle" id="btn-hud-system-popover" aria-label="System Controls: Live Gig Safety, Health Dashboard, Stage Lock, License" aria-expanded="false" aria-controls="hud-system-popover" aria-haspopup="dialog" title="System Controls">
                <span class="tools-btn-icon" aria-hidden="true">${sgIcon("sliders", 12)}</span>
              </button>
              ${shortcutsHelpButton}
              <button class="ws-tab-btn fullscreen-btn" id="btn-toggle-fullscreen" aria-label="Toggle Fullscreen" aria-pressed="false" title="Toggle Fullscreen">${sgIcon("maximize", 12)}</button>
            </div>

            <!-- Bay 5: Live Setlist & Status Cluster -->
            <div class="hud-drawer-bay status-bay">
              <div class="hud-status-cluster">
                <div class="hud-setlist-stage-group">
                  <button class="hud-setlist-pill-btn" id="hud-setlist-drawer-btn" aria-label="Open Live Setlist and Song Notes" title="Open Live Setlist & Song Notes">
                    ${sgIcon("music", 12)}
                    <span>SETLIST</span>
                  </button>
                  <div class="hud-setlist-mini-nav" id="hud-setlist-mini-nav" role="group" aria-label="Setlist Song Stepper" hidden>
                    <span class="hud-setlist-sep" aria-hidden="true"></span>
                    <button type="button" class="hud-setlist-step-btn" id="hud-setlist-prev" aria-label="Previous Setlist Song" title="Previous Setlist Song">${sgIcon("chevronLeft", 12)}</button>
                    <span class="hud-setlist-now-chip" id="hud-setlist-now-chip" aria-live="polite"></span>
                    <button type="button" class="hud-setlist-step-btn" id="hud-setlist-next" aria-label="Next Setlist Song" title="Next Setlist Song">${sgIcon("chevronRight", 12)}</button>
                  </div>
                </div>
                <!-- Unified Audio / MIDI Cockpit Pill (single click target, preserves live telemetry IDs) -->
                <div class="hud-system-status hud-unified-cockpit-pill" id="hud-audio-midi-pill" role="button" tabindex="0" aria-label="Audio Output Latency and Hardware MIDI Cockpit" aria-haspopup="dialog" title="Tap to open Audio Output & Hardware MIDI settings">
                  <span class="midi-status-pill" id="hud-midi-pill">
                    <span class="midi-indicator" aria-hidden="true"></span>
                    <span>MIDI</span>
                  </span>
                  <span class="unified-pill-sep" aria-hidden="true"></span>
                  <span class="latency-hud-pill" id="hud-latency-pill">
                    <span id="hud-latency-val">--</span>
                  </span>
                </div>

                <!-- Permanent License / System Controls pill (shown on all Android devices & phone landscape when floating pill is hidden) -->
                <button type="button" class="hud-tools-license-pill ${escapeAttr(access.badgeClass || "")}" id="hud-tools-license-btn" aria-label="License Status, ECO Mode, Theme and RAM Logger" title="License Status, ECO Mode, Theme & RAM Logger">
                  <span class="pill-dot" aria-hidden="true"></span>
                  <span id="hud-tools-license-label">${escapeHtml(access.badgeText || "FREE")}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    this._shellRendered = true;

    // SYSTEM popover click handler - use direct click handler on button element
    const sysBtn = document.getElementById("btn-hud-system-popover");
    if (sysBtn && !this._systemPopoverBound) {
      this._systemPopoverBound = true;
      sysBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isOpen = Boolean(document.getElementById("hud-system-popover"));
        if (isOpen) {
          this._closeSystemPopover();
        } else {
          this._renderSystemPopover();
        }
      });
    }
  }

  bindRecorder() {
    const recBtn = document.getElementById("hud-master-rec-btn");
    const recLabel = document.getElementById("hud-rec-label");

    recBtn?.addEventListener("click", async () => {
      const wasRecording = recBtn.classList.contains("recording");
      if (!wasRecording && !licenseManager.hasProAccess("Master WAV Audio Recording")) {
        licenseManager.requirePro("Master WAV Audio Recording");
        return;
      }
      if (rustBridge.enabled) {
        const res = await rustBridge.toggleNativeRecorder();
        if (res === null || res === undefined) {
          this.showBridgeErrorToast(
            "sg_recorder_toggle",
            "Recorder command returned no response",
          );
          return;
        }
        const nowRec = !recBtn.classList.contains("recording") && !!res;
        recBtn.classList.toggle("recording", nowRec);
        recBtn.setAttribute("aria-pressed", nowRec ? "true" : "false");
        if (recLabel) recLabel.innerText = nowRec ? "● REC" : "REC";
        if (!nowRec && typeof res === "string") {
          const fname = res.split(/[/\\]/).pop() || res;
          announceStatus(`Saved recording: ${fname}`);
          if (
            typeof window !== "undefined" &&
            Boolean(window.__SOUNDGIG_ANDROID__)
          ) {
            rustBridge.shareRecording(res);
          }
        }
        announceStatus(
          nowRec ? "Master WAV recording started" : "Master WAV recording stopped",
        );
        this.syncToolsIndicator();
        return;
      }
      if (!masterRecorder.isRecording) {
        masterRecorder.start();
        recBtn.classList.add("recording");
        recBtn.setAttribute("aria-pressed", "true");
        announceStatus("Master WAV recording started");
      } else {
        masterRecorder.stopAndExport();
        recBtn.classList.remove("recording");
        recBtn.setAttribute("aria-pressed", "false");
        if (recLabel) recLabel.innerText = "REC";
        announceStatus("Master WAV recording stopped");
      }
    });

    masterRecorder.onStateChange = (state) => {
      if (state.isRecording) {
        if (recLabel) recLabel.innerText = state.formattedTime;
      } else {
        if (recLabel) recLabel.innerText = "REC";
      }
      this.syncToolsIndicator();
    };
  }

  bindRegistration() {
    const bankBtns = this.container.querySelectorAll(".rig-bank-pill");
    const slotBtns = this.container.querySelectorAll(".rig-slot-pill");
    const rigActionsToggle = this.container.querySelector(
      "#hud-rig-actions-toggle",
    );
    if (rigActionsToggle && rigActionsToggle.dataset.bound !== "true") {
      rigActionsToggle.dataset.bound = "true";
      rigActionsToggle.addEventListener("click", () => this.toggleRigActions());
    }
    const updateHistoryButtons = () => {
      const status = getGlobalHistoryStatus();
      const undo = document.getElementById("hud-global-undo");
      const redo = document.getElementById("hud-global-redo");
      if (undo) undo.disabled = !status.canUndo;
      if (redo) redo.disabled = !status.canRedo;
    };
    document.getElementById("hud-global-undo")?.addEventListener("click", () => {
      stepGlobalHistory("undo");
    });
    document.getElementById("hud-global-redo")?.addEventListener("click", () => {
      stepGlobalHistory("redo");
    });
    if (!this._historyListenerBound) {
      this._historyListenerBound = true;
      window.addEventListener("soundgig-global-history-change", updateHistoryButtons);
    }
    updateHistoryButtons();
    document.getElementById("hud-rig-preview-btn")?.addEventListener("click", () => {
      registrationManager.previewSlot(registrationManager.currentBank, registrationManager.currentSlot);
    });

    bankBtns.forEach((btn) => {
      let lastTap = 0;
      const handleBank = (e) => {
        if (e) {
          e.preventDefault();
          e.stopPropagation();
        }
        const now = performance.now();
        if (now - lastTap < 80) return;
        lastTap = now;

        const bank = btn.getAttribute("data-bank");
        registrationManager.selectBank(bank);
      };
      btn.addEventListener("pointerdown", handleBank);
      btn.addEventListener("click", handleBank);
    });

    slotBtns.forEach((btn) => {
      let lastTap = 0;
      const handleSlot = async (e) => {
        if (e && e.type === "pointerdown") {
          e.preventDefault();
        }
        const now = performance.now();
        if (now - lastTap < 80) return;
        lastTap = now;

        slotBtns.forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const slot = parseInt(btn.getAttribute("data-slot"), 10);
        registrationManager.recallSlot(registrationManager.currentBank, slot);
      };
      btn.addEventListener("pointerdown", handleSlot);
      btn.addEventListener("click", handleSlot);
    });

    document
      .getElementById("hud-rig-save-btn")
      ?.addEventListener("click", () => {
        if (isStageLocked()) {
          animateInputShake(document.getElementById("hud-stage-lock-btn"));
          announceStatus("Stage Lock active — unlock to store rig");
          return;
        }
        if (!licenseManager.hasProAccess("Storing Custom Stage Rigs")) {
          licenseManager.requirePro("Storing Custom Stage Rigs");
          return;
        }
        const saved = registrationManager.saveCurrentToSlot(
          registrationManager.currentBank,
          registrationManager.currentSlot,
        );
        if (registrationManager.onRecallCallback) {
          registrationManager.onRecallCallback({
            bank: registrationManager.currentBank,
            slot: registrationManager.currentSlot,
            preset: saved,
          });
        }
      });

    // Phase 2: Live Setlist & Song Notes slide-over drawer
    document
      .getElementById("hud-setlist-drawer-btn")
      ?.addEventListener("click", () => {
        if (!licenseManager.hasProAccess("Live Setlist & Song Notes")) {
          licenseManager.requirePro("Live Setlist & Song Notes");
          return;
        }
        this.setlistDrawer?.toggle();
      });

    // Stage Setlist Prev/Next stepper
    document
      .getElementById("hud-setlist-prev")
      ?.addEventListener("click", () => {
        this.stepSetlistSong(-1);
      });
    document
      .getElementById("hud-setlist-next")
      ?.addEventListener("click", () => {
        this.stepSetlistSong(1);
      });

    // FX unsaved-edits modifier chip opens FX Rack tab
    document
      .getElementById("hud-mod-fx-dirty")
      ?.addEventListener("click", () => {
        const fxTab = document.querySelector('.ws-tab-btn[data-view="fx"]');
        if (fxTab instanceof HTMLElement) fxTab.click();
      });

    // Keep modifier chips & mini setlist nav synced without polling
    if (!this._modifiersListenerBound) {
      this._modifiersListenerBound = true;
      window.addEventListener("soundgig-modifiers-changed", () => {
        this.syncModifierChips();
      });
    }
    // Surface native control-plane errors (sync/device/recorder) without blocking audio
    if (!this._bridgeErrorUnsub && typeof rustBridge.onError === "function") {
      this._bridgeErrorUnsub = rustBridge.onError(({ cmd, error }) => {
        this.showBridgeErrorToast(cmd, error);
      });
    }
    this._scheduleSoundbankHint();
    document
      .getElementById("hud-bridge-error-dismiss")
      ?.addEventListener("click", () => {
        const toast = document.getElementById("hud-bridge-error-toast");
        if (toast) toast.hidden = true;
      });
    this.syncSetlistMiniTransport();
    this.syncModifierChips();

    // P3.7: Export/Import full rig backup (.mkgig) — Pro-gated, validated via importSetlist
    document
      .getElementById("hud-setlist-export")
      ?.addEventListener("click", () => {
        if (isStageLocked()) {
          animateInputShake(document.getElementById("hud-stage-lock-btn"));
          announceStatus("Stage Lock active — unlock to export rig backup");
          return;
        }
        if (!licenseManager.hasProAccess("Exporting Stage Rigs & Setlist")) {
          licenseManager.requirePro("Exporting Stage Rigs & Setlist");
          return;
        }
        registrationManager.exportSetlist();
      });

    const importInput = document.getElementById("hud-setlist-import");
    document
      .getElementById("hud-setlist-import-btn")
      ?.addEventListener("click", () => {
        if (isStageLocked()) {
          animateInputShake(document.getElementById("hud-stage-lock-btn"));
          announceStatus("Stage Lock active — unlock to import rig backup");
          return;
        }
        if (!licenseManager.hasProAccess("Importing Stage Rigs & Setlist")) {
          licenseManager.requirePro("Importing Stage Rigs & Setlist");
          return;
        }
        importInput?.click();
      });
    importInput?.addEventListener("change", async (e) => {
      if (isStageLocked()) {
        e.target.value = "";
        return;
      }
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const ok = registrationManager.importSetlist(text);
      if (ok) {
        // Full refresh: render() alone leaves every pill/slot/recorder control
        // unbound (bindings live in refresh()).
        this.refresh();
        this.syncSoundDisplay();
      } else {
        await CustomModal.alert(
          "Import Rig Backup Failed",
          "Invalid .mkgig file — could not import rig backup.",
        );
      }
      e.target.value = "";
    });

    // P3.8: MIDI OUT bindings
    const midiOutSelect = document.getElementById("hud-midi-out-select");
    midiOutSelect?.addEventListener("change", (e) => {
      const selected = Array.from(e.target.selectedOptions).map((o) => o.value);
      midiManager.clearMidiOutputs();
      selected.forEach((id, i) => midiManager.selectMidiOutput(id, i > 0));
    });

    document.getElementById("btn-midi-clock")?.addEventListener("click", () => {
      if (midiOutManager.clockRunning) {
        midiOutManager.stopClock();
      } else {
        midiOutManager.startClock(this.bpm);
      }
      this.syncToolsIndicator();
    });

    registrationManager.onRecallCallback = ({ bank, slot }) => {
      bankBtns.forEach((b) => {
        const isActive = b.getAttribute("data-bank") === bank;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      slotBtns.forEach((b) => {
        const isActive = parseInt(b.getAttribute("data-slot")) === slot;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      this.syncSoundDisplay();
      announceStatus(`Rig ${bank}-${slot} recalled: ${this.getActiveSoundName()}`);
      // P3.8: Send Program Change on registration recall (Bank A=0..7, B=8..15, C=16..23, D=24..31)
      const bankLetters = ["A", "B", "C", "D"];
      const bankIdx = bankLetters.indexOf(bank);
      if (bankIdx >= 0) {
        const program = bankIdx * 8 + (slot - 1);
        try {
          midiOutManager.programChange(0, program);
        } catch (e) {}
      }

      const layerBtn = document.getElementById("btn-toggle-layer");
      const layerSelect = document.getElementById("hud-layer-select");
      const duckBtn = document.getElementById("btn-toggle-duck");
      const isLayerOn =
        multiLayerEngine.isDualLayerActive &&
        (multiLayerEngine.layers[1]?.enabled ?? false);
      const activeLayerBank =
        multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
      const isLayerPad = this.isPadSound(activeLayerBank);

      if (layerBtn) {
        layerBtn.classList.toggle("active", !!isLayerOn);
        layerBtn.classList.toggle("is-pad", !!isLayerOn && isLayerPad);
        layerBtn.setAttribute("aria-pressed", isLayerOn ? "true" : "false");
        layerBtn.innerText = isLayerOn
          ? isLayerPad
            ? "PAD ON"
            : "LAYER ON"
          : isLayerPad
            ? "PAD"
            : "LAYER";
      }
      if (layerSelect) {
        layerSelect.classList.toggle("active", !!isLayerOn);
      }
      if (duckBtn) {
        duckBtn.classList.toggle(
          "active",
          multiLayerEngine.isPadDuckingEnabled,
        );
        duckBtn.setAttribute(
          "aria-pressed",
          multiLayerEngine.isPadDuckingEnabled ? "true" : "false",
        );
      }
    };
  }

  _applySavedCustomPatch(customId) {
    if (!customId) return false;
    const browser = getComponent("multiLayerConsole")?.customPatchBrowser;
    const applyFound = (found) => {
      if (!found || !found.data) return false;
      if (browser && typeof browser.handleLoadPatch === "function") {
        browser.handleLoadPatch(found);
        return true;
      }
      if (found.data.layers) {
        multiLayerEngine.layers = JSON.parse(JSON.stringify(found.data.layers));
        while (multiLayerEngine.layers.length < 4) {
          const idx = multiLayerEngine.layers.length;
          multiLayerEngine.layers.push({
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
        multiLayerEngine.isCombiMode = true;
        multiLayerEngine.isDualLayerActive = false;
        multiLayerEngine.isSplitMode = false;
        multiLayerEngine.isTritonVaMode = false;
        multiLayerEngine.activeTritonVaProg = null;
        multiLayerEngine.isSynthMode = false;
        try { localStorage.setItem("soundgig_active_patch_id", found.id || customId); } catch (_e) {}
        const triton = getComponent("tritonConsole");
        if (triton) triton.activeProg = null;
        multiLayerEngine.activeCombi = {
          id: found.id || customId,
          name: found.name || "Custom Mix",
        };
        multiLayerEngine._resolveLayerVaProgs?.(multiLayerEngine.layers);
        if (multiLayerEngine.pcmEngine?.preloadInstrument) {
          multiLayerEngine.layers.forEach((layer) => {
            if (layer.inst && !layer.inst.startsWith("va:")) {
              const key = multiLayerEngine.resolveBankKey?.(layer.inst) || layer.inst;
              multiLayerEngine.pcmEngine.preloadInstrument(key)?.catch?.(() => {});
            }
          });
        }
        multiLayerEngine.syncLayerFx?.();
        multiLayerEngine.syncPinnedInstruments?.();
        multiLayerEngine.notifyLayerChange?.();
        multiLayerEngine.notifySplitChange?.();
      }
      if (audioCore.fxRack) {
        if (typeof audioCore.fxRack.beginProgramFxUpdate === "function") {
          audioCore.fxRack.beginProgramFxUpdate();
        }
        try {
          applyCustomPatchFx(audioCore.fxRack, found.data);
        } finally {
          if (typeof audioCore.fxRack.endProgramFxUpdate === "function") {
            audioCore.fxRack.endProgramFxUpdate();
          } else if (typeof audioCore.fxRack.onPresetChangeCallback === "function") {
            audioCore.fxRack.onPresetChangeCallback();
          }
        }
      }
      if (found.data.macros && multiLayerEngine.setMacros) {
        multiLayerEngine.setMacros(found.data.macros);
      }
      if (multiLayerEngine.setSnapshots) {
        const snaps = found.data.snapshots || [null, null, null, null, null, null, null, null];
        multiLayerEngine.setSnapshots(snaps, found.data.activeSnapshotIndex ?? null);
      }
      this.syncSoundDisplay();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      try { getComponent("fxRackUI")?.syncWithRack?.({ forceRecall: true }); } catch (_e) {}
      return true;
    };

    const cached = browser?.patches?.find?.((p) => p.id === customId);
    if (cached) return applyFound(cached);

    patchStorage
      .getAllPatches()
      .then((all) => {
        const match = Array.isArray(all) ? all.find((p) => p.id === customId) : null;
        if (match) applyFound(match);
      })
      .catch(() => {});
    return true;
  }

  applySelectedSound(selectedId, opts = {}) {
    if (!selectedId) return;
    announceStatus(`Patch selected: ${selectedId}`);
    saveAutoGigBackupBeforeRiskyChange();
    recordSessionEvent("patch", `Patch selected: ${selectedId}`, { selectedId });

    const clearStaleNonVa = () => {
      try { localStorage.removeItem("soundgig_active_patch_id"); } catch (_e) {}
      const triton = getComponent("tritonConsole");
      if (triton) triton.activeProg = null;
      return triton;
    };
    const syncFx = () => {
      try { getComponent("fxRackUI")?.syncWithRack?.({ forceRecall: true }); } catch (_e) {}
    };

    const COMBI_ID_ALIASES = {
      acid_jazz_groove: "acid_jazz_afterhours",
      blue_note_trio: "bebop_quartet",
    };

    if (selectedId.startsWith("custom:")) {
      const customId = selectedId.slice(7);
      this._applySavedCustomPatch(customId);
      this.syncSoundDisplay();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      syncFx();
      return;
    }

    if (selectedId.startsWith("dual:")) {
      const parts = selectedId.slice(5).split("+");
      const id0 = parts[0] || "acoustic_grand_piano";
      const id1 = parts[1] || "string_ensemble_1";
      const triton = clearStaleNonVa();
      multiLayerEngine.setSingleInstrument(id0);
      multiLayerEngine.setDualLayerInstrument(id1);
      multiLayerEngine.setDualLayerEnabled(true);
      this.syncSoundDisplay();
      triton?.syncLcdFromRigSelection?.();
      syncFx();
      return;
    }

    if (selectedId.startsWith("combi:")) {
      if (!licenseManager.hasProAccess("4-Timbre Layered Combi Presets")) {
        licenseManager.requirePro("4-Timbre Layered Combi Presets");
        this.syncSoundDisplay();
        return;
      }
      const rawCombiId = selectedId.slice(6);
      const combiId = COMBI_ID_ALIASES[rawCombiId] || rawCombiId;
      if (COMBI_PRESETS[combiId]) {
        const triton = clearStaleNonVa();
        multiLayerEngine.setCombiPreset(combiId);
        this.syncSoundDisplay();
        triton?.syncLcdFromRigSelection?.();
        syncFx();
      } else {
        this._applySavedCustomPatch(rawCombiId);
      }
      return;
    }

    if (selectedId.startsWith("split_user:")) {
      if (!licenseManager.hasProAccess("Split Keyboard Zones")) {
        licenseManager.requirePro("Split Keyboard Zones");
        this.syncSoundDisplay();
        return;
      }
      const preset = splitPresetStore.getById(selectedId.slice(11));
      if (preset) {
        const triton = clearStaleNonVa();
        splitPresetStore.applyToEngine(preset, multiLayerEngine, "user");
        this.syncSoundDisplay();
        triton?.syncLcdFromRigSelection?.();
        syncFx();
      }
      return;
    }

    if (selectedId.startsWith("split:")) {
      if (!licenseManager.hasProAccess("Split Keyboard Zones")) {
        licenseManager.requirePro("Split Keyboard Zones");
        this.syncSoundDisplay();
        return;
      }
      const splitType = selectedId.slice(6);
      const factory = splitPresetStore.getFactoryById(splitType);
      if (factory) {
        clearStaleNonVa();
        splitPresetStore.applyToEngine(factory, multiLayerEngine, "factory");
      }
      this.syncSoundDisplay();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      syncFx();
      return;
    }

    if (selectedId.startsWith("triton:")) {
      if (opts.fromSetlist && multiLayerEngine.isDualLayerActive) {
        multiLayerEngine.setDualLayerEnabled(false);
      }
      const progId = selectedId.slice(7);
      const triton = getComponent("tritonConsole");
      if (triton?.selectProgramById) {
        triton.selectProgramById(progId);
      }
      this.syncSoundDisplay();
      syncFx();
      return;
    }

    if (selectedId.startsWith("va:")) {
      if (opts.fromSetlist && multiLayerEngine.isDualLayerActive) {
        multiLayerEngine.setDualLayerEnabled(false);
      }
      const progId = selectedId.slice(3);
      const prog = getTritonProgramById(progId);
      if (prog) {
        multiLayerEngine.setTritonVaProgram(prog);
        getComponent("tritonConsole")?.selectProgramById?.(progId);
      }
      this.syncSoundDisplay();
      syncFx();
      return;
    }

    if (selectedId.startsWith("inst:")) {
      if (opts.fromSetlist && multiLayerEngine.isDualLayerActive) {
        multiLayerEngine.setDualLayerEnabled(false);
      }
      const instId = selectedId.slice(5);
      const triton = clearStaleNonVa();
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
      this.syncSoundDisplay();
      triton?.syncLcdFromRigSelection?.();
      syncFx();
      return;
    }

    // Direct fallback (raw combi id, no "combi:" prefix)
    const resolvedDirectCombi = COMBI_ID_ALIASES[selectedId] || selectedId;
    if (COMBI_PRESETS[resolvedDirectCombi]) {
      if (!licenseManager.hasProAccess("4-Timbre Layered Combi Presets")) {
        licenseManager.requirePro("4-Timbre Layered Combi Presets");
        this.syncSoundDisplay();
        return;
      }
      const triton = clearStaleNonVa();
      multiLayerEngine.setCombiPreset(resolvedDirectCombi);
      this.syncSoundDisplay();
      triton?.syncLcdFromRigSelection?.();
      syncFx();
      return;
    }
    const tritonProg = getTritonProgramById(selectedId);
    if (tritonProg) {
      if (opts.fromSetlist && multiLayerEngine.isDualLayerActive) {
        multiLayerEngine.setDualLayerEnabled(false);
      }
      const resolved = resolveTritonProgram(tritonProg);
      if (resolved && resolved.type === "pcm") {
        multiLayerEngine.setSingleInstrument(resolved.instKey);
      } else {
        multiLayerEngine.setTritonVaProgram(tritonProg);
      }
      getComponent("tritonConsole")?.selectProgramById?.(selectedId);
      this.syncSoundDisplay();
      syncFx();
      return;
    }
    if (opts.fromSetlist && multiLayerEngine.isDualLayerActive) {
      multiLayerEngine.setDualLayerEnabled(false);
    }
    const triton = clearStaleNonVa();
    multiLayerEngine.setSingleInstrument(selectedId);
    const hadSynthPatch = synthEngine.setPatch(selectedId);
    if (!hadSynthPatch && audioCore.fxRack) {
      if (typeof audioCore.fxRack.beginProgramFxUpdate === "function") {
        audioCore.fxRack.beginProgramFxUpdate();
        audioCore.fxRack.endProgramFxUpdate();
      } else {
        audioCore.fxRack.onPresetChangeCallback?.();
      }
    }
    this.syncSoundDisplay();
    triton?.syncLcdFromRigSelection?.();
    syncFx();
  }

  syncSoundDisplay() {
    // 1. Update Live Active Sound Badge via cached refs (diff-only, textContent avoids reflow)
    const liveText = this._refs.liveText || document.getElementById("hud-live-text");
    const liveIcon = this._refs.liveIcon || document.getElementById("hud-live-icon");
    const nextName = this.getActiveSoundName();
    const nextIcon = this.getSoundIcon();
    if (liveText && liveText.textContent !== nextName) {
      animateTextCrossfade(liveText, nextName);
      this._lastState.liveText = nextName;
    } else {
      setTextIfChanged(liveText, this._lastState, "liveText", nextName);
    }
    setSvgIconIfChanged(liveIcon, this._lastState, "liveIcon", nextIcon, 13);

    // 2. Sync Performance Stacks / Combi / Split select dropdown
    const perfSelect = this._refs.perfSelect || document.getElementById("hud-perf-select");
    if (perfSelect) {
      const activeId = this.getActiveSoundId();
      if (perfSelect.value !== activeId) {
        let found = false;
        for (let i = 0; i < perfSelect.options.length; i++) {
          if (perfSelect.options[i].value === activeId) {
            perfSelect.selectedIndex = i;
            found = true;
            break;
          }
        }
        if (!found) {
          let customOpt = perfSelect.querySelector(
            'option[data-dynamic-active="true"]',
          );
          if (!customOpt) {
            customOpt = document.createElement("option");
            customOpt.setAttribute("data-dynamic-active", "true");
            perfSelect.appendChild(customOpt);
          }
          customOpt.value = activeId;
          customOpt.textContent = nextName;
          customOpt.selected = true;
        } else {
          const customOpt = perfSelect.querySelector(
            'option[data-dynamic-active="true"]',
          );
          if (customOpt) customOpt.remove();
        }
      } else {
        const customOpt = perfSelect.querySelector(
          'option[data-dynamic-active="true"]',
        );
        if (
          customOpt &&
          customOpt.value === activeId &&
          customOpt.textContent !== nextName
        ) {
          customOpt.textContent = nextName;
        }
      }
    }

    // 3. Sync Layer 2 Toggle button & dropdown
    const layerBtn = this._refs.layerBtn || document.getElementById("btn-toggle-layer");
    const layerSelect = this._refs.layerSelect || document.getElementById("hud-layer-select");
    const isLayerActive =
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false);
    const activeLayerBank =
      multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
    const isLayerPad = this.isPadSound(activeLayerBank);

    if (layerBtn) {
      const nextLabel = isLayerActive
        ? isLayerPad
          ? "PAD ON"
          : "LAYER ON"
        : isLayerPad
          ? "PAD"
          : "LAYER";
      if (
        toggleClassIfChanged(
          layerBtn,
          this._lastState,
          "layerActive",
          "active",
          isLayerActive,
        )
      ) {
        layerBtn.setAttribute("aria-pressed", isLayerActive ? "true" : "false");
      }
      if (
        toggleClassIfChanged(
          layerBtn,
          this._lastState,
          "layerPad",
          "is-pad",
          isLayerPad,
        )
      ) {
        layerBtn.title = isLayerPad
          ? "Toggle Background Ambient Pad Layer"
          : "Toggle 2nd Sound Layer";
      }
      setTextIfChanged(layerBtn, this._lastState, "layerLabel", nextLabel);
    }
    if (layerSelect) {
      if (layerSelect.classList.contains("active") !== isLayerActive) {
        layerSelect.classList.toggle("active", isLayerActive);
      }
      if (this._lastState.layerBankId !== activeLayerBank) {
        this._lastState.layerBankId = activeLayerBank;
        const layerDisplayName = getLayerSoundbankName(activeLayerBank);
        if (layerSelect.dataset) {
          layerSelect.dataset.value = activeLayerBank;
        }
        const labelEl = layerSelect.querySelector?.(".hud-layer-trigger-label");
        if (labelEl) {
          labelEl.textContent = layerDisplayName;
        } else if ("value" in layerSelect) {
          layerSelect.value = activeLayerBank;
        }
        layerSelect.title = `Choose 2nd Layer Instrument: ${layerDisplayName}`;
      }
    }

    // 4. Refresh rig bank & slot pill states for current bank
    this.syncRegistrationUi();
    this._syncPerformStageDeck();
  }

  syncRegistrationUi() {
    const curBank = registrationManager.currentBank || "A";
    const bankSlots = registrationManager.banks[curBank] || [];
    const bankBtns =
      this._refs.rigBankBtns?.length
        ? this._refs.rigBankBtns
        : this.container.querySelectorAll(".rig-bank-pill");
    bankBtns.forEach((b) => {
      const active = b.getAttribute("data-bank") === curBank;
      if (b.classList.contains("active") !== active) {
        b.classList.toggle("active", active);
      }
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
    const slotBtns =
      this._refs.rigSlotBtns?.length
        ? this._refs.rigSlotBtns
        : this.container.querySelectorAll(".rig-slot-pill");
    slotBtns.forEach((btn) => {
      const slotNum = parseInt(btn.getAttribute("data-slot"), 10);
      const slotData = bankSlots[slotNum - 1];
      const slotTitle = slotData?.name || `Rig ${curBank}-${slotNum}`;
      const nextTitle = `Rig ${curBank}-${slotNum}: ${slotTitle} (Press F${slotNum}, Shift+F${slotNum} to Store)`;
      if (btn.title !== nextTitle) btn.title = nextTitle;
      const isSlotActive =
        registrationManager.activeBank === curBank &&
        registrationManager.activeSlot === slotNum;
      if (btn.classList.contains("active") !== isSlotActive) {
        btn.classList.toggle("active", isSlotActive);
      }
      btn.setAttribute("aria-pressed", isSlotActive ? "true" : "false");
    });
    const saveBtn = this._refs.rigSaveBtn || this.container.querySelector("#hud-rig-save-btn");
    if (saveBtn) {
      const nextSaveTitle = `Store Current Sound & FX to Active Slot (Shift+F${registrationManager.currentSlot || 1})`;
      if (saveBtn.title !== nextSaveTitle) saveBtn.title = nextSaveTitle;
    }
    this.syncActiveRigChip();
    this._syncPerformStageDeck();
  }

  syncActiveRigChip() {
    const chip =
      this._refs.activeRigChip ||
      this.container?.querySelector("#hud-active-rig-chip");
    if (!chip) return;

    const activeRig = this.getActiveRigDisplay();
    const activeRigDescription =
      `Active rig: Bank ${activeRig.bank}, slot ${activeRig.slot}: ${activeRig.name}`;
    const code = chip.querySelector(".hud-active-rig-code");
    const name = chip.querySelector(".hud-active-rig-name");
    setTextIfChanged(
      code,
      this._lastState,
      "activeRigCode",
      `RIG ${activeRig.bank}-${activeRig.slot}`,
    );
    if (name && name.textContent !== activeRig.name) {
      animateTextCrossfade(name, activeRig.name);
      this._lastState.activeRigName = activeRig.name;
    } else {
      setTextIfChanged(name, this._lastState, "activeRigName", activeRig.name);
    }

    const ariaLabel = `${activeRigDescription}. Open Stage Tools`;
    if (chip.getAttribute("aria-label") !== ariaLabel) {
      chip.setAttribute("aria-label", ariaLabel);
    }
    const title = `${activeRigDescription}. Click to open Stage Tools`;
    if (chip.title !== title) chip.title = title;
  }

  updateMemoryLogger() {
    if (rustBridge.enabled) {
      rustBridge.syncMemoryPill?.();
      rustBridge.wakeTelemetry?.();
      return;
    }
    if (typeof document !== "undefined" && document.hidden) return;
    const pillWrap = document.getElementById("hud-mem-logger");
    const pill = document.getElementById("license-mem-readout") || pillWrap;
    if (!pill || !pillWrap) return;
    if (this._lastMemPillEl !== pill) {
      this._lastMemPillEl = pill;
      this._lastState.memText = undefined;
      this._lastState.memState = undefined;
    }
    let usedMB = null;
    let budgetMB = null;
    try {
      const s = multiLayerEngine.pcmEngine?.getDecodedBufferStats?.();
      if (
        s &&
        Number.isFinite(s.bytes) &&
        Number.isFinite(s.budget) &&
        s.budget > 0
      ) {
        usedMB = Math.round(s.bytes / 1024 / 1024);
        budgetMB = Math.round(s.budget / 1024 / 1024);
      }
    } catch (e) {}
    if (usedMB === null) {
      setTextIfChanged(pill, this._lastState, "memText", "MEM --");
      if (this._lastState.memState !== "") {
        if (this._lastState.memState) pillWrap.classList.remove(this._lastState.memState);
        this._lastState.memState = "";
      }
      return;
    }
    const pct = (usedMB / budgetMB) * 100;
    const state = pct > 100 ? "error" : pct > 70 ? "warn" : "good";
    const nextText = `MEM ${usedMB}/${budgetMB}MB`;
    setTextIfChanged(pill, this._lastState, "memText", nextText);
    if (this._lastState.memState !== state) {
      if (this._lastState.memState) pillWrap.classList.remove(this._lastState.memState);
      pillWrap.classList.add(state);
      this._lastState.memState = state;
    }
  }

  startMemoryLogger() {
    if (rustBridge.enabled || this._memLoggerTimer) return;
    this.updateMemoryLogger();
    // Event-driven updates happen on layer/sound loads; keep only a low-frequency 10s fallback
    // (30s in Gig Battery Saver mode, skipped while hidden).
    let tickCount = 0;
    this._memLoggerTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      tickCount += 1;
      if (batterySaver.isEnabled() && tickCount % 3 !== 0) return;
      this.updateMemoryLogger();
    }, 10000);
  }

  toggleLoggerPanel() {
    let overlay = document.getElementById("logger-panel-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "logger-panel-overlay";
      overlay.className = "logger-panel-overlay";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Performance Logger");
      overlay.style.display = "none";
      const mount = document.createElement("div");
      mount.id = "logger-mount";
      mount.className = "logger-panel-mount";
      overlay.appendChild(mount);
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) this.toggleLoggerPanel();
      });
      document.body.appendChild(overlay);
      this._loggerUI = new LoggerUI("logger-mount", {
        onClose: () => {
          if (overlay.style.display !== "none") this.toggleLoggerPanel();
        },
      });
    }
    const isOpen = overlay.style.display !== "none";
    const willOpen = !isOpen;
    overlay.style.display = willOpen ? "flex" : "none";
    this._loggerUI?.setVisible?.(willOpen);
    const pill = document.getElementById("hud-mem-logger");
    if (pill) pill.classList.toggle("logger-open", willOpen);
  }

  bindPillInteractions() {
    // 1. Performance Stacks & Signature Sounds Picker (searchable sheet + synced hidden select)
    const soundCockpit = document.getElementById("hud-sound-cockpit");
    const perfSelect = document.getElementById("hud-perf-select");
    perfSelect?.addEventListener("change", (e) => {
      this.applySelectedSound(e.target.value);
      this.syncSoundDisplay();
      announceStatus(`Preset loaded: ${this.getActiveSoundName()}`);
    });
    if (soundCockpit) {
      const openSoundSheet = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openSoundPickerSheet();
      };
      soundCockpit.addEventListener("click", openSoundSheet);
      soundCockpit.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") openSoundSheet(e);
      });
    }

    // 3. Layer Toggle & Sound Selection
    const layerBtn = document.getElementById("btn-toggle-layer");
    const layerSelect = document.getElementById("hud-layer-select");

    layerBtn?.addEventListener("click", () => {
      const nextActive = !multiLayerEngine.isDualLayerActive;
      multiLayerEngine.setDualLayerEnabled(nextActive);
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      announceStatus(
        nextActive ? "Second sound layer enabled" : "Second sound layer disabled",
      );
    });

    layerSelect?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openLayerPickerSheet();
    });

    // One-Tap Stage Lock Mode (persisted across reloads, guards JS handlers & shortcuts)
    const stageLockBtn = document.getElementById("hud-stage-lock-btn");
    const syncStageLock = (locked) => {
      const active = setStageLocked(locked);
      if (!stageLockBtn) return;
      stageLockBtn.classList.toggle("active", active);
      stageLockBtn.setAttribute("aria-pressed", active ? "true" : "false");
      const lbl = stageLockBtn.querySelector("#hud-stage-lock-label");
      if (lbl) lbl.textContent = active ? "ON" : "LOCK";
    };
    syncStageLock(loadPersistedStageLock());
    stageLockBtn?.addEventListener("click", () => {
      const locked = !isStageLocked();
      syncStageLock(locked);
      announceStatus(
        locked
          ? "Stage Lock enabled — editing buttons frozen"
          : "Stage Lock disabled",
      );
    });
    loadPersistedLiveGigSafety();
    this.syncLiveGigSafety();
    this.syncStageLockButton();

    // Ambient Pad Sidechain Ducking Toggle
    const duckBtn = document.getElementById("btn-toggle-duck");
    duckBtn?.addEventListener("click", () => {
      multiLayerEngine.togglePadDucking();
      const isActive = multiLayerEngine.isPadDuckingEnabled;
      duckBtn.classList.toggle("active", isActive);
      duckBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
      announceStatus(
        isActive ? "Pad sidechain ducking enabled" : "Pad sidechain ducking disabled",
      );
      this.syncToolsIndicator();
    });

    // Arpeggiator Toggle
    const arpBtn = document.getElementById("btn-toggle-arp");
    arpBtn?.addEventListener("click", () => {
      arpeggiator.setEnabled();
      const isActive = arpeggiator.enabled;
      arpBtn.classList.toggle("active", isActive);
      arpBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
      announceStatus(isActive ? "Arpeggiator enabled" : "Arpeggiator disabled");
      this.syncToolsIndicator();
    });

    // Sync Arpeggiator callback
    arpeggiator.onStateChangeCallback = (enabled, bpm) => {
      const b = document.getElementById("btn-toggle-arp");
      if (b) {
        b.classList.toggle("active", enabled);
        b.setAttribute("aria-pressed", enabled ? "true" : "false");
      }
      const bpmEl = document.getElementById("bpm-val");
      if (bpmEl && typeof bpm === "number") {
        bpmEl.innerText = bpm;
        this.bpm = bpm;
      }
      if (midiOutManager.clockRunning && typeof bpm === "number") {
        midiOutManager.setBpm(bpm);
      }
      this.syncToolsIndicator();
    };

    // Tap Tempo Interaction (resets stale tap history after 2s gap, clamped 40-240 BPM)
    const tapBtn = document.getElementById("btn-tap-tempo");
    const bpmVal = document.getElementById("bpm-val");
    const applyBpm = (rawBpm) => {
      const clamped = Math.max(40, Math.min(240, Math.round(Number(rawBpm) || 120)));
      this.bpm = clamped;
      if (bpmVal) bpmVal.innerText = String(clamped);
      arpeggiator.setBpm(clamped);
      if (midiOutManager.clockRunning) midiOutManager.setBpm(clamped);
      const popVal = document.getElementById("hud-bpm-pop-val");
      const popSlider = document.getElementById("hud-bpm-slider");
      if (popVal) popVal.textContent = String(clamped);
      if (popSlider && popSlider instanceof HTMLInputElement) {
        popSlider.value = String(clamped);
      }
      document.querySelectorAll(".bpm-preset-chip[data-bpm]").forEach((chip) => {
        chip.classList.toggle("active", Number(chip.getAttribute("data-bpm")) === clamped);
      });
    };

    tapBtn?.addEventListener("click", () => {
      const now = performance.now();
      const last = this.lastTapTimes[this.lastTapTimes.length - 1];
      if (typeof last === "number" && now - last > 2000) {
        this.lastTapTimes = [];
      }
      this.lastTapTimes.push(now);
      if (this.lastTapTimes.length > 4) this.lastTapTimes.shift();

      if (this.lastTapTimes.length >= 2) {
        const intervals = [];
        for (let i = 1; i < this.lastTapTimes.length; i++) {
          const dt = this.lastTapTimes[i] - this.lastTapTimes[i - 1];
          if (dt >= 250 && dt <= 1500) intervals.push(dt);
        }
        if (intervals.length > 0) {
          const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
          applyBpm(60000 / avg);
        }
      }
    });

    // BPM Dropdown Slider Popover
    const bpmEditBtn = document.getElementById("btn-bpm-edit");
    const closeBpmPopover = () => {
      const existing = document.getElementById("hud-bpm-popover");
      if (existing) existing.remove();
      bpmEditBtn?.setAttribute("aria-expanded", "false");
    };

    bpmEditBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      const existing = document.getElementById("hud-bpm-popover");
      if (existing) {
        closeBpmPopover();
        return;
      }
      const rect = bpmEditBtn.getBoundingClientRect();
      const pop = document.createElement("div");
      pop.id = "hud-bpm-popover";
      pop.className = "hud-bpm-popover";
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", "Tempo BPM Editor");

      const presets = [68, 76, 88, 100, 120, 132, 140];
      pop.innerHTML = `
        <div class="bpm-pop-header">
          <span class="bpm-pop-title">TEMPO</span>
          <button type="button" class="bpm-pop-close" id="hud-bpm-close" aria-label="Close Tempo Editor">${sgIcon("close", 15)}</button>
        </div>
        <div class="bpm-pop-readout-row">
          <button type="button" class="bpm-step-btn" id="hud-bpm-dec" aria-label="Decrease BPM">−</button>
          <div class="bpm-pop-num-wrap">
            <span class="bpm-pop-num" id="hud-bpm-pop-val">${this.bpm}</span>
            <span class="bpm-pop-unit">BPM</span>
          </div>
          <button type="button" class="bpm-step-btn" id="hud-bpm-inc" aria-label="Increase BPM">+</button>
        </div>
        <input type="range" class="bpm-pop-slider" id="hud-bpm-slider" min="40" max="240" step="1" value="${this.bpm}" aria-label="Tempo BPM Slider" />
        <div class="bpm-pop-scale"><span>40</span><span>120</span><span>240</span></div>
        <div class="bpm-pop-presets">
          ${presets
            .map(
              (p) =>
                `<button type="button" class="bpm-preset-chip ${this.bpm === p ? "active" : ""}" data-bpm="${p}">${p}</button>`,
            )
            .join("")}
        </div>
      `;

      document.body.appendChild(pop);
      const popWidth = 236;
      const left = Math.max(8, Math.min(window.innerWidth - popWidth - 8, rect.left + rect.width / 2 - popWidth / 2));
      const top = Math.min(window.innerHeight - 190, rect.bottom + 8);
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
      bpmEditBtn.setAttribute("aria-expanded", "true");

      pop.querySelector("#hud-bpm-close")?.addEventListener("click", closeBpmPopover);
      pop.querySelector("#hud-bpm-dec")?.addEventListener("click", () => applyBpm(this.bpm - 1));
      pop.querySelector("#hud-bpm-inc")?.addEventListener("click", () => applyBpm(this.bpm + 1));
      pop.querySelector("#hud-bpm-slider")?.addEventListener("input", (ev) => {
        applyBpm(ev.target.value);
      });
      pop.querySelectorAll(".bpm-preset-chip[data-bpm]").forEach((chip) => {
        chip.addEventListener("click", () => {
          applyBpm(Number(chip.getAttribute("data-bpm")));
        });
      });

      const onOutside = (ev) => {
        if (!pop.contains(ev.target) && !bpmEditBtn.contains(ev.target)) {
          closeBpmPopover();
          document.removeEventListener("pointerdown", onOutside, true);
          document.removeEventListener("keydown", onEsc, true);
        }
      };
      const onEsc = (ev) => {
        if (ev.key === "Escape") {
          closeBpmPopover();
          document.removeEventListener("pointerdown", onOutside, true);
          document.removeEventListener("keydown", onEsc, true);
        }
      };
      setTimeout(() => {
        document.addEventListener("pointerdown", onOutside, true);
        document.addEventListener("keydown", onEsc, true);
      }, 0);
    });

    // 4. GIG Mode Toggle
    const gigBtn = document.getElementById("hud-gig-btn");
    gigBtn?.addEventListener("click", () => {
      this.gigMode = !this.gigMode;
      localStorage.setItem("midikey_gig_mode", this.gigMode ? "1" : "0");
      gigBtn.classList.toggle("active", this.gigMode);
      gigBtn.setAttribute("aria-pressed", this.gigMode ? "true" : "false");
      announceStatus(this.gigMode ? "Gig Mode enabled" : "Gig Mode disabled");
      if (this.gigMode) {
        this._vuRunning = false;
        if (this.vuAnimationId) cancelAnimationFrame(this.vuAnimationId);
      } else {
        this.startVuMonitor();
      }
    });

    // 5. Floating Anchored Latency Popover (Old Non-Blocking Implementation)
    const latencyVal = document.getElementById("hud-latency-val");
    const latencyPill = document.getElementById("hud-latency-pill");

    const paintLatency = (l) => {
      const shown = l.measuredMs || l.reportedMs;
      if (!shown || !latencyVal) return;
      this._latencySmoothed =
        this._latencySmoothed === null
          ? shown
          : this._latencySmoothed * 0.6 + shown * 0.4;
      if (
        typeof this._latencySmoothed === "number" &&
        !isNaN(this._latencySmoothed)
      ) {
        latencyVal.innerText = `${l.estimated ? "~" : ""}${this._latencySmoothed.toFixed(1)}ms`;
        latencyPill?.classList.toggle(
          "latency-warm",
          this._latencySmoothed > 20,
        );
        latencyPill?.classList.toggle(
          "latency-hot",
          this._latencySmoothed > 50,
        );
      }
      if (latencyPill && this._latencyPillTitleEst !== l.estimated) {
        this._latencyPillTitleEst = l.estimated;
        latencyPill.title = l.estimated
          ? "Browser estimate — device did not report output latency. Tap for analysis."
          : "Audio output latency (browser-reported). Tap for analysis.";
      }
    };

    const unifiedPill =
      document.getElementById("hud-audio-midi-pill") || latencyPill;
    nativeAudioCockpit.setOnOpenDetailedModal(() =>
      this.openDetailedAudioMidiModal(),
    );
    const openCockpit = (e) => {
      e.stopPropagation();
      if (rustBridge.enabled) {
        nativeAudioCockpit.toggle(unifiedPill);
        return;
      }
      const l = audioCore.measureLatency();
      this._renderLatencyPopover(l, this._latencySmoothed);
      paintLatency(l);
    };

    unifiedPill?.addEventListener("click", openCockpit);
    unifiedPill?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openCockpit(e);
      }
    });

    // Keep the latency pill active state in sync whenever the profile changes
    // from any surface (picker here, settings, future devices), and reflect
    // the "applies next launch" state the moment it is saved.
    // De-dup: refresh() re-runs this bind, so subscribe once per instance
    // (audioCore.onLatencyProfileChange PUSHES a listener each call).
    if (!this._latencyProfileBound) {
      this._latencyProfileBound = true;
      audioCore.onLatencyProfileChange((prof) => {
        const newL = audioCore.measureLatency();
        paintLatency(newL);
        this._pendingLatencyProfile = prof;
      });
    }

    // De-dup window-level close & global shortcut listeners: anonymous per-bind
    // closes would otherwise stack one listener per refresh() call.
    if (!this._latencyCloseBound) {
      this._latencyCloseBound = true;
      window.addEventListener("click", () => this._closeLatencyPopover());
      window.addEventListener("keydown", (e) => {
        const tag = e.target?.tagName;
        const isTyping =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          e.target?.isContentEditable === true;

        if (e.key === "Escape") {
          const pop = document.getElementById("hud-latency-popover");
          if (pop) {
            e.preventDefault();
            this._closeLatencyPopover();
            document.getElementById("hud-latency-pill")?.focus?.();
            return;
          }
          const loggerOverlay = document.getElementById("logger-panel-overlay");
          if (loggerOverlay && loggerOverlay.style.display !== "none") {
            e.preventDefault();
            this.toggleLoggerPanel();
            document.getElementById("hud-mem-logger")?.focus?.();
            return;
          }
        }

        if (
          !isTyping &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey &&
          (e.key === "?" || (e.code === "Slash" && e.shiftKey))
        ) {
          e.preventDefault();
          this.shortcutsModal.toggle(document.activeElement);
        }
      });
    }

    // 6. Keyboard Shortcuts Help Button
    const shortcutsBtn = document.getElementById("btn-hud-shortcuts");
    shortcutsBtn?.addEventListener("click", () => {
      this.shortcutsModal.open(shortcutsBtn);
    });

    const toolsLicenseBtn = document.getElementById("hud-tools-license-btn");
    toolsLicenseBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onOpenLicenseModal?.();
    });

    // 7. Theme Toggle moved to LicenseModalUI for a compact, touch-friendly top HUD.

    // 8. Master Volume Slider (sync persisted/default volume to native + Web Audio immediately on boot)
    const volSlider = document.getElementById("hud-master-vol");
    const volReadout = document.getElementById("hud-master-vol-val");
    const volPopTrigger = document.getElementById("hud-vol-pop-trigger");
    const initialVolPct = multiLayerEngine.settings?.masterVolumePct ?? 80;
    multiLayerEngine.setMasterVolumePct(initialVolPct);
    const applyMasterVol = (rawVal) => {
      const val = Math.max(0, Math.min(100, Math.round(Number(rawVal) || 0)));
      audioCore.ensureRunning();
      multiLayerEngine.setMasterVolumePct(val);
      if (volSlider) {
        volSlider.value = String(val);
        volSlider.setAttribute("aria-valuenow", String(val));
      }
      if (volReadout) volReadout.innerText = `${val}%`;
      const popSlider = document.getElementById("hud-vol-pop-slider");
      const popVal = document.getElementById("hud-vol-pop-val");
      if (popSlider) {
        popSlider.value = String(val);
        popSlider.style.setProperty("--vol-pct", `${val}%`);
      }
      if (popVal) popVal.textContent = `${val}%`;
      document.querySelectorAll("#hud-volume-popover .hud-vol-pop-preset").forEach((b) => {
        b.classList.toggle("active", Number(b.getAttribute("data-vol")) === val);
      });
    };
    this._applyMasterVol = applyMasterVol;
    volSlider?.addEventListener("input", (e) => applyMasterVol(e.target.value));
    const openVolPop = (e) => {
      e.stopPropagation();
      this._toggleVolumePopover(volReadout || volPopTrigger);
    };
    volPopTrigger?.addEventListener("click", openVolPop);
    volReadout?.addEventListener("click", openVolPop);
    for (const trg of [volPopTrigger, volReadout]) {
      trg?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openVolPop(e);
        }
      });
    }

    // 9. Top HUD Piano Keys Toggle Button
    const topKeysBtn = document.getElementById("btn-hud-toggle-keys");
    topKeysBtn?.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("soundgig-toggle-piano-collapse"));
    });

    // 10. Tools Drawer Toggle Button
    const toolsBtn = document.getElementById("btn-hud-toggle-tools");
    toolsBtn?.addEventListener("click", () => {
      this.toggleToolsDrawer();
    });

    const activeRigChip = document.getElementById("hud-active-rig-chip");
    activeRigChip?.addEventListener("click", () => {
      this.openToolsDrawer();
    });

    const hudPanicBtn = document.getElementById("hud-panic-btn");
    hudPanicBtn?.addEventListener("click", () => {
      document.getElementById("master-panic-btn")?.click();
    });

    const performBtn = document.getElementById("btn-hud-perform-mode");
    performBtn?.addEventListener("click", () => {
      const next = !document.body.classList.contains("perform-stage-mode");
      document.body.classList.toggle("perform-stage-mode", next);
      performBtn.classList.toggle("active", next);
      performBtn.setAttribute("aria-pressed", String(next));
      this._ensurePerformStageDeck(next);
    });
  }

  _ensurePerformStageDeck(isOpen) {
    const bay = document.getElementById("studio-workstation-bay");
    if (!bay) return;
    let deck = document.getElementById("stage-perform-deck");
    if (!deck) {
      deck = document.createElement("section");
      deck.id = "stage-perform-deck";
      deck.className = "stage-perform-deck";
      deck.setAttribute("aria-label", "Perform Stage Mode");
      deck.innerHTML = `
        <div class="stage-perform-hero">
          <div class="stage-perform-title-wrap">
            <div class="stage-perform-eyebrow" id="stage-perform-rig">STAGE PERFORM MODE</div>
            <div class="stage-perform-sound" id="stage-perform-sound">SoundGig Studio</div>
          </div>
          <div class="stage-perform-actions">
            <div class="stage-perform-stepper" role="group" aria-label="Stage Setlist Controls">
              <button type="button" class="stage-perform-mini-btn stage-stepper-arrow" id="stage-setlist-prev" aria-label="Previous Setlist Song" title="Previous Song">${sgIcon("chevronLeft", 13)}</button>
              <button type="button" class="stage-perform-mini-btn stage-stepper-main" id="stage-setlist-open" aria-label="Open Setlist" title="Open Setlist">${sgIcon("music", 13)}<span>SETLIST</span></button>
              <button type="button" class="stage-perform-mini-btn stage-stepper-arrow" id="stage-setlist-next" aria-label="Next Setlist Song" title="Next Song">${sgIcon("chevronRight", 13)}</button>
            </div>
            <button type="button" class="stage-perform-mini-btn" id="stage-pad-toggle" aria-pressed="false" title="Toggle Pad / 2nd Layer">PAD</button>
            <button type="button" class="stage-perform-mini-btn" id="stage-duck-toggle" aria-pressed="false" title="Toggle Pad Sidechain Ducking">DUCK</button>
            <button type="button" class="stage-perform-btn is-panic" id="stage-perform-panic">PANIC</button>
            <button type="button" class="stage-perform-btn" id="stage-perform-exit">EXIT STAGE</button>
          </div>
        </div>
        <div class="stage-rig-bar" role="group" aria-label="Stage Rig Slots">
          ${[1, 2, 3, 4, 5, 6, 7, 8]
            .map(
              (n) =>
                `<button type="button" class="stage-rig-slot-btn" data-stage-slot="${n}" aria-label="Stage Rig Slot ${n}" aria-pressed="false">${n}</button>`,
            )
            .join("")}
        </div>
        <div class="stage-macros-grid">
          <div class="stage-macro-card" data-macro="bright" data-val="50">
            <div class="stage-macro-head"><span>BRIGHTNESS</span><span class="stage-macro-val" id="macro-val-bright">50%</span></div>
            <div class="stage-fader-well" id="macro-slider-bright" role="slider" tabindex="0" aria-label="Stage Macro Brightness" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50">
              <div class="stage-fader-track"><div class="stage-fader-fill" style="height:50%"></div></div>
              <div class="stage-fader-cap" style="bottom:50%"></div>
            </div>
          </div>
          <div class="stage-macro-card" data-macro="space" data-val="25">
            <div class="stage-macro-head"><span>SPACE</span><span class="stage-macro-val" id="macro-val-space">25%</span></div>
            <div class="stage-fader-well" id="macro-slider-space" role="slider" tabindex="0" aria-label="Stage Macro Space" aria-valuemin="0" aria-valuemax="100" aria-valuenow="25">
              <div class="stage-fader-track"><div class="stage-fader-fill" style="height:25%"></div></div>
              <div class="stage-fader-cap" style="bottom:25%"></div>
            </div>
          </div>
          <div class="stage-macro-card" data-macro="shimmer" data-val="0">
            <div class="stage-macro-head"><span>SHIMMER</span><span class="stage-macro-val" id="macro-val-shimmer">0%</span></div>
            <div class="stage-fader-well" id="macro-slider-shimmer" role="slider" tabindex="0" aria-label="Stage Macro Shimmer" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
              <div class="stage-fader-track"><div class="stage-fader-fill" style="height:0%"></div></div>
              <div class="stage-fader-cap" style="bottom:0%"></div>
            </div>
          </div>
          <div class="stage-macro-card" data-macro="warmth" data-val="20">
            <div class="stage-macro-head"><span>WARMTH</span><span class="stage-macro-val" id="macro-val-warmth">20%</span></div>
            <div class="stage-fader-well" id="macro-slider-warmth" role="slider" tabindex="0" aria-label="Stage Macro Warmth" aria-valuemin="0" aria-valuemax="100" aria-valuenow="20">
              <div class="stage-fader-track"><div class="stage-fader-fill" style="height:20%"></div></div>
              <div class="stage-fader-cap" style="bottom:20%"></div>
            </div>
          </div>
          <div class="stage-meter-card" aria-label="Stereo Output Meter">
            <div class="stage-meter-head">OUT</div>
            <div class="stage-meter-bars">
              <div class="stage-meter-track"><div class="stage-meter-fill" id="stage-meter-bar-l" style="transform:scaleY(0)"></div></div>
              <div class="stage-meter-track"><div class="stage-meter-fill" id="stage-meter-bar-r" style="transform:scaleY(0)"></div></div>
            </div>
            <div class="stage-meter-db" id="stage-meter-db">L · R</div>
          </div>
        </div>
      `;
      bay.style.position = bay.style.position || "relative";
      bay.appendChild(deck);

      deck.querySelector("#stage-perform-panic")?.addEventListener("click", () => {
        document.getElementById("master-panic-btn")?.click();
      });
      deck.querySelector("#stage-perform-exit")?.addEventListener("click", () => {
        document.getElementById("btn-hud-perform-mode")?.click();
      });
      deck.querySelector("#stage-setlist-prev")?.addEventListener("click", () => {
        document.getElementById("hud-setlist-prev")?.click();
        this._syncPerformStageDeck();
      });
      deck.querySelector("#stage-setlist-open")?.addEventListener("click", () => {
        document.getElementById("hud-setlist-drawer-btn")?.click();
      });
      deck.querySelector("#stage-setlist-next")?.addEventListener("click", () => {
        document.getElementById("hud-setlist-next")?.click();
        this._syncPerformStageDeck();
      });
      deck.querySelector("#stage-pad-toggle")?.addEventListener("click", () => {
        document.getElementById("btn-toggle-layer")?.click();
        this._syncPerformStageDeck();
      });
      deck.querySelector("#stage-duck-toggle")?.addEventListener("click", () => {
        document.getElementById("btn-toggle-duck")?.click();
        this._syncPerformStageDeck();
      });
      deck.querySelectorAll(".stage-rig-slot-btn[data-stage-slot]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const slot = btn.getAttribute("data-stage-slot");
          document.querySelector(`.rig-slot-pill[data-slot="${slot}"]`)?.click();
          this._syncPerformStageDeck();
        });
      });

      const macroPainter = (sliderId, valId) => {
        const well = deck.querySelector(`#${sliderId}`);
        const vl = deck.querySelector(`#${valId}`);
        if (!well) return () => {};
        const fill = well.querySelector(".stage-fader-fill");
        const cap = well.querySelector(".stage-fader-cap");
        const card = well.closest?.(".stage-macro-card");
        return (pct) => {
          const clamped = Math.max(0, Math.min(100, Math.round(pct)));
          if (vl) vl.textContent = `${clamped}%`;
          if (fill) fill.style.height = `${clamped}%`;
          if (cap) cap.style.bottom = `${clamped}%`;
          well.setAttribute("aria-valuenow", String(clamped));
          card?.setAttribute?.("data-val", String(clamped));
        };
      };

      const bindMacro = (sliderId, valId, applyFn) => {
        const well = deck.querySelector(`#${sliderId}`);
        if (!well) return () => {};
        const paint = macroPainter(sliderId, valId);
        let dragging = false;
        const applyPct = (pct, immediate = false) => {
          const clamped = Math.max(0, Math.min(100, pct));
          paint(clamped);
          applyFn(Math.round(clamped) / 100);
          // Register as a live per-patch FX edit and coalesce native syncs.
          // Never invoke onPresetChangeCallback here: forced patch-FX recall
          // would immediately overwrite the macro tweak with saved history.
          notifyLiveFxEdit({ immediate });
          if (immediate) rustBridge.syncFxNow?.(audioCore.fxRack);
          else rustBridge.queueFxSync?.(audioCore.fxRack);
        };
        const updateFromY = (clientY) => {
          const rect = well.getBoundingClientRect();
          if (rect.height <= 0) return;
          applyPct(((rect.bottom - clientY) / rect.height) * 100);
        };
        well.addEventListener("pointerdown", (e) => {
          dragging = true;
          well.setPointerCapture?.(e.pointerId);
          updateFromY(e.clientY);
        });
        well.addEventListener("pointermove", (e) => {
          if (!dragging) return;
          updateFromY(e.clientY);
        });
        const endDrag = () => {
          if (!dragging) return;
          dragging = false;
          applyPct(Number(well.getAttribute("aria-valuenow")) || 0, true);
        };
        well.addEventListener("pointerup", endDrag);
        well.addEventListener("pointercancel", endDrag);
        well.addEventListener("keydown", (e) => {
          const step = e.shiftKey ? 10 : 5;
          const current = Number(well.getAttribute("aria-valuenow")) || 0;
          let next = null;
          if (e.key === "ArrowUp" || e.key === "ArrowRight") next = current + step;
          else if (e.key === "ArrowDown" || e.key === "ArrowLeft") next = current - step;
          else if (e.key === "PageUp") next = current + 10;
          else if (e.key === "PageDown") next = current - 10;
          else if (e.key === "Home") next = 0;
          else if (e.key === "End") next = 100;
          if (next === null) return;
          e.preventDefault();
          applyPct(Math.max(0, Math.min(100, next)), true);
        });
        return paint;
      };

      const paintBright = bindMacro("macro-slider-bright", "macro-val-bright", (v) => {
        const fx = audioCore.fxRack;
        if (!fx) return;
        fx.masterEq?.setBypass?.(false);
        fx.masterEq?.setHighGain?.((v - 0.5) * 12);
      });
      const paintSpace = bindMacro("macro-slider-space", "macro-val-space", (v) => {
        const fx = audioCore.fxRack;
        if (!fx) return;
        fx.reverb?.setBypass?.(v <= 0.01);
        fx.reverb?.setMix?.(v * 0.75);
        fx.reverb?.setDecay?.(1.4 + v * 3.2);
      });
      const paintShimmer = bindMacro("macro-slider-shimmer", "macro-val-shimmer", (v) => {
        const fx = audioCore.fxRack;
        if (!fx) return;
        fx.shimmerReverb?.setBypass?.(v <= 0.01);
        fx.shimmerReverb?.setMix?.(v * 0.65);
        fx.shimmerReverb?.setShimmer?.(v * 0.85);
      });
      const paintWarmth = bindMacro("macro-slider-warmth", "macro-val-warmth", (v) => {
        const fx = audioCore.fxRack;
        if (!fx) return;
        fx.chorus?.setBypass?.(v <= 0.01);
        fx.chorus?.setMix?.(v * 0.65);
        fx.masterEq?.setBypass?.(false);
        fx.masterEq?.setLowGain?.((v - 0.3) * 8);
      });

      // Reflect the active patch's live FX state in the 4 faders so opening
      // STAGE never shows stale hardcoded percentages or silently cuts an
      // already-active reverb / shimmer / EQ setting on the first drag.
      this._paintStageMacros = () => {
        const fx = audioCore.fxRack;
        if (!fx) return;
        const pct = (n) => Math.max(0, Math.min(100, n));
        const eq = fx.masterEq;
        const highDb = Number(eq?.highDb ?? eq?.highShelf?.gain?.value ?? 0);
        const lowDb = Number(eq?.lowDb ?? eq?.lowShelf?.gain?.value ?? 0);
        paintBright(pct((highDb / 12 + 0.5) * 100));
        paintSpace(fx.reverb?.enabled === false ? 0 : pct((Number(fx.reverb?.mix ?? 0) / 0.75) * 100));
        paintShimmer(
          fx.shimmerReverb?.enabled === false
            ? 0
            : pct((Number(fx.shimmerReverb?.mix ?? 0) / 0.65) * 100),
        );
        paintWarmth(pct((lowDb / 8 + 0.3) * 100));
      };
    }

    if (isOpen) {
      this._syncPerformStageDeck();
      this._startStageMeterLoop();
      animateStageDeckEnter(deck);
    } else {
      this._stopStageMeterLoop();
    }
  }

  _syncPerformStageDeck() {
    if (typeof document === "undefined") return;
    const deck = document.getElementById("stage-perform-deck");
    if (!deck) return;

    this._paintStageMacros?.();

    const soundName =
      this.getActiveSoundName?.() ||
      document.getElementById("hud-live-text")?.textContent?.trim() ||
      "SoundGig Studio";
    const bank = registrationManager.currentBank || "A";
    const slot = registrationManager.currentSlot || 1;
    const setlistChip = document.getElementById("hud-setlist-now-chip")?.textContent?.trim();
    const rigLabel = setlistChip
      ? `RIG ${bank}-${slot} · SETLIST ${setlistChip}`
      : `RIG ${bank}-${slot}`;

    const soundEl = deck.querySelector("#stage-perform-sound");
    const rigEl = deck.querySelector("#stage-perform-rig");
    if (soundEl && soundEl.textContent !== soundName) soundEl.textContent = soundName;
    if (rigEl && rigEl.textContent !== rigLabel) rigEl.textContent = rigLabel;

    deck.querySelectorAll(".stage-rig-slot-btn[data-stage-slot]").forEach((btn) => {
      const slotNum = parseInt(btn.getAttribute("data-stage-slot"), 10);
      const isActive =
        registrationManager.activeBank === bank &&
        registrationManager.activeSlot === slotNum;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });

    const isPadActive = Boolean(
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false),
    );
    const padBtn = deck.querySelector("#stage-pad-toggle");
    if (padBtn) {
      padBtn.classList.toggle("active", isPadActive);
      padBtn.setAttribute("aria-pressed", String(isPadActive));
    }

    const isDuckActive = Boolean(multiLayerEngine.isPadDuckingEnabled);
    const duckBtn = deck.querySelector("#stage-duck-toggle");
    if (duckBtn) {
      duckBtn.classList.toggle("active", isDuckActive);
      duckBtn.setAttribute("aria-pressed", String(isDuckActive));
    }

    const fx = audioCore?.fxRack;
    if (fx) {
      const syncFader = (sliderId, valId, norm) => {
        const pct = Math.round(Math.max(0, Math.min(1, Number.isFinite(norm) ? norm : 0)) * 100);
        const well = deck.querySelector(`#${sliderId}`);
        const vl = deck.querySelector(`#${valId}`);
        if (vl) vl.textContent = `${pct}%`;
        if (well) {
          well.setAttribute("aria-valuenow", String(pct));
          const fill = well.querySelector(".stage-fader-fill");
          const cap = well.querySelector(".stage-fader-cap");
          if (fill) fill.style.height = `${pct}%`;
          if (cap) cap.style.bottom = `${pct}%`;
        }
      };
      const highDb = Number(fx.masterEq?.highDb ?? 0);
      const revMix = fx.reverb?.enabled === false ? 0 : Number(fx.reverb?.mix ?? 0);
      const shimMix = fx.shimmerReverb?.enabled === false ? 0 : Number(fx.shimmerReverb?.mix ?? 0);
      const chorusMix = fx.chorus?.enabled === false ? 0 : Number(fx.chorus?.mix ?? 0);
      syncFader("macro-slider-bright", "macro-val-bright", highDb / 12 + 0.5);
      syncFader("macro-slider-space", "macro-val-space", revMix / 0.75);
      syncFader("macro-slider-shimmer", "macro-val-shimmer", shimMix / 0.65);
      syncFader("macro-slider-warmth", "macro-val-warmth", chorusMix / 0.65);
    }
  }

  _startStageMeterLoop() {
    this._stopStageMeterLoop();
    rustBridge.wakeTelemetry?.();
    this._stageMeterL = 0;
    this._stageMeterR = 0;
    let prevPressed = 0;
    let strikeBoost = 0;
    let lastPctL = -1;
    let lastPctR = -1;
    let lastDbText = "";

    const scheduleNext = (delayMs) => {
      if (!document.body?.classList?.contains("perform-stage-mode")) return;
      this._stageMeterTimer = setTimeout(() => {
        this._stageMeterTimer = 0;
        if (!document.body?.classList?.contains("perform-stage-mode")) return;
        this._stageMeterRaf = requestAnimationFrame(tick);
      }, delayMs);
    };

    const tick = () => {
      this._stageMeterRaf = 0;
      if (!document.body?.classList?.contains("perform-stage-mode")) {
        this._stageMeterL = 0;
        this._stageMeterR = 0;
        return;
      }
      if (typeof document !== "undefined" && document.hidden) {
        this._stageMeterTimer = setTimeout(() => {
          this._stageMeterTimer = 0;
          if (!document.body?.classList?.contains("perform-stage-mode")) return;
          this._stageMeterRaf = requestAnimationFrame(tick);
        }, 500);
        return;
      }
      const barL = document.getElementById("stage-meter-bar-l");
      const barR = document.getElementById("stage-meter-bar-r");
      const dbEl = document.getElementById("stage-meter-db");

      const webPeak =
        typeof audioCore?.getPeakLevel === "function"
          ? audioCore.getPeakLevel()
          : 0;
      const mediaLvls = mediaPlayer?.isPlaying
        ? mediaPlayer.getStereoLevels?.()
        : null;

      const keyStates = getComponent("virtualKeyboard")?.keyStates;
      let pressedCount = 0;
      if (keyStates && typeof keyStates.length === "number") {
        for (let i = 0; i < keyStates.length; i++) {
          if (keyStates[i]) pressedCount += 1;
        }
      }
      if (pressedCount > prevPressed) {
        strikeBoost = Math.min(0.32, strikeBoost + 0.24);
      } else {
        strikeBoost *= 0.85;
      }
      prevPressed = pressedCount;

      const voices = Number(rustBridge.telemetry?.activeVoices || 0);
      const rawPeakL = Number(rustBridge.telemetry?.peakL || 0);
      const rawPeakR = Number(rustBridge.telemetry?.peakR || 0);
      const realPeakL =
        Number.isFinite(rawPeakL) && rawPeakL > 0.001
          ? Math.min(1, Math.pow(rawPeakL, 0.65))
          : 0;
      const realPeakR =
        Number.isFinite(rawPeakR) && rawPeakR > 0.001
          ? Math.min(1, Math.pow(rawPeakR, 0.65))
          : 0;
      if (voices > 0 || pressedCount > 0 || realPeakL > 0 || realPeakR > 0) {
        rustBridge.wakeTelemetry?.();
      }
      const volEl =
        this._refs?.volSlider || document.getElementById("hud-master-vol");
      const volNorm = volEl
        ? Math.max(0, Math.min(1, parseFloat(volEl.value) / 100))
        : 0.75;

      let fallbackL = 0;
      let fallbackR = 0;
      if (realPeakL === 0 && realPeakR === 0 && (voices > 0 || pressedCount > 0)) {
        const t = performance.now() * 0.001;
        const base = Math.min(
          0.96,
          (Math.sqrt(Math.max(voices, pressedCount * 2) / 10) * 0.72 +
            strikeBoost) *
            (0.25 + volNorm * 0.75),
        );
        fallbackL = Math.max(0, Math.min(1, base + Math.sin(t * 7.3) * 0.04));
        fallbackR = Math.max(0, Math.min(1, base + Math.cos(t * 6.1) * 0.04));
      }
      const nativeL = realPeakL > 0 ? realPeakL : fallbackL;
      const nativeR = realPeakR > 0 ? realPeakR : fallbackR;

      const targetL = Math.max(webPeak || 0, mediaLvls?.left || 0, nativeL);
      const targetR = Math.max(webPeak || 0, mediaLvls?.right || 0, nativeR);

      this._stageMeterL =
        targetL > this._stageMeterL
          ? this._stageMeterL + (targetL - this._stageMeterL) * 0.45
          : this._stageMeterL * 0.84;
      this._stageMeterR =
        targetR > this._stageMeterR
          ? this._stageMeterR + (targetR - this._stageMeterR) * 0.45
          : this._stageMeterR * 0.84;
      if (this._stageMeterL < 0.005) this._stageMeterL = 0;
      if (this._stageMeterR < 0.005) this._stageMeterR = 0;

      const pctL = Math.min(100, Math.round(this._stageMeterL * 100));
      const pctR = Math.min(100, Math.round(this._stageMeterR * 100));
      if (barL && pctL !== lastPctL) {
        lastPctL = pctL;
        barL.style.transform = `scaleY(${(pctL / 100).toFixed(3)})`;
      }
      if (barR && pctR !== lastPctR) {
        lastPctR = pctR;
        barR.style.transform = `scaleY(${(pctR / 100).toFixed(3)})`;
      }
      if (dbEl) {
        const peak = Math.max(this._stageMeterL, this._stageMeterR);
        const dbText =
          peak < 0.01 ? "-∞" : `${Math.max(-48, Math.round(20 * Math.log10(peak)))}dB`;
        if (dbText !== lastDbText) {
          lastDbText = dbText;
          dbEl.textContent = dbText;
        }
      }

      const isSilent =
        this._stageMeterL === 0 &&
        this._stageMeterR === 0 &&
        targetL === 0 &&
        targetR === 0;
      const saver = batterySaver.isEnabled();
      const nextDelayMs = isSilent ? (saver ? 500 : 250) : saver ? 125 : 42;
      scheduleNext(nextDelayMs);
    };
    this._stageMeterRaf = requestAnimationFrame(tick);
  }

  _stopStageMeterLoop() {
    if (this._stageMeterTimer) {
      clearTimeout(this._stageMeterTimer);
      this._stageMeterTimer = 0;
    }
    if (this._stageMeterRaf) {
      cancelAnimationFrame(this._stageMeterRaf);
      this._stageMeterRaf = 0;
    }
    this._stageMeterL = 0;
    this._stageMeterR = 0;
  }

  openToolsDrawer() {
    if (!this.toolsExpanded) this.toggleToolsDrawer();
  }

  toggleToolsDrawer() {
    this.toolsExpanded = !this.toolsExpanded;
    localStorage.setItem(
      "midikey_tools_expanded_v2",
      this.toolsExpanded ? "1" : "0",
    );
    const drawer = document.getElementById("hud-tools-drawer");
    const btn = document.getElementById("btn-hud-toggle-tools");
    const chip =
      this._refs?.activeRigChip ||
      document.getElementById("hud-active-rig-chip");
    if (chip) {
      chip.classList.toggle("is-drawer-open", this.toolsExpanded);
    }
    if (drawer) {
      drawer.classList.toggle("expanded", this.toolsExpanded);
      drawer.classList.toggle("collapsed", !this.toolsExpanded);
    }
    if (btn) {
      btn.classList.toggle("active", this.toolsExpanded);
      btn.setAttribute("aria-expanded", this.toolsExpanded ? "true" : "false");
      btn.setAttribute("aria-pressed", this.toolsExpanded ? "true" : "false");
      const icon = btn.querySelector(".tools-btn-icon");
      if (icon) icon.innerHTML = sgIcon(this.toolsExpanded ? "chevronUp" : "sliders", 12);
      const label = btn.querySelector(".tools-btn-label");
      if (label) label.textContent = this.toolsExpanded ? "LESS" : "MORE";
    }
    announceStatus(
      this.toolsExpanded ? "Tools drawer expanded" : "Tools drawer collapsed",
    );
  }

  toggleRigActions() {
    this.rigActionsExpanded = !this.rigActionsExpanded;
    try {
      localStorage.setItem(
        "midikey_rig_actions_expanded_v1",
        this.rigActionsExpanded ? "1" : "0",
      );
    } catch {
      // Keep the current session toggle usable when storage is unavailable.
    }
    const toggle = this.container?.querySelector("#hud-rig-actions-toggle");
    const capsule = this.container?.querySelector("#hud-rig-actions-capsule");
    if (capsule) capsule.hidden = !this.rigActionsExpanded;
    if (toggle) {
      toggle.setAttribute("aria-expanded", String(this.rigActionsExpanded));
      const icon = toggle.querySelector(".rig-actions-toggle-icon");
      if (icon) {
        icon.innerHTML = sgIcon(this.rigActionsExpanded ? "chevronUp" : "plus", 11);
      }
      const label = toggle.querySelector(".rig-actions-toggle-label");
      if (label) label.textContent = this.rigActionsExpanded ? "LESS" : "ACTIONS";
    }
  }

  syncToolsIndicator() {
    const btn = document.getElementById("btn-hud-toggle-tools");
    if (!btn) return;
    const isLayerActive =
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false);
    const isArpActive = arpeggiator.enabled;
    const isDuckActive = multiLayerEngine.isPadDuckingEnabled;
    const recBtn = document.getElementById("hud-master-rec-btn");
    const isRecActive =
      masterRecorder.isRecording ||
      Boolean(recBtn?.classList.contains("recording"));
    const activeTools = [];
    if (isLayerActive) activeTools.push("Layer");
    if (isArpActive) activeTools.push("Arpeggiator");
    if (isDuckActive) activeTools.push("Pad Ducker");
    if (isRecActive) activeTools.push("Recorder");
    if (batterySaver.isEnabled()) activeTools.push("Battery Saver");
    const activeToolsText = activeTools.length
      ? `Active tools: ${activeTools.join(", ")}`
      : "No active tools";
    const description = `Toggle Stage Tools Drawer. ${activeToolsText}`;
    if (btn.getAttribute("aria-label") !== description) {
      btn.setAttribute("aria-label", description);
    }
    if (btn.title !== description) btn.title = description;
    const hasActiveTools = activeTools.length > 0;

    let dot = btn.querySelector(".tools-active-dot");
    if (hasActiveTools) {
      if (!dot) {
        dot = document.createElement("span");
        dot.className = "tools-active-dot";
        btn.appendChild(dot);
      }
    } else if (dot) {
      dot.remove();
    }

    // P3.8: MIDI Clock button sync
    const clockBtn = document.getElementById("btn-midi-clock");
    if (clockBtn) {
      clockBtn.classList.toggle("active", midiOutManager.clockRunning);
    }
    this.syncSetlistMiniTransport();
    this.syncModifierChips();
  }

  /**
   * Step backward (-1) or forward (+1) through the active setlist from the HUD.
   * @param {-1 | 1} delta
   */
  stepSetlistSong(delta) {
    if (!licenseManager.hasProAccess("Live Setlist & Song Notes")) {
      licenseManager.requirePro("Live Setlist & Song Notes");
      return;
    }
    const songs = setlistStore.songs?.length
      ? setlistStore.songs
      : (setlistStore.songs = setlistStore.load());
    if (!songs.length || !this.setlistDrawer) return;
    const cur =
      Number.isInteger(setlistStore.activeIndex) &&
      setlistStore.activeIndex >= 0 &&
      setlistStore.activeIndex < songs.length
        ? setlistStore.activeIndex
        : 0;
    const nextIdx = (cur + delta + songs.length) % songs.length;
    if (delta > 0) {
      this.setlistDrawer.previewRecallIndex(nextIdx);
    } else {
      this.setlistDrawer.recallIndex(nextIdx);
    }
    const song = songs[nextIdx];
    if (song) {
      announceStatus(
        delta > 0
          ? `Next song preview: ${song.title}`
          : `Song ${nextIdx + 1} of ${songs.length}: ${song.title}`,
      );
    }
    this.syncSetlistMiniTransport();
    this.syncModifierChips();
  }

  syncSetlistMiniTransport() {
    const nav = document.getElementById("hud-setlist-mini-nav");
    const chip = document.getElementById("hud-setlist-now-chip");
    if (!nav || !chip) return;
    const songs = Array.isArray(setlistStore.songs) ? setlistStore.songs : [];
    if (songs.length === 0) {
      nav.hidden = true;
      return;
    }
    const idx =
      Number.isInteger(setlistStore.activeIndex) &&
      setlistStore.activeIndex >= 0 &&
      setlistStore.activeIndex < songs.length
        ? setlistStore.activeIndex
        : 0;
    const song = songs[idx];
    const label = `${idx + 1}/${songs.length}`;
    chip.textContent = label;
    chip.title = song?.title ? `${label}: ${song.title}` : label;
    nav.hidden = false;
    this._syncPerformStageDeck();
  }

  syncModifierChips() {
    const trChip = document.getElementById("hud-mod-transpose");
    if (trChip) {
      const tr = Number(getComponent("virtualKeyboard")?.transposeSemitones || 0);
      if (tr !== 0) {
        const text = tr > 0 ? `TR +${tr}` : `TR ${tr}`;
        trChip.textContent = text;
        trChip.setAttribute("aria-label", `Transpose ${tr > 0 ? `+${tr}` : tr} semitones active`);
        trChip.title = `Live semitone transpose active (${text})`;
        trChip.hidden = false;
      } else {
        trChip.hidden = true;
      }
    }
    const fxChip = document.getElementById("hud-mod-fx-dirty");
    if (fxChip) {
      const controller = getComponent("fxRackUI")?.fxPatchMemory;
      const isDirty = Boolean(controller?.dirty && controller?.activeEntry);
      fxChip.hidden = !isDirty;
    }
  }

  /**
   * Show a non-blocking dismissible banner when a native control-plane command fails.
   * @param {string} cmd
   * @param {string} error
   */
  showBridgeErrorToast(cmd, error) {
    this._showBridgeToast(describeBridgeError(cmd, error), 8000);
  }

  /**
   * Show the shared non-blocking HUD banner with an arbitrary message.
   * @param {string} message
   * @param {number} durationMs
   */
  _showBridgeToast(message, durationMs) {
    const toast = document.getElementById("hud-bridge-error-toast");
    const text = document.getElementById("hud-bridge-error-text");
    if (!toast || !text) return;
    text.textContent = message;
    toast.hidden = false;
    if (this._bridgeErrorTimer) clearTimeout(this._bridgeErrorTimer);
    this._bridgeErrorTimer = setTimeout(() => {
      toast.hidden = true;
      this._bridgeErrorTimer = null;
    }, durationMs);
  }

  /**
   * One-time hint on Thin Installer builds that only ship starter sounds.
   * Runs once ever (persisted), a few seconds after boot so it never fights the splash.
   */
  _scheduleSoundbankHint() {
    if (this._soundbankHintScheduled) return;
    this._soundbankHintScheduled = true;
    let alreadyShown = false;
    try {
      alreadyShown = localStorage.getItem(SOUNDBANK_HINT_STORAGE_KEY) === "1";
    } catch (_e) {}
    if (alreadyShown) return;
    setTimeout(async () => {
      try {
        const status = await rustBridge.getSoundbankStatus?.();
        if (!shouldPromptSoundbankDownload(status, false)) return;
        try {
          localStorage.setItem(SOUNDBANK_HINT_STORAGE_KEY, "1");
        } catch (_e) {}
        this._showBridgeToast(SOUNDBANK_HINT_TEXT, 12000);
      } catch (_e) {}
    }, 9000);
  }

  _paintLatencyPill(l) {
    const latencyVal =
      this._refs.latencyVal || document.getElementById("hud-latency-val");
    const latencyPill =
      this._refs.latencyPill || document.getElementById("hud-latency-pill");
    const shown = l?.measuredMs || l?.reportedMs;
    if (!shown || !latencyVal) return;
    this._latencySmoothed =
      this._latencySmoothed === null
        ? shown
        : this._latencySmoothed * 0.6 + shown * 0.4;
    if (
      typeof this._latencySmoothed === "number" &&
      !isNaN(this._latencySmoothed)
    ) {
      const inputCompact = latencyMeter.getCompactSummary?.();
      const nextText = `${l.estimated ? "~" : ""}${this._latencySmoothed.toFixed(1)}ms${inputCompact !== null && inputCompact !== undefined ? ` · IN ${inputCompact}` : ""}`;
      setTextIfChanged(latencyVal, this._lastState, "latText", nextText);
      const warm = this._latencySmoothed > 20;
      const hot = this._latencySmoothed > 50;
      if (latencyPill) {
        toggleClassIfChanged(
          latencyPill,
          this._lastState,
          "latWarm",
          "latency-warm",
          warm,
        );
        toggleClassIfChanged(
          latencyPill,
          this._lastState,
          "latHot",
          "latency-hot",
          hot,
        );
      }
    }
  }

  startVuMonitor() {
    if (rustBridge.enabled) return;
    if (this._vuRunning) return;
    this._vuRunning = true;

    let lastUpdate = 0;

    const updateFrame = (now) => {
      if (!this._vuRunning) return;

      // PF-1: Low-frequency 2Hz fallback (500ms; 2000ms in Battery Saver), skipped when hidden, diff-only DOM writes.
      if (
        !(typeof document !== "undefined" && document.hidden) &&
        now - lastUpdate >= batterySaver.getHudVuIntervalMs()
      ) {
        lastUpdate = now;
        this._paintLatencyPill(audioCore.measureLatency());
      }
      this.vuAnimationId = requestAnimationFrame(updateFrame);
    };

    this.vuAnimationId = requestAnimationFrame(updateFrame);
  }

  stopVuMonitor() {
    this._vuRunning = false;
    if (this.vuAnimationId) {
      cancelAnimationFrame(this.vuAnimationId);
      this.vuAnimationId = null;
    }
  }

  _updateLatencyPopoverInPlace(pop, l, smoothed) {
    const shown =
      typeof l.measuredMs === "number"
        ? l.measuredMs
        : typeof l.reportedMs === "number"
          ? l.reportedMs
          : null;
    const primary =
      typeof smoothed === "number" && !isNaN(smoothed)
        ? `${smoothed.toFixed(1)}ms`
        : typeof shown === "number" && !isNaN(shown)
          ? `${shown.toFixed(1)}ms`
          : "—";
    const bufferMs =
      typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 0;
    const sampleRate =
      typeof l.sampleRate === "number" && l.sampleRate > 0
        ? l.sampleRate
        : 48000;
    const bufferSamples = bufferMs
      ? Math.round((bufferMs / 1000) * sampleRate)
      : 0;
    const measuredFrames = l.measuredFrames || bufferSamples;
    const stalled = typeof l.lockMs === "number" && Math.abs(l.lockMs) > 50;
    const currentProf = l.profile || "balanced";
    const recom = l.recommendedProfile;

    pop.querySelectorAll(".latency-prof-btn").forEach((btn) => {
      const isAct = btn.getAttribute("data-profile") === currentProf;
      if (btn.classList.contains("active") !== isAct) {
        btn.classList.toggle("active", isAct);
      }
    });

    const metricValues = [
      l.profileLabel || "Balanced Studio",
      `${(typeof l.measuredMs === "number" && !isNaN(l.measuredMs) ? l.measuredMs : 7.6).toFixed(1)} ms${l.estimated ? " (browser est.)" : ""}`,
      primary,
      `${(typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 2.6).toFixed(1)} ms (${bufferSamples} samples @ ${(sampleRate / 1000).toFixed(1)} kHz)`,
      measuredFrames > 0 ? `${measuredFrames} frames` : "—",
      typeof l.lockMs === "number" && !isNaN(l.lockMs)
        ? `${l.lockMs.toFixed(1)} ms`
        : "—",
      l.state || "running",
    ];
    const rowsContainer = pop.querySelector("#latency-pop-metrics");
    if (rowsContainer) {
      const valEls = rowsContainer.querySelectorAll(".latency-pop-val");
      metricValues.forEach((val, idx) => {
        if (valEls[idx] && valEls[idx].textContent !== val) {
          valEls[idx].textContent = val;
        }
      });
    }

    const recoEl = pop.querySelector("#latency-pop-reco");
    if (recoEl && recom) {
      recoEl.classList.toggle("reco-active", !!recom.isActive);
      const nextReco = recom.isActive
        ? "✔ Negotiated buffer matches this profile."
        : `💡 Device negotiated ${measuredFrames} frames — closest: ${recom.label}.`;
      if (recoEl.textContent !== nextReco) recoEl.textContent = nextReco;
    }

    const tipEl = pop.querySelector("#latency-pop-tip-text");
    if (tipEl) {
      const nextTip = stalled
        ? "⚠️ Audio clock stalled — play a note to re-lock."
        : l.pendingRestart
          ? "🔄 Saved — buffer profile applies on next launch (no audio restart needed)."
          : "🔹 Real latency = base buffer + OS output buffer.";
      if (tipEl.textContent !== nextTip) tipEl.textContent = nextTip;
    }
  }

  openDetailedAudioMidiModal() {
    const l = audioCore.measureLatency();
    this._renderLatencyPopover(l, this._latencySmoothed, true);
  }

  _renderLatencyPopover(l, smoothed, forceRebuild = false) {
    const existingPop = document.getElementById("hud-latency-popover");
    if (existingPop && !forceRebuild) {
      this._updateLatencyPopoverInPlace(existingPop, l, smoothed);
      return;
    }
    this._closeLatencyPopover();

    const pill =
      document.getElementById("hud-audio-midi-pill") ||
      document.getElementById("hud-latency-pill");
    const rect = pill ? pill.getBoundingClientRect() : null;

    const pop = document.createElement("div");
    pop.className = "latency-popover";
    pop.id = "hud-latency-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-modal", "true");
    pop.setAttribute("aria-label", "Audio Latency and Buffer Control");

    const shown =
      typeof l.measuredMs === "number"
        ? l.measuredMs
        : typeof l.reportedMs === "number"
          ? l.reportedMs
          : null;
    const primary =
      typeof smoothed === "number" && !isNaN(smoothed)
        ? `${smoothed.toFixed(1)}ms`
        : typeof shown === "number" && !isNaN(shown)
          ? `${shown.toFixed(1)}ms`
          : "—";
    const bufferMs =
      typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 0;
    const sampleRate =
      typeof l.sampleRate === "number" && l.sampleRate > 0
        ? l.sampleRate
        : 48000;
    const bufferSamples = bufferMs
      ? Math.round((bufferMs / 1000) * sampleRate)
      : 0;
    const measuredFrames = l.measuredFrames || bufferSamples;
    const stalled = typeof l.lockMs === "number" && Math.abs(l.lockMs) > 50;
    const currentProf = l.profile || "balanced";
    const recom = l.recommendedProfile;

    // Native Oboe output bridge status (Phase A POC, ?bridge=1).
    const bridge = audioCore.outputBridge;
    const bSum = bridge ? bridge.getSummary() : null;
    let nativeSection = "";
    if (bridge && bSum && bSum.active && l.nativeBridge) {
      const bs = bSum.stats || {};
      const validNum = (v) => typeof v === "number" && !isNaN(v);
      const nativeLatStr = validNum(l.nativeLatencyMs)
        ? `${l.nativeLatencyMs.toFixed(1)} ms`
        : "0.0 ms";
      const nativeFillStr = validNum(l.nativeFillMs)
        ? `${l.nativeFillMs.toFixed(1)} ms`
        : "0.0 ms";
      nativeSection = `
          <div class="latency-device-section" id="latency-native-section">
            <div class="latency-profile-title">⚡ NATIVE OUTPUT (OBOE) — ACTIVE · POC v6</div>
            <div class="latency-pop-body">
              <div class="latency-pop-row"><span class="latency-pop-key">Stream latency (Oboe)</span><span class="latency-pop-val">${nativeLatStr}${l.estimated ? " (est.)" : ""}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Ring fill (queue)</span><span class="latency-pop-val">${nativeFillStr}${bs.prefilling ? " (building…)" : ""}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Buffer burst</span><span class="latency-pop-val">${bs.burst ? `${bs.burst} frames` : "—"}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Bridge round-trip</span><span class="latency-pop-val">${bSum.rttMs != null ? `${bSum.rttMs} ms` : "—"}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Xruns (underruns)</span><span class="latency-pop-val">${bs.xruns ?? 0}${bs.droppedFrames ? ` (+${bs.droppedFrames} drift frames)` : ""}</span></div>
            </div>
            <div class="latency-pop-reco">⚡ Audible path bypasses Chromium's ~45ms buffer — ${bSum.chunksSent} chunks shipped${bSum.droppedChunks ? `, ${bSum.droppedChunks} dropped during stalls` : ""}.</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-native-disable" title="Switch back to the WebView's own audio output path.">
                <span>■ SWITCH BACK TO WEB OUTPUT</span>
              </button>
            </div>
          </div>`;
    } else if (bridge && bSum && bSum.attempted && bSum.fallbackReason) {
      const diag =
        bSum.rttMs != null
          ? ` — bridge RTT ${bSum.rttMs} ms, ${bSum.droppedChunks} drops, ${bSum.chunksSent} sent`
          : "";
      nativeSection = `
          <div class="latency-device-section" id="latency-native-section">
            <div class="latency-profile-title">⚡ NATIVE OUTPUT (OBOE) · POC v6</div>
            <div class="latency-pop-reco">⚠️ Fell back to web path — ${escapeHtml(bSum.fallbackReason)}${diag}</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-native-enable" title="Try the native low-latency output again.">
                <span>⟳ RETRY NATIVE OUTPUT</span>
              </button>
            </div>
          </div>`;
    } else {
      nativeSection = `
          <div class="latency-device-section" id="latency-native-section">
            <div class="latency-profile-title">⚡ NATIVE OUTPUT (OBOE) · POC v6</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-native-enable" title="Streams the final mix to the native Oboe/AAudio engine, bypassing Chromium's ~45ms output buffer. Auto-restores the web path on any failure. Choice persists across launches.">
                <span>⚡ ENABLE NATIVE OUTPUT (POC)</span>
              </button>
            </div>
            <div class="latency-pop-reco">Bypasses Chromium's ~45ms buffer. Any failure falls back to the web path automatically.</div>
          </div>`;
    }

    // Measured key-to-sound: input delivery + JS dispatch + output path.
    const outputTotalMs =
      typeof (l.measuredMs ?? l.reportedMs) === "number" &&
      !isNaN(l.measuredMs ?? l.reportedMs)
        ? (l.measuredMs ?? l.reportedMs)
        : 0;
    const keyRow = (label, source) => {
      const st = latencyMeter.getStats(source);
      if (!st) {
        return `<div class="latency-pop-row"><span class="latency-pop-key">${label}</span><span class="latency-pop-val">— play a note first</span></div>`;
      }
      const delivery =
        typeof st.deliveryMs === "number" && !isNaN(st.deliveryMs)
          ? st.deliveryMs
          : null;
      const dispatch =
        typeof st.dispatchMs === "number" && !isNaN(st.dispatchMs)
          ? st.dispatchMs
          : 0;
      if (delivery === null) {
        const estTag = l.estimated ? " (est.)" : "";
        return `<div class="latency-pop-row"><span class="latency-pop-key">${label}</span><span class="latency-pop-val">${dispatch.toFixed(1)} js + ${outputTotalMs.toFixed(1)} out${estTag} · input untimestamped</span></div>`;
      }
      const estTag = l.estimated ? " (out est.)" : "";
      const parts = `${delivery.toFixed(1)} in + ${dispatch.toFixed(1)} js + ${outputTotalMs.toFixed(1)} out${estTag}`;
      const total = (delivery + dispatch + outputTotalMs).toFixed(1);
      return `<div class="latency-pop-row"><span class="latency-pop-key">${label}</span><span class="latency-pop-val">${total} ms — ${parts}</span></div>`;
    };

    const outputModeNote = describeOutputMode(
      rustBridge.telemetry?.audioDevice,
      rustBridge.telemetry,
    );
    const rows = [
      ["BUFFER PROFILE", l.profileLabel || "Balanced Studio"],
      ...(outputModeNote ? [["OUTPUT MODE", outputModeNote]] : []),
      [
        "OUTPUT PATH (buffer + output)",
        `${(typeof l.measuredMs === "number" && !isNaN(l.measuredMs) ? l.measuredMs : 7.6).toFixed(1)} ms${l.estimated ? " (browser est.)" : ""}`,
      ],
      ["SMOOTHED (10Hz avg)", primary],
      [
        "Base buffer (input side)",
        `${(typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 2.6).toFixed(1)} ms (${bufferSamples} samples @ ${(sampleRate / 1000).toFixed(1)} kHz)`,
      ],
      [
        "Negotiated buffer",
        measuredFrames > 0 ? `${measuredFrames} frames` : "—",
      ],
      [
        "Audio clock lock (drift)",
        typeof l.lockMs === "number" && !isNaN(l.lockMs)
          ? `${l.lockMs.toFixed(1)} ms`
          : "—",
      ],
      ["Engine state", l.state || "running"],
    ]
      .map(
        ([k, v]) => `
      <div class="latency-pop-row">
        <span class="latency-pop-key">${escapeHtml(k)}</span>
        <span class="latency-pop-val">${escapeHtml(v)}</span>
      </div>`,
      )
      .join("");

    pop.innerHTML = `
      <div class="latency-pop-head">
        <span>MIDI, LATENCY &amp; PERFORMANCE SETTINGS</span>
        <div class="latency-pop-head-actions">
          ${
            rustBridge.enabled
              ? `<button type="button" class="latency-pop-back-btn" id="hud-latency-native-back" title="Return to Native Rust Audio &amp; MIDI Cockpit">NATIVE AUDIO</button>`
              : ""
          }
          <button class="latency-pop-close" id="hud-latency-close" aria-label="Close" title="Close">${sgIcon("close", 14)}</button>
        </div>
      </div>
      <div class="latency-pop-columns">
        <!-- COLUMN 1: AUDIO ENGINE & HARDWARE OUTPUT -->
        <div class="latency-pop-col">
          <div class="latency-profile-section">
            <div class="latency-profile-title">BUFFER / LATENCY PROFILE</div>
            <div class="latency-profile-pills">
              <button class="latency-prof-btn ${currentProf === "ultra-low" ? "active" : ""}" data-profile="ultra-low" title="64–128 frames / Fastest response for dedicated audio interfaces">
                <span class="prof-title">STAGE ULTRA-LOW</span>
                <span class="prof-sub">≤128 frames</span>
              </button>
              <button class="latency-prof-btn ${currentProf === "balanced" ? "active" : ""}" data-profile="balanced" title="256 frames / Stable performance for general laptop audio">
                <span class="prof-title">BALANCED STUDIO</span>
                <span class="prof-sub">256 frames</span>
              </button>
              <button class="latency-prof-btn ${currentProf === "safe" ? "active" : ""}" data-profile="safe" title="512 frames / Maximum glitch-free headroom for heavy polyphony">
                <span class="prof-title">SAFE STAGE</span>
                <span class="prof-sub">512 frames</span>
              </button>
            </div>
          </div>
          <div class="latency-profile-section" id="latency-speaker-relief-section">
            <div class="latency-profile-title">SPEAKER RELIEF (OPT-IN · TABLET SPEAKERS)</div>
            ${(() => {
              const reliefMode = readSpeakerReliefMode();
              const routeName = rustBridge.telemetry?.audioRoute || "";
              const reliefActive = resolveSpeakerReliefActive(reliefMode, routeName);
              const showHint =
                typeof window !== "undefined" &&
                Boolean(window.__SOUNDGIG_ANDROID__) &&
                reliefMode === "off" &&
                localStorage.getItem("soundgig_speaker_relief_hint_dismissed") !== "1";
              return `
                ${
                  showHint
                    ? `<div class="latency-pop-reco" id="latency-speaker-relief-hint" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
                        <span>Crackle on built-in tablet speakers? Choose <b>AUTO</b> below (stays bypassed on USB DAC / PA / headphones).</span>
                        <button type="button" id="latency-btn-speaker-relief-hint-dismiss" aria-label="Dismiss speaker relief tip" style="flex:0 0 auto;background:transparent;border:none;color:inherit;cursor:pointer;font-size:14px;line-height:1;padding:2px 4px;">×</button>
                      </div>`
                    : ""
                }
                <div class="latency-profile-pills" role="group" aria-label="Speaker relief mode">
                  <button class="latency-prof-btn ${reliefMode === "off" ? "active" : ""}" data-speaker-relief-mode="off" type="button" aria-pressed="${reliefMode === "off"}" title="Bit-for-bit bypassed on all outputs (default for PA/headphones).">
                    <span class="prof-title">OFF</span>
                    <span class="prof-sub">Bypassed · PA / IEM</span>
                  </button>
                  <button class="latency-prof-btn ${reliefMode === "auto" ? "active" : ""}" data-speaker-relief-mode="auto" type="button" aria-pressed="${reliefMode === "auto"}" title="Enables 95 Hz HPF + -3 dB trim only on built-in speakers; bypassed on USB DAC / wired headphones.">
                    <span class="prof-title">AUTO</span>
                    <span class="prof-sub">Built-in only</span>
                  </button>
                  <button class="latency-prof-btn ${reliefMode === "on" ? "active" : ""}" data-speaker-relief-mode="on" type="button" aria-pressed="${reliefMode === "on"}" title="Always apply 95 Hz high-pass + -3 dB headroom trim.">
                    <span class="prof-title">ON</span>
                    <span class="prof-sub">95 Hz · −3 dB</span>
                  </button>
                </div>
                <div class="cache-usage-row" id="latency-speaker-relief-status">${
                  routeName
                    ? `Route: ${escapeHtml(routeName)} · ${reliefActive ? "Relief active" : "Bit-for-bit bypassed"}`
                    : `Status: ${reliefActive ? "Relief active" : reliefMode === "auto" ? "Waiting for built-in speaker route" : "Bit-for-bit bypassed"}`
                }</div>
              `;
            })()}
          </div>
          <div class="latency-pop-body" id="latency-pop-metrics">${rows}</div>
          ${
            recom
              ? `<div class="latency-pop-reco ${recom.isActive ? "reco-active" : ""}" id="latency-pop-reco">
                  ${
                    recom.isActive
                      ? "✔ Negotiated buffer matches this profile."
                      : `💡 Device negotiated ${measuredFrames} frames — closest: <b>${escapeHtml(recom.label)}</b>.`
                  }
                </div>`
              : ""
          }
          <div class="latency-pop-tip">
            <span id="latency-pop-tip-text">${
              stalled
                ? "⚠️ Audio clock stalled — play a note to re-lock."
                : l.pendingRestart
                  ? "🔄 Saved — buffer profile applies on next launch (no audio restart needed)."
                  : "🔹 Real latency = base buffer + OS output buffer."
            }</span>
          </div>

          <!-- MEASURED KEY-TO-SOUND -->
          <div class="latency-device-section" id="latency-inputs-section">
            <div class="latency-profile-title">🎹 KEY-TO-SOUND (MEASURED)</div>
            <div class="latency-pop-body">
              ${keyRow("MIDI key → sound", "midi")}
              ${keyRow("On-screen key → sound", "touch")}
              ${keyRow("QWERTY key → sound", "qwerty")}
            </div>
            <div class="latency-pop-reco">
              🎚 input delivery + JS dispatch + audio output path. Play the input you want measured.
            </div>
          </div>

          ${nativeSection}

          <!-- ACOUSTIC LOOPBACK BENCH -->
          <div class="latency-device-section" id="latency-loopback-section">
            <div class="latency-profile-title">🔊 ACOUSTIC LOOPBACK TEST</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-loopback" title="Plays clicks on the speaker and times when the microphone hears them. Speaker ON (~70% volume), headphones unplugged, quiet room.">
                <span>⚡ RUN SPEAKER→MIC TEST (~5s)</span>
              </button>
            </div>
            <div class="cache-usage-row" id="latency-loopback-status">Measures the REAL output path end to end.</div>
            <div class="latency-pop-reco">
              🔊 Result includes ~5–20 ms mic input depth on top of speaker latency.
            </div>
          </div>

          <!-- Audio Output Device -->
          <div class="latency-device-section" id="latency-device-section">
            <div class="latency-profile-title">🔈 AUDIO OUTPUT DEVICE</div>
            <select class="latency-device-select" id="latency-device-select">
              <option value="">Default</option>
            </select>
            <div class="latency-pop-reco">
              🔌 Select USB audio interface or wired output.
              ⚠️ Never use Bluetooth for live keyboards.
            </div>
          </div>

          <!-- Binaural Monitor -->
          <div class="latency-device-section" id="latency-spatial-section">
            <div class="latency-profile-title">🎧 BINAURAL MONITOR</div>
            <select class="latency-device-select" id="latency-spatial-select">
              <option value="off" selected>OFF (Dry Signal)</option>
            </select>
            <div class="latency-pop-reco">
              🎧 HRTF 3D spatial for headphones. Best with wired IEMs.
            </div>
          </div>
        </div>

        <!-- COLUMN 2: CONTROLLER & PERFORMANCE -->
        <div class="latency-pop-col">
          <!-- MIDI OUT & SYNC -->
          <div class="latency-device-section" id="latency-midi-section">
            <div class="latency-profile-title">🔌 MIDI OUT & SYNC</div>
            <div class="midi-out-popover-widget">
              <div class="midi-out-row">
                <label for="latency-midi-out-select" class="midi-out-label">
                  <span>OUTPUT PORTS:</span>
                  <span class="midi-out-subhint">Ctrl+Click for multi</span>
                </label>
                <select id="latency-midi-out-select" class="midi-out-select" title="Select MIDI Output Port(s)" multiple>
                  ${
                    midiManager.getMidiOutputList().length > 0
                      ? midiManager
                          .getMidiOutputList()
                          .map(
                            (o) =>
                              `<option value="${escapeAttr(o.id)}" ${midiManager.getSelectedMidiOutputs().some((s) => s.id === o.id) ? "selected" : ""}>${escapeHtml(o.name)}</option>`,
                          )
                          .join("")
                      : `<option value="" disabled>(No MIDI outputs detected)</option>`
                  }
                </select>
              </div>
              <div class="midi-out-controls-row">
                <div class="midi-out-row">
                  <label for="latency-midi-channel" class="midi-out-label">CHANNEL:</label>
                  <select id="latency-midi-channel" class="midi-out-select">
                    ${Array.from({ length: 16 }, (_, i) => `<option value="${escapeAttr(i)}" ${i === 0 ? "selected" : ""}>Ch ${i + 1}</option>`).join("")}
                  </select>
                </div>
                <div class="midi-out-row">
                  <label class="midi-out-label">CLOCK SYNC:</label>
                  <div class="midi-out-sync-row">
                    <button class="midi-clock-btn ${midiOutManager.clockRunning ? "active" : ""}" id="latency-btn-midi-clock" title="Toggle MIDI Clock Sync (Start/Stop sends MIDI Start/Stop)">
                      <span class="clock-led"></span>
                      <span>CLK</span>
                    </button>
                    <span class="midi-clock-bpm" id="latency-midi-clock-bpm">${this.bpm} BPM</span>
                  </div>
                </div>
              </div>
              <div class="midi-out-status ${midiManager.getSelectedMidiOutputs().length > 0 ? "has-output" : ""}" id="latency-midi-status">
                ${
                  midiManager.getSelectedMidiOutputs().length > 0
                    ? midiManager
                        .getSelectedMidiOutputs()
                        .map((o) => escapeHtml(o.name))
                        .join(", ")
                    : "No output selected"
                }
              </div>
            </div>
          </div>

          <!-- PERFORMANCE SETTINGS -->
          <div class="latency-device-section" id="latency-settings-section">
            <div class="latency-profile-title">⚙️ PERFORMANCE SETTINGS</div>
            <div class="settings-grid">
              <label class="settings-row">
                <span class="settings-label">Sustain Hold</span>
                <input type="range" class="settings-slider" id="settings-sustain-hold" min="3" max="30" step="1" value="${multiLayerEngine.settings.sustainHoldSec}">
                <span class="settings-val" id="settings-sustain-hold-val">${multiLayerEngine.settings.sustainHoldSec}s</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Sustain Tone</span>
                <input type="range" class="settings-slider" id="settings-sustain-decay" min="0.5" max="8" step="0.1" value="${multiLayerEngine.settings.sustainDecayTau}">
                <span class="settings-val" id="settings-sustain-decay-val">${(typeof multiLayerEngine.settings?.sustainDecayTau === "number" ? multiLayerEngine.settings.sustainDecayTau : 2.5).toFixed(1)}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Held Note Max</span>
                <input type="range" class="settings-slider" id="settings-held-note" min="2" max="60" step="1" value="${multiLayerEngine.settings.heldNoteSec}">
                <span class="settings-val" id="settings-held-note-val">${multiLayerEngine.settings.heldNoteSec}s</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Polyphony Cap</span>
                <input type="range" class="settings-slider" id="settings-polyphony" min="16" max="128" step="16" value="${multiLayerEngine.settings.polyphonyCap}">
                <span class="settings-val" id="settings-polyphony-val">${multiLayerEngine.settings.polyphonyCap}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Velocity</span>
                <input type="range" class="settings-slider" id="settings-velocity" min="1" max="127" step="1" value="${multiLayerEngine.settings.defaultVelocity}">
                <span class="settings-val" id="settings-velocity-val">${multiLayerEngine.settings.defaultVelocity}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Octave</span>
                <input type="range" class="settings-slider" id="settings-octave" min="1" max="7" step="1" value="${multiLayerEngine.settings.defaultOctave}">
                <span class="settings-val" id="settings-octave-val">C${multiLayerEngine.settings.defaultOctave}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Theme</span>
                <select class="latency-device-select settings-select" id="settings-theme">
                  <option value="dark" ${multiLayerEngine.settings.theme === "dark" ? "selected" : ""}>Dark</option>
                  <option value="light" ${multiLayerEngine.settings.theme === "light" ? "selected" : ""}>Light</option>
                </select>
              </label>
              <label class="settings-row">
                <span class="settings-label">Restore Tab</span>
                <input type="checkbox" class="settings-check" id="settings-tab-restore" ${multiLayerEngine.settings.tabRestore ? "checked" : ""}>
              </label>
            </div>
            <div class="latency-pop-reco">
              💾 Settings save instantly and persist across sessions.
            </div>
          </div>

          <!-- MAINTENANCE: SAMPLE CACHE -->
          <div class="latency-device-section" id="latency-maintenance-section">
            <div class="latency-profile-title">🧹 MAINTENANCE</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-clear-cache" title="Wipe the persistent sample cache (IndexedDB). Use if sounds go silent after long use — corrupted cached samples are healed automatically, but a full wipe forces a clean refetch.">
                <span>🗑 CLEAR SAMPLE CACHE</span>
              </button>
            </div>
            <div class="cache-usage-row" id="cache-usage-row">Checking cache usage…</div>
            <div class="latency-pop-reco">
              🛠 Fixes silent presets & clips without reinstalling.
            </div>
          </div>
        </div>
      </div>
    `;

    const popW = Math.min(860, Math.max(280, Math.round(window.innerWidth * 0.94)));
    const anchorBottom =
      rect && rect.height > 0 && rect.bottom < window.innerHeight - 180
        ? rect.bottom + 6
        : 52;
    const top = Math.max(
      8,
      Math.min(window.innerHeight - 220, Math.round(anchorBottom)),
    );
    const left = Math.max(8, Math.round((window.innerWidth - popW) / 2));
    pop.style.position = "fixed";
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
    pop.style.maxHeight = `${Math.max(200, window.innerHeight - top - 12)}px`;
    pop.style.zIndex = "10060";

    pop.addEventListener("click", (e) => e.stopPropagation());

    document.body.appendChild(pop);

    pop.querySelectorAll(".latency-prof-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const prof = btn.getAttribute("data-profile");
        if (prof) {
          audioCore.setLatencyProfile(prof);
          const newL = audioCore.measureLatency();
          this._renderLatencyPopover(newL, this._latencySmoothed);
        }
      });
    });

    pop.querySelectorAll("[data-speaker-relief-mode]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mode = btn.getAttribute("data-speaker-relief-mode") || "off";
        writeSpeakerReliefMode(mode);
        rustBridge.syncSpeakerReliefForRoute(rustBridge.telemetry?.audioRoute);
        this._renderLatencyPopover(l, this._latencySmoothed, true);
      });
    });

    pop.querySelector("#latency-btn-speaker-relief-hint-dismiss")?.addEventListener("click", (e) => {
      e.stopPropagation();
      try {
        localStorage.setItem("soundgig_speaker_relief_hint_dismissed", "1");
      } catch (_err) {}
      this._renderLatencyPopover(l, this._latencySmoothed, true);
    });

    pop
      .querySelector("#hud-latency-native-back")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        this._closeLatencyPopover();
        const anchor =
          document.getElementById("hud-audio-midi-pill") ||
          document.getElementById("hud-latency-pill");
        nativeAudioCockpit.open(anchor, "hardware");
      });

    pop.querySelector("#hud-latency-close")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._closeLatencyPopover();
    });

    // Acoustic loopback bench: real speaker→mic measurement of the output path.
    const loopBtn = pop.querySelector("#latency-btn-loopback");
    loopBtn?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const statusRow = pop.querySelector("#latency-loopback-status");
      if (statusRow)
        statusRow.innerText = "Starting… speaker ON, headphones unplugged.";
      loopBtn.disabled = true;
      const result = await runLoopbackBench({
        ctx: audioCore.ctx,
        onStatus: (m) => {
          if (statusRow) statusRow.innerText = m;
        },
      });
      loopBtn.disabled = false;
      if (statusRow) {
        statusRow.innerText = result.ok
          ? `✔ Loopback ${result.loopbackMs} ms median (spread ${result.spreadMs} ms, heard ${result.matched}/${result.clicks}). Speaker path ≈ ${Math.max(1, result.loopbackMs - 20)}–${Math.max(1, result.loopbackMs - 5)} ms.`
          : `✖ ${result.error}`;
      }
    });

    // Native Oboe bridge toggle. Lives here because APK launches carry no
    // query string - ?bridge=1 only works for dev/browser launches.
    pop
      .querySelector("#latency-btn-native-enable")
      ?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        btn.disabled = true;
        await audioCore.outputBridge.retryEnable();
        if (!pop.isConnected) return;
        const newL = audioCore.measureLatency();
        this._renderLatencyPopover(newL, this._latencySmoothed, true);
      });
    pop
      .querySelector("#latency-btn-native-disable")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        audioCore.outputBridge.disable();
        const newL = audioCore.measureLatency();
        this._renderLatencyPopover(newL, this._latencySmoothed, true);
      });

    // Sample cache maintenance: live usage readout + full IndexedDB wipe.
    const usageRow = pop.querySelector("#cache-usage-row");
    if (usageRow) {
      sampleCache.getStorageUsage().then((u) => {
        if (!usageRow.isConnected) return;
        const mb = ((u?.usageBytes || 0) / (1024 * 1024)).toFixed(1);
        const quotaMb = ((u?.quotaBytes || 0) / (1024 * 1024)).toFixed(0);
        usageRow.textContent = `Cache: ${mb} MB used of ${quotaMb} MB quota`;
      });
    }
    pop
      .querySelector("#latency-btn-clear-cache")
      ?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        btn.disabled = true;
        if (usageRow) usageRow.textContent = "Clearing cache…";
        try {
          await sampleCache.clearCache();
          if (
            typeof multiLayerEngine?.pcmEngine?.resetDecodedBuffers ===
            "function"
          ) {
            multiLayerEngine.pcmEngine.resetDecodedBuffers();
          }
          if (usageRow)
            usageRow.textContent =
              "✔ Cache cleared — sounds reload fresh on next preset select.";
        } catch (err) {
          if (usageRow)
            usageRow.textContent = "⚠ Cache clear failed — try again.";
        } finally {
          btn.disabled = false;
        }
      });

    // Populate output device list
    const deviceSelect = pop.querySelector("#latency-device-select");
    if (deviceSelect && audioCore.enumerateOutputDevices) {
      const currentSink = audioCore.currentSinkId;
      audioCore.enumerateOutputDevices().then((devices) => {
        if (!devices.length || !deviceSelect.isConnected) return;
        deviceSelect.innerHTML =
          `<option value="">Default</option>` +
          devices
            .map(
              (d) =>
                `<option value="${escapeAttr(d.deviceId)}" ${d.deviceId === currentSink ? "selected" : ""}>${escapeHtml(d.label || "Speaker " + d.deviceId.slice(0, 6))}</option>`,
            )
            .join("");
      });
      deviceSelect.addEventListener("change", (e) => {
        e.stopPropagation();
        let status = pop.querySelector("#latency-device-status");
        if (!status) {
          status = document.createElement("div");
          status.id = "latency-device-status";
          status.className = "latency-device-status";
          deviceSelect.insertAdjacentElement("afterend", status);
        }
        status.className = "latency-device-status is-reconnecting";
        status.textContent = "RECONNECTING";
        audioCore.setSinkId(deviceSelect.value).then((ok) => {
          status.className = `latency-device-status ${ok ? "is-ready" : "is-error"}`;
          status.textContent = ok ? "READY" : "RECONNECT FAILED";
          recordSessionEvent(
            "audio",
            ok ? "Audio output changed" : "Audio output reconnect failed",
            { deviceId: deviceSelect.value, ok },
          );
        });
      });
    }

    // Populate spatial environment list
    const spatialSelect = pop.querySelector("#latency-spatial-select");
    if (spatialSelect && audioCore.getSpatialEnvironments) {
      const envs = audioCore.getSpatialEnvironments();
      const currentEnv = audioCore.getCurrentSpatialEnv();
      if (envs.length) {
        spatialSelect.innerHTML = envs
          .map(
            (env) =>
              `<option value="${escapeAttr(env.id)}" ${env.id === currentEnv ? "selected" : ""}>${escapeHtml(env.name)}</option>`,
          )
          .join("");
      }
      spatialSelect.addEventListener("change", (e) => {
        e.stopPropagation();
        audioCore.setSpatialEnvironment(spatialSelect.value);
      });
    }

    // MIDI OUT popover controls
    const midiOutSelectPop = pop.querySelector("#latency-midi-out-select");
    midiOutSelectPop?.addEventListener("change", (e) => {
      e.stopPropagation();
      const selected = Array.from(e.target.selectedOptions)
        .map((o) => o.value)
        .filter(Boolean);
      midiManager.clearMidiOutputs();
      selected.forEach((id, i) => midiManager.selectMidiOutput(id, i > 0));
      const statusEl = pop.querySelector("#latency-midi-status");
      if (statusEl) {
        const hasOut = midiManager.getSelectedMidiOutputs().length > 0;
        statusEl.textContent = hasOut
          ? midiManager
              .getSelectedMidiOutputs()
              .map((o) => escapeHtml(o.name))
              .join(", ")
          : "No output selected";
        statusEl.classList.toggle("has-output", hasOut);
      }
    });

    const midiChannelSelectPop = pop.querySelector("#latency-midi-channel");
    if (midiChannelSelectPop) {
      midiChannelSelectPop.value = String(midiOutManager.channel || 0);
      midiChannelSelectPop.addEventListener("change", (e) => {
        e.stopPropagation();
        midiOutManager.channel = parseInt(e.target.value, 10) || 0;
      });
    }

    const midiClockBtn = pop.querySelector("#latency-btn-midi-clock");
    midiClockBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (midiOutManager.clockRunning) {
        midiOutManager.stopClock();
      } else {
        midiOutManager.startClock(this.bpm);
      }
      this.syncToolsIndicator();
      midiClockBtn.classList.toggle("active", midiOutManager.clockRunning);
    });

    // Settings sliders
    const bindSlider = (id, valId, key, fmt) => {
      const slider = pop.querySelector(`#${id}`);
      const valEl = pop.querySelector(`#${valId}`);
      if (!slider) return;
      slider.addEventListener("input", (e) => {
        const v = parseFloat(e.target.value);
        multiLayerEngine.updateSetting(key, v);
        if (valEl) valEl.textContent = fmt(v);
      });
    };
    bindSlider(
      "settings-sustain-hold",
      "settings-sustain-hold-val",
      "sustainHoldSec",
      (v) => `${v}s`,
    );
    bindSlider(
      "settings-sustain-decay",
      "settings-sustain-decay-val",
      "sustainDecayTau",
      (v) => v.toFixed(1),
    );
    bindSlider(
      "settings-held-note",
      "settings-held-note-val",
      "heldNoteSec",
      (v) => `${v}s`,
    );
    bindSlider(
      "settings-polyphony",
      "settings-polyphony-val",
      "polyphonyCap",
      (v) => `${v}`,
    );
    bindSlider(
      "settings-velocity",
      "settings-velocity-val",
      "defaultVelocity",
      (v) => `${v}`,
    );
    bindSlider(
      "settings-octave",
      "settings-octave-val",
      "defaultOctave",
      (v) => `C${v}`,
    );

    // Theme select
    const themeSelect = pop.querySelector("#settings-theme");
    if (themeSelect) {
      themeSelect.addEventListener("change", (e) => {
        e.stopPropagation();
        multiLayerEngine.updateSetting("theme", e.target.value);
      });
    }

    // Tab restore checkbox
    const tabRestoreCheck = pop.querySelector("#settings-tab-restore");
    if (tabRestoreCheck) {
      tabRestoreCheck.addEventListener("change", (e) => {
        e.stopPropagation();
        multiLayerEngine.updateSetting("tabRestore", e.target.checked);
      });
    }
  }

  openLayerPickerSheet() {
    if (typeof document === "undefined") return;
    let overlay = document.getElementById("hud-layer-picker-sheet");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "hud-layer-picker-sheet";
      overlay.className = "triton-search-sheet-backdrop";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Choose 2nd Layer / Pad Sound");
      document.body.appendChild(overlay);
    }

    const catalog = getLayerPickerCatalog();
    const activeLayerBank =
      multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
    const activeItem = catalog.find((item) => item.id === activeLayerBank);
    let activeTab = activeItem?.tabId || "warm_pads";
    let query = "";

    const isLayerOn =
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false);

    overlay.innerHTML = `
      <div class="triton-search-sheet-panel hud-layer-picker-panel" id="hud-layer-picker-panel">
        <div class="triton-search-sheet-titlebar">
          <div class="triton-search-sheet-heading">
            <span class="triton-search-sheet-badge-ico" aria-hidden="true">${sgIcon("layers", 13)}</span>
            <span class="triton-search-sheet-title">2ND LAYER &amp; PAD PICKER</span>
            <span class="triton-search-sheet-subtitle">Blend an ambient pad, strings, or synth beneath your main patch</span>
          </div>
          <div class="triton-search-sheet-titlebar-right">
            <span class="triton-sheet-count" id="hud-layer-sheet-count"></span>
            <button type="button" class="hud-layer-sheet-pad-btn ${isLayerOn ? "active" : ""}" id="hud-layer-sheet-pad-toggle" aria-pressed="${isLayerOn ? "true" : "false"}" title="Toggle 2nd Layer / Pad On or Off">${isLayerOn ? "PAD ON" : "PAD OFF"}</button>
            <button type="button" class="triton-sheet-close" id="hud-layer-sheet-close" aria-label="Close pad picker" title="Close (Esc)">${sgIcon("close", 14)}</button>
          </div>
        </div>
        <div class="triton-search-sheet-header">
          <div class="triton-search-sheet-input-wrap">
            <span class="search-ico" aria-hidden="true">${sgIcon("search", 14)}</span>
            <input type="text" inputmode="search" id="hud-layer-sheet-input" class="triton-sheet-input" placeholder="Search pads, strings, organs & layers…" value="" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" />
            <button type="button" class="triton-search-clear" id="hud-layer-sheet-clear" aria-label="Clear layer search" title="Clear search">${sgIcon("close", 12)}</button>
          </div>
        </div>
        <div class="triton-sheet-cats" role="tablist" aria-label="Layer sound categories">
          ${LAYER_PICKER_TABS.map(
            (tab) => `
            <button type="button" class="triton-sheet-cat ${activeTab === tab.id ? "active" : ""}" data-layer-tab="${escapeAttr(tab.id)}" aria-pressed="${activeTab === tab.id ? "true" : "false"}">${escapeHtml(tab.label)}</button>
          `,
          ).join("")}
        </div>
        <div class="hud-layer-picker-grid" id="hud-layer-sheet-results" role="listbox" aria-label="2nd Layer instruments"></div>
      </div>
    `;

    const layerOpenedAt = Date.now();
    overlay.style.pointerEvents = "";
    overlay.classList.add("open");

    const panel = document.getElementById("hud-layer-picker-panel");
    const input = document.getElementById("hud-layer-sheet-input");
    const clearBtn = document.getElementById("hud-layer-sheet-clear");
    const closeBtn = document.getElementById("hud-layer-sheet-close");
    const countEl = document.getElementById("hud-layer-sheet-count");
    const padToggleBtn = document.getElementById("hud-layer-sheet-pad-toggle");
    const resultsEl = document.getElementById("hud-layer-sheet-results");

    animateDrawerIn(overlay, panel);

    const syncViewportHeight = () => {
      if (!panel) return;
      const vh = window.visualViewport?.height || window.innerHeight || 600;
      panel.style.maxHeight = `${Math.max(180, Math.floor(vh - 16))}px`;
    };
    syncViewportHeight();

    let isClosing = false;
    const closeSheet = () => {
      if (isClosing) return;
      isClosing = true;
      query = "";
      if (input) input.value = "";
      clearBtn?.classList.remove("visible");
      input?.blur();
      if (this._layerPickerCleanup) {
        this._layerPickerCleanup();
        this._layerPickerCleanup = null;
      }
      animateDrawerOut(overlay, panel, () => {
        overlay.style.pointerEvents = "";
        overlay.classList.remove("open");
      });
    };

    const pickLayer = (bankId) => {
      if (!bankId) return;
      multiLayerEngine.setDualLayerInstrument(bankId);
      if (this.isPadSound(bankId)) {
        multiLayerEngine.togglePadDucking(true);
      }
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      announceStatus(`Second layer set to ${getLayerSoundbankName(bankId)}`);
      closeSheet();
    };

    const renderResults = (animateDir = null) => {
      const q = query.trim().toLowerCase();
      const filtered = catalog.filter((item) => {
        if (activeTab !== "all" && item.tabId !== activeTab) return false;
        if (!q) return true;
        return (
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.tabLabel.toLowerCase().includes(q)
        );
      });
      if (countEl) {
        countEl.textContent = `${filtered.length}`;
      }
      if (!resultsEl) return;
      if (!filtered.length) {
        resultsEl.innerHTML = `<div class="triton-sheet-empty">
          <span class="triton-sheet-empty-ico" aria-hidden="true">${sgIcon("search", 22)}</span>
          <div class="triton-sheet-empty-title">No matching pad or layer sounds</div>
          <div class="triton-sheet-empty-sub">Try searching by texture (e.g. Pad, Choir, Strings) or choose another tab.</div>
        </div>`;
        return;
      }
      const currentId = multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
      resultsEl.innerHTML = filtered
        .map((item) => {
          const tone = getPatchTone(`${item.tabLabel || ""} ${item.category || ""} ${item.name || ""}`);
          const isActive = item.id === currentId;
          return `
          <button type="button" class="hud-layer-tile ${isActive ? "active" : ""}" data-cat-tone="${tone}" data-layer-id="${escapeAttr(item.id)}" role="option" aria-selected="${isActive ? "true" : "false"}" title="${escapeAttr(item.name)}">
            <span class="hud-layer-tile-ico" aria-hidden="true">${sgIcon(getPatchToneIcon(tone), 12)}</span>
            <span class="hud-layer-tile-body">
              <span class="hud-layer-tile-name">${highlightMatchHtml(item.name, query)}</span>
              <span class="hud-layer-tile-cat">${escapeHtml(item.tabLabel)}</span>
            </span>
            ${isActive ? `<span class="sg-active-dot" aria-hidden="true"></span>` : ""}
          </button>
        `;
        })
        .join("");
      if (animateDir === "open") {
        animateGridRipple(resultsEl, ".hud-layer-tile", 20);
      } else if (typeof animateDir === "number") {
        animateGridDirectionalSweep(resultsEl, animateDir, ".hud-layer-tile", 24);
      }
    };

    renderResults("open");

    padToggleBtn?.addEventListener("click", () => {
      const nextActive = !multiLayerEngine.isDualLayerActive;
      multiLayerEngine.setDualLayerEnabled(nextActive);
      padToggleBtn.classList.toggle("active", nextActive);
      padToggleBtn.setAttribute("aria-pressed", nextActive ? "true" : "false");
      padToggleBtn.textContent = nextActive ? "PAD ON" : "PAD OFF";
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      announceStatus(
        nextActive ? "Second sound layer enabled" : "Second sound layer disabled",
      );
    });

    input?.addEventListener("input", (e) => {
      query = e.target.value;
      clearBtn?.classList.toggle("visible", !!query.trim());
      renderResults();
    });

    input?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSheet();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const first = resultsEl?.querySelector(".hud-layer-tile");
        if (first) pickLayer(first.getAttribute("data-layer-id"));
      }
    });

    clearBtn?.addEventListener("click", () => {
      query = "";
      if (input) {
        input.value = "";
        input.focus();
      }
      clearBtn.classList.remove("visible");
      renderResults();
    });

    closeBtn?.addEventListener("click", closeSheet);

    const layerCatBtns = Array.from(overlay.querySelectorAll(".triton-sheet-cat"));
    layerCatBtns.forEach((btn, idx) => {
      btn.addEventListener("click", () => {
        const prevIdx = layerCatBtns.findIndex((b) => b.classList.contains("active"));
        const dir = idx >= prevIdx ? 1 : -1;
        activeTab = btn.getAttribute("data-layer-tab") || "warm_pads";
        layerCatBtns.forEach((b) => {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-pressed", active ? "true" : "false");
        });
        if (window.matchMedia?.("(pointer: coarse)")?.matches) {
          input?.blur();
        }
        renderResults(dir);
      });
    });

    resultsEl?.addEventListener("click", (e) => {
      const tile = e.target.closest?.(".hud-layer-tile");
      if (tile) pickLayer(tile.getAttribute("data-layer-id"));
    });

    const onBackdropClick = (e) => {
      if (Date.now() - layerOpenedAt < 260) return;
      if (e.target === overlay) closeSheet();
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSheet();
      }
    };
    overlay.addEventListener("click", onBackdropClick);
    window.addEventListener("keydown", onKeyDown);
    window.visualViewport?.addEventListener("resize", syncViewportHeight);

    this._layerPickerCleanup = () => {
      overlay.removeEventListener("click", onBackdropClick);
      window.removeEventListener("keydown", onKeyDown);
      window.visualViewport?.removeEventListener("resize", syncViewportHeight);
    };

    if (shouldAutoFocusSearchInput()) {
      requestAnimationFrame(() => input?.focus());
    }
  }

  openSoundPickerSheet() {
    if (typeof document === "undefined") return;
    let overlay = document.getElementById("hud-sound-picker-sheet");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "hud-sound-picker-sheet";
      overlay.className = "triton-search-sheet-backdrop";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Choose Active Sound or Performance Preset");
      document.body.appendChild(overlay);
    }

    const baseGroups = this.getPerformancePresetGroups();
    const savedSplits = splitPresetStore.getAll();
    const groups =
      savedSplits.length > 0
        ? [
            ...baseGroups,
            {
              label: "SAVED SPLITS",
              items: savedSplits.map((p) => ({
                id: `split_user:${p.id}`,
                name: p.name,
              })),
            },
          ]
        : baseGroups;
    const tabs = [
      { id: "all", label: "ALL" },
      { id: "recent", label: "RECENT" },
      { id: "fav", label: "FAV" },
      ...groups.map((g, idx) => ({
        id: `grp_${idx}`,
        label: g.label.replace(/^[^\w]+/, "").trim() || g.label,
      })),
    ];
    const items = [];
    groups.forEach((g, idx) => {
      const tabId = `grp_${idx}`;
      const tabLabel = g.label.replace(/^[^\w]+/, "").trim() || g.label;
      for (const s of g.items || []) {
        items.push({ id: s.id, name: s.name, tabId, tabLabel });
      }
    });

    const activeSoundId = this.getActiveSoundId();
    const readSoundIds = (key) => {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) || "[]");
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    };
    const recentIds = readSoundIds("soundgig_recent_sounds_v1");
    const favoriteIds = readSoundIds("soundgig_favorite_sounds_v1");
    const savedTabLabel = (() => {
      try {
        return localStorage.getItem("soundgig_sound_picker_group") || "";
      } catch {
        return "";
      }
    })();
    const restoredTab = tabs.find(
      (t) => t.id === savedTabLabel || t.label === savedTabLabel,
    );
    let activeTab = restoredTab ? restoredTab.id : "all";
    let query = "";

    overlay.innerHTML = `
      <div class="triton-search-sheet-panel hud-layer-picker-panel" id="hud-sound-picker-panel">
        <div class="triton-search-sheet-titlebar">
          <div class="triton-search-sheet-heading">
            <span class="triton-search-sheet-badge-ico" aria-hidden="true">${sgIcon("music", 13)}</span>
            <span class="triton-search-sheet-title">PERFORMANCE SOUNDS</span>
            <span class="triton-search-sheet-subtitle">Quick-switch Combis, Splits, Pianos, EPs &amp; Synths</span>
          </div>
          <div class="triton-search-sheet-titlebar-right">
            <span class="triton-sheet-count" id="hud-sound-sheet-count"></span>
            <button type="button" class="triton-sheet-close" id="hud-sound-sheet-close" aria-label="Close sound picker" title="Close (Esc)">${sgIcon("close", 14)}</button>
          </div>
        </div>
        <div class="triton-search-sheet-header">
          <div class="triton-search-sheet-input-wrap">
            <span class="search-ico" aria-hidden="true">${sgIcon("search", 14)}</span>
            <input type="text" inputmode="search" id="hud-sound-sheet-input" class="triton-sheet-input" placeholder="Search combis, splits, pianos, EPs, pads & synths…" value="" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" />
            <button type="button" class="triton-search-clear" id="hud-sound-sheet-clear" aria-label="Clear sound search" title="Clear search">${sgIcon("close", 12)}</button>
          </div>
        </div>
        <div class="triton-sheet-cats" role="tablist" aria-label="Sound categories">
          ${tabs
            .map(
              (tab) => `
            <button type="button" class="triton-sheet-cat ${activeTab === tab.id ? "active" : ""}" data-sound-tab="${escapeAttr(tab.id)}" aria-pressed="${activeTab === tab.id ? "true" : "false"}">${escapeHtml(tab.label)}</button>
          `,
            )
            .join("")}
        </div>
        <div class="hud-layer-picker-grid" id="hud-sound-sheet-results" role="listbox" aria-label="Performance sounds and presets"></div>
      </div>
    `;

    const soundOpenedAt = Date.now();
    overlay.style.pointerEvents = "";
    overlay.classList.add("open");

    const panel = document.getElementById("hud-sound-picker-panel");
    const input = document.getElementById("hud-sound-sheet-input");
    const clearBtn = document.getElementById("hud-sound-sheet-clear");
    const closeBtn = document.getElementById("hud-sound-sheet-close");
    const countEl = document.getElementById("hud-sound-sheet-count");
    const resultsEl = document.getElementById("hud-sound-sheet-results");

    animateDrawerIn(overlay, panel);

    const syncViewportHeight = () => {
      if (!panel) return;
      const vh = window.visualViewport?.height || window.innerHeight || 600;
      panel.style.maxHeight = `${Math.max(180, Math.floor(vh - 16))}px`;
    };
    syncViewportHeight();

    let isClosing = false;
    const closeSheet = () => {
      if (isClosing) return;
      isClosing = true;
      query = "";
      if (input) input.value = "";
      clearBtn?.classList.remove("visible");
      input?.blur();
      if (this._soundPickerCleanup) {
        this._soundPickerCleanup();
        this._soundPickerCleanup = null;
      }
      animateDrawerOut(overlay, panel, () => {
        overlay.style.pointerEvents = "";
        overlay.classList.remove("open");
      });
    };

    const pickSound = (soundId) => {
      if (!soundId) return;
      try {
        const key = "soundgig_recent_sounds_v1";
        const parsed = JSON.parse(localStorage.getItem(key) || "[]");
        const recent = Array.isArray(parsed) ? parsed : [];
        localStorage.setItem(
          key,
          JSON.stringify([soundId, ...recent.filter((id) => id !== soundId)].slice(0, 12)),
        );
      } catch {}
      this.applySelectedSound(soundId);
      const perfSel = document.getElementById("hud-perf-select");
      if (perfSel) perfSel.value = soundId;
      this.syncSoundDisplay();
      announceStatus(`Preset loaded: ${this.getActiveSoundName()}`);
      closeSheet();
    };

    const renderResults = (animateDir = null) => {
      const q = query.trim().toLowerCase();
      let visibleItems = items;
      if (activeTab === "recent") {
        visibleItems = recentIds
          .map((id) => items.find((item) => item.id === id))
          .filter(Boolean);
      } else if (activeTab === "fav") {
        visibleItems = favoriteIds
          .map((id) => items.find((item) => item.id === id))
          .filter(Boolean);
      }
      const filtered = visibleItems.filter((item) => {
        if (
          !["all", "recent", "fav"].includes(activeTab) &&
          item.tabId !== activeTab
        ) {
          return false;
        }
        if (!q) return true;
        const tone = getPatchTone(`${item.tabLabel || ""} ${item.name || ""}`);
        const keywordText =
          tone === "piano" ? "piano grand keyboard" :
          tone === "ep" ? "electric piano ep rhodes wurlitzer" :
          tone === "synth" ? "synth lead pad polysynth" :
          tone === "strings" ? "strings ensemble violin cello" :
          tone === "brass" ? "brass horn trumpet sax" :
          tone === "guitar" ? "guitar electric acoustic lead" :
          tone === "bass" ? "bass sub low" :
          tone === "organ" ? "organ drawbar church" :
          tone === "choir" ? "choir vocal voice" :
          tone === "pad" ? "pad ambient swell" :
          tone === "lead" ? "lead solo shred" :
          tone === "rhythm" ? "rhythm groove drums" :
          tone;
        return (
          item.name.toLowerCase().includes(q) ||
          item.tabLabel.toLowerCase().includes(q) ||
          keywordText.toLowerCase().includes(q)
        );
      });
      if (countEl) countEl.textContent = `${filtered.length}`;
      if (!resultsEl) return;
      if (!filtered.length) {
        resultsEl.innerHTML = `<div class="triton-sheet-empty">
          <span class="triton-sheet-empty-ico" aria-hidden="true">${sgIcon("search", 22)}</span>
          <div class="triton-sheet-empty-title">No matching sounds or presets</div>
          <div class="triton-sheet-empty-sub">Try another search term or tap ALL to view every preset.</div>
        </div>`;
        return;
      }
      const currentId = this.getActiveSoundId() || activeSoundId;
      resultsEl.innerHTML = filtered
        .map((item) => {
          const tone = getPatchTone(`${item.tabLabel || ""} ${item.name || ""}`);
          const isActive = item.id === currentId;
          return `
          <button type="button" class="hud-layer-tile ${isActive ? "active" : ""}" data-cat-tone="${tone}" data-sound-id="${escapeAttr(item.id)}" role="option" aria-selected="${isActive ? "true" : "false"}" title="${escapeAttr(item.name)}">
            <span class="hud-layer-tile-ico" aria-hidden="true">${sgIcon(getPatchToneIcon(tone), 12)}</span>
            <span class="hud-layer-tile-body">
              <span class="hud-layer-tile-name">${highlightMatchHtml(item.name, query)}</span>
              <span class="hud-layer-tile-cat">${escapeHtml(item.tabLabel)}</span>
            </span>
            ${isActive ? `<span class="sg-active-dot" aria-hidden="true"></span>` : ""}
            <span class="hud-sound-favorite ${favoriteIds.includes(item.id) ? "active" : ""}" data-favorite-id="${escapeAttr(item.id)}" aria-hidden="true">${favoriteIds.includes(item.id) ? "★" : "☆"}</span>
          </button>
        `;
        })
        .join("");
      if (animateDir === "open") {
        animateGridRipple(resultsEl, ".hud-layer-tile", 20);
      } else if (typeof animateDir === "number") {
        animateGridDirectionalSweep(resultsEl, animateDir, ".hud-layer-tile", 24);
      }
    };

    renderResults("open");

    input?.addEventListener("input", (e) => {
      query = e.target.value;
      clearBtn?.classList.toggle("visible", !!query.trim());
      renderResults();
    });

    input?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSheet();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const first = resultsEl?.querySelector(".hud-layer-tile");
        if (first) pickSound(first.getAttribute("data-sound-id"));
      }
    });

    clearBtn?.addEventListener("click", () => {
      query = "";
      if (input) {
        input.value = "";
        input.focus();
      }
      clearBtn.classList.remove("visible");
      renderResults();
    });

    closeBtn?.addEventListener("click", closeSheet);

    const soundCatBtns = Array.from(overlay.querySelectorAll(".triton-sheet-cat"));
    soundCatBtns.forEach((btn, idx) => {
      btn.addEventListener("click", () => {
        const prevIdx = soundCatBtns.findIndex((b) => b.classList.contains("active"));
        const dir = idx >= prevIdx ? 1 : -1;
        activeTab = btn.getAttribute("data-sound-tab") || "all";
        const matchedTab = tabs.find((t) => t.id === activeTab);
        try {
          localStorage.setItem(
            "soundgig_sound_picker_group",
            matchedTab ? (matchedTab.id === "all" ? "all" : matchedTab.label) : "all",
          );
        } catch {
          // Ignore storage quota / private mode errors
        }
        if (activeTab.startsWith("grp_")) {
          setHudLastPresetGroupIndex(
            Math.max(0, Number(activeTab.slice(4)) || 0),
          );
        }
        soundCatBtns.forEach((b) => {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-pressed", active ? "true" : "false");
        });
        if (window.matchMedia?.("(pointer: coarse)")?.matches) {
          input?.blur();
        }
        renderResults(dir);
      });
    });

    resultsEl?.addEventListener("click", (e) => {
      const fav = e.target?.closest?.("[data-favorite-id]");
      if (fav) {
        e.preventDefault();
        e.stopPropagation();
        const id = fav.getAttribute("data-favorite-id");
        const next = favoriteIds.includes(id)
          ? favoriteIds.filter((x) => x !== id)
          : [id, ...favoriteIds];
        try {
          localStorage.setItem("soundgig_favorite_sounds_v1", JSON.stringify(next.slice(0, 32)));
        } catch {}
        favoriteIds.splice(0, favoriteIds.length, ...next);
        renderResults();
        return;
      }
      const tile = e.target.closest?.(".hud-layer-tile");
      if (tile) pickSound(tile.getAttribute("data-sound-id"));
    });

    const onBackdropClick = (e) => {
      if (Date.now() - soundOpenedAt < 260) return;
      if (e.target === overlay) closeSheet();
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSheet();
      }
    };
    overlay.addEventListener("click", onBackdropClick);
    window.addEventListener("keydown", onKeyDown);
    window.visualViewport?.addEventListener("resize", syncViewportHeight);

    this._soundPickerCleanup = () => {
      overlay.removeEventListener("click", onBackdropClick);
      window.removeEventListener("keydown", onKeyDown);
      window.visualViewport?.removeEventListener("resize", syncViewportHeight);
    };

    if (shouldAutoFocusSearchInput()) {
      requestAnimationFrame(() => input?.focus());
    }
  }

  _closeLatencyPopover() {
    const pop = document.getElementById("hud-latency-popover");
    if (pop) pop.remove();
  }

  _closeSystemPopover() {
    const pop = document.getElementById("hud-system-popover");
    if (pop) pop.remove();
    const toggle = document.getElementById("btn-hud-system-popover");
    if (toggle) {
      toggle.setAttribute("aria-expanded", "false");
      toggle.classList.remove("active");
    }
    if (this._systemPopoverCleanup) {
      this._systemPopoverCleanup();
      this._systemPopoverCleanup = null;
    }
  }

  _renderSystemPopover() {
    this._closeSystemPopover();
    this._closeLatencyPopover();

    const toggle = document.getElementById("btn-hud-system-popover");
    if (!toggle) return;
    toggle.setAttribute("aria-expanded", "true");
    toggle.classList.add("active");

    const popW = Math.min(280, Math.max(220, Math.round(window.innerWidth * 0.3)));
    const rect = toggle.getBoundingClientRect();
    const isHiddenDrawer = rect.width === 0 && rect.height === 0;
    const top = isHiddenDrawer ? 60 : rect.bottom + 4;
    const rawRight = isHiddenDrawer ? 16 : Math.max(8, window.innerWidth - rect.right);
    const right = Math.min(rawRight, Math.max(8, window.innerWidth - popW - 8));

    const isLiveSafety = isLiveGigSafety();
    const stageLocked = isStageLocked();

    const pop = document.createElement("div");
    pop.className = "hud-system-popover";
    pop.id = "hud-system-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-modal", "true");
    pop.setAttribute("aria-label", "System Controls");
    const maxH = Math.max(200, window.innerHeight - top - 12);
    pop.style.cssText = `
      position: fixed;
      top: ${top}px;
      right: ${right}px;
      z-index: 10060;
      width: ${popW}px;
      max-height: ${maxH}px;
      overflow: hidden;
    `;

    pop.innerHTML = `
      <div class="hud-system-popover-panel">
        <div class="hud-system-popover-header">
          <span class="hud-system-popover-title">SYSTEM CONTROLS</span>
          <button type="button" class="hud-system-popover-close" aria-label="Close" title="Close (Esc)">${sgIcon("close", 14)}</button>
        </div>
        <div class="hud-system-popover-body">
          <div class="hud-system-popover-section">
            <div class="hud-system-popover-row">
              <span class="hud-system-popover-label">Live Gig Safety</span>
              <button type="button" class="hud-system-popover-toggle ${isLiveSafety ? "active" : ""}" id="sys-live-safety-toggle" aria-pressed="${isLiveSafety ? "true" : "false"}" title="${isLiveSafety ? "Disable Live Gig Safety" : "Enable Live Gig Safety"}" data-on="ON" data-off="OFF"></button>
            </div>
            <div class="hud-system-popover-row">
              <span class="hud-system-popover-label">Stage Lock</span>
              <button type="button" class="hud-system-popover-toggle ${stageLocked ? "active" : ""}" id="sys-stage-lock-toggle" aria-pressed="${stageLocked ? "true" : "false"}" title="${stageLocked ? "Disable Stage Lock" : "Enable Stage Lock"}" data-on="ON" data-off="OFF"></button>
            </div>
          </div>
          <div class="hud-system-popover-divider"></div>
          <div class="hud-system-popover-section">
            <button type="button" class="hud-system-popover-btn" id="sys-health-btn">
              <span class="hud-system-popover-btn-icon">${sgIcon("synth", 14)}</span>
              <span class="hud-system-popover-btn-text">Performance Health Dashboard</span>
              <span class="hud-system-popover-btn-chevron">${sgIcon("chevronRight", 12)}</span>
            </button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(pop);

    const openedAt = Date.now();
    pop.style.opacity = "1";
    pop.style.pointerEvents = "auto";
    pop.classList.add("open");

    const panel = pop.querySelector(".hud-system-popover-panel");
    animateDrawerIn(pop, panel);

    const onDocClick = (e) => {
      if (Date.now() - openedAt < 200) return;
      const target = e.target;
      if (target instanceof Node && !pop.contains(target) && !toggle.contains(target)) {
        this._closeSystemPopover();
      }
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this._closeSystemPopover();
      }
    };

    document.addEventListener("click", onDocClick);
    window.addEventListener("keydown", onKeyDown);

    const closeBtn = pop.querySelector(".hud-system-popover-close");
    closeBtn?.addEventListener("click", () => this._closeSystemPopover());

    // Live Gig Safety toggle
    const safetyToggle = pop.querySelector("#sys-live-safety-toggle");
    safetyToggle?.addEventListener("click", () => {
      const enabled = !isLiveGigSafety();
      setLiveGigSafety(enabled);
      this.syncLiveGigSafety();
      this.syncStageLockButton();
      safetyToggle.classList.toggle("active", enabled);
      safetyToggle.setAttribute("aria-pressed", enabled ? "true" : "false");
      announceStatus(
        enabled
          ? "Live Gig Safety enabled — destructive controls locked"
          : "Live Gig Safety disabled — Stage Lock remains enabled",
      );
      this._closeSystemPopover();
    });

    // Stage Lock toggle
    const lockToggle = pop.querySelector("#sys-stage-lock-toggle");
    lockToggle?.addEventListener("click", () => {
      const locked = !isStageLocked();
      setStageLocked(locked);
      this.syncStageLockButton();
      lockToggle.classList.toggle("active", locked);
      lockToggle.setAttribute("aria-pressed", locked ? "true" : "false");
      announceStatus(
        locked
          ? "Stage Lock enabled — editing buttons frozen"
          : "Stage Lock disabled",
      );
      this._closeSystemPopover();
    });

    // Health Dashboard button
    const healthBtn = pop.querySelector("#sys-health-btn");
    healthBtn?.addEventListener("click", () => {
      this.healthModal?.open();
      this._closeSystemPopover();
    });

    this._systemPopoverCleanup = () => {
      document.removeEventListener("click", onDocClick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }

  _toggleVolumePopover(anchorEl) {
    let pop = document.getElementById("hud-volume-popover");
    const closePop = () => {
      if (!pop) return;
      pop.classList.remove("open");
      document.getElementById("hud-vol-pop-trigger")?.setAttribute("aria-expanded", "false");
      document.getElementById("hud-master-vol-val")?.setAttribute("aria-expanded", "false");
    };
    if (!pop) {
      pop = document.createElement("div");
      pop.id = "hud-volume-popover";
      pop.className = "hud-volume-popover";
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", "Master Volume");
      const cur = Math.round(Number(multiLayerEngine.settings?.masterVolumePct ?? 80));
      const presets = [0, 25, 50, 75, 85, 100];
      pop.innerHTML = `
        <div class="hud-vol-pop-head">
          <span class="hud-vol-pop-title">MASTER VOLUME</span>
          <span class="hud-vol-pop-val" id="hud-vol-pop-val">${cur}%</span>
          <button type="button" class="hud-vol-pop-close" id="hud-vol-pop-close" aria-label="Close Master Volume">${sgIcon("close", 14)}</button>
        </div>
        <div class="hud-vol-pop-slider-row">
          <button type="button" class="hud-vol-pop-step" id="hud-vol-pop-down" aria-label="Decrease volume 5%">−5</button>
          <input type="range" id="hud-vol-pop-slider" class="hud-vol-pop-slider" min="0" max="100" step="1" value="${cur}" style="--vol-pct: ${cur}%;" aria-label="Wide Master Volume slider" />
          <button type="button" class="hud-vol-pop-step" id="hud-vol-pop-up" aria-label="Increase volume 5%">+5</button>
        </div>
        <div class="hud-vol-pop-presets">
          ${presets.map((p) => `<button type="button" class="hud-vol-pop-preset ${p === cur ? "active" : ""}" data-vol="${p}">${p}%</button>`).join("")}
        </div>
      `;
      document.body.appendChild(pop);
      const popSlider = /** @type {HTMLInputElement | null} */ (pop.querySelector("#hud-vol-pop-slider"));
      popSlider?.addEventListener("input", (e) => {
        this._applyMasterVol?.(/** @type {HTMLInputElement} */ (e.target).value);
      });
      pop.querySelector("#hud-vol-pop-down")?.addEventListener("click", () => {
        const curVal = Number(popSlider?.value ?? multiLayerEngine.settings?.masterVolumePct ?? 80);
        this._applyMasterVol?.(curVal - 5);
      });
      pop.querySelector("#hud-vol-pop-up")?.addEventListener("click", () => {
        const curVal = Number(popSlider?.value ?? multiLayerEngine.settings?.masterVolumePct ?? 80);
        this._applyMasterVol?.(curVal + 5);
      });
      pop.querySelectorAll(".hud-vol-pop-preset").forEach((b) => {
        b.addEventListener("click", () => {
          this._applyMasterVol?.(Number(b.getAttribute("data-vol")));
        });
      });
      pop.querySelector("#hud-vol-pop-close")?.addEventListener("click", closePop);
      document.addEventListener("pointerdown", (e) => {
        if (!pop?.classList.contains("open")) return;
        const target = /** @type {Node | null} */ (e.target);
        if (pop.contains(target)) return;
        if (target && document.querySelector(".hud-volume-unit")?.contains(target)) return;
        closePop();
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && pop?.classList.contains("open")) {
          closePop();
        }
      });
    }

    if (pop.classList.contains("open")) {
      closePop();
      return;
    }

    const cur = Math.round(Number(multiLayerEngine.settings?.masterVolumePct ?? 80));
    const popSlider = /** @type {HTMLInputElement | null} */ (pop.querySelector("#hud-vol-pop-slider"));
    const popVal = pop.querySelector("#hud-vol-pop-val");
    if (popSlider) {
      popSlider.value = String(cur);
      popSlider.style.setProperty("--vol-pct", `${cur}%`);
    }
    if (popVal) popVal.textContent = `${cur}%`;
    pop.querySelectorAll(".hud-vol-pop-preset").forEach((b) => {
      b.classList.toggle("active", Number(b.getAttribute("data-vol")) === cur);
    });

    const rect = (anchorEl || document.querySelector(".hud-volume-unit"))?.getBoundingClientRect?.();
    const popW = Math.min(window.innerWidth * 0.92, 356);
    const left = rect
      ? Math.max(8, Math.min(window.innerWidth - popW - 8, rect.right - popW))
      : Math.max(8, (window.innerWidth - popW) / 2);
    const top = rect ? Math.max(8, Math.min(window.innerHeight - 160, rect.bottom + 8)) : 56;
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.classList.add("open");
    document.getElementById("hud-vol-pop-trigger")?.setAttribute("aria-expanded", "true");
    document.getElementById("hud-master-vol-val")?.setAttribute("aria-expanded", "true");
  }
}

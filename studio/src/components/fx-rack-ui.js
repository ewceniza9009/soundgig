/**
 * Ableton-Style Interactive Device FX Rack UI
 * Rotary knobs with vertical drag tracking, circular indicators, and device bypass toggles.
 */

import { audioCore } from "../audio/audio-core.js";
import { multiLayerEngine, HD_SOUNDBANKS } from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { CustomModal } from "./custom-modal.js";
import { getComponent } from "./component-registry.js";
import { FxPatchMemoryController } from "../storage/fx-patch-memory.js";
import {
  ensureBootFxPatchMemory,
  resolveCurrentFxPatchState,
  syncActivePatchFxMemory,
  notifyLiveFxEdit,
  flushPendingLiveFxEdit,
  cancelPendingLiveFxEdit,
} from "../storage/fx-patch-memory-runtime.js";
import { applyFxSnapshot, captureFxSnapshot } from "../audio/fx-rack-snapshot.js";
import { pushGlobalHistoryState } from "../storage/global-history.js";
import {
  renderCompressorCurveSvg,
  renderReverbEnvelopeSvg,
  renderDelayTapsSvg,
  renderLfoWaveSvg,
  renderSaturationCurveSvg,
} from "../utils/fx-curve-svg.js";
import { animateNumericValues, animateSvgStrokeDraw } from "../utils/motion.js";
import { recordSessionEvent } from "../storage/session-timeline.js";

/**
 * Formats a knob value for its unit, shared by both the global sync path
 * (updateKnobVisual) and the drag path (bindKnobs). Keeps display logic in
 * one place so unit formatting stays consistent.
 */
function formatKnobValue(v, unit) {
  if (unit === "%") return `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`;
  if (unit === "dB") return `${v >= 0 ? "+" : ""}${v.toFixed(1)}dB`;
  if (unit === "Hz") return v >= 1000 ? `${(v / 1000).toFixed(1)}kHz` : `${Math.round(v)}Hz`;
  if (unit === "ms") return `${Math.round(v)}ms`;
  if (unit === ":1") return `${Math.round(v)}:1`;
  if (unit === "bit") return `${Math.round(v)}-bit`;
  if (unit === "x") return `${v.toFixed(1)}x`;
  if (unit === "s") return v < 0.2 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(1)}s`;
  if (unit === "note") return v.toFixed(2);
  return `${v.toFixed(1)}${unit}`;
}

/** Curated factory FX presets exposed in the rack's preset browser. */
const FX_BROWSER_PRESETS = [
  ["grand", "Grand Piano"],
  ["foster_ballad", "Foster Ballad"],
  ["whitney_ballad", "Whitney Ballad"],
  ["rnb_ep", "R&B EP"],
  ["triton_ep", "Triton EP"],
  ["triton_dyno_ep", "Triton Dyno EP"],
  ["dx7_ep1", "DX7 EP1"],
  ["surf_synth", "Surf Synth"],
  ["juno_synth_pad", "Juno Pad"],
  ["warm_strings", "Warm Strings"],
  ["string_ensemble_1", "String Ensemble"],
  ["brass_section", "Brass Section"],
  ["synth_lead", "Synth Lead"],
  ["rock_lead", "Rock Lead"],
  ["shreddage_lead_guitar", "Shred Lead"],
  ["distortion_guitar", "Distortion Guitar"],
  ["surf_guitar", "Surf Guitar"],
  ["overdriven_guitar", "Overdriven Guitar"],
  ["drawbar_organ", "Drawbar Organ"],
  ["m1_organ", "M1 Organ"],
  ["m1_rock_organ", "M1 Rock Organ"],
  ["m1_choir", "M1 Choir"],
  ["m1_universe", "M1 Universe"],
  ["dub_space_echo", "Dub Space Echo"],
  ["reggae_dub", "Reggae Dub"],
  ["funk_auto_wah", "Funk Auto-Wah"],
  ["talkbox_vocal", "Talkbox Vocal"],
  ["slapback_vocal", "Slapback Vocal"],
  ["gated_snare_room", "Gated Snare Room"],
  ["lofi_vinyl_tape", "Lo-Fi Vinyl Tape"],
  ["shimmer_ethereal", "Shimmer Ethereal"],
  ["worship_shimmer", "Worship Shimmer"],
  ["rooftop_cathedral", "Rooftop Cathedral"],
];

const FX_DISPLAY_NAMES = {
  pianoAcoustics: "Piano Acoustics",
  compressor: "Compressor",
  autoWah: "Auto-Wah",
  talkbox: "Talkbox",
  tube: "Tube Drive",
  bitcrusher: "Bitcrusher",
  vinylLoFi: "Vinyl Lo-Fi",
  stereoWidener: "Stereo Widener",
  autopan: "Auto-Pan",
  phaser: "Phaser",
  flanger: "Flanger",
  chorus: "Chorus",
  rotary: "Rotary",
  tremolo: "Tremolo",
  slapback: "Slapback",
  dubEcho: "Dub Echo",
  delay: "Delay",
  springReverb: "Spring Reverb",
  shimmerReverb: "Shimmer",
  gatedReverb: "Gated Reverb",
  reverb: "Reverb",
  tapeSat: "Tape Sat",
  masterEq: "EQ",
};

function summarizeFxSnapshot(snapshot) {
  const effects = snapshot?.effects || {};
  const parts = [];
  for (const [key, effect] of Object.entries(effects)) {
    if (!effect?.enabled) continue;
    const name = FX_DISPLAY_NAMES[key] || key;
    if (key === "masterEq") {
      const low = Number(effect.params?.lowDb ?? 0);
      const mid = Number(effect.params?.midDb ?? 0);
      const high = Number(effect.params?.highDb ?? 0);
      if (Math.abs(low) >= 0.1 || Math.abs(mid) >= 0.1 || Math.abs(high) >= 0.1) {
        const fmt = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;
        parts.push(`EQ ${fmt(low)}/${fmt(mid)}/${fmt(high)}dB`);
      }
      continue;
    }
    const mix = effect.params?.mix;
    if (typeof mix === "number" && Number.isFinite(mix)) {
      parts.push(`${name} ${Math.round(Math.max(0, Math.min(1, mix)) * 100)}%`);
    } else {
      parts.push(name);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : "Clean / All FX Bypassed";
}

const FX_FILTER_STORAGE_KEY = "soundgig_fx_filter_mode";

export class FxRackUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    let savedFilter = "all";
    try {
      if (localStorage.getItem(FX_FILTER_STORAGE_KEY) === "active") {
        savedFilter = "active";
      }
    } catch {}
    this._deviceFilter = savedFilter;
    this._twoFingerPanning = false;
    this._twoFingerCooldownUntil = 0;
    this._activeKnobAbort = null;
    this._activeGraphAbort = null;
    this._twoFingerMomentumRaf = 0;
    this._undoStack = [];
    this._suppressUndoPush = false;
    this.render();
    this._bindTwoFingerScroll();
    this.bindKnobs();
    this._bindEqCurveDrag();
    this._bindCompressorCurveDrag();
    this._bindAllFxGraphDrags();
    this.bindToggles();
    this._bindDeviceFilter();

    if (audioCore.fxRack) {
      this._attachRackCallback();
      this.syncWithRack();
    }
    this._bindFxPatchMemoryControls();
    this._bindFxHistoryControls();
    this._syncFxPatchMemory();
    this._applyDeviceFilter();
    this._updateAllFxGraphs(false);
  }

  _attachRackCallback() {
    if (!audioCore.fxRack) return;
    audioCore.fxRack._fxBootCallbackAttached = true;
    audioCore.fxRack._fxUiCallbackAttached = true;
    audioCore.fxRack.onPresetChangeCallback = () => {
      syncActivePatchFxMemory({ forceRecall: true });
    };
  }

  _currentFxPatchState() {
    return resolveCurrentFxPatchState();
  }

  _ensureFxPatchMemory() {
    if (!audioCore.fxRack) audioCore.init();
    if (!audioCore.fxRack) return null;
    this._attachRackCallback();
    if (this.fxPatchMemory) return this.fxPatchMemory;
    const shared = ensureBootFxPatchMemory({
      getIdentity: () => this._currentFxPatchState(),
    });
    this.fxPatchMemory =
      shared ||
      new FxPatchMemoryController({
        fxRack: audioCore.fxRack,
        getIdentity: () => this._currentFxPatchState(),
      });
    return this.fxPatchMemory;
  }

  _syncFxPatchMemory() {
    const controller = this._ensureFxPatchMemory();
    const chip = this.container?.querySelector("#fx-patch-chip");
    const activeEntry = controller?.activeEntry || null;
    if (chip && controller) {
      chip.textContent = controller.chipText;
      chip.classList.toggle("modified", Boolean(controller.dirty && activeEntry));
      chip.title = activeEntry
        ? `Active saved setting for ${controller.label}: ${activeEntry.label}`
        : `FX status for ${controller.label}`;
    }

    const powerBtn = this.container?.querySelector("#fx-power-btn");
    if (powerBtn) {
      const enabled = controller?.enabled ?? true;
      powerBtn.textContent = enabled ? "FX ON" : "FX OFF";
      powerBtn.classList.toggle("active", enabled);
      powerBtn.setAttribute("aria-pressed", String(enabled));
    }

    const updateBtn = this.container?.querySelector("#fx-update-btn");
    if (updateBtn && controller) {
      const canUpdate = Boolean(activeEntry);
      updateBtn.disabled = !canUpdate;
      updateBtn.classList.toggle("active", Boolean(canUpdate && controller.dirty));
      updateBtn.title = canUpdate
        ? `Overwrite "${activeEntry.label}" with the current FX knobs`
        : "Load or save a setting for this patch first to update it";
    }

    const recallBtn = this.container?.querySelector("#fx-recall-btn");
    if (recallBtn && controller) {
      const hasSaved = controller.history.length > 0;
      if (this._abPatchKey && this._abPatchKey !== controller.key) {
        this._abLiveSnapshot = null;
        this._abPatchKey = controller.key;
      }
      const abBtn = this.container?.querySelector("#fx-ab-btn");
      if (abBtn) {
        const isCompare = Boolean(this._abLiveSnapshot);
        abBtn.textContent = isCompare ? "A/B: SAVED" : "A/B";
        abBtn.classList.toggle("active", isCompare);
        abBtn.setAttribute("aria-pressed", String(isCompare));
      }
      recallBtn.disabled = !hasSaved;
      recallBtn.title = hasSaved
        ? `Load the latest saved FX setting for ${controller.label}`
        : `No saved FX settings yet for ${controller.label}`;
    }

    if (controller) this._renderFxHistory(controller);
  }

  _renderFxHistory(controller) {
    const summary = this.container?.querySelector("#fx-history-summary");
    const list = this.container?.querySelector("#fx-history-list");
    if (!summary || !list) return;

    const patchLabel = controller.label || "Current Patch";
    const entries = controller.history;
    const activeId = controller.activeEntryId;
    summary.textContent = `SAVED FX SETTINGS · ${patchLabel} (${entries.length})`;
    list.dataset.patchKey = controller.key;
    list.replaceChildren();

    if (entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "fx-history-empty";
      empty.textContent = `No saved FX settings for "${patchLabel}" yet. Adjust any knobs below and tap SAVE NEW.`;
      list.appendChild(empty);
      return;
    }

    for (const entry of entries) {
      const isActive = entry.id === activeId;
      const item = document.createElement("div");
      item.className = `fx-history-entry${isActive ? " is-active" : ""}`;
      item.dataset.historyId = entry.id;
      item.setAttribute("role", "listitem");

      const heading = document.createElement("div");
      heading.className = "fx-history-entry-heading";
      const label = document.createElement("span");
      label.className = "fx-history-entry-label";
      label.textContent = entry.label;
      heading.appendChild(label);

      if (isActive) {
        const activeBadge = document.createElement("span");
        activeBadge.className = "fx-history-active-badge";
        activeBadge.textContent = controller.dirty ? "ACTIVE · EDITED" : "ACTIVE";
        heading.appendChild(activeBadge);
      }

      if (entry.retained) {
        const retained = document.createElement("span");
        retained.className = "fx-history-retained";
        retained.textContent = "KEPT";
        heading.appendChild(retained);
      }

      const savedAt = document.createElement("time");
      savedAt.className = "fx-history-entry-time";
      const savedDate = new Date(entry.createdAt);
      if (!Number.isNaN(savedDate.getTime())) {
        savedAt.dateTime = savedDate.toISOString();
        savedAt.textContent = savedDate.toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
      } else {
        savedAt.textContent = "Unknown date";
      }
      heading.appendChild(savedAt);
      item.appendChild(heading);

      const summaryLine = document.createElement("div");
      summaryLine.className = "fx-history-summary-line";
      summaryLine.textContent = summarizeFxSnapshot(entry.snapshot);
      item.appendChild(summaryLine);

      const actions = document.createElement("div");
      actions.className = "fx-history-actions";
      actions.append(
        this._createFxHistoryButton("restore", entry, isActive ? "RELOAD" : "LOAD"),
        this._createFxHistoryButton("update", entry, "UPDATE"),
        this._createFxHistoryButton("rename", entry, "RENAME"),
        this._createFxHistoryButton(
          "keep",
          entry,
          entry.retained ? "UNKEEP" : "KEEP",
        ),
        this._createFxHistoryButton("delete", entry, "DELETE"),
      );
      item.appendChild(actions);

      const details = document.createElement("details");
      details.className = "fx-history-details";
      const detailsToggle = document.createElement("summary");
      detailsToggle.textContent = "Parameters";
      const preview = document.createElement("pre");
      preview.className = "fx-history-preview";
      preview.textContent = Object.entries(entry.snapshot.effects)
        .filter(([, effect]) => effect.enabled)
        .map(([name, effect]) => {
          const display = FX_DISPLAY_NAMES[name] || name;
          const params = Object.entries(effect.params || {})
            .map(([key, value]) => `${key}: ${value}`)
            .join(", ");
          return `${display} ON${params ? ` — ${params}` : ""}`;
        })
        .join("\n") || "All effects bypassed";
      details.append(detailsToggle, preview);
      item.appendChild(details);

      list.appendChild(item);
    }
  }

  _createFxHistoryButton(action, entry, label) {
    const button = document.createElement("button");
    button.type = "button";
    const extraClass =
      action === "delete"
        ? " danger"
        : action === "restore"
          ? " primary"
          : "";
    button.className = `fx-history-btn${extraClass}`;
    button.dataset.fxHistoryAction = action;
    button.dataset.fxHistoryId = entry.id;
    button.textContent = label;
    button.setAttribute(
      "aria-label",
      `${label.toLowerCase()} saved FX setting ${entry.label}`,
    );
    return button;
  }

  _pushUndoSnapshot() {
    if (this._suppressUndoPush || !audioCore.fxRack) return;
    try {
      const snap = captureFxSnapshot(audioCore.fxRack);
      if (!snap) return;
      this._undoStack.push(snap);
      if (this._undoStack.length > 15) this._undoStack.shift();
      this._updateUndoButton();
    } catch {
      // Ignore snapshot failures
    }
  }

  _captureKnobMap() {
      const map = {};
      this.container?.querySelectorAll(".rotary-knob[data-param]").forEach((knob) => {
        const param = knob.getAttribute("data-param");
        const value = Number.parseFloat(knob.getAttribute("data-val"));
        if (param && Number.isFinite(value)) map[param] = value;
      });
      return map;
    }

  _animateKnobRecall(fromMap) {
      if (!fromMap || Object.keys(fromMap).length === 0) return;
      const targetMap = this._captureKnobMap();
      if (Object.keys(targetMap).length === 0) return;
      for (const [param, value] of Object.entries(fromMap)) {
        this.updateKnobVisual(param, value);
      }
      animateNumericValues(
        "fx-knob-recall",
        fromMap,
        targetMap,
        (values) => {
          for (const [param, value] of Object.entries(values)) {
            this.updateKnobVisual(param, value);
          }
        },
        220,
      );
  }

  _updateUndoButton() {
    const undoBtn = this.container?.querySelector("#fx-undo-btn");
    if (undoBtn) {
      undoBtn.disabled = this._undoStack.length === 0;
    }
  }

  syncAfterGlobalHistoryRestore({ prevKey = null, nextKey = null, prevFxSnapshot = null } = {}) {
    if (prevKey && nextKey && prevKey !== nextKey) {
      this._undoStack = [];
    } else if (prevFxSnapshot) {
      this._undoStack.push(prevFxSnapshot);
      if (this._undoStack.length > 15) this._undoStack.shift();
    }
    this._updateUndoButton();
    this._syncUiFromRack();
    this._syncFxPatchMemory();
  }

  _bindFxPatchMemoryControls() {
    const bindings = [
      ["fx-power-btn", (controller) => {
        this._pushUndoSnapshot();
        controller.setEnabled(!controller.enabled);
        if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
        return controller.enabled ? "FX restored" : "FX bypassed for this patch";
      }],
      ["fx-reset-btn", (controller) => {
        this._pushUndoSnapshot();
        cancelPendingLiveFxEdit();
        controller.reset();
        if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
        return "FX reset to factory baseline (saved settings kept)";
      }],
      ["fx-undo-btn", () => {
        const rack = audioCore.fxRack;
        if (!rack || this._undoStack.length === 0) return null;
        const snap = this._undoStack.pop();
        this._updateUndoButton();
        if (!snap) return null;
        this._pendingKnobRecallFrom = this._captureKnobMap();
        applyFxSnapshot(rack, snap);
        notifyLiveFxEdit({ immediate: true });
        if (rustBridge.enabled) rustBridge.syncFxNow(rack);
        pushGlobalHistoryState();
        this._syncUiFromRack();
        this._syncFxPatchMemory();
        return "Undid last FX tweak";
      }],
      ["fx-save-btn", async (controller) => {
        const targetKey = controller.key;
        const targetLabel = controller.label;
        const defaultName =
          controller.history.length > 0
            ? `${targetLabel} #${controller.history.length + 1}`
            : targetLabel;
        const label = await CustomModal.prompt(
          "Save New FX Setting",
          `Save the current FX rack knobs for "${targetLabel}".`,
          "e.g. Warm Hall, Dry Stage, Bright Lead",
          defaultName,
        );
        if (!label) return null;
        if (controller.key !== targetKey) {
          return "Patch changed while modal was open — save cancelled";
        }
        cancelPendingLiveFxEdit();
        if (!controller.save(label, targetKey)) {
          throw new Error("The current FX settings could not be saved.");
        }
        return `Saved "${label}" for ${targetLabel}`;
      }],
      ["fx-update-btn", async (controller) => {
        const targetKey = controller.key;
        const active = controller.activeEntry;
        if (!active) return "Load or save an FX setting first";
        cancelPendingLiveFxEdit();
        if (!controller.updateHistory(active.id, targetKey)) {
          throw new Error("Could not update the active FX setting.");
        }
        return `Updated "${active.label}" with current FX knobs`;
      }],
      ["fx-recall-btn", (controller) => {
        this._abLiveSnapshot = null;
        cancelPendingLiveFxEdit();
        this._pendingKnobRecallFrom = this._captureKnobMap();
        const ok = controller.recall({ preferWorking: false });
        if (ok && rustBridge.enabled && audioCore.fxRack) {
          rustBridge.syncFxNow(audioCore.fxRack);
        }
        return ok
          ? `Loaded saved FX for ${controller.label}`
          : `No saved FX settings for ${controller.label}`;
      }],
      ["fx-ab-btn", (controller) => {
        const rack = audioCore.fxRack;
        if (!rack) return null;
        if (this._abLiveSnapshot) {
          const live = this._abLiveSnapshot;
          this._abLiveSnapshot = null;
          applyFxSnapshot(rack, live);
          if (rustBridge.enabled) rustBridge.syncFxNow(rack);
          return "A/B: Restored live FX edits";
        }
        const compareTarget =
          controller.activeEntry?.snapshot ||
          controller.history[0]?.snapshot ||
          controller.baselineSnapshot ||
          null;
        if (!compareTarget) {
          return "Save or load an FX setting first to A/B compare";
        }
        this._abPatchKey = controller.key;
        this._abLiveSnapshot = captureFxSnapshot(rack);
        applyFxSnapshot(rack, compareTarget);
        if (rustBridge.enabled) rustBridge.syncFxNow(rack);
        return "A/B: Previewing saved/baseline FX";
      }],
      ["fx-bypass-all-btn", () => {
        const activeBtns = this.container?.querySelectorAll(".dev-power-btn.active");
        if (!activeBtns || activeBtns.length === 0) {
          return "All FX devices are already bypassed";
        }
        this._pushUndoSnapshot();
        this._suppressUndoPush = true;
        try {
          activeBtns.forEach((b) => b.click());
        } finally {
          this._suppressUndoPush = false;
        }
        notifyLiveFxEdit({ immediate: true });
        if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
        return `Bypassed ${activeBtns.length} active FX device${activeBtns.length === 1 ? "" : "s"}`;
      }],
    ];

    bindings.forEach(([id, action]) => {
      const btn = this.container?.querySelector(`#${id}`);
      if (!btn) return;
      let busy = false;
      const handle = async () => {
        if (busy) return;
        busy = true;
        const controller = this._ensureFxPatchMemory();
        if (!controller) {
          busy = false;
          return;
        }
        try {
          const message = await action(controller);
          if (!message) return;
          this._syncFxPatchMemory();
          this.syncWithRack();
          if (this._pendingKnobRecallFrom) {
            const fromMap = this._pendingKnobRecallFrom;
            this._pendingKnobRecallFrom = null;
            this._animateKnobRecall(fromMap);
          }
          audioCore._diagToast?.(message);
        } catch (error) {
          await CustomModal.alert(
            "FX Settings Error",
            error instanceof Error ? error.message : "The FX settings action failed.",
          );
        } finally {
          busy = false;
        }
      };
      // Use click (not touchstart) so scrolling on Android never accidentally triggers Reset/Off/Save/Recall.
      btn.addEventListener("click", handle);
    });

    const presetBrowser = this.container?.querySelector("#fx-preset-browser");
    presetBrowser?.addEventListener("change", async (event) => {
      const name = event.target.value;
      if (!name) return;
      const label = event.target.options?.[event.target.selectedIndex]?.textContent || name;
      if (!audioCore.fxRack) audioCore.init();
      const rack = audioCore.fxRack;
      if (!rack) return;
      const controller = this._ensureFxPatchMemory();
      const prevSuppress = controller ? controller._suppressNextPresetRecall : false;
      const fromMap = this._captureKnobMap();
      try {
        if (controller) controller._suppressNextPresetRecall = true;
        try {
          await rack.applyPreset(name);
        } finally {
          if (controller) controller._suppressNextPresetRecall = prevSuppress;
        }
        notifyLiveFxEdit({ immediate: true });
        if (rustBridge.enabled) rustBridge.syncFxNow(rack);
        this._syncFxPatchMemory();
        this.syncWithRack({ skipPatchMemory: true });
        recordSessionEvent("fx", `FX preset loaded: ${label}`, { preset: name });
        this._animateKnobRecall(fromMap);
        audioCore._diagToast?.(`FX preset loaded: ${label}`);
      } catch (error) {
        await CustomModal.alert(
          "FX Preset Error",
          error instanceof Error ? error.message : "The FX preset could not be loaded.",
        );
      } finally {
        event.target.value = "";
      }
    });
  }

  _bindFxHistoryControls() {
    this.container?.addEventListener("click", async (event) => {
      const button = event.target?.closest?.("[data-fx-history-action]");
      if (!button || !this.container.contains(button)) return;
      const controller = this._ensureFxPatchMemory();
      if (!controller) return;

      const targetKey = controller.key;
      const { fxHistoryAction: action, fxHistoryId: id } = button.dataset;
      try {
        if (action === "restore") {
          const entry = controller.history.find((item) => item.id === id);
          if (!entry) return;
          cancelPendingLiveFxEdit();
          const fromMap = this._captureKnobMap();
          if (!controller.restoreHistory(id)) return;
          if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
          this.syncWithRack({ skipPatchMemory: true });
          this._animateKnobRecall(fromMap);
          this._syncFxPatchMemory();
          audioCore._diagToast?.(`Loaded "${entry.label}"`);
          return;
        }

        if (action === "update") {
          const entry = controller.history.find((item) => item.id === id);
          if (!entry) return;
          if (controller.activeEntryId !== id) {
            const confirmed = await CustomModal.confirm(
              "Overwrite Saved FX Setting",
              `Replace "${entry.label}" with the current FX rack knobs?`,
            );
            if (!confirmed) return;
          }
          if (controller.key !== targetKey) {
            audioCore._diagToast?.("Patch changed — update cancelled");
            return;
          }
          if (!controller.updateHistory(id, targetKey)) return;
          this._syncFxPatchMemory();
          audioCore._diagToast?.(`Updated "${entry.label}"`);
          return;
        }

        if (action === "rename") {
          const entry = controller.history.find((item) => item.id === id);
          if (!entry) return;
          const nextLabel = await CustomModal.prompt(
            "Rename FX Setting",
            `Enter a new name for "${entry.label}".`,
            "FX setting name",
            entry.label,
          );
          if (!nextLabel || nextLabel.trim() === entry.label) return;
          if (controller.key !== targetKey) {
            audioCore._diagToast?.("Patch changed — rename cancelled");
            return;
          }
          if (!controller.renameHistory(id, nextLabel, targetKey)) return;
          this._syncFxPatchMemory();
          audioCore._diagToast?.(`Renamed to "${nextLabel.trim()}"`);
          return;
        }

        if (action === "keep") {
          const entry = controller.history.find((item) => item.id === id);
          if (!entry || !controller.setHistoryRetained(id, !entry.retained, targetKey)) return;
          const stillExists = controller.history.some((item) => item.id === id);
          this._syncFxPatchMemory();
          const message = !entry.retained
            ? `Kept "${entry.label}" (protected from auto-cleanup)`
            : stillExists
              ? `Unkept "${entry.label}"`
              : `Unkept "${entry.label}"; saved list limit applied`;
          audioCore._diagToast?.(message);
          return;
        }

        if (action === "delete") {
          const entry = controller.history.find((item) => item.id === id);
          if (!entry) return;
          const confirmed = await CustomModal.confirm(
            "Delete Saved FX Setting",
            `Delete "${entry.label}" permanently? Your current live FX sound will stay untouched.`,
          );
          if (!confirmed) return;
          if (controller.key !== targetKey) {
            audioCore._diagToast?.("Patch changed — delete cancelled");
            return;
          }
          if (!controller.deleteHistory(id, targetKey)) return;
          this._syncFxPatchMemory();
          audioCore._diagToast?.(`Deleted "${entry.label}"`);
        }
      } catch (error) {
        await CustomModal.alert(
          "FX Settings Error",
          error instanceof Error ? error.message : "The FX settings action failed.",
        );
      }
    });
  }

  updateKnobVisual(param, v) {
    if (typeof v !== "number" || isNaN(v)) return;
    const knob = this.container?.querySelector(`.rotary-knob[data-param="${param}"]`);
    if (!knob) return;
    const min = parseFloat(knob.getAttribute("data-min")) || 0;
    const max = parseFloat(knob.getAttribute("data-max")) || 1;
    const unit = knob.getAttribute("data-unit") || "";
    const pointer = knob.querySelector(".knob-pointer");
    const valEl = knob.querySelector(".knob-value");

    const clamped = Math.max(min, Math.min(max, v));
    // Persist synced value on the DOM node so bindKnobs() never jumps to a stale closure value!
    knob.setAttribute("data-val", String(clamped));
    const range = max - min;
    const norm = range === 0 ? 0 : Math.max(0, Math.min(1, (clamped - min) / range));
    const deg = -140 + norm * 280;
    if (pointer) pointer.style.transform = `rotate(${deg}deg)`;
    if (valEl) valEl.innerText = formatKnobValue(clamped, unit);
  }

  render() {
    if (!this.container) return;

    this.container.innerHTML = `
      <div class="fx-rack-strip">
        <div class="fx-rack-header">
          <span class="rack-title">WORKSTATION DEVICE RACK</span>
          <span class="rack-tag">ZERO-BUFFER ARCHITECTURE</span>
          <span class="rack-knob-hint" id="fx-knob-hint" aria-live="polite">Drag knob vertically · Double-click to reset</span>
          <span class="rack-preset-tag" id="rack-active-preset">MASTER FX: DEFAULT</span>
        </div>
        <div class="fx-memory-bar" role="group" aria-label="Per-patch FX settings controls">
          <span class="fx-patch-chip" id="fx-patch-chip">PATCH FX: FACTORY</span>
          <span class="fx-memory-sep" aria-hidden="true"></span>
          <select class="fx-memory-btn fx-preset-browser" id="fx-preset-browser" aria-label="Browse factory FX presets" title="Load a factory FX preset (replaces current knob positions)">
            <option value="">BROWSE FX…</option>
            ${FX_BROWSER_PRESETS.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}
          </select>
          <button class="fx-memory-btn" id="fx-power-btn" aria-pressed="true" title="Non-destructive FX bypass for this patch">FX ON</button>
          <button type="button" class="fx-memory-btn" id="fx-bypass-all-btn" title="Turn off every active FX device (keeps knob positions)">BYPASS ALL</button>
          <button class="fx-memory-btn" id="fx-save-btn" title="Save current FX knobs as a new named setting for this patch">SAVE NEW</button>
          <button class="fx-memory-btn" id="fx-update-btn" disabled title="Overwrite the active saved setting with your current FX knobs">UPDATE SAVED</button>
          <button class="fx-memory-btn" id="fx-recall-btn" disabled title="Load the latest saved FX setting for this patch">RECALL</button>
          <button type="button" class="fx-memory-btn" id="fx-ab-btn" aria-pressed="false" title="Toggle A/B compare between current live edits and the last saved/baseline FX state">A/B</button>
          <button class="fx-memory-btn" id="fx-reset-btn" title="Reset knobs to clean factory baseline (keeps your saved settings)">FACTORY RESET</button>
          <button type="button" class="fx-memory-btn" id="fx-undo-btn" disabled title="Undo last FX knob or bypass tweak">UNDO</button>
          <div class="fx-filter-group" role="group" aria-label="Filter FX devices">
            <button type="button" class="fx-memory-btn fx-filter-btn active" id="fx-filter-all" data-fx-filter="all" aria-pressed="true" title="Show all FX devices">ALL</button>
            <button type="button" class="fx-memory-btn fx-filter-btn" id="fx-filter-active" data-fx-filter="active" aria-pressed="false" title="Show only active FX devices on this patch">ACTIVE</button>
          </div>
        </div>
        <details class="fx-history" id="fx-history-panel">
          <summary id="fx-history-summary">SAVED FX SETTINGS (0)</summary>
          <div class="fx-history-list" id="fx-history-list" role="list"></div>
        </details>
        <div class="rack-layer-fx-line" id="rack-layer-fx-line"></div>

        <div class="devices-scroll-bay">
          <!-- Device 0: Grand Piano Physical Acoustics & Resonance Modeling -->
          <div class="ableton-device-box" id="dev-piano-acoustics">
            <div class="device-bar">
              <button class="dev-power-btn active" data-dev="piano-acoustics">ON</button>
              <span class="dev-name">GRAND PIANO ACOUSTICS & MODELING</span>
            </div>
            <div class="dev-body">
              <div class="knob-group">
                <button class="piano-lid-toggle" id="piano-lid-btn" title="Concert Grand Lid Position (Open, Half, Closed)">LID: OPEN</button>
                <div class="rotary-knob" data-param="piano-sympathetic" data-min="0" data-max="1" data-val="0.55" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">SYMP RESO</span>
                  <span class="knob-value">55%</span>
                </div>
                <div class="rotary-knob" data-param="piano-soundboard" data-min="0" data-max="1" data-val="0.65" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">SOUNDBOARD</span>
                  <span class="knob-value">65%</span>
                </div>
                <div class="rotary-knob" data-param="piano-hammer" data-min="0" data-max="1" data-val="0.50" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">HAMMER FELT</span>
                  <span class="knob-value">50%</span>
                </div>
                <div class="rotary-knob" data-param="piano-pedal-noise" data-min="0" data-max="1" data-val="0.40" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">PEDAL NOISE</span>
                  <span class="knob-value">40%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 0B: Studio Dynamics Compressor & Peak Leveler -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-compressor">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="compressor">OFF</button>
              <span class="dev-name">STUDIO MASTER COMPRESSOR</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-comp-curve-svg" viewBox="0 0 180 58" width="100%" height="58" aria-label="Compressor transfer curve"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="comp-thresh" data-min="-60" data-max="0" data-val="-24" data-unit="dB">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">THRESH</span>
                  <span class="knob-value">-24.0dB</span>
                </div>
                <div class="rotary-knob" data-param="comp-ratio" data-min="1" data-max="20" data-val="4" data-unit=":1">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">RATIO</span>
                  <span class="knob-value">4:1</span>
                </div>
                <div class="rotary-knob" data-param="comp-attack" data-min="1" data-max="200" data-val="15" data-unit="ms">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">ATTACK</span>
                  <span class="knob-value">15ms</span>
                </div>
                <div class="rotary-knob" data-param="comp-release" data-min="20" data-max="1000" data-val="140" data-unit="ms">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">RELEASE</span>
                  <span class="knob-value">140ms</span>
                </div>
                <div class="rotary-knob" data-param="comp-makeup" data-min="0" data-max="18" data-val="3" data-unit="dB">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MAKEUP</span>
                  <span class="knob-value">+3.0dB</span>
                </div>
                <div class="rotary-knob" data-param="comp-mix" data-min="0" data-max="1" data-val="0.85" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">85%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 1: 1973 Rhodes Suitcase Auto-Pan & Tremolo -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-autopan">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="autopan">OFF</button>
              <span class="dev-name">RHODES STEREO AUTO-PAN</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-autopan-curve-svg" viewBox="0 0 180 50" width="100%" height="50" aria-label="Auto-Pan rate and depth curve"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="autopan-rate" data-min="0.2" data-max="8" data-val="2.1" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">RATE</span>
                  <span class="knob-value">2.1Hz</span>
                </div>
                <div class="rotary-knob" data-param="autopan-depth" data-min="0" data-max="1" data-val="0.85" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DEPTH</span>
                  <span class="knob-value">85%</span>
                </div>
                <div class="rotary-knob" data-param="autopan-mix" data-min="0" data-max="1" data-val="0.85" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">85%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 2: Korg Chorus -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-chorus">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="chorus">OFF</button>
              <span class="dev-name">KORG ENSEMBLE CHORUS</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-chorus-curve-svg" viewBox="0 0 180 50" width="100%" height="50" aria-label="Chorus rate and depth curve"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="chorus-mix" data-min="0" data-max="1" data-val="0.4" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">40%</span>
                </div>
                <div class="rotary-knob" data-param="chorus-rate" data-min="0.1" data-max="8" data-val="1.4" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">RATE</span>
                  <span class="knob-value">1.4Hz</span>
                </div>
                <div class="rotary-knob" data-param="chorus-depth" data-min="0.1" data-max="1" data-val="0.6" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DEPTH</span>
                  <span class="knob-value">60%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 3: Algorithmic Reverb -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-reverb">
            <div class="device-bar">
              <button class="dev-power-btn active" data-dev="reverb">ON</button>
              <span class="dev-name">STUDIO CONVOLUTION HALL</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-reverb-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Convolution Hall decay and mix envelope"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="reverb-mix" data-min="0" data-max="1" data-val="0.15" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">WET/DRY</span>
                  <span class="knob-value">15%</span>
                </div>
                <div class="rotary-knob" data-param="reverb-decay" data-min="0.4" data-max="7" data-val="1.8" data-unit="s">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DECAY</span>
                  <span class="knob-value">1.8s</span>
                </div>
                <div class="rotary-knob" data-param="reverb-predelay" data-min="0" data-max="100" data-val="18" data-unit="ms">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">PRE-DELAY</span>
                  <span class="knob-value">18ms</span>
                </div>
                <div class="rotary-knob" data-param="reverb-damping" data-min="1000" data-max="12000" data-val="4400" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DAMPING</span>
                  <span class="knob-value">4.4kHz</span>
                </div>
                <div class="rotary-knob" data-param="reverb-size" data-min="0.1" data-max="0.95" data-val="0.5" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">ROOM</span>
                  <span class="knob-value">50%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 3B: Ethereal Shimmer Reverb -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-shimmer-reverb">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="shimmer-reverb">OFF</button>
              <span class="dev-name">SHIMMER REVERB</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-shimmer-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Shimmer Reverb decay and mix envelope"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="shimmer-mix" data-min="0" data-max="0.55" data-val="0.28" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">28%</span>
                </div>
                <div class="rotary-knob" data-param="shimmer-amount" data-min="0" data-max="1" data-val="0.35" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">SHIMMER</span>
                  <span class="knob-value">35%</span>
                </div>
                <div class="rotary-knob" data-param="shimmer-decay" data-min="0.5" data-max="4.0" data-val="2.0" data-unit="s">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DECAY</span>
                  <span class="knob-value">2.0s</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 4: Ping Pong Delay -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-delay">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="delay">OFF</button>
              <span class="dev-name">PING-PONG TAPE DELAY</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-delay-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Ping-Pong Delay time and feedback taps"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="delay-mix" data-min="0" data-max="1" data-val="0.25" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">25%</span>
                </div>
                <div class="rotary-knob" data-param="delay-feedback" data-min="0" data-max="0.85" data-val="0.45" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">FDBK</span>
                  <span class="knob-value">45%</span>
                </div>
                <div class="rotary-knob" data-param="delay-time" data-min="0.125" data-max="1.0" data-val="0.375" data-unit="note">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">TIME</span>
                  <span class="knob-value">3/8</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 5: Leslie Rotary Speaker -->
          <div class="ableton-device-box" id="dev-rotary">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="rotary">OFF</button>
              <span class="dev-name">LESLIE ROTARY SPEAKER</span>
            </div>
            <div class="dev-body">
              <div class="knob-group">
                <button class="rotary-speed-toggle" id="rotary-speed-btn">SPEED: SLOW</button>
                <div class="rotary-knob" data-param="rotary-mix" data-min="0" data-max="1" data-val="0.6" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DRIVE/MIX</span>
                  <span class="knob-value">60%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 6: Tube Warmth & Drive -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-tube">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="tube">OFF</button>
              <span class="dev-name">TUBE WARMTH & DRIVE</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-tube-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Tube drive and tone saturation curve"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="tube-drive" data-min="0" data-max="1" data-val="0.35" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DRIVE</span>
                  <span class="knob-value">35%</span>
                </div>
                <div class="rotary-knob" data-param="tube-tone" data-min="1000" data-max="16000" data-val="12000" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">TONE</span>
                  <span class="knob-value">12kHz</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 6B: Retro Bitcrusher & Sample Decimator -->
          <div class="ableton-device-box" id="dev-bitcrusher">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="bitcrusher">OFF</button>
              <span class="dev-name">RETRO BITCRUSHER / DECIMATOR</span>
            </div>
            <div class="dev-body">
              <div class="knob-group">
                <div class="rotary-knob" data-param="crush-bits" data-min="2" data-max="16" data-val="8" data-unit="bit">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">BITS</span>
                  <span class="knob-value">8-bit</span>
                </div>
                <div class="rotary-knob" data-param="crush-downsample" data-min="1000" data-max="20000" data-val="8000" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DOWNSAMPLE</span>
                  <span class="knob-value">8.0kHz</span>
                </div>
                <div class="rotary-knob" data-param="crush-drive" data-min="1" data-max="4" data-val="1.2" data-unit="x">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DRIVE</span>
                  <span class="knob-value">1.2x</span>
                </div>
                <div class="rotary-knob" data-param="crush-mix" data-min="0" data-max="1" data-val="0.65" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">65%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 6C: Haas & Mid-Side Stereo Spatial Widener -->
          <div class="ableton-device-box" id="dev-widener">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="stereo-widener">OFF</button>
              <span class="dev-name">HAAS STEREO SPATIAL WIDENER</span>
            </div>
            <div class="dev-body">
              <div class="knob-group">
                <div class="rotary-knob" data-param="widener-width" data-min="0" data-max="2.5" data-val="1.4" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">WIDTH</span>
                  <span class="knob-value">140%</span>
                </div>
                <div class="rotary-knob" data-param="widener-haas" data-min="1" data-max="35" data-val="18" data-unit="ms">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">HAAS DELAY</span>
                  <span class="knob-value">18ms</span>
                </div>
                <div class="rotary-knob" data-param="widener-mix" data-min="0" data-max="1" data-val="0.70" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">70%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 7: Stereo Phaser -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-phaser">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="phaser">OFF</button>
              <span class="dev-name">6-STAGE PHASER</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-phaser-curve-svg" viewBox="0 0 180 50" width="100%" height="50" aria-label="Phaser rate and mix curve"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="phaser-mix" data-min="0" data-max="1" data-val="0.5" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">50%</span>
                </div>
                <div class="rotary-knob" data-param="phaser-rate" data-min="0.1" data-max="5" data-val="0.6" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">RATE</span>
                  <span class="knob-value">0.6Hz</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 8: Vintage Spring Reverb (The Surf Foundation) -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-spring-reverb">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="spring-reverb">OFF</button>
              <span class="dev-name">VINTAGE SPRING REVERB (SURF DRIP)</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-spring-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Spring Reverb decay and mix envelope"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="spring-mix" data-min="0" data-max="1" data-val="0.35" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">35%</span>
                </div>
                <div class="rotary-knob" data-param="spring-tone" data-min="1800" data-max="5500" data-val="3200" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DRIP TONE</span>
                  <span class="knob-value">3.2kHz</span>
                </div>
                <div class="rotary-knob" data-param="spring-decay" data-min="0.6" data-max="4.5" data-val="2.2" data-unit="s">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DECAY</span>
                  <span class="knob-value">2.2s</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 9: Slapback Tape Delay (Vocal Attitude) -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-slapback">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="slapback">OFF</button>
              <span class="dev-name">SLAPBACK TAPE DELAY</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-slapback-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Slapback Delay time and mix taps"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="slapback-mix" data-min="0" data-max="1" data-val="0.35" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">35%</span>
                </div>
                <div class="rotary-knob" data-param="slapback-time" data-min="0.065" data-max="0.140" data-val="0.095" data-unit="s">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DELAY</span>
                  <span class="knob-value">95ms</span>
                </div>
                <div class="rotary-knob" data-param="slapback-tone" data-min="1800" data-max="8000" data-val="3400" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">TAPE TONE</span>
                  <span class="knob-value">3.4kHz</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 10: 80s Non-Linear Gated Reverb -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-gated-reverb">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="gated-reverb">OFF</button>
              <span class="dev-name">80s GATED REVERB (CANNON)</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-gated-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Gated Reverb hold time and mix envelope"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="gated-mix" data-min="0" data-max="1" data-val="0.45" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">45%</span>
                </div>
                <div class="rotary-knob" data-param="gated-time" data-min="80" data-max="300" data-val="180" data-unit="ms">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">GATE TIME</span>
                  <span class="knob-value">180ms</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 11: Optical Tremolo Pulse -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-tremolo">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="tremolo">OFF</button>
              <span class="dev-name">OPTICAL TREMOLO PULSE</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-tremolo-curve-svg" viewBox="0 0 180 50" width="100%" height="50" aria-label="Tremolo rate and depth curve"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="tremolo-mix" data-min="0" data-max="1" data-val="0.60" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">60%</span>
                </div>
                <div class="rotary-knob" data-param="tremolo-rate" data-min="0.5" data-max="12" data-val="4.5" data-unit="Hz">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">RATE</span>
                  <span class="knob-value">4.5Hz</span>
                </div>
                <div class="rotary-knob" data-param="tremolo-depth" data-min="0" data-max="1" data-val="0.55" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DEPTH</span>
                  <span class="knob-value">55%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 12: Master Bus Tape Saturation -->
          <div class="ableton-device-box fx-card-with-graph" id="dev-tape-sat">
            <div class="device-bar">
              <button class="dev-power-btn" data-dev="tape-sat">OFF</button>
              <span class="dev-name">MASTER TAPE SATURATION</span>
            </div>
            <div class="dev-body">
              <div class="fx-graph-box fx-graph-interactive">
                <svg id="fx-tape-curve-svg" viewBox="0 0 180 54" width="100%" height="54" aria-label="Tape saturation drive and warmth curve"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="tape-drive" data-min="0.05" data-max="1" data-val="0.35" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">DRIVE</span>
                  <span class="knob-value">35%</span>
                </div>
                <div class="rotary-knob" data-param="tape-warmth" data-min="0.1" data-max="1" data-val="0.60" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">WARMTH</span>
                  <span class="knob-value">60%</span>
                </div>
                <div class="rotary-knob" data-param="tape-mix" data-min="0" data-max="1" data-val="0.85" data-unit="%">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MIX</span>
                  <span class="knob-value">85%</span>
                </div>
              </div>
            </div>
          </div>

          <!-- Device 13: 3-Band Master Studio EQ -->
          <div class="ableton-device-box" id="dev-eq">
            <div class="device-bar">
              <button class="dev-power-btn active" data-dev="eq">ON</button>
              <span class="dev-name">STUDIO MASTER EQ</span>
            </div>
            <div class="dev-body">
              <div class="fx-eq-curve-wrap">
                <svg id="fx-eq-curve-svg" viewBox="0 0 240 68" width="100%" height="68" aria-hidden="true"></svg>
              </div>
              <div class="knob-group">
                <div class="rotary-knob" data-param="eq-low" data-min="-12" data-max="12" data-val="1.0" data-unit="dB">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">LOW (100Hz)</span>
                  <span class="knob-value">+1.0dB</span>
                </div>
                <div class="rotary-knob" data-param="eq-mid" data-min="-12" data-max="12" data-val="0.0" data-unit="dB">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">MID (1.2kHz)</span>
                  <span class="knob-value">0.0dB</span>
                </div>
                <div class="rotary-knob" data-param="eq-high" data-min="-12" data-max="12" data-val="1.8" data-unit="dB">
                  <div class="knob-face"><div class="knob-pointer"></div></div>
                  <span class="knob-label">HIGH (8kHz)</span>
                  <span class="knob-value">+1.8dB</span>
                </div>
              </div>
            </div>
          </div>

          <div class="fx-filter-empty" id="fx-filter-empty" style="display:none;">
            No FX units are active on this patch — tap ALL to view and enable any unit.
          </div>
        </div>
      </div>
    `;
  }

  _bindDeviceFilter() {
    const buttons = this.container?.querySelectorAll(".fx-filter-btn[data-fx-filter]");
    if (!buttons) return;
    buttons.forEach((btn) => {
      // Use click (not touchstart) so scrolling on Android never accidentally flips the filter.
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-fx-filter") === "active" ? "active" : "all";
        if (this._deviceFilter === next) return;
        this._deviceFilter = next;
        try {
          localStorage.setItem(FX_FILTER_STORAGE_KEY, next);
        } catch {}
        this._applyDeviceFilter();
      });
    });
  }

  _applyDeviceFilter() {
    if (!this.container) return;
    const boxes = this.container.querySelectorAll(".ableton-device-box");
    let activeCount = 0;
    boxes.forEach((box) => {
      const isActive = Boolean(box.querySelector(".dev-power-btn.active"));
      if (isActive) activeCount += 1;
      const hidden = this._deviceFilter === "active" && !isActive;
      box.classList.toggle("fx-device-filtered-out", hidden);
      box.classList.toggle("fx-device-active", isActive);
      box.classList.toggle("fx-device-bypassed", !isActive);
    });

    const allBtn = this.container.querySelector("#fx-filter-all");
    const activeBtn = this.container.querySelector("#fx-filter-active");
    if (allBtn) {
      const isAll = this._deviceFilter === "all";
      allBtn.classList.toggle("active", isAll);
      allBtn.setAttribute("aria-pressed", String(isAll));
    }
    if (activeBtn) {
      const isAct = this._deviceFilter === "active";
      activeBtn.classList.toggle("active", isAct);
      activeBtn.setAttribute("aria-pressed", String(isAct));
      activeBtn.textContent = `ACTIVE (${activeCount})`;
    }

    const empty = this.container.querySelector("#fx-filter-empty");
    if (empty instanceof HTMLElement) {
      empty.style.display = this._deviceFilter === "active" && activeCount === 0 ? "flex" : "none";
    }
  }

  bindKnobs() {
    const knobs = this.container.querySelectorAll(".rotary-knob");
    const hintEl = this.container.querySelector("#fx-knob-hint");

    knobs.forEach(knob => {
      const param = knob.getAttribute("data-param");
      const min = parseFloat(knob.getAttribute("data-min"));
      const max = parseFloat(knob.getAttribute("data-max"));
      const unit = knob.getAttribute("data-unit");
      const defaultVal = parseFloat(knob.getAttribute("data-val"));
      const pointer = knob.querySelector(".knob-pointer");
      const valEl = knob.querySelector(".knob-value");
      const labelText = knob.querySelector(".knob-label")?.textContent?.trim() || param || "PARAM";
      const deviceName = knob.closest(".ableton-device-box")?.querySelector(".dev-name")?.textContent?.trim() || "FX";
      const minStr = formatKnobValue(min, unit);
      const maxStr = formatKnobValue(max, unit);

      const readCurrentVal = () => {
        const parsed = parseFloat(knob.getAttribute("data-val"));
        return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : min;
      };

      const updateHint = (v) => {
        const formatted = formatKnobValue(v, unit);
        const hint = `${deviceName} · ${labelText}: ${formatted} (${minStr}–${maxStr} · dbl-click reset)`;
        knob.title = hint;
        if (hintEl) hintEl.textContent = `${deviceName} · ${labelText}: ${formatted}`;
      };

      const updateKnobUi = v => {
        const clamped = Math.max(min, Math.min(max, v));
        knob.setAttribute("data-val", String(clamped));
        const range = max - min;
        const norm = range === 0 ? 0 : (clamped - min) / range;
        const deg = -140 + norm * 280; // -140 deg to +140 deg
        if (pointer) pointer.style.transform = `rotate(${deg}deg)`;
        if (valEl) valEl.innerText = formatKnobValue(clamped, unit);
      };

      const initVal = readCurrentVal();
      knob.setAttribute("role", "slider");
      knob.setAttribute("tabindex", "0");
      knob.setAttribute("aria-valuemin", String(min));
      knob.setAttribute("aria-valuemax", String(max));
      knob.setAttribute("aria-valuenow", String(initVal));
      knob.setAttribute("aria-label", `${deviceName} ${labelText}`);
      updateKnobUi(initVal);
      knob.title = `${deviceName} · ${labelText}: ${formatKnobValue(initVal, unit)} (${minStr}–${maxStr} · dbl-click reset)`;

      let isDragging = false;
      let dragLocked = false;
      let isTouch = false;
      let startX = 0;
      let startY = 0;
      let startVal = initVal;
      let knobTouchId = null;
      let lastTapAt = 0;

      const abortKnobDrag = () => {
        if (!isDragging) return;
        const wasLocked = dragLocked;
        knobTouchId = null;
        isDragging = false;
        dragLocked = false;
        if (this._activeKnobAbort === abortKnobDrag) {
          this._activeKnobAbort = null;
        }
        knob.classList.remove("is-dragging", "is-fine-tune");
        document.body.classList.remove("sg-knob-dragging");
        window.removeEventListener("mousemove", onPointerMove);
        window.removeEventListener("mouseup", onPointerEnd);
        window.removeEventListener("touchmove", onPointerMove);
        window.removeEventListener("touchend", onPointerEnd);
        window.removeEventListener("touchcancel", onPointerEnd);
        updateKnobUi(startVal);
        knob.setAttribute("aria-valuenow", String(startVal));
        updateHint(startVal);
        if (wasLocked) {
          this.dispatchParam(param, startVal);
        }
      };

      const onPointerStart = e => {
        if (!e.touches && e.button !== 0) return;
        isTouch = e.type === "touchstart";
        if (
          isTouch &&
          (this._twoFingerPanning || Date.now() < (this._twoFingerCooldownUntil || 0))
        ) {
          return;
        }
        // Use the finger that landed on THIS knob (changedTouches), never touches[0],
        // so a finger already holding a piano key can't hijack the knob.
        const pt = isTouch ? e.changedTouches?.[0] : e;
        if (!pt) return;
        knobTouchId = isTouch ? pt.identifier : null;
        // Read fresh data-val synced from audioCore.fxRack so touching a knob never jumps to a stale value
        startVal = readCurrentVal();
        updateHint(startVal);
        startX = pt.clientX;
        startY = pt.clientY;
        isDragging = true;
        // Mouse drags immediately; touch waits for clear vertical intent so horizontal scrolling never twists knobs
        dragLocked = !isTouch;
        if (isTouch) {
          this._activeKnobAbort = abortKnobDrag;
        }
        if (dragLocked) {
          this._pushUndoSnapshot();
          knob.classList.add("is-dragging");
          document.body.classList.add("sg-knob-dragging");
        }
        if (isTouch) {
          window.addEventListener("touchmove", onPointerMove, { passive: false });
          window.addEventListener("touchend", onPointerEnd);
          window.addEventListener("touchcancel", onPointerEnd);
        } else {
          window.addEventListener("mousemove", onPointerMove);
          window.addEventListener("mouseup", onPointerEnd);
        }
      };

      const onPointerMove = e => {
        if (!isDragging) return;
        if (isTouch && this._twoFingerPanning) {
          abortKnobDrag();
          return;
        }
        let pt = e;
        if (e.type === "touchmove") {
          pt = null;
          for (const t of e.changedTouches || []) {
            if (t.identifier === knobTouchId) {
              pt = t;
              break;
            }
          }
        }
        if (!pt) return;
        const dx = pt.clientX - startX;
        const dy = startY - pt.clientY; // Up is positive

        if (!dragLocked) {
          if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
          if (Math.abs(dx) > Math.abs(dy) * 1.15) {
            // User is scrolling the rack horizontally — abort knob drag cleanly
            onPointerEnd();
            return;
          }
          dragLocked = true;
          this._pushUndoSnapshot();
          knob.classList.add("is-dragging");
          document.body.classList.add("sg-knob-dragging");
        }

        if (e.cancelable) e.preventDefault();
        const isFine = Boolean(e.shiftKey) || (isTouch && Math.abs(dx) > 48);
        knob.classList.toggle("is-fine-tune", isFine);
        const travelPx = isFine ? 460 : 180;
        const range = max - min;
        const nextVal = Math.max(min, Math.min(max, startVal + (dy / travelPx) * range));
        updateKnobUi(nextVal);
        knob.setAttribute("aria-valuenow", String(nextVal));
        updateHint(nextVal);
        this.dispatchParam(param, nextVal);
      };

      const onPointerEnd = (e) => {
        // Ignore lifts of unrelated fingers (e.g. a held piano key) while dragging this knob
        if (e?.changedTouches && knobTouchId !== null) {
          let mine = false;
          for (const t of e.changedTouches) {
            if (t.identifier === knobTouchId) mine = true;
          }
          if (!mine) return;
        }
        const wasDragging = dragLocked;
        const wasTouch = isTouch;
        knobTouchId = null;
        isDragging = false;
        dragLocked = false;
        if (this._activeKnobAbort === abortKnobDrag) {
          this._activeKnobAbort = null;
        }
        knob.classList.remove("is-dragging", "is-fine-tune");
        document.body.classList.remove("sg-knob-dragging");
        window.removeEventListener("mousemove", onPointerMove);
        window.removeEventListener("mouseup", onPointerEnd);
        window.removeEventListener("touchmove", onPointerMove);
        window.removeEventListener("touchend", onPointerEnd);
        window.removeEventListener("touchcancel", onPointerEnd);
        if (wasDragging) {
          flushPendingLiveFxEdit();
          if (rustBridge.enabled && audioCore.fxRack) {
            rustBridge.syncFxNow(audioCore.fxRack);
          }
        } else if (wasTouch && e?.type === "touchend") {
          const now = Date.now();
          if (now - lastTapAt < 320) {
            lastTapAt = 0;
            setAndEmit(Number.isFinite(defaultVal) ? defaultVal : min);
          } else {
            lastTapAt = now;
          }
        }
      };

      const applyKnobVisualAndParam = (nextVal) => {
        const clamped = Math.max(min, Math.min(max, nextVal));
        updateKnobUi(clamped);
        knob.setAttribute("aria-valuenow", String(clamped));
        updateHint(clamped);
        this.dispatchParam(param, clamped);
        return clamped;
      };

      const setAndEmit = (nextVal) => {
        applyKnobVisualAndParam(nextVal);
        flushPendingLiveFxEdit();
        if (rustBridge.enabled && audioCore.fxRack) {
          rustBridge.syncFxNow(audioCore.fxRack);
        }
      };

      knob.addEventListener("mouseenter", () => updateHint(readCurrentVal()));
      knob.addEventListener("dblclick", (e) => {
        e.preventDefault();
        const targetVal = Number.isFinite(defaultVal) ? defaultVal : min;
        const startVal = readCurrentVal();
        animateNumericValues(
          `knob-reset-${param}`,
          { v: startVal },
          { v: targetVal },
          ({ v }) => applyKnobVisualAndParam(v),
          180,
          () => {
            flushPendingLiveFxEdit();
            if (rustBridge.enabled && audioCore.fxRack) {
              rustBridge.syncFxNow(audioCore.fxRack);
            }
          },
        );
      });
      knob.addEventListener("wheel", (e) => {
        e.preventDefault();
        const range = max - min;
        const step = range * (e.shiftKey ? 0.01 : 0.04);
        setAndEmit(readCurrentVal() + (e.deltaY < 0 ? step : -step));
      }, { passive: false });
      knob.addEventListener("keydown", (e) => {
        const range = max - min;
        const step = range * (e.shiftKey ? 0.01 : 0.05);
        if (e.key === "ArrowUp" || e.key === "ArrowRight") {
          e.preventDefault();
          setAndEmit(readCurrentVal() + step);
        } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
          e.preventDefault();
          setAndEmit(readCurrentVal() - step);
        } else if (e.key === "Home") {
          e.preventDefault();
          setAndEmit(min);
        } else if (e.key === "End") {
          e.preventDefault();
          setAndEmit(max);
        }
      });
      knob.addEventListener("mousedown", onPointerStart);
      knob.addEventListener("touchstart", onPointerStart, { passive: true });
    });
  }

  dispatchParam(param, val) {
    if (!audioCore.fxRack) audioCore.init();
    if (!audioCore.fxRack) return;
    const fx = audioCore.fxRack;

    switch (param) {
      case "piano-sympathetic":
        fx.pianoAcoustics?.setSympatheticResonance(val);
        break;
      case "piano-soundboard":
        fx.pianoAcoustics?.setSoundboardBloom(val);
        break;
      case "piano-hammer":
        fx.pianoAcoustics?.setHammerHardness(val);
        break;
      case "piano-pedal-noise":
        fx.pianoAcoustics?.setPedalNoise(val);
        break;

      case "comp-thresh":
        fx.compressor?.setThreshold(val);
        this._updateCompressorCurveSvg();
        break;
      case "comp-ratio":
        fx.compressor?.setRatio(val);
        this._updateCompressorCurveSvg();
        break;
      case "comp-attack":
        fx.compressor?.setAttack(val / 1000);
        break;
      case "comp-release":
        fx.compressor?.setRelease(val / 1000);
        break;
      case "comp-makeup":
        fx.compressor?.setMakeup(val);
        this._updateCompressorCurveSvg();
        break;
      case "comp-mix":
        fx.compressor?.setMix(val);
        break;

      case "crush-bits":
        fx.bitcrusher?.setBits(val);
        break;
      case "crush-downsample":
        fx.bitcrusher?.setDownsample(val);
        break;
      case "crush-drive":
        fx.bitcrusher?.setDrive(val);
        break;
      case "crush-mix":
        fx.bitcrusher?.setMix(val);
        break;

      case "widener-width":
        fx.stereoWidener?.setWidth(val);
        break;
      case "widener-haas":
        fx.stereoWidener?.setHaasDelay(val);
        break;
      case "widener-mix":
        fx.stereoWidener?.setMix(val);
        break;

      case "autopan-rate":
        fx.autopan.setRate(val);
        this._updateModGraphs();
        break;
      case "autopan-depth":
        fx.autopan.setDepth(val);
        this._updateModGraphs();
        break;
      case "autopan-mix":
        fx.autopan.setMix(val);
        this._updateModGraphs();
        break;

      case "chorus-mix":
        fx.chorus.setMix(val);
        this._updateModGraphs();
        break;
      case "chorus-rate":
        fx.chorus.setRate(val);
        this._updateModGraphs();
        break;
      case "chorus-depth":
        fx.chorus.setDepth(val);
        this._updateModGraphs();
        break;

      case "reverb-mix":
        fx.reverb.setMix(val);
        this._updateReverbGraphs();
        break;
      case "reverb-decay":
        fx.reverb.setDecay(val);
        this._updateReverbGraphs();
        break;
      case "reverb-predelay":
        fx.reverb.setPreDelay?.(val);
        this._updateReverbGraphs();
        break;
      case "reverb-damping":
        fx.reverb.setDamping?.(val);
        this._updateReverbGraphs();
        break;
      case "reverb-size":
        fx.reverb.setRoomSize(val);
        this._updateReverbGraphs();
        break;

      case "shimmer-mix":
        fx.shimmerReverb?.setMix(val);
        this._updateReverbGraphs();
        break;
      case "shimmer-amount":
        fx.shimmerReverb?.setShimmer(val);
        this._updateReverbGraphs();
        break;
      case "shimmer-decay":
        fx.shimmerReverb?.setDecay(val);
        this._updateReverbGraphs();
        break;

      case "delay-mix":
        fx.delay.setMix(val);
        this._updateDelayGraphs();
        break;
      case "delay-feedback":
        fx.delay.setFeedback(val);
        this._updateDelayGraphs();
        break;
      case "delay-time":
        fx.delay.setDivision(val);
        this._updateDelayGraphs();
        break;

      case "rotary-mix":
        fx.rotary.setMix(val);
        break;

      case "tube-drive":
        fx.tube.setDrive(val);
        this._updateSatGraphs();
        break;
      case "tube-tone":
        fx.tube.setTone(val);
        this._updateSatGraphs();
        break;

      case "phaser-mix":
        fx.phaser.setMix(val);
        this._updateModGraphs();
        break;
      case "phaser-rate":
        fx.phaser.setRate(val);
        this._updateModGraphs();
        break;

      case "spring-mix":
        fx.springReverb?.setMix(val);
        this._updateReverbGraphs();
        break;
      case "spring-tone":
        fx.springReverb?.setTone(val);
        break;
      case "spring-decay":
        fx.springReverb?.setDecay(val);
        this._updateReverbGraphs();
        break;

      case "slapback-mix":
        fx.slapback?.setMix(val);
        this._updateDelayGraphs();
        break;
      case "slapback-time":
        fx.slapback?.setDelayTime(val);
        this._updateDelayGraphs();
        break;
      case "slapback-tone":
        fx.slapback?.setTone(val);
        break;

      case "gated-mix":
        fx.gatedReverb?.setMix(val);
        this._updateReverbGraphs();
        break;
      case "gated-time":
        fx.gatedReverb?.setGateTime(val);
        this._updateReverbGraphs();
        break;

      case "tremolo-mix":
        fx.tremolo?.setMix(val);
        this._updateModGraphs();
        break;
      case "tremolo-rate":
        fx.tremolo?.setRate(val);
        this._updateModGraphs();
        break;
      case "tremolo-depth":
        fx.tremolo?.setDepth(val);
        this._updateModGraphs();
        break;

      case "tape-drive":
        fx.tapeSat?.setDrive(val);
        this._updateSatGraphs();
        break;
      case "tape-warmth":
        fx.tapeSat?.setWarmth(val);
        this._updateSatGraphs();
        break;
      case "tape-mix":
        fx.tapeSat?.setMix(val);
        break;

      case "eq-low":
        fx.masterEq.setLowGain(val);
        this._updateEqCurveSvg();
        break;
      case "eq-mid":
        fx.masterEq.setMidGain(val);
        this._updateEqCurveSvg();
        break;
      case "eq-high":
        fx.masterEq.setHighGain(val);
        this._updateEqCurveSvg();
        break;
    }

    const wasDirty = Boolean(this.fxPatchMemory?.dirty);
    notifyLiveFxEdit({ immediate: false });
    if (this.fxPatchMemory && !wasDirty) {
      this._syncFxPatchMemory();
    }

    if (rustBridge.enabled) {
      rustBridge.queueFxSync(fx);
    }
  }

  bindToggles() {
    const powerBtns = this.container.querySelectorAll(".dev-power-btn");
    powerBtns.forEach(btn => {
      const handleToggle = () => {
        this._pushUndoSnapshot();
        const dev = btn.getAttribute("data-dev");
        const isActive = btn.classList.toggle("active");
        btn.innerText = isActive ? "ON" : "OFF";
        if (isActive) {
          animateSvgStrokeDraw(btn.closest(".ableton-device-box"));
        }
        const bypassed = !isActive;

        if (!audioCore.fxRack) audioCore.init();
        if (!audioCore.fxRack) return;
        const fx = audioCore.fxRack;

        if (dev === "piano-acoustics") fx.pianoAcoustics?.setBypass(bypassed);
        if (dev === "compressor") fx.compressor?.setBypass(bypassed);
        if (dev === "auto-wah") fx.autoWah?.setBypass(bypassed);
        if (dev === "talkbox") fx.talkbox?.setBypass(bypassed);
        if (dev === "tube") fx.tube?.setBypass(bypassed);
        if (dev === "bitcrusher") fx.bitcrusher?.setBypass(bypassed);
        if (dev === "vinyl-lofi") fx.vinylLoFi?.setBypass(bypassed);
        if (dev === "stereo-widener") fx.stereoWidener?.setBypass(bypassed);
        if (dev === "autopan") fx.autopan?.setBypass(bypassed);
        if (dev === "phaser") fx.phaser?.setBypass(bypassed);
        if (dev === "flanger") fx.flanger?.setBypass(bypassed);
        if (dev === "chorus") fx.chorus?.setBypass(bypassed);
        if (dev === "rotary") fx.rotary?.setBypass(bypassed);
        if (dev === "tremolo") fx.tremolo?.setBypass(bypassed);
        if (dev === "slapback") fx.slapback?.setBypass(bypassed);
        if (dev === "dub-echo") fx.dubEcho?.setBypass(bypassed);
        if (dev === "delay") fx.delay?.setBypass(bypassed);
        if (dev === "spring-reverb") fx.springReverb?.setBypass(bypassed);
        if (dev === "shimmer-reverb") fx.shimmerReverb?.setBypass(bypassed);
        if (dev === "gated-reverb") fx.gatedReverb?.setBypass(bypassed);
        if (dev === "reverb") fx.reverb?.setBypass(bypassed);
        if (dev === "tape-sat") fx.tapeSat?.setBypass(bypassed);
        if (dev === "eq") fx.masterEq?.setBypass(bypassed);
        if (isActive && this.fxPatchMemory && !this.fxPatchMemory.enabled) {
          this.fxPatchMemory.enabled = true;
          this.fxPatchMemory._preOffSnapshot = null;
        }
        notifyLiveFxEdit({ immediate: true });
        if (this.fxPatchMemory) {
          this._syncFxPatchMemory();
        }
        this._applyDeviceFilter();
        if (rustBridge.enabled) {
          rustBridge.syncFxNow(fx);
        }
      };

      // Use click (not touchstart) so scrolling the FX rack on Android never randomly flips FX power buttons!
      btn.addEventListener("click", handleToggle);
    });

    const lidBtn = document.getElementById("piano-lid-btn");
    const handleLid = () => {
      if (audioCore.fxRack && audioCore.fxRack.pianoAcoustics) {
        const cur = audioCore.fxRack.pianoAcoustics.lidPosition;
        const next = cur === "open" ? "half" : cur === "half" ? "closed" : "open";
        audioCore.fxRack.pianoAcoustics.setLidPosition(next);
        lidBtn.innerText = `LID: ${next.toUpperCase()}`;
        notifyLiveFxEdit({ immediate: true });
        if (rustBridge.enabled) {
          rustBridge.syncFxNow(audioCore.fxRack);
        }
      }
    };
    lidBtn?.addEventListener("click", handleLid);

    const rotaryBtn = document.getElementById("rotary-speed-btn");
    const handleRotary = () => {
      if (audioCore.fxRack) {
        audioCore.fxRack.rotary.toggleSpeed();
        rotaryBtn.innerText = `SPEED: ${audioCore.fxRack.rotary.speedMode.toUpperCase()}`;
        notifyLiveFxEdit({ immediate: true });
        if (rustBridge.enabled) {
          rustBridge.syncFxNow(audioCore.fxRack);
        }
      }
    };
    rotaryBtn?.addEventListener("click", handleRotary);
  }

  _renderAfterPatchMemorySync(syncResult) {
    if (!this.container) return;
    if (syncResult?.changed) {
      const panel = this.container.querySelector("#fx-history-panel");
      if (panel && panel.open) panel.open = false;
    }
    this._syncUiFromRack();
  }

  syncWithRack(options = {}) {
    if (!audioCore.fxRack || !this.container) return;

    // On patch switch or app startup, clear stale OFF/active-entry state from
    // the previous patch, close any open settings panel from the old patch, and
    // auto-recall any saved FX setting for the newly active patch.
    if (!options.skipPatchMemory && !this._syncingPatchMemory) {
      this._syncingPatchMemory = true;
      try {
        syncActivePatchFxMemory({
          forceRecall: Boolean(options.forceRecall),
        });
      } finally {
        this._syncingPatchMemory = false;
      }
    }

    this._syncUiFromRack();
  }

  _syncUiFromRack() {
    if (!audioCore.fxRack || !this.container) return;
    const fx = audioCore.fxRack;

    // Active-preset + per-layer FX display: makes the rack VISIBLY respond to
    // preset switches (the master-chain state alone looks identical for most
    // presets). Reads the engine's active combi + layer FX on every sync.
    try {
      const ml = multiLayerEngine || null;
      const presetEl = document.getElementById("rack-active-preset");
      const lineEl = document.getElementById("rack-layer-fx-line");
      if (presetEl) {
        let name = getComponent("gigHud")?.getActiveSoundName?.() || null;
        if (!name) {
          if (ml?.isSplitMode) {
            const lo = ml.splitZones?.lower?.name || "Lower";
            const hi = ml.splitZones?.upper?.name || "Upper";
            name = `Split: ${lo} / ${hi}`;
          } else if (ml?.isTritonVaMode && ml?.activeTritonVaProg) {
            name = ml.activeTritonVaProg.name;
          } else if (ml?.isCombiMode && ml?.activeCombi) {
            name = ml.activeCombi.name;
          } else if (ml?.activeSingleInst) {
            // If it's a raw PCM instrument, grab the pretty name if available
            name = HD_SOUNDBANKS?.[ml.activeSingleInst]?.name || ml.activeSingleInst;
          }
        }
        presetEl.textContent = name ? `ACTIVE: ${name}` : "MASTER FX: DEFAULT";
      }
      if (lineEl) {
        const layers = ml?.layers || [];
        const fxSum = layers
          .map((l, i) => (l && l.enabled ? `L${i + 1}: ${String(l.fx || "clean").toUpperCase().replace(/_/g, " ")}` : null))
          .filter(Boolean)
          .join(" · ");
        lineEl.textContent = fxSum || "";
      }
    } catch (e) {}

    const devMap = {
      "piano-acoustics": fx.pianoAcoustics?.enabled,
      compressor: fx.compressor?.enabled,
      "auto-wah": fx.autoWah?.enabled,
      talkbox: fx.talkbox?.enabled,
      tube: fx.tube?.enabled,
      bitcrusher: fx.bitcrusher?.enabled,
      "vinyl-lofi": fx.vinylLoFi?.enabled,
      "stereo-widener": fx.stereoWidener?.enabled,
      autopan: fx.autopan?.enabled,
      phaser: fx.phaser?.enabled,
      flanger: fx.flanger?.enabled,
      chorus: fx.chorus?.enabled,
      rotary: fx.rotary?.enabled,
      tremolo: fx.tremolo?.enabled,
      slapback: fx.slapback?.enabled,
      "dub-echo": fx.dubEcho?.enabled,
      delay: fx.delay?.enabled,
      "spring-reverb": fx.springReverb?.enabled,
      "shimmer-reverb": fx.shimmerReverb?.enabled,
      "gated-reverb": fx.gatedReverb?.enabled,
      reverb: fx.reverb?.enabled,
      "tape-sat": fx.tapeSat?.enabled,
      eq: fx.masterEq?.enabled,
    };

    Object.entries(devMap).forEach(([dev, isEnabled]) => {
      const btn = this.container.querySelector(`.dev-power-btn[data-dev="${dev}"]`);
      if (btn) {
        btn.classList.toggle("active", !!isEnabled);
        btn.innerText = isEnabled ? "ON" : "OFF";
      }
    });

    const lidBtn = document.getElementById("piano-lid-btn");
    if (lidBtn && fx.pianoAcoustics) {
      lidBtn.innerText = `LID: ${fx.pianoAcoustics.lidPosition.toUpperCase()}`;
    }

    const rotaryBtn = document.getElementById("rotary-speed-btn");
    if (rotaryBtn && fx.rotary) {
      rotaryBtn.innerText = `SPEED: ${fx.rotary.speedMode.toUpperCase()}`;
    }

    // Sync all knob parameters
    if (fx.pianoAcoustics) {
      this.updateKnobVisual("piano-sympathetic", fx.pianoAcoustics.sympatheticAmount);
      this.updateKnobVisual("piano-soundboard", fx.pianoAcoustics.soundboardAmount);
      this.updateKnobVisual("piano-hammer", fx.pianoAcoustics.hammerHardness);
      this.updateKnobVisual("piano-pedal-noise", fx.pianoAcoustics.pedalNoiseAmount);
    }
    if (fx.compressor) {
      this.updateKnobVisual("comp-thresh", fx.compressor.threshold);
      this.updateKnobVisual("comp-ratio", fx.compressor.ratio);
      this.updateKnobVisual("comp-attack", fx.compressor.attack * 1000);
      this.updateKnobVisual("comp-release", (fx.compressor.release ?? 0.14) * 1000);
      this.updateKnobVisual("comp-makeup", fx.compressor.makeup);
      this.updateKnobVisual("comp-mix", fx.compressor.mix);
    }
    if (fx.bitcrusher) {
      this.updateKnobVisual("crush-bits", fx.bitcrusher.bits);
      this.updateKnobVisual("crush-downsample", fx.bitcrusher.downsampleFreq);
      this.updateKnobVisual("crush-drive", fx.bitcrusher.drive);
      this.updateKnobVisual("crush-mix", fx.bitcrusher.mix);
    }
    if (fx.stereoWidener) {
      this.updateKnobVisual("widener-width", fx.stereoWidener.width);
      this.updateKnobVisual("widener-haas", fx.stereoWidener.haasDelayMs);
      this.updateKnobVisual("widener-mix", fx.stereoWidener.mix);
    }
    if (fx.autopan) {
      this.updateKnobVisual("autopan-rate", fx.autopan.rate);
      this.updateKnobVisual("autopan-depth", fx.autopan.depth);
      this.updateKnobVisual("autopan-mix", fx.autopan.mix);
    }
    if (fx.chorus) {
      this.updateKnobVisual("chorus-mix", fx.chorus.mix);
      this.updateKnobVisual("chorus-rate", fx.chorus.rate);
      this.updateKnobVisual("chorus-depth", fx.chorus.depth);
    }
    if (fx.reverb) {
      this.updateKnobVisual("reverb-mix", fx.reverb.mix);
      this.updateKnobVisual("reverb-decay", fx.reverb.decay);
      this.updateKnobVisual("reverb-predelay", fx.reverb.preDelayMs ?? 18);
      this.updateKnobVisual("reverb-damping", fx.reverb.dampingHz ?? 4400);
    }
    if (fx.shimmerReverb) {
      this.updateKnobVisual("shimmer-mix", fx.shimmerReverb.mix);
      this.updateKnobVisual("shimmer-amount", fx.shimmerReverb.shimmerAmount);
      this.updateKnobVisual("shimmer-decay", fx.shimmerReverb.decay);
    }
    if (fx.delay) {
      this.updateKnobVisual("delay-mix", fx.delay.mix);
      this.updateKnobVisual("delay-feedback", fx.delay.feedback);
      this.updateKnobVisual("delay-time", fx.delay.division);
    }
    if (fx.rotary) {
      this.updateKnobVisual("rotary-mix", fx.rotary.mix);
    }
    if (fx.tube) {
      this.updateKnobVisual("tube-drive", fx.tube.drive);
      this.updateKnobVisual("tube-tone", fx.tube.tone);
    }
    if (fx.phaser) {
      this.updateKnobVisual("phaser-mix", fx.phaser.mix);
      this.updateKnobVisual("phaser-rate", fx.phaser.rate);
    }
    if (fx.springReverb) {
      this.updateKnobVisual("spring-mix", fx.springReverb.mix);
      this.updateKnobVisual("spring-tone", fx.springReverb.toneFreq);
      this.updateKnobVisual("spring-decay", fx.springReverb.decay);
    }
    if (fx.slapback) {
      this.updateKnobVisual("slapback-mix", fx.slapback.mix);
      this.updateKnobVisual("slapback-time", fx.slapback.delayTime);
      this.updateKnobVisual("slapback-tone", fx.slapback.tapeTone);
    }
    if (fx.gatedReverb) {
      this.updateKnobVisual("gated-mix", fx.gatedReverb.mix);
      this.updateKnobVisual("gated-time", fx.gatedReverb.gateHoldMs);
    }
    if (fx.tremolo) {
      this.updateKnobVisual("tremolo-mix", fx.tremolo.mix);
      this.updateKnobVisual("tremolo-rate", fx.tremolo.rate);
      this.updateKnobVisual("tremolo-depth", fx.tremolo.depth);
    }
    if (fx.tapeSat) {
      this.updateKnobVisual("tape-drive", fx.tapeSat.drive);
      this.updateKnobVisual("tape-warmth", fx.tapeSat.warmth);
      this.updateKnobVisual("tape-mix", fx.tapeSat.mix);
    }
    if (fx.masterEq) {
      this.updateKnobVisual("eq-low", fx.masterEq.lowDb);
      this.updateKnobVisual("eq-mid", fx.masterEq.midDb);
      this.updateKnobVisual("eq-high", fx.masterEq.highDb);
    }

    this._updateAllFxGraphs(true);
    this._syncFxPatchMemory();
    this._applyDeviceFilter();
  }

  _isLightTheme() {
    return (
      typeof document !== "undefined" &&
      document.documentElement?.getAttribute("data-theme") === "light"
    );
  }

  _bindTwoFingerScroll() {
    const scrollBay = this.container?.querySelector?.(".devices-scroll-bay");
    if (!scrollBay || scrollBay.dataset.twoFingerBound === "1") return;
    scrollBay.dataset.twoFingerBound = "1";

    const bayTouches = new Map();
    let prevMidX = 0;
    let prevMidY = 0;
    let vx = 0;
    let vy = 0;

    const getMidpoint = () => {
      const iter = bayTouches.values();
      const a = iter.next().value;
      const b = iter.next().value;
      if (!a || !b) return null;
      return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    };

    const stopMomentum = () => {
      if (this._twoFingerMomentumRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this._twoFingerMomentumRaf);
      }
      this._twoFingerMomentumRaf = 0;
    };

    const startMomentum = () => {
      stopMomentum();
      if (typeof requestAnimationFrame !== "function") return;
      if (Math.hypot(vx, vy) <= 1.5) return;
      const step = () => {
        scrollBay.scrollLeft -= vx;
        scrollBay.scrollTop -= vy;
        vx *= 0.9;
        vy *= 0.9;
        if (Math.hypot(vx, vy) >= 0.4) {
          this._twoFingerMomentumRaf = requestAnimationFrame(step);
        } else {
          this._twoFingerMomentumRaf = 0;
        }
      };
      this._twoFingerMomentumRaf = requestAnimationFrame(step);
    };

    scrollBay.addEventListener(
      "touchstart",
      (e) => {
        stopMomentum();
        for (const t of e.changedTouches || []) {
          bayTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
        }
        if (bayTouches.size >= 2) {
          this._twoFingerPanning = true;
          scrollBay.classList?.add("is-two-finger-panning");
          this._activeKnobAbort?.();
          this._activeGraphAbort?.();
          const mid = getMidpoint();
          if (mid) {
            prevMidX = mid.x;
            prevMidY = mid.y;
          }
          vx = 0;
          vy = 0;
          if (e.cancelable) e.preventDefault();
        }
      },
      { passive: false, capture: true },
    );

    scrollBay.addEventListener(
      "touchmove",
      (e) => {
        for (const t of e.changedTouches || []) {
          if (bayTouches.has(t.identifier)) {
            bayTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
          }
        }
        if (this._twoFingerPanning && bayTouches.size >= 2) {
          const mid = getMidpoint();
          if (mid) {
            const dx = mid.x - prevMidX;
            const dy = mid.y - prevMidY;
            scrollBay.scrollLeft -= dx;
            scrollBay.scrollTop -= dy;
            vx = vx * 0.45 + dx * 0.55;
            vy = vy * 0.45 + dy * 0.55;
            prevMidX = mid.x;
            prevMidY = mid.y;
          }
          if (e.cancelable) e.preventDefault();
        }
      },
      { passive: false, capture: true },
    );

    const onEnd = (e) => {
      for (const t of e.changedTouches || []) {
        bayTouches.delete(t.identifier);
      }
      if (this._twoFingerPanning && bayTouches.size < 2) {
        this._twoFingerPanning = false;
        this._twoFingerCooldownUntil = Date.now() + 260;
        scrollBay.classList?.remove("is-two-finger-panning");
        startMomentum();
      }
    };

    scrollBay.addEventListener("touchend", onEnd, { passive: true, capture: true });
    scrollBay.addEventListener("touchcancel", onEnd, { passive: true, capture: true });
  }

  _bindCompressorCurveDrag() {
    const svg = this.container?.querySelector("#fx-comp-curve-svg");
    if (!svg || svg.dataset.dragBound === "1") return;
    svg.dataset.dragBound = "1";

    let dragging = false;
    let pointerId = null;
    let startThresh = -24;
    let startRatio = 4;

    const abortCompDrag = () => {
      if (!dragging) return;
      const pid = pointerId;
      dragging = false;
      pointerId = null;
      this._draggingComp = false;
      if (this._activeGraphAbort === abortCompDrag) {
        this._activeGraphAbort = null;
      }
      if (pid !== null) svg.releasePointerCapture?.(pid);
      this.updateKnobVisual("comp-thresh", startThresh);
      this.updateKnobVisual("comp-ratio", startRatio);
      this.dispatchParam("comp-thresh", startThresh);
      this.dispatchParam("comp-ratio", startRatio);
      this._updateCompressorCurveSvg();
    };

    const applyFromPoint = (clientX, clientY, flush = false) => {
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (!audioCore.fxRack) audioCore.init();
      const comp = audioCore.fxRack?.compressor;
      if (comp && !comp.enabled) {
        comp.setBypass?.(false);
        const pwr = this.container?.querySelector('#dev-compressor .dev-power-btn');
        if (pwr) {
          pwr.classList.add("active");
          pwr.textContent = "ON";
        }
      }
      const nx = Math.max(0, Math.min(1, (clientX - rect.left - 6) / Math.max(1, rect.width - 12)));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top - 6) / Math.max(1, rect.height - 12)));
      const thresh = Math.round(-60 + nx * 60);
      const ratio = Math.round((1 + ny * 19) * 10) / 10;
      this.updateKnobVisual("comp-thresh", thresh);
      this.updateKnobVisual("comp-ratio", ratio);
      this.dispatchParam("comp-thresh", thresh);
      this.dispatchParam("comp-ratio", ratio);
      if (flush) {
        flushPendingLiveFxEdit();
        if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
      }
    };

    svg.addEventListener("pointerdown", (e) => {
      if (
        e.pointerType === "touch" &&
        (this._twoFingerPanning || Date.now() < (this._twoFingerCooldownUntil || 0))
      ) {
        return;
      }
      e.preventDefault();
      const comp = audioCore.fxRack?.compressor;
      startThresh = comp?.threshold ?? -24;
      startRatio = comp?.ratio ?? 4;
      dragging = true;
      pointerId = e.pointerId;
      this._draggingComp = true;
      if (e.pointerType === "touch") {
        this._activeGraphAbort = abortCompDrag;
      }
      svg.setPointerCapture?.(e.pointerId);
      applyFromPoint(e.clientX, e.clientY, false);
    });
    svg.addEventListener("pointermove", (e) => {
      if (!dragging || e.pointerId !== pointerId) return;
      if (this._twoFingerPanning) {
        this._activeGraphAbort?.();
        return;
      }
      applyFromPoint(e.clientX, e.clientY, false);
    });
    const end = (e) => {
      if (!dragging) return;
      if (pointerId !== null && e?.pointerId !== undefined && e.pointerId !== pointerId) return;
      dragging = false;
      pointerId = null;
      this._draggingComp = false;
      if (this._activeGraphAbort === abortCompDrag) {
        this._activeGraphAbort = null;
      }
      flushPendingLiveFxEdit();
      if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
      this._updateCompressorCurveSvg();
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
  }

  _bindAllFxGraphDrags() {
    const specs = [
      { id: "fx-autopan-curve-svg", devId: "dev-autopan", rackKey: "autopan", x: { param: "autopan-rate", min: 0.2, max: 8, def: 2.1, step: 0.1 }, y: { param: "autopan-depth", min: 0, max: 1, def: 0.85, step: 0.01 } },
      { id: "fx-chorus-curve-svg", devId: "dev-chorus", rackKey: "chorus", x: { param: "chorus-rate", min: 0.1, max: 8, def: 1.4, step: 0.1 }, y: { param: "chorus-depth", min: 0.1, max: 1, def: 0.6, step: 0.01 } },
      { id: "fx-reverb-curve-svg", devId: "dev-reverb", rackKey: "reverb", x: { param: "reverb-decay", min: 0.4, max: 7, def: 1.8, step: 0.1 }, y: { param: "reverb-mix", min: 0, max: 1, def: 0.15, step: 0.01 } },
      { id: "fx-shimmer-curve-svg", devId: "dev-shimmer-reverb", rackKey: "shimmerReverb", x: { param: "shimmer-decay", min: 0.5, max: 4, def: 2.0, step: 0.1 }, y: { param: "shimmer-mix", min: 0, max: 0.55, def: 0.28, step: 0.01 } },
      { id: "fx-delay-curve-svg", devId: "dev-delay", rackKey: "delay", x: { param: "delay-time", min: 0.125, max: 1.0, def: 0.375, step: 0.0625 }, y: { param: "delay-feedback", min: 0, max: 0.85, def: 0.45, step: 0.01 } },
      { id: "fx-tube-curve-svg", devId: "dev-tube", rackKey: "tube", x: { param: "tube-drive", min: 0, max: 1, def: 0.35, step: 0.01 }, y: { param: "tube-tone", min: 1000, max: 16000, def: 12000, step: 100 } },
      { id: "fx-phaser-curve-svg", devId: "dev-phaser", rackKey: "phaser", x: { param: "phaser-rate", min: 0.1, max: 5, def: 0.6, step: 0.05 }, y: { param: "phaser-mix", min: 0, max: 1, def: 0.5, step: 0.01 } },
      { id: "fx-spring-curve-svg", devId: "dev-spring-reverb", rackKey: "springReverb", x: { param: "spring-decay", min: 0.6, max: 4.5, def: 2.2, step: 0.1 }, y: { param: "spring-mix", min: 0, max: 1, def: 0.35, step: 0.01 } },
      { id: "fx-slapback-curve-svg", devId: "dev-slapback", rackKey: "slapback", x: { param: "slapback-time", min: 0.065, max: 0.14, def: 0.095, step: 0.005 }, y: { param: "slapback-mix", min: 0, max: 1, def: 0.35, step: 0.01 } },
      { id: "fx-gated-curve-svg", devId: "dev-gated-reverb", rackKey: "gatedReverb", x: { param: "gated-time", min: 80, max: 300, def: 180, step: 5 }, y: { param: "gated-mix", min: 0, max: 1, def: 0.45, step: 0.01 } },
      { id: "fx-tremolo-curve-svg", devId: "dev-tremolo", rackKey: "tremolo", x: { param: "tremolo-rate", min: 0.5, max: 12, def: 4.5, step: 0.1 }, y: { param: "tremolo-depth", min: 0, max: 1, def: 0.55, step: 0.01 } },
      { id: "fx-tape-curve-svg", devId: "dev-tape-sat", rackKey: "tapeSat", x: { param: "tape-drive", min: 0.05, max: 1, def: 0.35, step: 0.01 }, y: { param: "tape-warmth", min: 0.1, max: 1, def: 0.6, step: 0.01 } },
    ];

    const snap = (value, axis) => {
      const clamped = Math.max(axis.min, Math.min(axis.max, value));
      const stepped = Math.round(clamped / axis.step) * axis.step;
      const decimals = axis.step < 0.01 ? 4 : axis.step < 0.1 ? 3 : axis.step < 1 ? 2 : 0;
      return Math.max(axis.min, Math.min(axis.max, Number(stepped.toFixed(decimals))));
    };

    for (const spec of specs) {
      const svg = this.container?.querySelector(`#${spec.id}`);
      if (!svg || svg.dataset.dragBound === "1") continue;
      svg.dataset.dragBound = "1";
      const box = svg.closest?.(".fx-graph-box");

      let dragging = false;
      let pointerId = null;
      let lastTapAt = 0;
      let startXVal = spec.x.def;
      let startYVal = spec.y.def;

      const readKnobVal = (param, fallback) => {
        const el = this.container?.querySelector(`.rotary-knob[data-param="${param}"]`);
        const parsed = parseFloat(el?.getAttribute("data-val"));
        return Number.isFinite(parsed) ? parsed : fallback;
      };

      const abortGraphDrag = () => {
        if (!dragging) return;
        const pid = pointerId;
        dragging = false;
        pointerId = null;
        if (this._activeGraphAbort === abortGraphDrag) {
          this._activeGraphAbort = null;
        }
        if (pid !== null) svg.releasePointerCapture?.(pid);
        box?.classList.remove("is-dragging");
        this.updateKnobVisual(spec.x.param, startXVal);
        this.updateKnobVisual(spec.y.param, startYVal);
        this.dispatchParam(spec.x.param, startXVal);
        this.dispatchParam(spec.y.param, startYVal);
      };

      const enableDevice = () => {
        if (!audioCore.fxRack) audioCore.init();
        const fxNode = audioCore.fxRack?.[spec.rackKey];
        if (fxNode && fxNode.enabled === false) {
          fxNode.setBypass?.(false);
          const pwr = this.container?.querySelector(`#${spec.devId} .dev-power-btn`);
          if (pwr) {
            pwr.classList.add("active");
            pwr.textContent = "ON";
          }
        }
      };

      const applyValues = (xv, yv, flush = false) => {
        enableDevice();
        this.updateKnobVisual(spec.x.param, xv);
        this.updateKnobVisual(spec.y.param, yv);
        this.dispatchParam(spec.x.param, xv);
        this.dispatchParam(spec.y.param, yv);
        if (flush) {
          flushPendingLiveFxEdit();
          if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
        }
      };

      const applyFromPoint = (clientX, clientY, flush = false) => {
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = Math.max(0, Math.min(1, (clientX - rect.left - 6) / Math.max(1, rect.width - 12)));
        const ny = Math.max(0, Math.min(1, (clientY - rect.top - 6) / Math.max(1, rect.height - 12)));
        const xv = snap(spec.x.min + nx * (spec.x.max - spec.x.min), spec.x);
        const yv = snap(spec.y.min + (1 - ny) * (spec.y.max - spec.y.min), spec.y);
        applyValues(xv, yv, flush);
      };

      svg.addEventListener("pointerdown", (e) => {
        if (
          e.pointerType === "touch" &&
          (this._twoFingerPanning || Date.now() < (this._twoFingerCooldownUntil || 0))
        ) {
          return;
        }
        e.preventDefault();
        const now = Date.now();
        if (now - lastTapAt < 320) {
          lastTapAt = 0;
          applyValues(spec.x.def, spec.y.def, true);
          return;
        }
        lastTapAt = now;
        startXVal = readKnobVal(spec.x.param, spec.x.def);
        startYVal = readKnobVal(spec.y.param, spec.y.def);
        dragging = true;
        pointerId = e.pointerId;
        if (e.pointerType === "touch") {
          this._activeGraphAbort = abortGraphDrag;
        }
        box?.classList.add("is-dragging");
        svg.setPointerCapture?.(e.pointerId);
        applyFromPoint(e.clientX, e.clientY, false);
      });

      svg.addEventListener("pointermove", (e) => {
        if (!dragging || e.pointerId !== pointerId) return;
        if (this._twoFingerPanning) {
          this._activeGraphAbort?.();
          return;
        }
        applyFromPoint(e.clientX, e.clientY, false);
      });

      const end = (e) => {
        if (!dragging) return;
        if (pointerId !== null && e?.pointerId !== undefined && e.pointerId !== pointerId) return;
        dragging = false;
        pointerId = null;
        if (this._activeGraphAbort === abortGraphDrag) {
          this._activeGraphAbort = null;
        }
        box?.classList.remove("is-dragging");
        flushPendingLiveFxEdit();
        if (rustBridge.enabled && audioCore.fxRack) rustBridge.syncFxNow(audioCore.fxRack);
      };

      svg.addEventListener("pointerup", end);
      svg.addEventListener("pointercancel", end);
    }
  }

  _updateCompressorCurveSvg(override = null) {
    const svg = this.container?.querySelector("#fx-comp-curve-svg");
    if (!svg) return;
    const c = audioCore?.fxRack?.compressor;
    svg.innerHTML = renderCompressorCurveSvg({
      threshold: override?.threshold ?? c?.threshold ?? -24,
      ratio: override?.ratio ?? c?.ratio ?? 4,
      makeup: override?.makeup ?? c?.makeup ?? 3,
      isLight: this._isLightTheme(),
      dragging: Boolean(this._draggingComp),
    });
  }

  _updateReverbGraphs() {
    const fx = audioCore?.fxRack;
    const isLight = this._isLightTheme();
    const revSvg = this.container?.querySelector("#fx-reverb-curve-svg");
    if (revSvg) {
      revSvg.innerHTML = renderReverbEnvelopeSvg({
        mode: "hall",
        decay: fx?.reverb?.decay ?? 1.8,
        preDelayMs: fx?.reverb?.preDelayMs ?? 18,
        dampingHz: fx?.reverb?.dampingHz ?? 4400,
        mix: fx?.reverb?.mix ?? 0.2,
        isLight,
      });
    }
    const shimSvg = this.container?.querySelector("#fx-shimmer-curve-svg");
    if (shimSvg) {
      shimSvg.innerHTML = renderReverbEnvelopeSvg({
        mode: "shimmer",
        decay: fx?.shimmerReverb?.decay ?? 2.0,
        shimmerAmount: fx?.shimmerReverb?.shimmerAmount ?? 0.35,
        mix: Math.min(1, (fx?.shimmerReverb?.mix ?? 0.28) * 1.6),
        isLight,
      });
    }
    const sprSvg = this.container?.querySelector("#fx-spring-curve-svg");
    if (sprSvg) {
      sprSvg.innerHTML = renderReverbEnvelopeSvg({
        mode: "spring",
        decay: fx?.springReverb?.decay ?? 2.2,
        mix: fx?.springReverb?.mix ?? 0.35,
        isLight,
      });
    }
    const gateSvg = this.container?.querySelector("#fx-gated-curve-svg");
    if (gateSvg) {
      gateSvg.innerHTML = renderReverbEnvelopeSvg({
        mode: "gated",
        gateHoldMs: fx?.gatedReverb?.gateHoldMs ?? 180,
        mix: fx?.gatedReverb?.mix ?? 0.45,
        isLight,
      });
    }
  }

  _updateDelayGraphs() {
    const fx = audioCore?.fxRack;
    const isLight = this._isLightTheme();
    const delSvg = this.container?.querySelector("#fx-delay-curve-svg");
    if (delSvg) {
      delSvg.innerHTML = renderDelayTapsSvg({
        mix: fx?.delay?.mix ?? 0.25,
        feedback: fx?.delay?.feedback ?? 0.45,
        division: fx?.delay?.division ?? 0.375,
        slapback: false,
        isLight,
      });
    }
    const slapSvg = this.container?.querySelector("#fx-slapback-curve-svg");
    if (slapSvg) {
      slapSvg.innerHTML = renderDelayTapsSvg({
        mix: fx?.slapback?.mix ?? 0.35,
        division: fx?.slapback?.delayTime ?? 0.095,
        slapback: true,
        isLight,
      });
    }
  }

  _updateModGraphs() {
    const fx = audioCore?.fxRack;
    const isLight = this._isLightTheme();
    const apSvg = this.container?.querySelector("#fx-autopan-curve-svg");
    if (apSvg) {
      apSvg.innerHTML = renderLfoWaveSvg({
        rate: fx?.autopan?.rate ?? 2.1,
        depth: fx?.autopan?.depth ?? 0.85,
        mix: fx?.autopan?.mix ?? 0.85,
        mode: "autopan",
        isLight,
      });
    }
    const chSvg = this.container?.querySelector("#fx-chorus-curve-svg");
    if (chSvg) {
      chSvg.innerHTML = renderLfoWaveSvg({
        rate: fx?.chorus?.rate ?? 1.4,
        depth: fx?.chorus?.depth ?? 0.6,
        mix: fx?.chorus?.mix ?? 0.4,
        mode: "chorus",
        isLight,
      });
    }
    const phSvg = this.container?.querySelector("#fx-phaser-curve-svg");
    if (phSvg) {
      phSvg.innerHTML = renderLfoWaveSvg({
        rate: fx?.phaser?.rate ?? 0.6,
        depth: 0.85,
        mix: fx?.phaser?.mix ?? 0.5,
        mode: "phaser",
        isLight,
      });
    }
    const trSvg = this.container?.querySelector("#fx-tremolo-curve-svg");
    if (trSvg) {
      trSvg.innerHTML = renderLfoWaveSvg({
        rate: fx?.tremolo?.rate ?? 4.5,
        depth: fx?.tremolo?.depth ?? 0.55,
        mix: fx?.tremolo?.mix ?? 0.6,
        mode: "tremolo",
        isLight,
      });
    }
  }

  _updateSatGraphs() {
    const fx = audioCore?.fxRack;
    const isLight = this._isLightTheme();
    const tubeSvg = this.container?.querySelector("#fx-tube-curve-svg");
    if (tubeSvg) {
      tubeSvg.innerHTML = renderSaturationCurveSvg({
        drive: fx?.tube?.drive ?? 0.35,
        warmth: 0.5,
        isLight,
      });
    }
    const tapeSvg = this.container?.querySelector("#fx-tape-curve-svg");
    if (tapeSvg) {
      tapeSvg.innerHTML = renderSaturationCurveSvg({
        drive: fx?.tapeSat?.drive ?? 0.35,
        warmth: fx?.tapeSat?.warmth ?? 0.6,
        isLight,
      });
    }
  }

  _updateAllFxGraphs(morph = false) {
    const eq = audioCore?.fxRack?.masterEq;
    const c = audioCore?.fxRack?.compressor;
    const targetEq = {
      low: Number.isFinite(Number(eq?.lowDb)) ? Number(eq.lowDb) : 1.0,
      mid: Number.isFinite(Number(eq?.midDb)) ? Number(eq.midDb) : 0.0,
      high: Number.isFinite(Number(eq?.highDb)) ? Number(eq.highDb) : 1.8,
    };
    const targetComp = {
      threshold: Number.isFinite(Number(c?.threshold)) ? Number(c.threshold) : -24,
      ratio: Number.isFinite(Number(c?.ratio)) ? Number(c.ratio) : 4,
      makeup: Number.isFinite(Number(c?.makeup)) ? Number(c.makeup) : 3,
    };

    if (morph && this._lastEqGraph && this._lastCompGraph) {
      animateNumericValues("fx-eq-curve", this._lastEqGraph, targetEq, (v) => {
        this._updateEqCurveSvg(v);
      });
      animateNumericValues("fx-comp-curve", this._lastCompGraph, targetComp, (v) => {
        this._updateCompressorCurveSvg(v);
      });
    } else {
      this._updateEqCurveSvg(targetEq);
      this._updateCompressorCurveSvg(targetComp);
    }
    this._lastEqGraph = targetEq;
    this._lastCompGraph = targetComp;
    this._updateReverbGraphs();
    this._updateDelayGraphs();
    this._updateModGraphs();
    this._updateSatGraphs();
  }

  _bindEqCurveDrag() {
    const svg = this.container?.querySelector("#fx-eq-curve-svg");
    if (!svg || svg.dataset.dragBound === "1") return;
    svg.dataset.dragBound = "1";

    let activeBand = null;
    let activePointerId = null;
    let lastTapBand = null;
    let lastTapAt = 0;
    let startEqDb = 0;

    const readEqBandDb = (band) => {
      const eq = audioCore.fxRack?.masterEq;
      if (band === "eq-low") return Number(eq?.lowGain ?? 0);
      if (band === "eq-high") return Number(eq?.highGain ?? 0);
      return Number(eq?.midGain ?? 0);
    };

    const abortEqDrag = () => {
      if (!activeBand) return;
      const band = activeBand;
      const pid = activePointerId;
      activeBand = null;
      activePointerId = null;
      this._draggingEqBand = null;
      if (this._activeGraphAbort === abortEqDrag) {
        this._activeGraphAbort = null;
      }
      if (pid !== null) svg.releasePointerCapture?.(pid);
      this.updateKnobVisual(band, startEqDb);
      this.dispatchParam(band, startEqDb);
      this._updateEqCurveSvg();
    };

    const pickBandFromClientX = (clientX) => {
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return "eq-mid";
      const x = ((clientX - rect.left) / rect.width) * 240;
      if (x < 80) return "eq-low";
      if (x < 160) return "eq-mid";
      return "eq-high";
    };

    const dbFromClientY = (clientY) => {
      const rect = svg.getBoundingClientRect();
      if (rect.height <= 0) return 0;
      const y = ((clientY - rect.top) / rect.height) * 68;
      const raw = ((34 - y) / 24) * 12;
      const clamped = Math.max(-12, Math.min(12, raw));
      return Math.round(clamped * 10) / 10;
    };

    const applyEqBand = (param, db, flush = false) => {
      if (!audioCore.fxRack) audioCore.init();
      const eq = audioCore.fxRack?.masterEq;
      if (eq && eq.enabled === false) {
        eq.setBypass?.(false);
        const eqPower = this.container?.querySelector('#dev-eq .dev-power-btn');
        if (eqPower) {
          eqPower.classList.add("active");
          eqPower.textContent = "ON";
        }
      }
      this.updateKnobVisual(param, db);
      this.dispatchParam(param, db);
      if (flush) {
        flushPendingLiveFxEdit();
        if (rustBridge.enabled && audioCore.fxRack) {
          rustBridge.syncFxNow(audioCore.fxRack);
        }
      }
    };

    svg.addEventListener("pointerdown", (e) => {
      if (
        e.pointerType === "touch" &&
        (this._twoFingerPanning || Date.now() < (this._twoFingerCooldownUntil || 0))
      ) {
        return;
      }
      e.preventDefault();
      const band = pickBandFromClientX(e.clientX);
      const now = Date.now();
      if (now - lastTapAt < 320 && lastTapBand === band) {
        lastTapAt = 0;
        lastTapBand = null;
        this._draggingEqBand = null;
        applyEqBand(band, 0.0, true);
        return;
      }
      lastTapBand = band;
      lastTapAt = now;
      startEqDb = readEqBandDb(band);
      activeBand = band;
      activePointerId = e.pointerId;
      this._draggingEqBand = band;
      if (e.pointerType === "touch") {
        this._activeGraphAbort = abortEqDrag;
      }
      svg.setPointerCapture?.(e.pointerId);
      applyEqBand(band, dbFromClientY(e.clientY), false);
    });

    svg.addEventListener("pointermove", (e) => {
      if (!activeBand || e.pointerId !== activePointerId) return;
      if (this._twoFingerPanning) {
        this._activeGraphAbort?.();
        return;
      }
      applyEqBand(activeBand, dbFromClientY(e.clientY), false);
    });

    const endDrag = (e) => {
      if (!activeBand) return;
      if (activePointerId !== null && e?.pointerId !== undefined && e.pointerId !== activePointerId) {
        return;
      }
      activeBand = null;
      activePointerId = null;
      this._draggingEqBand = null;
      if (this._activeGraphAbort === abortEqDrag) {
        this._activeGraphAbort = null;
      }
      flushPendingLiveFxEdit();
      if (rustBridge.enabled && audioCore.fxRack) {
        rustBridge.syncFxNow(audioCore.fxRack);
      }
      this._updateEqCurveSvg();
    };

    svg.addEventListener("pointerup", endDrag);
    svg.addEventListener("pointercancel", endDrag);
  }

  _updateEqCurveSvg(override = null) {
    const svg = this.container?.querySelector("#fx-eq-curve-svg");
    if (!svg) return;
    const eq = audioCore?.fxRack?.masterEq;
    const clampDb = (v, d) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(-12, Math.min(12, n)) : d;
    };
    const low = clampDb(override?.low ?? eq?.lowDb, 1.0);
    const mid = clampDb(override?.mid ?? eq?.midDb, 0.0);
    const high = clampDb(override?.high ?? eq?.highDb, 1.8);
    const dbToY = (db) => Math.round((34 - (db / 12) * 24) * 10) / 10;
    const y0 = dbToY(0);
    const yL = dbToY(low);
    const yM = dbToY(mid);
    const yH = dbToY(high);
    const rL = this._draggingEqBand === "eq-low" ? 7.5 : 6;
    const rM = this._draggingEqBand === "eq-mid" ? 7.5 : 6;
    const rH = this._draggingEqBand === "eq-high" ? 7.5 : 6;
    const isLight =
      typeof document !== "undefined" &&
      document.documentElement?.getAttribute("data-theme") === "light";
    const gridStroke = isLight ? "#e2e5f0" : "#262836";
    const zeroStroke = isLight ? "#cbd5e1" : "#3a3d4e";
    const curveStroke = isLight ? "#0f172a" : "#e8e9f0";

    const d = `M 0 ${yL} C 35 ${yL}, 60 ${yL}, 82 ${((yL + yM) / 2).toFixed(1)} S 105 ${yM}, 120 ${yM} S 145 ${yM}, 168 ${((yM + yH) / 2).toFixed(1)} S 205 ${yH}, 240 ${yH}`;
    const fillL = `M 0 ${y0} L 0 ${yL} C 35 ${yL}, 60 ${yL}, 82 ${((yL + yM) / 2).toFixed(1)} L 82 ${y0} Z`;
    const fillM = `M 82 ${y0} L 82 ${((yL + yM) / 2).toFixed(1)} S 105 ${yM}, 120 ${yM} S 145 ${yM}, 168 ${((yM + yH) / 2).toFixed(1)} L 168 ${y0} Z`;
    const fillH = `M 168 ${y0} L 168 ${((yM + yH) / 2).toFixed(1)} S 205 ${yH}, 240 ${yH} L 240 ${y0} Z`;

    svg.innerHTML = `
      <line x1="0" y1="10" x2="240" y2="10" stroke="${gridStroke}" stroke-width="1"/>
      <line x1="0" y1="58" x2="240" y2="58" stroke="${gridStroke}" stroke-width="1"/>
      <line x1="60" y1="0" x2="60" y2="68" stroke="${gridStroke}" stroke-width="1"/>
      <line x1="120" y1="0" x2="120" y2="68" stroke="${gridStroke}" stroke-width="1"/>
      <line x1="180" y1="0" x2="180" y2="68" stroke="${gridStroke}" stroke-width="1"/>
      <line x1="0" y1="${y0}" x2="240" y2="${y0}" stroke="${zeroStroke}" stroke-width="1" stroke-dasharray="3 3"/>
      <path d="${fillL}" fill="rgba(123, 92, 230, 0.28)"/>
      <path d="${fillM}" fill="rgba(61, 130, 224, 0.26)"/>
      <path d="${fillH}" fill="rgba(212, 147, 52, 0.28)"/>
      <path d="${d}" fill="none" stroke="${curveStroke}" stroke-width="1.8" stroke-linecap="round"/>
      <circle data-band="eq-low" cx="38" cy="${yL}" r="${rL}" fill="#7b5ce6" stroke="#16171f" stroke-width="1.5"/>
      <text x="38" y="${yL + 3}" text-anchor="middle" font-size="7" font-weight="700" fill="#fff">1</text>
      <circle data-band="eq-mid" cx="120" cy="${yM}" r="${rM}" fill="#3d82e0" stroke="#16171f" stroke-width="1.5"/>
      <text x="120" y="${yM + 3}" text-anchor="middle" font-size="7" font-weight="700" fill="#fff">2</text>
      <circle data-band="eq-high" cx="202" cy="${yH}" r="${rH}" fill="#d49334" stroke="#16171f" stroke-width="1.5"/>
      <text x="202" y="${yH + 3}" text-anchor="middle" font-size="7" font-weight="700" fill="#16171f">3</text>
    `;
  }
}

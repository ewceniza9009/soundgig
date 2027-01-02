/**
 * Split Keyboard Console — dedicated workspace view.
 * Two-column assignment with searchable instrument combo boxes.
 */

import { multiLayerEngine, COMBI_TIMBRES } from "../audio/multi-layer-engine.js";
import { LAYER_FX_OPTIONS } from "../audio/native-pcm-engine.js";
import {
  splitPresetStore,
  FACTORY_SPLIT_PRESETS,
  MAX_SPLIT_PRESETS,
} from "../storage/split-preset-store.js";
import { CustomModal } from "./custom-modal.js";
import { getComponent } from "./component-registry.js";
import { timbreSearchModal } from "./timbre-search-modal.js";
import { isStageLocked } from "../utils/stage-lock.js";
import { sgIcon } from "../utils/icons.js";
import { saveAutoGigBackupBeforeRiskyChange } from "../storage/auto-gig-backup.js";
import { animateSplitBoundaryMorph } from "../utils/motion.js";
import { announceStatus } from "../utils/keyboard-note-helper.js";

const esc = s => String(s).replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const midiName = m => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
const SPLIT_MIN_MIDI = 36; // C2
const SPLIT_MAX_MIDI = 96; // C7

const splitMapPct = (point) =>
  Math.max(8, Math.min(92, ((point - 21) / (108 - 21)) * 100));

export class SplitConsoleUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this._learnSplitArmed = false;
    this._ledTimers = { lower: null, upper: null };
    this._noteHook = (midiNote, isDown) => {
      if (!isDown) return;
      if (this._learnSplitArmed) {
        this._learnSplitArmed = false;
        const clamped = Math.max(SPLIT_MIN_MIDI, Math.min(SPLIT_MAX_MIDI, midiNote));
        splitPresetStore.clearActiveIfFactory();
        saveAutoGigBackupBeforeRiskyChange();
        multiLayerEngine.setSplitPointMidi(clamped);
        const learnBtn = this.container?.querySelector("#btn-split-learn");
        if (learnBtn) {
          learnBtn.classList.remove("is-armed");
          learnBtn.setAttribute("aria-pressed", "false");
          learnBtn.textContent = "LEARN SPLIT";
        }
        announceStatus(`Split point learned: ${midiName(clamped)}`);
        return;
      }
      if (!multiLayerEngine.isSplitMode) return;
      const zoneKey = midiNote < multiLayerEngine.splitPointMidi ? "lower" : "upper";
      const led = this.container?.querySelector(`#split-led-${zoneKey}`);
      if (led) {
        led.classList.add("is-lit");
        if (this._ledTimers[zoneKey]) clearTimeout(this._ledTimers[zoneKey]);
        this._ledTimers[zoneKey] = setTimeout(() => {
          led.classList.remove("is-lit");
          this._ledTimers[zoneKey] = null;
        }, 140);
      }
    };
    multiLayerEngine.registerNoteHook?.(this._noteHook);

    this.render();
    this._bindDocClickOutside();
    this.bindCombos();
    this.bindEvents();
    this._splitListener = () => this.syncFromEngine();
    this._feedbackTimers = new Map();
    this._lastSplitPoint = multiLayerEngine.splitPointMidi;
    multiLayerEngine.addSplitChangeListener(this._splitListener);
  }

  // Bound once — see MultiLayerUI._bindDocClickOutside. Kept here so re-creating
  // the view never stacks duplicate document listeners.
  _bindDocClickOutside() {
    if (this._outsideClickHandler) return;
    this._outsideClickHandler = (e) => {
      if (!this.container) return;
      this.container.querySelectorAll(".timbre-combo-list.open").forEach(list => {
        const combo = list.closest(".timbre-combo");
        if (combo && !combo.contains(e.target)) list.classList.remove("open");
      });
    };
    document.addEventListener("click", this._outsideClickHandler);
  }

  dispose() {
    if (this._outsideClickHandler) {
      document.removeEventListener("click", this._outsideClickHandler);
      this._outsideClickHandler = null;
    }
    if (this._splitListener) {
      multiLayerEngine.removeSplitChangeListener(this._splitListener);
      this._splitListener = null;
    }
    if (this._feedbackTimers) {
      for (const timer of this._feedbackTimers.values()) clearTimeout(timer);
      this._feedbackTimers.clear();
    }
  }

  _buildPresetSelectOptionsHtml() {
    const userPresets = splitPresetStore.getAll();
    const activeRef = splitPresetStore.activePresetId || "";
    const hasMatch =
      (activeRef.startsWith("user:") && userPresets.some((p) => `user:${p.id}` === activeRef)) ||
      (activeRef.startsWith("factory:") &&
        FACTORY_SPLIT_PRESETS.some((p) => `factory:${p.id}` === activeRef));
    const selectedRef = hasMatch ? activeRef : "";
    const parts = [
      `<option value=""${selectedRef === "" ? " selected" : ""}>Current Split (Unsaved)</option>`,
    ];
    if (userPresets.length > 0) {
      parts.push(
        `<optgroup label="SAVED SPLITS">${userPresets
          .map((p) => {
            const val = `user:${p.id}`;
            return `<option value="${esc(val)}"${selectedRef === val ? " selected" : ""}>${esc(p.name)}</option>`;
          })
          .join("")}</optgroup>`,
      );
    }
    parts.push(
      `<optgroup label="FACTORY SPLITS">${FACTORY_SPLIT_PRESETS.map((p) => {
        const val = `factory:${p.id}`;
        return `<option value="${esc(val)}"${selectedRef === val ? " selected" : ""}>${esc(p.name)}</option>`;
      }).join("")}</optgroup>`,
    );
    return parts.join("");
  }

  _isUserPresetSelected() {
    const activeRef = splitPresetStore.activePresetId;
    return !!(
      typeof activeRef === "string" &&
      activeRef.startsWith("user:") &&
      splitPresetStore.getById(activeRef.slice(5))
    );
  }

  _syncPresetBar() {
    const sel = this.container?.querySelector("#split-preset-select");
    if (sel) {
      const nextHtml = this._buildPresetSelectOptionsHtml();
      if (this._lastPresetOptionsHtml !== nextHtml) {
        sel.innerHTML = nextHtml;
        this._lastPresetOptionsHtml = nextHtml;
      }
      const activeRef = splitPresetStore.activePresetId || "";
      const hasOption = Array.from(sel.options).some((opt) => opt.value === activeRef);
      sel.value = hasOption ? activeRef : "";
    }
    const userSelected = this._isUserPresetSelected();
    for (const id of ["#btn-split-update", "#btn-split-rename", "#btn-split-delete"]) {
      const btn = this.container?.querySelector(id);
      if (btn instanceof HTMLButtonElement) btn.disabled = !userSelected;
    }
  }

  _flashBtn(id, label, original) {
    const btn = this.container?.querySelector(id);
    if (!btn) return;
    btn.textContent = label;
    const prev = this._feedbackTimers.get(id);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      const liveBtn = this.container?.querySelector(id);
      if (liveBtn) liveBtn.textContent = original;
      this._feedbackTimers.delete(id);
    }, 1200);
    this._feedbackTimers.set(id, t);
  }

  _notifyHud() {
    getComponent("gigHud")?.syncSoundDisplay?.();
    getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
    try { getComponent("fxRackUI")?.syncWithRack?.(); } catch (_e) {}
  }

  displayForZone(z) {
    if (!z.inst || z.inst === "current_stack") return "Follow Current Stack";
    return z.name || z.inst;
  }

  render() {
    if (!this.container) return;
    const split = multiLayerEngine.splitZones;
    const on = multiLayerEngine.isSplitMode;
    const point = multiLayerEngine.splitPointMidi;

    const zoneCard = (zk, z) => {
      const isLower = zk === "lower";
      return `
        <div class="split-card ${isLower ? "split-card-lower" : "split-card-upper"}">
          <div class="split-card-side">
            <span class="split-card-tag-row">
              <span class="split-zone-led" id="split-led-${zk}" aria-hidden="true"></span>
              <span class="split-card-tag">${isLower ? "LEFT / LOW KEYS" : "RIGHT / HIGH KEYS"}</span>
            </span>
            <h3 class="split-card-title">${isLower ? "LOWER ZONE" : "UPPER ZONE"}</h3>
            <p class="split-card-hint">${isLower ? "Plays any note BELOW the split point" : "Plays any note AT or ABOVE the split point"}</p>
          </div>
          <div class="split-card-controls">
            <label class="split-label">SOUND / INSTRUMENT</label>
            <div class="strip-inst-picker" data-split-zone="${zk}">
              <button type="button" class="timbre-picker-trigger split-timbre-trigger" data-split-zone="${zk}" title="Click to browse zone sound">
                <div class="timbre-trigger-info">
                  <span class="timbre-trigger-badge ${!z.inst || z.inst === "current_stack" ? "badge-auto" : (z.inst?.startsWith("va:") ? "badge-va" : "badge-pcm")}">
                    ${!z.inst || z.inst === "current_stack" ? "AUTO" : (z.inst?.startsWith("va:") ? "VA" : "PCM")}
                  </span>
                  <span class="timbre-trigger-name">${esc(this.displayForZone(z))}</span>
                </div>
                <span class="timbre-trigger-icon" aria-hidden="true">${sgIcon("search", 13)}</span>
              </button>
            </div>
            <label class="split-label">INSERT EFFECT</label>
            <select class="split-fx-select" data-zone="${zk}">
              ${Object.values(LAYER_FX_OPTIONS)
                .map(f => `<option value="${esc(f.id)}" ${z.fx === f.id ? "selected" : ""}>${esc(f.name)}</option>`)
                .join("")}
            </select>
            <div class="split-card-row">
              <label class="split-label">OCTAVE</label>
              <button class="split-oct-btn" data-zone="${zk}" data-oct="-1">-12</button>
              <span class="split-oct-val" id="split-card-oct-${zk}">${z.oct >= 0 ? "+" : ""}${z.oct}</span>
              <button class="split-oct-btn" data-zone="${zk}" data-oct="1">+12</button>
              <label class="split-label">VOLUME</label>
              <input type="range" class="split-vol" data-zone="${zk}" min="0" max="1.5" step="0.05" value="${z.gain}" />
              <span class="split-vol-val" id="split-card-vol-${zk}">${Math.round(z.gain * 100)}%</span>
              <button type="button" class="split-sustain-btn ${z.sustain !== false ? "on" : ""}" data-zone="${zk}" aria-pressed="${z.sustain !== false ? "true" : "false"}" title="Allow sustain pedal for ${isLower ? "Lower" : "Upper"} zone">SUS ${z.sustain !== false ? "ON" : "OFF"}</button>
            </div>
            <div class="split-card-current" id="split-card-current-${zk}">${this.currentLabel(zk, z)}</div>
          </div>
        </div>
      `;
    };

    const lowerEndName = midiName(Math.max(21, point - 1));
    const upperStartName = midiName(point);
    const splitPct = splitMapPct(point);
    const presetOptionsHtml = this._buildPresetSelectOptionsHtml();
    this._lastPresetOptionsHtml = presetOptionsHtml;
    const userSelected = this._isUserPresetSelected();

    this.container.innerHTML = `
      <div class="split-console-view ${on ? "on" : ""}">
        <div class="split-console-header">
          <div class="split-header-title-wrap">
            <span class="combi-pill">${sgIcon("split", 11)} SPLIT CONSOLE</span>
            <h2 class="split-console-title">Dual-Zone Keyboard Split</h2>
          </div>
          <div class="split-master-area">
            <label class="split-label">STATUS</label>
            <div class="split-status-badge ${on ? "on" : ""}" id="split-status-badge">${on ? "SPLIT ACTIVE" : "SPLIT OFF"}</div>
            <label class="split-label" for="split-console-point-select">SPLIT POINT</label>
            <select id="split-console-point-select" class="split-point-select">
              ${Array.from(
                { length: SPLIT_MAX_MIDI - SPLIT_MIN_MIDI + 1 },
                (_, i) => i + SPLIT_MIN_MIDI,
              )
                .map(m => `<option value="${m}" ${m === point ? "selected" : ""}>${midiName(m)}</option>`)
                .join("")}
            </select>
            <button type="button" class="split-preset-btn split-learn-btn ${this._learnSplitArmed ? "is-armed" : ""}" id="btn-split-learn" aria-pressed="${this._learnSplitArmed ? "true" : "false"}" title="Tap then press any key to set split point">${this._learnSplitArmed ? "PRESS KEY…" : "LEARN SPLIT"}</button>
          </div>
        </div>

        <div class="split-presets-bar">
          <label class="split-label" for="split-preset-select">PRESETS</label>
          <select id="split-preset-select" class="split-preset-select" aria-label="Split combinations">
            ${presetOptionsHtml}
          </select>
          <div class="split-presets-actions">
            <button type="button" class="split-preset-btn" id="btn-split-swap" title="Swap Lower and Upper zone sounds">⇄ SWAP</button>
            <button type="button" class="split-preset-btn split-preset-btn-primary" id="btn-split-save" title="Save current split combination">+ SAVE</button>
            <button type="button" class="split-preset-btn" id="btn-split-update" title="Update selected saved split" ${userSelected ? "" : "disabled"}>UPDATE</button>
            <button type="button" class="split-preset-btn" id="btn-split-rename" title="Rename selected saved split" ${userSelected ? "" : "disabled"}>RENAME</button>
            <button type="button" class="split-preset-btn split-preset-btn-danger" id="btn-split-delete" title="Delete selected saved split" ${userSelected ? "" : "disabled"}>DELETE</button>
          </div>
        </div>

        <!-- Draggable Live 88-Key Visual Split Diagram -->
        <div
          class="split-visual-map"
          id="split-visual-map"
          role="slider"
          tabindex="0"
          aria-label="Keyboard split point (drag or use arrow keys)"
          aria-valuemin="${SPLIT_MIN_MIDI}"
          aria-valuemax="${SPLIT_MAX_MIDI}"
          aria-valuenow="${point}"
          aria-valuetext="${esc(upperStartName)}"
          title="Drag or tap anywhere on the bar to move the split point"
        >
          <div class="split-map-lower" id="split-map-lower" style="width:${splitPct.toFixed(2)}%">
            <span class="split-map-label">LOWER ZONE</span>
            <span class="split-map-range" id="split-map-lower-range">A0 – ${esc(lowerEndName)}</span>
          </div>
          <div class="split-map-divider" id="split-map-divider">
            <span class="split-map-point-badge" id="split-map-point-badge">◂ ${esc(upperStartName)} ▸</span>
          </div>
          <div class="split-map-upper" id="split-map-upper" style="width:${(100 - splitPct).toFixed(2)}%">
            <span class="split-map-label">UPPER ZONE</span>
            <span class="split-map-range" id="split-map-upper-range">${esc(upperStartName)} – C8</span>
          </div>
        </div>

        <div class="split-cards-row">
          ${["lower", "upper"].map(zk => zoneCard(zk, split[zk])).join("")}
        </div>
      </div>
    `;
  }

  currentLabel(zk, z) {
    if (!z.inst || z.inst === "current_stack") return "This half plays whatever program is currently loaded (a combi or single sound).";
    const t = COMBI_TIMBRES.find(x => x.value === z.inst);
    return t ? `Now playing: <b>${esc(t.name)}</b>` : `Now playing: <b>${esc(z.inst)}</b>`;
  }

  syncFromEngine() {
    const split = multiLayerEngine.splitZones;
    const on = multiLayerEngine.isSplitMode;

    const badge = this.container?.querySelector("#split-status-badge");
    if (badge) {
      badge.classList.toggle("on", on);
      badge.textContent = on ? "SPLIT ACTIVE" : "SPLIT OFF";
    }
    this.container?.querySelector(".split-console-view")?.classList.toggle("on", on);

    const point = multiLayerEngine.splitPointMidi;
    const previousPoint = this._lastSplitPoint;
    this._lastSplitPoint = point;
    const splitPct = splitMapPct(point);
    const pointName = midiName(point);
    const splitMap = this.container?.querySelector("#split-visual-map");
    const lowerBar = this.container?.querySelector("#split-map-lower");
    const upperBar = this.container?.querySelector("#split-map-upper");
    const lowerRange = this.container?.querySelector("#split-map-lower-range");
    const upperRange = this.container?.querySelector("#split-map-upper-range");
    const pointBadge = this.container?.querySelector("#split-map-point-badge");
    const divider = this.container?.querySelector("#split-map-divider");
    if (splitMap) {
      splitMap.setAttribute("aria-valuenow", String(point));
      splitMap.setAttribute("aria-valuetext", pointName);
    }
    if (lowerBar instanceof HTMLElement) lowerBar.style.width = `${splitPct.toFixed(2)}%`;
    if (upperBar instanceof HTMLElement) upperBar.style.width = `${(100 - splitPct).toFixed(2)}%`;
    if (lowerRange) lowerRange.textContent = `A0 – ${midiName(Math.max(21, point - 1))}`;
    if (upperRange) upperRange.textContent = `${pointName} – C8`;
    if (pointBadge) pointBadge.textContent = `◂ ${pointName} ▸`;
    if (
      previousPoint !== point &&
      splitMap &&
      !splitMap.classList.contains("dragging")
    ) {
      animateSplitBoundaryMorph(splitMap, divider);
    }

    ["lower", "upper"].forEach(zk => {
      const z = split[zk];
      if (!z) return;
      const trigger = this.container?.querySelector(`.timbre-picker-trigger[data-split-zone="${zk}"]`);
      if (trigger) {
        const nameSpan = trigger.querySelector(".timbre-trigger-name");
        const badgeSpan = trigger.querySelector(".timbre-trigger-badge");
        const isStack = !z.inst || z.inst === "current_stack";
        const isVa = z.inst?.startsWith("va:");
        if (nameSpan) nameSpan.textContent = this.displayForZone(z);
        if (badgeSpan) {
          badgeSpan.className = `timbre-trigger-badge ${isStack ? "badge-auto" : isVa ? "badge-va" : "badge-pcm"}`;
          badgeSpan.textContent = isStack ? "AUTO" : isVa ? "VA" : "PCM";
        }
      }
      const fx = this.container?.querySelector(`.split-fx-select[data-zone="${zk}"]`);
      if (fx && z.fx) fx.value = z.fx;
      const oct = this.container?.querySelector(`#split-card-oct-${zk}`);
      if (oct) oct.textContent = `${z.oct >= 0 ? "+" : ""}${z.oct}`;
      const vol = this.container?.querySelector(`.split-vol[data-zone="${zk}"]`);
      if (vol) vol.value = z.gain;
      const volVal = this.container?.querySelector(`#split-card-vol-${zk}`);
      if (volVal) volVal.textContent = `${Math.round(z.gain * 100)}%`;
      const cur = this.container?.querySelector(`#split-card-current-${zk}`);
      if (cur) cur.innerHTML = this.currentLabel(zk, z);
    });

    const pointSel = this.container.querySelector("#split-console-point-select");
    if (pointSel) pointSel.value = multiLayerEngine.splitPointMidi;
    this._syncPresetBar();
  }

  bindCombos() {
    if (!this.container) return;
    this.container.querySelectorAll(".timbre-picker-trigger").forEach((btn) => {
      btn.addEventListener("click", () => {
        const zk = btn.getAttribute("data-split-zone");
        const z = multiLayerEngine.splitZones[zk];
        timbreSearchModal.open({
          zoneKey: zk,
          currentInst: z?.inst,
          currentName: this.displayForZone(z),
          onSelect: (val) => {
            splitPresetStore.clearActiveIfFactory();
            if (val === "current_stack") {
              multiLayerEngine.setSplitZoneStack(zk);
            } else {
              multiLayerEngine.setSplitZoneInstrument(zk, val);
            }
            this._notifyHud();
            this.render();
            this.bindCombos();
            this.bindEvents();
          },
        });
      });
    });
  }

  _midiFromClientX(clientX, mapEl) {
    const rect = mapEl.getBoundingClientRect();
    if (!rect || rect.width <= 0) return multiLayerEngine.splitPointMidi;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const midi = Math.round(21 + ratio * (108 - 21));
    return Math.max(SPLIT_MIN_MIDI, Math.min(SPLIT_MAX_MIDI, midi));
  }

  bindEvents() {
    this.container?.querySelector("#split-preset-select")?.addEventListener("change", (e) => {
      const target = /** @type {HTMLSelectElement} */ (e.target);
      const val = target.value || "";
      if (val.startsWith("user:")) {
        const preset = splitPresetStore.getById(val.slice(5));
        if (preset) {
          splitPresetStore.applyToEngine(preset, multiLayerEngine, "user");
          this._notifyHud();
        }
      } else if (val.startsWith("factory:")) {
        const preset = splitPresetStore.getFactoryById(val.slice(8));
        if (preset) {
          splitPresetStore.applyToEngine(preset, multiLayerEngine, "factory");
          this._notifyHud();
        }
      } else {
        splitPresetStore.setActivePresetId(null);
      }
      this._syncPresetBar();
    });

    this.container?.querySelector("#btn-split-save")?.addEventListener("click", async () => {
      if (isStageLocked()) return;
      if (splitPresetStore.getAll().length >= MAX_SPLIT_PRESETS) {
        await CustomModal.alert(
          "Split Limit Reached",
          `You can save up to ${MAX_SPLIT_PRESETS} split combinations. Delete an old one to make room.`,
        );
        return;
      }
      const zones = multiLayerEngine.splitZones || {};
      const defaultName = `${this.displayForZone(zones.lower || {})} / ${this.displayForZone(zones.upper || {})}`;
      const name = await CustomModal.prompt(
        "Save Split Combination",
        "Enter a name for this Lower + Upper keyboard split:",
        "e.g. Worship Bass + Rhodes",
        defaultName,
      );
      if (!name) return;
      const saved = splitPresetStore.savePreset(
        splitPresetStore.snapshotFromEngine(multiLayerEngine, name),
      );
      if (saved) {
        this._syncPresetBar();
        this._notifyHud();
        this._flashBtn("#btn-split-save", "SAVED", "+ SAVE");
      }
    });

    this.container?.querySelector("#btn-split-update")?.addEventListener("click", () => {
      if (isStageLocked()) return;
      if (!this._isUserPresetSelected()) return;
      const id = splitPresetStore.activePresetId.slice(5);
      const existing = splitPresetStore.getById(id);
      if (!existing) return;
      const updated = splitPresetStore.updatePreset(
        id,
        splitPresetStore.snapshotFromEngine(multiLayerEngine, existing.name),
      );
      if (updated) {
        this._syncPresetBar();
        this._notifyHud();
        this._flashBtn("#btn-split-update", "UPDATED", "UPDATE");
      }
    });

    this.container?.querySelector("#btn-split-rename")?.addEventListener("click", async () => {
      if (isStageLocked()) return;
      if (!this._isUserPresetSelected()) return;
      const id = splitPresetStore.activePresetId.slice(5);
      const existing = splitPresetStore.getById(id);
      if (!existing) return;
      const newName = await CustomModal.prompt(
        "Rename Split Combination",
        "Enter a new name:",
        existing.name,
        existing.name,
      );
      if (!newName) return;
      const renamed = splitPresetStore.renamePreset(id, newName);
      if (renamed) {
        this._syncPresetBar();
        this._notifyHud();
      }
    });

    this.container?.querySelector("#btn-split-delete")?.addEventListener("click", async () => {
      if (isStageLocked()) return;
      if (!this._isUserPresetSelected()) return;
      const id = splitPresetStore.activePresetId.slice(5);
      const existing = splitPresetStore.getById(id);
      if (!existing) return;
      const confirmed = await CustomModal.confirm(
        "Delete Split Combination",
        `Delete "${existing.name}"?`,
      );
      if (!confirmed) return;
      if (splitPresetStore.deletePreset(id)) {
        this._syncPresetBar();
        this._notifyHud();
      }
    });

    this.container?.querySelector("#split-console-point-select")?.addEventListener("change", e => {
      const target = /** @type {HTMLSelectElement} */ (e.target);
      splitPresetStore.clearActiveIfFactory();
      saveAutoGigBackupBeforeRiskyChange();
      multiLayerEngine.setSplitPointMidi(parseInt(target.value, 10));
      announceStatus(`Split point set to ${midiName(parseInt(target.value, 10))}`);
    });

    const splitMap = this.container?.querySelector("#split-visual-map");
    if (splitMap) {
      let dragging = false;
      const updateFromX = (clientX) => {
        const midi = this._midiFromClientX(clientX, splitMap);
        if (midi !== multiLayerEngine.splitPointMidi) {
          splitPresetStore.clearActiveIfFactory();
          multiLayerEngine.setSplitPointMidi(midi);
        }
      };

      splitMap.addEventListener("pointerdown", (e) => {
        const pt = /** @type {PointerEvent} */ (e);
        if (pt.cancelable) pt.preventDefault();
        dragging = true;
        saveAutoGigBackupBeforeRiskyChange();
        splitMap.classList.add("dragging");
        try {
          splitMap.setPointerCapture?.(pt.pointerId);
        } catch {}
        updateFromX(pt.clientX);
      });

      splitMap.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const pt = /** @type {PointerEvent} */ (e);
        updateFromX(pt.clientX);
      });

      const endDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        splitMap.classList.remove("dragging");
        const pt = /** @type {PointerEvent} */ (e);
        try {
          if (splitMap.hasPointerCapture?.(pt.pointerId)) {
            splitMap.releasePointerCapture(pt.pointerId);
          }
        } catch {}
        animateSplitBoundaryMorph(
          splitMap,
          splitMap.querySelector("#split-map-divider"),
        );
      };
      splitMap.addEventListener("pointerup", endDrag);
      splitMap.addEventListener("pointercancel", endDrag);

      splitMap.addEventListener("keydown", (e) => {
        const ke = /** @type {KeyboardEvent} */ (e);
        const step = ke.shiftKey ? 12 : 1;
        let next = null;
        if (ke.key === "ArrowLeft" || ke.key === "ArrowDown") {
          next = multiLayerEngine.splitPointMidi - step;
        } else if (ke.key === "ArrowRight" || ke.key === "ArrowUp") {
          next = multiLayerEngine.splitPointMidi + step;
        } else if (ke.key === "Home") {
          next = SPLIT_MIN_MIDI;
        } else if (ke.key === "End") {
          next = SPLIT_MAX_MIDI;
        }
        if (next !== null) {
          ke.preventDefault();
          splitPresetStore.clearActiveIfFactory();
          saveAutoGigBackupBeforeRiskyChange();
          multiLayerEngine.setSplitPointMidi(
            Math.max(SPLIT_MIN_MIDI, Math.min(SPLIT_MAX_MIDI, next)),
          );
        }
      });
    }

    this.container?.querySelectorAll(".split-fx-select").forEach(sel => {
      sel.addEventListener("change", () => {
        splitPresetStore.clearActiveIfFactory();
        multiLayerEngine.setSplitZoneFx(sel.dataset.zone, sel.value);
      });
    });

    this.container?.querySelectorAll(".split-oct-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const zk = btn.dataset.zone;
        const delta = parseInt(btn.dataset.oct, 10) || 0;
        const z = multiLayerEngine.splitZones[zk];
        splitPresetStore.clearActiveIfFactory();
        multiLayerEngine.setSplitZoneOctave(zk, (z.oct || 0) + delta);
      });
    });

    this.container?.querySelectorAll(".split-vol").forEach(range => {
      range.addEventListener("input", () => {
        splitPresetStore.clearActiveIfFactory();
        multiLayerEngine.setSplitZoneGain(range.dataset.zone, parseFloat(range.value));
      });
    });

    this.container?.querySelector("#btn-split-swap")?.addEventListener("click", () => {
      if (isStageLocked()) return;
      splitPresetStore.clearActiveIfFactory();
      saveAutoGigBackupBeforeRiskyChange();
      multiLayerEngine.swapSplitZones();
      this.syncFromEngine();
      announceStatus("Swapped Lower and Upper split zones");
    });

    this.container?.querySelector("#btn-split-learn")?.addEventListener("click", () => {
      if (isStageLocked()) return;
      this._learnSplitArmed = !this._learnSplitArmed;
      const btn = this.container?.querySelector("#btn-split-learn");
      if (btn) {
        btn.classList.toggle("is-armed", this._learnSplitArmed);
        btn.setAttribute("aria-pressed", this._learnSplitArmed ? "true" : "false");
        btn.textContent = this._learnSplitArmed ? "PRESS KEY…" : "LEARN SPLIT";
      }
      announceStatus(
        this._learnSplitArmed
          ? "Learn split armed — press any key"
          : "Learn split cancelled",
      );
    });

    this.container?.querySelectorAll(".split-sustain-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const zk = btn.dataset.zone;
        const cur = multiLayerEngine.splitZones?.[zk]?.sustain !== false;
        const next = !cur;
        splitPresetStore.clearActiveIfFactory();
        multiLayerEngine.setSplitZoneSustain(zk, next);
        btn.classList.toggle("on", next);
        btn.setAttribute("aria-pressed", next ? "true" : "false");
        btn.textContent = next ? "SUS ON" : "SUS OFF";
      });
    });
  }
}

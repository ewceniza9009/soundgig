/**
 * Split Keyboard Console — dedicated workspace view.
 * Two-column assignment with searchable instrument combo boxes.
 */

import { multiLayerEngine, COMBI_TIMBRES } from "../audio/multi-layer-engine.js";
import { LAYER_FX_OPTIONS } from "../audio/native-pcm-engine.js";
import { timbreSearchModal } from "./timbre-search-modal.js";
import { sgIcon } from "../utils/icons.js";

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
    this.render();
    this._bindDocClickOutside();
    this.bindCombos();
    this.bindEvents();
    this._splitListener = () => this.syncFromEngine();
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
            <span class="split-card-tag">${isLower ? "LEFT / LOW KEYS" : "RIGHT / HIGH KEYS"}</span>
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
            </div>
            <div class="split-card-current" id="split-card-current-${zk}">${this.currentLabel(zk, z)}</div>
          </div>
        </div>
      `;
    };

    const lowerEndName = midiName(Math.max(21, point - 1));
    const upperStartName = midiName(point);
    const splitPct = splitMapPct(point);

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
    const splitPct = splitMapPct(point);
    const pointName = midiName(point);
    const splitMap = this.container?.querySelector("#split-visual-map");
    const lowerBar = this.container?.querySelector("#split-map-lower");
    const upperBar = this.container?.querySelector("#split-map-upper");
    const lowerRange = this.container?.querySelector("#split-map-lower-range");
    const upperRange = this.container?.querySelector("#split-map-upper-range");
    const pointBadge = this.container?.querySelector("#split-map-point-badge");
    if (splitMap) {
      splitMap.setAttribute("aria-valuenow", String(point));
      splitMap.setAttribute("aria-valuetext", pointName);
    }
    if (lowerBar instanceof HTMLElement) lowerBar.style.width = `${splitPct.toFixed(2)}%`;
    if (upperBar instanceof HTMLElement) upperBar.style.width = `${(100 - splitPct).toFixed(2)}%`;
    if (lowerRange) lowerRange.textContent = `A0 – ${midiName(Math.max(21, point - 1))}`;
    if (upperRange) upperRange.textContent = `${pointName} – C8`;
    if (pointBadge) pointBadge.textContent = `◂ ${pointName} ▸`;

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
            if (val === "current_stack") {
              multiLayerEngine.setSplitZoneStack(zk);
            } else {
              multiLayerEngine.setSplitZoneInstrument(zk, val);
            }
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
    this.container?.querySelector("#split-console-point-select")?.addEventListener("change", e => {
      const target = /** @type {HTMLSelectElement} */ (e.target);
      multiLayerEngine.setSplitPointMidi(parseInt(target.value, 10));
    });

    const splitMap = this.container?.querySelector("#split-visual-map");
    if (splitMap) {
      let dragging = false;
      const updateFromX = (clientX) => {
        const midi = this._midiFromClientX(clientX, splitMap);
        if (midi !== multiLayerEngine.splitPointMidi) {
          multiLayerEngine.setSplitPointMidi(midi);
        }
      };

      splitMap.addEventListener("pointerdown", (e) => {
        const pt = /** @type {PointerEvent} */ (e);
        if (pt.cancelable) pt.preventDefault();
        dragging = true;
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
          multiLayerEngine.setSplitPointMidi(
            Math.max(SPLIT_MIN_MIDI, Math.min(SPLIT_MAX_MIDI, next)),
          );
        }
      });
    }

    this.container?.querySelectorAll(".split-fx-select").forEach(sel => {
      sel.addEventListener("change", () => {
        multiLayerEngine.setSplitZoneFx(sel.dataset.zone, sel.value);
      });
    });

    this.container?.querySelectorAll(".split-oct-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const zk = btn.dataset.zone;
        const delta = parseInt(btn.dataset.oct, 10) || 0;
        const z = multiLayerEngine.splitZones[zk];
        multiLayerEngine.setSplitZoneOctave(zk, (z.oct || 0) + delta);
      });
    });

    this.container?.querySelectorAll(".split-vol").forEach(range => {
      range.addEventListener("input", () => {
        multiLayerEngine.setSplitZoneGain(range.dataset.zone, parseFloat(range.value));
      });
    });
  }
}

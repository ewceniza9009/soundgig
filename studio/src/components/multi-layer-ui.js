/**
 * Workstation Multi-Layer (COMBI) Mixer Rack UI
 * Allows stacking up to 4 simultaneous sound layers with independent faders,
 * mute buttons, octave transpositions, and instrument selectors.
 */

import {
  multiLayerEngine,
  COMBI_PRESETS,
  getTimbreDisplayName,
} from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { notifyLiveFxEdit } from "../storage/fx-patch-memory-runtime.js";
import { LAYER_FX_OPTIONS } from "../audio/native-pcm-engine.js";
import { CustomPatchBrowserUI } from "./custom-patch-browser.js";
import { CustomModal } from "./custom-modal.js";
import { timbreSearchModal } from "./timbre-search-modal.js";
import {
  tonicDroneEngine,
  DRONE_SOUND_PROFILES,
} from "../audio/tonic-drone-engine.js";
import { channelDspModal } from "./channel-dsp-modal.js";
import { escapeHtml, escapeAttr } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";
import { licenseManager } from "../security/license-manager.js";
import { isStageLocked } from "../utils/stage-lock.js";
import {
  animateGridRipple,
  animateLcdSwap,
  syncSlidingTabIndicator,
} from "../utils/motion.js";
import {
  gainToDb,
  gainToPct,
  macroToPct,
  midiName,
  fxOptionsHTML,
  isPadTimbre,
  padQuickOptionsHTML,
  captureLayerScene,
} from "./multilayer/multilayer-helpers.js";

export { isPadTimbre };

const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (m) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        m
      ],
  );

export class MultiLayerUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    let savedViewMode = "stage";
    try {
      savedViewMode =
        localStorage.getItem("soundgig_combi_view_mode") || "stage";
    } catch (e) {
      savedViewMode = "stage";
    }
    this.viewMode = savedViewMode;
    this.editLayerPage = 0;
    this._stagePadKeysOpen = false;
    let savedSidebarCollapsed = false;
    try {
      savedSidebarCollapsed =
        localStorage.getItem("soundgig_combi_sidebar_collapsed") === "true";
    } catch (_e) {
      savedSidebarCollapsed = false;
    }
    this.sidebarCollapsed = savedSidebarCollapsed;
    if (!multiLayerEngine.macros) {
      multiLayerEngine.macros = this._readMacrosFromRack();
    }
    if (!multiLayerEngine.snapshots) {
      multiLayerEngine.snapshots = [
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ];
    }
    // No slot is "active" until it actually holds a scene (an empty highlighted
    // slot 1 made it look like a scene already existed there).
    const curSnap = multiLayerEngine.activeSnapshotIndex;
    multiLayerEngine.activeSnapshotIndex =
      Number.isInteger(curSnap) && multiLayerEngine.snapshots[curSnap]
        ? curSnap
        : null;

    // Refresh scene buttons/macros when scenes are loaded externally (custom patch load)
    this._scenesChangedListener = () => this.refreshScenesFromEngine();
    window.addEventListener(
      "soundgig-scenes-changed",
      this._scenesChangedListener,
    );

    this._bindDocClickOutside();
    this.render();
    this.bindEvents();

    this._layerChangeListener = () => {
      this.updateLayerFaders();
    };
    multiLayerEngine.addLayerChangeListener(this._layerChangeListener);
    multiLayerEngine.onLayerChangeCallback = this._layerChangeListener;

    this._layerActivityCallback = (layerIdx, vel, gain) => {
      this.triggerLayerActivity(layerIdx, vel, gain);
    };
    multiLayerEngine.onLayerActivityCallback = this._layerActivityCallback;

    this._splitListener = () => {
      const consoleEl = document.getElementById("split-keyboard-console");
      if (consoleEl)
        consoleEl.classList.toggle("active", !!multiLayerEngine.isSplitMode);
      const powerBtn = document.getElementById("split-power-btn");
      if (powerBtn) {
        powerBtn.classList.toggle("active", !!multiLayerEngine.isSplitMode);
        powerBtn.innerText = multiLayerEngine.isSplitMode
          ? "SPLIT ON"
          : "SPLIT OFF";
      }
      const nameEl = document.getElementById("split-name-lower");
      if (nameEl && multiLayerEngine.splitZones.lower?.name) {
        nameEl.innerText = multiLayerEngine.splitZones.lower.name;
        nameEl.title = multiLayerEngine.splitZones.lower.name;
      }
      const nameUpper = document.getElementById("split-name-upper");
      if (nameUpper && multiLayerEngine.splitZones.upper) {
        const z = multiLayerEngine.splitZones.upper;
        const nm =
          z.inst && z.inst !== "current_stack" && z.name
            ? z.name
            : "Current Stack";
        nameUpper.innerText = nm;
        nameUpper.title = nm;
        nameUpper
          .closest(".split-zone-strip")
          ?.classList.toggle("stack", !z.inst || z.inst === "current_stack");
      }
    };
    multiLayerEngine.addSplitChangeListener(this._splitListener);

    this._droneChangeListener = () => {
      this.updateStageDroneState();
    };
    tonicDroneEngine.addChangeListener?.(this._droneChangeListener);
  }

  // Bound ONCE here (not per timbre combo) — bindTimbreCombos() runs on every
  // render()/bindEvents(), so attaching a document listener inside it leaked a
  // new handler on each pass.
  _bindDocClickOutside() {
    if (this._outsideClickHandler) return;
    this._outsideClickHandler = (e) => {
      if (!this.container) return;
      this.container
        .querySelectorAll(".timbre-combo-list.open")
        .forEach((list) => {
          const combo = list.closest(".timbre-combo");
          if (combo && !combo.contains(e.target)) list.classList.remove("open");
        });
    };
    document.addEventListener("click", this._outsideClickHandler);
  }

  dispose() {
    if (this._browserMountTimer) {
      clearTimeout(this._browserMountTimer);
      this._browserMountTimer = null;
    }
    if (
      this.customPatchBrowser &&
      typeof this.customPatchBrowser.destroy === "function"
    ) {
      this.customPatchBrowser.destroy();
      this.customPatchBrowser = null;
    }
    if (this._droneChangeListener) {
      tonicDroneEngine.removeChangeListener?.(this._droneChangeListener);
      this._droneChangeListener = null;
    }
    if (this._scenesChangedListener) {
      window.removeEventListener(
        "soundgig-scenes-changed",
        this._scenesChangedListener,
      );
      this._scenesChangedListener = null;
    }
    if (this._outsideClickHandler) {
      document.removeEventListener("click", this._outsideClickHandler);
      this._outsideClickHandler = null;
    }
    if (this._splitListener) {
      multiLayerEngine.removeSplitChangeListener(this._splitListener);
      this._splitListener = null;
    }
    if (this._layerChangeListener) {
      multiLayerEngine.removeLayerChangeListener(this._layerChangeListener);
      if (
        multiLayerEngine.onLayerChangeCallback === this._layerChangeListener
      ) {
        multiLayerEngine.onLayerChangeCallback = null;
      }
      this._layerChangeListener = null;
    }
    if (
      this._layerActivityCallback &&
      multiLayerEngine.onLayerActivityCallback === this._layerActivityCallback
    ) {
      multiLayerEngine.onLayerActivityCallback = null;
      this._layerActivityCallback = null;
    }
  }

  render() {
    if (!this.container) return;
    try {
      this._renderInternal();
    } catch (err) {
      console.error(
        "MultiLayerUI render error, falling back to perform mode:",
        err,
      );
      this.viewMode = "perform";
      try {
        this._renderInternal();
      } catch (err2) {
        console.error("MultiLayerUI perform mode fallback failed:", err2);
      }
    }
  }

  _readMacrosFromRack() {
    const rack = audioCore.fxRack;
    return {
      swell: rack?.reverb?.enabled
        ? Math.min(1, Math.max(0, (rack.reverb.mix || 0) / 0.8))
        : 0,
      shimmer: rack?.shimmerReverb?.enabled
        ? Math.min(1, Math.max(0, (rack.shimmerReverb.mix || 0) / 0.7))
        : 0,
      tone: rack?.masterEq?.enabled
        ? Math.min(1, Math.max(0, 0.5 + (rack.masterEq.highDb || 0) / 20))
        : 0.5,
      pad: Number.isFinite(tonicDroneEngine.volume)
        ? tonicDroneEngine.volume
        : 0.5,
    };
  }

  _renderInternal() {
    if (!this.container) return;

    const allPresets = Object.values(COMBI_PRESETS);
    const catOrder = [];
    allPresets.forEach((cp) => {
      if (cp.category && !catOrder.includes(cp.category))
        catOrder.push(cp.category);
    });

    const macros = multiLayerEngine.macros || this._readMacrosFromRack();
    const snapshots = multiLayerEngine.snapshots || [
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ];
    const activeSnap = multiLayerEngine.activeSnapshotIndex ?? null;

    this.container.innerHTML = `
      <div class="combi-layers-console">
        <!-- Combi Header — fixed anchor layout across STAGE | PERFORM | EDIT -->
        <div class="combi-header-bar">
          <div class="combi-view-mode-toggle" role="tablist" aria-label="Combi view mode">
            <button type="button" role="tab" aria-selected="${this.viewMode === "stage" ? "true" : "false"}" class="view-mode-btn ${this.viewMode === "stage" ? "active" : ""}" data-view="stage">STAGE</button>
            <button type="button" role="tab" aria-selected="${this.viewMode === "perform" ? "true" : "false"}" class="view-mode-btn ${this.viewMode === "perform" ? "active" : ""}" data-view="perform">PERFORM</button>
            <button type="button" role="tab" aria-selected="${this.viewMode === "edit" ? "true" : "false"}" class="view-mode-btn ${this.viewMode === "edit" ? "active" : ""}" data-view="edit">EDIT</button>
          </div>

          <div class="combi-selector-row">
            <button type="button" class="preset-arrow-btn" id="combi-prev-btn" aria-label="Previous preset" title="Previous preset">${sgIcon("chevronLeft", 13)}</button>
            <input type="text" id="combi-search-input" class="combi-search-input" placeholder="Search presets..." value="${this.combiSearchQuery && this.combiSearchQuery !== "undefined" ? esc(this.combiSearchQuery) : ""}" />
            <select class="combi-preset-select" id="combi-preset-select" title="Choose combi preset">
              ${catOrder
                .map(
                  (cat) => `
                <optgroup label="${escapeAttr(cat)}">
                  ${allPresets
                    .filter((cp) => cp.category === cat)
                    .filter(
                      (cp) =>
                        !this.combiSearchQuery ||
                        cp.name
                          .toLowerCase()
                          .includes(this.combiSearchQuery.toLowerCase()) ||
                        (cp.category &&
                          cp.category
                            .toLowerCase()
                            .includes(this.combiSearchQuery.toLowerCase())),
                    )
                    .map(
                      (cp) => `
                    <option value="${esc(cp.id)}" ${multiLayerEngine.activeCombi?.id === cp.id ? "selected" : ""}>
                      ${esc(cp.name)}
                    </option>
                  `,
                    )
                    .join("")}
                </optgroup>
              `,
                )
                .join("")}
            </select>
            <button type="button" class="preset-arrow-btn" id="combi-next-btn" aria-label="Next preset" title="Next preset">${sgIcon("chevronRight", 13)}</button>
          </div>

          <div class="combi-header-actions">
            ${(() => {
              const totalLayers = Array.isArray(multiLayerEngine.layers) ? multiLayerEngine.layers.length : 4;
              if (totalLayers <= 4) this.editLayerPage = 0;
              const pagerHtml =
                (this.viewMode === "edit" || this.viewMode === "stage") && totalLayers > 4
                  ? `<div class="stage-layer-page-toggle" role="group" aria-label="Layer bank page">
                      <button type="button" class="stage-page-btn ${this.editLayerPage === 0 ? "active" : ""}" data-layer-page="0">L1–L4</button>
                      <button type="button" class="stage-page-btn ${this.editLayerPage === 1 ? "active" : ""}" data-layer-page="1">L5–L8</button>
                    </div>`
                  : "";
              const sidebarToggleHtml =
                this.viewMode !== "stage"
                  ? `<button type="button" class="combi-sidebar-toggle-btn ${this.sidebarCollapsed ? "" : "active"}" id="combi-sidebar-toggle" aria-expanded="${!this.sidebarCollapsed}" title="${this.sidebarCollapsed ? "Show Setlist & Tonic Pad sidebar" : "Hide Setlist & Tonic Pad sidebar"}"><span class="sidebar-toggle-chevron" aria-hidden="true">${sgIcon("chevronRight", 12)}</span><span class="sidebar-toggle-label">SETLIST</span></button>`
                  : "";
              return `${sidebarToggleHtml}${pagerHtml}
                <button type="button" class="stage-add-layer-btn" id="btn-add-combi-layer" ${totalLayers >= 8 ? "disabled" : ""} title="Add an extra layer (up to 8 layers)">+ LAYER ${totalLayers}/8</button>`;
            })()}
            <button type="button" class="combi-preset-btn combi-clear-btn" id="init-layers-btn" title="Initialize a new blank stack">CLEAR</button>
          </div>
        </div>

        <!-- Search results as chips (only when searching) -->
        ${
          this.combiSearchQuery
            ? `
        <div class="combi-search-results" id="combi-search-results">
          ${allPresets
            .filter(
              (cp) =>
                cp.name
                  .toLowerCase()
                  .includes(this.combiSearchQuery.toLowerCase()) ||
                (cp.category &&
                  cp.category
                    .toLowerCase()
                    .includes(this.combiSearchQuery.toLowerCase())),
            )
            .slice(0, 15)
            .map(
              (cp) =>
                `<button class="combi-search-chip ${multiLayerEngine.activeCombi?.id === cp.id ? "active" : ""}" data-combi-search="${esc(cp.id)}">${esc(cp.name)}</button>`,
            )
            .join("")}
        </div>`
            : ""
        }

        <!-- Combi Split View: Left Panel (Browser) + Right Panel (Workstation Strips) -->
        <div class="combi-split-body ${this.viewMode === "stage" ? "is-stage" : ""} ${this.sidebarCollapsed ? "sidebar-collapsed" : ""}">
          
          <!-- Custom Patch Browser (Setlist + Drone - Collapsible in PERFORM & EDIT) -->
          <div id="combi-custom-browser-mount" class="combi-sidebar-mount ${this.viewMode === "stage" || this.sidebarCollapsed ? "collapsed" : ""}"></div>

          <!-- Right Panel: Stack Layers & Split Zones -->
          <div class="combi-main-workspace ${this.viewMode === "stage" ? "is-stage" : ""}">
            
            <!-- Performance Macro Sliders & Snapshots Strip -->
            ${
              this.viewMode !== "stage"
                ? `
            <div class="combi-macro-strip">
              <div class="macro-cell" title="Swell: Master Reverb Wet">
                <span class="macro-label">SWELL</span>
                <input type="range" class="macro-slider" data-macro="swell" min="0" max="1" step="0.01" value="${macros.swell}" />
                <span class="macro-val" id="macro-val-swell">${Math.round(macros.swell * 100)}%</span>
              </div>
              <div class="macro-cell" title="Shimmer: Shimmer Reverb Mix">
                <span class="macro-label">SHIMMER</span>
                <input type="range" class="macro-slider" data-macro="shimmer" min="0" max="1" step="0.01" value="${macros.shimmer}" />
                <span class="macro-val" id="macro-val-shimmer">${Math.round(macros.shimmer * 100)}%</span>
              </div>
              <div class="macro-cell" title="Tone: Lowpass Filter / High-End Tilt">
                <span class="macro-label">TONE</span>
                <input type="range" class="macro-slider" data-macro="tone" min="0" max="1" step="0.01" value="${macros.tone}" />
                <span class="macro-val" id="macro-val-tone">${Math.round(macros.tone * 100)}%</span>
              </div>
              <div class="macro-cell macro-cell-drone" title="Pad: Tonic Ambient Drone Background Sound & Volume">
                <span class="macro-label">PAD</span>
                <button type="button" class="drone-quick-toggle-btn ${tonicDroneEngine.activeKey ? "active" : ""}" id="combi-drone-toggle" title="Toggle Infinite Background Drone Pad">
                  ${tonicDroneEngine.activeKey ? `● ${tonicDroneEngine.activeKey}` : tonicDroneEngine.preparedKey ? `DRONE (${tonicDroneEngine.preparedKey})` : "DRONE"}
                </button>
                <input type="range" class="macro-slider" data-macro="pad" min="0" max="1" step="0.01" value="${macros.pad}" />
                <span class="macro-val" id="macro-val-pad">${Math.round(macros.pad * 100)}%</span>
              </div>

              <div class="snapshots-bay" title="Scenes: tap an empty slot to create a scene, tap a filled slot to recall it. Edits auto-save to the active scene. Right-click to overwrite.">
                <span class="snapshots-label">SCENES</span>
                <div class="snapshot-btns">
                  ${[1, 2, 3, 4, 5, 6, 7, 8]
                    .map(
                      (num, i) => `
                    <button class="snapshot-btn ${activeSnap === i ? "active" : ""} ${snapshots[i] ? "has-data" : ""}" data-snapshot="${i}" title="${snapshots[i] ? `Scene ${num} (Tap to recall, right-click to overwrite)` : `Scene ${num} (Empty: tap to create a new scene here)`}">
                      ${num}
                    </button>
                  `,
                    )
                    .join("")}
                </div>
              </div>
            </div>
            `
                : ""
            }

            ${
              this.viewMode === "stage"
                ? this.renderStageConsole(macros, activeSnap)
                : this.viewMode === "perform"
                  ? `
              <!-- Compact PERFORM Mode Layer Rack (28px rows) -->
              <div class="perform-layer-rack">
                ${multiLayerEngine.layers
                  .map((layer, idx) => {
                    const hasSolo = multiLayerEngine.layers.some((l) => l.solo);
                    const isDimmed = hasSolo && !layer.solo;
                    const isPad = isPadTimbre(layer.inst, layer.name);
                    return `
                    <div class="perform-layer-row ${layer.enabled ? "active" : "muted"} ${layer.solo ? "is-soloed" : ""} ${isDimmed ? "solo-dimmed" : ""}" id="perform-layer-${idx}">
                      <span class="perform-layer-badge">L${idx + 1}</span>
                      <button class="layer-power-btn ${layer.enabled ? "active" : ""}" data-layer="${idx}" title="${layer.enabled ? "Mute" : "Unmute"} Layer ${idx + 1}">
                        ${layer.enabled ? "ON" : "MUTE"}
                      </button>
                      <button class="layer-solo-btn ${layer.solo ? "active" : ""}" data-layer="${idx}" title="Solo Layer ${idx + 1}">S</button>
                      <span class="strip-sig-led" id="sig-led-perf-${idx}"></span>

                      <div class="perform-timbre-bay timbre-picker" data-layer="${idx}">
                        <button type="button" class="timbre-picker-trigger" data-layer="${idx}" title="Click to browse sounds">
                          <span class="timbre-trigger-badge ${layer.inst?.startsWith("va:") ? "badge-va" : "badge-pcm"}">
                            ${layer.inst?.startsWith("va:") ? "VA" : "PCM"}
                          </span>
                          <span class="timbre-trigger-name">${esc(getTimbreDisplayName(layer.inst, layer.name))}</span>
                          <span class="timbre-trigger-icon" aria-hidden="true">${sgIcon("search", 13)}</span>
                        </button>
                      </div>

                      <div class="perform-pad-bay">
                        <button type="button" class="perform-pad-btn ${isPad ? "active" : ""}" data-layer="${idx}" title="Open Background Pad Browser for Layer ${idx + 1}">
                          ${sgIcon("spark", 11)} PAD
                        </button>
                        <select class="perform-pad-select" data-layer="${idx}" title="Quick Background Pad Presets for Layer ${idx + 1}">
                          <option value="" disabled ${!isPad ? "selected" : ""}>Pad...</option>
                          <option value="roland_sc55_warm_pad" ${layer.inst === "roland_sc55_warm_pad" ? "selected" : ""}>Warm Pad</option>
                          <option value="m1_universe" ${layer.inst === "m1_universe" ? "selected" : ""}>M1 Universe</option>
                          <option value="x5d_solar_flare" ${layer.inst === "x5d_solar_flare" ? "selected" : ""}>Solar Swell</option>
                          <option value="x5d_ancient_sun" ${layer.inst === "x5d_ancient_sun" ? "selected" : ""}>Ancient Sun</option>
                          <option value="va:A051" ${layer.inst === "va:A051" ? "selected" : ""}>Sine Ambient</option>
                          <option value="string_ensemble_1" ${layer.inst === "string_ensemble_1" ? "selected" : ""}>Strings Swell</option>
                          <option value="choir_aahs" ${layer.inst === "choir_aahs" ? "selected" : ""}>Choir Aahs</option>
                          <option value="__browse_all__">All Pads...</option>
                        </select>
                      </div>

                      <div class="perform-fader-bay">
                        <span class="fader-label">VOL</span>
                        <input type="range" class="horizontal-fader layer-gain-slider" min="0" max="1.5" step="0.05" value="${layer.gain}" data-layer="${idx}" />
                        <span class="fader-readout" id="perf-fader-val-${idx}">${Math.round(layer.gain * 100)}%</span>
                      </div>

                      <div class="perform-fx-bay">
                        <select class="layer-fx-select" data-layer="${idx}">
                          ${fxOptionsHTML(layer.fx || "clean")}
                        </select>
                      </div>

                      <div class="octave-mini-picker">
                        <button class="oct-mini-btn" data-layer="${idx}" data-oct="-1">-12</button>
                        <span class="oct-mini-val" id="perf-oct-val-${idx}">${layer.oct >= 0 ? "+" : ""}${layer.oct}</span>
                        <button class="oct-mini-btn" data-layer="${idx}" data-oct="1">+12</button>
                      </div>
                    </div>
                  `;
                  })
                  .join("")}
              </div>
            `
                  : `
              <!-- Full EDIT Mode 4-Card Paged Layer Channel Strips Rack (supports L1-L4 / L5-L8) -->
              <div class="layer-strips-rack">
              ${multiLayerEngine.layers
                .map((layer, idx) => ({ layer, idx }))
                .slice((this.editLayerPage || 0) * 4, (this.editLayerPage || 0) * 4 + 4)
                .map(({ layer, idx }) => {
                  const hasSolo = multiLayerEngine.layers.some((l) => l.solo);
                  const isDimmed = hasSolo && !layer.solo;
                  const isPad = isPadTimbre(layer.inst, layer.name);
                  return `
              <div class="layer-channel-strip ${layer.enabled ? "active" : "muted"} ${layer.solo ? "is-soloed" : ""} ${isDimmed ? "solo-dimmed" : ""}" id="layer-strip-${idx}">
                <div class="strip-header">
                  <div style="display:flex;align-items:center;gap:4px;">
                    <button class="layer-power-btn ${layer.enabled ? "active" : ""}" data-layer="${idx}" title="${layer.enabled ? "Mute" : "Unmute"} Layer ${idx + 1}">
                      ${layer.enabled ? "ON" : "MUTE"}
                    </button>
                    <button class="layer-solo-btn ${layer.solo ? "active" : ""}" data-layer="${idx}" title="Solo Layer ${idx + 1}">
                      S
                    </button>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="strip-sig-led" id="sig-led-${idx}" title="Audio Signal Activity"></span>
                    <span class="strip-num">L${idx + 1}</span>
                    ${idx >= 4 ? `<button type="button" class="layer-remove-btn" data-remove-layer="${idx}" aria-label="Remove Layer ${idx + 1}" title="Remove Layer ${idx + 1}">&times;</button>` : ""}
                  </div>
                </div>
                <div class="strip-layer-name" data-layer="${idx}" title="${esc(getTimbreDisplayName(layer.inst, layer.name))}">${esc(getTimbreDisplayName(layer.inst, layer.name))}</div>

                <!-- Instrument Picker -->
                <div class="strip-inst-picker timbre-picker" data-layer="${idx}">
                  <label class="strip-picker-label">TIMBRE / SOUNDBANK</label>
                  <button type="button" class="timbre-picker-trigger" data-layer="${idx}" title="Click to browse sounds">
                    <div class="timbre-trigger-info">
                      <span class="timbre-trigger-badge ${layer.inst?.startsWith("va:") ? "badge-va" : "badge-pcm"}">
                        ${layer.inst?.startsWith("va:") ? "VA" : "PCM"}
                      </span>
                      <span class="timbre-trigger-name">${esc(getTimbreDisplayName(layer.inst, layer.name))}</span>
                    </div>
                    <span class="timbre-trigger-icon" aria-hidden="true">${sgIcon("search", 13)}</span>
                  </button>
                </div>

                <!-- Dedicated Background Pad Bar on the Card -->
                <div class="strip-pad-bay">
                  <div class="strip-pad-header">
                    <span class="strip-pad-label ${isPad ? "active-pad" : ""}">
                      <span class="pad-icon" aria-hidden="true">${sgIcon("spark", 11)}</span> ${isPad ? "BACKGROUND PAD ACTIVE" : "PAD / BG SOUND"}
                    </span>
                    <button type="button" class="strip-pad-browse-btn" data-layer="${idx}" title="Open all background pads in modal">
                      ALL PADS ▾
                    </button>
                  </div>
                  <select class="strip-pad-quick-select" data-layer="${idx}" title="Quick Background Pad Presets for Layer ${idx + 1}">
                    ${padQuickOptionsHTML(layer.inst)}
                  </select>
                </div>

                <!-- Dedicated Layer Effects Combo Box -->
                <div class="strip-fx-picker">
                  <label class="strip-picker-label">INSERT EFFECT / DSP</label>
                  <select class="layer-fx-select" data-layer="${idx}">
                    ${fxOptionsHTML(layer.fx || "clean")}
                  </select>
                </div>

                <!-- Volume Fader & Meter -->
                <div class="strip-fader-bay">
                  <span class="fader-label">GAIN</span>
                  <div class="fader-track">
                    <input type="range" 
                           class="vertical-fader layer-gain-slider" 
                           min="0" 
                           max="1.5" 
                           step="0.05" 
                           value="${layer.gain}" 
                           data-layer="${idx}"/>
                    <div class="strip-meter-track" title="Real-Time Signal Level">
                      <div class="strip-meter-fill" id="meter-fill-${idx}"></div>
                    </div>
                  </div>
                  <div class="fader-readout" id="fader-val-${idx}">${Math.round(layer.gain * 100)}%</div>
                </div>

                <!-- Compact Advanced Mix / Zones Trigger (opens wide touch-friendly modal) -->
                ${(() => {
                  const hasCustom =
                    Math.abs(Number(layer.pan || 0)) >= 0.03 ||
                    (layer.minNote ?? 21) > 21 ||
                    (layer.maxNote ?? 108) < 108 ||
                    (layer.minVel ?? 1) > 1 ||
                    (layer.maxVel ?? 127) < 127 ||
                    Number(layer.fxSend ?? 1) < 0.99 ||
                    Number(layer.eqLowDb ?? 0) !== 0 ||
                    Number(layer.eqMidDb ?? 0) !== 0 ||
                    Number(layer.eqHighDb ?? 0) !== 0 ||
                    layer.sustain === false ||
                    layer.expressionEnabled === false ||
                    layer.modWheelEnabled === false;
                  return `<button type="button" class="strip-adv-mix-btn${hasCustom ? " has-custom" : ""}" data-adv-layer="${idx}" aria-label="Open advanced mix for Layer ${idx + 1}" title="Pan, Key/Velocity Split, Sustain/Expression/Mod, FX Send & 3-Band EQ">
                    <span>MIX / ADV</span>
                    <span class="strip-adv-dot" aria-hidden="true"></span>
                  </button>`;
                })()}

                <!-- Layer Meta Controls: Octave & Pan -->
                <div class="strip-footer-controls">
                  <div class="octave-mini-picker">
                    <button class="oct-mini-btn" data-layer="${idx}" data-oct="-1">-12</button>
                    <span class="oct-mini-val" id="oct-val-${idx}">${layer.oct >= 0 ? "+" : ""}${layer.oct}</span>
                    <button class="oct-mini-btn" data-layer="${idx}" data-oct="1">+12</button>
                  </div>
                  <span class="strip-role-tag ${isPad ? "pad-tag-active" : ""}">${isPad ? `${sgIcon("spark", 10)} PAD / BG` : idx === 0 ? "PRIMARY" : idx === 1 ? "ENSEMBLE" : idx === 2 ? "ACCENT" : idx === 3 ? "SUB/BASS" : "EXTRA"}</span>
                </div>
              </div>
            `;
                })
                .join("")}
          </div>
            `
            }

            ${
              this.viewMode !== "stage"
                ? `
            <!-- Split Keyboard Zones Console (PERFORM & EDIT) -->
            <div class="split-keyboard-console ${multiLayerEngine.isSplitMode ? "active" : ""}" id="split-keyboard-console">
              <div class="combi-header-bar">
                <div class="combi-title-group">
                  <span class="combi-pill">SPLIT KEYBOARD</span>
                  <span class="combi-main-title">TWO-ZONE PERFORMANCE SPLIT</span>
                </div>
                <div class="split-master-row">
                  <button class="layer-power-btn split-power-btn ${multiLayerEngine.isSplitMode ? "active" : ""}" id="split-power-btn">
                    ${multiLayerEngine.isSplitMode ? "SPLIT ON" : "SPLIT OFF"}
                  </button>
                  <label class="strip-picker-label">POINT</label>
                  <select class="split-point-select" id="split-point-select" title="Split point">
                    ${(() => {
                      const p = multiLayerEngine.splitPointMidi;
                      return [48, 55, 60, 62, 67, 72]
                        .concat(Array.from({ length: 37 }, (_, i) => i + 48))
                        .filter((v, i, a) => a.indexOf(v) === i)
                        .sort((a, b) => a - b)
                        .map(
                          (m) =>
                            `<option value="${escapeAttr(m)}" ${m === p ? "selected" : ""}>${escapeHtml(midiName(m))}</option>`,
                        )
                        .join("");
                    })()}
                  </select>
                </div>
              </div>

              <div class="split-zones-row">
                ${["lower", "upper"]
                  .map((zk) => {
                    const z = multiLayerEngine.splitZones[zk];
                    const isStack = !z.inst || z.inst === "current_stack";
                    return `
                    <div class="layer-channel-strip split-zone-strip ${isStack ? "stack" : ""}" id="split-strip-${zk}">
                      <div class="strip-header">
                        <span class="strip-num">${zk === "lower" ? "LOWER ZONE" : "UPPER ZONE"} · ${zk === "lower" ? "BELOW POINT" : "AT/ABOVE POINT"}</span>
                      </div>
                      <div class="strip-layer-name split-zone-name" id="split-name-${zk}" title="${esc(z.name || "Current Stack")}">${esc(z.name || "Current Stack")}</div>
                      <div class="strip-inst-picker timbre-picker" data-split-zone="${zk}">
                        <label class="strip-picker-label">ZONE TIMBRE</label>
                        <button type="button" class="timbre-picker-trigger" data-split-zone="${zk}" title="Click to browse zone sound">
                          <div class="timbre-trigger-info">
                            <span class="timbre-trigger-badge ${isStack ? "badge-auto" : z.inst?.startsWith("va:") ? "badge-va" : "badge-pcm"}">
                              ${isStack ? "AUTO" : z.inst?.startsWith("va:") ? "VA" : "PCM"}
                            </span>
                            <span class="timbre-trigger-name">${esc(isStack ? "Follow Current Stack" : z.name || "Select Sound")}</span>
                          </div>
                          <span class="timbre-trigger-icon" aria-hidden="true">${sgIcon("search", 13)}</span>
                        </button>
                      </div>
                      <div class="strip-fx-picker">
                        <label class="strip-picker-label">INSERT EFFECT / DSP</label>
                        <select class="layer-fx-select split-zone-fx" data-split-zone="${zk}">${fxOptionsHTML(z.fx || "clean")}</select>
                      </div>
                      <div class="strip-footer-controls">
                        <div class="octave-mini-picker">
                          <button class="oct-mini-btn" data-split-oct="${zk}" data-oct="-1">-12</button>
                          <span class="oct-mini-val" id="split-oct-val-${zk}">${z.oct >= 0 ? "+" : ""}${z.oct}</span>
                          <button class="oct-mini-btn" data-split-oct="${zk}" data-oct="1">+12</button>
                        </div>
                        <span class="strip-role-tag">GAIN</span>
                        <input type="range" class="split-zone-gain" data-split-gain="${zk}" min="0" max="1.5" step="0.05" value="${z.gain}" title="Zone volume" />
                        <span class="split-gain-val" id="split-gain-val-${zk}">${Math.round(z.gain * 100)}%</span>
                      </div>
                    </div>
                  `;
                  })
                  .join("")}
              </div>
            </div> <!-- End Split Keyboard Console -->
            `
                : ""
            }
          </div> <!-- End Right Panel -->
        </div> <!-- End Flex Row -->
      </div>
    `;
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const modeList = this.container?.querySelector(".combi-view-mode-toggle");
        syncSlidingTabIndicator(modeList, modeList?.querySelector(".view-mode-btn.active"));
      });
    }
  }

  renderStageConsole(macros, activeSnap) {
    const totalLayers = Array.isArray(multiLayerEngine.layers) ? multiLayerEngine.layers.length : 4;
    const pageStart = totalLayers > 4 && this.editLayerPage === 1 ? 4 : 0;
    const visibleEntries = multiLayerEngine.layers
      .map((layer, idx) => ({ layer, idx }))
      .slice(pageStart, pageStart + 4);
    const padToggleLabel = tonicDroneEngine.activeKey
      ? `PAD: ${tonicDroneEngine.activeKey}`
      : "PAD KEYS";
    return `
      <div class="stage-console-rack">
        <!-- Section A: Top Ambient Pad Deck (Collapsible keys for max fader height) -->
        <div class="stage-pad-deck">
          <div class="stage-pad-top-row">
            <div class="stage-pad-title-group">
              <button type="button" class="stage-pad-keys-toggle ${tonicDroneEngine.activeKey ? "has-active" : ""} ${this._stagePadKeysOpen ? "open" : ""}" id="stage-pad-keys-toggle" aria-expanded="${this._stagePadKeysOpen ? "true" : "false"}" title="Show or hide 12-key ambient pad selector">
                <span class="stage-pad-keys-toggle-label">${esc(padToggleLabel)}</span>
                <span class="stage-pad-keys-chevron" aria-hidden="true">${this._stagePadKeysOpen ? "▴" : "▾"}</span>
              </button>
              <select class="stage-pad-profile-select" id="stage-pad-profile" title="Choose Pad Sound">
                ${Object.values(DRONE_SOUND_PROFILES)
                  .map(
                    (p) => `
                  <option value="${esc(p.id)}" ${tonicDroneEngine.currentProfile === p.id ? "selected" : ""}>
                    ${esc(p.name)}
                  </option>
                `,
                  )
                  .join("")}
              </select>
            </div>

            <div class="stage-pad-controls">
              <div class="stage-pad-slider-group" title="Tone: Lowpass Filter Sweep (Dark ↔ Bright)">
                <span class="stage-pad-slider-label">TONE</span>
                <input type="range" class="stage-pad-range" id="stage-pad-tone" min="0" max="1" step="0.01" value="${tonicDroneEngine.tone || 0.5}">
                <span class="stage-pad-val" id="stage-pad-tone-val">${Math.round((tonicDroneEngine.tone || 0.5) * 100)}%</span>
              </div>

              <div class="stage-pad-slider-group" title="Pad Volume under live keyboard">
                <span class="stage-pad-slider-label">PAD VOL</span>
                <input type="range" class="stage-pad-range" id="stage-pad-vol" min="0" max="1" step="0.01" value="${tonicDroneEngine.volume ?? 0.5}">
                <span class="stage-pad-val" id="stage-pad-vol-val">${Math.round((tonicDroneEngine.volume ?? 0.5) * 100)}%</span>
              </div>

              <button type="button" class="stage-pad-fade-btn" id="stage-pad-fade-btn" title="Smoothly fade ambient pad to silence">FADE</button>
            </div>
          </div>

          <!-- 12-Key Chromatic Pad Bar (collapsed by default for generous fader height) -->
          <div class="stage-pad-keys-bar${this._stagePadKeysOpen ? "" : " collapsed"}">
            ${["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
              .map(
                (note) => `
              <button type="button" class="stage-pad-key-btn ${tonicDroneEngine.activeKey === note ? "active" : ""}" data-stage-note="${note}">
                ${note}
              </button>
            `,
              )
              .join("")}
          </div>
        </div>

        <!-- Section B & C: 4-Channel Live Stage Mixer + Dual Master FX Returns -->
        <div class="stage-main-mixer">
          <div class="stage-channels-grid">
            ${visibleEntries
              .map(({ layer, idx }) => {
                const hasSolo = multiLayerEngine.layers.some((l) => l.solo);
                const isDimmed = hasSolo && !layer.solo;
                const sendA = layer.reverbSendA ?? 0.35;
                const sendB = layer.reverbSendB ?? 0.2;
                return `
                <div class="stage-strip ${layer.enabled ? "active" : "muted"} ${layer.solo ? "is-soloed" : ""} ${isDimmed ? "solo-dimmed" : ""}" id="stage-strip-${idx}">
                  <div class="stage-strip-header">
                    <span class="stage-strip-num">L${idx + 1}</span>
                    <button type="button" class="stage-strip-sound-btn timbre-picker-trigger" data-layer="${idx}" title="Change Sound">
                      ${esc(getTimbreDisplayName(layer.inst, layer.name))}
                    </button>
                    <button type="button" class="stage-ms-btn mute ${layer.enabled ? "" : "active"}" data-stage-mute="${idx}" title="Mute Layer ${idx + 1}">M</button>
                    <button type="button" class="stage-ms-btn solo ${layer.solo ? "active" : ""}" data-stage-solo="${idx}" title="Solo Layer ${idx + 1}">S</button>
                  </div>

                  <div class="stage-strip-subrow">
                    <div class="stage-dsp-shortcuts">
                      <button type="button" class="stage-dsp-btn stage-dsp-eq ${layer.eq?.enabled ? "active" : ""}" data-stage-dsp="eq" data-layer="${idx}" title="Open EQ">EQ</button>
                      <button type="button" class="stage-dsp-btn stage-dsp-comp ${layer.comp?.enabled ? "active" : ""}" data-stage-dsp="comp" data-layer="${idx}" title="Open Comp">COMP</button>
                    </div>
                    <div class="octave-mini-picker">
                      <button type="button" class="oct-mini-btn" data-layer="${idx}" data-oct="-1">-12</button>
                      <span class="oct-mini-val" id="stage-oct-val-${idx}">${layer.oct >= 0 ? "+" : ""}${layer.oct}</span>
                      <button type="button" class="oct-mini-btn" data-layer="${idx}" data-oct="1">+12</button>
                    </div>
                  </div>

                  <div class="stage-sends-row">
                    <div class="stage-send-unit" title="Aux Reverb A (Hall)">
                      <span class="stage-send-label">REV A</span>
                      <input type="range" class="stage-send-slider stage-send-a" data-layer="${idx}" min="0" max="1" step="0.02" value="${sendA}">
                    </div>
                    <div class="stage-send-unit" title="Aux Reverb B (Cathedral Shimmer)">
                      <span class="stage-send-label">REV B</span>
                      <input type="range" class="stage-send-slider stage-send-b" data-layer="${idx}" min="0" max="1" step="0.02" value="${sendB}">
                    </div>
                  </div>

                  <div class="stage-fader-deck" data-stage-fader-layer="${idx}">
                    <div class="stage-fader-scale">
                      <span>+6</span>
                      <span class="scale-zero">0</span>
                      <span>-6</span>
                      <span>-12</span>
                      <span>-24</span>
                      <span>-inf</span>
                    </div>
                    <div class="stage-fader-bay" data-stage-fader-drag="${idx}" title="Drag or scroll to adjust level">
                      <div class="stage-fader-slot">
                        <div class="stage-fader-cap" id="stage-cap-${idx}" style="--fader-pct: ${gainToPct(layer.gain)};">
                          <div class="stage-cap-ribs"></div>
                          <div class="stage-cap-line"></div>
                          <div class="stage-cap-ribs"></div>
                        </div>
                      </div>
                      <input type="range" class="stage-gain-fader sr-only" data-layer="${idx}" min="0" max="1.5" step="0.01" value="${layer.gain}">
                    </div>
                    <div class="stage-meter-track">
                      <div class="stage-meter-fill" id="meter-fill-stage-${idx}"></div>
                    </div>
                  </div>

                  <div class="stage-db-readout" id="stage-db-${idx}">
                    ${gainToDb(layer.gain)}
                  </div>
                </div>
              `;
              })
              .join("")}
          </div>

          <!-- Section C: Master FX Returns -->
          <div class="stage-master-returns">
            <div class="stage-return-strip">
              <span class="stage-return-title">BUS A: HALL</span>
              <div class="stage-fader-deck" data-stage-return-fader="swell">
                <div class="stage-fader-scale">
                  <span>100</span>
                  <span>75</span>
                  <span>50</span>
                  <span>25</span>
                  <span>0</span>
                </div>
                <div class="stage-fader-bay" data-stage-return-drag="swell" title="Drag or scroll to adjust Bus A Reverb">
                  <div class="stage-fader-slot">
                    <div class="stage-fader-cap" id="stage-cap-rev-a" style="--fader-pct: ${macroToPct(macros.swell)};">
                      <div class="stage-cap-ribs"></div>
                      <div class="stage-cap-line"></div>
                      <div class="stage-cap-ribs"></div>
                    </div>
                  </div>
                  <input type="range" class="stage-long-fader sr-only" id="master-rev-a-fader" min="0" max="1" step="0.02" value="${macros.swell}">
                </div>
              </div>
              <div class="stage-db-readout" id="stage-db-rev-a">${Math.round(macros.swell * 100)}%</div>
            </div>

            <div class="stage-return-strip">
              <span class="stage-return-title">BUS B: CATH</span>
              <div class="stage-fader-deck" data-stage-return-fader="shimmer">
                <div class="stage-fader-scale">
                  <span>100</span>
                  <span>75</span>
                  <span>50</span>
                  <span>25</span>
                  <span>0</span>
                </div>
                <div class="stage-fader-bay" data-stage-return-drag="shimmer" title="Drag or scroll to adjust Bus B Shimmer">
                  <div class="stage-fader-slot">
                    <div class="stage-fader-cap" id="stage-cap-rev-b" style="--fader-pct: ${macroToPct(macros.shimmer)};">
                      <div class="stage-cap-ribs"></div>
                      <div class="stage-cap-line"></div>
                      <div class="stage-cap-ribs"></div>
                    </div>
                  </div>
                  <input type="range" class="stage-long-fader sr-only" id="master-rev-b-fader" min="0" max="1" step="0.02" value="${macros.shimmer}">
                </div>
              </div>
              <div class="stage-db-readout" id="stage-db-rev-b">${Math.round(macros.shimmer * 100)}%</div>
            </div>
          </div>
        </div>

        <!-- Section D: Bottom Song Section Rundown Controller -->
        <div class="stage-song-controller">
          <div class="stage-song-info">
            <span class="stage-song-label">CURRENT SONG:</span>
            <span class="stage-song-name">${esc(multiLayerEngine.activeCombi?.name || "Goodness of God")}</span>
          </div>

          <div class="stage-sections-deck">
            ${["Verse", "Chorus", "Bridge", "Outro"]
              .map((secName, sIdx) => {
                const curSec = Number.isInteger(activeSnap)
                  ? activeSnap % 4
                  : (this._activeSectionIdx ?? 0);
                const nextSec = (curSec + 1) % 4;
                const isPlaying = sIdx === curSec;
                const isUpNext = sIdx === nextSec;
                const cls = isPlaying
                  ? "playing"
                  : isUpNext
                    ? "up-next"
                    : "";
                const statusTitle = isPlaying
                  ? `${secName}: Playing`
                  : isUpNext
                    ? `${secName}: Up Next`
                    : `Jump to ${secName}`;
                return `<button type="button" class="stage-section-btn ${cls}" data-stage-section="${sIdx}" aria-pressed="${isPlaying ? "true" : "false"}" title="${statusTitle}">${secName}</button>`;
              })
              .join("")}
          </div>

          <div style="display:flex;gap:4px;">
            <button type="button" class="preset-arrow-btn stage-song-nav-btn" id="stage-song-prev" title="Previous Song">${sgIcon("chevronLeft", 12)}<span>PREV</span></button>
            <button type="button" class="preset-arrow-btn stage-song-nav-btn" id="stage-song-next" title="Next Song"><span>NEXT</span>${sgIcon("chevronRight", 12)}</button>
          </div>
        </div>
      </div>
    `;
  }

  setMacro(name, val) {
    if (!multiLayerEngine.macros) {
      multiLayerEngine.macros = this._readMacrosFromRack();
    }
    multiLayerEngine.macros[name] = val;
    const rack = audioCore.fxRack;

    if (name === "swell") {
      if (rack && rack.reverb) {
        if (val > 0.01) {
          rack.reverb.setBypass(false);
          rack.reverb.setMix(Math.min(0.85, val * 0.8));
          rack.reverb.setDecay(1.4 + val * 2.6);
        } else {
          rack.reverb.setBypass(true);
          rack.reverb.setMix(0);
        }
      }
    } else if (name === "shimmer") {
      if (rack && rack.shimmerReverb) {
        if (val > 0.01) {
          rack.shimmerReverb.setBypass(false);
          rack.shimmerReverb.setMix(Math.min(0.65, val * 0.7));
          rack.shimmerReverb.setShimmer(val);
          rack.shimmerReverb.setDecay(1.8 + val * 2.2);
        } else {
          rack.shimmerReverb.setBypass(true);
          rack.shimmerReverb.setMix(0);
        }
      }
    } else if (name === "tone") {
      const eq = rack?.masterEq;
      if (eq) {
        if (typeof eq.setHighGain === "function") {
          eq.setHighGain((val - 0.5) * 20); // -10dB (dark/warm) to +10dB (bright air)
        }
        if (typeof eq.setMidGain === "function") {
          eq.setMidGain((val - 0.5) * 6);
        }
      }
    } else if (name === "pad") {
      tonicDroneEngine.setVolume(val);
      const droneVol = document.getElementById("drone-vol-slider");
      if (droneVol) droneVol.value = val;
    }
  }

  applyAllMacros() {
    const macros = multiLayerEngine.macros || this._readMacrosFromRack();
    Object.entries(macros).forEach(([k, v]) => {
      this.setMacro(k, v);
    });
  }

  _captureScene(idx) {
    return captureLayerScene(multiLayerEngine, idx);
  }

  saveSnapshot(idx) {
    if (!multiLayerEngine.snapshots) {
      multiLayerEngine.snapshots = [
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ];
    }
    multiLayerEngine.snapshots[idx] = this._captureScene(idx);
    multiLayerEngine.activeSnapshotIndex = idx;
    this.updateSnapshotButtons();
    multiLayerEngine.saveSessionSoon?.();
    multiLayerEngine._notifyScenesChanged?.();
  }

  /**
   * Live-edit model: any fader / mute / macro change is written straight into
   * the active scene, so building a mix never leaves the slot holding a stale
   * state (which made scene 1's mix get captured into slot 2 on "new scene").
   */
  syncActiveScene() {
    const idx = multiLayerEngine.activeSnapshotIndex;
    if (!Number.isInteger(idx) || !multiLayerEngine.snapshots?.[idx]) return;
    multiLayerEngine.snapshots[idx] = this._captureScene(idx);
    multiLayerEngine.saveSessionSoon?.();
    multiLayerEngine._notifyScenesChanged?.();
  }

  recallSnapshot(idx) {
    if (!multiLayerEngine.snapshots || !multiLayerEngine.snapshots[idx]) {
      // Empty slot → create a NEW scene here, seeded from the current mix,
      // and make it the active scene. Earlier scenes keep their own slots.
      this.saveSnapshot(idx);
      return;
    }
    const snap = multiLayerEngine.snapshots[idx];
    multiLayerEngine.activeSnapshotIndex = idx;

    // Smoothly apply gains and enabled states
    snap.gains.forEach((gain, i) => {
      multiLayerEngine.setLayerGain(i, gain);
    });
    snap.enabled.forEach((en, i) => {
      if (
        multiLayerEngine.layers[i] &&
        multiLayerEngine.layers[i].enabled !== en
      ) {
        multiLayerEngine.toggleLayer(i, en);
      }
    });
    if (Array.isArray(snap.octs)) {
      snap.octs.forEach((oct, i) => multiLayerEngine.setLayerOctave(i, oct));
    }
    if (Array.isArray(snap.pans)) {
      snap.pans.forEach((pan, i) => multiLayerEngine.setLayerPan?.(i, pan));
    }
    if (Array.isArray(snap.fxs)) {
      snap.fxs.forEach((fx, i) => multiLayerEngine.setLayerFx(i, fx));
    }
    if (Array.isArray(snap.eqs)) {
      snap.eqs.forEach((eq, i) => {
        if (eq) multiLayerEngine.setLayerEq?.(i, { ...eq });
      });
    }
    if (Array.isArray(snap.comps)) {
      snap.comps.forEach((comp, i) => {
        if (comp) multiLayerEngine.setLayerComp?.(i, { ...comp });
      });
    }
    if (Array.isArray(snap.sendAs) || Array.isArray(snap.sendBs)) {
      for (let i = 0; i < multiLayerEngine.layers.length; i++) {
        const sA = snap.sendAs?.[i];
        const sB = snap.sendBs?.[i];
        if (sA !== undefined || sB !== undefined) {
          multiLayerEngine.setLayerAuxSend?.(i, sA, sB);
        }
      }
    }
    if (snap.macros) {
      Object.entries(snap.macros).forEach(([k, v]) => {
        this.setMacro(k, v);
        const sl = this.container?.querySelector(
          `.macro-slider[data-macro="${k}"]`,
        );
        if (sl) sl.value = v;
        const readout = document.getElementById(`macro-val-${k}`);
        if (readout) readout.innerText = `${Math.round(v * 100)}%`;
      });
    }
    this.updateLayerFaders();
    this.updateSnapshotButtons();
    multiLayerEngine.saveSessionSoon?.();
    multiLayerEngine._notifyScenesChanged?.();
  }

  refreshScenesFromEngine() {
    const macros = multiLayerEngine.macros;
    if (macros) {
      Object.entries(macros).forEach(([k, v]) => {
        const sl = this.container?.querySelector(
          `.macro-slider[data-macro="${k}"]`,
        );
        if (sl) sl.value = v;
        const readout = document.getElementById(`macro-val-${k}`);
        if (readout) readout.innerText = `${Math.round(v * 100)}%`;
        if (k === "swell") {
          const revA = document.getElementById("master-rev-a-fader");
          if (revA) revA.value = v;
          const capA = document.getElementById("stage-cap-rev-a");
          if (capA) capA.style.setProperty("--fader-pct", macroToPct(v));
          const dbA = document.getElementById("stage-db-rev-a");
          if (dbA) dbA.innerText = `${Math.round(v * 100)}%`;
        } else if (k === "shimmer") {
          const revB = document.getElementById("master-rev-b-fader");
          if (revB) revB.value = v;
          const capB = document.getElementById("stage-cap-rev-b");
          if (capB) capB.style.setProperty("--fader-pct", macroToPct(v));
          const dbB = document.getElementById("stage-db-rev-b");
          if (dbB) dbB.innerText = `${Math.round(v * 100)}%`;
        }
      });
    }
    this.updateSnapshotButtons();
  }

  updateSnapshotButtons() {
    this.container?.querySelectorAll(".snapshot-btn").forEach((btn) => {
      const i = parseInt(btn.getAttribute("data-snapshot"));
      const hasData = !!(
        multiLayerEngine.snapshots && multiLayerEngine.snapshots[i]
      );
      const isActive = multiLayerEngine.activeSnapshotIndex === i;
      btn.classList.toggle("has-data", hasData);
      btn.classList.toggle("active", isActive);
    });
  }


  _pulseLayerEnergy(idx) {
    ["perform-layer-", "layer-strip-", "stage-strip-"].forEach((prefix) => {
      const el = document.getElementById(`${prefix}${idx}`);
      if (!el) return;
      el.classList.remove("layer-energy-pulse");
      void el.offsetWidth;
      el.classList.add("layer-energy-pulse");
      setTimeout(() => el.classList.remove("layer-energy-pulse"), 240);
    });
  }

  bindEvents() {
    if (!this.container) return;
    try {
      this._bindEventsInternal();
    } catch (err) {
      console.warn("MultiLayerUI bindEvents warning:", err);
    }
  }

  _bindEventsInternal() {
    // View mode toggle
    this.container.querySelectorAll(".view-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-view");
        this.viewMode = mode;
        localStorage.setItem("soundgig_combi_view_mode", mode);
        this.render();
        this.bindEvents();
        animateLcdSwap(
          this.container?.querySelector(
            ".combi-main-content, .stage-console-rack, .perform-layer-rack, .mixer-grid",
          ),
        );
      });
    });

    // Macro sliders
    this.container.querySelectorAll(".macro-slider").forEach((sl) => {
      sl.addEventListener("input", (e) => {
        const key = sl.getAttribute("data-macro");
        const val = parseFloat(e.target.value);
        this.setMacro(key, val);
        if (key !== "pad") {
          notifyLiveFxEdit({ immediate: false });
        }
        const readout = document.getElementById(`macro-val-${key}`);
        if (readout) readout.innerText = `${Math.round(val * 100)}%`;
        this.syncActiveScene();
      });
    });

    // Snapshot buttons (Click to recall, contextmenu/long-press to save)
    this.container.querySelectorAll(".snapshot-btn").forEach((btn) => {
      const idx = parseInt(btn.getAttribute("data-snapshot"));
      btn.addEventListener("click", () => {
        this.recallSnapshot(idx);
      });
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.saveSnapshot(idx);
      });
    });

    // Combi search (debounced: filter visible results, no full DOM rebuild)
    const searchInput = this.container.querySelector("#combi-search-input");
    searchInput?.addEventListener("input", (e) => {
      this.combiSearchQuery = e.target.value;
      clearTimeout(this._searchDebounce);
      this._searchDebounce = setTimeout(() => {
        this.filterProgramGrid();
        const newInput = this.container.querySelector("#combi-search-input");
        if (newInput) {
          newInput.focus();
          newInput.setSelectionRange(
            newInput.value.length,
            newInput.value.length,
          );
        }
      }, 160);
    });

    // Combi search chip clicks
    this.container.querySelectorAll("[data-combi-search]").forEach((btn) => {
      this._bindCombiChip(btn);
    });

    // Combi preset selector + steppers
    const presetSelect = this.container.querySelector("#combi-preset-select");
    presetSelect?.addEventListener("mousedown", () => {
      const ids = Object.keys(COMBI_PRESETS);
      const cur = Math.max(
        0,
        multiLayerEngine.activeCombi?.id
          ? ids.indexOf(multiLayerEngine.activeCombi.id)
          : 0,
      );
      for (const d of [-1, 1]) {
        const id = ids[(cur + d + ids.length) % ids.length];
        if (id) multiLayerEngine.preloadCombi(id);
      }
    });
    presetSelect?.addEventListener("change", (e) => {
      if (!e.target.value) return;
      multiLayerEngine.setCombiPreset(e.target.value);
      this.combiSearchQuery = "";
      this.updateCombiSelectorActive();
    });
    const stepPreset = (delta) => {
      const ids = Object.keys(COMBI_PRESETS);
      const cur = Math.max(
        0,
        multiLayerEngine.activeCombi?.id
          ? ids.indexOf(multiLayerEngine.activeCombi.id)
          : 0,
      );
      const next = ids[(cur + delta + ids.length) % ids.length];
      multiLayerEngine.setCombiPreset(next);
      this.updateCombiSelectorActive();
    };
    this.container
      .querySelector("#combi-prev-btn")
      ?.addEventListener("click", () => stepPreset(-1));
    this.container
      .querySelector("#combi-next-btn")
      ?.addEventListener("click", () => stepPreset(1));

    this.container
      .querySelector("#combi-sidebar-toggle")
      ?.addEventListener("click", () => {
        this.sidebarCollapsed = !this.sidebarCollapsed;
        try {
          localStorage.setItem(
            "soundgig_combi_sidebar_collapsed",
            String(this.sidebarCollapsed),
          );
        } catch (_e) {}
        const body = this.container?.querySelector(".combi-split-body");
        const sidebar = this.container?.querySelector("#combi-custom-browser-mount");
        const btn = this.container?.querySelector("#combi-sidebar-toggle");
        body?.classList.toggle("sidebar-collapsed", this.sidebarCollapsed);
        sidebar?.classList.toggle("collapsed", this.sidebarCollapsed);
        if (btn) {
          btn.classList.toggle("active", !this.sidebarCollapsed);
          btn.setAttribute("aria-expanded", String(!this.sidebarCollapsed));
          btn.title = this.sidebarCollapsed
            ? "Show Setlist & Tonic Pad sidebar"
            : "Hide Setlist & Tonic Pad sidebar";
        }
        if (!this.sidebarCollapsed) {
          animateGridRipple(
            sidebar,
            ".custom-patch-item, .setlist-item, .drone-key-btn",
            14,
          );
        }
      });

    this.container
      .querySelector("#init-layers-btn")
      ?.addEventListener("click", async () => {
        if (isStageLocked()) return;
        const ok = await CustomModal.confirm(
          "Clear Layers",
          "Are you sure you want to clear all layers and initialize a blank stack?",
        );
        if (!ok) return;
        multiLayerEngine.clearAllLayers();
        this.combiSearchQuery = "";
        this.updateCombiSelectorActive();
        this.render();
        this.bindEvents();
      });

    // Mount the Custom Patch Browser UI inside this tab
    if (this._browserMountTimer) {
      clearTimeout(this._browserMountTimer);
      this._browserMountTimer = null;
    }
    this._browserMountTimer = setTimeout(() => {
      this._browserMountTimer = null;
      if (
        this.customPatchBrowser &&
        typeof this.customPatchBrowser.destroy === "function"
      ) {
        this.customPatchBrowser.destroy();
        this.customPatchBrowser = null;
      }
      this.customPatchBrowser = new CustomPatchBrowserUI(
        "combi-custom-browser-mount",
        {
          multiLayerEngine,
          get fxRack() {
            return audioCore.fxRack;
          },
        },
      );
    }, 0);

    // Layer Mute / Power toggles
    this.container.querySelectorAll(".layer-power-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-layer"));
        if (
          idx > 0 &&
          !multiLayerEngine.layers[idx]?.enabled &&
          !licenseManager.hasProAccess("Combi4Timbre")
        ) {
          licenseManager.requirePro("4-Timbre Layered Combi Presets", "Combi4Timbre");
          return;
        }
        multiLayerEngine.toggleLayer(idx);
        this._pulseLayerEnergy(idx);
        this.syncActiveScene();
        this.render();
        this.bindEvents();
      });
    });

    // Layer Solo toggles
    this.container.querySelectorAll(".layer-solo-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-layer"));
        multiLayerEngine.toggleLayerSolo(idx);
        this._pulseLayerEnergy(idx);
        this.render();
        this.bindEvents();
      });
    });

    // Instrument Pickers (modal popup trigger)
    this.bindTimbreTriggers();
    this.bindPadTriggers();

    // Effects Combo Box Pickers per Rack
    this.container.querySelectorAll(".layer-fx-select").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const idx = parseInt(sel.getAttribute("data-layer"));
        multiLayerEngine.setLayerFx(idx, e.target.value);
      });
    });

    // Volume Faders (supports both vertical fader and horizontal fader in perform mode)
    this.container.querySelectorAll(".layer-gain-slider").forEach((fader) => {
      fader.addEventListener("input", (e) => {
        const idx = parseInt(fader.getAttribute("data-layer"));
        const val = parseFloat(e.target.value);
        multiLayerEngine.setLayerGain(idx, val);
        const readout1 = document.getElementById(`fader-val-${idx}`);
        if (readout1) readout1.innerText = `${Math.round(val * 100)}%`;
        const readout2 = document.getElementById(`perf-fader-val-${idx}`);
        if (readout2) readout2.innerText = `${Math.round(val * 100)}%`;
        this.syncActiveScene();
      });
    });

    // Octave Shift Buttons (single unified binding for all view modes)
    this.container
      .querySelectorAll(".oct-mini-btn[data-layer]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.getAttribute("data-layer"));
          const delta = parseInt(btn.getAttribute("data-oct"));
          const currentOct = multiLayerEngine.layers[idx]?.oct || 0;
          multiLayerEngine.setLayerOctave(idx, currentOct + delta);
          const newOct = multiLayerEngine.layers[idx]?.oct || 0;
          const octText = `${newOct >= 0 ? "+" : ""}${newOct}`;
          const octVal1 = document.getElementById(`oct-val-${idx}`);
          if (octVal1) octVal1.innerText = octText;
          const octVal2 = document.getElementById(`perf-oct-val-${idx}`);
          if (octVal2) octVal2.innerText = octText;
          const octVal3 = document.getElementById(`stage-oct-val-${idx}`);
          if (octVal3) octVal3.innerText = octText;
          this.syncActiveScene();
        });
      });

    // ---- Split Keyboard Console ----
    const splitPowerBtn = this.container.querySelector("#split-power-btn");
    splitPowerBtn?.addEventListener("click", () => {
      if (!multiLayerEngine.isSplitMode && !licenseManager.hasProAccess("SplitZones")) {
        licenseManager.requirePro("Split Keyboard Zones", "SplitZones");
        return;
      }

      multiLayerEngine.toggleSplitMode(!multiLayerEngine.isSplitMode);
      this.render();
      this.bindEvents();
    });

    const splitPointSelect = this.container.querySelector(
      "#split-point-select",
    );
    splitPointSelect?.addEventListener("change", (e) => {
      multiLayerEngine.setSplitPointMidi(parseInt(e.target.value));
    });

    this.container.querySelectorAll(".split-zone-fx").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const zone = sel.getAttribute("data-split-zone");
        multiLayerEngine.setSplitZoneFx(zone, e.target.value);
      });
    });

    this.container.querySelectorAll(".split-zone-gain").forEach((sl) => {
      sl.addEventListener("input", (e) => {
        const zone = sl.getAttribute("data-split-gain");
        const val = parseFloat(e.target.value);
        multiLayerEngine.setSplitZoneGain(zone, val);
        const readout = document.getElementById(`split-gain-val-${zone}`);
        if (readout) readout.innerText = `${Math.round(val * 100)}%`;
      });
    });

    this.container
      .querySelectorAll(".oct-mini-btn[data-split-oct]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const zone = btn.getAttribute("data-split-oct");
          const delta = parseInt(btn.getAttribute("data-oct"));
          const currentOct = multiLayerEngine.splitZones[zone].oct || 0;
          multiLayerEngine.setSplitZoneOctave(zone, currentOct + delta);
          const octVal = document.getElementById(`split-oct-val-${zone}`);
          if (octVal)
            octVal.innerText = `${multiLayerEngine.splitZones[zone].oct >= 0 ? "+" : ""}${multiLayerEngine.splitZones[zone].oct}`;
        });
      });
  }

  bindTimbreTriggers() {
    this.container.querySelectorAll(".timbre-picker-trigger").forEach((btn) => {
      btn.addEventListener("click", () => {
        const zoneKey = btn.getAttribute("data-split-zone");
        const layerIdx = zoneKey
          ? null
          : parseInt(btn.getAttribute("data-layer") || "0", 10);

        if (zoneKey) {
          const zone = multiLayerEngine.splitZones[zoneKey];
          timbreSearchModal.open({
            zoneKey,
            currentInst: zone?.inst,
            currentName: zone?.name || "Follow Current Stack",
            onSelect: (val) => {
              if (val === "current_stack") {
                multiLayerEngine.setSplitZoneStack(zoneKey);
              } else {
                multiLayerEngine.setSplitZoneInstrument(zoneKey, val);
              }
              this.render();
              this.bindEvents();
            },
          });
        } else {
          const layer = multiLayerEngine.layers[layerIdx];
          timbreSearchModal.open({
            layerIndex: layerIdx,
            currentInst: layer?.inst,
            currentName: layer?.name,
            onSelect: (val) => {
              multiLayerEngine.setLayerInstrument(layerIdx, val);
              this.render();
              this.bindEvents();
            },
          });
        }
      });
    });
  }

  assignPadToLayer(layerIdx, instKey) {
    if (!instKey || instKey === "__browse_all__") return;
    multiLayerEngine.setLayerInstrument(layerIdx, instKey);
    // Ensure the layer is unmuted and active so the pad immediately sounds
    if (multiLayerEngine.layers[layerIdx]) {
      multiLayerEngine.layers[layerIdx].enabled = true;
      if (multiLayerEngine.layers[layerIdx].gain === 0) {
        multiLayerEngine.setLayerGain(layerIdx, 0.65);
      }
    }
    this.syncActiveScene();
    this.render();
    this.bindEvents();
  }

  bindPadTriggers() {
    // Pad / Background Browse Buttons (opens modal with Pads & Background pre-selected)
    this.container
      .querySelectorAll(".strip-pad-browse-btn, .perform-pad-btn")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const layerIdx = parseInt(btn.getAttribute("data-layer") || "0", 10);
          const layer = multiLayerEngine.layers[layerIdx];
          timbreSearchModal.open({
            layerIndex: layerIdx,
            initialCategory: "Pads & Background",
            currentInst: layer?.inst,
            currentName: layer?.name,
            onSelect: (val) => {
              this.assignPadToLayer(layerIdx, val);
            },
          });
        });
      });

    // Quick Background Pad Select dropdowns
    this.container
      .querySelectorAll(".strip-pad-quick-select, .perform-pad-select")
      .forEach((sel) => {
        sel.addEventListener("change", (e) => {
          const layerIdx = parseInt(sel.getAttribute("data-layer") || "0", 10);
          const val = e.target.value;
          if (val === "__browse_all__") {
            const layer = multiLayerEngine.layers[layerIdx];
            timbreSearchModal.open({
              layerIndex: layerIdx,
              initialCategory: "Pads & Background",
              currentInst: layer?.inst,
              currentName: layer?.name,
              onSelect: (selectedVal) => {
                this.assignPadToLayer(layerIdx, selectedVal);
              },
            });
          } else if (val) {
            this.assignPadToLayer(layerIdx, val);
          }
        });
      });

    this.container.querySelector("#btn-add-combi-layer")?.addEventListener("click", () => {
      const added = multiLayerEngine.addLayer();
      if (added) {
        if (multiLayerEngine.layers.length > 4) this.editLayerPage = 1;
        this.render();
        this.bindEvents();
      }
    });

    this.container.querySelectorAll(".stage-page-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.editLayerPage = parseInt(btn.getAttribute("data-layer-page") || "0", 10) || 0;
        this.render();
        this.bindEvents();
      });
    });

    this.container.querySelectorAll(".layer-remove-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-remove-layer") || "-1", 10);
        if (multiLayerEngine.removeLayer(idx)) {
          if (multiLayerEngine.layers.length <= 4) this.editLayerPage = 0;
          this.render();
          this.bindEvents();
        }
      });
    });

    this.container.querySelectorAll(".strip-adv-mix-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-adv-layer") || "0", 10);
        this.openLayerMixModal(idx);
      });
    });

    // Per-Layer Stereo Pan, Key Zone (Low-High), and Velocity Range (Min-Max)
    this.container.querySelectorAll(".layer-pan-slider").forEach((slider) => {
      const idx = parseInt(slider.getAttribute("data-layer") || "0", 10);
      const formatPan = (p) =>
        Math.abs(p) < 0.03 ? "C" : p < 0 ? `L${Math.round(Math.abs(p) * 100)}` : `R${Math.round(p * 100)}`;
      slider.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value) || 0;
        multiLayerEngine.setLayerPan(idx, val);
        const out = document.getElementById(`pan-val-${idx}`);
        if (out) out.textContent = formatPan(val);
      });
      slider.addEventListener("dblclick", () => {
        slider.value = "0";
        multiLayerEngine.setLayerPan(idx, 0);
        const out = document.getElementById(`pan-val-${idx}`);
        if (out) out.textContent = "C";
      });
    });

    this.container.querySelectorAll(".layer-key-low, .layer-key-high").forEach((sel) => {
      sel.addEventListener("change", () => {
        const idx = parseInt(sel.getAttribute("data-layer") || "0", 10);
        const strip = sel.closest(".layer-strip");
        const lo = parseInt(strip?.querySelector(".layer-key-low")?.value || "21", 10);
        const hi = parseInt(strip?.querySelector(".layer-key-high")?.value || "108", 10);
        multiLayerEngine.setLayerKeyRange(idx, lo, hi);
      });
    });

    this.container.querySelectorAll(".layer-vel-min, .layer-vel-max").forEach((inp) => {
      inp.addEventListener("change", () => {
        const idx = parseInt(inp.getAttribute("data-layer") || "0", 10);
        const strip = inp.closest(".layer-strip");
        const lo = parseInt(strip?.querySelector(".layer-vel-min")?.value || "1", 10);
        const hi = parseInt(strip?.querySelector(".layer-vel-max")?.value || "127", 10);
        multiLayerEngine.setLayerVelRange(idx, lo, hi);
      });
    });

    // Per-Layer Sustain / Expression / Mod Wheel toggles
    this.container.querySelectorAll(".strip-expr-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-expr-layer") || "0", 10);
        const kind = btn.getAttribute("data-expr-kind");
        const next = !btn.classList.contains("active");
        btn.classList.toggle("active", next);
        btn.setAttribute("aria-pressed", next ? "true" : "false");
        if (kind === "sustain") multiLayerEngine.setLayerSustain(idx, next);
        else if (kind === "expression") multiLayerEngine.setLayerExpression(idx, next);
        else if (kind === "modwheel") multiLayerEngine.setLayerModWheel(idx, next);
      });
    });

    // Per-Layer FX Send (0–100%)
    this.container.querySelectorAll(".layer-send-slider").forEach((slider) => {
      const idx = parseInt(slider.getAttribute("data-layer") || "0", 10);
      slider.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value);
        multiLayerEngine.setLayerFxSend(idx, val);
        const out = document.getElementById(`send-val-${idx}`);
        if (out) out.textContent = `${Math.round((Number.isFinite(val) ? val : 1) * 100)}%`;
      });
      slider.addEventListener("dblclick", () => {
        slider.value = "1.00";
        multiLayerEngine.setLayerFxSend(idx, 1.0);
        const out = document.getElementById(`send-val-${idx}`);
        if (out) out.textContent = "100%";
      });
    });

    // Per-Layer 3-Band EQ (-12..+12 dB)
    this.container.querySelectorAll(".layer-eq-slider").forEach((slider) => {
      const idx = parseInt(slider.getAttribute("data-layer") || "0", 10);
      const band = slider.getAttribute("data-eq-band") || "mid";
      const fmt = (n) => (n === 0 ? "0dB" : `${n > 0 ? "+" : ""}${Math.round(n)}`);
      slider.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value) || 0;
        multiLayerEngine.setLayerEqBand(idx, band, val);
        const out = document.getElementById(`eq-${band}-val-${idx}`);
        if (out) out.textContent = fmt(val);
      });
      slider.addEventListener("dblclick", () => {
        slider.value = "0";
        multiLayerEngine.setLayerEqBand(idx, band, 0);
        const out = document.getElementById(`eq-${band}-val-${idx}`);
        if (out) out.textContent = "0dB";
      });
    });

    // Combi Drone Pad Quick Toggle
    const droneToggleBtn = this.container.querySelector("#combi-drone-toggle");
    droneToggleBtn?.addEventListener("click", () => {
      if (tonicDroneEngine.activeKey) {
        tonicDroneEngine.stopDrone({ fadeSec: 1.5 });
      } else {
        const key =
          tonicDroneEngine.preparedKey ||
          multiLayerEngine.activeCombi?.key ||
          "C";
        tonicDroneEngine.playDrone(key, { crossfadeSec: 1.2 });
      }
      this.render();
      this.bindEvents();
    });

    if (this.viewMode === "stage") {
      this.bindStageEvents();
    }
  }

  bindStageEvents() {
    // 0. Collapsible 12-key ambient pad drawer
    const padToggleBtn = this.container.querySelector("#stage-pad-keys-toggle");
    padToggleBtn?.addEventListener("click", () => {
      this._stagePadKeysOpen = !this._stagePadKeysOpen;
      padToggleBtn.classList.toggle("open", this._stagePadKeysOpen);
      padToggleBtn.setAttribute("aria-expanded", this._stagePadKeysOpen ? "true" : "false");
      const chevron = padToggleBtn.querySelector(".stage-pad-keys-chevron");
      if (chevron) chevron.textContent = this._stagePadKeysOpen ? "▴" : "▾";
      this.container
        .querySelector(".stage-pad-keys-bar")
        ?.classList.toggle("collapsed", !this._stagePadKeysOpen);
    });

    // 1. Ambient pad chromatic keys
    this.container.querySelectorAll("[data-stage-note]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const note = btn.getAttribute("data-stage-note");
        if (tonicDroneEngine.activeKey === note) {
          tonicDroneEngine.stopDrone({ fadeSec: 1.8 });
        } else {
          tonicDroneEngine.playDrone(note, { crossfadeSec: 2.0 });
        }
        this.updateStageDroneState();
      });
    });

    // 2. Pad profile dropdown
    const profileSelect = this.container.querySelector("#stage-pad-profile");
    profileSelect?.addEventListener("change", (e) => {
      tonicDroneEngine.setProfile(e.target.value);
    });

    // 3. Tone sweep slider
    const toneSlider = this.container.querySelector("#stage-pad-tone");
    toneSlider?.addEventListener("input", (e) => {
      const val = parseFloat(e.target.value) || 0;
      tonicDroneEngine.setTone(val);
      const valEl = document.getElementById("stage-pad-tone-val");
      if (valEl) valEl.innerText = `${Math.round(val * 100)}%`;
    });

    // 4. Pad volume slider
    const volSlider = this.container.querySelector("#stage-pad-vol");
    volSlider?.addEventListener("input", (e) => {
      const val = parseFloat(e.target.value) || 0;
      tonicDroneEngine.setVolume(val);
      const valEl = document.getElementById("stage-pad-vol-val");
      if (valEl) valEl.innerText = `${Math.round(val * 100)}%`;
    });

    // 5. Fade Out button
    const fadeBtn = this.container.querySelector("#stage-pad-fade-btn");
    fadeBtn?.addEventListener("click", () => {
      tonicDroneEngine.stopDrone({ fadeSec: 2.8 });
      this.updateStageDroneState();
    });

    // 6. Stage Gain Faders with High-Precision Touch & Pointer Drag
    this.container
      .querySelectorAll(".stage-fader-bay[data-stage-fader-drag]")
      .forEach((bay) => {
        const idx = parseInt(bay.getAttribute("data-stage-fader-drag"));
        const hiddenInput = bay.querySelector(".stage-gain-fader");
        const cap = bay.querySelector(".stage-fader-cap");
        const readout = document.getElementById(`stage-db-${idx}`);

        const setVal = (val, fromPointer = true) => {
          const clamped = Math.max(
            0,
            Math.min(1.5, Math.round(val * 100) / 100),
          );
          multiLayerEngine.setLayerGain(idx, clamped);
          if (hiddenInput && fromPointer) hiddenInput.value = clamped;
          if (readout) readout.innerText = gainToDb(clamped);
          const pct = gainToPct(clamped);
          if (cap) cap.style.setProperty("--fader-pct", pct);
          this.syncActiveScene();
        };

        bay.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          const pid = e.pointerId;
          try {
            bay.setPointerCapture(pid);
          } catch (err) {}
          cap?.classList.add("dragging");
          const rect = bay.getBoundingClientRect();
          const onMove = (moveEvt) => {
            if (moveEvt.pointerId !== pid) return;
            const relY = rect.bottom - moveEvt.clientY;
            const ratio = Math.max(0, Math.min(1, relY / (rect.height || 1)));
            setVal(ratio * 1.5, true);
          };
          const onUp = (upEvt) => {
            if (upEvt.pointerId !== pid) return;
            try {
              bay.releasePointerCapture(pid);
            } catch (err) {}
            cap?.classList.remove("dragging");
            bay.removeEventListener("pointermove", onMove);
            bay.removeEventListener("pointerup", onUp);
            bay.removeEventListener("pointercancel", onUp);
          };
          bay.addEventListener("pointermove", onMove);
          bay.addEventListener("pointerup", onUp);
          bay.addEventListener("pointercancel", onUp);
          onMove(e);
        });

        bay.addEventListener(
          "wheel",
          (e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.05 : -0.05;
            const cur = multiLayerEngine.layers[idx]?.gain ?? 1.0;
            setVal(cur + delta, true);
          },
          { passive: false },
        );

        hiddenInput?.addEventListener("input", (e) => {
          setVal(parseFloat(e.target.value) || 0, false);
        });
      });

    // 7. Stage Mute & Solo slap buttons
    this.container.querySelectorAll("[data-stage-mute]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-stage-mute"));
        if (
          idx > 0 &&
          !multiLayerEngine.layers[idx]?.enabled &&
          !licenseManager.hasProAccess("Combi4Timbre")
        ) {
          licenseManager.requirePro("4-Timbre Layered Combi Presets", "Combi4Timbre");
          return;
        }
        multiLayerEngine.toggleLayer(idx);
        this.syncActiveScene();
        this.render();
        this.bindEvents();
      });
    });

    this.container.querySelectorAll("[data-stage-solo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-stage-solo"));
        multiLayerEngine.toggleLayerSolo(idx);
        this.syncActiveScene();
        this.render();
        this.bindEvents();
      });
    });

    // 8. DSP Modals (EQ & Compressor)
    this.container.querySelectorAll("[data-stage-dsp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const type = btn.getAttribute("data-stage-dsp");
        const idx = parseInt(btn.getAttribute("data-layer"));
        const layer = multiLayerEngine.layers[idx];
        if (!layer) return;

        if (type === "eq") {
          channelDspModal.openEq(idx, layer, (eqState) => {
            multiLayerEngine.setLayerEq?.(idx, eqState || layer.eq);
            btn.classList.toggle("active", !!layer.eq?.enabled);
            this.syncActiveScene();
          });
        } else if (type === "comp") {
          channelDspModal.openComp(idx, layer, (compState) => {
            multiLayerEngine.setLayerComp?.(idx, compState || layer.comp);
            btn.classList.toggle("active", !!layer.comp?.enabled);
            this.syncActiveScene();
          });
        }
      });
    });

    // 9. Reverb Sends A & B (wired directly to per-channel Aux Send gain nodes)
    this.container.querySelectorAll(".stage-send-a").forEach((sl) => {
      sl.addEventListener("input", (e) => {
        const idx = parseInt(sl.getAttribute("data-layer"));
        const sendA = parseFloat(e.target.value);
        multiLayerEngine.setLayerAuxSend?.(idx, sendA, undefined);
        this.syncActiveScene();
      });
    });

    this.container.querySelectorAll(".stage-send-b").forEach((sl) => {
      sl.addEventListener("input", (e) => {
        const idx = parseInt(sl.getAttribute("data-layer"));
        const sendB = parseFloat(e.target.value);
        multiLayerEngine.setLayerAuxSend?.(idx, undefined, sendB);
        this.syncActiveScene();
      });
    });

    // 10. Master FX Return Faders with Touch & Pointer Drag
    this.container
      .querySelectorAll(".stage-fader-bay[data-stage-return-drag]")
      .forEach((bay) => {
        const macroKey = bay.getAttribute("data-stage-return-drag");
        const hiddenInput = bay.querySelector(".stage-long-fader");
        const cap = bay.querySelector(".stage-fader-cap");
        const readoutId =
          macroKey === "swell" ? "stage-db-rev-a" : "stage-db-rev-b";
        const readout = document.getElementById(readoutId);

        const setVal = (val, fromPointer = true) => {
          const clamped = Math.max(0, Math.min(1, Math.round(val * 100) / 100));
          this.setMacro(macroKey, clamped);
          if (macroKey !== "pad") {
            notifyLiveFxEdit({ immediate: false });
          }
          if (hiddenInput && fromPointer) hiddenInput.value = clamped;
          if (readout) readout.innerText = `${Math.round(clamped * 100)}%`;
          const pct = macroToPct(clamped);
          if (cap) cap.style.setProperty("--fader-pct", pct);
          this.syncActiveScene();
        };

        bay.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          const pid = e.pointerId;
          try {
            bay.setPointerCapture(pid);
          } catch (err) {}
          cap?.classList.add("dragging");
          const rect = bay.getBoundingClientRect();
          const onMove = (moveEvt) => {
            if (moveEvt.pointerId !== pid) return;
            const relY = rect.bottom - moveEvt.clientY;
            const ratio = Math.max(0, Math.min(1, relY / (rect.height || 1)));
            setVal(ratio, true);
          };
          const onUp = (upEvt) => {
            if (upEvt.pointerId !== pid) return;
            try {
              bay.releasePointerCapture(pid);
            } catch (err) {}
            cap?.classList.remove("dragging");
            bay.removeEventListener("pointermove", onMove);
            bay.removeEventListener("pointerup", onUp);
            bay.removeEventListener("pointercancel", onUp);
          };
          bay.addEventListener("pointermove", onMove);
          bay.addEventListener("pointerup", onUp);
          bay.addEventListener("pointercancel", onUp);
          onMove(e);
        });

        bay.addEventListener(
          "wheel",
          (e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.05 : -0.05;
            const cur = multiLayerEngine.macros?.[macroKey] ?? 0.35;
            setVal(cur + delta, true);
          },
          { passive: false },
        );

        hiddenInput?.addEventListener("input", (e) => {
          setVal(parseFloat(e.target.value) || 0, false);
        });
      });

    // 11. Live Song Sections
    const sectionNames = ["Verse", "Chorus", "Bridge", "Outro"];
    this.container.querySelectorAll("[data-stage-section]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sIdx = parseInt(btn.getAttribute("data-stage-section"));
        this._activeSectionIdx = sIdx;
        this.recallSnapshot(sIdx);
        this.container
          .querySelectorAll("[data-stage-section]")
          .forEach((b, i) => {
            const isPlaying = i === sIdx;
            const isUpNext = i === (sIdx + 1) % 4;
            b.classList.toggle("playing", isPlaying);
            b.classList.toggle("up-next", isUpNext);
            b.setAttribute("aria-pressed", isPlaying ? "true" : "false");
            const secName = sectionNames[i] || `Sec ${i + 1}`;
            b.title = isPlaying
              ? `${secName}: Playing`
              : isUpNext
                ? `${secName}: Up Next`
                : `Jump to ${secName}`;
          });
      });
    });

    // 12. Song Steppers
    const stepSong = (delta) => {
      const ids = Object.keys(COMBI_PRESETS);
      const cur = Math.max(
        0,
        multiLayerEngine.activeCombi?.id
          ? ids.indexOf(multiLayerEngine.activeCombi.id)
          : 0,
      );
      const next = ids[(cur + delta + ids.length) % ids.length];
      multiLayerEngine.setCombiPreset(next);
      this.render();
      this.bindEvents();
    };
    this.container
      .querySelector("#stage-song-prev")
      ?.addEventListener("click", () => stepSong(-1));
    this.container
      .querySelector("#stage-song-next")
      ?.addEventListener("click", () => stepSong(1));
  }

  updateStageDroneState() {
    const padToggleBtn = this.container?.querySelector("#stage-pad-keys-toggle");
    if (padToggleBtn) {
      padToggleBtn.classList.toggle("has-active", !!tonicDroneEngine.activeKey);
      const labelEl = padToggleBtn.querySelector(".stage-pad-keys-toggle-label");
      if (labelEl) {
        labelEl.textContent = tonicDroneEngine.activeKey
          ? `PAD: ${tonicDroneEngine.activeKey}`
          : "PAD KEYS";
      }
    }
    this.container?.querySelectorAll("[data-stage-note]").forEach((btn) => {
      const note = btn.getAttribute("data-stage-note");
      btn.classList.toggle("active", tonicDroneEngine.activeKey === note);
    });
    const droneToggleBtn = this.container?.querySelector("#combi-drone-toggle");
    if (droneToggleBtn) {
      droneToggleBtn.classList.toggle("active", !!tonicDroneEngine.activeKey);
      droneToggleBtn.innerText = tonicDroneEngine.activeKey
        ? `● ${tonicDroneEngine.activeKey}`
        : tonicDroneEngine.preparedKey
          ? `DRONE (${tonicDroneEngine.preparedKey})`
          : "DRONE";
    }
    const profileSelect = this.container?.querySelector("#stage-pad-profile");
    if (profileSelect && tonicDroneEngine.currentProfile) {
      profileSelect.value = tonicDroneEngine.currentProfile;
    }
    const toneSlider = this.container?.querySelector("#stage-pad-tone");
    if (toneSlider && tonicDroneEngine.tone !== undefined) {
      toneSlider.value = tonicDroneEngine.tone;
      const valEl = document.getElementById("stage-pad-tone-val");
      if (valEl) valEl.innerText = `${Math.round(tonicDroneEngine.tone * 100)}%`;
    }
    const volSlider = this.container?.querySelector("#stage-pad-vol");
    if (volSlider && tonicDroneEngine.volume !== undefined) {
      volSlider.value = tonicDroneEngine.volume;
      const valEl = document.getElementById("stage-pad-vol-val");
      if (valEl) valEl.innerText = `${Math.round(tonicDroneEngine.volume * 100)}%`;
    }
  }

  updateLayerFaders() {
    const presetSelect = this.container.querySelector("#combi-preset-select");
    if (presetSelect && multiLayerEngine.activeCombi?.id) {
      const exists = [...presetSelect.options].some(
        (o) => o.value === multiLayerEngine.activeCombi.id,
      );
      if (exists) presetSelect.value = multiLayerEngine.activeCombi.id;
    }
    const stageSongName = this.container.querySelector(".stage-song-name");
    if (stageSongName && multiLayerEngine.activeCombi?.name) {
      stageSongName.textContent = multiLayerEngine.activeCombi.name;
    }
    multiLayerEngine.layers.forEach((l, i) => {
      const fader = this.container.querySelector(
        `.layer-gain-slider[data-layer="${i}"]`,
      );
      const readout = document.getElementById(`fader-val-${i}`);
      const perfReadout = document.getElementById(`perf-fader-val-${i}`);
      if (fader) fader.value = l.gain;
      if (readout) readout.innerText = `${Math.round(l.gain * 100)}%`;
      if (perfReadout) perfReadout.innerText = `${Math.round(l.gain * 100)}%`;

      const fxSelect = this.container.querySelector(
        `.layer-fx-select[data-layer="${i}"]`,
      );
      if (fxSelect && l.fx) fxSelect.value = l.fx;

      const trigger = this.container.querySelector(
        `.timbre-picker-trigger[data-layer="${i}"]`,
      );
      const displayName = getTimbreDisplayName(l.inst, l.name);
      if (trigger) {
        const nameSpan = trigger.querySelector(".timbre-trigger-name");
        const badgeSpan = trigger.querySelector(".timbre-trigger-badge");
        if (nameSpan) nameSpan.textContent = displayName;
        else if (trigger.classList.contains("stage-strip-sound-btn")) {
          trigger.textContent = displayName;
        }
        if (badgeSpan) {
          const isVa = l.inst?.startsWith("va:");
          badgeSpan.className = `timbre-trigger-badge ${isVa ? "badge-va" : "badge-pcm"}`;
          badgeSpan.textContent = isVa ? "VA" : "PCM";
        }
      }

      const isPad = isPadTimbre(l.inst, l.name);
      const padSelect = this.container.querySelector(
        `.strip-pad-quick-select[data-layer="${i}"]`,
      );
      if (padSelect && l.inst) {
        if ([...padSelect.options].some((o) => o.value === l.inst)) {
          padSelect.value = l.inst;
        }
      }
      const perfPadSelect = this.container.querySelector(
        `.perform-pad-select[data-layer="${i}"]`,
      );
      if (perfPadSelect && l.inst) {
        if ([...perfPadSelect.options].some((o) => o.value === l.inst)) {
          perfPadSelect.value = l.inst;
        }
      }
      const perfPadBtn = this.container.querySelector(
        `.perform-pad-btn[data-layer="${i}"]`,
      );
      if (perfPadBtn) perfPadBtn.classList.toggle("active", isPad);
      const padLabel = this.container.querySelector(
        `#layer-strip-${i} .strip-pad-label`,
      );
      if (padLabel) {
        padLabel.classList.toggle("active-pad", isPad);
        padLabel.innerHTML = `<span class="pad-icon" aria-hidden="true">${sgIcon("spark", 11)}</span> ${isPad ? "BACKGROUND PAD ACTIVE" : "PAD / BG SOUND"}`;
      }
      const roleTag = this.container.querySelector(
        `#layer-strip-${i} .strip-role-tag`,
      );
      if (roleTag) {
        roleTag.classList.toggle("pad-tag-active", isPad);
        roleTag.innerHTML = isPad
          ? `${sgIcon("spark", 10)} PAD / BG`
          : i === 0
            ? "PRIMARY"
            : i === 1
              ? "ENSEMBLE"
              : i === 2
                ? "ACCENT"
                : "SUB/BASS";
      }

      const nameEl = this.container.querySelector(
        `.strip-layer-name[data-layer="${i}"]`,
      );
      if (nameEl) {
        nameEl.innerText = displayName;
        nameEl.title = displayName;
      }

      const strip = document.getElementById(`layer-strip-${i}`);
      const perfRow = document.getElementById(`perform-layer-${i}`);
      const hasSolo = multiLayerEngine.layers.some((l) => l.solo);
      [strip, perfRow].forEach((el) => {
        if (!el) return;
        el.classList.toggle("active", !!l.enabled);
        el.classList.toggle("muted", !l.enabled);
        el.classList.toggle("is-soloed", !!l.solo);
        el.classList.toggle("solo-dimmed", hasSolo && !l.solo);
      });

      const powerBtns = this.container.querySelectorAll(
        `.layer-power-btn[data-layer="${i}"]`,
      );
      powerBtns.forEach((btn) => {
        btn.classList.toggle("active", !!l.enabled);
        btn.innerText = l.enabled ? "ON" : "MUTE";
      });

      const soloBtns = this.container.querySelectorAll(
        `.layer-solo-btn[data-layer="${i}"]`,
      );
      soloBtns.forEach((btn) => {
        btn.classList.toggle("active", !!l.solo);
      });

      const octVal = document.getElementById(`oct-val-${i}`);
      const perfOctVal = document.getElementById(`perf-oct-val-${i}`);
      const stageOctVal = document.getElementById(`stage-oct-val-${i}`);
      const oct = l.oct || 0;
      const octText = `${oct >= 0 ? "+" : ""}${oct}`;
      if (octVal) octVal.innerText = octText;
      if (perfOctVal) perfOctVal.innerText = octText;
      if (stageOctVal) stageOctVal.innerText = octText;

      // Sync Aura Stage Console strip
      const stageStrip = document.getElementById(`stage-strip-${i}`);
      if (stageStrip) {
        stageStrip.classList.toggle("active", !!l.enabled);
        stageStrip.classList.toggle("muted", !l.enabled);
        stageStrip.classList.toggle("is-soloed", !!l.solo);
        stageStrip.classList.toggle("solo-dimmed", hasSolo && !l.solo);
      }
      const stageMute = this.container.querySelector(
        `[data-stage-mute="${i}"]`,
      );
      if (stageMute) stageMute.classList.toggle("active", !l.enabled);
      const stageSolo = this.container.querySelector(
        `[data-stage-solo="${i}"]`,
      );
      if (stageSolo) stageSolo.classList.toggle("active", !!l.solo);

      const stageEqBtn = this.container.querySelector(
        `.stage-dsp-eq[data-layer="${i}"]`,
      );
      if (stageEqBtn) stageEqBtn.classList.toggle("active", !!l.eq?.enabled);
      const stageCompBtn = this.container.querySelector(
        `.stage-dsp-comp[data-layer="${i}"]`,
      );
      if (stageCompBtn) stageCompBtn.classList.toggle("active", !!l.comp?.enabled);

      const sendASlider = this.container.querySelector(
        `.stage-send-a[data-layer="${i}"]`,
      );
      if (sendASlider && l.reverbSendA !== undefined) {
        sendASlider.value = l.reverbSendA;
      }
      const sendBSlider = this.container.querySelector(
        `.stage-send-b[data-layer="${i}"]`,
      );
      if (sendBSlider && l.reverbSendB !== undefined) {
        sendBSlider.value = l.reverbSendB;
      }

      const stageDb = document.getElementById(`stage-db-${i}`);
      if (stageDb) stageDb.innerText = gainToDb(l.gain);
      const stageFader = this.container.querySelector(
        `.stage-gain-fader[data-layer="${i}"]`,
      );
      if (stageFader) stageFader.value = l.gain;
      const stageCap = document.getElementById(`stage-cap-${i}`);
      if (stageCap)
        stageCap.style.setProperty("--fader-pct", gainToPct(l.gain));
    });

    const capRevA = document.getElementById("stage-cap-rev-a");
    if (capRevA && multiLayerEngine.macros)
      capRevA.style.setProperty(
        "--fader-pct",
        macroToPct(multiLayerEngine.macros.swell),
      );
    const capRevB = document.getElementById("stage-cap-rev-b");
    if (capRevB && multiLayerEngine.macros)
      capRevB.style.setProperty(
        "--fader-pct",
        macroToPct(multiLayerEngine.macros.shimmer),
      );

    this.updateStageDroneState();
  }

  triggerLayerActivity(layerIdx, vel, gain) {
    const leds = [
      document.getElementById(`sig-led-${layerIdx}`),
      document.getElementById(`sig-led-perf-${layerIdx}`),
    ].filter(Boolean);
    if (leds.length > 0) {
      leds.forEach((led) => led.classList.add("active"));
      clearTimeout(this._ledTimers?.[layerIdx]);
      if (!this._ledTimers) this._ledTimers = {};
      this._ledTimers[layerIdx] = setTimeout(() => {
        leds.forEach((led) => led.classList.remove("active"));
      }, 150);
    }
    const fills = [
      document.getElementById(`meter-fill-${layerIdx}`),
      document.getElementById(`meter-fill-stage-${layerIdx}`),
    ].filter(Boolean);
    if (fills.length > 0) {
      const pct = Math.min(
        100,
        Math.max(
          15,
          Math.round((vel / 127) * Math.min(1.25, gain || 1.0) * 100),
        ),
      );
      fills.forEach((fill) => {
        fill.style.height = `${pct}%`;
      });
      clearTimeout(this._meterTimers?.[layerIdx]);
      if (!this._meterTimers) this._meterTimers = {};
      this._meterTimers[layerIdx] = setTimeout(() => {
        fills.forEach((fill) => {
          fill.style.height = "0%";
        });
      }, 260);
    }
  }

  updateCombiSelectorActive() {
    const presetSelect = this.container.querySelector("#combi-preset-select");
    if (presetSelect && multiLayerEngine.activeCombi?.id) {
      const exists = [...presetSelect.options].some(
        (o) => o.value === multiLayerEngine.activeCombi.id,
      );
      if (exists) presetSelect.value = multiLayerEngine.activeCombi.id;
    }
    this.container.querySelectorAll("[data-combi-search]").forEach((btn) => {
      btn.classList.toggle(
        "active",
        btn.getAttribute("data-combi-search") ===
          multiLayerEngine.activeCombi?.id,
      );
    });
    this.filterProgramGrid();
  }

  /**
   * Shared chip binder: click selects the preset; pointerenter/pointerdown
   * speculatively prefetch+decode it (P1). Used by bindEvents AND
   * filterProgramGrid, because filterProgramGrid rebuilds the chips container
   * and any new chips must carry the prefetch handlers too.
   */
  _bindCombiChip(btn) {
    if (!btn || btn._bound) return;
    btn._bound = true;
    btn.addEventListener("pointerenter", () => {
      multiLayerEngine.preloadCombi(btn.getAttribute("data-combi-search"));
    });
    btn.addEventListener("pointerdown", () => {
      multiLayerEngine.preloadCombi(btn.getAttribute("data-combi-search"));
    });
    btn.addEventListener("click", () => {
      multiLayerEngine.setCombiPreset(btn.getAttribute("data-combi-search"));
      this.combiSearchQuery = "";
      this.updateCombiSelectorActive();
    });
  }

  filterProgramGrid() {
    // Rebuild-free filter: updates the combi preset <select> and the search
    // result chips for the current query. CRITICAL FIX: the original method
    // definition was lost in an earlier refactor — its call sites (the search
    // debounce + updateCombiSelectorActive) threw a TypeError on every search
    // keystroke and preset switch.
    const q = (this.combiSearchQuery || "").toLowerCase();
    const allPresets = Object.values(COMBI_PRESETS);
    const catOrder = [];
    allPresets.forEach((cp) => {
      if (cp.category && !catOrder.includes(cp.category))
        catOrder.push(cp.category);
    });

    // P1: skip the whole rebuild when the filtered set is unchanged — the
    // search debounce can fire on edits that don't change the result list
    // (e.g. a trailing space), and rebuilding 56 <option>s + re-binding for
    // the same set is wasted main-thread work.
    const visibleIds = [];
    catOrder.forEach((cat) => {
      allPresets
        .filter((cp) => cp.category === cat)
        .filter(
          (cp) =>
            !q ||
            cp.name.toLowerCase().includes(q) ||
            cp.category.toLowerCase().includes(q),
        )
        .forEach((cp) => visibleIds.push(cp.id));
    });
    const sig = `${q}::${visibleIds.join(",")}`;
    if (sig === this._lastFilterSig) return;
    this._lastFilterSig = sig;

    const presetSelect = this.container?.querySelector("#combi-preset-select");
    if (presetSelect) {
      presetSelect.innerHTML = catOrder
        .map(
          (cat) => `
          <optgroup label="${esc(cat)}">
            ${allPresets
              .filter((cp) => cp.category === cat)
              .filter(
                (cp) =>
                  !q ||
                  cp.name.toLowerCase().includes(q) ||
                  cp.category.toLowerCase().includes(q),
              )
              .map(
                (cp) =>
                  `<option value="${esc(cp.id)}" ${multiLayerEngine.activeCombi?.id === cp.id ? "selected" : ""}>${esc(cp.name)}</option>`,
              )
              .join("")}
          </optgroup>
        `,
        )
        .join("");
    }

    let results = this.container?.querySelector("#combi-search-results");
    if (!results && q) {
      results = document.createElement("div");
      results.className = "combi-search-results";
      results.id = "combi-search-results";
      const userBar = this.container?.querySelector(".user-presets-bar");
      userBar?.parentNode?.insertBefore(results, userBar);
    }
    if (results) {
      results.innerHTML = !q
        ? ""
        : allPresets
            .filter(
              (cp) =>
                cp.name.toLowerCase().includes(q) ||
                (cp.category && cp.category.toLowerCase().includes(q)),
            )
            .slice(0, 15)
            .map(
              (cp) =>
                `<button class="combi-search-chip ${multiLayerEngine.activeCombi?.id === cp.id ? "active" : ""}" data-combi-search="${esc(cp.id)}">${esc(cp.name)}</button>`,
            )
            .join("");

      results.querySelectorAll("[data-combi-search]").forEach((btn) => {
        this._bindCombiChip(btn);
      });
    }
  }

  _layerHasCustomMix(layer) {
    if (!layer) return false;
    return (
      Math.abs(Number(layer.pan || 0)) >= 0.03 ||
      (layer.minNote ?? 21) > 21 ||
      (layer.maxNote ?? 108) < 108 ||
      (layer.minVel ?? 1) > 1 ||
      (layer.maxVel ?? 127) < 127 ||
      Number(layer.fxSend ?? 1) < 0.99 ||
      Number(layer.eqLowDb ?? 0) !== 0 ||
      Number(layer.eqMidDb ?? 0) !== 0 ||
      Number(layer.eqHighDb ?? 0) !== 0 ||
      layer.sustain === false ||
      layer.expressionEnabled === false ||
      layer.modWheelEnabled === false
    );
  }

  _syncAdvMixDot(layerIdx) {
    const btn = this.container?.querySelector(`.strip-adv-mix-btn[data-adv-layer="${layerIdx}"]`);
    if (btn) {
      btn.classList.toggle("has-custom", this._layerHasCustomMix(multiLayerEngine.layers[layerIdx]));
    }
  }

  openLayerMixModal(layerIdx) {
    if (typeof document === "undefined") return;
    const layer = multiLayerEngine.layers[layerIdx];
    if (!layer) return;
    this._mixModalLayerIdx = layerIdx;
    if (!this._mixModalEl) {
      const overlay = document.createElement("div");
      overlay.id = "sg-layer-mix-overlay";
      overlay.className = "sg-layer-mix-overlay";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Layer Advanced Mix Settings");
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) this.closeLayerMixModal();
      });
      document.body.appendChild(overlay);
      this._mixModalEl = overlay;
    }
    this._renderLayerMixModal();
    this._mixModalEl.classList.add("open");
  }

  closeLayerMixModal() {
    this._mixModalLayerIdx = null;
    if (this._mixModalEl) this._mixModalEl.classList.remove("open");
  }

  _renderLayerMixModal() {
    if (!this._mixModalEl || this._mixModalLayerIdx === null) return;
    const idx = this._mixModalLayerIdx;
    const layer = multiLayerEngine.layers[idx];
    if (!layer) return;

    const fmtPan = (p) =>
      Math.abs(p) < 0.03 ? "C" : p < 0 ? `L${Math.round(Math.abs(p) * 100)}` : `R${Math.round(p * 100)}`;
    const fmtDb = (n) => (n === 0 ? "0dB" : `${n > 0 ? "+" : ""}${Math.round(n)}`);
    const lo = layer.minNote ?? 21;
    const hi = layer.maxNote ?? 108;
    const noteOpts = [21, 36, 48, 55, 57, 59, 60, 64, 72, 84, 96, 108];
    const buildNoteOpts = (sel) => {
      const list = noteOpts.includes(sel) ? noteOpts : [...noteOpts, sel];
      return list
        .sort((a, b) => a - b)
        .map((m) => `<option value="${escapeAttr(m)}" ${m === sel ? "selected" : ""}>${escapeHtml(midiName(m))}</option>`)
        .join("");
    };

    this._mixModalEl.innerHTML = `
      <div class="sg-layer-mix-card">
        <div class="sg-lm-head">
          <div>
            <div class="sg-lm-title">L${idx + 1} · ${escapeHtml(getTimbreDisplayName(layer.inst, layer.name))}</div>
            <div class="sg-lm-sub">Advanced Mix, 3-Band EQ, Routing &amp; Zones</div>
          </div>
          <button type="button" class="sg-ui-close" id="sg-lm-close" aria-label="Close">${sgIcon("close", 15)}</button>
        </div>

        <div class="sg-lm-section">
          <div class="sg-lm-sec-head"><span>SPATIAL &amp; ROUTING</span></div>
          <div class="sg-lm-row">
            <span class="sg-lm-lbl">PAN</span>
            <input type="range" class="sg-lm-slider" id="sg-lm-pan" min="-1" max="1" step="0.05" value="${Number(layer.pan || 0).toFixed(2)}" />
            <span class="sg-lm-val" id="sg-lm-pan-val">${fmtPan(Number(layer.pan || 0))}</span>
            <button type="button" class="sg-ui-btn sg-ui-btn--sm" id="sg-lm-pan-reset">C</button>
          </div>
          <div class="sg-lm-row">
            <span class="sg-lm-lbl">FX SEND</span>
            <input type="range" class="sg-lm-slider" id="sg-lm-send" min="0" max="1" step="0.05" value="${Number(layer.fxSend ?? 1).toFixed(2)}" />
            <span class="sg-lm-val" id="sg-lm-send-val">${Math.round(Number(layer.fxSend ?? 1) * 100)}%</span>
            <button type="button" class="sg-ui-btn sg-ui-btn--sm" id="sg-lm-send-reset">100%</button>
          </div>
          <div class="sg-lm-expr-row" role="group" aria-label="Layer Pedal and Modulation Routing">
            <button type="button" class="strip-expr-btn ${layer.sustain !== false ? "active" : ""}" data-lm-expr="sustain" aria-pressed="${layer.sustain !== false ? "true" : "false"}">SUSTAIN (CC64)</button>
            <button type="button" class="strip-expr-btn ${layer.expressionEnabled !== false ? "active" : ""}" data-lm-expr="expression" aria-pressed="${layer.expressionEnabled !== false ? "true" : "false"}">EXPRESSION (CC11)</button>
            <button type="button" class="strip-expr-btn ${layer.modWheelEnabled !== false ? "active" : ""}" data-lm-expr="modwheel" aria-pressed="${layer.modWheelEnabled !== false ? "true" : "false"}">MOD WHEEL (CC1)</button>
          </div>
        </div>

        <div class="sg-lm-section">
          <div class="sg-lm-sec-head">
            <span>3-BAND NATIVE EQ</span>
            <button type="button" class="sg-ui-btn sg-ui-btn--sm" id="sg-lm-eq-flat">FLAT</button>
          </div>
          ${[
            ["low", "LOW 200 Hz", layer.eqLowDb ?? 0],
            ["mid", "MID 1.5 kHz", layer.eqMidDb ?? 0],
            ["high", "HIGH 6 kHz", layer.eqHighDb ?? 0],
          ]
            .map(([band, lbl, val]) => {
              const n = Number(val) || 0;
              return `<div class="sg-lm-row">
                <span class="sg-lm-lbl">${lbl}</span>
                <input type="range" class="sg-lm-slider" data-lm-eq="${band}" min="-12" max="12" step="1" value="${n}" />
                <span class="sg-lm-val" id="sg-lm-eq-${band}-val">${fmtDb(n)}</span>
              </div>`;
            })
            .join("")}
        </div>

        <div class="sg-lm-section">
          <div class="sg-lm-sec-head"><span>KEY &amp; VELOCITY ZONES</span></div>
          <div class="sg-lm-row">
            <span class="sg-lm-lbl">KEY ZONE</span>
            <select class="sg-ui-input sg-lm-select" id="sg-lm-key-lo">${buildNoteOpts(lo)}</select>
            <span class="strip-zone-sep">to</span>
            <select class="sg-ui-input sg-lm-select" id="sg-lm-key-hi">${buildNoteOpts(hi)}</select>
          </div>
          <div class="sg-lm-row">
            <span class="sg-lm-lbl">VEL RANGE</span>
            <input type="number" class="sg-ui-input sg-lm-num" id="sg-lm-vel-lo" min="1" max="127" value="${layer.minVel ?? 1}" />
            <span class="strip-zone-sep">to</span>
            <input type="number" class="sg-ui-input sg-lm-num" id="sg-lm-vel-hi" min="1" max="127" value="${layer.maxVel ?? 127}" />
          </div>
        </div>
      </div>
    `;

    this._mixModalEl.querySelector("#sg-lm-close")?.addEventListener("click", () => this.closeLayerMixModal());

    const panEl = this._mixModalEl.querySelector("#sg-lm-pan");
    const panOut = this._mixModalEl.querySelector("#sg-lm-pan-val");
    panEl?.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value) || 0;
      multiLayerEngine.setLayerPan(idx, v);
      if (panOut) panOut.textContent = fmtPan(v);
      this._syncAdvMixDot(idx);
    });
    this._mixModalEl.querySelector("#sg-lm-pan-reset")?.addEventListener("click", () => {
      if (panEl) panEl.value = "0";
      multiLayerEngine.setLayerPan(idx, 0);
      if (panOut) panOut.textContent = "C";
      this._syncAdvMixDot(idx);
    });

    const sendEl = this._mixModalEl.querySelector("#sg-lm-send");
    const sendOut = this._mixModalEl.querySelector("#sg-lm-send-val");
    sendEl?.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      multiLayerEngine.setLayerFxSend(idx, v);
      if (sendOut) sendOut.textContent = `${Math.round((Number.isFinite(v) ? v : 1) * 100)}%`;
      this._syncAdvMixDot(idx);
    });
    this._mixModalEl.querySelector("#sg-lm-send-reset")?.addEventListener("click", () => {
      if (sendEl) sendEl.value = "1.00";
      multiLayerEngine.setLayerFxSend(idx, 1.0);
      if (sendOut) sendOut.textContent = "100%";
      this._syncAdvMixDot(idx);
    });

    this._mixModalEl.querySelectorAll("[data-lm-expr]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.getAttribute("data-lm-expr");
        const next = !btn.classList.contains("active");
        btn.classList.toggle("active", next);
        btn.setAttribute("aria-pressed", next ? "true" : "false");
        if (kind === "sustain") multiLayerEngine.setLayerSustain(idx, next);
        else if (kind === "expression") multiLayerEngine.setLayerExpression(idx, next);
        else if (kind === "modwheel") multiLayerEngine.setLayerModWheel(idx, next);
        this._syncAdvMixDot(idx);
      });
    });

    this._mixModalEl.querySelectorAll("[data-lm-eq]").forEach((sl) => {
      sl.addEventListener("input", (e) => {
        const band = sl.getAttribute("data-lm-eq");
        const v = parseFloat(e.target.value) || 0;
        multiLayerEngine.setLayerEqBand(idx, band, v);
        const out = this._mixModalEl?.querySelector(`#sg-lm-eq-${band}-val`);
        if (out) out.textContent = fmtDb(v);
        this._syncAdvMixDot(idx);
      });
    });
    this._mixModalEl.querySelector("#sg-lm-eq-flat")?.addEventListener("click", () => {
      for (const band of ["low", "mid", "high"]) {
        multiLayerEngine.setLayerEqBand(idx, band, 0);
        const sl = this._mixModalEl?.querySelector(`[data-lm-eq="${band}"]`);
        const out = this._mixModalEl?.querySelector(`#sg-lm-eq-${band}-val`);
        if (sl) sl.value = "0";
        if (out) out.textContent = "0dB";
      }
      this._syncAdvMixDot(idx);
    });

    const syncKey = () => {
      const klo = parseInt(this._mixModalEl?.querySelector("#sg-lm-key-lo")?.value || "21", 10);
      const khi = parseInt(this._mixModalEl?.querySelector("#sg-lm-key-hi")?.value || "108", 10);
      multiLayerEngine.setLayerKeyRange(idx, klo, khi);
      this._syncAdvMixDot(idx);
    };
    this._mixModalEl.querySelector("#sg-lm-key-lo")?.addEventListener("change", syncKey);
    this._mixModalEl.querySelector("#sg-lm-key-hi")?.addEventListener("change", syncKey);

    const syncVel = () => {
      const vlo = parseInt(this._mixModalEl?.querySelector("#sg-lm-vel-lo")?.value || "1", 10);
      const vhi = parseInt(this._mixModalEl?.querySelector("#sg-lm-vel-hi")?.value || "127", 10);
      multiLayerEngine.setLayerVelRange(idx, vlo, vhi);
      this._syncAdvMixDot(idx);
    };
    this._mixModalEl.querySelector("#sg-lm-vel-lo")?.addEventListener("change", syncVel);
    this._mixModalEl.querySelector("#sg-lm-vel-hi")?.addEventListener("change", syncVel);
  }
}

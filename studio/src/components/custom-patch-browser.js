import { patchStorage } from "../storage/patch-storage-manager.js";
import { licenseManager } from "../security/license-manager.js";
import { tonicDroneEngine, DRONE_SOUND_PROFILES } from "../audio/tonic-drone-engine.js";
import { CustomModal } from "./custom-modal.js";
import { multiLayerEngine, getTimbreDisplayName } from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { captureFxSnapshot, applyCustomPatchFx } from "../audio/fx-rack-snapshot.js";
import { syncActivePatchFxMemory } from "../storage/fx-patch-memory-runtime.js";
import { sgIcon } from "../utils/icons.js";
import { isStageLocked } from "../utils/stage-lock.js";
import { getComponent } from "./component-registry.js";

const DEFAULT_PATCH_COLORS = ["#38bdf8", "#f59e0b", "#10b981", "#c084fc", "#ec4899", "#f97316"];

export class CustomPatchBrowserUI {
  constructor(containerId, appCore) {
    this.container = document.getElementById(containerId);
    this.appCore = appCore || { multiLayerEngine, get fxRack() { return audioCore.fxRack; } };
    this.patches = [];
    this.activePatchId = localStorage.getItem("soundgig_active_patch_id") || null;
    this.keySync = localStorage.getItem("soundgig_drone_key_sync") !== "false";

    this._onScenesChanged = () => this._syncScenesToActivePatch();
    window.addEventListener("soundgig-scenes-changed", this._onScenesChanged);

    this._layerChangeListener = () => {
      const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
      if (this.activePatchId && (!mle.activeCombi || mle.activeCombi.id !== this.activePatchId)) {
        this.activePatchId = null;
        try {
          localStorage.removeItem("soundgig_active_patch_id");
        } catch (e) {}
        this.renderPatchList();
      }
    };
    (this.appCore?.multiLayerEngine || multiLayerEngine).addLayerChangeListener?.(this._layerChangeListener);

    this.render();
    this.loadPatches();
  }

  render() {
    if (!this.container) return;

    const access = licenseManager.getAccessStatus();
    
    // License check
    if (access.isExpired) {
      this.container.innerHTML = `
        <div class="patch-browser-locked">
          <div class="locked-icon" aria-hidden="true">${sgIcon("lock", 24)}</div>
          <h3>SETLIST & CUSTOM PATCHES</h3>
          <p>Save custom layer mixes, FX, macros, and organize worship setlists.</p>
          <button type="button" class="upgrade-btn">
            UNLOCK PRO
          </button>
        </div>
      `;
      // Inline onclick is blocked by our own CSP (script-src 'self'), and the
      // old `#license-modal-trigger` target never existed. Route through the
      // standard license modal event instead.
      this.container.querySelector(".upgrade-btn")?.addEventListener("click", () => {
        licenseManager.requirePro("Setlist & Custom Patches");
      });
      return;
    }

    this.container.innerHTML = `
      <div class="patch-browser-ui">
        <div class="browser-header">
          <h3>SETLIST</h3>
          <div class="browser-header-tools">
            <button type="button" id="patch-prev-btn" class="patch-nav-btn" aria-label="Previous patch" title="Previous Patch (Up)">${sgIcon("chevronLeft", 12)}</button>
            <button type="button" id="patch-next-btn" class="patch-nav-btn" aria-label="Next patch" title="Next Patch (Down)">${sgIcon("chevronRight", 12)}</button>
            <button id="save-patch-btn" class="save-btn" title="Save Current Mix as Patch">+ SAVE</button>
          </div>
        </div>

        <div class="browser-search">
          <input type="text" id="patch-search-input" placeholder="Search setlist..." />
        </div>

        <div class="patch-list" id="patch-list-container">
          <!-- Patches injected here -->
        </div>

        <!-- Ambient Tonic Pad (Compact 12-key strip with crossfade & auto-sync) -->
        <div class="drone-player-ui">
          <div class="drone-header">
            <h4>TONIC PAD</h4>
            <div class="drone-header-tools">
              <button id="drone-sync-btn" class="drone-sync-btn ${this.keySync ? 'active' : ''}" title="Auto-switch drone key when loading patch">
                ${this.keySync ? 'SYNC ON' : 'SYNC OFF'}
              </button>
              <button type="button" id="drone-stop-btn" class="drone-stop-btn" aria-label="Fade Out Drone" title="Fade Out Drone">FADE</button>
            </div>
          </div>
          <div class="drone-profile-bar">
            <span class="drone-profile-label">PAD SOUND</span>
            <select id="drone-profile-select" class="drone-profile-select" title="Select Pad Sound Texture">
              ${Object.values(DRONE_SOUND_PROFILES).map(p => `
                <option value="${p.id}" ${tonicDroneEngine.currentProfile === p.id ? 'selected' : ''}>${p.name}</option>
              `).join('')}
            </select>
          </div>
          <div class="drone-keys">
            ${["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"].map(k => `
              <button class="drone-key ${tonicDroneEngine.activeKey === k ? 'active' : ''}" data-note="${k}">${k}</button>
            `).join("")}
          </div>
          <div class="drone-vol-control">
            <span class="vol-icon">PAD</span>
            <input type="range" id="drone-vol-slider" min="0" max="1" step="0.01" value="${tonicDroneEngine.volume}" title="Tonic Pad Volume" />
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  bindEvents() {
    const saveBtn = this.container.querySelector("#save-patch-btn");
    const searchInput = this.container.querySelector("#patch-search-input");
    const prevBtn = this.container.querySelector("#patch-prev-btn");
    const nextBtn = this.container.querySelector("#patch-next-btn");
    const syncBtn = this.container.querySelector("#drone-sync-btn");

    if (saveBtn) {
      saveBtn.addEventListener("click", () => this.handleSavePatch());
    }

    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        this.renderPatchList(e.target.value.toLowerCase());
      });
    }

    if (prevBtn) {
      prevBtn.addEventListener("click", () => this.stepPatch(-1));
    }

    if (nextBtn) {
      nextBtn.addEventListener("click", () => this.stepPatch(1));
    }

    if (syncBtn) {
      syncBtn.addEventListener("click", () => {
        this.keySync = !this.keySync;
        localStorage.setItem("soundgig_drone_key_sync", String(this.keySync));
        syncBtn.classList.toggle("active", this.keySync);
        syncBtn.textContent = this.keySync ? "SYNC ON" : "SYNC OFF";
      });
    }

    // Drone Bindings
    const droneKeys = this.container.querySelectorAll(".drone-key");
    droneKeys.forEach(btn => {
      btn.addEventListener("click", (e) => {
        const note = e.target.getAttribute("data-note");
        tonicDroneEngine.playDrone(note);
        this.updateDroneActiveKeys();
      });
    });

    const stopBtn = this.container.querySelector("#drone-stop-btn");
    if (stopBtn) {
      stopBtn.addEventListener("click", () => {
        tonicDroneEngine.stopDrone({ fadeSec: 1.8 });
        this.updateDroneActiveKeys();
      });
    }

    const profileSelect = this.container.querySelector("#drone-profile-select");
    if (profileSelect) {
      profileSelect.addEventListener("change", (e) => {
        tonicDroneEngine.setProfile(e.target.value, { crossfade: true });
      });
    }

    const volSlider = this.container.querySelector("#drone-vol-slider");
    if (volSlider) {
      volSlider.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value);
        tonicDroneEngine.setVolume(val);
        const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
        if (mle.macros) mle.macros.pad = val;
        const padMacro = document.querySelector('.macro-slider[data-macro="pad"]');
        if (padMacro) padMacro.value = String(val);
        const padVal = document.getElementById("macro-val-pad");
        if (padVal) padVal.textContent = `${Math.round(val * 100)}%`;
      });
    }
  }

  updateDroneActiveKeys() {
    const droneKeys = this.container.querySelectorAll(".drone-key");
    droneKeys.forEach(b => {
      const note = b.getAttribute("data-note");
      b.classList.toggle("active", tonicDroneEngine.activeKey === note);
    });
  }

  async loadPatches() {
    try {
      this.patches = await patchStorage.getAllPatches();
      this.renderPatchList();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("sg-user-patches-changed"));
      }
      const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
      if (this.activePatchId && !mle.isDualLayerActive) {
        const activePatch = this.patches.find((p) => p.id === this.activePatchId);
        if (activePatch) {
          if (!mle.activeCombi || mle.activeCombi.id !== activePatch.id) {
            this.handleLoadPatch(activePatch);
          }
        }
      }
    } catch (e) {
      console.error("[CustomPatchBrowser] Failed to load patches", e);
    }
  }

  stepPatch(delta) {
    if (!this.patches.length) return;
    const curIdx = this.patches.findIndex(p => p.id === this.activePatchId);
    let nextIdx = curIdx + delta;
    if (nextIdx < 0) nextIdx = this.patches.length - 1;
    if (nextIdx >= this.patches.length) nextIdx = 0;
    const target = this.patches[nextIdx];
    if (target) this.handleLoadPatch(target);
  }

  renderPatchList(filter = "") {
    if (!this.container) return;
    const listContainer = this.container.querySelector("#patch-list-container");
    if (!listContainer) return;

    listContainer.innerHTML = "";

    const filtered = this.patches.filter(p => p.name.toLowerCase().includes(filter));

    if (filtered.length === 0) {
      listContainer.innerHTML = `<div class="empty-state">No saved patches. Click + SAVE to add one.</div>`;
      return;
    }

    filtered.forEach((patch, idx) => {
      const el = document.createElement("div");
      el.className = `patch-item ${this.activePatchId === patch.id ? 'active' : ''}`;
      el.setAttribute("data-id", patch.id);

      // Color tag bar
      const colorBar = document.createElement("div");
      colorBar.className = "patch-color-bar";
      colorBar.style.backgroundColor = patch.data?.color || DEFAULT_PATCH_COLORS[idx % DEFAULT_PATCH_COLORS.length];
      el.appendChild(colorBar);
      
      // Patch Title
      const titleEl = document.createElement("div");
      titleEl.className = "patch-title";
      titleEl.textContent = patch.name;
      el.appendChild(titleEl);

      // Optional Key badge
      if (patch.data?.key) {
        const keyBadge = document.createElement("span");
        keyBadge.className = "patch-key-badge";
        keyBadge.textContent = patch.data.key;
        el.appendChild(keyBadge);
      }

      // Actions Group (Rename, Update/Overwrite with current mix, Delete)
      const actionsGroup = document.createElement("div");
      actionsGroup.className = "patch-actions-group";

      // Rename Button
      const renameBtn = document.createElement("button");
      renameBtn.className = "patch-action-btn patch-rename-btn";
      renameBtn.innerHTML = sgIcon("edit", 12);
      renameBtn.title = "Rename Patch";
      renameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.handleRenamePatch(patch);
      });
      actionsGroup.appendChild(renameBtn);

      // Overwrite/Update with current live mix button
      const updateBtn = document.createElement("button");
      updateBtn.className = "patch-action-btn patch-update-btn";
      updateBtn.innerHTML = sgIcon("save", 12);
      updateBtn.title = "Overwrite Patch with Current Live Mix & FX";
      updateBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.handleUpdatePatch(patch);
      });
      actionsGroup.appendChild(updateBtn);

      // Delete Button
      const delBtn = document.createElement("button");
      delBtn.className = "patch-action-btn patch-del-btn";
      delBtn.innerHTML = "✕";
      delBtn.title = "Delete Patch";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.handleDeletePatch(patch.id);
      });
      actionsGroup.appendChild(delBtn);

      el.appendChild(actionsGroup);

      // Load patch on click
      el.addEventListener("click", () => this.handleLoadPatch(patch));

      listContainer.appendChild(el);
    });
  }

  _captureCurrentState(detectedKey = "") {
    const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
    const fxRack = this.appCore?.fxRack || audioCore.fxRack;

    const layersCopy = JSON.parse(JSON.stringify(mle.layers || [])).map((l) => ({
      ...l,
      name: getTimbreDisplayName(l.inst, l.name),
    }));

    const fxSnapshot = captureFxSnapshot(fxRack);
    const eqEnabled = fxRack?.masterEq?.enabled !== false;
    const fxState = {
      reverb: fxRack?.reverb?.enabled ? (fxRack.reverb.mix || 0) : 0,
      delay: fxRack?.delay?.enabled ? (fxRack.delay.mix || 0) : 0,
      chorus: fxRack?.chorus?.enabled ? (fxRack.chorus.mix || 0) : 0,
      phaser: fxRack?.phaser?.enabled ? (fxRack.phaser.mix || 0) : 0,
      tube: fxRack?.tube?.enabled ? (fxRack.tube.mix || 0) : 0,
      eq: eqEnabled
        ? {
            low: fxRack?.masterEq?.lowDb ?? fxRack?.masterEq?.lowShelf?.gain?.value ?? fxRack?.masterEq?.lowGain?.value ?? 0,
            mid: fxRack?.masterEq?.midDb ?? fxRack?.masterEq?.midPeak?.gain?.value ?? fxRack?.masterEq?.midGain?.value ?? 0,
            high: fxRack?.masterEq?.highDb ?? fxRack?.masterEq?.highShelf?.gain?.value ?? fxRack?.masterEq?.highGain?.value ?? 0,
          }
        : { low: 0, mid: 0, high: 0 },
    };

    return {
      layers: layersCopy,
      fx: fxState,
      fxSnapshot,
      fxSchemaVersion: 2,
      key: detectedKey,
      color: DEFAULT_PATCH_COLORS[Math.floor(Math.random() * DEFAULT_PATCH_COLORS.length)],
      macros: mle.macros ? { ...mle.macros } : { swell: 0, shimmer: 0, tone: 0.5, pad: tonicDroneEngine.volume },
      snapshots: mle.snapshots ? JSON.parse(JSON.stringify(mle.snapshots)) : null,
      activeSnapshotIndex: mle.activeSnapshotIndex ?? null,
      padProfile: tonicDroneEngine.currentProfile,
      timestamp: Date.now()
    };
  }

  _parsePatchNameAndKey(rawInput) {
    let patchName = rawInput.trim();
    let detectedKey = "";

    const keyMatch = patchName.match(/\[([A-G][b#]?)\]/i) || patchName.match(/\/\s*([A-G][b#]?)$/i);
    if (keyMatch) {
      detectedKey = keyMatch[1].toUpperCase();
      if (detectedKey.length === 2 && detectedKey[1] === 'B') {
        detectedKey = detectedKey[0] + 'b';
      }
      patchName = patchName.replace(keyMatch[0], "").trim();
    } else if (tonicDroneEngine.activeKey) {
      detectedKey = tonicDroneEngine.activeKey;
    }

    return { patchName, detectedKey };
  }

  async handleSavePatch() {
    if (isStageLocked()) {
      audioCore._diagToast?.("Stage Lock active — unlock to modify saved patches");
      return;
    }
    if (!licenseManager.hasProAccess("Setlist & Custom Patches")) {
      licenseManager.requirePro("Setlist & Custom Patches");
      return;
    }
    const rawInput = await CustomModal.prompt(
      "Save Custom Patch",
      "Enter patch name (optionally add [Key], e.g. 'Sunday Praise [G]'):",
      "Patch Name [Key]"
    );
    if (!rawInput) return;

    const { patchName, detectedKey } = this._parsePatchNameAndKey(rawInput);
    const state = this._captureCurrentState(detectedKey);

    try {
      const saved = await patchStorage.savePatch(patchName, state);
      this.activePatchId = saved.id;
      try {
        localStorage.setItem("soundgig_active_patch_id", saved.id);
      } catch (_e) {}
      const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
      mle.isCombiMode = true;
      mle.activeCombi = { id: saved.id, name: saved.name };
      const triton = getComponent("tritonConsole");
      if (triton) triton.activeProg = null;
      mle.notifyLayerChange?.();
      getComponent("gigHud")?.syncSoundDisplay?.();
      triton?.syncLcdFromRigSelection?.();
      try {
        syncActivePatchFxMemory({ autoRecall: false });
      } catch (_e) {}
      await this.loadPatches();
    } catch (e) {
      CustomModal.alert("Error", "Failed to save patch: " + e.message);
    }
  }

  async handleRenamePatch(patch) {
    if (isStageLocked()) {
      audioCore._diagToast?.("Stage Lock active — unlock to modify saved patches");
      return;
    }
    if (!patch) return;
    const currentDisplayName = patch.data?.key ? `${patch.name} [${patch.data.key}]` : patch.name;
    const rawInput = await CustomModal.prompt(
      "Rename Patch",
      "Enter new patch name (optionally include [Key]):",
      "Patch Name [Key]",
      currentDisplayName
    );
    if (!rawInput) return;

    const { patchName, detectedKey } = this._parsePatchNameAndKey(rawInput);
    const updatedData = {
      ...(patch.data || {}),
      key: detectedKey || patch.data?.key || ""
    };

    try {
      await patchStorage.updatePatch(patch.id, patchName, updatedData);
      await this.loadPatches();
    } catch (e) {
      CustomModal.alert("Error", "Failed to rename patch: " + e.message);
    }
  }

  async handleUpdatePatch(patch) {
    if (isStageLocked()) {
      audioCore._diagToast?.("Stage Lock active — unlock to modify saved patches");
      return;
    }
    if (!patch) return;
    const confirmed = await CustomModal.confirm(
      "Overwrite Patch",
      `Overwrite "${patch.name}" with the current live layers, FX rack, macros, and scenes?`
    );
    if (!confirmed) return;

    const state = this._captureCurrentState(patch.data?.key || "");
    // Preserve existing color tag
    if (patch.data?.color) state.color = patch.data.color;

    try {
      await patchStorage.updatePatch(patch.id, patch.name, state);
      this.activePatchId = patch.id;
      try {
        const memKey = `combi:${patch.id}`;
        const sharedMem = audioCore._sharedFxPatchMemory;
        if (state.fxSnapshot && sharedMem?.store?.hasSavedOrWorking?.(memKey)) {
          sharedMem.store.setWorkingState(
            memKey,
            patch.name,
            { workingSnapshot: state.fxSnapshot, selectedEntryId: null },
            Date.now()
          );
        }
      } catch (_e) {}
      await this.loadPatches();
      audioCore._diagToast?.(`Updated "${patch.name}" with current mix`);
    } catch (e) {
      CustomModal.alert("Error", "Failed to update patch: " + e.message);
    }
  }

  _syncScenesToActivePatch() {
    if (!this.activePatchId) return;
    const patch = this.patches.find((p) => p.id === this.activePatchId);
    if (!patch) return;
    clearTimeout(this._sceneSaveDebounce);
    this._sceneSaveDebounce = setTimeout(async () => {
      const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
      if (!patch.data) patch.data = {};
      patch.data.snapshots = mle.snapshots ? JSON.parse(JSON.stringify(mle.snapshots)) : null;
      patch.data.activeSnapshotIndex = mle.activeSnapshotIndex ?? null;
      if (mle.macros) {
        patch.data.macros = { ...mle.macros };
      }
      try {
        await patchStorage.updatePatch(patch.id, patch.name, patch.data);
      } catch (e) {
        console.warn("[CustomPatchBrowser] Failed auto-saving scenes to patch:", e);
      }
    }, 250);
  }

  async handleDeletePatch(id) {
    if (isStageLocked()) {
      audioCore._diagToast?.("Stage Lock active — unlock to modify saved patches");
      return;
    }
    const confirmed = await CustomModal.confirm("Delete Patch", "Are you sure you want to delete this patch?");
    if (!confirmed) return;
    try {
      if (this.activePatchId === id) {
        this.activePatchId = null;
        try {
          localStorage.removeItem("soundgig_active_patch_id");
        } catch (e) {}
      }
      await patchStorage.deletePatch(id);
      await this.loadPatches();
    } catch (e) {
      CustomModal.alert("Error", "Failed to delete patch.");
    }
  }

  handleLoadPatch(patch) {
    if (!patch || !patch.data) return;
    this.activePatchId = patch.id;
    try {
      localStorage.setItem("soundgig_active_patch_id", patch.id);
    } catch (e) {}
    this.renderPatchList();
    
    const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
    const fxRack = this.appCore?.fxRack || audioCore.fxRack;

    // Inject layers back into multiLayerEngine with resolved names (seamlessly)
    if (patch.data.layers) {
      mle.layers = JSON.parse(JSON.stringify(patch.data.layers)).map((l) => ({
        ...l,
        name: getTimbreDisplayName(l.inst, l.name),
      }));
      while (mle.layers.length < 4) {
        const idx = mle.layers.length;
        mle.layers.push({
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
      mle.isCombiMode = true;
      mle.isDualLayerActive = false;
      mle.isSplitMode = false;
      mle.isTritonVaMode = false;
      mle.activeTritonVaProg = null;
      const triton = getComponent("tritonConsole");
      if (triton) triton.activeProg = null;
      mle.isSynthMode = false;
      mle.activeCombi = {
        id: patch.id || "custom",
        name: patch.name || "Custom Mix",
      };
      if (typeof mle._resolveLayerVaProgs === "function") {
        mle._resolveLayerVaProgs(mle.layers);
      }
      if (mle.pcmEngine) {
        mle.layers.forEach((layer) => {
          if (layer.inst && !layer.inst.startsWith("va:")) {
            const key = mle.resolveBankKey(layer.inst);
            mle.pcmEngine.preloadInstrument(key).catch(() => {});
          }
        });
      }
      mle.syncLayerFx();
      mle.syncPinnedInstruments();
      mle.notifyLayerChange();
      mle.notifySplitChange?.();
      getComponent("gigHud")?.syncSoundDisplay?.();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
    }
    
    // Restore FX State
    if (fxRack) {
      if (typeof fxRack.beginProgramFxUpdate === "function") {
        fxRack.beginProgramFxUpdate();
      }
      try {
        applyCustomPatchFx(fxRack, patch.data);
      } finally {
        if (typeof fxRack.endProgramFxUpdate === "function") {
          fxRack.endProgramFxUpdate();
        } else if (typeof fxRack.onPresetChangeCallback === "function") {
          fxRack.onPresetChangeCallback();
        }
      }
    }

    try {
      getComponent("fxRackUI")?.syncWithRack?.({ forceRecall: true });
    } catch (_e) {}

    // Restore Macros & Snapshots if available
    if (patch.data.macros && mle.setMacros) {
      mle.setMacros(patch.data.macros);
    }
    if (mle.setSnapshots) {
      const snaps = patch.data.snapshots || [null, null, null, null, null, null, null, null];
      mle.setSnapshots(snaps, patch.data.activeSnapshotIndex ?? null);
    }

    // Auto-sync Tonic Drone key if enabled
    if (this.keySync && patch.data.key) {
      tonicDroneEngine.playDrone(patch.data.key, { crossfadeSec: 1.5 });
      this.updateDroneActiveKeys();
    }

    // Restore Tonic Pad sound profile if saved
    if (patch.data.padProfile && tonicDroneEngine.currentProfile !== patch.data.padProfile) {
      tonicDroneEngine.setProfile(patch.data.padProfile, { crossfade: true });
      const profSelect = this.container.querySelector("#drone-profile-select");
      if (profSelect) profSelect.value = patch.data.padProfile;
    }
  }

  destroy() {
    if (this._onScenesChanged) {
      window.removeEventListener("soundgig-scenes-changed", this._onScenesChanged);
    }
    if (this._layerChangeListener) {
      const mle = this.appCore?.multiLayerEngine || multiLayerEngine;
      mle.removeLayerChangeListener?.(this._layerChangeListener);
    }
    clearTimeout(this._sceneSaveDebounce);
    if (this.container) {
      this.container.innerHTML = "";
    }
    this.patches = [];
  }
}

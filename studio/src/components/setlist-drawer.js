/**
 * SoundGig Studio — Live Setlist & Song Notes Drawer
 *
 * Musician-first stage companion opened from the Stage Tools drawer:
 * - Now Playing + Up Next stage transport banner with giant PREV / NEXT controls
 * - Inline song metadata editing (Title, Key, BPM, Rig Bank/Slot, Transpose, "Use Current Rig")
 * - Touch + mouse drag-and-drop reordering + safe two-tap delete confirmation
 * - Stage-readable Chord & Cue Chart viewer (section pills, Cue highlights, A-/A+ font sizing)
 *   plus Edit mode with quick-insert section chips ([Intro], [Verse], [Chorus], [Bridge], [Outro])
 */

import {
  formatSetlistNotesHtml,
  setlistStore,
  transposeChartText,
  buildSetlistTimeline,
} from "../storage/setlist-store.js";
import { mediaPlayer } from "../audio/media-player-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import {
  applyFxSnapshot,
  captureFxSnapshot,
} from "../audio/fx-rack-snapshot.js";
import { cancelPendingLiveFxEdit } from "../storage/fx-patch-memory-runtime.js";
import {
  extractChartMetadata,
  generateChordChart,
  getKeyChordChips,
  hasConfiguredAiKey,
} from "../utils/ai-chord-chart.js";
import { splitPresetStore } from "../storage/split-preset-store.js";
import { patchStorage } from "../storage/patch-storage-manager.js";
import { resolveMissingSetlistAssets } from "../utils/patch-asset-resolver.js";
import { registrationManager } from "./registration-manager.js";
import { getComponent } from "./component-registry.js";
import { CustomModal } from "./custom-modal.js";
import { downloadBlob } from "../utils/download-blob.js";
import { sgIcon } from "../utils/icons.js";
import { escapeAttr, escapeHtml } from "../utils/escape-html.js";
import { licenseManager } from "../security/license-manager.js";
import { createSetlistUiStore } from "../state/ui-store.js";
import { isStageLocked } from "../utils/stage-lock.js";
import { saveAutoGigBackupBeforeRiskyChange } from "../storage/auto-gig-backup.js";
import { isTouchGestureEnabled } from "../utils/touch-gesture-settings.js";
import { recordSessionEvent } from "../storage/session-timeline.js";
import {
  animateDirectionalSlide,
  animateDragLift,
  animateDrawerIn,
  animateDrawerOut,
  animateGridRipple,
  animateLcdSwap,
  syncSlidingTabIndicator,
} from "../utils/motion.js";

const FONT_SIZE_KEY = "soundgig_setlist_font_px";
const SIDE_WIDTH_KEY = "soundgig_setlist_side_width";
const SECTION_CHIPS = ["[Intro]", "[Verse]", "[Chorus]", "[Bridge]", "[Outro]", "Cue: "];
const SONG_FX_PRESETS = [
  { id: "", label: "— Patch Default —" },
  { id: "grand", label: "Studio Concert Grand" },
  { id: "whitney_ballad", label: "Ballad Cathedral" },
  { id: "worship_shimmer", label: "Worship Shimmer" },
  { id: "dx7_ep1", label: "DX7 Electric Piano" },
  { id: "rnb_ep", label: "R&B Neo-Soul EP" },
  { id: "m1_organ", label: "M1 Organ" },
  { id: "warm_strings", label: "Warm Strings" },
  { id: "juno_synth_pad", label: "Juno Synth Pad" },
  { id: "reggae_dub", label: "Reggae Dub Echo" },
  { id: "funk_auto_wah", label: "Funk Auto-Wah" },
  { id: "talkbox_vocal", label: "Talkbox Vocal" },
  { id: "lofi_vinyl_tape", label: "Lo-Fi Vinyl Tape" },
  { id: "rock_lead", label: "Rock Lead" },
];

export { formatSetlistNotesHtml };

/**
 * Builds a clean, self-contained, high-contrast black-on-white printable gig sheet HTML document.
 * @param {Array<import("../storage/setlist-store.js").SetlistSong>} songs
 * @returns {string}
 */
export function buildPrintableGigSheetHtml(songs) {
  const list = Array.isArray(songs) ? songs : [];
  const rows = list
    .map((s, idx) => {
      const metaParts = [
        s.key ? `Key: ${escapeHtml(s.key)}` : "",
        s.bpm ? `${escapeHtml(String(s.bpm))} BPM` : "",
        s.patchId
          ? `Patch: ${escapeHtml(s.patchName || s.patchId)}`
          : `Rig: ${escapeHtml(s.bank || "A")}${escapeHtml(String(s.slot || 1))}`,
        s.transpose ? `TR ${s.transpose > 0 ? `+${s.transpose}` : s.transpose}` : "",
      ].filter(Boolean);
      return `<section class="song">
        <h2><span class="num">${String(idx + 1).padStart(2, "0")}</span> ${escapeHtml(s.title || "Untitled Song")}</h2>
        <div class="meta">${metaParts.join(" · ")}</div>
        <pre class="chart">${escapeHtml(s.notes || "(No chart notes)")}</pre>
      </section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>SoundGig Live Setlist Gig Sheet</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;color:#111;background:#fff;margin:20px;line-height:1.45}
  h1{font-size:20px;margin:0 0 12px;border-bottom:2px solid #111;padding-bottom:6px}
  .song{margin:0 0 18px;padding-bottom:12px;border-bottom:1px solid #ccc;page-break-inside:avoid}
  h2{font-size:16px;margin:0 0 4px}
  .num{font-family:ui-monospace,monospace;color:#555;margin-right:6px}
  .meta{font-size:12px;color:#444;margin-bottom:8px;font-weight:600}
  .chart{font-family:ui-monospace,Consolas,monospace;font-size:12.5px;white-space:pre-wrap;margin:0;background:#f8f8f8;padding:10px;border-radius:4px;border:1px solid #e2e2e2}
  @media print{body{margin:10mm}.chart{background:#fff}}
</style>
</head>
<body>
<h1>SoundGig Live Setlist (${list.length} songs)</h1>
${rows || "<p>No songs in setlist.</p>"}
</body>
</html>`;
}

export class SetlistDrawer {
  /**
   * @param {{ onRecall?: (song: import("../storage/setlist-store.js").SetlistSong) => void, getContext?: () => { title: string, bank: string, slot: number, patchId?: string, patchName?: string, bpm: number | null, transpose: number }, getPatchGroups?: () => Array<{ label: string, items: Array<{ id: string, name: string }> }>, onApplyPatch?: (patchId: string) => void }} [opts]
   */
  constructor(opts = {}) {
    this.onRecall = opts.onRecall || null;
    this.getContext = opts.getContext || null;
    this.getPatchGroups = opts.getPatchGroups || null;
    this.onApplyPatch = opts.onApplyPatch || null;
    this.isOpen = false;
    this.uiState = createSetlistUiStore();
    this._backdrop = null;
    this._stageMode = true; // Default to STAGE (big clean reader) every open
    this._manualLinePinUntil = 0;
    this._searchQuery = "";
    this._confirmDeleteId = null;
    this._confirmDeleteTimer = null;
    this._savedFlashTimer = null;
    this._lastMovedSongId = null;
    this._suppressNextRowClick = false;
    this._notesFontPx = this._loadFontPx();
    this._sidePaneWidth = this._loadSidePaneWidth();
    this._isResizingPane = false;
    this._editSubTab = "chart";
    this._savedCustomPatches = [];
    this._chartTranspose = 0;
    this._autoScrollActive = false;
    this._autoScrollRaf = 0;
    this._autoScrollLastTs = 0;
    this._shareFlashTimer = null;
    this._previewTimer = null;
    this._previewCountdownTimer = null;
    this._previewEl = null;

    this._onKeyDown = (e) => {
      if (!this.isOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        this.close();
        return;
      }
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.key === "ArrowLeft" || e.key === "PageUp") {
        if (setlistStore.songs.length > 1) {
          e.preventDefault();
          const prevIdx =
            (setlistStore.activeIndex - 1 + setlistStore.songs.length) %
            setlistStore.songs.length;
          this.recallIndex(prevIdx);
        }
      } else if (e.key === "ArrowRight" || e.key === "PageDown") {
        if (setlistStore.songs.length > 1) {
          e.preventDefault();
          const nextIdx = (setlistStore.activeIndex + 1) % setlistStore.songs.length;
          this.previewRecallIndex(nextIdx);
        }
      }
    };
  }

  _loadFontPx() {
    try {
      const n = Number(localStorage.getItem(FONT_SIZE_KEY));
      if (Number.isFinite(n) && n >= 12 && n <= 24) return Math.round(n);
    } catch {
      // Ignore storage errors
    }
    return 14;
  }

  _saveFontPx() {
    try {
      localStorage.setItem(FONT_SIZE_KEY, String(this._notesFontPx));
    } catch {
      // Ignore storage errors
    }
  }

  _loadSidePaneWidth() {
    try {
      const raw = localStorage.getItem(SIDE_WIDTH_KEY);
      if (!raw) return null;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 160 && n <= 480) return Math.round(n);
    } catch {
      // Ignore storage errors
    }
    return null;
  }

  _saveSidePaneWidth(widthPx) {
    try {
      if (widthPx === null || !Number.isFinite(widthPx)) {
        localStorage.removeItem(SIDE_WIDTH_KEY);
      } else {
        localStorage.setItem(
          SIDE_WIDTH_KEY,
          String(Math.round(Math.max(160, Math.min(480, widthPx)))),
        );
      }
    } catch {
      // Ignore storage errors
    }
  }

  open() {
    if (this.isOpen) return;
    if (!licenseManager.hasProAccess("Live Setlist & Song Notes")) {
      licenseManager.requirePro("Live Setlist & Song Notes");
      return;
    }
    this.isOpen = true;
    this._stageMode = true;
    this._confirmDeleteId = null;
    setlistStore.songs = setlistStore.load();
    this._chartTranspose = setlistStore.getActiveSong()?.transpose || 0;
    this._stopAutoScroll();
    if (!getComponent("multiLayerConsole")?.customPatchBrowser?.patches?.length) {
      patchStorage
        .getAllPatches()
        .then((all) => {
          if (Array.isArray(all) && all.length > 0) {
            this._savedCustomPatches = all;
            if (this.isOpen) this._renderContents();
          }
        })
        .catch(() => {});
    }
    mediaPlayer
      .restore()
      .then(() => {
        if (this.isOpen) this._renderContents();
      })
      .catch(() => {});
    this._mount();
    window.addEventListener("keydown", this._onKeyDown);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._clearTimers();
    this._confirmDeleteId = null;
    window.removeEventListener("keydown", this._onKeyDown);
    if (this._backdrop) {
      const backdrop = this._backdrop;
      this._backdrop = null;
      animateDrawerOut(
        backdrop,
        backdrop.querySelector(".setlist-drawer-panel"),
        () => backdrop.remove(),
      );
    }
  }

  _stopAutoScroll() {
    this._autoScrollActive = false;
    this._autoScrollLastTs = 0;
    if (this._autoScrollRaf) {
      cancelAnimationFrame(this._autoScrollRaf);
      this._autoScrollRaf = 0;
    }
    const btn = this._backdrop?.querySelector("#btn-setlist-autoscroll");
    if (btn) {
      btn.classList.remove("active");
      btn.setAttribute("aria-pressed", "false");
    }
  }

  _clearTimers() {
    this._stopAutoScroll();
    if (this._confirmDeleteTimer) {
      clearTimeout(this._confirmDeleteTimer);
      this._confirmDeleteTimer = null;
    }
    if (this._savedFlashTimer) {
      clearTimeout(this._savedFlashTimer);
      this._savedFlashTimer = null;
    }
    if (this._shareFlashTimer) {
      clearTimeout(this._shareFlashTimer);
      this._shareFlashTimer = null;
    }
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  _captureCurrentRigContext() {
    return (
      this.getContext?.() || {
        title: `Song ${setlistStore.songs.length + 1}`,
        bank: registrationManager.currentBank || "A",
        slot: registrationManager.currentSlot || 1,
        patchId: getComponent("gigHud")?.getActiveSoundId?.() || "",
        patchName: getComponent("gigHud")?.getActiveSoundName?.() || "",
        bpm: null,
        transpose: getComponent("virtualKeyboard")?.transposeSemitones || 0,
      }
    );
  }

  /**
   * Recall a setlist song (Direct patch or Registration Bank+Slot + Transpose + optional callback).
   * @param {number} index
   */
  recallIndex(index) {
    if (!licenseManager.hasProAccess("Live Setlist & Song Notes")) {
      licenseManager.requirePro("Live Setlist & Song Notes");
      return;
    }

    if (index < 0 || index >= setlistStore.songs.length) return;
    saveAutoGigBackupBeforeRiskyChange();
    setlistStore.activeIndex = index;
    const song = setlistStore.songs[index];
    if (!song) return;
    this._chartTranspose = song.transpose || 0;
    this._stopAutoScroll();

    if (song.patchId) {
      try {
        const applyPatch =
          this.onApplyPatch ||
          ((id) => getComponent("gigHud")?.applySelectedSound?.(id));
        applyPatch(song.patchId);
      } catch {
        // Fall back to linked rig if direct patch fails
        try {
          registrationManager.recallSlot?.(song.bank, song.slot);
        } catch {
          // Ignore
        }
      }
    } else {
      try {
        registrationManager.recallSlot?.(song.bank, song.slot);
      } catch {
        // Slot may be empty — still apply transpose & notes cleanly
      }
    }

    try {
      const vk = getComponent("virtualKeyboard");
      vk?.setTranspose?.(song.transpose || 0);
    } catch {
      // Ignore if keyboard not mounted
    }

    if (song.splitPresetId && licenseManager.hasProAccess("Split Keyboard Zones")) {
      try {
        if (song.splitPresetId.startsWith("factory:")) {
          const factory = splitPresetStore.getFactoryById(song.splitPresetId.slice(8));
          if (factory) {
            splitPresetStore.applyToEngine(factory, multiLayerEngine, "factory");
            if (rustBridge.enabled) rustBridge.syncPatchNow(multiLayerEngine);
          }
        } else if (song.splitPresetId.startsWith("user:")) {
          const userPreset = splitPresetStore.getById(song.splitPresetId.slice(5));
          if (userPreset) {
            splitPresetStore.applyToEngine(userPreset, multiLayerEngine, "user");
            if (rustBridge.enabled) rustBridge.syncPatchNow(multiLayerEngine);
          }
        }
      } catch {
        // Non-fatal if split preset was deleted
      }
    }

    if ((song.fxSnapshot || song.fxPreset) && audioCore.fxRack) {
      try {
        cancelPendingLiveFxEdit();
        if (song.fxSnapshot) {
          applyFxSnapshot(audioCore.fxRack, song.fxSnapshot);
        } else if (song.fxPreset && typeof audioCore.fxRack.applyPresetSync === "function") {
          audioCore.fxRack.applyPresetSync(song.fxPreset);
        }
        if (rustBridge.enabled) rustBridge.syncFxNow(audioCore.fxRack);
        getComponent("fxRackUI")?.syncWithRack?.({ skipPatchMemory: true });
      } catch {
        // Non-fatal if FX unit is unavailable
      }
    }

    if (song.backingTrackId) {
      try {
        mediaPlayer.select(song.backingTrackId);
      } catch {
        // Ignore if media player not initialized yet
      }
    }

    this.onRecall?.(song);
    recordSessionEvent("setlist", `Setlist song recalled: ${song.title}`, {
      songId: song.id,
      title: song.title,
      index,
    });
    this._renderContents();
    animateDirectionalSlide(
      this._backdrop?.querySelector("#setlist-notes-reader"),
      1,
      "setlist-notes-reader",
    );
  }

  previewRecallIndex(index) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= setlistStore.songs.length
    ) {
      return;
    }
    const song = setlistStore.songs[index];
    if (!song) return;
    this._clearConfidencePreview();
    const missing = this._resolveMissingAssets(song);
    const missingText = missing
      .map((item) => item.type === "patch" ? "MISSING PATCH" : "MISSING TRACK")
      .join(" · ");
    const el = document.createElement("div");
    el.className = "setlist-confidence-preview";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.innerHTML = `
      <div class="setlist-confidence-head">
        <span>NEXT SONG · 3s</span>
        <strong>${escapeHtml(song.title)}</strong>
      </div>
      <div class="setlist-confidence-meta">
        <span>${escapeHtml(song.patchId ? song.patchName || song.patchId : `RIG ${song.bank}${song.slot}`)}</span>
        ${song.key ? `<span>KEY ${escapeHtml(song.key)}</span>` : ""}
        ${song.bpm ? `<span>${song.bpm} BPM</span>` : ""}
        <span>TR ${song.transpose > 0 ? `+${song.transpose}` : song.transpose}</span>
        ${song.splitPresetId ? `<span>SPLIT</span>` : ""}
        ${song.fxSnapshot || song.fxPreset ? `<span>FX</span>` : ""}
        ${song.clickEnabled ? `<span>CLICK</span>` : ""}
        ${song.backingTrackId ? `<span>TRACK ${escapeHtml(song.backingTrackName || song.backingTrackId)}</span>` : ""}
      </div>
      ${missingText ? `<div class="setlist-confidence-warning">${escapeHtml(missingText)}</div>` : ""}
      <div class="setlist-confidence-actions">
        <button type="button" data-confidence-action="now">NOW</button>
        <button type="button" data-confidence-action="cancel">CANCEL</button>
      </div>
    `;
    document.body.appendChild(el);
    this._previewEl = el;
    const recall = () => {
      this._clearConfidencePreview();
      this.recallIndex(index);
      animateDirectionalSlide(
        this._backdrop?.querySelector(".setlist-now-title"),
        1,
        "setlist-now-title",
      );
    };
    el.querySelector('[data-confidence-action="now"]')
      ?.addEventListener("click", recall);
    el.querySelector('[data-confidence-action="cancel"]')
      ?.addEventListener("click", () => this._clearConfidencePreview());
    let remaining = 3;
    const count = el.querySelector(".setlist-confidence-head span");
    this._previewCountdownTimer = setInterval(() => {
      remaining -= 1;
      if (count) count.textContent = remaining > 0 ? `NEXT SONG · ${remaining}s` : "NEXT SONG";
    }, 1000);
    this._previewTimer = setTimeout(recall, 3000);
  }

  _clearConfidencePreview() {
    if (this._previewTimer) {
      clearTimeout(this._previewTimer);
      this._previewTimer = null;
    }
    if (this._previewCountdownTimer) {
      clearInterval(this._previewCountdownTimer);
      this._previewCountdownTimer = null;
    }
    this._previewEl?.remove();
    this._previewEl = null;
  }

  _flashSavedIndicator() {
    const badge = this._backdrop?.querySelector("#setlist-saved-badge");
    if (!badge) return;
    badge.classList.add("visible");
    if (this._savedFlashTimer) clearTimeout(this._savedFlashTimer);
    this._savedFlashTimer = setTimeout(() => {
      badge.classList.remove("visible");
      this._savedFlashTimer = null;
    }, 1200);
  }

  _syncActiveDisplays(song) {
    if (!this._backdrop || !song) return;
    const nowTitle = this._backdrop.querySelector(".setlist-now-title");
    if (nowTitle) nowTitle.textContent = song.title;

    const activeRow = this._backdrop.querySelector(
      `.setlist-song-row[data-song-id="${CSS.escape(song.id)}"]`,
    );
    if (activeRow) {
      const nameEl = activeRow.querySelector(".setlist-song-name");
      if (nameEl) nameEl.textContent = song.title;
      const rigEl = activeRow.querySelector(".setlist-song-badge");
      if (rigEl) {
        if (song.patchId) {
          rigEl.textContent = "PATCH";
          rigEl.title = song.patchName || song.patchId;
        } else {
          rigEl.textContent = `${song.bank}${song.slot}`;
          rigEl.title = `Rig ${song.bank}${song.slot}`;
        }
      }
      const keyEl = activeRow.querySelector(".setlist-song-key");
      if (keyEl) {
        keyEl.textContent = song.key || "";
        keyEl.style.display = song.key ? "" : "none";
      }
    }

    const metaWrap = this._backdrop.querySelector("#setlist-now-meta");
    if (metaWrap) {
      metaWrap.innerHTML = this._renderNowMetaHtml(song);
    }
  }

  _renderNowMetaHtml(song) {
    const trStr = song.transpose > 0 ? `+${song.transpose}` : String(song.transpose);
    const soundPill = song.patchId
      ? `<span class="setlist-meta-pill is-patch" title="${escapeAttr(song.patchName || song.patchId)}">${escapeHtml(song.patchName || song.patchId)}</span>`
      : `<span class="setlist-meta-pill is-rig">RIG ${escapeHtml(song.bank)}${song.slot}</span>`;
    return `
      ${song.key ? `<span class="setlist-meta-pill is-key">KEY ${escapeHtml(song.key)}</span>` : ""}
      ${soundPill}
      ${song.bpm ? `<span class="setlist-meta-pill">${song.bpm} BPM</span>` : ""}
      <span class="setlist-meta-pill">TR ${escapeHtml(trStr)}</span>
      ${song.splitPresetId ? `<span class="setlist-meta-pill">SPLIT</span>` : ""}
      ${song.fxSnapshot || song.fxPreset ? `<span class="setlist-meta-pill">${song.fxSnapshot ? "FX SNAP" : "FX"}</span>` : ""}
      ${song.clickEnabled ? `<span class="setlist-meta-pill">CLICK</span>` : ""}
    `;
  }

  _resolveMissingAssets(song) {
    if (!song) return [];
    const groups =
      this.getPatchGroups?.() ||
      getComponent("gigHud")?.getPerformancePresetGroups?.() ||
      [];
    const mountedPatches =
      getComponent("multiLayerConsole")?.customPatchBrowser?.patches || [];
    const savedPatches =
      Array.isArray(mountedPatches) && mountedPatches.length > 0
        ? mountedPatches
        : this._savedCustomPatches || [];
    return resolveMissingSetlistAssets([song], {
      groups,
      savedPatches,
      playlist: mediaPlayer.playlist,
    });
  }

  _mount() {
    const existing = document.getElementById("sg-setlist-drawer-backdrop");
    if (existing) existing.remove();

    const backdrop = document.createElement("div");
    backdrop.id = "sg-setlist-drawer-backdrop";
    backdrop.className = "setlist-drawer-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "Live Gig Setlist and Song Notes");

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        this.close();
      }
    });

    document.body.appendChild(backdrop);
    this._backdrop = backdrop;
    this._renderContents();
    const panel = backdrop.querySelector(".setlist-drawer-panel");
    animateDrawerIn(backdrop, panel);
    animateGridRipple(panel, ".setlist-song-row", 12);
  }

  _renderContents() {
    if (!this._backdrop) return;
    if (isStageLocked()) {
      this._stageMode = true;
    }
    const songs = setlistStore.songs;
    const active = setlistStore.getActiveSong();
    const activeIdx = setlistStore.activeIndex;
    const missingAssets = this._resolveMissingAssets(active);
    const nextIdx =
      songs.length > 1 ? (activeIdx + 1) % songs.length : -1;
    const nextSong =
      songs.length > 1 ? songs[(activeIdx + 1) % songs.length] : null;
    const query = this._searchQuery.trim().toLowerCase();
    const visibleSongs = songs
      .map((s, i) => ({ song: s, index: i }))
      .filter(({ song }) => {
        if (!query) return true;
        return (
          song.title.toLowerCase().includes(query) ||
          (song.key || "").toLowerCase().includes(query) ||
          `${song.bank}${song.slot}`.toLowerCase().includes(query)
        );
      });

    const movedId = this._lastMovedSongId;
    this._lastMovedSongId = null;

    this._backdrop.innerHTML = `
      <div class="setlist-drawer-panel ${this._stageMode ? "is-stage-mode" : ""}">
        <div class="setlist-drawer-header">
          <div class="setlist-drawer-title-wrap">
            <span class="setlist-drawer-icon">${sgIcon("music", 14)}</span>
            <h2 class="setlist-drawer-title">LIVE SETLIST</h2>
            <span class="setlist-count-pill">${
              songs.length > 0 ? `${activeIdx + 1} / ${songs.length}` : "0 SONGS"
            }</span>
          </div>

          <div class="setlist-drawer-header-actions">
            <button type="button" class="setlist-btn" id="btn-setlist-print-sheet" ${songs.length === 0 ? "disabled" : ""} title="Export printable black-on-white HTML gig sheet">
              ${sgIcon("book", 12)} <span>SHEET</span>
            </button>
            <button type="button" class="setlist-btn" id="btn-setlist-export" ${songs.length === 0 ? "disabled" : ""} title="Export setlist as JSON">
              ${sgIcon("download", 12)} <span>EXP</span>
            </button>
            <button type="button" class="setlist-btn" id="btn-setlist-import" title="Import setlist from JSON">
              ${sgIcon("upload", 12)} <span>IMP</span>
            </button>
            <input type="file" id="setlist-import-file" accept=".json,application/json" hidden />
            ${
              songs.length > 0
                ? `<button type="button" class="setlist-btn setlist-btn-mode ${this._stageMode ? "active" : ""}" id="btn-setlist-stage-mode" aria-pressed="${this._stageMode ? "true" : "false"}" title="Toggle clean Stage Reader vs Song Editor">
                    ${sgIcon(this._stageMode ? "edit" : "book", 12)}
                    <span>${this._stageMode ? "EDIT" : "STAGE VIEW"}</span>
                  </button>`
                : ""
            }
            <button type="button" class="setlist-btn setlist-btn-primary" id="btn-setlist-add-current" title="Add a new song using your current Rig and Transpose">
              ${sgIcon("plus", 12)} <span>ADD SONG</span>
            </button>
            <button type="button" class="setlist-btn setlist-btn-close" id="btn-setlist-close" aria-label="Close Setlist">
              ${sgIcon("close", 14)}
            </button>
          </div>
        </div>

        ${
          missingAssets.length > 0
            ? `<div class="setlist-missing-assets" role="status">
                <span class="setlist-missing-title">ASSET RECOVERY</span>
                <span class="setlist-missing-label">Missing: ${escapeHtml(missingAssets.map((a) => a.label).join(", "))}</span>
                ${
                  missingAssets.some((a) => a.type === "patch")
                    ? `<button type="button" class="setlist-missing-btn" data-missing-action="use-rig">USE LINKED RIG</button>
                       <button type="button" class="setlist-missing-btn" data-missing-action="remove-patch">REMOVE PATCH LINK</button>`
                    : ""
                }
                ${
                  missingAssets.some((a) => a.type === "track")
                    ? `<button type="button" class="setlist-missing-btn" data-missing-action="open-player">RE-ADD TRACK</button>
                       <button type="button" class="setlist-missing-btn" data-missing-action="remove-track">REMOVE TRACK LINK</button>`
                    : ""
                }
                <button type="button" class="setlist-missing-btn" data-missing-action="recheck">RECHECK</button>
              </div>`
            : ""
        }

        <div class="setlist-stage-transport">
          <button type="button" class="setlist-nav-btn" id="btn-setlist-prev" ${songs.length < 2 ? "disabled" : ""} aria-label="Previous song">
            ${sgIcon("chevronLeft", 14)} <span>PREV</span>
          </button>
          <div class="setlist-now-playing">
            ${
              active
                ? `<div class="setlist-now-title">${escapeHtml(active.title)}</div>
                   <div class="setlist-now-meta" id="setlist-now-meta">${this._renderNowMetaHtml(active)}</div>
                   ${
                     nextSong
                       ? `<div class="setlist-up-next">UP NEXT: <span>${escapeHtml(nextSong.title)}${nextSong.key ? ` (${escapeHtml(nextSong.key)})` : ""}</span></div>`
                       : ""
                   }`
                : `<div class="setlist-now-empty">Ready for your set — tap ADD SONG to capture your current Rig.</div>`
            }
          </div>
          <button type="button" class="setlist-nav-btn setlist-nav-next" id="btn-setlist-next" ${songs.length < 2 ? "disabled" : ""} aria-label="Next song">
            <span>NEXT</span> ${sgIcon("chevronRight", 14)}
          </button>
        </div>

        <div class="setlist-drawer-body ${songs.length === 0 ? "is-empty" : ""}"${this._sidePaneWidth ? ` style="--setlist-side-w:${this._sidePaneWidth}px"` : ""}>
          ${
            songs.length === 0
              ? `
                <div class="setlist-empty-card">
                  <div class="setlist-empty-icon">${sgIcon("music", 26)}</div>
                  <div class="setlist-empty-heading">Build Your Live Gig Setlist</div>
                  <div class="setlist-empty-hint">Each song remembers its Rig slot, Musical Key, BPM, Transpose, and a stage-readable Chord &amp; Cue chart.</div>
                  <button type="button" class="setlist-btn setlist-btn-primary setlist-empty-cta" id="btn-setlist-empty-add">
                    ${sgIcon("plus", 13)} <span>CAPTURE FIRST SONG</span>
                  </button>
                </div>
              `
              : `
                <div class="setlist-songs-pane">
                  ${
                    songs.length >= 5
                      ? `<div class="setlist-search-wrap">
                          <span class="setlist-search-icon">${sgIcon("search", 12)}</span>
                          <input type="text" id="setlist-search-input" class="setlist-search-input" placeholder="Filter songs or key..." value="${escapeAttr(this._searchQuery)}" autocomplete="off" />
                        </div>`
                      : ""
                  }
                  <div class="setlist-songs-col" role="list">
                    ${visibleSongs
                      .map(({ song: s, index: i }) => {
                        const isConfirmDel = this._confirmDeleteId === s.id;
                        const movedClass = movedId && movedId === s.id ? "setlist-just-moved" : "";
                        return `
                          <div class="setlist-song-row ${i === activeIdx ? "active" : ""} ${i === nextIdx ? "is-next" : ""} ${movedClass}" data-song-idx="${i}" data-song-id="${escapeAttr(s.id)}" role="listitem">
                            <span class="setlist-drag-grip" aria-hidden="true" title="Drag to reorder">${sgIcon("grip", 12)}</span>
                            <div class="setlist-song-content">
                              <button type="button" class="setlist-song-select" data-song-idx="${i}" title="${escapeAttr(s.title)}">
                                <span class="setlist-song-num">${String(i + 1).padStart(2, "0")}</span>
                                <span class="setlist-song-name">${escapeHtml(s.title)}</span>
                              </button>
                              <div class="setlist-song-meta-row" data-song-idx="${i}">
                                <div class="setlist-song-badges">
                                  <span class="setlist-song-key" style="${s.key ? "" : "display:none"}">${escapeHtml(s.key || "")}</span>
                                  ${i === nextIdx ? `<span class="setlist-next-badge">NEXT</span>` : ""}
                                  <span class="setlist-song-badge" title="${escapeAttr(s.patchId ? s.patchName || s.patchId : `Rig ${s.bank}${s.slot}`)}">${s.patchId ? "PATCH" : `${escapeHtml(s.bank)}${s.slot}`}</span>
                                </div>
                                ${
                                  !this._stageMode
                                    ? `<div class="setlist-row-actions">
                                        <button type="button" class="setlist-mini-btn" data-move-up="${escapeAttr(s.id)}" aria-label="Move ${escapeAttr(s.title)} up" ${i === 0 ? "disabled" : ""}>${sgIcon("chevronUp", 11)}</button>
                                        <button type="button" class="setlist-mini-btn" data-move-down="${escapeAttr(s.id)}" aria-label="Move ${escapeAttr(s.title)} down" ${i === songs.length - 1 ? "disabled" : ""}>${sgIcon("chevronDown", 11)}</button>
                                        <button type="button" class="setlist-mini-btn setlist-mini-del ${isConfirmDel ? "is-confirm" : ""}" data-del-song="${escapeAttr(s.id)}" aria-label="${isConfirmDel ? "Confirm delete song" : "Delete song"}" title="${isConfirmDel ? "Tap again to delete" : "Delete song"}">${isConfirmDel ? "DEL?" : sgIcon("close", 11)}</button>
                                      </div>`
                                    : ""
                                }
                              </div>
                            </div>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>
                </div>

                <div class="setlist-pane-resizer" id="setlist-pane-resizer" role="separator" aria-orientation="vertical" aria-label="Resize song list pane" tabindex="0" title="Drag to resize song list (double-tap to reset)">
                  <span class="setlist-pane-resizer-grip" aria-hidden="true"></span>
                </div>

                <div class="setlist-notes-col">
                  ${
                    !this._stageMode && active
                      ? `
                        <div class="setlist-meta-editor setlist-pro-header">
                          <div class="setlist-meta-row">
                            <input type="text" id="setlist-edit-title" class="setlist-input setlist-input-title" value="${escapeAttr(active.title)}" maxlength="120" placeholder="Song title..." aria-label="Song title" />
                            <input type="text" id="setlist-edit-key" class="setlist-input setlist-input-key" value="${escapeAttr(active.key || "")}" maxlength="12" placeholder="Key" title="Musical key (e.g. G, Eb, F#m)" aria-label="Musical key" />
                            <input type="number" id="setlist-edit-bpm" class="setlist-input setlist-input-bpm" value="${active.bpm ?? ""}" min="40" max="240" placeholder="BPM" title="Tempo BPM (40-240)" aria-label="Tempo BPM" />
                            <div class="setlist-subtabs" role="tablist" aria-label="Song editor sections">
                              <button type="button" class="setlist-subtab-btn ${this._editSubTab === "chart" ? "active" : ""}" data-edit-subtab="chart" role="tab" aria-selected="${this._editSubTab === "chart"}">CHORD CHART</button>
                              <button type="button" class="setlist-subtab-btn ${this._editSubTab === "rig" ? "active" : ""}" data-edit-subtab="rig" role="tab" aria-selected="${this._editSubTab === "rig"}">RIG &amp; TRACK</button>
                            </div>
                          </div>
                        </div>

                        ${
                          this._editSubTab === "rig"
                            ? `
                              <div class="setlist-meta-editor setlist-rig-panel">
                                <div class="setlist-meta-row setlist-meta-row-compact">
                                  <label class="setlist-inline-field">
                                    <span>RIG</span>
                                    <select id="setlist-edit-bank" class="setlist-select" aria-label="Rig bank"></select>
                                    <select id="setlist-edit-slot" class="setlist-select" aria-label="Rig slot"></select>
                                  </label>
                                  <label class="setlist-inline-field">
                                    <span>TR</span>
                                    <select id="setlist-edit-transpose" class="setlist-select" aria-label="Transpose semitones"></select>
                                  </label>
                                  <button type="button" class="setlist-btn setlist-btn-subtle" id="btn-setlist-sync-rig" title="Update this song's Rig Bank/Slot and Transpose to your current live sound">
                                    ${sgIcon("refresh", 11)} <span>USE LIVE RIG</span>
                                  </button>
                                  <label class="setlist-inline-field" title="Enable metronome click track on recall">
                                    <input type="checkbox" id="setlist-edit-click" ${active.clickEnabled ? "checked" : ""} />
                                    <span>CLICK</span>
                                  </label>
                                </div>
                                <div class="setlist-meta-row setlist-meta-row-patch">
                                  <label class="setlist-inline-field setlist-patch-field">
                                    <span>PATCH</span>
                                    <select id="setlist-edit-patch" class="setlist-select setlist-select-patch" aria-label="Assigned sound patch"></select>
                                  </label>
                                  <button type="button" class="setlist-btn setlist-btn-subtle" id="btn-setlist-use-live-patch" title="Assign your currently loaded sound directly to this song">
                                    ${sgIcon("music", 11)} <span>USE LIVE PATCH</span>
                                  </button>
                                </div>
                                <div class="setlist-meta-row setlist-meta-row-patch">
                                  <label class="setlist-inline-field setlist-patch-field">
                                    <span>FX SCENE</span>
                                    <select id="setlist-edit-fx-preset" class="setlist-select setlist-select-patch" aria-label="Per-song FX scene"></select>
                                  </label>
                                  <button type="button" class="setlist-btn setlist-btn-subtle" id="btn-setlist-capture-fx" title="${active.fxSnapshot ? "Clear captured live FX snapshot for this song" : "Capture current FX rack knobs to recall atomically with this song"}">
                                    ${sgIcon("sliders", 11)} <span>${active.fxSnapshot ? "CLEAR FX" : "CAPTURE FX"}</span>
                                  </button>
                                </div>
                                <div class="setlist-meta-row setlist-meta-row-patch">
                                  <label class="setlist-inline-field setlist-patch-field">
                                    <span>SPLIT</span>
                                    <select id="setlist-edit-split-preset" class="setlist-select setlist-select-patch" aria-label="Per-song split preset"></select>
                                  </label>
                                </div>
                                <div class="setlist-meta-row setlist-meta-row-patch">
                                  <label class="setlist-inline-field setlist-patch-field">
                                    <span>TRACK</span>
                                    <select id="setlist-edit-backing-track" class="setlist-select setlist-select-patch" aria-label="Linked Media Deck backing track"></select>
                                  </label>
                                  <button type="button" class="setlist-btn setlist-btn-subtle" id="btn-setlist-play-backing" ${active.backingTrackId ? "" : "disabled"} title="Play or stop the linked Media Deck backing track">
                                    ▶ <span>PLAY TRACK</span>
                                  </button>
                                </div>
                              </div>
                            `
                            : ""
                        }
                      `
                      : ""
                  }

                  ${
                    this._stageMode || this._editSubTab === "chart"
                      ? `
                        <div class="setlist-notes-toolbar">
                          <span class="setlist-notes-label">
                            ${this._stageMode ? "STAGE CHORD CHART" : "SONG NOTES & CHORDS"}
                          </span>
                          <div class="setlist-notes-tools">
                            ${
                              this._stageMode && active?.backingTrackId
                                ? `<button type="button" class="setlist-mini-btn" id="btn-setlist-stage-play-backing" title="Play/Pause linked backing track">▶ TRACK</button>`
                                : ""
                            }
                            ${
                              this._stageMode && active
                                ? `<button type="button" class="setlist-mini-btn" id="btn-setlist-tr-down" title="Transpose chart down 1 semitone" aria-label="Transpose chart down">TR−</button>
                                   <span class="setlist-tr-readout" id="setlist-tr-readout" aria-live="polite">TR ${this._chartTranspose > 0 ? `+${this._chartTranspose}` : this._chartTranspose}</span>
                                   <button type="button" class="setlist-mini-btn" id="btn-setlist-tr-up" title="Transpose chart up 1 semitone" aria-label="Transpose chart up">TR+</button>
                                   <button type="button" class="setlist-mini-btn setlist-save-tr-btn" id="btn-setlist-save-tr" title="Permanently transpose this chart and save" ${this._chartTranspose === 0 ? "hidden" : ""}>SAVE KEY</button>
                                   <button type="button" class="setlist-mini-btn ${this._autoScrollActive ? "active" : ""}" id="btn-setlist-autoscroll" aria-pressed="${this._autoScrollActive ? "true" : "false"}" title="Toggle smooth hands-free chart auto-scroll">AUTO</button>
                                   <button type="button" class="setlist-mini-btn" id="btn-setlist-share-chart" title="Share or copy transposed chord chart">SHARE</button>`
                                : ""
                            }
                            <span class="setlist-saved-badge" id="setlist-saved-badge">${sgIcon("check", 10)} Saved</span>
                            <button type="button" class="setlist-mini-btn setlist-font-btn" id="btn-setlist-font-down" title="Smaller text" aria-label="Decrease notes font size">A-</button>
                            <button type="button" class="setlist-mini-btn setlist-font-btn" id="btn-setlist-font-up" title="Larger text" aria-label="Increase notes font size">A+</button>
                          </div>
                        </div>
                      `
                      : ""
                  }

                  ${
                    !this._stageMode && active && this._editSubTab === "chart"
                      ? `
                        <div class="setlist-quick-insert">
                          <div class="setlist-section-chips" aria-label="Insert section header">
                            ${SECTION_CHIPS.map(
                              (chip) =>
                                `<button type="button" class="setlist-chip-btn" data-insert-chip="${escapeAttr(chip)}">${escapeHtml(chip.trim())}</button>`,
                            ).join("")}
                          </div>
                          <div class="setlist-chord-chips" aria-label="Insert key chord">
                            <span class="setlist-chord-chips-lbl">KEY ${escapeHtml(active.key || "C")}</span>
                            ${getKeyChordChips(active.key || "C")
                              .map(
                                (c) =>
                                  `<button type="button" class="setlist-chip-btn setlist-chord-chip" data-insert-chip="${escapeAttr(`${c.chord}  `)}" title="Insert ${escapeAttr(c.roman)} chord in ${escapeAttr(active.key || "C")}">${escapeHtml(c.chord)}</button>`,
                              )
                              .join("")}
                          </div>
                        </div>
                        <div class="setlist-ai-bar">
                          <input type="text" id="setlist-ai-prompt" class="setlist-ai-input" placeholder="${hasConfiguredAiKey() ? "Paste lyrics to add chords, or ask for chords & stage cues..." : "Offline style (Pop, R&B, Worship) — add Gemini or NVIDIA key in License for AI chords"}" />
                          <button type="button" class="setlist-ai-btn" id="btn-setlist-ai-gen" title="Generate chord chart or lyrics with chords">✨ <span>AI GENERATE</span></button>
                        </div>
                        <div class="setlist-ai-status" id="setlist-ai-status"></div>
                        <textarea
                          id="setlist-notes-textarea"
                          class="setlist-notes-textarea"
                          style="font-size:${this._notesFontPx}px"
                          placeholder="[Intro]&#10;Gmaj7 - Em7 - Bm7 - D&#10;&#10;[Chorus]&#10;Cue: Bring strings up on bridge..."
                        >${escapeHtml(active.notes)}</textarea>
                      `
                      : this._stageMode
                        ? `
                          ${
                            active
                              ? (() => {
                                  const timeline = buildSetlistTimeline(
                                    transposeChartText(active.notes, this._chartTranspose),
                                  );
                                  const nextCue = timeline.cues[0];
                                  if (timeline.sections.length === 0 && !nextCue) return "";
                                  return `
                                    <div class="setlist-section-timeline" aria-label="Song section timeline">
                                      <span class="setlist-section-timeline-label">SECTIONS</span>
                                      <div class="setlist-section-timeline-buttons">
                                        ${timeline.sections.map((section) =>
                                          `<button type="button" data-section-label="${escapeAttr(section.label)}">${escapeHtml(section.label)}</button>`
                                        ).join("")}
                                      </div>
                                      <span class="setlist-section-progress">SECTION 0/${timeline.sections.length}</span>
                                      ${nextCue ? `<button type="button" class="setlist-next-cue" id="setlist-next-cue" data-cue-index="0">NEXT CUE: ${escapeHtml(nextCue.text)}</button>` : ""}
                                    </div>
                                  `;
                                })()
                              : ""
                          }
                          <div class="setlist-notes-reader" id="setlist-notes-reader" style="font-size:${this._notesFontPx}px">
                            ${active ? formatSetlistNotesHtml(transposeChartText(active.notes, this._chartTranspose)) : ""}
                          </div>
                        `
                        : ""
                  }
                </div>
              `
          }
        </div>
      </div>
    `;

    this._populateEditorSelects(active);
    this._bindEvents();
  }

  _populateSlotOptions(bank, selectedSlot) {
    const slotSel = this._backdrop?.querySelector("#setlist-edit-slot");
    if (!slotSel) return;
    slotSel.innerHTML = "";
    const bankSlots = registrationManager.banks?.[bank] || [];
    for (let s = 1; s <= 8; s++) {
      const opt = document.createElement("option");
      opt.value = String(s);
      const slotName = bankSlots[s - 1]?.name;
      opt.textContent = slotName ? `${s} · ${slotName}` : String(s);
      if (selectedSlot === s) opt.selected = true;
      slotSel.appendChild(opt);
    }
  }

  _populateEditorSelects(active) {
    if (!this._backdrop || !active || this._stageMode) return;
    const bankSel = this._backdrop.querySelector("#setlist-edit-bank");
    if (bankSel) {
      for (const b of ["A", "B", "C", "D"]) {
        const opt = document.createElement("option");
        opt.value = b;
        opt.textContent = b;
        if (active.bank === b) opt.selected = true;
        bankSel.appendChild(opt);
      }
    }
    this._backdrop.querySelectorAll("[data-edit-subtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-edit-subtab");
        if (next === "chart" || next === "rig") {
          this._editSubTab = next;
          this._renderContents();
          animateLcdSwap(
            this._backdrop?.querySelector(".setlist-rig-panel, .setlist-notes-pane, .setlist-notes-editor"),
          );
          const subBar = this._backdrop?.querySelector(".setlist-subtabs");
          syncSlidingTabIndicator(subBar, subBar?.querySelector(".setlist-subtab-btn.active"));
        }
      });
    });

    const backingSel = this._backdrop.querySelector("#setlist-edit-backing-track");
    if (backingSel) {
      const renderBackingOptions = () => {
        backingSel.innerHTML = "";
        const noneOpt = document.createElement("option");
        noneOpt.value = "";
        noneOpt.textContent = "— None —";
        backingSel.appendChild(noneOpt);

        const allTracks = mediaPlayer.playlist || [];
        const backingTracks = allTracks
          .filter((t) => t.group === "backing")
          .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
        const songTracks = allTracks
          .filter((t) => t.group !== "backing")
          .sort((a, b) => (a.name || "").localeCompare(b.name || ""));

        if (backingTracks.length > 0) {
          const grp = document.createElement("optgroup");
          grp.label = `BACKING TRACKS (${backingTracks.length})`;
          for (const t of backingTracks) {
            const opt = document.createElement("option");
            opt.value = t.id;
            opt.textContent = t.name;
            if (active.backingTrackId === t.id) opt.selected = true;
            grp.appendChild(opt);
          }
          backingSel.appendChild(grp);
        }

        if (songTracks.length > 0) {
          const grp = document.createElement("optgroup");
          grp.label = `SONGS (${songTracks.length})`;
          for (const t of songTracks) {
            const opt = document.createElement("option");
            opt.value = t.id;
            opt.textContent = t.name;
            if (active.backingTrackId === t.id) opt.selected = true;
            grp.appendChild(opt);
          }
          backingSel.appendChild(grp);
        }
      };

      renderBackingOptions();
      if ((mediaPlayer.playlist || []).length === 0) {
        mediaPlayer.restore().then(() => renderBackingOptions()).catch(() => {});
      }
    }
    const fxSel = this._backdrop.querySelector("#setlist-edit-fx-preset");
    if (fxSel) {
      fxSel.innerHTML = "";
      for (const preset of SONG_FX_PRESETS) {
        const opt = document.createElement("option");
        opt.value = preset.id;
        opt.textContent = preset.label;
        if ((active.fxPreset || "") === preset.id) opt.selected = true;
        fxSel.appendChild(opt);
      }
      if (active.fxPreset && !SONG_FX_PRESETS.some((p) => p.id === active.fxPreset)) {
        const customOpt = document.createElement("option");
        customOpt.value = active.fxPreset;
        customOpt.textContent = active.fxPreset;
        customOpt.selected = true;
        fxSel.appendChild(customOpt);
      }
    }
    const splitSel = this._backdrop.querySelector("#setlist-edit-split-preset");
    if (splitSel) {
      splitSel.innerHTML = "";
      const noneOpt = document.createElement("option");
      noneOpt.value = "";
      noneOpt.textContent = "— None —";
      if (!active.splitPresetId) noneOpt.selected = true;
      splitSel.appendChild(noneOpt);
      const factories = splitPresetStore.getFactoryPresets?.() || [];
      if (factories.length > 0) {
        const grp = document.createElement("optgroup");
        grp.label = "FACTORY SPLITS";
        for (const p of factories) {
          const val = `factory:${p.id}`;
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = p.name || p.id;
          if (active.splitPresetId === val) opt.selected = true;
          grp.appendChild(opt);
        }
        splitSel.appendChild(grp);
      }
      const users = splitPresetStore.getAll?.() || [];
      if (users.length > 0) {
        const grp = document.createElement("optgroup");
        grp.label = "USER SPLITS";
        for (const p of users) {
          const val = `user:${p.id}`;
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = p.name || p.id;
          if (active.splitPresetId === val) opt.selected = true;
          grp.appendChild(opt);
        }
        splitSel.appendChild(grp);
      }
    }
    this._populateSlotOptions(active.bank, active.slot);
    const trSel = this._backdrop.querySelector("#setlist-edit-transpose");
    if (trSel) {
      for (let t = -6; t <= 6; t++) {
        const opt = document.createElement("option");
        opt.value = String(t);
        opt.textContent = t > 0 ? `+${t}` : String(t);
        if ((active.transpose || 0) === t) opt.selected = true;
        trSel.appendChild(opt);
      }
    }
    const patchSel = this._backdrop.querySelector("#setlist-edit-patch");
    if (patchSel) {
      const renderPatchOptions = () => {
        patchSel.innerHTML = "";
        const rigOpt = document.createElement("option");
        rigOpt.value = "";
        rigOpt.textContent = `Use Linked Rig (${active.bank}${active.slot})`;
        if (!active.patchId) rigOpt.selected = true;
        patchSel.appendChild(rigOpt);

        const groups =
          this.getPatchGroups?.() ||
          getComponent("gigHud")?.getPerformancePresetGroups?.() ||
          [];
        let foundActive = !active.patchId;
        const mountedPatches =
          getComponent("multiLayerConsole")?.customPatchBrowser?.patches || [];
        const savedPatches =
          Array.isArray(mountedPatches) && mountedPatches.length > 0
            ? mountedPatches
            : this._savedCustomPatches || [];
        if (Array.isArray(savedPatches) && savedPatches.length > 0) {
          const customGroup = document.createElement("optgroup");
          customGroup.label = "SAVED CUSTOM MIXES";
          for (const p of savedPatches) {
            if (!p || !p.id) continue;
            const val = `custom:${p.id}`;
            const opt = document.createElement("option");
            opt.value = val;
            opt.textContent = p.name || p.id;
            if (active.patchId && val === active.patchId) {
              opt.selected = true;
              foundActive = true;
            }
            customGroup.appendChild(opt);
          }
          if (customGroup.children.length > 0) {
            patchSel.appendChild(customGroup);
          }
        }
        const savedSplits = splitPresetStore.getAll();
        if (Array.isArray(savedSplits) && savedSplits.length > 0) {
          const splitGroup = document.createElement("optgroup");
          splitGroup.label = "SAVED SPLIT COMBINATIONS";
          for (const p of savedSplits) {
            if (!p || !p.id) continue;
            const val = `split_user:${p.id}`;
            const opt = document.createElement("option");
            opt.value = val;
            opt.textContent = p.name || p.id;
            if (active.patchId && val === active.patchId) {
              opt.selected = true;
              foundActive = true;
            }
            splitGroup.appendChild(opt);
          }
          if (splitGroup.children.length > 0) {
            patchSel.appendChild(splitGroup);
          }
        }
        for (const group of groups) {
          if (!group || !Array.isArray(group.items) || group.items.length === 0) {
            continue;
          }
          const optgroup = document.createElement("optgroup");
          optgroup.label = group.label || "SOUNDS";
          for (const item of group.items) {
            if (!item || !item.id) continue;
            const opt = document.createElement("option");
            opt.value = item.id;
            opt.textContent = item.name || item.id;
            if (active.patchId && item.id === active.patchId) {
              opt.selected = true;
              foundActive = true;
            }
            optgroup.appendChild(opt);
          }
          if (optgroup.children.length > 0) {
            patchSel.appendChild(optgroup);
          }
        }
        if (active.patchId && !foundActive) {
          const customOpt = document.createElement("option");
          customOpt.value = active.patchId;
          customOpt.textContent = active.patchName || active.patchId;
          customOpt.selected = true;
          patchSel.insertBefore(customOpt, rigOpt.nextSibling);
        }
        return savedPatches;
      };

      const initialSaved = renderPatchOptions();
      if (!Array.isArray(initialSaved) || initialSaved.length === 0) {
        patchStorage
          .getAllPatches()
          .then((all) => {
            if (Array.isArray(all) && all.length > 0) {
              this._savedCustomPatches = all;
              if (this.isOpen && this._backdrop?.contains(patchSel)) {
                renderPatchOptions();
              }
            }
          })
          .catch(() => {});
      }
    }
  }

  _bindPointerReorder() {
    const col = this._backdrop?.querySelector(".setlist-songs-col");
    if (!col || setlistStore.songs.length < 2) return;
    const DRAG_THRESHOLD_PX = 8;

    col.addEventListener("pointerdown", (e) => {
      if (isStageLocked()) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (e.target.closest?.(".setlist-row-actions")) return;
      // On touchscreens, initiate drag from the grip handle so scrolling the list stays effortless
      if (e.pointerType !== "mouse" && !e.target.closest?.(".setlist-drag-grip")) return;

      const sourceRow = e.target.closest?.(".setlist-song-row");
      if (!sourceRow || !col.contains(sourceRow)) return;
      const sourceId = sourceRow.getAttribute("data-song-id");
      if (!sourceId) return;

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = sourceRow.getBoundingClientRect();
      const offsetX = startX - rect.left;
      const offsetY = startY - rect.top;

      let dragging = false;
      let ghost = null;
      let targetRow = null;

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
        ghost = null;
        sourceRow.classList.remove("is-dragging-source");
        if (targetRow) {
          targetRow.classList.remove("is-drop-target");
          targetRow = null;
        }
      };

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!dragging) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          dragging = true;
          sourceRow.classList.add("is-dragging-source");
          ghost = document.createElement("div");
          ghost.className = "setlist-drag-ghost";
          ghost.style.width = `${rect.width}px`;
          const numSpan = document.createElement("span");
          numSpan.className = "setlist-song-num";
          numSpan.textContent = sourceRow.querySelector(".setlist-song-num")?.textContent || "";
          const nameSpan = document.createElement("span");
          nameSpan.className = "setlist-song-name";
          nameSpan.textContent = sourceRow.querySelector(".setlist-song-name")?.textContent || "";
          ghost.append(numSpan, nameSpan);
          document.body.appendChild(ghost);
          animateDragLift(ghost);
        }
        ev.preventDefault();
        if (ghost) {
          ghost.style.transform = `translate3d(${Math.round(ev.clientX - offsetX)}px, ${Math.round(ev.clientY - offsetY)}px, 0) scale(1.02)`;
        }
        const under = document.elementFromPoint(ev.clientX, ev.clientY);
        const overRow = under?.closest?.(".setlist-song-row");
        const valid = overRow && col.contains(overRow) && overRow !== sourceRow ? overRow : null;
        if (targetRow !== valid) {
          if (targetRow) targetRow.classList.remove("is-drop-target");
          targetRow = valid;
          if (targetRow) targetRow.classList.add("is-drop-target");
        }
      };

      const onUp = (ev) => {
        if (ev.pointerId !== pointerId) return;
        const targetId = targetRow?.getAttribute("data-song-id") || null;
        const didDrag = dragging;
        cleanup();
        if (didDrag) {
          this._suppressNextRowClick = true;
          setTimeout(() => {
            this._suppressNextRowClick = false;
          }, 80);
          if (targetId && targetId !== sourceId && setlistStore.reorderSong(sourceId, targetId)) {
            saveAutoGigBackupBeforeRiskyChange();
            this._lastMovedSongId = sourceId;
            this._renderContents();
          }
        }
      };

      const onCancel = (ev) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
      };

      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
  }

  _bindEvents() {
    if (!this._backdrop) return;

    if (isTouchGestureEnabled("setlistSwipe")) {
      const panel = this._backdrop.querySelector(".setlist-drawer-panel");
      let startX = 0;
      let startY = 0;
      panel?.addEventListener("touchstart", (e) => {
        if (this._isResizingPane || e.target?.closest?.("#setlist-pane-resizer")) return;
        if (e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      }, { passive: true });
      panel?.addEventListener("touchend", (e) => {
        if (this._isResizingPane || e.target?.closest?.("#setlist-pane-resizer")) return;
        if (!e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        const songs = setlistStore.songs;
        if (songs.length < 2) return;
        const nextIdx = dx < 0
          ? (setlistStore.activeIndex + 1) % songs.length
          : (setlistStore.activeIndex - 1 + songs.length) % songs.length;
        this.previewRecallIndex(nextIdx);
      }, { passive: true });
    }

    this._backdrop
      .querySelectorAll("[data-missing-action]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const active = setlistStore.getActiveSong();
          if (!active) return;
          const action = btn.getAttribute("data-missing-action");
          if (action === "use-rig") {
            setlistStore.updateSong(active.id, {
              patchId: "",
              patchName: "",
            });
            this.recallIndex(setlistStore.activeIndex);
          } else if (action === "remove-patch") {
            setlistStore.updateSong(active.id, {
              patchId: "",
              patchName: "",
            });
            this._renderContents();
          } else if (action === "remove-track") {
            setlistStore.updateSong(active.id, {
              backingTrackId: "",
              backingTrackName: "",
            });
            this._renderContents();
          } else if (action === "open-player") {
            document.querySelector('.ws-tab-btn[data-view="player"]')?.click();
            setTimeout(() => {
              document.getElementById("btn-media-open")?.click();
            }, 250);
          } else if (action === "recheck") {
            mediaPlayer
              .restore()
              .then(() => this._renderContents())
              .catch(() => this._renderContents());
          }
        });
      });

    this._backdrop
      .querySelector("#btn-setlist-close")
      ?.addEventListener("click", () => this.close());

    const addSongHandler = () => {
      if (isStageLocked()) return;
      this._stageMode = false;
      this._searchQuery = "";
      const ctx = this._captureCurrentRigContext();
      saveAutoGigBackupBeforeRiskyChange();
      setlistStore.addSong(ctx);
      this._renderContents();
      const titleInput = this._backdrop?.querySelector("#setlist-edit-title");
      titleInput?.focus();
      titleInput?.select?.();
    };

    this._backdrop
      .querySelector("#btn-setlist-add-current")
      ?.addEventListener("click", addSongHandler);
    this._backdrop
      .querySelector("#btn-setlist-empty-add")
      ?.addEventListener("click", addSongHandler);

    this._backdrop
      .querySelector("#btn-setlist-stage-mode")
      ?.addEventListener("click", () => {
        if (isStageLocked()) return;
        this._stageMode = !this._stageMode;
        this._confirmDeleteId = null;
        this._renderContents();
        animateLcdSwap(
          this._backdrop?.querySelector(".setlist-detail-pane, .setlist-notes-pane, .setlist-editor-pane"),
        );
        this._backdrop?.querySelector("#btn-setlist-stage-mode")?.focus();
      });

    // Stage Mode: tap or press Enter/Space on any chart section to highlight & center it
    const bindReaderSections = (targetReader) => {
      const sections = Array.from(
        targetReader.querySelectorAll(".setlist-note-section"),
      );
      const activateSection = (sec) => {
        for (const el of sections) {
          const isTarget = el === sec;
          el.classList.toggle("active", isTarget);
          el.setAttribute("aria-pressed", isTarget ? "true" : "false");
        }
        const sectionIndex = sections.indexOf(sec);
        const progress = this._backdrop?.querySelector(".setlist-section-progress");
        if (progress) progress.textContent = `SECTION ${sectionIndex + 1}/${sections.length}`;
        sec.scrollIntoView?.({ behavior: "smooth", block: "center" });
      };
      for (const sec of sections) {
        sec.setAttribute("role", "button");
        sec.setAttribute("tabindex", "0");
        sec.setAttribute("aria-pressed", "false");
        sec.addEventListener("click", () => activateSection(sec));
        sec.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activateSection(sec);
          }
        });
      }

      const lyricLines = Array.from(targetReader.querySelectorAll(".setlist-note-line, .setlist-note-cue"));
      for (const line of lyricLines) {
        line.setAttribute("role", "button");
        line.setAttribute("tabindex", "0");
        line.setAttribute("aria-pressed", "false");
        const highlight = () => {
          this._manualLinePinUntil = Date.now() + 2500;
          for (const other of lyricLines) {
            const active = other === line;
            other.classList.toggle("active", active);
            other.setAttribute("aria-pressed", active ? "true" : "false");
          }
        };
        line.addEventListener("click", highlight);
        line.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            highlight();
          }
        });
      }
    };

    const readerEl = this._backdrop.querySelector("#setlist-notes-reader");
    if (readerEl) {
      bindReaderSections(readerEl);
      const cueButtons = Array.from(readerEl.querySelectorAll(".setlist-note-cue"));
      const nextCueButton = this._backdrop.querySelector("#setlist-next-cue");
      const updateCueCountdown = () => {
        const sectionNodes = Array.from(readerEl.querySelectorAll(".setlist-note-section"));
        if (sectionNodes.length) {
          const readerTop = readerEl.getBoundingClientRect().top;
          const currentSection = sectionNodes.reduce((best, section, index) =>
            section.getBoundingClientRect().top <= readerTop + 48 ? index : best, 0);
          const progress = this._backdrop?.querySelector(".setlist-section-progress");
          if (progress) progress.textContent = `SECTION ${currentSection + 1}/${sectionNodes.length}`;
          sectionNodes.forEach((section, index) => {
            const active = index === currentSection;
            section.classList.toggle("active", active);
            section.setAttribute("aria-pressed", active ? "true" : "false");
          });
          this._backdrop?.querySelectorAll("[data-section-label]").forEach((button) => {
            const current = sectionNodes[currentSection]?.textContent?.trim();
            button.classList.toggle("active", button.getAttribute("data-section-label") === current);
          });
        }
        if (Date.now() >= this._manualLinePinUntil) {
          const lines = Array.from(readerEl.querySelectorAll(".setlist-note-line, .setlist-note-cue"));
          if (lines.length > 0) {
            const readerRect = readerEl.getBoundingClientRect();
            const anchorY = readerRect.top + Math.min(96, (readerEl.clientHeight || 240) * 0.28);
            let bestLine = lines[0];
            let bestDist = Infinity;
            for (const ln of lines) {
              const dist = Math.abs(ln.getBoundingClientRect().top - anchorY);
              if (dist < bestDist) {
                bestDist = dist;
                bestLine = ln;
              }
            }
            for (const ln of lines) {
              const isAct = ln === bestLine;
              ln.classList.toggle("active", isAct);
              ln.setAttribute("aria-pressed", isAct ? "true" : "false");
            }
          }
        }
        if (!nextCueButton || !cueButtons.length) return;
        const readerTop = readerEl.getBoundingClientRect().top;
        const currentTop = readerEl.scrollTop;
        const nextCue = cueButtons.find((cue) => {
          const cueTop = cue.getBoundingClientRect().top - readerTop + currentTop;
          return cueTop > currentTop + 3;
        }) || cueButtons[cueButtons.length - 1];
        const nextIndex = cueButtons.indexOf(nextCue);
        const cueTop = nextCue.getBoundingClientRect().top - readerTop + currentTop;
        const seconds = Math.max(0, Math.ceil((cueTop - currentTop) / 18));
        nextCueButton.dataset.cueIndex = String(nextIndex);
        nextCueButton.textContent = `NEXT CUE: ${nextCue.textContent?.trim() || "Cue"} · ~${seconds}s`;
      };
      readerEl.addEventListener("scroll", updateCueCountdown, { passive: true });
      updateCueCountdown();
      nextCueButton?.addEventListener("click", () => {
        const index = Number(nextCueButton.dataset.cueIndex) || 0;
        cueButtons[index]?.scrollIntoView?.({ behavior: "smooth", block: "center" });
        cueButtons[index]?.click();
      });
      this._backdrop
        .querySelectorAll("[data-section-label]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const label = btn.getAttribute("data-section-label");
            const target = Array.from(
              readerEl.querySelectorAll(".setlist-note-section"),
            ).find((sec) => sec.textContent?.trim() === label);
            target?.click();
          });
        });
      const pauseOnTouch = () => {
        if (this._autoScrollActive) this._stopAutoScroll();
      };
      readerEl.addEventListener("pointerdown", pauseOnTouch, { passive: true });
      readerEl.addEventListener("touchstart", pauseOnTouch, { passive: true });
    }

    // Stage Mode reader controls (always unlocked during live gigs): TR-, TR+, AUTO, SHARE
    const applyChartTranspose = (nextTr) => {
      const active = setlistStore.getActiveSong();
      if (!active) return;
      this._chartTranspose = Math.max(-6, Math.min(6, nextTr));
      const readout = this._backdrop?.querySelector("#setlist-tr-readout");
      if (readout) {
        readout.textContent = `TR ${this._chartTranspose > 0 ? `+${this._chartTranspose}` : this._chartTranspose}`;
      }
      const saveTrBtn = this._backdrop?.querySelector("#btn-setlist-save-tr");
      if (saveTrBtn) {
        saveTrBtn.hidden = this._chartTranspose === 0;
      }
      const targetReader = this._backdrop?.querySelector("#setlist-notes-reader");
      if (targetReader) {
        const prevScroll = targetReader.scrollTop;
        targetReader.innerHTML = formatSetlistNotesHtml(
          transposeChartText(active.notes, this._chartTranspose),
        );
        targetReader.scrollTop = prevScroll;
        bindReaderSections(targetReader);
      }
    };
    this._backdrop
      .querySelector("#btn-setlist-tr-down")
      ?.addEventListener("click", () => applyChartTranspose(this._chartTranspose - 1));
    this._backdrop
      .querySelector("#btn-setlist-tr-up")
      ?.addEventListener("click", () => applyChartTranspose(this._chartTranspose + 1));
    this._backdrop
      .querySelector("#btn-setlist-save-tr")
      ?.addEventListener("click", () => {
        if (isStageLocked()) return;
        const active = setlistStore.getActiveSong();
        if (!active || this._chartTranspose === 0) return;
        const shift = this._chartTranspose;
        const transposedNotes = transposeChartText(active.notes, shift);
        let nextKey = active.key || "";
        if (nextKey) {
          nextKey = transposeChartText(nextKey, shift).trim();
        }
        setlistStore.updateSong(active.id, {
          notes: transposedNotes,
          ...(nextKey ? { key: nextKey } : {}),
        });
        this._chartTranspose = 0;
        this._renderContents();
        this._flashSavedIndicator();
      });

    const autoBtn = this._backdrop.querySelector("#btn-setlist-autoscroll");
    autoBtn?.addEventListener("click", () => {
      const targetReader = this._backdrop?.querySelector("#setlist-notes-reader");
      if (!targetReader) return;
      if (this._autoScrollActive) {
        this._stopAutoScroll();
        return;
      }
      this._autoScrollActive = true;
      this._autoScrollLastTs = 0;
      autoBtn.classList.add("active");
      autoBtn.setAttribute("aria-pressed", "true");
      const step = (ts) => {
        if (!this._autoScrollActive || !this.isOpen) return;
        const r = this._backdrop?.querySelector("#setlist-notes-reader");
        if (!r) {
          this._stopAutoScroll();
          return;
        }
        if (this._autoScrollLastTs === 0) {
          this._autoScrollLastTs = ts;
        }
        const dtSec = Math.min(0.1, Math.max(0, (ts - this._autoScrollLastTs) / 1000));
        this._autoScrollLastTs = ts;
        const maxScroll = Math.max(0, r.scrollHeight - r.clientHeight);
        if (maxScroll <= 0 || r.scrollTop >= maxScroll - 0.5) {
          this._stopAutoScroll();
          return;
        }
        r.scrollTop = Math.min(maxScroll, r.scrollTop + dtSec * 18);
        this._autoScrollRaf = requestAnimationFrame(step);
      };
      this._autoScrollRaf = requestAnimationFrame(step);
    });

    const shareBtn = this._backdrop.querySelector("#btn-setlist-share-chart");
    shareBtn?.addEventListener("click", async () => {
      const active = setlistStore.getActiveSong();
      if (!active) return;
      const chart = transposeChartText(active.notes || "", this._chartTranspose);
      const trLabel =
        this._chartTranspose !== 0
          ? ` [TR ${this._chartTranspose > 0 ? `+${this._chartTranspose}` : this._chartTranspose}]`
          : "";
      const text = `${active.title} (${active.key || "C"})${trLabel}\n\n${chart}`;
      const flashCopied = () => {
        if (!shareBtn) return;
        shareBtn.textContent = "COPIED";
        if (this._shareFlashTimer) clearTimeout(this._shareFlashTimer);
        this._shareFlashTimer = setTimeout(() => {
          if (shareBtn.isConnected) shareBtn.textContent = "SHARE";
          this._shareFlashTimer = null;
        }, 1500);
      };
      try {
        if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
          await navigator.share({ title: active.title, text });
          return;
        }
      } catch (err) {
        if (err && typeof err === "object" && "name" in err && err.name === "AbortError") {
          return;
        }
      }
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          flashCopied();
        }
      } catch {
        // Ignore clipboard errors in restricted contexts
      }
    });

    this._backdrop
      .querySelector("#btn-setlist-print-sheet")
      ?.addEventListener("click", async () => {
        if (setlistStore.songs.length === 0) return;
        try {
          const stamp = new Date().toISOString().slice(0, 10);
          const filename = `soundgig-gig-sheet-${stamp}.html`;
          const blob = new Blob([buildPrintableGigSheetHtml(setlistStore.songs)], {
            type: "text/html;charset=utf-8",
          });
          const exportedTarget = await downloadBlob(filename, blob);
          const location =
            typeof exportedTarget === "string" && exportedTarget.includes("/")
              ? exportedTarget
              : filename;
          await CustomModal.alert("Gig Sheet Exported", `Saved to:\n${location}`);
        } catch (err) {
          await CustomModal.alert(
            "Export Failed",
            `Could not export gig sheet: ${err?.message || "error"}`,
          );
        }
      });

    this._backdrop
      .querySelector("#btn-setlist-export")
      ?.addEventListener("click", async () => {
        if (setlistStore.songs.length === 0) return;
        try {
          const stamp = new Date().toISOString().slice(0, 10);
          const filename = `soundgig-setlist-${stamp}.json`;
          const blob = new Blob([setlistStore.exportJson()], {
            type: "application/json",
          });
          const exportedTarget = await downloadBlob(filename, blob);
          const location =
            typeof exportedTarget === "string" && exportedTarget.includes("/")
              ? exportedTarget
              : filename;
          await CustomModal.alert("Setlist Exported", `Saved to:\n${location}`);
        } catch (err) {
          await CustomModal.alert(
            "Export Failed",
            `Could not export setlist: ${err?.message || "error"}`,
          );
        }
      });

    const importFileInput = this._backdrop.querySelector("#setlist-import-file");
    this._backdrop
      .querySelector("#btn-setlist-import")
      ?.addEventListener("click", () => {
        if (isStageLocked()) return;
        importFileInput?.click();
      });
    importFileInput?.addEventListener("change", async (e) => {
      if (isStageLocked()) {
        e.target.value = "";
        return;
      }
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const result = setlistStore.importJson(text, { mode: "replace" });
        if (!result.ok) {
          await CustomModal.alert("Import Setlist Failed", result.error || "Invalid setlist file.");
          return;
        }
        this._searchQuery = "";
        this._confirmDeleteId = null;
        this._renderContents();
        this._flashSavedIndicator();
      } catch {
        await CustomModal.alert("Import Setlist Failed", "Could not read the selected file.");
      } finally {
        e.target.value = "";
      }
    });

    this._backdrop
      .querySelector("#btn-setlist-prev")
      ?.addEventListener("click", () => {
        if (setlistStore.songs.length === 0) return;
        const prevIdx =
          (setlistStore.activeIndex - 1 + setlistStore.songs.length) %
          setlistStore.songs.length;
        this.recallIndex(prevIdx);
        animateDirectionalSlide(
          this._backdrop?.querySelector(".setlist-now-title"),
          -1,
          "setlist-now-title",
        );
      });

    this._backdrop
      .querySelector("#btn-setlist-next")
      ?.addEventListener("click", () => {
        if (setlistStore.songs.length === 0) return;
        const nextIdx = (setlistStore.activeIndex + 1) % setlistStore.songs.length;
        this.previewRecallIndex(nextIdx);
      });

    const searchInput = this._backdrop.querySelector("#setlist-search-input");
    searchInput?.addEventListener("input", (e) => {
      this._searchQuery = e.target.value || "";
      const pos = e.target.selectionStart ?? this._searchQuery.length;
      this._renderContents();
      const refreshed = this._backdrop?.querySelector("#setlist-search-input");
      if (refreshed) {
        refreshed.focus();
        refreshed.setSelectionRange?.(pos, pos);
      }
    });

    this._backdrop.querySelectorAll(".setlist-song-select").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (this._suppressNextRowClick) {
          this._suppressNextRowClick = false;
          return;
        }
        const idx = Number.parseInt(btn.getAttribute("data-song-idx") || "-1", 10);
        if (idx >= 0) this.recallIndex(idx);
      });
    });

    this._backdrop.querySelectorAll(".setlist-song-meta-row").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target?.closest?.(".setlist-row-actions")) return;
        if (this._suppressNextRowClick) {
          this._suppressNextRowClick = false;
          return;
        }
        const idx = Number.parseInt(row.getAttribute("data-song-idx") || "-1", 10);
        if (idx >= 0) this.recallIndex(idx);
      });
    });

    const resizerEl = this._backdrop.querySelector("#setlist-pane-resizer");
    const bodyEl = this._backdrop.querySelector(".setlist-drawer-body");
    const songsPaneEl = this._backdrop.querySelector(".setlist-songs-pane");
    if (resizerEl && bodyEl && songsPaneEl) {
      let dragPointerId = null;
      let startX = 0;
      let startW = 0;
      const clampPaneWidth = (rawW) => {
        const bodyW = bodyEl.getBoundingClientRect().width;
        const maxW = bodyW > 0
          ? Math.max(220, Math.min(480, Math.floor(bodyW * 0.55)))
          : 480;
        return Math.round(Math.max(160, Math.min(maxW, rawW)));
      };
      const applyWidth = (nextW) => {
        if (nextW === null) {
          this._sidePaneWidth = null;
          bodyEl.style.removeProperty("--setlist-side-w");
          this._saveSidePaneWidth(null);
          return;
        }
        const clamped = clampPaneWidth(nextW);
        this._sidePaneWidth = clamped;
        bodyEl.style.setProperty("--setlist-side-w", `${clamped}px`);
      };
      const finishResize = (ev) => {
        if (dragPointerId === null || (ev && ev.pointerId !== dragPointerId)) return;
        dragPointerId = null;
        this._isResizingPane = false;
        bodyEl.classList.remove("is-resizing");
        resizerEl.classList.remove("is-resizing");
        this._saveSidePaneWidth(this._sidePaneWidth);
      };
      resizerEl.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        dragPointerId = ev.pointerId;
        startX = ev.clientX;
        startW = songsPaneEl.getBoundingClientRect().width;
        this._isResizingPane = true;
        bodyEl.classList.add("is-resizing");
        resizerEl.classList.add("is-resizing");
        resizerEl.setPointerCapture?.(ev.pointerId);
      });
      resizerEl.addEventListener("pointermove", (ev) => {
        if (dragPointerId === null || ev.pointerId !== dragPointerId) return;
        ev.preventDefault();
        applyWidth(startW + (ev.clientX - startX));
      });
      resizerEl.addEventListener("pointerup", finishResize);
      resizerEl.addEventListener("pointercancel", finishResize);
      resizerEl.addEventListener("dblclick", () => applyWidth(null));
      resizerEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Home") {
          ev.preventDefault();
          applyWidth(null);
        } else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
          ev.preventDefault();
          const current =
            this._sidePaneWidth ?? songsPaneEl.getBoundingClientRect().width;
          const delta = ev.key === "ArrowRight" ? 16 : -16;
          applyWidth(current + delta);
          this._saveSidePaneWidth(this._sidePaneWidth);
        }
      });
    }

    this._backdrop.querySelectorAll("[data-move-up]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (isStageLocked()) return;
        const id = btn.getAttribute("data-move-up");
        if (id && setlistStore.moveSong(id, -1)) {
          this._lastMovedSongId = id;
          this._renderContents();
        }
      });
    });

    this._backdrop.querySelectorAll("[data-move-down]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (isStageLocked()) return;
        const id = btn.getAttribute("data-move-down");
        if (id && setlistStore.moveSong(id, 1)) {
          this._lastMovedSongId = id;
          this._renderContents();
        }
      });
    });

    this._backdrop.querySelectorAll("[data-del-song]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (isStageLocked()) return;
        const id = btn.getAttribute("data-del-song");
        if (!id) return;
        if (this._confirmDeleteId === id) {
          this._confirmDeleteId = null;
          if (this._confirmDeleteTimer) {
            clearTimeout(this._confirmDeleteTimer);
            this._confirmDeleteTimer = null;
          }
          saveAutoGigBackupBeforeRiskyChange();
          if (setlistStore.removeSong(id)) this._renderContents();
          return;
        }
        this._confirmDeleteId = id;
        if (this._confirmDeleteTimer) clearTimeout(this._confirmDeleteTimer);
        this._confirmDeleteTimer = setTimeout(() => {
          this._confirmDeleteId = null;
          this._confirmDeleteTimer = null;
          if (this.isOpen) this._renderContents();
        }, 3000);
        this._renderContents();
      });
    });

    // Inline Song Metadata Editor bindings
    const titleInput = this._backdrop.querySelector("#setlist-edit-title");
    titleInput?.addEventListener("input", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      const val = titleInput.value.trim();
      if (active && val) {
        const updated = setlistStore.updateSong(active.id, { title: val });
        if (updated) {
          this._syncActiveDisplays(updated);
          this._flashSavedIndicator();
        }
      }
    });

    const keyInput = this._backdrop.querySelector("#setlist-edit-key");
    keyInput?.addEventListener("input", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (active) {
        const updated = setlistStore.updateSong(active.id, { key: keyInput.value });
        if (updated) {
          this._syncActiveDisplays(updated);
          this._flashSavedIndicator();
        }
      }
    });

    const bpmInput = this._backdrop.querySelector("#setlist-edit-bpm");
    bpmInput?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (active) {
        const raw = bpmInput.value.trim();
        const bpm = raw === "" ? null : Number(raw);
        const updated = setlistStore.updateSong(active.id, { bpm });
        if (updated) {
          bpmInput.value = updated.bpm ?? "";
          this._syncActiveDisplays(updated);
          this._flashSavedIndicator();
        }
      }
    });

    const bankSel = this._backdrop.querySelector("#setlist-edit-bank");
    bankSel?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (active) {
        const updated = setlistStore.updateSong(active.id, {
          bank: bankSel.value,
          patchId: "",
          patchName: "",
        });
        if (updated) {
          this._populateSlotOptions(updated.bank, updated.slot);
          const patchSel = this._backdrop?.querySelector("#setlist-edit-patch");
          if (patchSel) {
            const rigOpt = patchSel.querySelector('option[value=""]');
            if (rigOpt) {
              rigOpt.textContent = `Use Linked Rig (${updated.bank}${updated.slot})`;
            }
            patchSel.value = "";
          }
          try {
            registrationManager.recallSlot?.(updated.bank, updated.slot);
          } catch {
            // Slot may be empty
          }
          this.onRecall?.(updated);
          this._syncActiveDisplays(updated);
          this._flashSavedIndicator();
        }
      }
    });

    const slotSel = this._backdrop.querySelector("#setlist-edit-slot");
    slotSel?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (active) {
        const updated = setlistStore.updateSong(active.id, {
          slot: Number(slotSel.value),
          patchId: "",
          patchName: "",
        });
        if (updated) {
          const patchSel = this._backdrop?.querySelector("#setlist-edit-patch");
          if (patchSel) {
            const rigOpt = patchSel.querySelector('option[value=""]');
            if (rigOpt) {
              rigOpt.textContent = `Use Linked Rig (${updated.bank}${updated.slot})`;
            }
            patchSel.value = "";
          }
          try {
            registrationManager.recallSlot?.(updated.bank, updated.slot);
          } catch {
            // Slot may be empty
          }
          this.onRecall?.(updated);
          this._syncActiveDisplays(updated);
          this._flashSavedIndicator();
        }
      }
    });

    const patchSel = this._backdrop.querySelector("#setlist-edit-patch");
    patchSel?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (active) {
        const val = patchSel.value || "";
        const selectedOpt = patchSel.selectedOptions?.[0];
        const patchName = val ? selectedOpt?.textContent?.trim() || val : "";
        const updated = setlistStore.updateSong(active.id, {
          patchId: val,
          patchName,
        });
        if (updated) {
          if (updated.patchId) {
            try {
              const applyPatch =
                this.onApplyPatch ||
                ((id) => getComponent("gigHud")?.applySelectedSound?.(id, { fromSetlist: true }));
              applyPatch(updated.patchId);
            } catch {
              // Ignore
            }
          } else {
            try {
              registrationManager.recallSlot?.(updated.bank, updated.slot);
            } catch {
              // Slot may be empty
            }
          }
          this.onRecall?.(updated);
          this._syncActiveDisplays(updated);
          this._flashSavedIndicator();
        }
      }
    });

    this._backdrop
      .querySelector("#btn-setlist-use-live-patch")
      ?.addEventListener("click", () => {
        if (isStageLocked()) return;
        const active = setlistStore.getActiveSong();
        if (!active) return;
        const ctx = this._captureCurrentRigContext();
        setlistStore.updateSong(active.id, {
          patchId: ctx.patchId || "",
          patchName: ctx.patchName || "",
        });
        this._renderContents();
        this._flashSavedIndicator();
      });

    const trSel = this._backdrop.querySelector("#setlist-edit-transpose");
    trSel?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (active) {
        const tr = Number(trSel.value) || 0;
        const updated = setlistStore.updateSong(active.id, { transpose: tr });
        if (updated) {
          try {
            getComponent("virtualKeyboard")?.setTranspose?.(updated.transpose);
          } catch {
            // Ignore if keyboard not mounted
          }
          this._syncActiveDisplays(updated);
          this._flashSavedIndicator();
        }
      }
    });

    this._backdrop
      .querySelector("#btn-setlist-sync-rig")
      ?.addEventListener("click", () => {
        if (isStageLocked()) return;
        const active = setlistStore.getActiveSong();
        if (!active) return;
        const ctx = this._captureCurrentRigContext();
        setlistStore.updateSong(active.id, {
          bank: ctx.bank,
          slot: ctx.slot,
          patchId: "",
          patchName: "",
          transpose: ctx.transpose,
          ...(ctx.bpm ? { bpm: ctx.bpm } : {}),
        });
        this._renderContents();
        this._flashSavedIndicator();
      });

    // Font size controls
    const applyFontSize = (nextPx) => {
      this._notesFontPx = Math.max(12, Math.min(24, nextPx));
      this._saveFontPx();
      const target =
        this._backdrop?.querySelector("#setlist-notes-textarea") ||
        this._backdrop?.querySelector("#setlist-notes-reader");
      if (target) target.style.fontSize = `${this._notesFontPx}px`;
    };
    this._backdrop
      .querySelector("#btn-setlist-font-down")
      ?.addEventListener("click", () => applyFontSize(this._notesFontPx - 2));
    this._backdrop
      .querySelector("#btn-setlist-font-up")
      ?.addEventListener("click", () => applyFontSize(this._notesFontPx + 2));

    // Quick-insert section chips
    const notesEl = /** @type {HTMLTextAreaElement | null} */ (
      this._backdrop.querySelector("#setlist-notes-textarea")
    );
    this._backdrop.querySelectorAll("[data-insert-chip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (isStageLocked()) return;
        if (!notesEl) return;
        const active = setlistStore.getActiveSong();
        if (!active) return;
        const chip = btn.getAttribute("data-insert-chip") || "";
        const prefix = notesEl.value && !notesEl.value.endsWith("\n") ? "\n" : "";
        const suffix = chip.startsWith("[") ? "\n" : "";
        notesEl.value = `${notesEl.value}${prefix}${chip}${suffix}`;
        setlistStore.updateSong(active.id, { notes: notesEl.value });
        this._flashSavedIndicator();
        notesEl.focus();
      });
    });

    this._backdrop.querySelectorAll("[data-edit-subtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-edit-subtab");
        if (next === "chart" || next === "rig") {
          this._editSubTab = next;
          this._renderContents();
          animateLcdSwap(
            this._backdrop?.querySelector(".setlist-rig-panel, .setlist-notes-pane, .setlist-notes-editor"),
          );
          const subBar = this._backdrop?.querySelector(".setlist-subtabs");
          syncSlidingTabIndicator(subBar, subBar?.querySelector(".setlist-subtab-btn.active"));
        }
      });
    });

    const backingSel = this._backdrop.querySelector("#setlist-edit-backing-track");
    const fxSel = this._backdrop.querySelector("#setlist-edit-fx-preset");
    const captureFxBtn = this._backdrop.querySelector("#btn-setlist-capture-fx");
    const splitSel = this._backdrop.querySelector("#setlist-edit-split-preset");
    const clickToggle = this._backdrop.querySelector("#setlist-edit-click");

    fxSel?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (!active) return;
      setlistStore.updateSong(active.id, { fxPreset: fxSel.value || "" });
      this._flashSavedIndicator();
      const metaWrap = this._backdrop?.querySelector("#setlist-now-meta");
      const updated = setlistStore.getActiveSong();
      if (metaWrap && updated) metaWrap.innerHTML = this._renderNowMetaHtml(updated);
    });

    captureFxBtn?.addEventListener("click", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (!active) return;
      if (active.fxSnapshot) {
        setlistStore.updateSong(active.id, { fxSnapshot: null });
      } else if (audioCore.fxRack) {
        const snap = captureFxSnapshot(audioCore.fxRack);
        setlistStore.updateSong(active.id, { fxSnapshot: snap });
      }
      this._renderContents();
      this._flashSavedIndicator();
    });

    splitSel?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (!active) return;
      setlistStore.updateSong(active.id, { splitPresetId: splitSel.value || "" });
      this._flashSavedIndicator();
      const metaWrap = this._backdrop?.querySelector("#setlist-now-meta");
      const updated = setlistStore.getActiveSong();
      if (metaWrap && updated) metaWrap.innerHTML = this._renderNowMetaHtml(updated);
    });

    clickToggle?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (!active) return;
      setlistStore.updateSong(active.id, { clickEnabled: Boolean(clickToggle.checked) });
      this._flashSavedIndicator();
      const metaWrap = this._backdrop?.querySelector("#setlist-now-meta");
      const updated = setlistStore.getActiveSong();
      if (metaWrap && updated) metaWrap.innerHTML = this._renderNowMetaHtml(updated);
    });
    const playBackingBtn = this._backdrop.querySelector("#btn-setlist-play-backing");
    const stagePlayBackingBtn = this._backdrop.querySelector("#btn-setlist-stage-play-backing");
    const aiPromptEl = this._backdrop.querySelector("#setlist-ai-prompt");
    const aiGenBtn = this._backdrop.querySelector("#btn-setlist-ai-gen");
    const aiStatusEl = this._backdrop.querySelector("#setlist-ai-status");

    backingSel?.addEventListener("change", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (!active) return;
      const trackId = backingSel.value || "";
      const trk = (mediaPlayer.playlist || []).find((t) => t.id === trackId);
      setlistStore.updateSong(active.id, {
        backingTrackId: trackId,
        backingTrackName: trk?.name || "",
      });
      if (playBackingBtn) playBackingBtn.disabled = !trackId;
      this._flashSavedIndicator();
    });

    const toggleLinkedTrack = () => {
      const active = setlistStore.getActiveSong();
      if (!active?.backingTrackId) return;
      if (mediaPlayer.current?.id === active.backingTrackId && mediaPlayer.isPlaying) {
        mediaPlayer.pause();
      } else {
        mediaPlayer.play(active.backingTrackId);
      }
    };
    playBackingBtn?.addEventListener("click", toggleLinkedTrack);
    stagePlayBackingBtn?.addEventListener("click", toggleLinkedTrack);

    aiGenBtn?.addEventListener("click", async () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (!active || !notesEl) return;
      aiGenBtn.disabled = true;
      aiGenBtn.classList.add("is-generating");
      if (aiStatusEl) aiStatusEl.textContent = "Generating chart...";
      try {
        const promptText = aiPromptEl?.value?.trim() || "";
        const res = await generateChordChart({
          title: active.title,
          key: active.key || "",
          prompt: promptText,
          style: promptText || "pop",
        });
        notesEl.value = res.text;
        animateLcdSwap(notesEl);
        const meta = extractChartMetadata(res.text);
        const patch = { notes: res.text };
        if (!active.key && meta.key) {
          patch.key = meta.key;
          const keyInput = this._backdrop?.querySelector("#setlist-edit-key");
          if (keyInput) keyInput.value = meta.key;
        }
        if (!active.bpm && meta.bpm) {
          patch.bpm = meta.bpm;
          const bpmInput = this._backdrop?.querySelector("#setlist-edit-bpm");
          if (bpmInput) bpmInput.value = String(meta.bpm);
        }
        const updated = setlistStore.updateSong(active.id, patch);
        if (updated) this._syncActiveDisplays(updated);
        this._flashSavedIndicator();
        if (aiStatusEl) aiStatusEl.textContent = res.note;
      } finally {
        aiGenBtn.disabled = false;
        aiGenBtn.classList.remove("is-generating");
      }
    });

    notesEl?.addEventListener("input", () => {
      if (isStageLocked()) return;
      const active = setlistStore.getActiveSong();
      if (active) {
        setlistStore.updateSong(active.id, { notes: notesEl.value });
        this._flashSavedIndicator();
      }
    });

    this._bindPointerReorder();
  }
}

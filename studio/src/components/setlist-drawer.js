/**
 * SoundGig Studio — Live Setlist & Song Notes Slide-Over Drawer (Phase 2)
 *
 * Zero impact on main tab layouts: renders only as an overlay when opened from
 * the Stage Tools drawer, providing giant PREV/NEXT SONG stage buttons,
 * registration/BPM/transpose recall, and plain-text Song Notes / Chord Charts.
 */

import { setlistStore } from "../storage/setlist-store.js";
import { registrationManager } from "./registration-manager.js";
import { getComponent } from "./component-registry.js";
import { sgIcon } from "../utils/icons.js";
import { escapeAttr, escapeHtml } from "../utils/escape-html.js";

export class SetlistDrawer {
  /**
   * @param {{ onRecall?: (song: import("../storage/setlist-store.js").SetlistSong) => void, getContext?: () => { title: string, bank: string, slot: number, bpm: number | null, transpose: number } }} [opts]
   */
  constructor(opts = {}) {
    this.onRecall = opts.onRecall || null;
    this.getContext = opts.getContext || null;
    this.isOpen = false;
    this._backdrop = null;
    this._onKeyDown = (e) => {
      if (e.key === "Escape" && this.isOpen) {
        e.preventDefault();
        this.close();
      }
    };
  }

  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    setlistStore.songs = setlistStore.load();
    this._mount();
    window.addEventListener("keydown", this._onKeyDown);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    window.removeEventListener("keydown", this._onKeyDown);
    if (this._backdrop) {
      this._backdrop.remove();
      this._backdrop = null;
    }
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  /**
   * Recall a setlist song (Registration slot + Transpose + optional callback).
   * @param {number} index
   */
  recallIndex(index) {
    if (index < 0 || index >= setlistStore.songs.length) return;
    setlistStore.activeIndex = index;
    const song = setlistStore.songs[index];
    if (!song) return;

    try {
      registrationManager.currentBank = song.bank;
      registrationManager.recallSlot?.(song.slot);
    } catch {
      // Slot may be empty — still apply transpose & notes cleanly
    }

    try {
      const vk = getComponent("virtualKeyboard");
      vk?.setTranspose?.(song.transpose || 0);
    } catch {
      // Ignore if keyboard not mounted
    }

    this.onRecall?.(song);
    this._renderContents();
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
  }

  _renderContents() {
    if (!this._backdrop) return;
    const songs = setlistStore.songs;
    const active = setlistStore.getActiveSong();
    const activeIdx = setlistStore.activeIndex;

    this._backdrop.innerHTML = `
      <div class="setlist-drawer-panel">
        <div class="setlist-drawer-header">
          <div class="setlist-drawer-title-wrap">
            <span class="setlist-drawer-icon">${sgIcon("music", 14)}</span>
            <h2 class="setlist-drawer-title">LIVE SETLIST &amp; SONG NOTES</h2>
            <span class="setlist-count-pill">${songs.length} SONGS</span>
          </div>
          <div class="setlist-drawer-header-actions">
            <button type="button" class="setlist-btn setlist-btn-primary" id="btn-setlist-add-current">
              ${sgIcon("plus", 12)} ADD CURRENT RIG
            </button>
            <button type="button" class="setlist-btn setlist-btn-close" id="btn-setlist-close" aria-label="Close Setlist">
              ${sgIcon("close", 14)}
            </button>
          </div>
        </div>

        <div class="setlist-stage-transport">
          <button type="button" class="setlist-nav-btn" id="btn-setlist-prev" ${songs.length < 2 ? "disabled" : ""}>
            &laquo; PREV SONG
          </button>
          <div class="setlist-now-playing">
            ${
              active
                ? `<div class="setlist-now-title">${escapeHtml(active.title)}</div>
                   <div class="setlist-now-meta">
                     <span>RIG ${escapeHtml(active.bank)}${active.slot}</span>
                     ${active.bpm ? `<span>${active.bpm} BPM</span>` : ""}
                     <span>TR ${active.transpose > 0 ? `+${active.transpose}` : active.transpose}</span>
                   </div>`
                : `<div class="setlist-now-empty">No songs in setlist — tap ADD CURRENT RIG to start.</div>`
            }
          </div>
          <button type="button" class="setlist-nav-btn setlist-nav-next" id="btn-setlist-next" ${songs.length < 2 ? "disabled" : ""}>
            NEXT SONG &raquo;
          </button>
        </div>

        <div class="setlist-drawer-body">
          <div class="setlist-songs-col" role="list">
            ${
              songs.length === 0
                ? `<div class="setlist-empty-hint">Build your gig order here. Each song saves its Rig slot, BPM, Transpose, and Chord/Stage Notes.</div>`
                : songs
                    .map(
                      (s, i) => `
                  <div class="setlist-song-row ${i === activeIdx ? "active" : ""}" data-song-idx="${i}" role="listitem">
                    <button type="button" class="setlist-song-select" data-song-idx="${i}">
                      <span class="setlist-song-num">${String(i + 1).padStart(2, "0")}</span>
                      <span class="setlist-song-name">${escapeHtml(s.title)}</span>
                      <span class="setlist-song-badge">${escapeHtml(s.bank)}${s.slot}</span>
                    </button>
                    <div class="setlist-row-actions">
                      <button type="button" class="setlist-mini-btn" data-move-up="${escapeAttr(s.id)}" aria-label="Move up" ${i === 0 ? "disabled" : ""}>▲</button>
                      <button type="button" class="setlist-mini-btn" data-move-down="${escapeAttr(s.id)}" aria-label="Move down" ${i === songs.length - 1 ? "disabled" : ""}>▼</button>
                      <button type="button" class="setlist-mini-btn setlist-mini-del" data-del-song="${escapeAttr(s.id)}" aria-label="Delete song">${sgIcon("close", 11)}</button>
                    </div>
                  </div>
                `,
                    )
                    .join("")
            }
          </div>

          <div class="setlist-notes-col">
            <label class="setlist-notes-label" for="setlist-notes-textarea">
              SONG NOTES / CHORD CHART ${active ? `— ${escapeHtml(active.title)}` : ""}
            </label>
            <textarea
              id="setlist-notes-textarea"
              class="setlist-notes-textarea"
              placeholder="Intro: Gmaj7 - Em7 - Bm7 - D&#10;Cue: Bring strings up on chorus..."
              ${active ? "" : "disabled"}
            >${active ? escapeHtml(active.notes) : ""}</textarea>
          </div>
        </div>
      </div>
    `;

    this._bindEvents();
  }

  _bindEvents() {
    if (!this._backdrop) return;

    this._backdrop
      .querySelector("#btn-setlist-close")
      ?.addEventListener("click", () => this.close());

    this._backdrop
      .querySelector("#btn-setlist-add-current")
      ?.addEventListener("click", () => {
        const ctx = this.getContext?.() || {
          title: `Song ${setlistStore.songs.length + 1}`,
          bank: registrationManager.currentBank || "A",
          slot: registrationManager.currentSlot || 1,
          bpm: null,
          transpose: getComponent("virtualKeyboard")?.transposeSemitones || 0,
        };
        setlistStore.addSong(ctx);
        this._renderContents();
      });

    this._backdrop
      .querySelector("#btn-setlist-prev")
      ?.addEventListener("click", () => {
        if (setlistStore.songs.length === 0) return;
        const prevIdx =
          (setlistStore.activeIndex - 1 + setlistStore.songs.length) %
          setlistStore.songs.length;
        this.recallIndex(prevIdx);
      });

    this._backdrop
      .querySelector("#btn-setlist-next")
      ?.addEventListener("click", () => {
        if (setlistStore.songs.length === 0) return;
        const nextIdx = (setlistStore.activeIndex + 1) % setlistStore.songs.length;
        this.recallIndex(nextIdx);
      });

    this._backdrop.querySelectorAll(".setlist-song-select").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number.parseInt(btn.getAttribute("data-song-idx") || "-1", 10);
        if (idx >= 0) this.recallIndex(idx);
      });
    });

    this._backdrop.querySelectorAll("[data-move-up]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-move-up");
        if (id && setlistStore.moveSong(id, -1)) this._renderContents();
      });
    });

    this._backdrop.querySelectorAll("[data-move-down]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-move-down");
        if (id && setlistStore.moveSong(id, 1)) this._renderContents();
      });
    });

    this._backdrop.querySelectorAll("[data-del-song]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-del-song");
        if (id && setlistStore.removeSong(id)) this._renderContents();
      });
    });

    const notesEl = /** @type {HTMLTextAreaElement | null} */ (
      this._backdrop.querySelector("#setlist-notes-textarea")
    );
    notesEl?.addEventListener("input", () => {
      const active = setlistStore.getActiveSong();
      if (active) {
        setlistStore.updateSong(active.id, { notes: notesEl.value });
      }
    });
  }
}

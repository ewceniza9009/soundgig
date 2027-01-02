// @ts-check
/**
 * Friendly unexpected-shutdown recovery report.
 * Shows what was recovered, missing linked assets, and Keep / Restore / Export / Clear actions.
 */

import "../css/crash-recovery.css";
import { setlistStore } from "../storage/setlist-store.js";
import { mediaPlayer } from "../audio/media-player-engine.js";
import { getComponent } from "./component-registry.js";
import { CustomModal } from "./custom-modal.js";
import { escapeHtml } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";
import { buildCrashRecoverySummary } from "../utils/crash-recovery.js";
import { hasAutoGigBackup, restoreAutoGigBackup } from "../storage/auto-gig-backup.js";
import { patchStorage } from "../storage/patch-storage-manager.js";
import { resolveMissingSetlistAssets } from "../utils/patch-asset-resolver.js";

export class CrashRecoveryModal {
  constructor() {
    this.isOpen = false;
    /** @type {HTMLElement | null} */
    this._el = null;
    /** @type {Array<{ id?: string, name?: string }>} */
    this._savedCustomPatches = [];
    /** @type {((event: KeyboardEvent) => void) | null} */
    this._onKeyDown = null;
  }

  _missingAssets() {
    const songs = setlistStore.load();
    const groups =
      getComponent("gigHud")?.getPerformancePresetGroups?.() || [];
    const mountedPatches =
      getComponent("multiLayerConsole")?.customPatchBrowser?.patches || [];
    const savedPatches =
      Array.isArray(mountedPatches) && mountedPatches.length > 0
        ? mountedPatches
        : this._savedCustomPatches || [];
    return resolveMissingSetlistAssets(songs, {
      groups,
      savedPatches,
      playlist: mediaPlayer.playlist,
    });
  }

  /**
   * @param {any} restoredSession
   */
  _render(restoredSession) {
    if (!this._el) return;
    const summary = buildCrashRecoverySummary(
      restoredSession,
      setlistStore.load().length,
      this._missingAssets(),
    );
    const missing = summary.missingAssets;
    const extraCount = Math.max(0, missing.length - 8);
    const body = this._el.querySelector(".crash-recovery-body");
    if (!body) return;
    body.innerHTML = `
      <div class="crash-recovery-summary">
        <div class="crash-recovery-card-title">SESSION SNAPSHOT</div>
        <div class="crash-recovery-stat-row">
          <span>SOUND</span>
          <strong>${escapeHtml(summary.sound)}</strong>
        </div>
        <div class="crash-recovery-stat-row">
          <span>LAYERS</span>
          <strong>${summary.layers} active</strong>
        </div>
        <div class="crash-recovery-stat-row">
          <span>SPLIT</span>
          <strong>${escapeHtml(summary.split)}</strong>
        </div>
        <div class="crash-recovery-stat-row">
          <span>SETLIST</span>
          <strong>${summary.setlistCount} ${summary.setlistCount === 1 ? "song" : "songs"}</strong>
        </div>
      </div>
      <div class="crash-recovery-assets">
        <div class="crash-recovery-card-title">LINKED ASSETS</div>
        ${
          missing.length
            ? missing
                .slice(0, 8)
                .map(
                  (item) =>
                    `<div class="crash-recovery-asset-item"><span class="crash-asset-tag">${item.type === "patch" ? "PATCH" : "TRACK"}</span><span class="crash-asset-label">${escapeHtml(item.label)}</span></div>`,
                )
                .join("") +
              (extraCount > 0
                ? `<div class="crash-recovery-asset-more">+${extraCount} more missing</div>`
                : "")
            : `<div class="crash-recovery-assets-ok">${sgIcon("check", 12)} All linked Setlist patches and tracks are ready.</div>`
        }
      </div>
    `;
  }

  /**
   * @param {{ restoredSession?: any, wasCrashed?: boolean }} [options]
   */
  open({ restoredSession = null, wasCrashed = false } = {}) {
    if (this.isOpen || !wasCrashed) return;
    if (!this._el) {
      const el = document.createElement("div");
      el.className = "crash-recovery-backdrop";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-label", "Previous gig recovered");
      el.innerHTML = `
        <div class="crash-recovery-dialog">
          <div class="crash-recovery-header">
            <div class="crash-recovery-header-top">
              <span class="crash-recovery-badge">${sgIcon("shield", 12)} RECOVERY</span>
              <button type="button" class="crash-recovery-close" aria-label="Close recovery dialog">${sgIcon("close", 14)}</button>
            </div>
            <h2>${restoredSession ? "Previous gig recovered" : "Recovery incomplete"}</h2>
            <p>${restoredSession ? "SoundGig restored your working session after an unexpected shutdown." : "A previous shutdown was detected, but no valid working session was available."}</p>
          </div>
          <div class="crash-recovery-body"></div>
          <div class="crash-recovery-actions">
            <button type="button" class="crash-btn-secondary" data-crash-action="restore-last">RESTORE LAST GIG</button>
            <button type="button" class="crash-btn-secondary" data-crash-action="export">EXPORT REPORT</button>
            <button type="button" class="crash-btn-danger" data-crash-action="clear">CLEAR RECOVERY</button>
            <button type="button" class="crash-btn-primary" data-crash-action="keep">KEEP RECOVERED GIG</button>
          </div>
        </div>
      `;
      document.body.appendChild(el);
      this._el = el;
      el.addEventListener("click", (e) => {
        if (e.target === el) this.close();
      });
      el.querySelector(".crash-recovery-close")?.addEventListener("click", () => this.close());
      el.querySelector('[data-crash-action="keep"]')?.addEventListener("click", () => this.close());
      el.querySelector('[data-crash-action="restore-last"]')?.addEventListener("click", async () => {
        const confirmed = await CustomModal.confirm(
          "Restore Last Gig",
          "Replace the recovered session with the latest automatic gig snapshot and reload?",
        );
        if (!confirmed) return;
        restoreAutoGigBackup();
      });
      el.querySelector('[data-crash-action="export"]')?.addEventListener("click", () => {
        const report = {
          schema: "soundgig-crash-report-v1",
          exportedAt: new Date().toISOString(),
          session: (() => { try { return JSON.parse(localStorage.getItem("soundgig_session_v1") || "null"); } catch { return null; } })(),
          missingAssets: this._missingAssets(),
          crashLog: (() => { try { return JSON.parse(localStorage.getItem("soundgig_crash_log") || "[]"); } catch { return []; } })(),
        };
        const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `SoundGig-Crash-Report-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      el.querySelector('[data-crash-action="clear"]')?.addEventListener("click", async () => {
        const confirmed = await CustomModal.confirm(
          "Clear Recovery",
          "Remove the recovered working session and reload? Setlist and Rig storage remain.",
        );
        if (!confirmed) return;
        try {
          localStorage.removeItem("soundgig_session_v1");
        } catch {}
        window.location.reload();
      });
    }

    const restoreBtn = this._el.querySelector('[data-crash-action="restore-last"]');
    if (restoreBtn instanceof HTMLButtonElement) {
      restoreBtn.disabled = !hasAutoGigBackup();
    }

    this.isOpen = true;
    this._el.classList.add("open");
    this._onKeyDown = (event) => {
      if (event.key === "Escape") this.close();
    };
    window.addEventListener("keydown", this._onKeyDown);

    this._render(restoredSession);
    patchStorage
      .getAllPatches()
      .then((all) => {
        if (Array.isArray(all)) {
          this._savedCustomPatches = all;
          if (this.isOpen) this._render(restoredSession);
        }
      })
      .catch(() => {});
    mediaPlayer.restore().then(() => {
      if (this.isOpen) this._render(restoredSession);
    }).catch(() => {});
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._el?.classList.remove("open");
    if (this._onKeyDown) {
      window.removeEventListener("keydown", this._onKeyDown);
      this._onKeyDown = null;
    }
  }
}

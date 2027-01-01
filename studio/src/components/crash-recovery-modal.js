// @ts-check
/**
 * Friendly unexpected-shutdown recovery report.
 * Shows what was recovered, missing linked assets, and Keep / Clear Recovery.
 */

import "../css/crash-recovery.css";
import { setlistStore } from "../storage/setlist-store.js";
import { mediaPlayer } from "../audio/media-player-engine.js";
import { getComponent } from "./component-registry.js";
import { CustomModal } from "./custom-modal.js";
import { escapeHtml } from "../utils/escape-html.js";
import { buildCrashRecoverySummary } from "../utils/crash-recovery.js";
import { hasAutoGigBackup, restoreAutoGigBackup } from "../storage/auto-gig-backup.js";

export class CrashRecoveryModal {
  constructor() {
    this.isOpen = false;
    this._el = null;
  }

  _missingAssets() {
    const songs = setlistStore.load();
    const groups =
      getComponent("gigHud")?.getPerformancePresetGroups?.() || [];
    const savedPatches =
      getComponent("multiLayerConsole")?.customPatchBrowser?.patches || [];
    const missing = [];
    for (const song of songs) {
      if (song.patchId) {
        const foundGroup = groups.some((group) =>
          Array.isArray(group?.items)
            ? group.items.some((item) => item?.id === song.patchId)
            : false,
        );
        const foundCustom =
          song.patchId.startsWith("custom:") &&
          savedPatches.some((p) => `custom:${p?.id}` === song.patchId);
        if (!foundGroup && !foundCustom) {
          missing.push({
            type: "patch",
            label: song.patchName || song.patchId,
          });
        }
      }
      if (
        song.backingTrackId &&
        !mediaPlayer.playlist.some((track) => track.id === song.backingTrackId)
      ) {
        missing.push({
          type: "track",
          label: song.backingTrackName || song.backingTrackId,
        });
      }
    }
    return missing;
  }

  _render(restoredSession) {
    if (!this._el) return;
    const summary = buildCrashRecoverySummary(
      restoredSession,
      setlistStore.load().length,
      this._missingAssets(),
    );
    const missing = summary.missingAssets;
    const body = this._el.querySelector(".crash-recovery-body");
    if (!body) return;
    body.innerHTML = `
      <div class="crash-recovery-summary">
        <span>RECOVERED SOUND</span>
        <strong>${escapeHtml(summary.sound)}</strong>
        <span>LAYERS</span>
        <strong>${summary.layers} active</strong>
        <span>SPLIT</span>
        <strong>${escapeHtml(summary.split)}</strong>
        <span>SETLIST</span>
        <strong>${summary.setlistCount} songs</strong>
      </div>
      <div class="crash-recovery-assets">
        <span>MISSING ASSETS</span>
        ${
          missing.length
            ? missing
                .slice(0, 8)
                .map((item) =>
                  `<div>${item.type === "patch" ? "PATCH" : "TRACK"} · ${escapeHtml(item.label)}</div>`,
                )
                .join("")
            : `<div>None detected in the current Setlist.</div>`
        }
      </div>
    `;
  }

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
            <span>RECOVERY</span>
            <h2>${restoredSession ? "Previous gig recovered" : "Recovery incomplete"}</h2>
            <p>${restoredSession ? "SoundGig restored the working session after an unexpected shutdown." : "A previous shutdown was detected, but no valid working session was available."}</p>
          </div>
          <div class="crash-recovery-body"></div>
          <div class="crash-recovery-actions">
            <button type="button" data-crash-action="restore-last" ${hasAutoGigBackup() ? "" : "disabled"}>RESTORE LAST GIG</button>
            <button type="button" data-crash-action="export">EXPORT CRASH REPORT</button>
            <button type="button" data-crash-action="keep">KEEP RECOVERED GIG</button>
            <button type="button" data-crash-action="clear">CLEAR RECOVERY</button>
          </div>
        </div>
      `;
      document.body.appendChild(el);
      this._el = el;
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
    this.isOpen = true;
    this._el.classList.add("open");
    this._render(restoredSession);
    mediaPlayer.restore().then(() => this._render(restoredSession)).catch(() => {});
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._el?.classList.remove("open");
  }
}

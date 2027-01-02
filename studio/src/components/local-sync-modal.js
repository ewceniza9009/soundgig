// @ts-check
/** Same-Wi-Fi gig transfer UI over the native, PIN/token-protected sync bridge. */

import "../css/local-sync.css";
import { rustBridge } from "../audio/rust-native-bridge.js";
import {
  exportFullGigBackup,
  importFullGigBackup,
  mergeFullGigBackup,
} from "../storage/full-gig-backup.js";
import { applyLiveGigStateRestore } from "../storage/global-history-runtime.js";
import { pushGlobalHistoryState } from "../storage/global-history.js";
import { saveAutoGigBackupBeforeRiskyChange } from "../storage/auto-gig-backup.js";
import { recordSessionEvent } from "../storage/session-timeline.js";
import { CustomModal } from "./custom-modal.js";
import { escapeHtml } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";

const PEERS_KEY = "soundgig_local_sync_peers_v1";

export class LocalSyncModal {
  constructor() {
    this.isOpen = false;
    this._el = null;
    this._pollTimer = null;
    this._pollBusy = false;
    this._pollFailures = 0;
    this._serverInfo = null;
    this._peer = null;
    this._hostedBackupJson = "";
    this._pendingIncomingBackup = "";
    /** @type {"merge" | "replace"} */
    this._importMode = "merge";
  }

  _loadPeers() {
    try {
      const peers = JSON.parse(localStorage.getItem(PEERS_KEY) || "[]");
      return Array.isArray(peers)
        ? peers.filter((peer) => peer && typeof peer.url === "string" && typeof peer.token === "string").slice(0, 8)
        : [];
    } catch {
      return [];
    }
  }

  _savePeer(peer) {
    const peers = [peer, ...this._loadPeers().filter((item) => item.url !== peer.url)].slice(0, 8);
    try { localStorage.setItem(PEERS_KEY, JSON.stringify(peers)); } catch {}
  }

  _render() {
    if (!this._el) {
      const el = document.createElement("div");
      el.className = "sg-sync-backdrop";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-label", "Local Wi-Fi gig sync");
      document.body.appendChild(el);
      el.addEventListener("click", (event) => { if (event.target === el) this.close(); });
      el.addEventListener("keydown", (event) => { if (event.key === "Escape") this.close(); });
      this._el = el;
    }
    const peers = this._loadPeers();
    this._el.innerHTML = `
      <section class="sg-sync-dialog">
        <header class="sg-sync-header">
          <div><span class="sg-sync-eyebrow">SAME WI-FI · PIN + TOKEN</span><h2>GIG SYNC</h2><p>Keep this panel open on both devices during transfer.</p></div>
          <button type="button" class="sg-sync-close" aria-label="Close sync">${sgIcon("close", 14)}</button>
        </header>
        <div class="sg-sync-server">
          <div class="sg-sync-section-title">THIS DEVICE</div>
          <div class="sg-sync-server-row"><strong class="sg-sync-server-state">Server stopped</strong><button type="button" class="sg-sync-server-toggle">START SERVER</button></div>
          <label class="sg-sync-field"><span>PAIRING ADDRESS</span><input class="sg-sync-local-url" readonly value="" aria-label="This device pairing address"></label>
          <label class="sg-sync-field sg-sync-pin-field"><span>ONE-TIME PAIRING PIN</span><output class="sg-sync-pin">------</output></label>
          <p class="sg-sync-hint">Share the address and PIN with the other device. Only private-network peers are accepted.</p>
        </div>
        <div class="sg-sync-peer">
          <div class="sg-sync-section-title">OTHER DEVICE</div>
          <label class="sg-sync-field"><span>SAVED PEER</span>
            <select class="sg-sync-peer-select" aria-label="Saved sync peer">
              <option value="">Pair a device…</option>
              ${peers.map((peer) => `<option value="${escapeHtml(peer.url)}">${escapeHtml(peer.label || peer.url)}</option>`).join("")}
            </select>
          </label>
          <div class="sg-sync-pair-fields">
            <label class="sg-sync-field"><span>PEER ADDRESS</span><input class="sg-sync-peer-url" inputmode="url" autocomplete="url" placeholder="http://192.168.1.20:41000"></label>
            <label class="sg-sync-field"><span>PEER PIN</span><input class="sg-sync-peer-pin" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit PIN"></label>
            <button type="button" class="sg-sync-pair-btn">PAIR DEVICE</button>
          </div>
          <div class="sg-sync-mode-row" role="group" aria-label="Incoming backup import mode">
            <button type="button" class="sg-sync-mode-btn ${this._importMode === "merge" ? "active" : ""}" data-sync-import-mode="merge" aria-pressed="${this._importMode === "merge"}">MERGE (KEEP LOCAL)</button>
            <button type="button" class="sg-sync-mode-btn ${this._importMode === "replace" ? "active" : ""}" data-sync-import-mode="replace" aria-pressed="${this._importMode === "replace"}">REPLACE ALL</button>
          </div>
          <div class="sg-sync-transfer-row">
            <button type="button" class="sg-sync-send-btn" disabled>SEND THIS GIG</button>
            <button type="button" class="sg-sync-receive-btn" disabled>RECEIVE PEER GIG</button>
          </div>
        </div>
        <div class="sg-sync-status" role="status" aria-live="polite">Start the server on both devices, then pair using the address and PIN.</div>
      </section>`;

    this._el.querySelector(".sg-sync-close")?.addEventListener("click", () => this.close());
    this._el.querySelector(".sg-sync-server-toggle")?.addEventListener("click", () => void this._toggleServer());
    this._el.querySelector(".sg-sync-pair-btn")?.addEventListener("click", () => void this._pair());
    this._el.querySelector(".sg-sync-send-btn")?.addEventListener("click", () => void this._send());
    this._el.querySelector(".sg-sync-receive-btn")?.addEventListener("click", () => void this._receive());
    this._el.querySelectorAll("[data-sync-import-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-sync-import-mode");
        if (mode !== "merge" && mode !== "replace") return;
        this._importMode = mode;
        this._el?.querySelectorAll("[data-sync-import-mode]").forEach((other) => {
          const active = other.getAttribute("data-sync-import-mode") === mode;
          other.classList.toggle("active", active);
          other.setAttribute("aria-pressed", active ? "true" : "false");
        });
      });
    });
    this._el.querySelector(".sg-sync-peer-select")?.addEventListener("change", (event) => {
      const target = event.target;
      const url = target instanceof HTMLSelectElement ? target.value : "";
      this._peer = this._loadPeers().find((peer) => peer.url === url) || null;
      const urlInput = this._el?.querySelector(".sg-sync-peer-url");
      if (urlInput instanceof HTMLInputElement) urlInput.value = this._peer?.url || "";
      this._syncControls();
    });
    this._syncControls();
  }

  _setStatus(message, error = false) {
    const status = this._el?.querySelector(".sg-sync-status");
    if (status) {
      status.textContent = message;
      status.classList.toggle("error", error);
    }
  }

  _syncControls() {
    if (!this._el) return;
    const active = Boolean(this._peer?.url && this._peer?.token);
    const send = this._el.querySelector(".sg-sync-send-btn");
    const receive = this._el.querySelector(".sg-sync-receive-btn");
    if (send instanceof HTMLButtonElement) send.disabled = !active;
    if (receive instanceof HTMLButtonElement) receive.disabled = !active;
  }

  _paintServer(info) {
    this._serverInfo = info;
    if (!this._el) return;
    const state = this._el.querySelector(".sg-sync-server-state");
    const toggle = this._el.querySelector(".sg-sync-server-toggle");
    const url = this._el.querySelector(".sg-sync-local-url");
    const pin = this._el.querySelector(".sg-sync-pin");
    if (state) state.textContent = info?.running ? "Server running" : "Server stopped";
    if (toggle) toggle.textContent = info?.running ? "STOP SERVER" : "START SERVER";
    if (url instanceof HTMLInputElement) url.value = info?.url || "";
    if (pin) pin.textContent = info?.pin || "------";
  }

  async _toggleServer() {
    const info = this._serverInfo?.running
      ? await rustBridge.syncServerStop()
      : await rustBridge.syncServerStart();
    if (!info?.ok) {
      this._setStatus(`Could not ${this._serverInfo?.running ? "stop" : "start"} sync server: ${info?.error || "native sync unavailable"}`, true);
      return;
    }
    this._paintServer(info);
    if (info.running) {
      this._hostedBackupJson = "";
      await this._refreshHostedBackup();
      this._schedulePoll();
      this._setStatus("Server running. Keep this panel open so incoming gigs can be confirmed and restored.");
    } else {
      this._clearPoll();
      this._setStatus("Server stopped.");
    }
  }

  async _refreshHostedBackup() {
    if (!this._serverInfo?.running) return false;
    const backupJson = JSON.stringify(exportFullGigBackup());
    if (backupJson === this._hostedBackupJson) return true;
    const result = await rustBridge.syncServerSetBackup(backupJson);
    if (!result?.ok) {
      this._setStatus("Could not refresh the hosted gig backup. Retrying…", true);
      return false;
    }
    this._hostedBackupJson = backupJson;
    return true;
  }

  _schedulePoll() {
    this._clearPoll();
    const delay = Math.min(1600 * 2 ** this._pollFailures, 15000);
    this._pollTimer = setTimeout(() => void this._poll(), delay);
  }

  _clearPoll() {
    if (this._pollTimer !== null) clearTimeout(this._pollTimer);
    this._pollTimer = null;
  }

  async _poll() {
    if (!this.isOpen || !this._serverInfo?.running || this._pollBusy) return;
    this._pollBusy = true;
    let failed = false;
    try {
      const [pending, backupRefreshed] = await Promise.all([
        rustBridge.syncServerTakePending(),
        this._refreshHostedBackup(),
      ]);
      failed = !pending?.ok || !backupRefreshed;
      if (typeof pending?.backup === "string") this._pendingIncomingBackup = pending.backup;
      if (this._pendingIncomingBackup) {
        await this._importBackup(this._pendingIncomingBackup, "A peer sent a gig to this device.");
      }
    } catch {
      // A temporary peer or local storage error should not stop later polling.
      failed = true;
    } finally {
      this._pollFailures = failed ? Math.min(this._pollFailures + 1, 4) : 0;
      this._pollBusy = false;
      if (this.isOpen && this._serverInfo?.running) this._schedulePoll();
    }
  }

  async _pair() {
    const urlInput = this._el?.querySelector(".sg-sync-peer-url");
    const pinInput = this._el?.querySelector(".sg-sync-peer-pin");
    const url = urlInput instanceof HTMLInputElement ? urlInput.value.trim() : "";
    const pin = pinInput instanceof HTMLInputElement ? pinInput.value.trim() : "";
    if (!url || !/^\d{6}$/.test(pin)) {
      this._setStatus("Enter the peer address and its six-digit pairing PIN.", true);
      return;
    }
    this._setStatus("Pairing with peer…");
    const result = await rustBridge.syncPeerPair(url, pin);
    if (!result?.ok || typeof result.token !== "string") {
      this._setStatus(`Pairing failed: ${result?.error || "check the peer address, PIN and Wi-Fi connection"}`, true);
      return;
    }
    this._peer = { url, token: result.token, label: url, pairedAt: new Date().toISOString() };
    this._savePeer(this._peer);
    this._setStatus("Device paired. You can now send or receive a gig.");
    this._syncControls();
  }

  async _send() {
    if (!this._peer) return;
    const backup = JSON.stringify(exportFullGigBackup());
    this._setStatus("Sending gig to peer…");
    const result = await rustBridge.syncPeerSend(this._peer.url, this._peer.token, backup);
    if (!result?.ok) {
      this._setStatus(`Send failed: ${result?.error || "peer did not accept the backup"}`, true);
      recordSessionEvent("sync-error", "Gig sync send failed", { peer: this._peer.url, error: result?.error || "unknown" });
      return;
    }
    this._setStatus("Gig sent. The peer must confirm the incoming restore.");
    recordSessionEvent("sync-send", "Gig backup sent to paired device", { peer: this._peer.url });
  }

  async _receive() {
    if (!this._peer) return;
    this._setStatus("Requesting the peer gig…");
    const result = await rustBridge.syncPeerFetch(this._peer.url, this._peer.token);
    if (!result?.ok || typeof result.backup !== "string") {
      this._setStatus(`Receive failed: ${result?.error || "peer has no gig backup available"}`, true);
      recordSessionEvent("sync-error", "Gig sync receive failed", { peer: this._peer.url, error: result?.error || "empty peer backup" });
      return;
    }
    await this._importBackup(
      result.backup,
      this._importMode === "merge"
        ? "Merge the paired peer backup into this device’s gig data?"
        : "Replace this device’s gig data with the paired peer backup?",
    );
  }

  async _importBackup(raw, prompt) {
    const isMerge = this._importMode === "merge";
    const confirmed = await CustomModal.confirm(
      isMerge ? "Merge Gig Backup" : "Replace Gig Backup",
      `${prompt} The current gig will be backed up first and applied live with no reload (undoable with Global Undo).`,
      {
        confirmLabel: isMerge ? "MERGE LIVE" : "REPLACE LIVE",
        cancelLabel: "KEEP CURRENT",
      },
    );
    if (!confirmed) {
      this._setStatus("Incoming gig kept pending while this app stays open.");
      return false;
    }
    saveAutoGigBackupBeforeRiskyChange();
    const result = isMerge ? mergeFullGigBackup(raw) : importFullGigBackup(raw);
    if (!result.ok) {
      this._pendingIncomingBackup = "";
      this._setStatus(`Backup rejected: ${result.error}`, true);
      recordSessionEvent("sync-error", "Incoming gig backup rejected", { error: result.error });
      return false;
    }
    const addedCount =
      "addedCount" in result && typeof result.addedCount === "number"
        ? result.addedCount
        : result.restoredCount;
    recordSessionEvent("sync-receive", isMerge ? "Gig backup merged live" : "Gig backup replaced live", {
      mode: this._importMode,
      restoredSections: result.restoredCount,
      addedCount,
    });
    this._pendingIncomingBackup = "";
    applyLiveGigStateRestore({
      toastMessage: isMerge
        ? `Merged peer gig (${addedCount} new items)`
        : `Loaded peer gig (${result.restoredCount} sections)`,
    });
    pushGlobalHistoryState();
    await this._refreshHostedBackup();
    this._setStatus(
      isMerge
        ? `Merged ${result.restoredCount} gig sections live (${addedCount} new items, no reload).`
        : `Replaced ${result.restoredCount} gig sections live (no reload).`,
    );
    return true;
  }

  async open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this._render();
    this._el?.classList.add("open");
    const info = await rustBridge.syncServerStatus();
    if (!this.isOpen) return;
    if (info?.running) {
      // The native layer returns the current PIN only from start(), which is safe on the trusted WebView bridge.
      const withPin = await rustBridge.syncServerStart();
      if (!this.isOpen) return;
      this._paintServer(withPin || info);
      await this._refreshHostedBackup();
      this._schedulePoll();
    } else {
      this._paintServer(info);
    }
    if (this._pendingIncomingBackup) {
      await this._importBackup(this._pendingIncomingBackup, "A peer sent a gig to this device.");
    }
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._clearPoll();
    this._el?.classList.remove("open");
    if (this._serverInfo?.running) {
      void rustBridge.syncServerStop();
      this._paintServer({ ok: true, running: false, url: "", pin: "" });
    }
  }
}

/**
 * SoundGig Studio - Pro License & 30-Day Trial Modal
 * Shows the native Machine Code and imports provider-issued signed .sglic licenses.
 */

import { licenseManager } from "../security/license-manager.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { announceStatus } from "../utils/keyboard-note-helper.js";
import { sgIcon } from "../utils/icons.js";
import { batterySaver } from "../utils/battery-saver.js";
import { APP_VERSION, BUILD_NUMBER, getFullVersionString } from "../version.js";

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (m) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[m]);

const PRO_FEATURES = [
  "Combi4Timbre",
  "SplitZones",
  "RigPersistence",
  "WavRecorder",
  "MediaPlayer",
  "CustomBankImport",
];

export class LicenseModalUI {
  constructor(containerId, onActivationSuccess) {
    this.container = document.getElementById(containerId);
    this.onActivationSuccess = onActivationSuccess;
    this.isOpen = false;
    this.promptReason = null;
    this.importing = false;
    this.machineCode = "LOADING…";
    this.render();
    this.bindEvents();
    this.refreshMachineCode();

    window.addEventListener("soundgig-open-license-modal", (e) => {
      this.open(e.detail?.reason || null);
    });
    window.addEventListener("soundgig-access-changed", () => {
      if (this.isOpen && !this.importing) {
        this.render();
        this.bindEvents();
      }
    });
  }

  async refreshMachineCode() {
    try {
      this.machineCode = await licenseManager.getMachineCode();
    } catch {
      this.machineCode = "UNAVAILABLE";
    }
    if (this.isOpen) {
      this.render();
      this.bindEvents();
    }
  }

  render() {
    if (!this.container) return;

    const access = licenseManager.getAccessStatus();
    let statusCardClass = "status-trial";
    let statusTitle = "30-DAY PRO TRIAL ACTIVE";
    let statusDesc = `Full access enabled. <strong>${access.daysRemaining ?? 30} days remaining</strong> (Expires: ${esc(access.expires)}).`;

    if (access.isLicensed) {
      statusCardClass = "status-pro";
      statusTitle = "PRO LICENSE ACTIVE";
      statusDesc = `Registered to: <strong>${esc(access.licensee)}</strong> &bull; Access: <strong>${esc(access.expires)}</strong>`;
    } else if (access.isExpired) {
      statusCardClass = "status-expired";
      statusTitle = "FREE MODE";
      statusDesc =
        "MAIN, MIDI, FX and GROOVES stay free. Pro rig tools need a provider-issued .sglic license.";
    }
    if (access.reason && !access.isLicensed) {
      statusDesc += ` <span class="license-reason-inline">${esc(access.reason)}</span>`;
    }

    const activeFeatures = PRO_FEATURES.filter((feature) =>
      access.features.includes(feature),
    ).length;
    const isLight =
      typeof document !== "undefined" &&
      (document.documentElement.getAttribute("data-theme") || "dark") === "light";
    const isEco = batterySaver.isEnabled();

    this.container.innerHTML = `
      <div class="license-modal-backdrop ${this.isOpen ? "open" : ""}" id="license-backdrop">
        <div class="license-dialog">
          <div class="dialog-header">
            <div class="dialog-title">
              <div class="dialog-title-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                  <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                </svg>
              </div>
              <div class="dialog-title-meta">
                <h3>SOUNDGIG PRO LICENSE</h3>
                <span class="dialog-subtitle">Offline Ed25519 License & Machine Code</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <button type="button" class="hud-eco-pill-btn ${isEco ? "active" : ""}" id="license-battery-saver-btn" title="Gig Battery Saver (Reduces GPU blur, animations, and meter/telemetry rate for longer live sessions)" aria-label="Toggle Gig Battery Saver" aria-pressed="${isEco ? "true" : "false"}">
                ${sgIcon("leaf", 12)}
                <span>${isEco ? "ECO ON" : "ECO"}</span>
              </button>
              <button type="button" class="hud-theme-toggle-btn ${isLight ? "light-active" : "dark-active"}" id="license-theme-toggle-btn" title="Toggle Theme (Dark Studio / Sunlight Light)" aria-label="Toggle Theme (Dark or Light)" aria-pressed="${isLight ? "true" : "false"}">
                <span class="theme-icon-indicator" id="license-theme-icon">
                  ${
                    isLight
                      ? `<svg class="theme-svg theme-svg-sun" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`
                      : `<svg class="theme-svg theme-svg-moon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`
                  }
                </span>
                <span class="theme-toggle-label" id="license-theme-label">${isLight ? "LIGHT" : "DARK"}</span>
              </button>
              <div class="hud-drawer-version" id="license-modal-version" title="${esc(getFullVersionString())}">
                <span class="version-dot"></span>
                <span class="version-text">v${esc(APP_VERSION)}b${esc(BUILD_NUMBER)}</span>
              </div>
              <button class="dialog-close-btn" id="license-close-btn" aria-label="Close dialog">✕</button>
            </div>
          </div>

          <div class="dialog-body">
            ${
              this.promptReason
                ? `
              <div class="license-reason-alert">
                <span class="alert-icon" aria-hidden="true">${sgIcon("alert", 16)}</span>
                <span>${esc(this.promptReason)}</span>
              </div>
            `
                : ""
            }

            <div class="license-card hardware-id-card">
              <div class="card-header-row">
                <label>NATIVE MACHINE CODE</label>
                <span class="hw-badge">OFFLINE</span>
              </div>
              <div class="fingerprint-box">
                <div class="fingerprint-code-wrap">
                  <code id="machine-code-val">${esc(this.machineCode)}</code>
                </div>
                <button class="copy-hw-btn" id="copy-machine-btn" title="Copy Machine Code to Clipboard">
                  <span class="copy-text">COPY CODE</span>
                </button>
              </div>
              <p class="hw-tip">Build SG-LIC-DIAG-4 · Send this code to your provider. It is derived natively and never from browser settings.</p>
            </div>

            <div class="license-card license-status-card ${statusCardClass}">
              <div class="status-indicator-dot"></div>
              <div class="status-meta">
                <div class="status-title-row">
                  <span class="status-title">${statusTitle}</span>
                  <span class="status-tag">${access.isLicensed ? "PRO UNLOCKED" : access.isTrial ? "30-DAY TRIAL" : "FREE MODE"}</span>
                </div>
                <div class="status-desc">${statusDesc}</div>
              </div>
            </div>

            <div class="license-card license-tier-box">
              <div class="tier-box-title">FEATURE ACCESS (${activeFeatures}/6 PRO TOOLS)</div>
              <div class="tier-grid">
                <div class="tier-col tier-standard">
                  <div class="tier-badge standard-badge">✓ Free Forever</div>
                  <ul class="tier-feature-list">
                    <li><span class="chk-icon">✓</span> MAIN + MIDI + on-screen keyboard</li>
                    <li><span class="chk-icon">✓</span> DEMO + basic FX rack</li>
                    <li><span class="chk-icon">✓</span> GROOVES + SFX soundboard</li>
                  </ul>
                </div>
                <div class="tier-col tier-pro">
                  <div class="tier-badge pro-badge">★ Pro / Trial</div>
                  <ul class="tier-feature-list">
                    <li><span class="star-icon">★</span> Combi4Timbre · SplitZones · RigPersistence</li>
                    <li><span class="star-icon">★</span> WavRecorder · MediaPlayer</li>
                    <li><span class="star-icon">★</span> CustomBankImport</li>
                  </ul>
                </div>
              </div>
            </div>

            ${
              !access.isLicensed
                ? `
              <div class="activation-form">
                <div class="form-group">
                  <label for="license-file-input">IMPORT PROVIDER-ISSUED LICENSE (.sglic)</label>
                  <div class="key-input-row">
                    <input type="file" id="license-file-input" accept=".sglic,application/json" />
                    <button class="activate-submit-btn" id="license-file-btn">IMPORT FILE</button>
                  </div>
                  <div class="key-help-hint">Select the .sglic file your provider sent you. Verification happens offline in native code.</div>
                </div>
                <div class="form-group" style="margin-top: 10px;">
                  <label for="license-code-input">OR PASTE LICENSE CODE</label>
                  <textarea id="license-code-input" class="license-code-input" rows="3" spellcheck="false" autocomplete="off" placeholder="{&quot;schema&quot;:&quot;sglic-v1&quot;,...}"></textarea>
                  <button class="activate-submit-btn" id="license-code-btn">IMPORT CODE</button>
                </div>
                <div class="activation-msg" id="activation-msg"></div>
              </div>
            `
                : `
              <div class="deactivation-row">
                <button class="deactivate-btn" id="deactivate-btn">CLEAR LICENSE</button>
              </div>
            `
            }
          </div>
        </div>
      </div>
    `;
  }

  bindEvents() {
    const backdrop = document.getElementById("license-backdrop");
    const closeBtn = document.getElementById("license-close-btn");
    const copyBtn = document.getElementById("copy-machine-btn");
    const fileBtn = document.getElementById("license-file-btn");
    const codeBtn = document.getElementById("license-code-btn");
    const codeInput = document.getElementById("license-code-input");
    const deactivateBtn = document.getElementById("deactivate-btn");
    const themeBtn = document.getElementById("license-theme-toggle-btn");
    const ecoBtn = document.getElementById("license-battery-saver-btn");

    ecoBtn?.addEventListener("click", () => {
      const enabled = batterySaver.toggle();
      announceStatus(
        enabled ? "Gig Battery Saver enabled" : "Gig Battery Saver disabled",
      );
      this.render();
      this.bindEvents();
    });

    themeBtn?.addEventListener("click", () => {
      const curTheme = document.documentElement.getAttribute("data-theme") || "dark";
      const nextTheme = curTheme === "light" ? "dark" : "light";
      const isLight = nextTheme === "light";

      multiLayerEngine.updateSetting("theme", nextTheme);
      document.body.classList.toggle("stage-sunlight-mode", isLight);
      try {
        localStorage.setItem("soundgig_sunlight_mode", isLight ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      announceStatus(isLight ? "Sunlight Light theme enabled" : "Dark Studio theme enabled");
      this.render();
      this.bindEvents();
    });

    closeBtn?.addEventListener("click", () => this.close());
    backdrop?.addEventListener("click", (e) => {
      if (e.target === backdrop) this.close();
    });

    copyBtn?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(this.machineCode);
      } catch {
        // Clipboard may be unavailable in embedded WebViews; the code stays visible.
      }
      const textSpan = copyBtn.querySelector(".copy-text");
      if (textSpan) {
        textSpan.innerText = "COPIED!";
        setTimeout(() => (textSpan.innerText = "COPY CODE"), 2000);
      }
    });

    const showResult = (res) => {
      const resultEl = document.getElementById("activation-msg");
      if (!resultEl) return;
      if (res.success) {
        resultEl.className = "activation-msg success";
        resultEl.innerText = "✓ License imported. Pro access is active.";
        setTimeout(() => {
          this.promptReason = null;
          this.render();
          this.bindEvents();
          this.onActivationSuccess?.();
        }, 1200);
      } else {
        resultEl.className = "activation-msg error";
        resultEl.innerText = `✗ ${res.error}`;
      }
    };

    fileBtn?.addEventListener("click", async () => {
      const input = document.getElementById("license-file-input");
      const file = input?.files?.[0];
      if (!file) {
        showResult({ success: false, error: "Choose a .sglic file first." });
        return;
      }
      fileBtn.disabled = true;
      fileBtn.innerText = "VERIFYING…";
      this.importing = true;
      try {
        const text = await file.text();
        showResult(await licenseManager.importLicenseCode(text));
      } catch {
        showResult({ success: false, error: "Could not read that license file." });
      } finally {
        this.importing = false;
        fileBtn.disabled = false;
        fileBtn.innerText = "IMPORT FILE";
      }
    });

    codeBtn?.addEventListener("click", async () => {
      const value = codeInput?.value?.trim();
      if (!value) {
        showResult({ success: false, error: "Paste a license document or code." });
        return;
      }
      codeBtn.disabled = true;
      codeBtn.innerText = "VERIFYING…";
      this.importing = true;
      try {
        showResult(await licenseManager.importLicenseCode(value));
      } catch {
        showResult({ success: false, error: "License verification failed unexpectedly." });
      } finally {
        this.importing = false;
        codeBtn.disabled = false;
        codeBtn.innerText = "IMPORT CODE";
      }
    });

    deactivateBtn?.addEventListener("click", async () => {
      if (!confirm("Clear the license stored on this machine?")) return;
      await licenseManager.deactivate();
      this.render();
      this.bindEvents();
      this.onActivationSuccess?.();
    });
  }

  open(reason = null) {
    this.isOpen = true;
    this.promptReason = reason;
    this.render();
    this.bindEvents();
    this.refreshMachineCode();
  }

  close() {
    this.isOpen = false;
    this.promptReason = null;
    const backdrop = document.getElementById("license-backdrop");
    if (backdrop) backdrop.classList.remove("open");
  }
}

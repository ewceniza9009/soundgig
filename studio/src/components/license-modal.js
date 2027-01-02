/**
 * SoundGig Studio - Pro License & 30-Day Trial Modal
 * Shows the native Machine Code and imports provider-issued signed .sglic licenses.
 */

import { licenseManager } from "../security/license-manager.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { announceStatus } from "../utils/keyboard-note-helper.js";
import { sgIcon } from "../utils/icons.js";
import {
  showBootLoaderPreview,
  showSplashScreenPreview,
} from "../utils/boot-splash-preview.js";
import { batterySaver } from "../utils/battery-saver.js";
import { isKeyRippleEnabled, toggleKeyRipple } from "../utils/key-ripple.js";
import {
  isKeyboardChordTraceEnabled,
  toggleKeyboardChordTrace,
} from "../utils/keyboard-chord-trace.js";
import { ACCENT_PRESETS, getAccent, setAccent } from "../utils/accent-theme.js";
import { getComponent } from "./component-registry.js";
import { CustomModal } from "./custom-modal.js";
import { LocalSyncModal } from "./local-sync-modal.js";
import { animateInputShake } from "../utils/motion.js";
import { APP_VERSION, BUILD_NUMBER, getFullVersionString } from "../version.js";
import {
  AI_PROVIDERS,
  GEMINI_MODELS,
  NVIDIA_MODELS,
  clearGeminiApiKey,
  clearNvidiaApiKey,
  getAiProvider,
  getGeminiApiKey,
  getGeminiModel,
  getNvidiaApiKey,
  getNvidiaModel,
  setAiProvider,
  setGeminiApiKey,
  setGeminiModel,
  setNvidiaApiKey,
  setNvidiaModel,
  testAiConnection,
} from "../utils/ai-chord-chart.js";
import { exportFullGigBackup, importFullGigBackup } from "../storage/full-gig-backup.js";
import { downloadBlob } from "../utils/download-blob.js";
import {
  getAccessibilitySettings,
  setAccessibilitySetting,
} from "../utils/accessibility-settings.js";
import {
  getTouchGestureSettings,
  setTouchGestureEnabled,
} from "../utils/touch-gesture-settings.js";
import {
  getAutoGigBackupInfo,
  hasAutoGigBackup,
  restoreAutoGigBackup,
  saveAutoGigBackupBeforeRiskyChange,
} from "../storage/auto-gig-backup.js";
import { recordSessionEvent } from "../storage/session-timeline.js";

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
    this.activeTab = "pro";
    this.promptReason = null;
    this.importing = false;
    this.machineCode = "LOADING…";
    this._sbPollTimer = null;
    this.render();
    this.bindEvents();
    this.localSyncModal = new LocalSyncModal();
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
      statusDesc = `<strong>${esc(access.licensee)}</strong> &bull; Access: <strong>${esc(access.expires)}</strong>`;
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
    const isRipple = isKeyRippleEnabled();
    const isChordTrace = isKeyboardChordTraceEnabled();

    const activeTab = ["pro", "banks", "tools"].includes(this.activeTab)
      ? this.activeTab
      : "pro";
    this.activeTab = activeTab;

    this.container.innerHTML = `
      <div class="license-modal-backdrop ${this.isOpen ? "open" : ""}" id="license-backdrop">
        <div class="license-dialog" role="dialog" aria-modal="true" aria-labelledby="license-dialog-title">
          <div class="dialog-header">
            <div class="dialog-title">
              <div class="dialog-title-icon" aria-hidden="true">${sgIcon("lock", 17)}</div>
              <div class="dialog-title-meta">
                <h3 id="license-dialog-title">SOUNDGIG PRO LICENSE</h3>
                <span class="dialog-subtitle">Offline Ed25519 License &amp; System Controls</span>
              </div>
            </div>
            <div class="dialog-header-actions">
              <div class="hud-drawer-version" id="license-modal-version" title="${esc(getFullVersionString())}">
                <span class="version-dot" aria-hidden="true"></span>
                <span class="version-text">v${esc(APP_VERSION)}b${esc(BUILD_NUMBER)}</span>
              </div>
              <button type="button" class="dialog-close-btn" id="license-close-btn" aria-label="Close dialog">${sgIcon("close", 14)}</button>
            </div>
          </div>

          <div class="dialog-body">
            <div class="license-utility-bar" role="group" aria-label="System Controls">
              <button type="button" class="license-utility-btn hud-eco-pill-btn ${isEco ? "active" : ""}" id="license-battery-saver-btn" title="Gig Battery Saver (Reduces GPU blur, animations, and meter/telemetry rate for longer live sessions)" aria-label="Toggle Gig Battery Saver" aria-pressed="${isEco ? "true" : "false"}">
                <span class="utility-btn-top">${sgIcon("leaf", 13)} <span>${isEco ? "ECO ON" : "ECO"}</span></span>
                <span class="utility-btn-sub">Battery Saver</span>
              </button>
              <button type="button" class="license-utility-btn hud-theme-toggle-btn ${isLight ? "light-active" : "dark-active"}" id="license-theme-toggle-btn" title="Toggle Theme (Dark Studio / Sunlight Light)" aria-label="Toggle Theme (Dark or Light)" aria-pressed="${isLight ? "true" : "false"}">
                <span class="utility-btn-top">${sgIcon(isLight ? "sun" : "moon", 13)} <span id="license-theme-label">${isLight ? "LIGHT" : "DARK"}</span></span>
                <span class="utility-btn-sub">${isLight ? "Sunlight Mode" : "Dark Studio"}</span>
              </button>
              <button type="button" class="license-utility-btn hud-ripple-pill-btn ${isRipple ? "active" : ""}" id="license-key-ripple-btn" title="Toggle Virtual Keyboard Water-Drop Ripple Animation" aria-label="Toggle Key Press Ripple Animation" aria-pressed="${isRipple ? "true" : "false"}">
                <span class="utility-btn-top">${sgIcon("radio", 13)} <span>${isRipple ? "RIPPLE ON" : "RIPPLE OFF"}</span></span>
                <span class="utility-btn-sub">Key Wave FX</span>
              </button>
              <button type="button" class="license-utility-btn hud-trace-pill-btn ${isChordTrace ? "active" : ""}" id="license-key-trace-btn" title="Toggle broken-chord trace lines over the keyboard" aria-label="Toggle Keyboard Chord Trace" aria-pressed="${isChordTrace ? "true" : "false"}">
                <span class="utility-btn-top">${sgIcon("synth", 13)} <span>${isChordTrace ? "TRACE ON" : "TRACE OFF"}</span></span>
                <span class="utility-btn-sub">Chord Line</span>
              </button>
              <button type="button" class="license-utility-btn hud-mem-logger" id="hud-mem-logger" aria-label="Memory Usage and Performance Logger" title="Memory Logger: decoded sample RAM vs budget — tap to inspect performance">
                <span class="utility-btn-top">${sgIcon("sliders", 13)} <span id="license-mem-readout">${(() => {
                  const t = rustBridge?.telemetry;
                  if (typeof t?.ramMb === "number") {
                    const used = Math.round(t.ramMb);
                    const budget = Math.round(t.ramBudgetMb || 512);
                    return t.loading ? `RAM ${used}MB ⏳` : `RAM ${used}/${budget}MB`;
                  }
                  const s = multiLayerEngine.pcmEngine?.getDecodedBufferStats?.();
                  if (s && Number.isFinite(s.bytes) && Number.isFinite(s.budget) && s.budget > 0) {
                    return `MEM ${Math.round(s.bytes / 1024 / 1024)}/${Math.round(s.budget / 1024 / 1024)}MB`;
                  }
                  return "MEM --";
                })()}</span></span>
                <span class="utility-btn-sub">RAM &amp; Logger</span>
              </button>
            </div>

            <div class="license-accent-row" role="group" aria-label="Accent Color">
              <span class="license-accent-label">ACCENT COLOR</span>
              <div class="license-accent-swatches">
                ${ACCENT_PRESETS.map((p) => {
                  const isActive = getAccent() === p.id;
                  return `<button type="button" class="license-accent-dot ${isActive ? "active" : ""}" data-accent-id="${esc(p.id)}" aria-label="${esc(p.label)} accent color" aria-pressed="${isActive ? "true" : "false"}" title="${esc(p.label)}" style="--swatch:${esc(p.swatch)}"></button>`;
                }).join("")}
              </div>
            </div>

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

            <div class="license-modal-tabs" role="tablist" aria-label="System Settings Tabs">
              <button type="button" class="license-tab-btn ${activeTab === "pro" ? "active" : ""}" data-lic-tab="pro" role="tab" aria-selected="${activeTab === "pro" ? "true" : "false"}">${sgIcon("star", 12)} PRO</button>
              <button type="button" class="license-tab-btn ${activeTab === "banks" ? "active" : ""}" data-lic-tab="banks" role="tab" aria-selected="${activeTab === "banks" ? "true" : "false"}">${sgIcon("download", 12)} BANKS</button>
              <button type="button" class="license-tab-btn ${activeTab === "tools" ? "active" : ""}" data-lic-tab="tools" role="tab" aria-selected="${activeTab === "tools" ? "true" : "false"}">${sgIcon("sliders", 12)} TOOLS</button>
            </div>

            <div class="license-tab-pane" data-lic-pane="pro" ${activeTab === "pro" ? "" : "hidden"}>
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
                  <span class="status-tag">${access.isLicensed ? "PRO UNLOCKED" : access.isTrial ? "30-DAY TRIAL" : "FREE TIER"}</span>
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
                    <li><span class="chk-icon">✓</span> MAIN Workstation (364 lossless banks) + USB MIDI</li>
                    <li><span class="chk-icon">✓</span> Studio FX Rack + Per-Patch FX Auto-Recall</li>
                    <li><span class="chk-icon">✓</span> Smart Auto-Re-Pedal Sustain + DEMO Tutor</li>
                    <li><span class="chk-icon">✓</span> GROOVES MPC Drum Kits + SFX Soundboard</li>
                  </ul>
                </div>
                <div class="tier-col tier-pro">
                  <div class="tier-badge pro-badge">★ Pro / Trial</div>
                  <ul class="tier-feature-list">
                    <li><span class="star-icon">★</span> 8-Layer Combis, Per-Layer EQ/Mix &amp; Dual Splits</li>
                    <li><span class="star-icon">★</span> Live Rigs (A–D × 8), Setlist + AI Chord Charts &amp; Full Backup</li>
                    <li><span class="star-icon">★</span> 12-Track Looper Mini-DAW &amp; Split-Mono Click/Cue</li>
                    <li><span class="star-icon">★</span> Portrait/Landscape Media Deck (Folders) &amp; WAV Recorder</li>
                    <li><span class="star-icon">★</span> Custom .sf2 / .wav Sound Import (MY USER Bank)</li>
                  </ul>
                </div>
              </div>
            </div>

            ${
              !access.isLicensed
                ? `
              <div class="activation-form">
                <div class="form-group">
                  <label for="license-file-choose-btn">IMPORT PROVIDER-ISSUED LICENSE (.sglic)</label>
                  <div class="key-input-row license-file-row">
                    <div class="license-file-picker">
                      <input type="file" id="license-file-input" class="sr-only" accept=".sglic,application/json" />
                      <button type="button" class="lic-tool-btn license-file-choose-btn" id="license-file-choose-btn">${sgIcon("folder", 12)}<span>CHOOSE .SGLIC</span></button>
                      <span class="license-file-name" id="license-file-name">No file selected</span>
                    </div>
                    <button type="button" class="activate-submit-btn" id="license-file-btn">IMPORT FILE</button>
                  </div>
                  <div class="key-help-hint">Select the .sglic file your provider sent you. Verification happens offline in native code.</div>
                </div>
                <div class="form-group" style="margin-top: 7px;">
                  <label for="license-code-input">OR PASTE LICENSE CODE</label>
                  <textarea id="license-code-input" class="license-code-input" rows="2" spellcheck="false" autocomplete="off" placeholder="{&quot;schema&quot;:&quot;sglic-v1&quot;,...}"></textarea>
                  <button type="button" class="activate-submit-btn" id="license-code-btn">IMPORT CODE</button>
                </div>
                <div class="license-card license-settings-card" role="group" aria-label="Accessibility settings">
                  <div class="license-settings-title">ACCESSIBILITY</div>
                  <div class="license-setting-row">
                    <label class="license-setting-label" for="license-a11y-text-size">Text Size</label>
                    <select id="license-a11y-text-size" class="license-setting-select">
                      <option value="normal">Normal</option>
                      <option value="large">Large</option>
                      <option value="xl">Extra Large</option>
                    </select>
                  </div>
                  <label class="license-setting-row license-setting-toggle">
                    <span class="license-setting-label">Reduce / Disable Motion</span>
                    <input type="checkbox" id="license-a11y-no-motion" />
                  </label>
                  <label class="license-setting-row license-setting-toggle">
                    <span class="license-setting-label">High Contrast Mode</span>
                    <input type="checkbox" id="license-a11y-high-contrast" />
                  </label>
                </div>
                <div class="license-card license-settings-card" role="group" aria-label="Touch gesture settings">
                  <div class="license-settings-title">TOUCH GESTURES</div>
                  <label class="license-setting-row license-setting-toggle">
                    <span class="license-setting-label">Media swipe track skip</span>
                    <input type="checkbox" id="license-gesture-media" />
                  </label>
                  <label class="license-setting-row license-setting-toggle">
                    <span class="license-setting-label">Setlist swipe next / prev</span>
                    <input type="checkbox" id="license-gesture-setlist" />
                  </label>
                  <label class="license-setting-row license-setting-toggle">
                    <span class="license-setting-label">Keybed pan rail touch</span>
                    <input type="checkbox" id="license-gesture-pan" />
                  </label>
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

            <div class="license-tab-pane" data-lic-pane="banks" ${activeTab === "banks" ? "" : "hidden"}>
              <div class="activation-form">
                <div class="form-group">
                  <label>SOUNDBANK LIBRARY MANAGER (THIN INSTALLER PACKS)</label>
                  <div class="key-input-row license-bank-check-row" style="align-items:center;gap:6px;">
                    <button type="button" class="activate-submit-btn" id="license-sb-check-btn" style="width:auto;height:28px;padding:0 10px;">CHECK PACKS</button>
                    <span class="key-help-hint" id="license-sb-summary" style="margin:0;flex:1 1 auto;">Download or repair .sgig packs on demand.</span>
                  </div>
                  <div id="license-sb-list" style="display:flex;flex-direction:column;gap:6px;margin-top:8px;"></div>
                </div>
              </div>
            </div>

            <div class="license-tab-pane" data-lic-pane="tools" ${activeTab === "tools" ? "" : "hidden"}>
              <div class="activation-form">
                <div class="form-group">
                  ${(() => {
                    const provider = getAiProvider();
                    const isNvidia = provider === "nvidia";
                    const currentKey = isNvidia ? getNvidiaApiKey() : getGeminiApiKey();
                    const currentModels = isNvidia ? NVIDIA_MODELS : GEMINI_MODELS;
                    const currentModel = isNvidia ? getNvidiaModel() : getGeminiModel();
                    const labelText = isNvidia
                      ? "NVIDIA NIM API KEY (FREE TIER — SETLIST CHORD &amp; LYRIC GENERATOR)"
                      : "GEMINI AI STUDIO API KEY (OPTIONAL — SETLIST CHORD &amp; LYRIC GENERATOR)";
                    const placeholder = isNvidia
                      ? "nvapi-... (stored locally on this device only)"
                      : "AIza... or AQ... (stored locally on this device only)";
                    const statusText = currentKey
                      ? isNvidia
                        ? `NVIDIA NIM key saved locally (${currentModel}) — Setlist ✨ AI Generate is armed.`
                        : `Gemini AI key saved locally (${currentModel}) — Setlist ✨ AI Generate is armed.`
                      : isNvidia
                        ? "No NVIDIA key set — get a free nvapi-... key at build.nvidia.com, or offline chart generator stays active."
                        : "No API key set — offline Smart Chord Chart active. (For Gemini AI, use a new Google AI Studio key restricted to Gemini API with no referrer restriction.)";
                    return `
                  <label for="license-gemini-key-input" id="license-ai-key-label">${labelText}</label>
                  <div class="key-input-row license-ai-field-row">
                    <label class="license-ai-field-label" for="license-ai-provider-select">PROVIDER</label>
                    <select id="license-ai-provider-select" class="license-ai-select">
                      ${AI_PROVIDERS.map(
                        (p) => `<option value="${esc(p.id)}" ${provider === p.id ? "selected" : ""}>${esc(p.label)}</option>`,
                      ).join("")}
                    </select>
                  </div>
                  <div class="key-input-row license-gemini-key-row">
                    <input type="password" id="license-gemini-key-input" value="${esc(currentKey)}" spellcheck="false" autocomplete="off" placeholder="${esc(placeholder)}" />
                    <div class="license-ai-key-actions">
                      <button type="button" class="activate-submit-btn license-ai-action-btn" id="license-gemini-save-btn">SAVE</button>
                      <button type="button" class="lic-tool-btn lic-tool-btn--compact license-ai-action-btn" id="license-ai-test-btn">TEST</button>
                      <button type="button" class="deactivate-btn license-ai-action-btn" id="license-gemini-clear-btn">CLEAR</button>
                    </div>
                  </div>
                  <div class="key-input-row license-ai-field-row license-ai-field-row--spaced">
                    <label class="license-ai-field-label" for="license-gemini-model-select">MODEL</label>
                    <select id="license-gemini-model-select" class="license-ai-select">
                      ${currentModels
                        .map((m) => `<option value="${esc(m.id)}" ${currentModel === m.id ? "selected" : ""}>${esc(m.label)}</option>`)
                        .join("")}
                    </select>
                  </div>
                  <div class="key-help-hint" id="license-gemini-status">${esc(statusText)}</div>
                    `;
                  })()}
                </div>
                <div class="form-group" style="margin-top: 7px;">
                  <label>FULL GIG BACKUP · BOOT &amp; SPLASH</label>
                  <div class="key-input-row license-backup-actions">
                    <button type="button" class="lic-tool-btn lic-tool-btn--primary" id="license-backup-export-btn">${sgIcon("download", 12)}<span>EXPORT BACKUP</span></button>
                    <button type="button" class="lic-tool-btn" id="license-backup-import-btn">${sgIcon("upload", 12)}<span>IMPORT BACKUP</span></button>
                    <button type="button" class="lic-tool-btn" id="license-show-boot-btn" title="Preview the Akord Hardware Boot Loader">${sgIcon("loader", 12)}<span>SHOW BOOT</span></button>
                    <button type="button" class="lic-tool-btn" id="license-backup-restore-last-btn" ${hasAutoGigBackup() ? "" : "disabled"}>${sgIcon("refresh", 12)}<span>RESTORE LAST GIG</span></button>
                    <button type="button" class="lic-tool-btn" id="license-backup-sync-btn">${sgIcon("radio", 12)}<span>SYNC OVER WI-FI</span></button>
                    <button type="button" class="lic-tool-btn" id="license-show-splash-btn" title="Preview the SoundGig Launch Splash Screen">${sgIcon("spark", 12)}<span>SHOW SPLASH</span></button>
                  </div>
                  <input type="file" id="license-backup-file-input" accept=".json,.sgbackup.json,application/json" style="display:none;" />
                  <div class="key-help-hint" id="license-backup-status">${(() => {
                    const info = getAutoGigBackupInfo();
                    return info?.timestamp
                      ? `Automatic recovery snapshot: ${new Date(info.timestamp).toLocaleString()} · ${info.keyCount} sections${info.migrated ? " · older format validated" : ""}`
                      : info?.status === "invalid"
                        ? `Automatic snapshot is unavailable: ${esc(info.error || "integrity validation failed")}`
                      : "Save or restore your entire gig setup between Windows PC and Android tablet.";
                  })()}</div>
                </div>
              </div>
            </div>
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
    const rippleBtn = document.getElementById("license-key-ripple-btn");
    const traceBtn = document.getElementById("license-key-trace-btn");
    const memBtn = document.getElementById("hud-mem-logger");
    const aiProviderSelect = document.getElementById("license-ai-provider-select");
    const aiKeyLabel = document.getElementById("license-ai-key-label");
    const geminiInput = document.getElementById("license-gemini-key-input");
    const geminiModelSelect = document.getElementById("license-gemini-model-select");
    const geminiSaveBtn = document.getElementById("license-gemini-save-btn");
    const aiTestBtn = document.getElementById("license-ai-test-btn");
    const geminiClearBtn = document.getElementById("license-gemini-clear-btn");
    const geminiStatus = document.getElementById("license-gemini-status");

    const syncAiProviderUi = () => {
      const provider = getAiProvider();
      const isNvidia = provider === "nvidia";
      const key = isNvidia ? getNvidiaApiKey() : getGeminiApiKey();
      const models = isNvidia ? NVIDIA_MODELS : GEMINI_MODELS;
      const model = isNvidia ? getNvidiaModel() : getGeminiModel();
      if (aiKeyLabel) {
        aiKeyLabel.textContent = isNvidia
          ? "NVIDIA NIM API KEY (FREE TIER — SETLIST CHORD & LYRIC GENERATOR)"
          : "GEMINI AI STUDIO API KEY (OPTIONAL — SETLIST CHORD & LYRIC GENERATOR)";
      }
      if (geminiInput) {
        geminiInput.value = key;
        geminiInput.placeholder = isNvidia
          ? "nvapi-... (stored locally on this device only)"
          : "AIza... or AQ... (stored locally on this device only)";
      }
      if (geminiModelSelect) {
        geminiModelSelect.innerHTML = models
          .map((m) => `<option value="${esc(m.id)}" ${model === m.id ? "selected" : ""}>${esc(m.label)}</option>`)
          .join("");
      }
      if (geminiStatus) {
        geminiStatus.textContent = key
          ? isNvidia
            ? `NVIDIA NIM key saved locally (${model}) — Setlist ✨ AI Generate is armed.`
            : `Gemini AI key saved locally (${model}) — Setlist ✨ AI Generate is armed.`
          : isNvidia
            ? "No NVIDIA key set — get a free nvapi-... key at build.nvidia.com, or offline chart generator stays active."
            : "No API key set — offline Smart Chord Chart active. (For Gemini AI, use a new Google AI Studio key restricted to Gemini API with no referrer restriction.)";
      }
    };

    aiProviderSelect?.addEventListener("change", () => {
      const p = aiProviderSelect.value;
      setAiProvider(p);
      syncAiProviderUi();
      announceStatus(`AI provider set to ${p === "nvidia" ? "NVIDIA NIM" : "Google Gemini"}`);
    });

    geminiModelSelect?.addEventListener("change", () => {
      const m = geminiModelSelect.value;
      const isNvidia = getAiProvider() === "nvidia";
      if (isNvidia) {
        setNvidiaModel(m);
      } else {
        setGeminiModel(m);
      }
      syncAiProviderUi();
      announceStatus(`${isNvidia ? "NVIDIA" : "Gemini"} model set to ${m}`);
    });
    const backupExportBtn = document.getElementById("license-backup-export-btn");
    const backupImportBtn = document.getElementById("license-backup-import-btn");
    const backupRestoreLastBtn = document.getElementById("license-backup-restore-last-btn");
    const backupSyncBtn = document.getElementById("license-backup-sync-btn");
    const showBootBtn = document.getElementById("license-show-boot-btn");
    const showSplashBtn = document.getElementById("license-show-splash-btn");
    const backupFileInput = document.getElementById("license-backup-file-input");
    const backupStatus = document.getElementById("license-backup-status");
    const a11ySettings = getAccessibilitySettings();
    const a11yText = document.getElementById("license-a11y-text-size");
    const a11yNoMotion = document.getElementById("license-a11y-no-motion");
    const a11yHighContrast = document.getElementById("license-a11y-high-contrast");
    if (a11yText instanceof HTMLSelectElement) a11yText.value = a11ySettings.textSize;
    if (a11yNoMotion instanceof HTMLInputElement) a11yNoMotion.checked = a11ySettings.noMotion;
    if (a11yHighContrast instanceof HTMLInputElement) a11yHighContrast.checked = a11ySettings.highContrast;
    a11yText?.addEventListener("change", () => {
      setAccessibilitySetting("textSize", a11yText.value);
      announceStatus(`Text size set to ${a11yText.value}`);
    });
    a11yNoMotion?.addEventListener("change", () => {
      setAccessibilitySetting("noMotion", a11yNoMotion.checked);
      announceStatus(a11yNoMotion.checked ? "Motion disabled" : "Motion enabled");
    });
    a11yHighContrast?.addEventListener("change", () => {
      setAccessibilitySetting("highContrast", a11yHighContrast.checked);
      announceStatus(a11yHighContrast.checked ? "High contrast enabled" : "High contrast disabled");
    });
    const gestureSettings = getTouchGestureSettings();
    const gestureMedia = document.getElementById("license-gesture-media");
    const gestureSetlist = document.getElementById("license-gesture-setlist");
    const gesturePan = document.getElementById("license-gesture-pan");
    if (gestureMedia instanceof HTMLInputElement) gestureMedia.checked = gestureSettings.mediaSwipe;
    if (gestureSetlist instanceof HTMLInputElement) gestureSetlist.checked = gestureSettings.setlistSwipe;
    if (gesturePan instanceof HTMLInputElement) gesturePan.checked = gestureSettings.keybedPan;
    gestureMedia?.addEventListener("change", () => setTouchGestureEnabled("mediaSwipe", gestureMedia.checked));
    gestureSetlist?.addEventListener("change", () => setTouchGestureEnabled("setlistSwipe", gestureSetlist.checked));
    gesturePan?.addEventListener("change", () => setTouchGestureEnabled("keybedPan", gesturePan.checked));
    const sbCheckBtn = document.getElementById("license-sb-check-btn");
    const sbSummary = document.getElementById("license-sb-summary");
    const sbList = document.getElementById("license-sb-list");

    this.container?.querySelectorAll(".license-tab-btn").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const target = tabBtn.getAttribute("data-lic-tab");
        if (!target) return;
        this.activeTab = target;
        this.container?.querySelectorAll(".license-tab-btn").forEach((b) => {
          const isAct = b === tabBtn;
          b.classList.toggle("active", isAct);
          b.setAttribute("aria-selected", isAct ? "true" : "false");
        });
        this.container?.querySelectorAll(".license-tab-pane").forEach((pane) => {
          pane.hidden = pane.getAttribute("data-lic-pane") !== target;
        });
        if (target === "banks" && sbList && sbList.children.length === 0) {
          sbCheckBtn?.click();
        }
      });
    });

    const SOUNDBANK_MANIFEST_URL =
      "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/manifest.json";

    // Built-in soundbanks-v1 manifest fallback for Android WebView (GitHub Releases 302
    // redirects to release-assets.githubusercontent.com without CORS headers, blocking
    // browser fetch() while native Android HttpURLConnection downloads work cleanly).
    const BUILTIN_SOUNDBANK_MANIFEST = {
      schema: "soundgig-soundbanks-manifest-v1",
      tag: "soundbanks-v1",
      totalBanks: 364,
      packs: [
        {
          id: "core-keys",
          label: "Core Keys & EPs",
          description:
            "Grand Pianos, DX7 & Vintage Electric Pianos, Organs, Clavs & Mallets",
          filename: "soundgig-pack-core-keys.zip",
          url: "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/soundgig-pack-core-keys.zip",
          sizeBytes: 738627722,
          bankCount: 76,
          sha256:
            "3a7f7560fff052e586daac6da3d1fdd1d1cbf20edf3be782b3d985c340543d47",
        },
        {
          id: "synths-pads",
          label: "Synths, Leads & Pads",
          description:
            "Triton/M1/EOS Leads, Lush Pads, Choirs, Brass & Atmospheric Textures",
          filename: "soundgig-pack-synths-pads.zip",
          url: "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/soundgig-pack-synths-pads.zip",
          sizeBytes: 760625948,
          bankCount: 184,
          sha256:
            "b54479d591437c0220de342380bc2ecaf2ab7205be286fd362a1ab5f88a61660",
        },
        {
          id: "guitars-winds-strings",
          label: "Guitars, Bass, Winds & Strings",
          description:
            "Acoustic/Electric Guitars, Basses, Saxophones, Brass, Strings & World",
          filename: "soundgig-pack-guitars-winds-strings.zip",
          url: "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/soundgig-pack-guitars-winds-strings.zip",
          sizeBytes: 967291246,
          bankCount: 75,
          sha256:
            "1e27a56c9e184712a78b6a5a2844d2a9588cb8c0222a296339d5028d8d11ddf0",
        },
        {
          id: "drums-sfx",
          label: "Drums, Grooves & Stage SFX",
          description:
            "MPC Drum Kits, Percussion, Concert Crowd & DJ/Sci-Fi Stage SFX",
          filename: "soundgig-pack-drums-sfx.zip",
          url: "https://github.com/ewceniza9009/soundgig/releases/download/soundbanks-v1/soundgig-pack-drums-sfx.zip",
          sizeBytes: 67897917,
          bankCount: 29,
          sha256:
            "d6eb7c1d9be66253a25f8a36f408435e4db93f8bb275b62777849cbd35c5b118",
        },
      ],
    };

    sbCheckBtn?.addEventListener("click", async () => {
      if (!sbSummary || !sbList) return;
      sbCheckBtn.disabled = true;
      sbSummary.textContent = "Checking installed banks & manifest...";
      try {
        const status = await rustBridge.getSoundbankStatus?.();
        let manifest = null;
        try {
          const res = await fetch(SOUNDBANK_MANIFEST_URL);
          if (res.ok) {
            manifest = await res.json();
          }
        } catch (_corsOrNetErr) {
          // GitHub Releases does not send CORS headers; fall back to built-in manifest
        }
        if (!manifest || !Array.isArray(manifest.packs)) {
          manifest = BUILTIN_SOUNDBANK_MANIFEST;
        }
        const packs = Array.isArray(manifest?.packs) ? manifest.packs : [];
        const installedText = status
          ? `${status.installedCount} banks installed · ${status.freeSpaceMb} MB free`
          : `${manifest?.totalBanks || 364} banks in library`;
        sbSummary.textContent = installedText;
        if (this._sbPollTimer) {
          clearInterval(this._sbPollTimer);
          this._sbPollTimer = null;
        }
        const sbQueue = [];
        let sbQueueRunning = false;

        const setRowStatus = (btn, text, tone = "") => {
          const row = btn?.closest?.(".sb-pack-row");
          const el = row?.querySelector(".sb-row-status");
          if (!el) return;
          el.textContent = text || "";
          el.className = `sb-row-status${tone ? ` is-${tone}` : ""}`;
        };

        const restoreBtnIdle = (btn, repair) => {
          if (!btn) return;
          btn.disabled = false;
          btn.classList.remove("is-busy");
          if (btn.dataset.installed === "1") {
            btn.classList.add("is-icon");
            btn.innerHTML = sgIcon("refresh", 12);
          } else if (repair) {
            btn.classList.remove("is-icon");
            btn.classList.add("is-corrupt");
            btn.innerHTML = `${sgIcon("refresh", 11)} FIX`;
          } else {
            btn.classList.remove("is-icon", "is-corrupt");
            btn.innerHTML = `${sgIcon("download", 11)} GET`;
          }
        };

        const attachProgressPoll = (btn, packId, repair) => {
          if (this._sbPollTimer) {
            clearInterval(this._sbPollTimer);
            this._sbPollTimer = null;
          }
          let pollBusy = false;
          this._sbPollTimer = setInterval(async () => {
            if (pollBusy) return;
            pollBusy = true;
            try {
              if (!btn.isConnected) {
                clearInterval(this._sbPollTimer);
                this._sbPollTimer = null;
                sbQueueRunning = false;
                return;
              }
              const st = await rustBridge.getSoundbankStatus?.();
              if (!st) {
                clearInterval(this._sbPollTimer);
                this._sbPollTimer = null;
                restoreBtnIdle(btn, repair);
                sbQueueRunning = false;
                runNextQueuedPack();
                return;
              }
              if (st.downloading) {
                btn.disabled = true;
                btn.classList.remove("is-icon");
                btn.classList.add("is-busy");
                btn.textContent = `${st.progressPct ?? 0}%`;
                setRowStatus(
                  btn,
                  repair ? `Repairing… ${st.progressPct ?? 0}%` : `Downloading… ${st.progressPct ?? 0}%`,
                  "busy",
                );
              } else {
                clearInterval(this._sbPollTimer);
                this._sbPollTimer = null;
                if (st.lastError) {
                  recordSessionEvent(
                    "bank-repair-error",
                    `Soundbank ${repair ? "repair" : "download"} failed: ${packId}`,
                    { packId, error: st.lastError },
                  );
                  restoreBtnIdle(btn, repair);
                  setRowStatus(btn, "Failed — tap to retry", "error");
                  sbSummary.textContent = `Download error: ${st.lastError}`;
                } else {
                  recordSessionEvent(
                    "bank-repair",
                    `Soundbank ${repair ? "repaired" : "downloaded"}: ${packId}`,
                    { packId },
                  );
                  btn.dataset.installed = "1";
                  btn.dataset.repair = "1";
                  btn.classList.remove("is-busy", "is-corrupt");
                  btn.classList.add("is-icon");
                  btn.innerHTML = sgIcon("refresh", 12);
                  btn.title = "Repair / Re-download pack";
                  btn.setAttribute("aria-label", `Repair ${packId}`);
                  btn.disabled = false;
                  const badge = btn.parentElement?.querySelector(".sb-installed-badge");
                  if (badge) {
                    badge.style.display = "inline-flex";
                  }
                  setRowStatus(btn, repair ? "Verified & repaired" : "Installed & verified", "ok");
                  sbSummary.textContent = `${st.installedCount} banks · ${st.freeSpaceMb} MB free`;
                }
                sbQueueRunning = false;
                runNextQueuedPack();
              }
            } catch (err) {
              clearInterval(this._sbPollTimer);
              this._sbPollTimer = null;
              restoreBtnIdle(btn, repair);
              setRowStatus(btn, "Status interrupted", "error");
              sbSummary.textContent = `Download status error: ${err?.message || "interrupted"}`;
              sbQueueRunning = false;
              runNextQueuedPack();
            } finally {
              pollBusy = false;
            }
          }, 800);
        };

        const runNextQueuedPack = async () => {
          if (sbQueueRunning || sbQueue.length === 0) return;
          sbQueueRunning = true;
          const item = sbQueue.shift();
          const { btn, packId, url, sha256, repair } = item;
          btn.disabled = true;
          btn.classList.remove("is-icon");
          btn.classList.add("is-busy");
          btn.textContent = "…";
          setRowStatus(btn, repair ? "Repairing…" : "Starting download…", "busy");
          saveAutoGigBackupBeforeRiskyChange();
          let r = null;
          try {
            r = await rustBridge.downloadSoundbankPack?.({
              packId,
              url,
              sha256,
              repair: !!repair,
            });
          } catch (err) {
            r = { ok: false, error: err?.message || "invoke_failed" };
          }
          if (!r?.ok) {
            if (r?.error === "download_already_in_progress") {
              try {
                const st = await rustBridge.getSoundbankStatus?.();
                if (st?.downloading) {
                  const activeId = st.activePackId || "";
                  if (activeId && activeId !== packId) {
                    sbQueue.unshift(item);
                    const activeBtn = Array.from(
                      sbList.querySelectorAll(".sb-dl-btn"),
                    ).find((b) => b.getAttribute("data-pack-id") === activeId);
                    if (activeBtn) {
                      activeBtn.disabled = true;
                      activeBtn.classList.remove("is-icon");
                      activeBtn.classList.add("is-busy");
                      activeBtn.textContent = `${st.progressPct ?? 0}%`;
                      setRowStatus(activeBtn, `Downloading… ${st.progressPct ?? 0}%`, "busy");
                      attachProgressPoll(
                        activeBtn,
                        activeId,
                        activeBtn.dataset.repair === "1",
                      );
                      return;
                    }
                  }
                  attachProgressPoll(btn, activeId || packId, !!repair);
                  return;
                }
              } catch {}
            }
            recordSessionEvent(
              "bank-repair-error",
              `${repair ? "Repair" : "Download"} request failed: ${packId}`,
              { packId, error: r?.error || "unknown" },
            );
            if (r?.error === "android_only") {
              restoreBtnIdle(btn, repair);
              setRowStatus(btn, "Android only — download on tablet", "error");
              sbSummary.textContent = "Pack downloads are available on the Android app.";
            } else {
              restoreBtnIdle(btn, repair);
              setRowStatus(btn, "Request failed — tap to retry", "error");
              sbSummary.textContent = `Download error: ${r?.error || "interrupted"}`;
            }
            sbQueueRunning = false;
            runNextQueuedPack();
            return;
          }
          attachProgressPoll(btn, packId, !!repair);
        };

        const enqueuePackBtn = (btn, forceRepair = false) => {
          if (btn.disabled) return;
          const isRepair = forceRepair || btn.dataset.repair === "1";
          const packId = btn.getAttribute("data-pack-id") || "";
          if (sbQueue.some((q) => q.packId === packId)) return;
          const url = btn.getAttribute("data-url") || "";
          const sha256 = btn.getAttribute("data-sha") || "";
          btn.disabled = true;
          btn.classList.remove("is-icon");
          btn.classList.add("is-busy");
          btn.textContent = sbQueueRunning ? "…" : "0%";
          setRowStatus(btn, sbQueueRunning ? "Queued…" : isRepair ? "Repairing…" : "Starting…", "busy");
          sbQueue.push({ btn, packId, url, sha256, repair: isRepair });
          runNextQueuedPack();
        };

        const packReceipts =
          status && typeof status.packs === "object" && status.packs
            ? status.packs
            : {};
        const allBanksPresent =
          !!status &&
          Number(status.installedCount) >= Number(manifest?.totalBanks || 364);

        const getPackState = (p) => {
          const rec = packReceipts[p.id];
          if (rec) {
            const shaOk =
              !p.sha256 ||
              !rec.sha256 ||
              String(rec.sha256).toLowerCase() === String(p.sha256).toLowerCase();
            if (rec.intact && shaOk) return "installed";
            return "corrupt";
          }
          if (allBanksPresent) return "installed";
          return "missing";
        };

        const missingOrCorruptCount = packs.filter(
          (p) => getPackState(p) !== "installed",
        ).length;
        const downloadAllHtml =
          missingOrCorruptCount > 0
            ? `<div style="display:flex;justify-content:flex-end;margin-bottom:4px;"><button type="button" class="activate-submit-btn" id="sb-download-all-btn" style="width:auto;height:26px;padding:0 10px;font-size:10px;display:inline-flex;align-items:center;gap:4px;">${sgIcon("download", 11)} GET ALL (${missingOrCorruptCount})</button></div>`
            : "";

        sbList.innerHTML =
          downloadAllHtml +
          packs
            .map((p) => {
              const state = getPackState(p);
              const isInstalled = state === "installed";
              const isCorrupt = state === "corrupt";
              const btnHtml = isInstalled
                ? sgIcon("refresh", 12)
                : isCorrupt
                  ? `${sgIcon("refresh", 11)} FIX`
                  : `${sgIcon("download", 11)} GET`;
              const btnTitle = isInstalled
                ? "Repair / Re-download pack"
                : isCorrupt
                  ? "Repair missing or corrupted files"
                  : "Download soundbank pack";
              const btnClass = isInstalled
                ? "sb-dl-btn is-icon"
                : isCorrupt
                  ? "sb-dl-btn is-corrupt"
                  : "sb-dl-btn";
              return `
              <div class="sb-pack-row">
                <div class="sb-pack-info">
                  <div class="sb-pack-name">${esc(p.label)} <span class="sb-pack-meta">(${p.bankCount} · ${(p.sizeBytes / 1048576).toFixed(0)}MB)</span></div>
                  <div class="sb-pack-desc">${esc(p.description || "")}</div>
                  <span class="sb-row-status" aria-live="polite"></span>
                </div>
                <div class="sb-pack-actions">
                  <span class="sb-installed-badge" title="Installed &amp; verified" style="display:${isInstalled ? "inline-flex" : "none"};">${sgIcon("check", 12)}</span>
                  <button type="button" class="${btnClass}" data-pack-id="${esc(p.id)}" data-url="${esc(p.url)}" data-sha="${esc(p.sha256 || "")}" data-installed="${isInstalled ? "1" : "0"}" data-repair="${isInstalled || isCorrupt ? "1" : "0"}" title="${btnTitle}" aria-label="${btnTitle}">${btnHtml}</button>
                </div>
              </div>
            `;
            })
            .join("");
        const dlAllBtn = document.getElementById("sb-download-all-btn");
        dlAllBtn?.addEventListener("click", () => {
          sbList.querySelectorAll(".sb-dl-btn").forEach((b) => {
            if (b.dataset.installed !== "1") enqueuePackBtn(b);
          });
        });
        sbList.querySelectorAll(".sb-dl-btn").forEach((btn) => {
          btn.addEventListener("click", () => enqueuePackBtn(btn));
        });
        if (status?.downloading && status.activePackId) {
          const activeBtn = Array.from(
            sbList.querySelectorAll(".sb-dl-btn"),
          ).find((b) => b.getAttribute("data-pack-id") === status.activePackId);
          if (activeBtn) {
            activeBtn.disabled = true;
            activeBtn.textContent = `${status.progressPct || 0}%`;
            sbQueueRunning = true;
            attachProgressPoll(
              activeBtn,
              status.activePackId,
              activeBtn.dataset.repair === "1",
            );
          }
        }
      } catch (err) {
        sbSummary.textContent = `Manifest not published yet (${err?.message || "offline"}).`;
      } finally {
        sbCheckBtn.disabled = false;
      }
    });

    geminiSaveBtn?.addEventListener("click", () => {
      const val = geminiInput?.value?.trim() || "";
      let targetProvider = getAiProvider();
      if (/^nvapi-/i.test(val)) {
        targetProvider = "nvidia";
        setAiProvider("nvidia");
        setNvidiaApiKey(val);
      } else if (/^(AIza|AQ\.)/.test(val)) {
        targetProvider = "gemini";
        setAiProvider("gemini");
        setGeminiApiKey(val);
      } else if (targetProvider === "nvidia") {
        setNvidiaApiKey(val);
      } else {
        setGeminiApiKey(val);
      }
      if (aiProviderSelect) aiProviderSelect.value = getAiProvider();
      const isNvidia = targetProvider === "nvidia";
      syncAiProviderUi();
      announceStatus(
        val
          ? `${isNvidia ? "NVIDIA NIM" : "Gemini AI Studio"} API key saved`
          : `${isNvidia ? "NVIDIA NIM" : "Gemini AI Studio"} API key cleared`,
      );
    });

    aiTestBtn?.addEventListener("click", async () => {
      const val = geminiInput?.value?.trim() || "";
      if (val) {
        if (/^nvapi-/i.test(val)) {
          setAiProvider("nvidia");
          setNvidiaApiKey(val);
        } else if (/^(AIza|AQ\.)/.test(val)) {
          setAiProvider("gemini");
          setGeminiApiKey(val);
        } else if (getAiProvider() === "nvidia") {
          setNvidiaApiKey(val);
        } else {
          setGeminiApiKey(val);
        }
        if (aiProviderSelect) aiProviderSelect.value = getAiProvider();
      }
      aiTestBtn.disabled = true;
      if (geminiStatus) geminiStatus.textContent = "Testing AI connection...";
      try {
        const res = await testAiConnection();
        if (geminiStatus) geminiStatus.textContent = res.message;
        announceStatus(res.ok ? "AI connection succeeded" : "AI connection failed");
      } finally {
        aiTestBtn.disabled = false;
      }
    });

    geminiClearBtn?.addEventListener("click", () => {
      const isNvidia = getAiProvider() === "nvidia";
      if (isNvidia) {
        clearNvidiaApiKey();
      } else {
        clearGeminiApiKey();
      }
      syncAiProviderUi();
      announceStatus(`${isNvidia ? "NVIDIA NIM" : "Gemini AI Studio"} API key cleared`);
    });

    backupExportBtn?.addEventListener("click", async () => {
      try {
        const bundle = exportFullGigBackup();
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
        const stamp = new Date().toISOString().slice(0, 10);
        const filename = `SoundGig-GigBackup-${stamp}.sgbackup.json`;
        const exportedTarget = await downloadBlob(filename, blob);
        const location =
          typeof exportedTarget === "string" && exportedTarget.includes("/")
            ? exportedTarget
            : filename;
        if (backupStatus) {
          backupStatus.textContent = `Exported ${bundle.keyCount} gig data sections to ${location}`;
        }
        announceStatus(`Full gig backup exported to ${location}`);
        await CustomModal.alert(
          "Backup Exported",
          `Saved ${bundle.keyCount} gig sections to:\n${location}`,
        );
      } catch (err) {
        const msg = err?.message || "error";
        if (backupStatus) backupStatus.textContent = `Backup export failed: ${msg}`;
        await CustomModal.alert("Export Failed", `Could not export backup: ${msg}`);
      }
    });

    backupImportBtn?.addEventListener("click", () => {
      backupFileInput?.click();
    });

    backupSyncBtn?.addEventListener("click", () => {
      void this.localSyncModal?.open();
    });

    showBootBtn?.addEventListener("click", () => {
      showBootLoaderPreview();
    });

    showSplashBtn?.addEventListener("click", () => {
      showSplashScreenPreview();
    });

    backupRestoreLastBtn?.addEventListener("click", async () => {
      const confirmed = await CustomModal.confirm(
        "Restore Last Gig",
        "Restore the latest automatic recovery snapshot? The app will reload.",
      );
      if (!confirmed) return;
      const restored = restoreAutoGigBackup();
      if (backupStatus) {
        backupStatus.textContent = restored
          ? "Restoring automatic gig snapshot..."
          : "Automatic gig snapshot could not be restored.";
      }
    });

    backupFileInput?.addEventListener("change", async (e) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        saveAutoGigBackupBeforeRiskyChange();
        const res = importFullGigBackup(text);
        if (!res.ok) {
          if (backupStatus) backupStatus.textContent = `Import rejected: ${res.error}`;
          await CustomModal.alert("Import Failed", res.error);
          return;
        }
        if (backupStatus) {
          backupStatus.textContent = `Restored ${res.restoredCount} gig sections from ${file.name}! Reload to refresh all views.`;
        }
        announceStatus(`Restored ${res.restoredCount} gig backup sections`);
        const shouldReload = await CustomModal.confirm(
          "Backup Imported",
          `Restored ${res.restoredCount} gig sections from ${file.name}.\n\nReload SoundGig Studio now to apply all restored settings?`,
          { confirmLabel: "RELOAD NOW", cancelLabel: "LATER" },
        );
        if (shouldReload) window.location.reload();
      } catch (err) {
        const msg = err?.message || "error";
        if (backupStatus) backupStatus.textContent = `Import failed: ${msg}`;
        await CustomModal.alert("Import Failed", `Could not import backup: ${msg}`);
      } finally {
        e.target.value = "";
      }
    });

    memBtn?.addEventListener("click", () => {
      const hud = getComponent("gigHud");
      this.close();
      hud?.toggleLoggerPanel?.();
    });

    this.container?.querySelectorAll(".license-accent-dot").forEach((dot) => {
      dot.addEventListener("click", () => {
        const id = dot.getAttribute("data-accent-id") || "amber";
        setAccent(id);
        const label = ACCENT_PRESETS.find((p) => p.id === id)?.label || id;
        announceStatus(`Accent color set to ${label}`);
        this.render();
        this.bindEvents();
      });
    });

    ecoBtn?.addEventListener("click", () => {
      const enabled = batterySaver.toggle();
      announceStatus(
        enabled ? "Gig Battery Saver enabled" : "Gig Battery Saver disabled",
      );
      this.render();
      this.bindEvents();
    });

    rippleBtn?.addEventListener("click", () => {
      const enabled = toggleKeyRipple();
      announceStatus(
        enabled
          ? "Key press ripple animation enabled"
          : "Key press ripple animation disabled",
      );
      this.render();
      this.bindEvents();
    });

    traceBtn?.addEventListener("click", () => {
      const enabled = toggleKeyboardChordTrace();
      announceStatus(
        enabled
          ? "Keyboard chord trace enabled"
          : "Keyboard chord trace disabled",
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
        animateInputShake(resultEl);
        animateInputShake(codeInput);
      }
    };

    const fileChooseBtn = document.getElementById("license-file-choose-btn");
    const fileInputEl = document.getElementById("license-file-input");
    const fileNameEl = document.getElementById("license-file-name");
    fileChooseBtn?.addEventListener("click", () => {
      fileInputEl?.click();
    });
    fileInputEl?.addEventListener("change", () => {
      const f = fileInputEl instanceof HTMLInputElement ? fileInputEl.files?.[0] : null;
      if (fileNameEl) {
        fileNameEl.textContent = f?.name || "No file selected";
      }
    });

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
      const confirmed = await CustomModal.confirm(
        "Clear License",
        "Clear the license stored on this machine?",
      );
      if (!confirmed) return;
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
    rustBridge.syncMemoryPill?.();
    rustBridge.wakeTelemetry?.();
    getComponent("gigHud")?.updateMemoryLogger?.();
  }

  close() {
    this.isOpen = false;
    this.activeTab = "pro";
    this.promptReason = null;
    if (this._sbPollTimer) {
      clearInterval(this._sbPollTimer);
      this._sbPollTimer = null;
    }
    const backdrop = document.getElementById("license-backdrop");
    if (backdrop) backdrop.classList.remove("open");
  }
}

// @ts-check
/**
 * Live Performance Health Dashboard.
 * Read-only control-plane status for audio, MIDI, memory, banks, patch loading,
 * battery saver, battery level, and crash/recovery evidence.
 */

import "../css/performance-health.css";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { audioCore } from "../audio/audio-core.js";
import { midiManager } from "../midi/midi-manager.js";
import { batterySaver } from "../utils/battery-saver.js";
import { escapeHtml } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";
import { buildHealthSnapshot } from "../utils/performance-health.js";
import {
  clearSessionTimeline,
  exportSessionTimeline,
  getSessionTimeline,
} from "../storage/session-timeline.js";

export class PerformanceHealthModal {
  constructor(opts = {}) {
    this.getContext = opts.getContext || (() => ({}));
    this.isOpen = false;
    this._el = null;
    this._unsub = null;
    this._batteryLevel = null;
  }

  async _readBattery() {
    try {
      const battery = await /** @type {Navigator & { getBattery?: () => Promise<{ level?: number }> }} */ (navigator).getBattery?.();
      if (battery && typeof battery.level === "number") {
        this._batteryLevel = battery.level;
      }
    } catch {}
  }

  _readCrashLog() {
    try {
      const parsed = JSON.parse(localStorage.getItem("soundgig_crash_log") || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _render(snapshot) {
    if (!this._el) return;
    /** @type {Array<[string, Array<[string, string]>]>} */
    const sections = [
      ["AUDIO", [["MODE", snapshot.mode], ["OUTPUT", snapshot.output], ["SHARING", snapshot.sharing], ["LATENCY", snapshot.latency], ["XRUNS", String(snapshot.xruns)], ["DSP", snapshot.render], ["VOICES", snapshot.voices]]],
      ["SOUND LIBRARY", [["BANKS", snapshot.banks], ["MISSING BANKS", String(snapshot.missingBanks)], ["PATCH", snapshot.patch], ["RIG", snapshot.rig]]],
      ["DEVICE", [["RAM", snapshot.ram], ["BATTERY SAVER", snapshot.batterySaver], ["BATTERY", snapshot.battery]]],
      ["CONNECTION & RECOVERY", [["MIDI", snapshot.midi], ["LAST CRASH", snapshot.crash]]],
    ];
    const body = this._el.querySelector(".sg-health-body");
    if (!body) return;
    body.innerHTML = sections
      .map(([title, rows]) => `
        <section class="sg-health-section">
          <h3>${escapeHtml(title)}</h3>
          ${rows.map(([label, value]) => `
            <div class="sg-health-row">
              <span>${escapeHtml(label)}</span>
              <strong>${escapeHtml(value)}</strong>
            </div>
          `).join("")}
        </section>
      `)
      .join("");
    const warning = this._el.querySelector(".sg-health-warning");
    if (warning) {
      warning.textContent =
        snapshot.patchError ||
        (snapshot.missingBanks > 0
          ? `${snapshot.missingBanks} soundbanks not cached — use Soundbank Library Manager to repair/download.`
          : snapshot.xruns > 0
            ? `${snapshot.xruns} XRuns detected — check USB/audio route or buffer profile.`
            : "No current health warnings.");
    }
  }

  _paint() {
    const snapshot = buildHealthSnapshot({
      telemetry: rustBridge.telemetry,
      context: this.getContext(),
      batteryLevel: this._batteryLevel,
      crashLog: this._readCrashLog(),
      nativeMode: rustBridge.enabled,
      currentSink: audioCore.currentSinkId,
      selectedMidiOutputs: midiManager.getSelectedMidiOutputs?.() || [],
      batterySaverEnabled: batterySaver.isEnabled(),
    });
    this._render(snapshot);
    const timelineEl = this._el?.querySelector(".sg-health-timeline");
    if (timelineEl) {
      timelineEl.innerHTML = getSessionTimeline()
        .slice(0, 20)
        .map((entry) => `
          <div class="sg-health-timeline-row">
            <span>${escapeHtml(entry.ts?.slice(11, 19) || "")}</span>
            <strong>${escapeHtml(entry.type?.toUpperCase() || "INFO")}</strong>
            <em>${escapeHtml(entry.message || "")}</em>
          </div>
        `)
        .join("");
    }
    const timelineCount = this._el?.querySelector(".sg-health-timeline-count");
    if (timelineCount) timelineCount.textContent = `${getSessionTimeline().length} EVENTS`;
  }

  open() {
    if (this.isOpen) return;
    if (!this._el) {
      const el = document.createElement("div");
      el.className = "sg-health-backdrop";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-label", "Performance Health Dashboard");
      el.innerHTML = `
        <div class="sg-health-dialog">
          <div class="sg-health-header">
            <div>
              <h2>PERFORMANCE HEALTH</h2>
              <p>Live audio, MIDI, memory, bank, patch, battery, and crash status.</p>
            </div>
            <button type="button" class="sg-health-close" aria-label="Close health dashboard">${sgIcon("close", 14)}</button>
          </div>
          <div class="sg-health-warning" role="status"></div>
          <div class="sg-health-body"></div>
          <div class="sg-health-actions">
            <button type="button" class="sg-health-export">EXPORT HEALTH REPORT</button>
            <button type="button" class="sg-health-clear-crash">CLEAR CRASH REPORT</button>
          </div>
          <div class="sg-health-timeline-toolbar">
            <div class="sg-health-timeline-title">SESSION TIMELINE</div>
            <span class="sg-health-timeline-count">0 EVENTS</span>
            <button type="button" class="sg-health-timeline-export">EXPORT JSON</button>
            <button type="button" class="sg-health-timeline-clear">CLEAR</button>
          </div>
          <div class="sg-health-timeline"></div>
        </div>
      `;
      document.body.appendChild(el);
      this._el = el;
      el.querySelector(".sg-health-close")?.addEventListener("click", () => this.close());
      el.querySelector(".sg-health-export")?.addEventListener("click", () => {
        const snapshot = buildHealthSnapshot({
          telemetry: rustBridge.telemetry,
          context: this.getContext(),
          batteryLevel: this._batteryLevel,
          crashLog: this._readCrashLog(),
          nativeMode: rustBridge.enabled,
          currentSink: audioCore.currentSinkId,
          selectedMidiOutputs: midiManager.getSelectedMidiOutputs?.() || [],
          batterySaverEnabled: batterySaver.isEnabled(),
        });
        const report = {
          schema: "soundgig-performance-health-v1",
          exportedAt: new Date().toISOString(),
          snapshot,
          timeline: getSessionTimeline(),
        };
        const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `SoundGig-Health-Report-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      el.querySelector(".sg-health-clear-crash")?.addEventListener("click", () => {
        try {
          localStorage.removeItem("soundgig_crash_log");
          /** @type {Window & { __midikeyCrashLog?: unknown[] }} */ (window).__midikeyCrashLog = [];
        } catch {}
        this._paint();
      });
      el.querySelector(".sg-health-timeline-export")?.addEventListener("click", () => {
        const payload = exportSessionTimeline();
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `SoundGig-Session-Timeline-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      el.querySelector(".sg-health-timeline-clear")?.addEventListener("click", () => {
        clearSessionTimeline();
        this._paint();
      });
      el.addEventListener("click", (e) => {
        if (e.target === el) this.close();
      });
    }
    this.isOpen = true;
    this._el.classList.add("open");
    this._paint();
    void this._readBattery().then(() => this._paint());
    this._unsub = rustBridge.onTelemetry(() => this._paint());
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._el?.classList.remove("open");
    this._unsub?.();
    this._unsub = null;
  }
}

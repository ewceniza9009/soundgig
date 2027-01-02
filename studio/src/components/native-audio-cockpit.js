/**
 * Native Rust Audio & MIDI Cockpit Popover
 * Anchored floating studio panel for Windows WASAPI / Android Oboe output,
 * hardware USB MIDI input, real-time Rust DSP telemetry, and touch-first
 * Smart MIDI Auto-Learn & Controller Profiles.
 */

import { rustBridge } from "../audio/rust-native-bridge.js";
import {
  MIDI_CONTROLLER_PROFILES,
  MIDI_LEARN_TARGETS,
  getTargetMeta,
  midiLearnManager,
} from "../midi/midi-learn.js";
import { getVelocityCurve, setVelocityCurve } from "../midi/velocity-curve.js";
import { sgIcon } from "../utils/icons.js";
import { CustomModal } from "./custom-modal.js";

class NativeAudioCockpit {
  constructor() {
    this.el = null;
    this.isOpen = false;
    this.activeTab = "hardware"; // "hardware" | "learn"
    this.devices = null;
    this._onOpenDetailedModal = null;
    this._unsubTelemetry = null;
    this._unsubMidiLearn = null;
    this._outsideHandler = (e) => {
      if (this.isOpen && this.el && !this.el.contains(e.target)) {
        if (
          e.target.closest("#hud-audio-midi-pill") ||
          e.target.closest("#hud-latency-pill") ||
          e.target.closest("#hud-midi-pill")
        ) {
          return;
        }
        this.close();
      }
    };
    window.addEventListener("click", this._outsideHandler);
  }

  setOnOpenDetailedModal(cb) {
    this._onOpenDetailedModal = typeof cb === "function" ? cb : null;
  }

  async toggle(anchorEl) {
    if (this.isOpen) {
      this.close();
      return;
    }
    await this.open(anchorEl);
  }

  async open(anchorEl, initialTab = null) {
    if (!rustBridge.enabled) return;
    if (initialTab === "learn" || initialTab === "hardware") {
      this.activeTab = initialTab;
    }
    this.devices = await rustBridge.listDevices();
    if (this.devices?.currentMidiPort) {
      midiLearnManager.onControllerDetected(this.devices.currentMidiPort);
    }
    this.isOpen = true;
    this._ensureEl();
    this._render();
    this._position(anchorEl);
    this.el.style.display = "block";
    if (!this._unsubTelemetry) {
      this._unsubTelemetry = rustBridge.onTelemetry((t) => {
        if (this.isOpen) this._paintLiveStats(t);
      });
    }
    if (!this._unsubMidiLearn) {
      this._unsubMidiLearn = midiLearnManager.subscribe(() => {
        if (this.isOpen && this.activeTab === "learn") {
          this._renderLearnSection();
        }
      });
    }
  }

  close() {
    this.isOpen = false;
    if (midiLearnManager.isLearningActive()) {
      midiLearnManager.cancelLearning();
    }
    if (this.el) this.el.style.display = "none";
  }

  _isLightTheme() {
    return (
      typeof document !== "undefined" &&
      (document.documentElement.getAttribute("data-theme") || "dark") === "light"
    );
  }

  _palette() {
    if (this._isLightTheme()) {
      return {
        isLight: true,
        bg: "linear-gradient(180deg,#ffffff 0%,#f1f5f9 100%)",
        border: "rgba(15,23,42,0.18)",
        shadow: "0 16px 40px rgba(15,23,42,0.18),0 0 0 1px rgba(15,23,42,0.06) inset",
        text: "#0f172a",
        title: "#0f172a",
        muted: "#475569",
        subtle: "#64748b",
        divider: "rgba(15,23,42,0.1)",
        cardBg: "#ffffff",
        cardBorder: "#cbd5e1",
        selBg: "#ffffff",
        selBorder: "#cbd5e1",
        selText: "#0f172a",
        selChevron: "%23475569",
        activeTabBg: "#e0f2fe",
        activeTabBorder: "#0284c7",
        activeTabText: "#0369a1",
        idleTabBg: "#f8fafc",
        idleTabBorder: "#cbd5e1",
        idleTabText: "#475569",
        latColor: "#047857",
        dspColor: "#0369a1",
        voicesColor: "#6d28d9",
        ramColor: "#b45309",
        rescanBg: "#ffedd5",
        rescanBorder: "#ea580c",
        rescanText: "#9a3412",
        learnRowBg: "#ffffff",
        learnRowBorder: "#e2e8f0",
        learnActiveBg: "#fef3c7",
        learnActiveBorder: "#d97706",
        learnBtnBg: "#e0f2fe",
        learnBtnBorder: "#0284c7",
        learnBtnText: "#0369a1",
        learnBtnActiveBg: "#fef3c7",
        learnBtnActiveBorder: "#d97706",
        learnBtnActiveText: "#92400e",
        wizardBg: "linear-gradient(180deg,#fef3c7,#fde68a)",
        wizardBorder: "#d97706",
        wizardText: "#92400e",
        clearBg: "#f1f5f9",
        clearBorder: "#cbd5e1",
        clearText: "#475569",
        mappedText: "#047857",
        autoOnBg: "#d1fae5",
        autoOnBorder: "#10b981",
        autoOnText: "#047857",
        autoOffBg: "#f1f5f9",
        autoOffBorder: "#cbd5e1",
        autoOffText: "#475569",
      };
    }
    return {
      isLight: false,
      bg: "linear-gradient(180deg,#181c26 0%,#11141c 100%)",
      border: "rgba(255,118,77,0.45)",
      shadow: "0 20px 50px rgba(0,0,0,0.65),0 0 0 1px rgba(255,255,255,0.05) inset",
      text: "#f1f5f9",
      title: "#fff",
      muted: "#94a3b8",
      subtle: "#64748b",
      divider: "rgba(255,255,255,0.08)",
      cardBg: "rgba(255,255,255,0.04)",
      cardBorder: "rgba(255,255,255,0.06)",
      selBg: "#0d1017",
      selBorder: "rgba(255,255,255,0.16)",
      selText: "#f8fafc",
      selChevron: "%2394a3b8",
      activeTabBg: "rgba(245,158,11,0.18)",
      activeTabBorder: "rgba(245,158,11,0.55)",
      activeTabText: "#fbbf24",
      idleTabBg: "rgba(255,255,255,0.03)",
      idleTabBorder: "rgba(255,255,255,0.1)",
      idleTabText: "#94a3b8",
      latColor: "#10b981",
      dspColor: "#38bdf8",
      voicesColor: "#a78bfa",
      ramColor: "#f59e0b",
      rescanBg: "rgba(255,118,77,0.15)",
      rescanBorder: "rgba(255,118,77,0.4)",
      rescanText: "#ff764d",
      learnRowBg: "rgba(255,255,255,0.03)",
      learnRowBorder: "rgba(255,255,255,0.07)",
      learnActiveBg: "rgba(245,158,11,0.16)",
      learnActiveBorder: "rgba(245,158,11,0.6)",
      learnBtnBg: "rgba(56,189,248,0.12)",
      learnBtnBorder: "rgba(56,189,248,0.4)",
      learnBtnText: "#7dd3fc",
      learnBtnActiveBg: "rgba(245,158,11,0.28)",
      learnBtnActiveBorder: "rgba(245,158,11,0.7)",
      learnBtnActiveText: "#fde68a",
      wizardBg: "linear-gradient(180deg,rgba(245,158,11,0.25),rgba(245,158,11,0.14))",
      wizardBorder: "rgba(245,158,11,0.55)",
      wizardText: "#fbbf24",
      clearBg: "rgba(255,255,255,0.04)",
      clearBorder: "rgba(255,255,255,0.12)",
      clearText: "#94a3b8",
      mappedText: "#34d399",
      autoOnBg: "rgba(16,185,129,0.18)",
      autoOnBorder: "rgba(16,185,129,0.5)",
      autoOnText: "#34d399",
      autoOffBg: "rgba(255,255,255,0.06)",
      autoOffBorder: "rgba(255,255,255,0.16)",
      autoOffText: "#94a3b8",
    };
  }

  _applyPopoverTheme() {
    if (!this.el) return;
    const p = this._palette();
    this.el.style.background = p.bg;
    this.el.style.border = `1px solid ${p.border}`;
    this.el.style.boxShadow = p.shadow;
    this.el.style.color = p.text;
  }

  _ensureEl() {
    if (this.el) {
      this._applyPopoverTheme();
      return;
    }
    const p = this._palette();
    const div = document.createElement("div");
    div.id = "sg-native-cockpit-popover";
    div.style.cssText = [
      "position:fixed",
      "z-index:10050",
      "width:420px",
      "max-width:calc(100vw - 20px)",
      "max-height:calc(100vh - 64px)",
      "overflow-y:auto",
      `background:${p.bg}`,
      `border:1px solid ${p.border}`,
      "border-radius:12px",
      `box-shadow:${p.shadow}`,
      "padding:14px 16px",
      `color:${p.text}`,
      "font-family:Inter,system-ui,sans-serif",
      "display:none",
    ].join(";");
    div.addEventListener("click", (e) => e.stopPropagation());
    document.body.appendChild(div);
    this.el = div;
  }

  _position(anchorEl) {
    if (!this.el) return;
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect();
      const top = Math.min(Math.max(10, window.innerHeight - 240), r.bottom + 8);
      const left = Math.max(10, Math.min(window.innerWidth - 430, r.right - 420));
      this.el.style.top = `${Math.max(10, top)}px`;
      this.el.style.left = `${left}px`;
    } else {
      this.el.style.top = "58px";
      this.el.style.right = "12px";
    }
  }

  _esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  _selStyle() {
    const p = this._palette();
    return [
      "width:100%",
      "height:36px",
      "line-height:34px",
      "padding:0 28px 0 10px",
      "border-radius:7px",
      `background-color:${p.selBg}`,
      `background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath fill='${p.selChevron}' d='M1 1l4 4 4-4'/%3E%3C/svg%3E")`,
      "background-repeat:no-repeat",
      "background-position:right 10px center",
      `color:${p.selText}`,
      `border:1px solid ${p.selBorder}`,
      "font-size:12px",
      "font-weight:600",
      "box-sizing:border-box",
      "overflow:hidden",
      "text-overflow:ellipsis",
      "white-space:nowrap",
      "cursor:pointer",
    ].join(";");
  }

  _render() {
    if (!this.el) return;
    this._applyPopoverTheme();
    const p = this._palette();
    const isLearn = this.activeTab === "learn";
    const tabBtnBase =
      "flex:1;min-width:0;height:32px;padding:0 6px;border-radius:7px;font-size:10.5px;font-weight:700;letter-spacing:0.4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;border:1px solid ";
    const activeTabStyle = `${tabBtnBase}${p.activeTabBorder};background:${p.activeTabBg};color:${p.activeTabText}`;
    const idleTabStyle = `${tabBtnBase}${p.idleTabBorder};background:${p.idleTabBg};color:${p.idleTabText}`;

    this.el.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid ${p.divider}">
        <div style="display:flex;align-items:center;gap:8px">
          <span style="width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981"></span>
          <strong style="font-size:12px;letter-spacing:0.8px;color:${p.title}">NATIVE RUST AUDIO &amp; MIDI</strong>
        </div>
        <button type="button" id="sg-cockpit-close" class="sg-cockpit-close" aria-label="Close Audio and MIDI Cockpit">${sgIcon("close", 14)}</button>
      </div>

      <div style="display:flex;gap:6px;margin-bottom:12px" role="tablist" aria-label="Audio and MIDI Cockpit Tabs">
        <button id="sg-cp-tab-hw" role="tab" aria-selected="${!isLearn}" style="${!isLearn ? activeTabStyle : idleTabStyle}">AUDIO &amp; MIDI</button>
        <button id="sg-cp-tab-learn" role="tab" aria-selected="${isLearn}" style="${isLearn ? activeTabStyle : idleTabStyle}">SMART MIDI LEARN</button>
        <button id="sg-cp-open-detailed" type="button" title="Open Detailed MIDI Out, Performance Settings &amp; Latency Modal" style="${idleTabStyle}">SETTINGS</button>
      </div>

      <div id="sg-cp-body"></div>
    `;

    this.el
      .querySelector("#sg-cockpit-close")
      ?.addEventListener("click", () => this.close());
    this.el.querySelector("#sg-cp-tab-hw")?.addEventListener("click", () => {
      if (midiLearnManager.isLearningActive()) {
        midiLearnManager.cancelLearning();
      }
      this.activeTab = "hardware";
      this._render();
    });
    this.el.querySelector("#sg-cp-tab-learn")?.addEventListener("click", () => {
      this.activeTab = "learn";
      this._render();
    });
    this.el.querySelector("#sg-cp-open-detailed")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.close();
      this._onOpenDetailedModal?.();
    });

    if (isLearn) {
      this._renderLearnSection();
    } else {
      this._renderHardwareSection();
    }
  }

  _renderHardwareSection() {
    const body = this.el?.querySelector("#sg-cp-body");
    if (!body) return;
    const d = this.devices || {
      audioDevices: [],
      currentAudioDevice: "Default Output",
      bufferFrames: 0,
      burstMode: 0,
      isAndroid: false,
      midiPorts: [],
      currentMidiPort: "No MIDI Device",
    };
    const isAndroid = Boolean(
      d.isAndroid ||
        (typeof window !== "undefined" && window.__SOUNDGIG_ANDROID__) ||
        (typeof document !== "undefined" &&
          document.documentElement.classList.contains("sg-android-native")),
    );
    const t = rustBridge.telemetry || {};
    const bufOpts = isAndroid
      ? [
          { v: 0, label: "Auto (Smart Low-Latency)" },
          { v: 1, label: "Ultra-Low (1× Burst · Snappiest)" },
          { v: 2, label: "Studio (2× Burst · Balanced)" },
          { v: 3, label: "Safe Stage (3× Burst · Max Headroom)" },
        ]
      : [
          { v: 0, label: "Auto (Native Default)" },
          { v: 128, label: "128 smp (~2.7ms Ultra-Low)" },
          { v: 256, label: "256 smp (~5.3ms Studio)" },
          { v: 512, label: "512 smp (~10.7ms Safe)" },
        ];
    const selectedBuf = isAndroid ? Number(d.burstMode ?? 0) : Number(d.bufferFrames ?? 0);
    const selStyle = this._selStyle();
    const p = this._palette();

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:12px">
        <div style="background:${p.cardBg};border:1px solid ${p.cardBorder};border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:${p.muted};letter-spacing:0.5px">LATENCY</div>
          <div id="sg-cp-lat" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:${p.latColor};white-space:nowrap">${t.latencyMs ? t.latencyMs.toFixed(1) + "ms" : "--"}</div>
        </div>
        <div style="background:${p.cardBg};border:1px solid ${p.cardBorder};border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:${p.muted};letter-spacing:0.5px">DSP TIME</div>
          <div id="sg-cp-dsp" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:${p.dspColor};white-space:nowrap">${t.renderUs ?? 0}µs</div>
        </div>
        <div style="background:${p.cardBg};border:1px solid ${p.cardBorder};border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:${p.muted};letter-spacing:0.5px">VOICES</div>
          <div id="sg-cp-voices" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:${p.voicesColor};white-space:nowrap">${t.activeVoices ?? 0}/64</div>
        </div>
        <div style="background:${p.cardBg};border:1px solid ${p.cardBorder};border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:${p.muted};letter-spacing:0.5px">.SGIG RAM</div>
          <div id="sg-cp-ram" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:${p.ramColor};white-space:nowrap">${Math.round(t.ramMb ?? 0)} MB</div>
        </div>
      </div>

      <div style="margin-bottom:10px">
        <label style="display:block;font-size:10px;font-weight:700;letter-spacing:0.6px;color:${p.muted};margin-bottom:5px">AUDIO OUTPUT</label>
        <select id="sg-cp-audio" style="${selStyle}">
          ${d.audioDevices
            .map(
              (name) =>
                `<option value="${this._esc(name)}" ${name === d.currentAudioDevice ? "selected" : ""}>${this._esc(name)}</option>`,
            )
            .join("")}
        </select>
      </div>

      <div style="margin-bottom:10px">
        <label style="display:block;font-size:10px;font-weight:700;letter-spacing:0.6px;color:${p.muted};margin-bottom:5px">AUDIO BUFFER PERIOD</label>
        <select id="sg-cp-buf" style="${selStyle}">
          ${bufOpts
            .map(
              (o) =>
                `<option value="${o.v}" ${selectedBuf === o.v ? "selected" : ""}>${o.label}</option>`,
            )
            .join("")}
        </select>
      </div>

      <div style="margin-bottom:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
          <label style="font-size:10px;font-weight:700;letter-spacing:0.6px;color:${p.muted}">USB HARDWARE MIDI INPUT</label>
          <button id="sg-cp-rescan" style="background:${p.rescanBg};border:1px solid ${p.rescanBorder};color:${p.rescanText};border-radius:5px;padding:3px 9px;font-size:10px;font-weight:700;cursor:pointer">RESCAN</button>
        </div>
        <select id="sg-cp-midi" style="${selStyle}">
          ${
            d.midiPorts.length === 0
              ? `<option value="">No USB MIDI Controller Detected</option>`
              : d.midiPorts
                  .map(
                    (name) =>
                      `<option value="${this._esc(name)}" ${name === d.currentMidiPort ? "selected" : ""}>${this._esc(name)}</option>`,
                  )
                  .join("")
          }
        </select>
      </div>

      <div style="margin-bottom:10px">
        <label for="sg-cp-vel-curve" style="display:block;font-size:10px;font-weight:700;letter-spacing:0.6px;color:${p.muted};margin-bottom:5px">MIDI VELOCITY CURVE</label>
        <select id="sg-cp-vel-curve" style="${selStyle}">
          ${[
            { v: "linear", label: "Linear (Natural 1:1 Keybed)" },
            { v: "punch", label: "Punch / Fast Bite (Boosts Light Touch)" },
            { v: "soft", label: "Soft / Wide Dynamic (Gentle Stays Warm)" },
            { v: "fixed", label: "Fixed 100 (Organ / Synth Full Level)" },
          ]
            .map(
              (o) =>
                `<option value="${o.v}" ${getVelocityCurve() === o.v ? "selected" : ""}>${o.label}</option>`,
            )
            .join("")}
          ${getVelocityCurve() === "custom" ? `<option value="custom" selected>Custom Curve</option>` : ""}
        </select>
      </div>

      ${(() => {
        let cue = { splitMonoCue: false, clickEnabled: false, clickBpm: 120, clickGain: 0.5 };
        try {
          const saved = JSON.parse(localStorage.getItem("soundgig_cue_routing") || "null");
          if (saved && typeof saved === "object") cue = { ...cue, ...saved };
        } catch {}
        return `
      <div style="margin-bottom:10px;padding:8px 10px;border-radius:8px;border:1px solid ${p.divider};background:${p.cardBg || "rgba(15,23,42,0.35)"}">
        <div style="font-size:10px;font-weight:700;letter-spacing:0.6px;color:${p.muted};margin-bottom:6px">LIVE BAND CUE ROUTING (FOH L / IEM R)</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
          <button id="sg-cp-split-mono" type="button" aria-pressed="${cue.splitMonoCue ? "true" : "false"}" style="flex:1;padding:5px 8px;border-radius:6px;font-size:10px;font-weight:700;cursor:pointer;border:1px solid ${cue.splitMonoCue ? p.autoOnBorder : p.autoOffBorder};background:${cue.splitMonoCue ? p.autoOnBg : p.autoOffBg};color:${cue.splitMonoCue ? p.autoOnText : p.autoOffText}">
            SPLIT-MONO: ${cue.splitMonoCue ? "ON" : "OFF"}
          </button>
          <button id="sg-cp-click-toggle" type="button" aria-pressed="${cue.clickEnabled ? "true" : "false"}" style="flex:1;padding:5px 8px;border-radius:6px;font-size:10px;font-weight:700;cursor:pointer;border:1px solid ${cue.clickEnabled ? p.autoOnBorder : p.autoOffBorder};background:${cue.clickEnabled ? p.autoOnBg : p.autoOffBg};color:${cue.clickEnabled ? p.autoOnText : p.autoOffText}">
            STAGE CLICK: ${cue.clickEnabled ? "ON" : "OFF"}
          </button>
        </div>
        <div style="display:flex;gap:8px;align-items:center;font-size:10px;color:${p.muted}">
          <label for="sg-cp-click-bpm">BPM</label>
          <input id="sg-cp-click-bpm" type="number" min="40" max="240" value="${Math.round(cue.clickBpm)}" style="width:58px;padding:3px 6px;border-radius:5px;border:1px solid ${p.divider};background:transparent;color:${p.text};font-variant-numeric:tabular-nums" />
          <label for="sg-cp-click-gain" style="margin-left:auto">LVL</label>
          <input id="sg-cp-click-gain" type="range" min="0" max="1" step="0.05" value="${Number(cue.clickGain).toFixed(2)}" style="width:92px" />
          <span id="sg-cp-click-gain-val" style="width:32px;text-align:right;font-variant-numeric:tabular-nums">${Math.round(cue.clickGain * 100)}%</span>
        </div>
      </div>`;
      })()}

      <div style="font-size:10px;color:${p.subtle};display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:6px;border-top:1px solid ${p.divider}">
        <span id="sg-cp-banks">${t.loadedBanks ?? 0} cached / ${t.totalBanks ?? 342} .sgig banks</span>
        <span id="sg-cp-stream-meta" title="${this._esc(t.audioRoute || "")}" style="white-space:nowrap;font-variant-numeric:tabular-nums;color:${this._streamMetaColor(t, p)}">${this._esc(this._formatStreamMeta(t))}</span>
      </div>
    `;

    const applyAudio = async () => {
      const dev = body.querySelector("#sg-cp-audio")?.value || null;
      const buf = parseInt(body.querySelector("#sg-cp-buf")?.value || "0", 10);
      const updated = await rustBridge.setAudioDevice(dev, buf);
      if (updated) {
        this.devices = updated;
        this._renderHardwareSection();
      }
    };

    body.querySelector("#sg-cp-audio")?.addEventListener("change", applyAudio);
    body.querySelector("#sg-cp-buf")?.addEventListener("change", applyAudio);

    body.querySelector("#sg-cp-midi")?.addEventListener("change", async (e) => {
      const port = e.target.value || null;
      await rustBridge.setMidiDevice(port);
      this.devices = await rustBridge.listDevices();
      if (this.devices?.currentMidiPort) {
        midiLearnManager.onControllerDetected(this.devices.currentMidiPort);
      }
      this._renderHardwareSection();
    });

    body.querySelector("#sg-cp-vel-curve")?.addEventListener("change", (e) => {
      setVelocityCurve(e.target.value || "linear");
    });

    const loadCue = () => {
      let cue = { splitMonoCue: false, clickEnabled: false, clickBpm: 120, clickGain: 0.5 };
      try {
        const saved = JSON.parse(localStorage.getItem("soundgig_cue_routing") || "null");
        if (saved && typeof saved === "object") cue = { ...cue, ...saved };
      } catch {}
      return cue;
    };
    const saveAndPushCue = (next) => {
      try {
        localStorage.setItem("soundgig_cue_routing", JSON.stringify(next));
      } catch {}
      rustBridge.setCueRouting(next);
    };
    body.querySelector("#sg-cp-split-mono")?.addEventListener("click", () => {
      const c = loadCue();
      saveAndPushCue({ ...c, splitMonoCue: !c.splitMonoCue });
      this._renderHardwareSection();
    });
    body.querySelector("#sg-cp-click-toggle")?.addEventListener("click", () => {
      const c = loadCue();
      saveAndPushCue({ ...c, clickEnabled: !c.clickEnabled });
      this._renderHardwareSection();
    });
    body.querySelector("#sg-cp-click-bpm")?.addEventListener("change", (e) => {
      const c = loadCue();
      const bpm = Math.max(40, Math.min(240, parseInt(e.target.value || "120", 10) || 120));
      saveAndPushCue({ ...c, clickBpm: bpm });
    });
    body.querySelector("#sg-cp-click-gain")?.addEventListener("input", (e) => {
      const c = loadCue();
      const g = Math.max(0, Math.min(1, parseFloat(e.target.value) || 0));
      const lbl = body.querySelector("#sg-cp-click-gain-val");
      if (lbl) lbl.textContent = `${Math.round(g * 100)}%`;
      saveAndPushCue({ ...c, clickGain: g });
    });

    body.querySelector("#sg-cp-rescan")?.addEventListener("click", async () => {
      this.devices = await rustBridge.listDevices();
      if (this.devices?.midiPorts?.length > 0) {
        await rustBridge.setMidiDevice(this.devices.midiPorts[0]);
        this.devices = await rustBridge.listDevices();
        if (this.devices?.currentMidiPort) {
          midiLearnManager.onControllerDetected(this.devices.currentMidiPort);
        }
      }
      this._renderHardwareSection();
    });
  }

  _renderLearnSection() {
    const body = this.el?.querySelector("#sg-cp-body");
    if (!body) return;
    const prevScroll = body.querySelector("#sg-ml-list")?.scrollTop || 0;
    const st = midiLearnManager.getStatusSnapshot();
    const selStyle = this._selStyle();
    const p = this._palette();
    const guidedTarget = st.guidedActive ? getTargetMeta(st.learningParamId) : null;
    const lastCcText = st.lastSeenCc
      ? `CC #${st.lastSeenCc.cc} = ${st.lastSeenCc.value}`
      : "Move any knob or fader";
    const lastMappedText = st.lastMapped
      ? `MAPPED: ${getTargetMeta(st.lastMapped.paramId)?.label || st.lastMapped.paramId} → CC #${st.lastMapped.cc}`
      : "No new mapping";
    const userProfiles = midiLearnManager.getUserProfiles();

    body.innerHTML = `
      <div style="margin-bottom:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;gap:8px">
          <label style="font-size:10px;font-weight:700;letter-spacing:0.6px;color:${p.muted}">CONTROLLER PROFILE</label>
          <button id="sg-ml-autodetect" type="button" style="background:${st.autoDetectEnabled ? p.autoOnBg : p.autoOffBg};border:1px solid ${st.autoDetectEnabled ? p.autoOnBorder : p.autoOffBorder};color:${st.autoDetectEnabled ? p.autoOnText : p.autoOffText};border-radius:5px;padding:3px 8px;font-size:10px;font-weight:700;cursor:pointer">
            AUTO-DETECT: ${st.autoDetectEnabled ? "ON" : "OFF"}
          </button>
        </div>
        <select id="sg-ml-profile" aria-label="Smart MIDI Controller Profile" style="${selStyle}">
          ${MIDI_CONTROLLER_PROFILES.map(
            (prof) =>
              `<option value="${this._esc(prof.id)}" ${prof.id === st.activeProfileId ? "selected" : ""}>${this._esc(prof.name)}</option>`,
          ).join("")}
          ${userProfiles.map((profile) =>
            `<option value="${this._esc(profile.id)}" ${profile.id === st.activeProfileId ? "selected" : ""}>USER · ${this._esc(profile.name)}</option>`
          ).join("")}
        </select>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button id="sg-ml-profile-save" type="button" style="flex:1;height:30px;border-radius:6px;border:1px solid ${p.wizardBorder};background:${p.wizardBg};color:${p.wizardText};font-size:10px;font-weight:700;cursor:pointer">SAVE USER PROFILE</button>
          <button id="sg-ml-profile-delete" type="button" style="height:30px;padding:0 9px;border-radius:6px;border:1px solid ${p.clearBorder};background:${p.clearBg};color:${p.clearText};font-size:10px;font-weight:700;cursor:pointer">DELETE USER</button>
        </div>
        <div style="font-size:10px;color:${p.muted};margin-top:4px;display:flex;justify-content:space-between">
          <span>${st.detectedDeviceName ? `Detected: ${this._esc(st.detectedDeviceName)}` : "No USB MIDI device connected"}</span>
          <span>${st.userCustomized ? "Custom" : "Profile"}</span>
        </div>
      </div>

      ${
        st.guidedActive
          ? `
        <div id="sg-ml-guided-banner" style="background:${p.learnActiveBg};border:1px solid ${p.learnActiveBorder};border-radius:9px;padding:10px 12px;margin-bottom:10px">
          <div style="font-size:10px;font-weight:700;color:${p.wizardText};letter-spacing:0.6px;margin-bottom:3px">
            SMART AUTO-LEARN · STEP ${st.guidedIndex + 1} / ${st.guidedTotal}
          </div>
          <div style="font-size:13px;font-weight:700;color:${p.title};margin-bottom:8px">
            Move a knob or fader for: ${this._esc(guidedTarget?.label || st.learningParamId)}
          </div>
          <div style="display:flex;gap:8px">
            <button id="sg-ml-guided-skip" type="button" style="flex:1;height:34px;border-radius:7px;border:1px solid ${p.clearBorder};background:${p.clearBg};color:${p.text};font-size:11px;font-weight:700;cursor:pointer">SKIP</button>
            <button id="sg-ml-guided-done" type="button" style="flex:1;height:34px;border-radius:7px;border:1px solid ${p.autoOnBorder};background:${p.autoOnBg};color:${p.autoOnText};font-size:11px;font-weight:700;cursor:pointer">DONE</button>
          </div>
        </div>
      `
          : `
        <button id="sg-ml-guided-start" type="button" style="width:100%;height:38px;margin-bottom:10px;border-radius:8px;border:1px solid ${p.wizardBorder};background:${p.wizardBg};color:${p.wizardText};font-size:12px;font-weight:700;letter-spacing:0.5px;cursor:pointer">
          START SMART AUTO-LEARN WIZARD
        </button>
      `
      }

      <div style="display:flex;align-items:center;justify-content:space-between;background:${p.cardBg};border:1px solid ${p.cardBorder};border-radius:7px;padding:6px 10px;margin-bottom:8px;font-size:11px">
        <span style="color:${p.muted}">LIVE CC: <strong id="sg-ml-live-cc" style="color:${p.dspColor};font-family:'JetBrains Mono',monospace">${this._esc(lastCcText)}</strong></span>
        <button id="sg-ml-reset" type="button" style="background:${p.clearBg};border:1px solid ${p.clearBorder};color:${p.clearText};border-radius:5px;padding:2px 8px;font-size:10px;font-weight:700;cursor:pointer">RESET</button>
      </div>
      <div id="sg-ml-mapped-confirm" style="margin-bottom:8px;padding:6px 8px;border-radius:7px;border:1px solid ${p.learnActiveBorder};background:${p.learnActiveBg};font-size:10px;color:${p.wizardText};font-weight:700">
        ${this._esc(lastMappedText)}
        ${st.lastMapped ? `<div style="height:4px;margin-top:5px;border-radius:999px;background:${p.clearBg};overflow:hidden"><div style="width:${Math.round((st.lastMapped.value / 127) * 100)}%;height:100%;background:${p.autoOnBorder};border-radius:999px"></div></div>` : ""}
      </div>

      <div id="sg-ml-list" style="max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;padding-right:2px">
        ${MIDI_LEARN_TARGETS.map((target) => {
          const map = st.mappings[target.id];
          const isThisLearning = st.learningParamId === target.id;
          const ccBadge = map ? `CC #${map.cc}` : "Unmapped";
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:7px;background:${isThisLearning ? p.learnActiveBg : p.learnRowBg};border:1px solid ${isThisLearning ? p.learnActiveBorder : p.learnRowBorder}">
              <div style="min-width:0;flex:1">
                <div style="font-size:12px;font-weight:600;color:${p.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${this._esc(target.label)}</div>
                <div style="font-size:10px;color:${map ? p.mappedText : p.subtle};font-family:'JetBrains Mono',monospace">${this._esc(ccBadge)}</div>
              </div>
              <div style="display:flex;align-items:center;gap:5px;flex-shrink:0">
                <button class="sg-ml-learn-btn" data-param="${this._esc(target.id)}" type="button" style="height:30px;padding:0 10px;border-radius:6px;font-size:10px;font-weight:700;cursor:pointer;border:1px solid ${isThisLearning ? p.learnBtnActiveBorder : p.learnBtnBorder};background:${isThisLearning ? p.learnBtnActiveBg : p.learnBtnBg};color:${isThisLearning ? p.learnBtnActiveText : p.learnBtnText}">
                  ${isThisLearning ? "MOVE KNOB..." : "LEARN"}
                </button>
                ${
                  map
                    ? `<button class="sg-ml-clear-btn" data-param="${this._esc(target.id)}" type="button" aria-label="Clear ${this._esc(target.label)} mapping" style="height:30px;width:28px;border-radius:6px;border:1px solid ${p.clearBorder};background:${p.clearBg};color:${p.clearText};font-size:11px;font-weight:700;cursor:pointer">X</button>`
                    : ""
                }
              </div>
            </div>
          `;
        }).join("")}
      </div>
    `;

    const listEl = body.querySelector("#sg-ml-list");
    if (listEl && prevScroll > 0) listEl.scrollTop = prevScroll;

    body.querySelector("#sg-ml-autodetect")?.addEventListener("click", () => {
      midiLearnManager.setAutoDetect(!midiLearnManager.autoDetectEnabled);
    });

    body.querySelector("#sg-ml-profile")?.addEventListener("change", (e) => {
      const id = e.target.value;
      if (id.startsWith("user_")) {
        midiLearnManager.loadUserProfile(id);
      } else {
        midiLearnManager.applyProfile(id);
      }
    });

    body.querySelector("#sg-ml-profile-save")?.addEventListener("click", async () => {
      const name = await CustomModal.prompt(
        "Save MIDI Mapping Profile",
        "Enter a name for your current MIDI mappings:",
        "e.g. Stage Keyboard, Akai MPK, Practice",
      );
      if (name) midiLearnManager.saveUserProfile(name);
    });

    body.querySelector("#sg-ml-profile-delete")?.addEventListener("click", async () => {
      const id = st.activeProfileId;
      if (!id.startsWith("user_")) return;
      const confirmed = await CustomModal.confirm(
        "Delete MIDI Profile",
        "Delete the selected user MIDI mapping profile?",
      );
      if (confirmed) midiLearnManager.deleteUserProfile(id);
    });

    body.querySelector("#sg-ml-guided-start")?.addEventListener("click", () => {
      midiLearnManager.startGuidedLearn();
    });

    body.querySelector("#sg-ml-guided-skip")?.addEventListener("click", () => {
      midiLearnManager.skipGuidedStep();
    });

    body.querySelector("#sg-ml-guided-done")?.addEventListener("click", () => {
      midiLearnManager.stopGuidedLearn();
    });

    body.querySelector("#sg-ml-reset")?.addEventListener("click", () => {
      midiLearnManager.resetMappings();
    });

    body.querySelectorAll(".sg-ml-learn-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const paramId = btn.getAttribute("data-param");
        if (midiLearnManager.learningParam?.id === paramId) {
          midiLearnManager.cancelLearning();
        } else if (paramId) {
          midiLearnManager.startLearning(paramId, null);
        }
      });
    });

    body.querySelectorAll(".sg-ml-clear-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const paramId = btn.getAttribute("data-param");
        if (paramId) midiLearnManager.clearMapping(paramId);
      });
    });
  }

  _formatStreamMeta(t) {
    const khz = t?.sampleRate ? `${Math.round(t.sampleRate / 1000)} kHz` : "48 kHz";
    if (t?.sharingMode) {
      const fmtPart = t.audioFormat ? ` ${t.audioFormat}` : "";
      const mmapPart = t.mmap === true ? " · MMAP" : "";
      return `${khz} · ${t.sharingMode}${fmtPart}${mmapPart} · b${t.framesPerBurst ?? "?"}/${t.bufferFrames ?? "?"} · ${t.xrunCount ?? 0} xr`;
    }
    return `${khz} · Zero JS Audio`;
  }

  _streamMetaColor(t, p) {
    if (t?.sharingMode === "Exclusive") return p?.isLight ? "#047857" : "#10b981";
    if (t?.sharingMode === "Shared") return p?.isLight ? "#b45309" : "#f59e0b";
    return p?.subtle || "#64748b";
  }

  _paintLiveStats(t) {
    if (!this.el || this.activeTab !== "hardware") return;
    const lat = this.el.querySelector("#sg-cp-lat");
    const dsp = this.el.querySelector("#sg-cp-dsp");
    const voices = this.el.querySelector("#sg-cp-voices");
    const ram = this.el.querySelector("#sg-cp-ram");
    const banks = this.el.querySelector("#sg-cp-banks");
    const meta = this.el.querySelector("#sg-cp-stream-meta");
    if (lat && typeof t.latencyMs === "number") {
      lat.textContent = `${t.latencyMs.toFixed(1)}ms`;
    }
    if (dsp) {
      dsp.textContent = `${t.renderUs ?? 0}µs`;
    }
    if (voices) {
      voices.textContent = `${t.activeVoices ?? 0}/64`;
    }
    if (ram && typeof t.ramMb === "number") {
      ram.textContent = `${Math.round(t.ramMb)} MB`;
    }
    if (banks) {
      banks.textContent = `${t.loadedBanks ?? 0} cached / ${t.totalBanks ?? 342} .sgig banks`;
    }
    if (meta) {
      meta.textContent = this._formatStreamMeta(t);
      meta.title = t.audioRoute || "";
      meta.style.color = this._streamMetaColor(t, this._palette());
    }
  }
}

export const nativeAudioCockpit = new NativeAudioCockpit();

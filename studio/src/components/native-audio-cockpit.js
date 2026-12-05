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

class NativeAudioCockpit {
  constructor() {
    this.el = null;
    this.isOpen = false;
    this.activeTab = "hardware"; // "hardware" | "learn"
    this.devices = null;
    this._unsubTelemetry = null;
    this._unsubMidiLearn = null;
    this._outsideHandler = (e) => {
      if (this.isOpen && this.el && !this.el.contains(e.target)) {
        if (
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

  _ensureEl() {
    if (this.el) return;
    const div = document.createElement("div");
    div.id = "sg-native-cockpit-popover";
    div.style.cssText = [
      "position:fixed",
      "z-index:10050",
      "width:420px",
      "max-width:calc(100vw - 20px)",
      "max-height:calc(100vh - 64px)",
      "overflow-y:auto",
      "background:linear-gradient(180deg,#181c26 0%,#11141c 100%)",
      "border:1px solid rgba(255,118,77,0.45)",
      "border-radius:12px",
      "box-shadow:0 20px 50px rgba(0,0,0,0.65),0 0 0 1px rgba(255,255,255,0.05) inset",
      "padding:14px 16px",
      "color:#f1f5f9",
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
      const top = Math.min(window.innerHeight - 380, r.bottom + 8);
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
    return [
      "width:100%",
      "height:36px",
      "line-height:34px",
      "padding:0 28px 0 10px",
      "border-radius:7px",
      "background-color:#0d1017",
      "background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath fill='%2394a3b8' d='M1 1l4 4 4-4'/%3E%3C/svg%3E\")",
      "background-repeat:no-repeat",
      "background-position:right 10px center",
      "color:#f8fafc",
      "border:1px solid rgba(255,255,255,0.16)",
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
    const isLearn = this.activeTab === "learn";
    const tabBtnBase =
      "flex:1;height:32px;border-radius:7px;font-size:11px;font-weight:700;letter-spacing:0.5px;cursor:pointer;border:1px solid ";
    const activeTabStyle =
      tabBtnBase +
      "rgba(245,158,11,0.55);background:rgba(245,158,11,0.18);color:#fbbf24";
    const idleTabStyle =
      tabBtnBase +
      "rgba(255,255,255,0.1);background:rgba(255,255,255,0.03);color:#94a3b8";

    this.el.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,0.08)">
        <div style="display:flex;align-items:center;gap:8px">
          <span style="width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981"></span>
          <strong style="font-size:12px;letter-spacing:0.8px;color:#fff">NATIVE RUST AUDIO &amp; MIDI</strong>
        </div>
        <button id="sg-cockpit-close" aria-label="Close Audio and MIDI Cockpit" style="background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer;line-height:1;padding:4px 6px">X</button>
      </div>

      <div style="display:flex;gap:6px;margin-bottom:12px" role="tablist" aria-label="Audio and MIDI Cockpit Tabs">
        <button id="sg-cp-tab-hw" role="tab" aria-selected="${!isLearn}" style="${!isLearn ? activeTabStyle : idleTabStyle}">AUDIO &amp; MIDI</button>
        <button id="sg-cp-tab-learn" role="tab" aria-selected="${isLearn}" style="${isLearn ? activeTabStyle : idleTabStyle}">SMART MIDI LEARN</button>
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
      midiPorts: [],
      currentMidiPort: "No MIDI Device",
    };
    const t = rustBridge.telemetry || {};
    const bufOpts = [
      { v: 0, label: "Auto (Native Default)" },
      { v: 128, label: "128 smp (~2.7ms Ultra-Low)" },
      { v: 256, label: "256 smp (~5.3ms Studio)" },
      { v: 512, label: "512 smp (~10.7ms Safe)" },
    ];
    const selStyle = this._selStyle();

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:12px">
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.06);border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:#94a3b8;letter-spacing:0.5px">LATENCY</div>
          <div id="sg-cp-lat" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:#10b981;white-space:nowrap">${t.latencyMs ? t.latencyMs.toFixed(1) + "ms" : "--"}</div>
        </div>
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.06);border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:#94a3b8;letter-spacing:0.5px">DSP TIME</div>
          <div id="sg-cp-dsp" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:#38bdf8;white-space:nowrap">${t.renderUs ?? 0}µs</div>
        </div>
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.06);border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:#94a3b8;letter-spacing:0.5px">VOICES</div>
          <div id="sg-cp-voices" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:#a78bfa;white-space:nowrap">${t.activeVoices ?? 0}/64</div>
        </div>
        <div style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.06);border-radius:8px;padding:7px 8px">
          <div style="font-size:9px;color:#94a3b8;letter-spacing:0.5px">.SGIG RAM</div>
          <div id="sg-cp-ram" style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:700;color:#f59e0b;white-space:nowrap">${Math.round(t.ramMb ?? 0)} MB</div>
        </div>
      </div>

      <div style="margin-bottom:10px">
        <label style="display:block;font-size:10px;font-weight:700;letter-spacing:0.6px;color:#94a3b8;margin-bottom:5px">AUDIO OUTPUT</label>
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
        <label style="display:block;font-size:10px;font-weight:700;letter-spacing:0.6px;color:#94a3b8;margin-bottom:5px">AUDIO BUFFER PERIOD</label>
        <select id="sg-cp-buf" style="${selStyle}">
          ${bufOpts
            .map(
              (o) =>
                `<option value="${o.v}" ${Number(d.bufferFrames) === o.v ? "selected" : ""}>${o.label}</option>`,
            )
            .join("")}
        </select>
      </div>

      <div style="margin-bottom:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
          <label style="font-size:10px;font-weight:700;letter-spacing:0.6px;color:#94a3b8">USB HARDWARE MIDI INPUT</label>
          <button id="sg-cp-rescan" style="background:rgba(255,118,77,0.15);border:1px solid rgba(255,118,77,0.4);color:#ff764d;border-radius:5px;padding:3px 9px;font-size:10px;font-weight:700;cursor:pointer">RESCAN</button>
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

      <div style="font-size:10px;color:#64748b;display:flex;justify-content:space-between;align-items:center;padding-top:6px;border-top:1px solid rgba(255,255,255,0.06)">
        <span id="sg-cp-banks">${t.loadedBanks ?? 0} cached / ${t.totalBanks ?? 342} .sgig banks</span>
        <span>${t.sampleRate ? Math.round(t.sampleRate / 1000) + " kHz" : "48 kHz"} · Zero JS Audio</span>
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
    const guidedTarget = st.guidedActive ? getTargetMeta(st.learningParamId) : null;
    const lastCcText = st.lastSeenCc
      ? `CC #${st.lastSeenCc.cc} = ${st.lastSeenCc.value}`
      : "Move any knob or fader";

    body.innerHTML = `
      <div style="margin-bottom:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;gap:8px">
          <label style="font-size:10px;font-weight:700;letter-spacing:0.6px;color:#94a3b8">CONTROLLER PROFILE</label>
          <button id="sg-ml-autodetect" type="button" style="background:${st.autoDetectEnabled ? "rgba(16,185,129,0.18)" : "rgba(255,255,255,0.06)"};border:1px solid ${st.autoDetectEnabled ? "rgba(16,185,129,0.5)" : "rgba(255,255,255,0.16)"};color:${st.autoDetectEnabled ? "#34d399" : "#94a3b8"};border-radius:5px;padding:3px 8px;font-size:10px;font-weight:700;cursor:pointer">
            AUTO-DETECT: ${st.autoDetectEnabled ? "ON" : "OFF"}
          </button>
        </div>
        <select id="sg-ml-profile" aria-label="Smart MIDI Controller Profile" style="${selStyle}">
          ${MIDI_CONTROLLER_PROFILES.map(
            (p) =>
              `<option value="${this._esc(p.id)}" ${p.id === st.activeProfileId ? "selected" : ""}>${this._esc(p.name)}</option>`,
          ).join("")}
        </select>
        <div style="font-size:10px;color:#94a3b8;margin-top:4px;display:flex;justify-content:space-between">
          <span>${st.detectedDeviceName ? `Detected: ${this._esc(st.detectedDeviceName)}` : "No USB MIDI device connected"}</span>
          <span>${st.userCustomized ? "Custom" : "Profile"}</span>
        </div>
      </div>

      ${
        st.guidedActive
          ? `
        <div id="sg-ml-guided-banner" style="background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.6);border-radius:9px;padding:10px 12px;margin-bottom:10px">
          <div style="font-size:10px;font-weight:700;color:#fbbf24;letter-spacing:0.6px;margin-bottom:3px">
            SMART AUTO-LEARN · STEP ${st.guidedIndex + 1} / ${st.guidedTotal}
          </div>
          <div style="font-size:13px;font-weight:700;color:#fff;margin-bottom:8px">
            Move a knob or fader for: ${this._esc(guidedTarget?.label || st.learningParamId)}
          </div>
          <div style="display:flex;gap:8px">
            <button id="sg-ml-guided-skip" type="button" style="flex:1;height:34px;border-radius:7px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#f8fafc;font-size:11px;font-weight:700;cursor:pointer">SKIP</button>
            <button id="sg-ml-guided-done" type="button" style="flex:1;height:34px;border-radius:7px;border:1px solid rgba(16,185,129,0.55);background:rgba(16,185,129,0.2);color:#34d399;font-size:11px;font-weight:700;cursor:pointer">DONE</button>
          </div>
        </div>
      `
          : `
        <button id="sg-ml-guided-start" type="button" style="width:100%;height:38px;margin-bottom:10px;border-radius:8px;border:1px solid rgba(245,158,11,0.55);background:linear-gradient(180deg,rgba(245,158,11,0.25),rgba(245,158,11,0.14));color:#fbbf24;font-size:12px;font-weight:700;letter-spacing:0.5px;cursor:pointer">
          START SMART AUTO-LEARN WIZARD
        </button>
      `
      }

      <div style="display:flex;align-items:center;justify-content:space-between;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:7px;padding:6px 10px;margin-bottom:8px;font-size:11px">
        <span style="color:#94a3b8">LIVE CC: <strong id="sg-ml-live-cc" style="color:#38bdf8;font-family:'JetBrains Mono',monospace">${this._esc(lastCcText)}</strong></span>
        <button id="sg-ml-reset" type="button" style="background:none;border:1px solid rgba(255,255,255,0.15);color:#cbd5e1;border-radius:5px;padding:2px 8px;font-size:10px;font-weight:700;cursor:pointer">RESET</button>
      </div>

      <div id="sg-ml-list" style="max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;padding-right:2px">
        ${MIDI_LEARN_TARGETS.map((target) => {
          const map = st.mappings[target.id];
          const isThisLearning = st.learningParamId === target.id;
          const ccBadge = map ? `CC #${map.cc}` : "Unmapped";
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:7px;background:${isThisLearning ? "rgba(245,158,11,0.16)" : "rgba(255,255,255,0.03)"};border:1px solid ${isThisLearning ? "rgba(245,158,11,0.6)" : "rgba(255,255,255,0.07)"}">
              <div style="min-width:0;flex:1">
                <div style="font-size:12px;font-weight:600;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${this._esc(target.label)}</div>
                <div style="font-size:10px;color:${map ? "#34d399" : "#64748b"};font-family:'JetBrains Mono',monospace">${this._esc(ccBadge)}</div>
              </div>
              <div style="display:flex;align-items:center;gap:5px;flex-shrink:0">
                <button class="sg-ml-learn-btn" data-param="${this._esc(target.id)}" type="button" style="height:30px;padding:0 10px;border-radius:6px;font-size:10px;font-weight:700;cursor:pointer;border:1px solid ${isThisLearning ? "rgba(245,158,11,0.7)" : "rgba(56,189,248,0.4)"};background:${isThisLearning ? "rgba(245,158,11,0.28)" : "rgba(56,189,248,0.12)"};color:${isThisLearning ? "#fde68a" : "#7dd3fc"}">
                  ${isThisLearning ? "MOVE KNOB..." : "LEARN"}
                </button>
                ${
                  map
                    ? `<button class="sg-ml-clear-btn" data-param="${this._esc(target.id)}" type="button" aria-label="Clear ${this._esc(target.label)} mapping" style="height:30px;width:28px;border-radius:6px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.04);color:#94a3b8;font-size:11px;font-weight:700;cursor:pointer">X</button>`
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
      midiLearnManager.applyProfile(e.target.value);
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

  _paintLiveStats(t) {
    if (!this.el || this.activeTab !== "hardware") return;
    const lat = this.el.querySelector("#sg-cp-lat");
    const dsp = this.el.querySelector("#sg-cp-dsp");
    const voices = this.el.querySelector("#sg-cp-voices");
    const ram = this.el.querySelector("#sg-cp-ram");
    const banks = this.el.querySelector("#sg-cp-banks");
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
  }
}

export const nativeAudioCockpit = new NativeAudioCockpit();

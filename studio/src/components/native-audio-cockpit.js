/**
 * Native Rust Audio & MIDI Cockpit Popover
 * Anchored floating studio panel for Windows WASAPI output device, buffer size,
 * hardware USB MIDI input, and real-time Rust DSP telemetry.
 */

import { rustBridge } from "../audio/rust-native-bridge.js";

class NativeAudioCockpit {
  constructor() {
    this.el = null;
    this.isOpen = false;
    this.devices = null;
    this._unsubTelemetry = null;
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

  async open(anchorEl) {
    if (!rustBridge.enabled) return;
    this.devices = await rustBridge.listDevices();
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
  }

  close() {
    this.isOpen = false;
    if (this.el) this.el.style.display = "none";
  }

  _ensureEl() {
    if (this.el) return;
    const div = document.createElement("div");
    div.id = "sg-native-cockpit-popover";
    div.style.cssText = [
      "position:fixed",
      "z-index:10050",
      "width:400px",
      "max-width:calc(100vw - 24px)",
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
      const top = Math.min(window.innerHeight - 360, r.bottom + 8);
      const left = Math.max(12, Math.min(window.innerWidth - 376, r.right - 360));
      this.el.style.top = `${Math.max(12, top)}px`;
      this.el.style.left = `${left}px`;
    } else {
      this.el.style.top = "58px";
      this.el.style.right = "16px";
    }
  }

  _esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  _render() {
    if (!this.el) return;
    const d = this.devices || {
      audioDevices: [],
      currentAudioDevice: "Default Output",
      bufferFrames: 0,
      midiPorts: [],
      currentMidiPort: "No MIDI Device",
    };
    const t = rustBridge.telemetry || {};
    const bufOpts = [
      { v: 0, label: "Auto (Native WASAPI)" },
      { v: 128, label: "128 smp (~2.7ms Ultra-Low)" },
      { v: 256, label: "256 smp (~5.3ms Studio)" },
      { v: 512, label: "512 smp (~10.7ms Safe)" },
    ];

    const selStyle = [
      "width:100%",
      "height:34px",
      "line-height:32px",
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

    this.el.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,0.08)">
        <div style="display:flex;align-items:center;gap:8px">
          <span style="width:8px;height:8px;border-radius:50%;background:#10b981;box-shadow:0 0 8px #10b981"></span>
          <strong style="font-size:12px;letter-spacing:0.8px;color:#fff">NATIVE RUST AUDIO & MIDI</strong>
        </div>
        <button id="sg-cockpit-close" style="background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer;line-height:1">✕</button>
      </div>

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
        <label style="display:block;font-size:10px;font-weight:700;letter-spacing:0.6px;color:#94a3b8;margin-bottom:5px">WASAPI AUDIO OUTPUT</label>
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
          <button id="sg-cp-rescan" style="background:rgba(255,118,77,0.15);border:1px solid rgba(255,118,77,0.4);color:#ff764d;border-radius:5px;padding:2px 7px;font-size:10px;font-weight:700;cursor:pointer">RESCAN</button>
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

    this.el
      .querySelector("#sg-cockpit-close")
      ?.addEventListener("click", () => this.close());

    const applyAudio = async () => {
      const dev = this.el.querySelector("#sg-cp-audio")?.value || null;
      const buf = parseInt(this.el.querySelector("#sg-cp-buf")?.value || "0", 10);
      const updated = await rustBridge.setAudioDevice(dev, buf);
      if (updated) {
        this.devices = updated;
        this._render();
      }
    };

    this.el.querySelector("#sg-cp-audio")?.addEventListener("change", applyAudio);
    this.el.querySelector("#sg-cp-buf")?.addEventListener("change", applyAudio);

    this.el.querySelector("#sg-cp-midi")?.addEventListener("change", async (e) => {
      const port = e.target.value || null;
      await rustBridge.setMidiDevice(port);
      this.devices = await rustBridge.listDevices();
      this._render();
    });

    this.el.querySelector("#sg-cp-rescan")?.addEventListener("click", async () => {
      this.devices = await rustBridge.listDevices();
      if (this.devices?.midiPorts?.length > 0) {
        await rustBridge.setMidiDevice(this.devices.midiPorts[0]);
        this.devices = await rustBridge.listDevices();
      }
      this._render();
    });
  }

  _paintLiveStats(t) {
    if (!this.el) return;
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

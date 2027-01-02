/**
 * Channel DSP Modal (EQ & Compressor) for SoundGig Stage Console
 * Provides a dedicated 4-band Parametric EQ and Studio Compressor for each layer channel strip.
 * Designed with defensive null-checks and mobile touch compatibility.
 */

import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { batterySaver } from "../utils/battery-saver.js";
import { sgIcon } from "../utils/icons.js";

export class ChannelDspModal {
  constructor() {
    this._activeModal = null;
    this._rafId = null;
    this._keyHandler = null;
  }

  _bindEscapeKey() {
    if (this._keyHandler) {
      window.removeEventListener("keydown", this._keyHandler);
    }
    this._keyHandler = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      }
    };
    window.addEventListener("keydown", this._keyHandler);
  }

  /**
   * Opens the 4-Band Parametric EQ Modal
   * @param {number} layerIdx
   * @param {object} layer
   * @param {function} onUpdate
   */
  openEq(layerIdx, layer, onUpdate) {
    this.close();

    const layerName = layer?.name || `Layer ${layerIdx + 1}`;
    const eqState = layer.eq || {
      enabled: true,
      lowGain: 0,
      lowFreq: 120,
      lowMidGain: 0,
      lowMidFreq: 450,
      lowMidQ: 1.0,
      highMidGain: 0,
      highMidFreq: 3200,
      highMidQ: 1.0,
      highGain: 0,
      highFreq: 8500,
    };
    layer.eq = eqState;

    const overlay = document.createElement("div");
    overlay.className = "dsp-modal-overlay";
    overlay.id = "dsp-modal-overlay";

    overlay.innerHTML = `
      <div class="dsp-modal-window dsp-modal-eq" role="dialog" aria-modal="true" aria-label="Parametric EQ">
        <div class="dsp-modal-header">
          <div class="dsp-modal-title">
            <span class="dsp-badge">DSP</span>
            <span class="dsp-title-text">4-BAND PARAMETRIC EQ · L${layerIdx + 1}: ${this._escape(layerName)}</span>
          </div>
          <div class="dsp-header-actions">
            <button type="button" class="dsp-bypass-btn ${eqState.enabled ? "active" : ""}" id="eq-bypass-btn">
              ${eqState.enabled ? "EQ ON" : "BYPASS"}
            </button>
            <button type="button" class="dsp-close-btn" id="dsp-close-btn" aria-label="Close EQ" title="Close EQ">${sgIcon("close", 14)}</button>
          </div>
        </div>

        <div class="dsp-modal-body">
          <!-- Interactive Frequency Response Canvas -->
          <div class="dsp-canvas-wrap">
            <canvas id="eq-curve-canvas" width="460" height="150" class="dsp-curve-canvas"></canvas>
            <div class="dsp-canvas-grid-labels">
              <span>50Hz</span><span>200Hz</span><span>1kHz</span><span>5kHz</span><span>16kHz</span>
            </div>
          </div>

          <!-- 4 EQ Band Sliders Grid -->
          <div class="eq-bands-grid">
            <!-- Band 1: Low Shelf -->
            <div class="eq-band-card">
              <span class="eq-band-title">LOW SHELF</span>
              <span class="eq-band-meta">${eqState.lowFreq} Hz</span>
              <div class="eq-slider-col">
                <input type="range" class="eq-slider" id="eq-low-gain" min="-15" max="15" step="0.5" value="${eqState.lowGain}">
                <span class="eq-val-badge" id="eq-val-low">${eqState.lowGain > 0 ? "+" : ""}${eqState.lowGain} dB</span>
              </div>
            </div>

            <!-- Band 2: Low-Mid Bell -->
            <div class="eq-band-card">
              <span class="eq-band-title">LOW-MID BELL</span>
              <span class="eq-band-meta">${eqState.lowMidFreq} Hz</span>
              <div class="eq-slider-col">
                <input type="range" class="eq-slider" id="eq-lowmid-gain" min="-15" max="15" step="0.5" value="${eqState.lowMidGain}">
                <span class="eq-val-badge" id="eq-val-lowmid">${eqState.lowMidGain > 0 ? "+" : ""}${eqState.lowMidGain} dB</span>
              </div>
            </div>

            <!-- Band 3: High-Mid Bell -->
            <div class="eq-band-card">
              <span class="eq-band-title">HIGH-MID BELL</span>
              <span class="eq-band-meta">${eqState.highMidFreq} Hz</span>
              <div class="eq-slider-col">
                <input type="range" class="eq-slider" id="eq-highmid-gain" min="-15" max="15" step="0.5" value="${eqState.highMidGain}">
                <span class="eq-val-badge" id="eq-val-highmid">${eqState.highMidGain > 0 ? "+" : ""}${eqState.highMidGain} dB</span>
              </div>
            </div>

            <!-- Band 4: High Shelf -->
            <div class="eq-band-card">
              <span class="eq-band-title">HIGH SHELF</span>
              <span class="eq-band-meta">${eqState.highFreq} Hz</span>
              <div class="eq-slider-col">
                <input type="range" class="eq-slider" id="eq-high-gain" min="-15" max="15" step="0.5" value="${eqState.highGain}">
                <span class="eq-val-badge" id="eq-val-high">${eqState.highGain > 0 ? "+" : ""}${eqState.highGain} dB</span>
              </div>
            </div>
          </div>
        </div>

        <div class="dsp-modal-footer">
          <button type="button" class="dsp-reset-btn" id="eq-reset-btn">RESET FLAT</button>
          <button type="button" class="dsp-done-btn" id="eq-done-btn">APPLY & CLOSE</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    this._activeModal = overlay;
    this._bindEscapeKey();

    const canvas = overlay.querySelector("#eq-curve-canvas");
    const drawCurve = () => {
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Background grid
      ctx.strokeStyle = "#1b2434";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      // Plot curve
      ctx.beginPath();
      ctx.strokeStyle = eqState.enabled ? "#00e5ff" : "#556677";
      ctx.lineWidth = 2.5;

      for (let x = 0; x < w; x++) {
        const normX = x / w;
        // Approximate response from 4 bands
        const b1 = (1 - normX) * (eqState.lowGain / 15) * 45;
        const b2 = Math.exp(-Math.pow((normX - 0.35) * 6, 2)) * (eqState.lowMidGain / 15) * 55;
        const b3 = Math.exp(-Math.pow((normX - 0.65) * 6, 2)) * (eqState.highMidGain / 15) * 55;
        const b4 = normX * (eqState.highGain / 15) * 45;
        const totalOffset = (b1 + b2 + b3 + b4) * (eqState.enabled ? 1 : 0);
        const y = Math.max(5, Math.min(h - 5, h / 2 - totalOffset));

        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Soft gradient fill under curve
      if (eqState.enabled) {
        ctx.lineTo(w, h / 2);
        ctx.lineTo(0, h / 2);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, "rgba(0, 229, 255, 0.15)");
        grad.addColorStop(1, "rgba(0, 229, 255, 0.0)");
        ctx.fillStyle = grad;
        ctx.fill();
      }
    };

    drawCurve();

    // Bind slider events
    const bindGain = (sliderId, valId, key) => {
      const slider = overlay.querySelector(sliderId);
      const valEl = overlay.querySelector(valId);
      if (!slider) return;
      slider.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value) || 0;
        eqState[key] = val;
        if (valEl) valEl.innerText = `${val > 0 ? "+" : ""}${val} dB`;
        drawCurve();
        if (typeof onUpdate === "function") onUpdate(eqState);
      });
    };

    bindGain("#eq-low-gain", "#eq-val-low", "lowGain");
    bindGain("#eq-lowmid-gain", "#eq-val-lowmid", "lowMidGain");
    bindGain("#eq-highmid-gain", "#eq-val-highmid", "highMidGain");
    bindGain("#eq-high-gain", "#eq-val-high", "highGain");

    // Bypass toggle
    const bypassBtn = overlay.querySelector("#eq-bypass-btn");
    bypassBtn?.addEventListener("click", () => {
      eqState.enabled = !eqState.enabled;
      bypassBtn.classList.toggle("active", eqState.enabled);
      bypassBtn.innerText = eqState.enabled ? "EQ ON" : "BYPASS";
      drawCurve();
      if (typeof onUpdate === "function") onUpdate(eqState);
    });

    // Reset flat
    overlay.querySelector("#eq-reset-btn")?.addEventListener("click", () => {
      eqState.lowGain = 0;
      eqState.lowMidGain = 0;
      eqState.highMidGain = 0;
      eqState.highGain = 0;
      ["#eq-low-gain", "#eq-lowmid-gain", "#eq-highmid-gain", "#eq-high-gain"].forEach((id) => {
        const el = overlay.querySelector(id);
        if (el) el.value = 0;
      });
      overlay.querySelector("#eq-val-low").innerText = "0 dB";
      overlay.querySelector("#eq-val-lowmid").innerText = "0 dB";
      overlay.querySelector("#eq-val-highmid").innerText = "0 dB";
      overlay.querySelector("#eq-val-high").innerText = "0 dB";
      drawCurve();
      if (typeof onUpdate === "function") onUpdate(eqState);
    });

    overlay.querySelector("#dsp-close-btn")?.addEventListener("click", () => this.close());
    overlay.querySelector("#eq-done-btn")?.addEventListener("click", () => this.close());
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) this.close();
    });
  }

  /**
   * Opens the Studio Compressor Modal with live 3-bar LED meter
   * @param {number} layerIdx
   * @param {object} layer
   * @param {function} onUpdate
   */
  openComp(layerIdx, layer, onUpdate) {
    this.close();

    const layerName = layer?.name || `Layer ${layerIdx + 1}`;
    const compState = layer.comp || {
      enabled: true,
      amount: 50,
      threshold: -24,
      ratio: 4,
      attack: 15,
      release: 120,
      gain: 2.0,
    };
    layer.comp = compState;

    const overlay = document.createElement("div");
    overlay.className = "dsp-modal-overlay";
    overlay.id = "dsp-modal-overlay";

    overlay.innerHTML = `
      <div class="dsp-modal-window dsp-modal-comp" role="dialog" aria-modal="true" aria-label="Studio Compressor">
        <div class="dsp-modal-header">
          <div class="dsp-modal-title">
            <span class="dsp-badge">COMP</span>
            <span class="dsp-title-text">STUDIO COMPRESSOR · L${layerIdx + 1}: ${this._escape(layerName)}</span>
          </div>
          <div class="dsp-header-actions">
            <button type="button" class="dsp-bypass-btn ${compState.enabled ? "active" : ""}" id="comp-bypass-btn">
              ${compState.enabled ? "COMP ON" : "BYPASS"}
            </button>
            <button type="button" class="dsp-close-btn" id="dsp-close-btn" aria-label="Close Compressor" title="Close Compressor">${sgIcon("close", 14)}</button>
          </div>
        </div>

        <div class="dsp-modal-body comp-body-layout">
          <!-- 3-Bar Reactive LED Meter (Input, Reduction, Output) -->
          <div class="comp-meter-deck">
            <div class="comp-meter-channel">
              <span class="comp-meter-label">INPUT</span>
              <div class="comp-meter-track"><div class="comp-meter-bar-fill" id="comp-meter-in"></div></div>
              <span class="comp-meter-val" id="comp-val-in">-inf</span>
            </div>
            <div class="comp-meter-channel gr">
              <span class="comp-meter-label">GR (dB)</span>
              <div class="comp-meter-track gr"><div class="comp-meter-bar-fill gr" id="comp-meter-gr"></div></div>
              <span class="comp-meter-val gr" id="comp-val-gr">0.0</span>
            </div>
            <div class="comp-meter-channel">
              <span class="comp-meter-label">OUTPUT</span>
              <div class="comp-meter-track"><div class="comp-meter-bar-fill" id="comp-meter-out"></div></div>
              <span class="comp-meter-val" id="comp-val-out">-inf</span>
            </div>
          </div>

          <!-- Compressor Parameter Sliders -->
          <div class="comp-controls-deck">
            <div class="comp-row">
              <div class="comp-param-label">
                <span>AMOUNT / INTENSITY</span>
                <span class="comp-param-val" id="comp-val-amount">${compState.amount}%</span>
              </div>
              <input type="range" class="comp-slider" id="comp-amount-slider" min="0" max="100" step="1" value="${compState.amount}">
            </div>

            <div class="comp-grid-2x2">
              <div class="comp-cell">
                <span class="comp-cell-label">THRESHOLD</span>
                <input type="range" class="comp-slider" id="comp-thresh-slider" min="-48" max="0" step="1" value="${compState.threshold}">
                <span class="comp-cell-val" id="comp-val-thresh">${compState.threshold} dB</span>
              </div>
              <div class="comp-cell">
                <span class="comp-cell-label">RATIO</span>
                <input type="range" class="comp-slider" id="comp-ratio-slider" min="1" max="12" step="0.5" value="${compState.ratio}">
                <span class="comp-cell-val" id="comp-val-ratio">${compState.ratio}:1</span>
              </div>
              <div class="comp-cell">
                <span class="comp-cell-label">ATTACK</span>
                <input type="range" class="comp-slider" id="comp-attack-slider" min="1" max="80" step="1" value="${compState.attack}">
                <span class="comp-cell-val" id="comp-val-attack">${compState.attack} ms</span>
              </div>
              <div class="comp-cell">
                <span class="comp-cell-label">RELEASE</span>
                <input type="range" class="comp-slider" id="comp-release-slider" min="20" max="400" step="10" value="${compState.release}">
                <span class="comp-cell-val" id="comp-val-release">${compState.release} ms</span>
              </div>
            </div>
          </div>
        </div>

        <div class="dsp-modal-footer">
          <button type="button" class="dsp-reset-btn" id="comp-reset-btn">RESET DEFAULT</button>
          <button type="button" class="dsp-done-btn" id="comp-done-btn">APPLY & CLOSE</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    this._activeModal = overlay;
    this._bindEscapeKey();

    // Sliders
    const bindSlider = (id, valId, key, formatFn) => {
      const el = overlay.querySelector(id);
      const valEl = overlay.querySelector(valId);
      if (!el) return;
      el.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value) || 0;
        compState[key] = val;
        if (valEl) valEl.innerText = formatFn(val);
        if (typeof onUpdate === "function") onUpdate(compState);
      });
    };

    bindSlider("#comp-amount-slider", "#comp-val-amount", "amount", (v) => `${v}%`);
    bindSlider("#comp-thresh-slider", "#comp-val-thresh", "threshold", (v) => `${v} dB`);
    bindSlider("#comp-ratio-slider", "#comp-val-ratio", "ratio", (v) => `${v}:1`);
    bindSlider("#comp-attack-slider", "#comp-val-attack", "attack", (v) => `${v} ms`);
    bindSlider("#comp-release-slider", "#comp-val-release", "release", (v) => `${v} ms`);

    // Meter animation loop
    const inBar = overlay.querySelector("#comp-meter-in");
    const grBar = overlay.querySelector("#comp-meter-gr");
    const outBar = overlay.querySelector("#comp-meter-out");
    const inVal = overlay.querySelector("#comp-val-in");
    const grVal = overlay.querySelector("#comp-val-gr");
    const outVal = overlay.querySelector("#comp-val-out");

    let lastMeterAt = 0;
    let lastInH = "";
    let lastGrH = "";
    let lastOutH = "";
    let lastInT = "";
    let lastGrT = "";
    let lastOutT = "";

    const updateMeters = (now) => {
      if (!this._activeModal || !document.body.contains(overlay)) return;
      if (document.hidden || now - lastMeterAt < batterySaver.getChannelMeterIntervalMs()) {
        this._rafId = requestAnimationFrame(updateMeters);
        return;
      }
      lastMeterAt = now;

      if (layer && layer.activityLevel > 0) {
        const elapsedMs = Date.now() - (layer._activityTime || 0);
        if (elapsedMs > 80) {
          layer.activityLevel = Math.max(0, layer.activityLevel * 0.92);
        }
      }
      const act = layer?.activityLevel || 0;
      const inPct = Math.min(100, act * 100);
      const liveGr = multiLayerEngine.getLayerCompReductionDb?.(layerIdx) || 0;
      const calcGr = compState.enabled && act > 0.35
        ? Math.max(0, (act * 36 + compState.threshold) * (1 - 1 / Math.max(1, compState.ratio)) * (compState.amount / 100))
        : 0;
      const grDb = Math.max(liveGr, calcGr);
      const outPct = Math.min(100, Math.max(0, inPct - grDb * 3.5));

      const inH = `${inPct.toFixed(1)}%`;
      const grH = `${Math.min(100, grDb * 8).toFixed(1)}%`;
      const outH = `${outPct.toFixed(1)}%`;
      if (inBar && lastInH !== inH) { lastInH = inH; inBar.style.height = inH; }
      if (grBar && lastGrH !== grH) { lastGrH = grH; grBar.style.height = grH; }
      if (outBar && lastOutH !== outH) { lastOutH = outH; outBar.style.height = outH; }

      const inT = inPct > 2 ? `${(-36 + (inPct * 0.36)).toFixed(1)}` : "-inf";
      const grT = grDb > 0.1 ? `-${grDb.toFixed(1)}` : "0.0";
      const outT = outPct > 2 ? `${(-36 + (outPct * 0.36)).toFixed(1)}` : "-inf";
      if (inVal && lastInT !== inT) { lastInT = inT; inVal.textContent = inT; }
      if (grVal && lastGrT !== grT) { lastGrT = grT; grVal.textContent = grT; }
      if (outVal && lastOutT !== outT) { lastOutT = outT; outVal.textContent = outT; }

      this._rafId = requestAnimationFrame(updateMeters);
    };
    this._rafId = requestAnimationFrame(updateMeters);

    // Bypass
    const bypassBtn = overlay.querySelector("#comp-bypass-btn");
    bypassBtn?.addEventListener("click", () => {
      compState.enabled = !compState.enabled;
      bypassBtn.classList.toggle("active", compState.enabled);
      bypassBtn.innerText = compState.enabled ? "COMP ON" : "BYPASS";
      if (typeof onUpdate === "function") onUpdate(compState);
    });

    // Reset Default
    overlay.querySelector("#comp-reset-btn")?.addEventListener("click", () => {
      compState.enabled = true;
      compState.amount = 50;
      compState.threshold = -24;
      compState.ratio = 4;
      compState.attack = 15;
      compState.release = 120;
      compState.gain = 2.0;

      const setControl = (sliderSel, valSel, val, text) => {
        const sl = overlay.querySelector(sliderSel);
        if (sl) sl.value = val;
        const vEl = overlay.querySelector(valSel);
        if (vEl) vEl.innerText = text;
      };
      setControl("#comp-amount-slider", "#comp-val-amount", 50, "50%");
      setControl("#comp-thresh-slider", "#comp-val-thresh", -24, "-24 dB");
      setControl("#comp-ratio-slider", "#comp-val-ratio", 4, "4:1");
      setControl("#comp-attack-slider", "#comp-val-attack", 15, "15 ms");
      setControl("#comp-release-slider", "#comp-val-release", 120, "120 ms");

      if (bypassBtn) {
        bypassBtn.classList.add("active");
        bypassBtn.innerText = "COMP ON";
      }
      if (typeof onUpdate === "function") onUpdate(compState);
    });

    overlay.querySelector("#dsp-close-btn")?.addEventListener("click", () => this.close());
    overlay.querySelector("#comp-done-btn")?.addEventListener("click", () => this.close());
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) this.close();
    });
  }

  close() {
    if (this._keyHandler) {
      window.removeEventListener("keydown", this._keyHandler);
      this._keyHandler = null;
    }
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this._activeModal) {
      try {
        if (this._activeModal.parentNode) {
          this._activeModal.parentNode.removeChild(this._activeModal);
        }
      } catch (e) {}
      this._activeModal = null;
    }
  }

  _escape(str) {
    return String(str || "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m]);
  }
}

export const channelDspModal = new ChannelDspModal();

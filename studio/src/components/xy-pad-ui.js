/**
 * SOUNDGIG Kaoss-Style Multi-Touch X/Y Expression Pad UI
 * Controls:
 * - X-Axis: Master Filter Cutoff Sweep (180 Hz to 18,000 Hz)
 * - Y-Axis: Space / Reverb / Shimmer Wet Blend (0% to 100%)
 * - Features: Glowing neon crosshairs, hold latch, reset, and touch particles
 */

import { multiLayerEngine } from "../audio/multi-layer-engine.js";

export class XyPadUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.xVal = 0.5; // Normalized 0..1 (Center)
    this.yVal = 0.5;
    this.isHolding = false;
    this.isDragging = false;
    this.isVisible = true;

    this.render();
    this.bindEvents();
  }

  render() {
    if (!this.container) return;

    this.container.innerHTML = `
      <div class="xy-pad-widget" id="xy-pad-widget">
        <div class="xy-pad-header">
          <span class="xy-pad-title">KAOSS X/Y</span>
          <div class="xy-pad-actions">
            <button class="xy-mini-btn ${this.isHolding ? "active" : ""}" id="xy-hold-btn" title="Hold / Lock Current X/Y Modulation">HOLD</button>
            <button class="xy-mini-btn" id="xy-reset-btn" title="Reset X/Y to Neutral Center">RESET</button>
          </div>
        </div>

        <div class="xy-touch-surface" id="xy-surface" style="touch-action:none;">
          <div class="xy-grid-bg"></div>
          <div class="xy-crosshair-x" id="xy-cross-x"></div>
          <div class="xy-crosshair-y" id="xy-cross-y"></div>
          <div class="xy-touch-puck" id="xy-puck">
            <div class="xy-puck-glow"></div>
          </div>
          <div class="xy-readout-strip">
            <span id="xy-x-label">CUTOFF: 5.2k</span>
            <span id="xy-y-label">SPACE: 50%</span>
          </div>
        </div>
      </div>
    `;

    this.updatePuckVisual();
  }

  bindEvents() {
    const surface = document.getElementById("xy-surface");
    const holdBtn = document.getElementById("xy-hold-btn");
    const resetBtn = document.getElementById("xy-reset-btn");

    if (!surface) return;
    this._surface = surface;
    this._holdBtn = holdBtn;
    this._resetBtn = resetBtn;

    const setFromPoint = (clientX, clientY, { isTouch = false, isStart = false } = {}) => {
      const rect = surface.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      // Give finger input a small inner bezel margin so 0% and 100% are reachable
      // without the fingertip slipping off the pad edge.
      const padInset = isTouch ? Math.min(8, rect.width * 0.06, rect.height * 0.06) : 0;
      const effW = Math.max(1, rect.width - padInset * 2);
      const effH = Math.max(1, rect.height - padInset * 2);
      const targetX = Math.max(0, Math.min(1, (clientX - (rect.left + padInset)) / effW));
      const targetY = Math.max(0, Math.min(1, 1 - (clientY - (rect.top + padInset)) / effH)); // Bottom = 0, Top = 1

      if (isTouch && !isStart) {
        const dx = targetX - this.xVal;
        const dy = targetY - this.yVal;
        // Suppress sub-pixel fingertip jitter when holding a spot steady
        if (Math.hypot(dx, dy) < 0.004) return;
        const alpha = 0.48;
        this.xVal = Math.max(0, Math.min(1, this.xVal + dx * alpha));
        this.yVal = Math.max(0, Math.min(1, this.yVal + dy * alpha));
      } else {
        this.xVal = targetX;
        this.yVal = targetY;
      }

      this.updatePuckVisual();
      this.applyModulation();
    };

    let activePointerId = null;
    let activeTouchId = null;

    this._onPointerDown = (e) => {
      if (e.pointerType === "touch" && activeTouchId !== null) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      activePointerId = e.pointerId;
      try {
        surface.setPointerCapture(e.pointerId);
      } catch (_) {}
      this.isDragging = true;
      surface.classList.add("is-dragging");
      setFromPoint(e.clientX, e.clientY, {
        isTouch: e.pointerType === "touch",
        isStart: true,
      });
    };

    this._onPointerMove = (e) => {
      if (e.pointerType === "touch" && activeTouchId !== null) return;
      if (this.isDragging && e.pointerId === activePointerId) {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        setFromPoint(e.clientX, e.clientY, {
          isTouch: e.pointerType === "touch",
          isStart: false,
        });
      }
    };

    this._onPointerUp = (e) => {
      if (e.pointerType === "touch" && activeTouchId !== null) return;
      if (this.isDragging && (activePointerId === null || e.pointerId === activePointerId)) {
        e.stopPropagation();
        this.isDragging = false;
        activePointerId = null;
        surface.classList.remove("is-dragging");
        try {
          surface.releasePointerCapture(e.pointerId);
        } catch (_) {}
        if (!this.isHolding) {
          this.reset(true);
        }
      }
    };

    this._onHoldClick = () => {
      this.isHolding = !this.isHolding;
      holdBtn?.classList.toggle("active", this.isHolding);
    };

    this._onResetClick = () => {
      this.isHolding = false;
      holdBtn?.classList.remove("active");
      this.reset(false);
    };

    surface.addEventListener("pointerdown", this._onPointerDown);
    surface.addEventListener("pointermove", this._onPointerMove);
    surface.addEventListener("pointerup", this._onPointerUp);
    surface.addEventListener("pointercancel", this._onPointerUp);
    window.addEventListener("pointerup", this._onPointerUp);

    // Explicit non-passive touch listeners so Android WebView never steals X/Y drags
    // and supports simultaneous multi-touch (left hand Kaoss X/Y + right hand piano chords)
    this._onTouchStart = (e) => {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      const t = e.changedTouches[0];
      if (!t) return;
      activeTouchId = t.identifier;
      this.isDragging = true;
      surface.classList.add("is-dragging");
      setFromPoint(t.clientX, t.clientY, { isTouch: true, isStart: true });
    };
    this._onTouchMove = (e) => {
      if (activeTouchId === null) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === activeTouchId) {
          setFromPoint(t.clientX, t.clientY, { isTouch: true, isStart: false });
          break;
        }
      }
    };
    this._onTouchEnd = (e) => {
      if (activeTouchId === null) return;
      e.stopPropagation();
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === activeTouchId) {
          activeTouchId = null;
          this.isDragging = false;
          surface.classList.remove("is-dragging");
          if (!this.isHolding) {
            this.reset(true);
          }
          break;
        }
      }
    };
    this._stopContainerEvent = (e) => {
      e.stopPropagation();
    };
    this._stopContainerTouch = (e) => {
      e.stopPropagation();
    };
    this.container?.addEventListener("touchstart", this._stopContainerTouch, { passive: false });
    this.container?.addEventListener("touchmove", this._stopContainerTouch, { passive: false });
    this.container?.addEventListener("touchend", this._stopContainerTouch, { passive: false });
    this.container?.addEventListener("touchcancel", this._stopContainerTouch, { passive: false });
    this.container?.addEventListener("pointerdown", this._stopContainerEvent);
    this.container?.addEventListener("pointermove", this._stopContainerEvent);
    this.container?.addEventListener("pointerup", this._stopContainerEvent);
    this.container?.addEventListener("mousedown", this._stopContainerEvent);
    this.container?.addEventListener("mousemove", this._stopContainerEvent);
    surface.addEventListener("touchstart", this._onTouchStart, { passive: false });
    surface.addEventListener("touchmove", this._onTouchMove, { passive: false });
    surface.addEventListener("touchend", this._onTouchEnd, { passive: false });
    surface.addEventListener("touchcancel", this._onTouchEnd, { passive: false });

    holdBtn?.addEventListener("click", this._onHoldClick);
    resetBtn?.addEventListener("click", this._onResetClick);
  }

  destroy() {
    window.removeEventListener("pointerup", this._onPointerUp);

    if (this._surface) {
      this._surface.removeEventListener("pointerdown", this._onPointerDown);
      this._surface.removeEventListener("pointermove", this._onPointerMove);
      this._surface.removeEventListener("pointerup", this._onPointerUp);
      this._surface.removeEventListener("pointercancel", this._onPointerUp);
      this._surface.removeEventListener("touchstart", this._onTouchStart);
      this._surface.removeEventListener("touchmove", this._onTouchMove);
      this._surface.removeEventListener("touchend", this._onTouchEnd);
      this._surface.removeEventListener("touchcancel", this._onTouchEnd);
    }
    if (this.container && this._stopContainerTouch) {
      this.container.removeEventListener("touchstart", this._stopContainerTouch);
      this.container.removeEventListener("touchmove", this._stopContainerTouch);
      this.container.removeEventListener("touchend", this._stopContainerTouch);
      this.container.removeEventListener("touchcancel", this._stopContainerTouch);
    }
    if (this.container && this._stopContainerEvent) {
      this.container.removeEventListener("pointerdown", this._stopContainerEvent);
      this.container.removeEventListener("pointermove", this._stopContainerEvent);
      this.container.removeEventListener("pointerup", this._stopContainerEvent);
      this.container.removeEventListener("mousedown", this._stopContainerEvent);
      this.container.removeEventListener("mousemove", this._stopContainerEvent);
    }
    this._holdBtn?.removeEventListener("click", this._onHoldClick);
    this._resetBtn?.removeEventListener("click", this._onResetClick);

    this._surface = null;
    this._holdBtn = null;
    this._resetBtn = null;
    this._onPointerDown = null;
    this._onPointerMove = null;
    this._onPointerUp = null;
    this._onHoldClick = null;
    this._onResetClick = null;
  }

  updatePuckVisual() {
    const puck = document.getElementById("xy-puck");
    const crossX = document.getElementById("xy-cross-x");
    const crossY = document.getElementById("xy-cross-y");
    const xLabel = document.getElementById("xy-x-label");
    const yLabel = document.getElementById("xy-y-label");

    const pctX = this.xVal * 100;
    const pctY = (1 - this.yVal) * 100; // Top is 0% in CSS top

    if (puck) {
      puck.style.left = `${pctX}%`;
      puck.style.top = `${pctY}%`;
    }

    if (crossX) crossX.style.top = `${pctY}%`;
    if (crossY) crossY.style.left = `${pctX}%`;

    // Real-world value readouts
    // Filter Cutoff: Log scale from 180 Hz to 18,000 Hz
    const cutoffHz = Math.round(180 * Math.pow(100, this.xVal));
    const formattedCutoff = cutoffHz >= 1000 ? `${(cutoffHz / 1000).toFixed(1)}k` : `${cutoffHz}Hz`;
    const spacePct = Math.round(this.yVal * 100);

    if (xLabel) xLabel.textContent = `CUT: ${formattedCutoff}`;
    if (yLabel) yLabel.textContent = `SPACE: ${spacePct}%`;
  }

  applyModulation() {
    // Cutoff: 180 Hz to 18,000 Hz
    const cutoffHz = Math.round(180 * Math.pow(100, this.xVal));
    // Resonance boosts slightly at higher cutoffs for authentic synth sweep
    const res = 0.5 + this.xVal * 2.5;

    multiLayerEngine.setMasterFilter(cutoffHz, res);
    multiLayerEngine.setSpaceSend(this.yVal);
  }

  reset(_smooth = true) {
    this.xVal = 0.5;
    this.yVal = 0.5;
    this.updatePuckVisual();
    multiLayerEngine.setMasterFilter(18000, 0.707);
    multiLayerEngine.setSpaceSend(0.25);
  }
}
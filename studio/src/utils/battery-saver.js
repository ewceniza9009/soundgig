/**
 * SoundGig Studio — Opt-In Gig Battery Saver Controller
 *
 * Reduces non-audio power draw on Android tablets/phones and laptops during long
 * live sessions without altering DSP, gain mapping, limiter, soft-clip, or RT audio:
 *   1. Backs off native telemetry polling (Android 250ms -> 1000ms; Desktop 33/250ms -> 120/1000ms).
 *   2. Throttles UI meters & Media Player canvas visualizer (60fps -> ~8fps; skips off-screen draws).
 *   3. Suspends idle Media Player AudioContext when paused/stopped.
 *   4. Applies `data-battery-saver="true"` on <html> to disable expensive backdrop blurs,
 *      pause decorative infinite CSS animations, and deepen dark surfaces for OLED screens.
 */

export const BATTERY_SAVER_STORAGE_KEY = "soundgig_battery_saver_v1";

class BatterySaverController {
  constructor() {
    this._enabled = false;
    this._initialized = false;
    this._listeners = new Set();
  }

  init() {
    if (this._initialized) return this._enabled;
    this._initialized = true;
    let saved = false;
    try {
      if (typeof localStorage !== "undefined") {
        saved = localStorage.getItem(BATTERY_SAVER_STORAGE_KEY) === "1";
      }
    } catch {
      saved = false;
    }
    this._enabled = saved;
    this._applyDom();
    return this._enabled;
  }

  isEnabled() {
    if (!this._initialized) this.init();
    return this._enabled;
  }

  setEnabled(next) {
    const enabled = Boolean(next);
    this._initialized = true;
    const changed = this._enabled !== enabled;
    this._enabled = enabled;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(BATTERY_SAVER_STORAGE_KEY, enabled ? "1" : "0");
      }
    } catch {
      // Ignore storage quota/unavailable errors
    }
    this._applyDom();
    if (changed) {
      for (const fn of this._listeners) {
        try {
          fn(enabled);
        } catch {
          // Isolate listener errors
        }
      }
    }
    return this._enabled;
  }

  toggle() {
    return this.setEnabled(!this.isEnabled());
  }

  subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _applyDom() {
    if (typeof document === "undefined" || !document.documentElement) return;
    const root = document.documentElement;
    if (this._enabled) {
      root.setAttribute("data-battery-saver", "true");
      root.classList.add("sg-battery-saver");
    } else {
      root.removeAttribute("data-battery-saver");
      root.classList.remove("sg-battery-saver");
    }
  }

  /**
   * Native bridge telemetry poll interval (ms).
   * MIDI Learn always stays responsive (60ms) even in Battery Saver mode.
   */
  getTelemetryPollMs({ isAndroid = false, isLearning = false, isActive = undefined } = {}) {
    if (isAndroid) {
      if (isLearning) return 60;
      if (this.isEnabled()) return 1000;
      if (isActive === false) return 1000;
      return 250;
    }
    if (this.isEnabled()) {
      return isActive ? 120 : 1000;
    }
    return isActive ? 33 : 250;
  }

  /** Media Player canvas visualizer & stereo meter refresh interval (ms). */
  getMediaVisualizerIntervalMs() {
    return this.isEnabled() ? 125 : 16;
  }

  /** Browser-mode HUD latency/VU fallback interval (ms). */
  getHudVuIntervalMs() {
    return this.isEnabled() ? 2000 : 500;
  }

  /** Channel DSP compressor meter refresh interval (ms). */
  getChannelMeterIntervalMs() {
    return this.isEnabled() ? 200 : 50;
  }
}

export const batterySaver = new BatterySaverController();

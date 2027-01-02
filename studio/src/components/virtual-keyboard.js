/**
 * Elite Virtual Keyboard UI Instrument (88-Key Concert Grand Layout)
 * Interactive piano keybed for laptops & touchscreens with:
 * - Full 88 Keys (A0 = MIDI 21 to C8 = MIDI 108)
 * - Zero-lag GPU hardware-accelerated visuals with state deduplication
 * - Dynamic vertical hit velocity (Top = Pianissimo soft touch, Bottom = Fortissimo punchy bite)
 * - Real-time vertical key slide articulation (Y-axis timbre modulation & filter swell)
 * - Horizontal legato glissando
 * - Spacebar & on-screen Damper / Sustain Pedal
 * - Spring-loaded Pitch Bend & Modulation wheels
 * - Live Velocity & Dynamic Accent HUD
 * - Smart Chord Voicings (Single key 7th, 9th/11th Neo-Soul, and Diminished)
 * - QWERTY Layout Switcher (Melody Q-P vs DAW Home-Row)
 * - Auto-centering on Middle C (C4)
 */

import { synthEngine } from "../audio/synth-engine.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { qwertyKeyboard } from "../midi/qwerty-keyboard.js";
import {
  shapeVelocity,
  setVelocityCurve,
  getVelocityCurve,
  getVelocityCurveSvgPoints,
  setCurveExponent,
  getCurveExponent,
  onVelocityCurveChange,
} from "../midi/velocity-curve.js";
import { identifyChord } from "../utils/chord-detection.js";
import { applyKeyRipplePreference } from "../utils/key-ripple.js";
import { applyKeyboardChordTracePreference } from "../utils/keyboard-chord-trace.js";
import { scaleLock, ROOT_NAMES, SCALES } from "../midi/scale-lock.js";
import { arpeggiator } from "../audio/arpeggiator.js";
import { XyPadUI } from "./xy-pad-ui.js";
import { latencyMeter } from "../audio/latency-meter.js";
import {
  clampMidiNote,
  clampMidiVelocity,
  activateKeyboardNote,
  releaseKeyboardNote,
  setTextIfChanged,
  toggleClassIfChanged,
  announceStatus,
} from "../utils/keyboard-note-helper.js";
import { sgIcon } from "../utils/icons.js";
import { isTouchGestureEnabled } from "../utils/touch-gesture-settings.js";

const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];

export function getChordTracePoint(keyRect, rollRect, scrollLeft = 0, scrollTop = 0) {
  return {
    x: keyRect.left - rollRect.left + scrollLeft + keyRect.width / 2,
    y: keyRect.top - rollRect.top + scrollTop + keyRect.height * 0.72,
  };
}
const WHITE_NOTES = [0, 2, 4, 5, 7, 9, 11];
const KEY_WIDTH_MIN = 22;
const KEY_WIDTH_MAX = 84;
const KEY_WIDTH_PRESETS = {
  touch: 62,
  wide: 44,
  compact: 32,
  full: 22,
};

// Auto-detect appropriate key width preset based on window width
function detectDeviceWidthPreset() {
  if (typeof window === "undefined") return "full";
  const width = window.innerWidth;
  if (width >= 1366) return "full";
  if (width >= 800) return "wide";
  if (width >= 600) return "touch";
  return "compact";
}

function setKeyWidthPreset(presetName) {
  const preset = KEY_WIDTH_PRESETS[presetName];
  if (preset === undefined) return false;

  // Apply to all white key elements
  const whiteKeys = document.querySelectorAll(".white-key");
  const blackKeys = document.querySelectorAll(".black-key");

  whiteKeys.forEach((el) => {
    el.style.flexBasis = `${preset}px`;
    el.style.minWidth = `${preset}px`;
  });

  blackKeys.forEach((el) => {
    // Black keys are proportionally smaller (typically ~70% of white key)
    el.style.flexBasis = `${Math.max(22, Math.round(preset * 0.7))}px`;
    el.style.minWidth = `${Math.max(22, Math.round(preset * 0.7))}px`;
  });

  // Store the active preset for persistence
  deviceWidthPreset = presetName;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("soundgig_keywidth_preset", presetName);
    }
  } catch {
    // Ignore storage errors in headless/private environments
  }

  return true;
}

let deviceWidthPreset = (() => {
  try {
    return (typeof localStorage !== "undefined" && localStorage.getItem("soundgig_keywidth_preset")) || detectDeviceWidthPreset();
  } catch {
    return detectDeviceWidthPreset();
  }
})();

// Apply stored or detected preset on init
if (typeof window !== "undefined") {
  setKeyWidthPreset(deviceWidthPreset);

  // Re-apply on resize
  let resizeTimeout = null;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(resizeTimeout);
      resizeTimeout = setTimeout(() => {
        setKeyWidthPreset(detectDeviceWidthPreset());
      }, 150);
    },
    { passive: true }
  );
}

function detectTabletOrTouch() {
  try {
    const ua = (navigator.userAgent || "").toLowerCase();
    const isAndroid = ua.includes("android");
    const isTablet = /(ipad|tablet|playbook|silk)|(android(?!.*mobile))/i.test(
      ua,
    );
    const isTouchDevice =
      typeof window !== "undefined" &&
      ("ontouchstart" in window || navigator.maxTouchPoints > 0);
    const isMediumWidth =
      typeof window !== "undefined" &&
      window.innerWidth >= 600 &&
      window.innerWidth <= 1366;
    const isCapacitor =
      typeof window !== "undefined" && window.Capacitor?.isNativePlatform?.();
    return (
      isAndroid || isTablet || isCapacitor || (isTouchDevice && isMediumWidth)
    );
  } catch (e) {
    return false;
  }
}

export class VirtualKeyboardUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.startMidi = 21; // A0 (Standard 88-Key Grand Piano)
    this.endMidi = 108; // C8
    this.activeTouches = new Map(); // TouchId -> { midi, snappedMidi, rect, chordNotes }
    this.keyElements = new Map(); // MidiNote -> DOMElement
    this.labelElements = new Map(); // MidiNote -> DOMElement
    this._ripplePool = [];
    this._rippleIdx = 0;
    this._keyGeomByMidi = new Map();
    this._pendingStrikePoint = null;
    this.keyStates = new Uint8Array(128); // Fast state deduplication cache
    this.focusedMidi = 60; // Roving tabindex default: Middle C (C4)
    this.transposeSemitones = 0; // Live semitone transpose (-6..+6, resets to 0 on boot)
    this._transposedNoteMap = new Map(); // physicalMidi -> soundedMidi (prevents stuck notes)
    this._hudState = {}; // Diff-only HUD state cache
    this.activeMouseChord = null;
    this.xyPad = null;
    this.isXyVisible = false;
    const savedWheels =
      typeof localStorage !== "undefined"
        ? localStorage.getItem("midikey_side_wheels")
        : null;
    const isTouchPlatform = detectTabletOrTouch();
    this.isSideWheelsVisible = savedWheels === "1";
    this.kbHudCompact = (() => {
      try {
        const v = localStorage.getItem("soundgig_kb_hud_compact");
        return v === null ? true : v === "1";
      } catch {
        return true;
      }
    })();
    this._windowHandlers = [];

    const savedZoom =
      typeof localStorage !== "undefined"
        ? localStorage.getItem("midikey_zoom_mode")
        : null;
    this.currentZoomMode = savedZoom || (isTouchPlatform ? "touch" : "compact");
    const savedKeyWidth =
      typeof localStorage !== "undefined"
        ? Number.parseInt(
            localStorage.getItem("soundgig_key_white_width") || "",
            10,
          )
        : NaN;
    this.keyWhiteWidth =
      Number.isFinite(savedKeyWidth) &&
      savedKeyWidth >= KEY_WIDTH_MIN &&
      savedKeyWidth <= KEY_WIDTH_MAX
        ? savedKeyWidth
        : KEY_WIDTH_PRESETS[this.currentZoomMode] || 32;
    this.isKeyWidthPopoverOpen = false;

    applyKeyRipplePreference();
    applyKeyboardChordTracePreference();
    this.render();
    this.bindMouseAndTouch();
    this.bindPanRail();
    this.bindWheels();
    this.updateHudState();
    this.updateScaleHighlights();

    // Auto-center / frame view on Middle C or C3-C5 on startup
    requestAnimationFrame(() => {
      if (this.currentZoomMode === "touch") {
        this.frameC3C5(false);
      } else {
        this.centerOnMiddleC(false);
      }
      this._updatePanRailThumb?.();
    });
    setTimeout(() => {
      if (this.currentZoomMode === "touch") {
        this.frameC3C5(false);
      } else {
        this.centerOnMiddleC(false);
      }
      this._updatePanRailThumb?.();
    }, 60);

    this._onWindow(
      window,
      "resize",
      () => {
        if (this.isKeyWidthPopoverOpen) {
          this.toggleKeyWidthPopover(false);
        }
        const rollContainer = document.getElementById("piano-roll-container");
        if (rollContainer && !rollContainer.classList.contains("zoom-full")) {
          if (this.currentZoomMode === "touch") {
            this.frameC3C5(false);
          } else {
            this.centerOnMiddleC(false);
          }
        }
        this._updatePanRailThumb?.();
      },
      { passive: true },
    );

    // Subscribe to multiLayerEngine note triggers for instant visual response (0ms latency)
    multiLayerEngine.onNoteChangeCallback = (midiNote, isPressed, velocity) => {
      this.setKeyVisualState(midiNote, isPressed, velocity);
    };

    multiLayerEngine.onPanicCallback = () => {
      this.activeTouches.clear();
      this.activeMouseChord = null;
      this.keyStates.fill(0);
      for (const el of this.keyElements.values()) {
        el.classList.remove("active");
        el.setAttribute("aria-pressed", "false");
      }
      announceStatus("All notes released");
    };

    // Subscribe to engine note triggers for bidirectional feedback
    synthEngine.onNoteChangeCallback = (midiNote, isPressed, velocity) => {
      this.setKeyVisualState(midiNote, isPressed, velocity);
    };

    // Arpeggiator note trigger callback -> illuminate piano keys
    arpeggiator.onNoteTriggerCallback = (
      midiNote,
      isPressed,
      velocity = 95,
    ) => {
      this.setKeyVisualState(midiNote, isPressed, velocity);
    };

    // Scale Lock changes -> update key visual highlights
    scaleLock.addListener(() => {
      this.updateScaleHighlights();
    });

    qwertyKeyboard.onStateChangeCallback = () => {
      this.updateHudState();
      this.updateQwertyLabels();
    };

    // Apply saved keyboard defaults from settings
    try {
      qwertyKeyboard.baseOctave = multiLayerEngine.settings.defaultOctave;
      qwertyKeyboard.velocity = multiLayerEngine.settings.defaultVelocity;
    } catch (e) {}

    // When engine force-clears sustain (preset switch), sync the UI button
    // (ignore transient lifts during AUTO SUS smart re-pedaling)
    multiLayerEngine.onSustainForceOffCallback = () => {
      if (qwertyKeyboard._isRepedaling) return;
      qwertyKeyboard.smartSustain.reset();
      qwertyKeyboard.sustainPedal = false;
      qwertyKeyboard.sustainLatched = false;
      this.updateHudState();
    };

    qwertyKeyboard.onChordVisualCallback = (
      notes,
      isPressed,
      velocity = 95,
    ) => {
      notes.forEach((m) => this.setKeyVisualState(m, isPressed, velocity));
    };

    // Chord pads -> virtual key highlight bridge
    this._onWindow(window, "soundgig-keys-visual", (e) => {
      const { notes, pressed, velocity } = e.detail || {};
      if (!Array.isArray(notes)) return;
      if (notes.length === 0 && !pressed) {
        this.clearAllKeyVisuals();
        return;
      }
      notes.forEach((m) =>
        this.setKeyVisualState(m, !!pressed, velocity || 95),
      );
    });
  }

  // Registers a global (window/document) listener and remembers it so dispose()
  // can tear them all down. Prevents leaks when the keyboard view is re-created.
  _onWindow(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    this._windowHandlers.push({ target, type, handler, options });
    return handler;
  }

  dispose() {
    this._windowHandlers.forEach(({ target, type, handler, options }) => {
      target.removeEventListener(type, handler, options);
    });
    this._windowHandlers = [];
    multiLayerEngine.onNoteChangeCallback = null;
    multiLayerEngine.onPanicCallback = null;
    synthEngine.onNoteChangeCallback = null;
    arpeggiator.onNoteTriggerCallback = null;
    qwertyKeyboard.onChordVisualCallback = null;
  }

  /**
   * Set live semitone transpose offset (-6 to +6) without sticking held notes.
   * @param {number} semitones
   */
  setTranspose(semitones) {
    const next = Math.max(-6, Math.min(6, Math.trunc(Number(semitones) || 0)));
    this.transposeSemitones = next;
    const trBtn = document.getElementById("tr-display-btn");
    if (trBtn) {
      const label = next > 0 ? `TR +${next}` : `TR ${next}`;
      trBtn.textContent = label;
      trBtn.classList.toggle("active", next !== 0);
      trBtn.setAttribute("aria-pressed", next !== 0 ? "true" : "false");
    }
    announceStatus(`Transpose ${next > 0 ? `+${next}` : next} semitones`);
    window.dispatchEvent(new CustomEvent("soundgig-modifiers-changed"));
  }

  /**
   * Dispatch a single note-on event through the shared keyboard note helper.
   * @param {number} midi
   * @param {number} velocity
   * @param {string} source
   */
  /**
   * Live PP/MP/MF/FF/SFZ badge + VEL readout reflecting the last velocity actually played
   * (touch keys or hardware MIDI). Diff-only DOM writes.
   * @param {number} velocity
   */
  showLiveVelocity(velocity) {
    const v = clampMidiVelocity(velocity);
    let tag = "SFZ";
    if (v <= 40) tag = "PP";
    else if (v <= 70) tag = "MP";
    else if (v <= 100) tag = "MF";
    else if (v <= 120) tag = "FF";
    setTextIfChanged(
      document.getElementById("hud-accent-badge"),
      this._hudState,
      "accentBadge",
      tag,
    );
    setTextIfChanged(
      document.getElementById("hud-velocity-readout"),
      this._hudState,
      "velReadout",
      `VEL: ${v}`,
    );
  }

  _dispatchNoteOn(midi, velocity, source) {
    this.showLiveVelocity(velocity);
    const sounded = clampMidiNote(midi + (this.transposeSemitones || 0));
    this._transposedNoteMap?.set(midi, sounded);
    return activateKeyboardNote(multiLayerEngine, sounded, velocity, source, {
      arpeggiator,
      onVisual: (_m, pressed, vel) => this.setKeyVisualState(midi, pressed, vel),
    });
  }

  /**
   * Dispatch a single note-off event through the shared keyboard note helper.
   * @param {number} midi
   * @param {string} source
   */
  _dispatchNoteOff(midi, source) {
    const sounded = this._transposedNoteMap?.has(midi)
      ? this._transposedNoteMap.get(midi)
      : clampMidiNote(midi + (this.transposeSemitones || 0));
    this._transposedNoteMap?.delete(midi);
    const res = releaseKeyboardNote(multiLayerEngine, sounded, source, {
      arpeggiator,
      onVisual: (_m, pressed) => this.setKeyVisualState(midi, pressed),
    });
    if (!arpeggiator.enabled) {
      qwertyKeyboard.notifySmartSustainNoteOff([sounded]);
    }
    return res;
  }

  /**
   * Update roving tabindex across the 88 piano keys so only one key is in the
   * sequential Tab order at a time while ArrowLeft/ArrowRight/Home/End move focus.
   *
   * @param {number} midi - Target MIDI note number.
   * @param {boolean} [shouldFocus=true] - Whether to move DOM focus to the key.
   */
  setRovingFocus(midi, shouldFocus = true) {
    const clamped = Math.max(
      this.startMidi,
      Math.min(this.endMidi, clampMidiNote(midi)),
    );
    const prevEl = this.keyElements.get(this.focusedMidi);
    if (prevEl && this.focusedMidi !== clamped) {
      prevEl.setAttribute("tabindex", "-1");
    }
    this.focusedMidi = clamped;
    const nextEl = this.keyElements.get(clamped);
    if (nextEl) {
      nextEl.setAttribute("tabindex", "0");
      if (shouldFocus) {
        nextEl.focus?.();
        this.scrollToMidi(clamped, true);
      }
    }
  }

  /**
   * Determine the first and last currently visible MIDI keys inside the scrollable
   * keyboard viewport (used by Home / End navigation).
   *
   * @returns {{ first: number, last: number }}
   */
  getVisibleKeyRange() {
    const container = document.getElementById("piano-roll-container");
    if (!container || !container.clientWidth) {
      return { first: this.startMidi, last: this.endMidi };
    }
    const viewLeft = container.scrollLeft || 0;
    const viewRight = viewLeft + container.clientWidth;
    let first = null;
    let last = null;
    for (let m = this.startMidi; m <= this.endMidi; m++) {
      const el = this.keyElements.get(m);
      if (!el) continue;
      const left = el.offsetLeft || 0;
      const right = left + (el.offsetWidth || 0);
      if (right > viewLeft && left < viewRight) {
        if (first === null) first = m;
        last = m;
      }
    }
    return {
      first: first ?? this.startMidi,
      last: last ?? this.endMidi,
    };
  }

  render() {
    if (!this.container) return;

    this.container.innerHTML = `
      <div class="virtual-instrument-station">
        <!-- Controller Strip: Octave, X/Y Pad, Wheels Toggle, Scale, Velocity & Sustain HUD -->
        <div class="keyboard-controls-bar ${this.kbHudCompact ? "is-compact" : ""}">
          <div class="octave-hud-unit">
            <button class="hud-btn" id="oct-down-btn" aria-label="Octave Down" title="Octave Down (Minus)">- OCT</button>
            <div class="octave-readout" id="oct-display" aria-live="polite">C${qwertyKeyboard.baseOctave}</div>
            <button class="hud-btn" id="oct-up-btn" aria-label="Octave Up" title="Octave Up (Plus)">+ OCT</button>
            <button class="hud-btn range-btn" id="hud-c3-c5-btn" aria-label="Frame C3 to C5" title="Jump & Frame 2.5 Octaves (C3 - C5)">C3-C5</button>
          </div>

          <div class="transpose-hud-unit" title="Semitone Transpose (-6 to +6) — tap readout to reset">
            <button class="hud-btn" id="tr-down-btn" aria-label="Transpose Down 1 Semitone" title="Transpose Down (-1)">-</button>
            <button class="hud-btn transpose-readout" id="tr-display-btn" aria-live="polite" aria-pressed="false" aria-label="Transpose Offset (tap to reset)" title="Reset Transpose to 0">TR 0</button>
            <button class="hud-btn" id="tr-up-btn" aria-label="Transpose Up 1 Semitone" title="Transpose Up (+1)">+</button>
          </div>

          <!-- Kaoss-Style Touch X/Y Pad Toggle -->
          <div class="xy-toggle-unit kb-secondary-unit">
            <button class="hud-btn xy-btn ${this.isXyVisible ? "active" : ""}" id="hud-xy-btn" aria-label="Toggle X/Y Expression Pad" aria-pressed="${this.isXyVisible ? "true" : "false"}" title="Toggle Kaoss Multi-Touch X/Y Expression Pad (Cutoff & Space)">
              <span class="xy-led"></span>
              X/Y PAD
            </button>
          </div>

          <!-- Magnified Left-Hand Performance Wheels Toggle -->
          <div class="wheels-toggle-unit kb-secondary-unit">
            <button class="hud-btn wheels-btn ${this.isSideWheelsVisible ? "active" : ""}" id="hud-wheels-btn" aria-label="Toggle Performance Wheels" aria-pressed="${this.isSideWheelsVisible ? "true" : "false"}" title="Toggle Magnified Performance Wheels for Touch/Tablet (Pitch Bend & Mod)">
              <span class="wheels-led"></span>
              WHEELS
            </button>
          </div>

          <!-- Smart Scale Lock (Zero Wrong Notes) -->
          <div class="scale-hud-unit kb-secondary-unit" title="Zero Wrong Notes Scale Lock (Locks touch keys & highlights in-scale notes)">
            <span class="scale-label">KEY:</span>
            <select class="hud-select hud-root-select" id="hud-scale-root" aria-label="Scale Lock Root Note" title="Root Note">
              ${ROOT_NAMES.map((r, i) => `<option value="${i}" ${scaleLock.rootNote === i ? "selected" : ""}>${r}</option>`).join("")}
            </select>
            <select class="hud-select hud-scale-select" id="hud-scale-type" aria-label="Scale Lock Mode" title="Scale Mode">
              ${Object.values(SCALES)
                .map(
                  (s) =>
                    `<option value="${s.id}" ${scaleLock.scaleId === s.id ? "selected" : ""}>${s.short}</option>`,
                )
                .join("")}
            </select>
          </div>

          <!-- Smart Chord Voicing Button -->
          <div class="chord-hud-unit">
            <button class="hud-btn chord-btn" id="hud-chord-btn" aria-label="Cycle Smart Chord Voicing" aria-pressed="${qwertyKeyboard.chordMode !== "off" ? "true" : "false"}" title="Cycle Smart Chords: 7th, 9th/11th, Diminished (HotKey: ~ / Backquote)">
              CHORD: ${qwertyKeyboard.chordMode.toUpperCase()}
            </button>
            <span class="hud-chord-live" id="hud-chord-live" aria-live="polite" title="Live chord auto-detector">NO CHORD</span>
          </div>

          <!-- Dynamic Velocity & Expression HUD -->
          <div class="velocity-accent-unit kb-secondary-unit" title="Touch key velocity: DYN follows where you tap the key (top soft, bottom hard). Pick PP-SFZ to lock a fixed level for touch and QWERTY keys.">
            <span class="accent-badge" id="hud-accent-badge">MF</span>
            <span class="velocity-readout" id="hud-velocity-readout">VEL: ${qwertyKeyboard.velocity}</span>
            <select class="hud-dropdown-select velocity-dropdown-select" id="hud-velocity-select" aria-label="Dynamic Velocity Preset" title="Choose Dynamic Velocity Preset">
              <option value="dynamic" selected>DYN</option>
              <option value="35">35 (PP)</option>
              <option value="60">60 (MP)</option>
              <option value="95">95 (MF)</option>
              <option value="120">120 (FF)</option>
              <option value="127">127 (SFZ)</option>
            </select>
            <div class="accent-preset-btns">
              <button class="accent-mini-btn" data-vel="35" title="Pianissimo (1)">PP</button>
              <button class="accent-mini-btn" data-vel="60" title="Mezzo-Piano">MP</button>
              <button class="accent-mini-btn active" data-vel="95" title="Mezzo-Forte (4)">MF</button>
              <button class="accent-mini-btn" data-vel="120" title="Fortissimo (8)">FF</button>
              <button class="accent-mini-btn" data-vel="127" title="Sforzando (Shift)">SFZ</button>
            </div>
          </div>

          <!-- Velocity Curve (keybed feel) -->
          <div class="velocity-accent-unit velocity-curve-unit kb-secondary-unit" title="Keybed response curve for MIDI & touch keys — springy keys bite sooner on PUNCH">
            <span class="velocity-readout" id="hud-curve-readout" style="margin-right:4px;">CURVE</span>
            <svg class="curve-preview-svg curve-preview-trigger" id="hud-curve-preview" viewBox="0 0 28 16" width="28" height="16" role="button" tabindex="0" aria-label="Edit velocity response curve" title="Click to edit the velocity curve">
              <line x1="2" y1="14" x2="26" y2="2" class="curve-preview-ref" />
              <polyline id="hud-curve-preview-line" class="curve-preview-line" points="${getVelocityCurveSvgPoints(getVelocityCurve())}" />
            </svg>
            <select class="hud-dropdown-select curve-dropdown-select" id="hud-curve-select" aria-label="Velocity Response Curve" title="Choose Velocity Response Curve">
              <option value="linear" selected>LIN (Flat)</option>
              <option value="punch">PUNCH (Bite)</option>
              <option value="soft">SOFT (Wide)</option>
              <option value="fixed">FIXED 100 (Organ)</option>
              <option value="custom">CUSTOM (Edit)</option>
            </select>
            <div class="accent-preset-btns" id="hud-curve-btns">
              <button class="accent-mini-btn active" data-curve="linear" title="Flat, as played">LIN</button>
              <button class="accent-mini-btn" data-curve="punch" title="Soft hits jump to bite sooner">PUNCH</button>
              <button class="accent-mini-btn" data-curve="soft" title="Soft hits stay soft, only firm hits bloom">SOFT</button>
            </div>
          </div>

          <!-- Key Width Resize Trigger for 88 Keys -->
          <div class="key-zoom-unit kb-secondary-unit">
            <button
              class="hud-btn key-width-trigger-btn"
              id="hud-key-width-btn"
              aria-label="Resize Piano Key Width"
              aria-haspopup="dialog"
              aria-expanded="false"
              aria-controls="key-width-popover"
              title="Resize Piano Key Width (Slider & Quick Presets)"
            >
              <span class="key-width-label">KEYS</span>
              <span class="key-width-value" id="hud-key-width-badge">${this.keyWhiteWidth}px</span>
            </button>
          </div>

          <div class="qwerty-toggle-unit">
            <label class="toggle-pill">
              <input type="checkbox" id="show-qwerty-labels" aria-label="Show QWERTY Key Labels" />
              <span>KB</span>
            </label>
          </div>

          <!-- Optional Compact / More Toggle for Secondary Keyboard Controls -->
          <div class="kb-more-unit">
            <button class="hud-btn kb-more-btn ${this.kbHudCompact ? "" : "active"}" id="hud-kb-more-btn" aria-label="${this.kbHudCompact ? "Show extra keyboard controls" : "Hide extra keyboard controls"}" aria-pressed="${this.kbHudCompact ? "false" : "true"}" title="${this.kbHudCompact ? "Show extra keyboard controls (X/Y, Wheels, Scale, Velocity, Key Size)" : "Hide extra keyboard controls"}">
              <span class="kb-more-dot" id="hud-kb-more-dot" aria-hidden="true"></span>
              <span id="hud-kb-more-icon" aria-hidden="true">${sgIcon(this.kbHudCompact ? "sliders" : "chevronLeft", 12)}</span>
            </button>
          </div>

          <!-- Sustain / Damper Pedal (grouped next to PANIC for quick live access) -->
          <div class="sustain-latch-unit">
            <button class="hud-btn sustain-btn" id="sustain-latch-btn" aria-label="Sustain Pedal: Off" aria-pressed="false" title="Sustain Pedal: Click to cycle OFF → AUTO (Smart Re-Pedal) → HOLD (Hold SPACEBAR for momentary)">
              <span class="pedal-led"></span>
              <span class="sustain-btn-label">SUSTAIN</span>
            </button>
          </div>

          <div class="panic-unit">
            <button class="hud-btn panic-btn" id="master-panic-btn" aria-label="Panic: Silence All Notes" title="Silence All Notes (ESC)">PANIC</button>
          </div>

          <!-- Mobile Phone Solo Keys Mode Toggle (next to PANIC on the right) -->
          <div class="stage-toggle-unit kb-secondary-unit">
            <button class="hud-btn stage-mode-btn" id="btn-mobile-stage-toggle" aria-label="Toggle Fullscreen Phone Piano Keys" aria-pressed="false" title="Toggle Fullscreen Piano Keys (Phone Mode)">
              <span class="stage-mode-icon">${sgIcon("phone", 12)}</span>
              <span class="stage-mode-label">PHONE KEYS</span>
            </button>
          </div>

          <!-- Collapse / Expand Piano Keys Button (Expands Workstation & Effects to Full Screen) -->
          <div class="collapse-keys-unit">
            <button class="hud-btn collapse-keys-btn" id="btn-collapse-piano" aria-label="Hide or Show Piano Keyboard" aria-pressed="false" title="Collapse / Expand Piano Keyboard (F4)">
              <span class="collapse-icon">${sgIcon("chevronDown", 11)}</span>
              <span class="collapse-text">HIDE KEYS</span>
            </button>
          </div>
        </div>

        <!-- Popup Key Width Slider + Quick Presets (outside overflow-hidden HUD bar) -->
        <div
          class="key-width-popover"
          id="key-width-popover"
          role="dialog"
          aria-label="Resize Piano Key Width"
          hidden
        >
          <div class="key-width-popover-header">
            <span class="key-width-popover-title">KEY WIDTH</span>
            <span class="key-width-popover-readout" id="key-width-popover-readout">${this.keyWhiteWidth}px</span>
          </div>
          <div class="key-width-slider-row">
            <span class="key-width-bound">88</span>
            <input
              type="range"
              class="key-width-slider"
              id="hud-key-width-slider"
              min="${KEY_WIDTH_MIN}"
              max="${KEY_WIDTH_MAX}"
              step="1"
              value="${this.keyWhiteWidth}"
              aria-label="Piano White Key Width in Pixels"
            />
            <span class="key-width-bound">WIDE</span>
          </div>
          <div class="key-width-presets" role="group" aria-label="Quick Key Size Presets">
            <button type="button" class="key-width-preset-btn" data-preset="touch">2.5 OCT</button>
            <button type="button" class="key-width-preset-btn" data-preset="wide">WIDE</button>
            <button type="button" class="key-width-preset-btn" data-preset="compact">COMPACT</button>
            <button type="button" class="key-width-preset-btn" data-preset="full">88 FULL</button>
          </div>
        </div>

        <!-- Main Keybed Container with Optional Docked Kaoss X/Y Pad & Performance Wheels -->
        <div class="virtual-keyboard-body">
          <div class="xy-pad-bay ${this.isXyVisible ? "is-open" : ""}" id="xy-pad-mount" style="${this.isXyVisible ? "display:flex;" : "display:none;"}"></div>
          <!-- Magnified Performance Wheels for Touch / Tablet Ergonomics -->
          <div class="side-wheels-bay ${this.isSideWheelsVisible ? "is-open" : ""}" id="side-wheels-bay" style="${this.isSideWheelsVisible ? "display:flex;" : "display:none;"}">
            <div class="side-wheel-col" title="Pitch Bend (Spring-Loaded)">
              <div class="side-wheel-header">
                <span class="side-wheel-title">PITCH</span>
                <span class="side-wheel-badge" id="side-pitch-badge">0.0 ST</span>
              </div>
              <div class="side-wheel-track" id="side-pitch-track">
                <div class="side-wheel-center-line"></div>
                <div class="side-wheel-roller" id="side-pitch-roller">
                  <div class="side-wheel-rib"></div>
                  <div class="side-wheel-rib"></div>
                  <div class="side-wheel-rib side-wheel-rib-center"></div>
                  <div class="side-wheel-rib"></div>
                  <div class="side-wheel-rib"></div>
                </div>
              </div>
            </div>
            <div class="side-wheel-col" title="Modulation / Filter & Brilliance">
              <div class="side-wheel-header">
                <span class="side-wheel-title">MOD</span>
                <span class="side-wheel-badge" id="side-mod-badge">0%</span>
              </div>
              <div class="side-wheel-track" id="side-mod-track">
                <div class="side-wheel-roller" id="side-mod-roller">
                  <div class="side-wheel-rib"></div>
                  <div class="side-wheel-rib"></div>
                  <div class="side-wheel-rib side-wheel-rib-active"></div>
                  <div class="side-wheel-rib"></div>
                  <div class="side-wheel-rib"></div>
                </div>
              </div>
            </div>
          </div>
          <!-- Interactive Piano Bed (88 Keys) + Draggable Crimson Felt Mini-Map Rail -->
          <div class="piano-keybed-column">
            <div
              class="piano-pan-rail"
              id="piano-pan-rail"
              role="slider"
              tabindex="0"
              aria-label="Scroll 88-Key Piano Range"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow="50"
              title="Drag left or right to pan piano keys (A0 – C8)"
            >
              <div class="piano-pan-ticks" aria-hidden="true">
                <span>C1</span><span>C2</span><span>C3</span><span>C4</span><span>C5</span><span>C6</span><span>C7</span>
              </div>
              <div class="piano-pan-thumb" id="piano-pan-thumb">
                <span class="piano-pan-grip" aria-hidden="true"></span>
              </div>
            </div>
            <div class="piano-split-zone-strip" id="piano-split-zone-strip" aria-hidden="true"></div>
            <div class="piano-roll-container zoom-${this.currentZoomMode} has-custom-key-width" id="piano-roll-container">
              <div class="piano-bed" id="piano-keys-track" role="group" aria-label="88-Key Virtual Piano Keyboard">
                ${this.buildKeysHtml()}
                <div class="vk-ripple-layer" id="vk-ripple-layer" aria-hidden="true">${'<span class="vk-water-drop"></span>'.repeat(16)}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    // Cache key and label element references
    this.keyElements.clear();
    this.labelElements.clear();
    for (let m = this.startMidi; m <= this.endMidi; m++) {
      const el = document.getElementById(`key-midi-${m}`);
      if (el) this.keyElements.set(m, el);
      const labelEl = document.getElementById(`key-label-${m}`);
      if (labelEl) this.labelElements.set(m, labelEl);
    }
    const rippleLayer = document.getElementById("vk-ripple-layer");
    this._ripplePool = rippleLayer
      ? Array.from(rippleLayer.querySelectorAll(".vk-water-drop"))
      : [];
    this._rippleIdx = 0;
    if (rippleLayer) {
      rippleLayer.addEventListener("animationend", (e) => {
        const t = /** @type {HTMLElement | null} */ (e.target);
        if (t && t.classList?.contains("vk-water-drop")) {
          t.classList.remove("drop-a", "drop-b");
        }
      });
    }

    this.applyKeyWidth(this.keyWhiteWidth, {
      preserveCenter: false,
      save: false,
    });
    this.bindHudButtons();
    this.updateQwertyLabels();
    this.updateSplitZoneStrip();
  }

  /**
   * Renders a slim, non-interactive color-coded split/layer zone indicator strip
   * directly above the 88-key bed when split or multi-layer zones are active.
   */
  updateSplitZoneStrip() {
    const strip = document.getElementById("piano-split-zone-strip");
    if (!strip) return;
    const layers = Array.isArray(multiLayerEngine?.layers)
      ? multiLayerEngine.layers.filter((l) => l && l.enabled && !l.muted)
      : [];
    const hasSplit = layers.some(
      (l) => (l.keyLow ?? 0) > 21 || (l.keyHigh ?? 127) < 108,
    );
    if (layers.length < 2 || !hasSplit) {
      strip.style.display = "none";
      strip.innerHTML = "";
      return;
    }
    const palette = [
      "#0ea5e9",
      "#f59e0b",
      "#a855f7",
      "#10b981",
      "#f43f5e",
      "#38bdf8",
      "#84cc16",
      "#fb923c",
    ];
    const span = this.endMidi - this.startMidi;
    strip.style.display = "block";
    strip.innerHTML = layers
      .map((l, idx) => {
        const lo = Math.max(this.startMidi, l.keyLow ?? this.startMidi);
        const hi = Math.min(this.endMidi, l.keyHigh ?? this.endMidi);
        const leftPct = ((lo - this.startMidi) / span) * 100;
        const widthPct = Math.max(2, ((hi - lo) / span) * 100);
        const color = palette[idx % palette.length];
        return `<span class="piano-split-zone-seg" style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%;background:${color};"></span>`;
      })
      .join("");
  }

  buildKeysHtml() {
    let html = "";
    for (let midi = this.startMidi; midi <= this.endMidi; midi++) {
      const noteInOct = midi % 12;
      const isBlack = !WHITE_NOTES.includes(noteInOct);
      const noteName = NOTE_NAMES[noteInOct];
      const octave = Math.floor(midi / 12) - 1;
      const isC = noteInOct === 0;

      html += `
        <div class="piano-key ${isBlack ? "black-key" : "white-key"} ${isC ? "note-c" : ""}" 
             id="key-midi-${midi}" 
             data-midi="${midi}"
             role="button"
             tabindex="${midi === this.focusedMidi ? "0" : "-1"}"
             aria-label="Piano key ${noteName}${octave}"
             aria-pressed="false">
          <div class="key-strike-zone" title="Top: Soft (Pianissimo) | Bottom: Hard (Fortissimo)"></div>
          <span class="key-qwerty-label" id="key-label-${midi}"></span>
          <span class="key-note-name">${isBlack ? "" : `${noteName}${octave}`}</span>
        </div>
      `;
    }
    return html;
  }

  bindMouseAndTouch() {
    const track = document.getElementById("piano-keys-track");
    if (!track) return;
    const rollContainer = document.getElementById("piano-roll-container");

    // Zero-reflow cached key geometry: eliminates document.elementFromPoint() &
    // getBoundingClientRect() forced synchronous layout thrashing during touch/swipe glissandos.
    let blackGeom = [];
    let whiteGeom = [];
    let bedTop = 0;
    let bedBottom = 0;
    let geomDirty = true;

    const markGeomDirty = () => {
      geomDirty = true;
    };
    this._markGeomDirty = markGeomDirty;

    const ensureGeometryCache = () => {
      if (!geomDirty && whiteGeom.length > 0) return;
      blackGeom = [];
      whiteGeom = [];
      this._keyGeomByMidi?.clear();
      const trackRect = track.getBoundingClientRect();
      bedTop = Infinity;
      bedBottom = -Infinity;
      for (const [midi, el] of this.keyElements.entries()) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const isBlack = el.classList.contains("black-key");
        const item = {
          midi,
          isBlack,
          el,
          localLeft: r.left - trackRect.left,
          localTop: r.top - trackRect.top,
          rect: {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          },
        };
        if (r.top < bedTop) bedTop = r.top;
        if (r.bottom > bedBottom) bedBottom = r.bottom;
        this._keyGeomByMidi?.set(midi, item);
        if (isBlack) blackGeom.push(item);
        else whiteGeom.push(item);
      }
      geomDirty = false;
    };

    if (rollContainer) {
      rollContainer.addEventListener(
        "scroll",
        () => {
          markGeomDirty();
          this._updatePanRailThumb?.();
        },
        {
          passive: true,
        },
      );
    }
    this._markGeomDirty = markGeomDirty;
    this._onWindow(window, "resize", markGeomDirty, { passive: true });

    const getKeyFromPoint = (x, y) => {
      if (this._isPointInsideControlBay(x, y)) return null;
      if (rollContainer) {
        const rr = rollContainer.getBoundingClientRect();
        if (
          rr.width > 0 &&
          rr.height > 0 &&
          (x < rr.left || x > rr.right || y < rr.top - 16 || y > rr.bottom + 24)
        ) {
          return null;
        }
      }
      ensureGeometryCache();
      if (whiteGeom.length === 0) return null;
      if (y < bedTop - 16 || y > bedBottom + 24) return null;

      // 1. Check black keys first (higher z-order)
      for (let i = 0; i < blackGeom.length; i++) {
        const k = blackGeom[i];
        const r = k.rect;
        if (x >= r.left && x <= r.right && y >= r.top - 8 && y <= r.bottom) {
          return k;
        }
      }
      // 2. Check white keys (exact horizontal span, generous vertical span so fast swipes never miss)
      for (let i = 0; i < whiteGeom.length; i++) {
        const k = whiteGeom[i];
        const r = k.rect;
        if (x >= r.left && x <= r.right) {
          return k;
        }
      }
      return null;
    };

    const calculateVelocity = (
      clientY,
      rect,
      keyEl = null,
      isGlissando = false,
    ) => {
      // Top of key (0.0) -> pianissimo (velocity 5)
      // Bottom edge of key (1.0) -> fortissimo (velocity 127)
      let relativeY = Math.max(
        0,
        Math.min(1.0, (clientY - rect.top) / rect.height),
      );
      // For white keys: black keys only cover the upper ~60% of the keybed.
      // If a user sweeps across the upper half of the keys, white keys would sit at 0.1-0.3
      // (extreme pianissimo) while black keys sit at 0.6-0.8 (mezzoforte/fortissimo).
      // Normalize white keys in the upper zone so horizontal sweeps stay balanced.
      if (keyEl && keyEl.classList.contains("white-key") && relativeY < 0.6) {
        relativeY = 0.4 + relativeY * 0.75;
      }
      if (this.touchFixedVelocity != null) {
        return this.touchFixedVelocity;
      }
      let raw = Math.round(5 + relativeY * 122); // 5 to 127 full dynamic span
      if (isGlissando) {
        // Fast horizontal glissando/sweeps floor at 75 (mezzoforte) so notes never
        // drop into muffled pianissimo layers during rapid runs.
        raw = Math.max(raw, 75);
      }
      return rustBridge.enabled ? raw : shapeVelocity(raw);
    };

    let isMouseDown = false;
    let lastTouchTime = 0; // Suppress synthetic mouse events after real touch

    track.addEventListener("mousedown", (e) => {
      // On touchscreen laptops, browsers fire BOTH touchstart AND synthesized mousedown
      // for the same finger tap. Suppress the mouse event to prevent double-trigger.
      if (performance.now() - lastTouchTime < 800) return;
      if (e.target?.closest?.("#xy-pad-mount, #side-wheels-bay")) return;
      if (this._isPointInsideControlBay(e.clientX, e.clientY)) return;
      e.preventDefault();
      const __latT0 = latencyMeter.inputArrived("touch", e.timeStamp);
      isMouseDown = true;
      const key = getKeyFromPoint(e.clientX, e.clientY);
      if (key) {
        const vel = calculateVelocity(e.clientY, key.rect, key.el, false);
        const snappedMidi = scaleLock.isLocked
          ? scaleLock.snapToScale(key.midi)
          : key.midi;
        if (snappedMidi === null) return;
        const notes = qwertyKeyboard.generateSmartVoicing(
          snappedMidi,
          qwertyKeyboard.chordMode,
        );
        this.activeMouseChord = notes;

        if (!arpeggiator.enabled) {
          qwertyKeyboard.prepareSmartSustainForNotes(
            notes.map((n) => clampMidiNote(n + (this.transposeSemitones || 0))),
            { isSmartChord: qwertyKeyboard.chordMode !== "off" },
          );
        }
        this._pendingStrikePoint = {
          midi: snappedMidi,
          clientX: e.clientX,
          clientY: e.clientY,
        };
        notes.forEach((n) => {
          this._dispatchNoteOn(n, vel, "mouse");
        });
        this._pendingStrikePoint = null;
        latencyMeter.dispatchDone("touch", __latT0);
      }
    });

    let lastGlissandoTime = 0;
    this._onWindow(window, "mousemove", (e) => {
      if (!isMouseDown) return;
      if (performance.now() - lastTouchTime < 800) return;
      const key = getKeyFromPoint(e.clientX, e.clientY);
      if (key) {
        const snappedMidi = scaleLock.isLocked
          ? scaleLock.snapToScale(key.midi)
          : key.midi;
        const primaryNote = this.activeMouseChord
          ? this.activeMouseChord[0]
          : null;
        if (snappedMidi !== null && snappedMidi !== primaryNote) {
          const now = performance.now();
          // High-speed sweep transition limiter (8ms = up to 125 keys/sec glissando response)
          // Instant touch-to-sound tracking matching touch glissando
          if (now - lastGlissandoTime < 8) return;
          lastGlissandoTime = now;

          // Horizontal Glissando / Legato Slide to adjacent note
          const vel = calculateVelocity(e.clientY, key.rect, key.el, true);
          const notes = qwertyKeyboard.generateSmartVoicing(
            snappedMidi,
            qwertyKeyboard.chordMode,
          );
          const prevMouseNotes = this.activeMouseChord;
          this.activeMouseChord = notes;

          // 1. Trigger new note(s) first for seamless legato continuity
          if (!arpeggiator.enabled) {
            qwertyKeyboard.prepareSmartSustainForNotes(
              notes.map((n) => clampMidiNote(n + (this.transposeSemitones || 0))),
              { isSmartChord: qwertyKeyboard.chordMode !== "off" },
            );
          }
          this._pendingStrikePoint = {
            midi: snappedMidi,
            clientX: e.clientX,
            clientY: e.clientY,
          };
          notes.forEach((n) => {
            this._dispatchNoteOn(n, vel, "mouse");
          });
          this._pendingStrikePoint = null;

          // 2. Release previous note(s) that are no longer active
          if (prevMouseNotes) {
            prevMouseNotes.forEach((n) => {
              if (!notes.includes(n)) {
                this._dispatchNoteOff(n, "mouse");
              }
            });
          }
        } else {
          // Vertical Key Slide Expression (Y-Axis Timbre Modulation & Filter Swell)
          const relativeY = Math.max(
            0,
            Math.min(1.0, (e.clientY - key.rect.top) / key.rect.height),
          );
          multiLayerEngine.setNoteExpression(key.midi, relativeY);
        }
      }
    });

    this._onWindow(window, "mouseup", () => {
      if (this.activeMouseChord) {
        this.activeMouseChord.forEach((n) => {
          this._dispatchNoteOff(n, "mouse");
        });
        this.activeMouseChord = null;
      }
      isMouseDown = false;
    });

    const clearAllActiveTouches = () => {
      if (this.activeTouches.size > 0) {
        this.activeTouches.forEach((prevTouch) => {
          if (prevTouch && prevTouch.chordNotes) {
            prevTouch.chordNotes.forEach((n) => {
              this._dispatchNoteOff(n, "touch");
            });
          }
        });
        this.activeTouches.clear();
      }
      if (this.activeMouseChord) {
        this.activeMouseChord.forEach((n) => {
          this._dispatchNoteOff(n, "mouse");
        });
        this.activeMouseChord = null;
      }
      isMouseDown = false;
    };

    this._onWindow(window, "blur", clearAllActiveTouches);
    this._onWindow(document, "visibilitychange", () => {
      if (document.hidden) clearAllActiveTouches();
    });

    // Clean Multi-Touch Engine for Mobile, Tablets & Android Touchscreens
    // Touches release immediately on touchend and touchcancel without artificial delay
    // to prevent keys sticking when multi-finger gestures (e.g. 3-finger chords/screenshot) occur.

    const triggerPointerDown = (id, clientX, clientY, timeStamp) => {
      if (this.activeTouches.has(id)) {
        // Release stale ghost entry if Android WebView reused a touch identifier
        triggerPointerRelease(id);
      }
      if (this._isPointInsideControlBay(clientX, clientY)) return;
      lastTouchTime = performance.now();
      const __latT0 = latencyMeter.inputArrived(
        "touch",
        timeStamp || performance.now(),
      );
      const key = getKeyFromPoint(clientX, clientY);
      if (key) {
        const snappedMidi = scaleLock.isLocked
          ? scaleLock.snapToScale(key.midi)
          : key.midi;
        if (snappedMidi === null) return;
        const vel = calculateVelocity(clientY, key.rect, key.el, false);
        const notes = qwertyKeyboard.generateSmartVoicing(
          snappedMidi,
          qwertyKeyboard.chordMode,
        );
        this.activeTouches.set(id, {
          midi: key.midi,
          snappedMidi,
          rect: key.rect,
          chordNotes: notes,
          anchorX: clientX,
          anchorY: clientY,
          lastX: clientX,
          lastY: clientY,
          lastMoveTime: lastTouchTime,
          lastGlissandoTime: lastTouchTime,
        });

        if (!arpeggiator.enabled) {
          qwertyKeyboard.prepareSmartSustainForNotes(
            notes.map((n) => clampMidiNote(n + (this.transposeSemitones || 0))),
            { isSmartChord: qwertyKeyboard.chordMode !== "off" },
          );
        }
        this._pendingStrikePoint = {
          midi: snappedMidi,
          clientX,
          clientY,
        };
        notes.forEach((n) => {
          this._dispatchNoteOn(n, vel, "touch");
        });
        this._pendingStrikePoint = null;
        latencyMeter.dispatchDone("touch", __latT0);
      }
    };

    const TOUCH_GLISSANDO_COOLDOWN_MS = 22;

    const triggerPointerMove = (id, clientX, clientY) => {
      const prevTouch = this.activeTouches.get(id);
      if (!prevTouch) return;
      if (this._isPointInsideControlBay(clientX, clientY)) return;

      const now = performance.now();
      const dtMove = now - (prevTouch.lastMoveTime ?? prevTouch.lastGlissandoTime ?? 0);
      const dxStep = Math.abs(clientX - (prevTouch.lastX ?? clientX));
      const keyW = prevTouch.rect?.width || 44;

      // Guard 1: Reject single-frame capacitive EMI / ground-loop teleport spikes
      if (dtMove < 35 && dxStep > Math.max(120, keyW * 2.5)) {
        return;
      }

      prevTouch.lastX = clientX;
      prevTouch.lastY = clientY;
      prevTouch.lastMoveTime = now;

      const key = getKeyFromPoint(clientX, clientY);

      if (key) {
        const snappedMidi = scaleLock.isLocked
          ? scaleLock.snapToScale(key.midi)
          : key.midi;
        if (snappedMidi === null) return;

        // Guard 2: Spatial Hysteresis to prevent EMI/border buzzing near key edges
        const isBlackKey =
          key.isBlack ?? (key.el && key.el.classList.contains("black-key"));
        const hMargin = isBlackKey ? 5.0 : 6.0;
        if (
          prevTouch &&
          prevTouch.rect &&
          snappedMidi !== prevTouch.snappedMidi &&
          clientX >= prevTouch.rect.left - hMargin &&
          clientX <= prevTouch.rect.right + hMargin &&
          clientY >= prevTouch.rect.top - 4 &&
          clientY <= prevTouch.rect.bottom + 4
        ) {
          return;
        }

        if (!prevTouch || snappedMidi !== prevTouch.snappedMidi) {
          // Guard 3: Multi-finger chord-hold stability (3+ fingers held on glass)
          // Require a deliberate horizontal move from anchor before sliding a chord finger
          if (this.activeTouches.size >= 3) {
            const dxAnchor = Math.abs(clientX - (prevTouch.anchorX ?? clientX));
            if (dxAnchor < Math.max(18, keyW * 0.45)) {
              return;
            }
          }

          // Guard 4: Per-finger glissando cooldown to block 60-120 Hz digitizer jitter
          if (now - (prevTouch.lastGlissandoTime ?? 0) < TOUCH_GLISSANDO_COOLDOWN_MS) {
            return;
          }

          // Glissando / slide to new key
          const vel = calculateVelocity(clientY, key.rect, key.el, true);
          const notes = qwertyKeyboard.generateSmartVoicing(
            snappedMidi,
            qwertyKeyboard.chordMode,
          );
          const prevChordNotes = prevTouch ? prevTouch.chordNotes : null;

          this.activeTouches.set(id, {
            midi: key.midi,
            snappedMidi,
            rect: key.rect,
            chordNotes: notes,
            anchorX: clientX,
            anchorY: clientY,
            lastX: clientX,
            lastY: clientY,
            lastMoveTime: now,
            lastGlissandoTime: now,
          });

          // 1. Trigger new note(s) first for seamless legato continuity
          if (!arpeggiator.enabled) {
            qwertyKeyboard.prepareSmartSustainForNotes(
              notes.map((n) => clampMidiNote(n + (this.transposeSemitones || 0))),
              { isSmartChord: qwertyKeyboard.chordMode !== "off" },
            );
          }
          this._pendingStrikePoint = {
            midi: snappedMidi,
            clientX,
            clientY,
          };
          notes.forEach((n) => {
            this._dispatchNoteOn(n, vel, "touch");
          });
          this._pendingStrikePoint = null;

          // 2. Release previous note(s) that are no longer active in this touch,
          // only if no OTHER active touch finger is still holding note n!
          if (prevChordNotes) {
            prevChordNotes.forEach((n) => {
              if (!notes.includes(n)) {
                let stillHeldByOther = false;
                for (const [
                  otherId,
                  otherTouch,
                ] of this.activeTouches.entries()) {
                  if (
                    otherId !== id &&
                    otherTouch.chordNotes &&
                    otherTouch.chordNotes.includes(n)
                  ) {
                    stillHeldByOther = true;
                    break;
                  }
                }
                if (!stillHeldByOther) {
                  this._dispatchNoteOff(n, "touch");
                }
              }
            });
          }
        } else {
          // Continuous Vertical Slide on held key (Expressive Aftertouch)
          const relativeY = Math.max(
            0,
            Math.min(1.0, (clientY - key.rect.top) / key.rect.height),
          );
          multiLayerEngine.setNoteExpression(key.midi, relativeY);
        }
      }
    };

    const triggerPointerRelease = (id) => {
      const prevTouch = this.activeTouches.get(id);
      if (!prevTouch || !prevTouch.chordNotes) {
        this.activeTouches.delete(id);
        return;
      }
      this.activeTouches.delete(id);
      prevTouch.chordNotes.forEach((n) => {
        let stillHeldByOther = false;
        for (const [, otherTouch] of this.activeTouches.entries()) {
          if (otherTouch.chordNotes && otherTouch.chordNotes.includes(n)) {
            stillHeldByOther = true;
            break;
          }
        }
        if (!stillHeldByOther) {
          this._dispatchNoteOff(n, "touch");
        }
      });
    };

    track.addEventListener(
      "touchstart",
      (e) => {
        if (
          e.target?.closest?.(
            "#xy-pad-mount, #side-wheels-bay, #piano-pan-rail, #key-width-popover",
          )
        ) {
          return;
        }
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        // Reconcile ghost touches dropped by Android/OS before handling new fingers
        if (e.touches && this.activeTouches.size > 0) {
          const liveIds = new Set();
          for (let j = 0; j < e.touches.length; j++) {
            liveIds.add(e.touches[j].identifier);
          }
          for (const [touchId] of this.activeTouches.entries()) {
            if (typeof touchId === "number" && !liveIds.has(touchId)) {
              triggerPointerRelease(touchId);
            }
          }
        }
        // Refresh cached key rects lazily once per new gesture (never during touchmove!)
        if (this.activeTouches.size === 0) markGeomDirty();
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          triggerPointerDown(t.identifier, t.clientX, t.clientY, e.timeStamp);
        }
      },
      { passive: false },
    );

    const handleTouchMove = (e) => {
      if (e._sgMoveHandled) return;
      e._sgMoveHandled = true;
      if (this.activeTouches.size === 0) return;
      // Only claim the gesture when a moving finger is actually playing a piano key.
      // Previously ANY finger move (e.g. dragging a slider with the other hand while a
      // key was held) was preventDefault()'d, which froze native range sliders/knobs.
      let movesPianoFinger = false;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (this.activeTouches.has(e.changedTouches[i].identifier)) {
          movesPianoFinger = true;
          break;
        }
      }
      if (movesPianoFinger && e.cancelable) e.preventDefault();

      // Reconcile numeric touch IDs no longer reported as active
      if (e.touches) {
        const liveIds = new Set();
        for (let j = 0; j < e.touches.length; j++) {
          liveIds.add(e.touches[j].identifier);
        }
        for (const [touchId] of this.activeTouches.entries()) {
          if (typeof touchId === "number" && !liveIds.has(touchId)) {
            triggerPointerRelease(touchId);
          }
        }
      }

      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (!this.activeTouches.has(t.identifier)) continue;
        triggerPointerMove(t.identifier, t.clientX, t.clientY);
      }
    };

    track.addEventListener("touchmove", handleTouchMove, { passive: false });
    this._onWindow(window, "touchmove", handleTouchMove, { passive: false });

    const handleTouchRelease = (e) => {
      // Ignore synthetic events generated by the native bridge for external UI elements
      if (e._isSoundGigSynth) return;

      const isPianoTouch =
        e.target &&
        (e.target.closest("#piano-keys-track") ||
          e.target.closest(".piano-key"));
      if (isPianoTouch && e.cancelable) {
        e.preventDefault();
      }

      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        triggerPointerRelease(t.identifier);
      }

      // Reconcile stuck touches if all fingers were lifted or system gesture cancelled touches
      if (e.touches) {
        if (e.touches.length === 0 && this.activeTouches.size > 0) {
          for (const [id] of this.activeTouches.entries()) {
            triggerPointerRelease(id);
          }
          this.activeTouches.clear();
        } else {
          const currentIds = new Set();
          for (let j = 0; j < e.touches.length; j++) {
            currentIds.add(e.touches[j].identifier);
          }
          for (const [touchId] of this.activeTouches.entries()) {
            if (typeof touchId === "number" && !currentIds.has(touchId)) {
              triggerPointerRelease(touchId);
            }
          }
        }
      }
    };

    track.addEventListener("touchend", handleTouchRelease, { passive: false });
    track.addEventListener("touchcancel", handleTouchRelease, {
      passive: false,
    });
    this._onWindow(window, "touchend", handleTouchRelease, { passive: false });
    this._onWindow(window, "touchcancel", handleTouchRelease, {
      passive: false,
    });

    // Keyboard accessibility (roving tabindex, ArrowLeft/ArrowRight, Home/End, Enter/Space, Escape)
    track.addEventListener("focusin", (e) => {
      const keyEl = e.target?.closest?.(".piano-key[data-midi]");
      if (!keyEl) return;
      const midi = parseInt(keyEl.dataset.midi, 10);
      if (!Number.isNaN(midi)) {
        this.setRovingFocus(midi, false);
      }
    });

    track.addEventListener("keydown", (e) => {
      const keyEl = e.target?.closest?.(".piano-key[data-midi]");
      if (!keyEl) return;

      const midi = parseInt(keyEl.dataset.midi, 10);
      if (Number.isNaN(midi)) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        this.setRovingFocus(Math.max(this.startMidi, midi - 1), true);
        return;
      }

      if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        this.setRovingFocus(Math.min(this.endMidi, midi + 1), true);
        return;
      }

      if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        const { first } = this.getVisibleKeyRange();
        this.setRovingFocus(first, true);
        return;
      }

      if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        const { last } = this.getVisibleKeyRange();
        this.setRovingFocus(last, true);
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        clearAllActiveTouches();
        multiLayerEngine.allNotesOff?.();
        synthEngine.panic?.();
        announceStatus("All notes released");
        return;
      }

      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;

      const snappedMidi = scaleLock.isLocked
        ? scaleLock.snapToScale(midi)
        : midi;
      if (snappedMidi === null) return;

      const touchKey = `kbd_${midi}`;
      if (this.activeTouches.has(touchKey)) return;

      const vel = clampMidiVelocity(qwertyKeyboard.velocity || 100);
      const notes = qwertyKeyboard.generateSmartVoicing(
        snappedMidi,
        qwertyKeyboard.chordMode,
      );
      this.activeTouches.set(touchKey, {
        midi,
        snappedMidi,
        rect: keyEl.getBoundingClientRect(),
        chordNotes: notes,
        lastGlissandoTime: performance.now(),
      });
      if (!arpeggiator.enabled) {
        qwertyKeyboard.prepareSmartSustainForNotes(
          notes.map((n) => clampMidiNote(n + (this.transposeSemitones || 0))),
          { isSmartChord: qwertyKeyboard.chordMode !== "off" },
        );
      }
      notes.forEach((n) => {
        this._dispatchNoteOn(n, vel, "keyboard");
      });
    });

    track.addEventListener("keyup", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const keyEl = e.target?.closest?.(".piano-key[data-midi]");
      if (!keyEl) return;
      e.preventDefault();
      e.stopPropagation();
      const midi = parseInt(keyEl.dataset.midi, 10);
      if (!Number.isNaN(midi)) {
        triggerPointerRelease(`kbd_${midi}`);
      }
    });

    track.addEventListener("focusout", (e) => {
      const keyEl = e.target?.closest?.(".piano-key[data-midi]");
      if (!keyEl) return;
      const midi = parseInt(keyEl.dataset.midi, 10);
      if (!Number.isNaN(midi)) {
        triggerPointerRelease(`kbd_${midi}`);
      }
    });
  }

  bindWheels() {
    const pitchTrack = document.getElementById("pitch-bend-track");
    const pitchThumb = document.getElementById("pitch-bend-thumb");
    const modTrack = document.getElementById("mod-wheel-track");
    const modThumb = document.getElementById("mod-wheel-thumb");

    const sidePitchTrack = document.getElementById("side-pitch-track");
    const sidePitchRoller = document.getElementById("side-pitch-roller");
    const sidePitchBadge = document.getElementById("side-pitch-badge");
    const sideModTrack = document.getElementById("side-mod-track");
    const sideModRoller = document.getElementById("side-mod-roller");
    const sideModBadge = document.getElementById("side-mod-badge");

    const updatePitch = (norm) => {
      const clamped = Math.max(0, Math.min(1, norm));
      const semitones = (0.5 - clamped) * 4;
      const pct = `${clamped * 100}%`;
      if (pitchThumb) pitchThumb.style.top = pct;
      if (sidePitchRoller) sidePitchRoller.style.top = pct;
      if (sidePitchBadge) {
        sidePitchBadge.textContent =
          (semitones > 0.05 ? "+" : "") + semitones.toFixed(1) + " ST";
      }
      multiLayerEngine.setPitchBend(semitones);
      synthEngine.setPitchBend(semitones);
    };

    const resetPitch = () => {
      if (pitchThumb) pitchThumb.style.top = "50%";
      if (sidePitchRoller) sidePitchRoller.style.top = "50%";
      if (sidePitchBadge) sidePitchBadge.textContent = "0.0 ST";
      multiLayerEngine.setPitchBend(0);
      synthEngine.setPitchBend(0);
    };

    const updateMod = (norm) => {
      const clamped = Math.max(0, Math.min(1, norm));
      const amount = 1.0 - clamped; // Top is 100%
      const pct = `${clamped * 100}%`;
      if (modThumb) modThumb.style.top = pct;
      if (sideModRoller) sideModRoller.style.top = pct;
      if (sideModBadge) {
        sideModBadge.textContent = `${Math.round(amount * 100)}%`;
      }
      multiLayerEngine.setModWheel(amount);
      synthEngine.setModWheel(amount);
    };

    this.syncPitchBend = (semitones) => {
      const clamped = Math.max(-2, Math.min(2, semitones));
      const norm = 0.5 - clamped / 4;
      const pct = `${norm * 100}%`;
      if (pitchThumb) pitchThumb.style.top = pct;
      if (sidePitchRoller) sidePitchRoller.style.top = pct;
      if (sidePitchBadge) {
        sidePitchBadge.textContent =
          (clamped > 0.05 ? "+" : "") + clamped.toFixed(1) + " ST";
      }
    };

    this.syncModWheel = (amount) => {
      const clamped = Math.max(0, Math.min(1, amount));
      const norm = 1.0 - clamped;
      const pct = `${norm * 100}%`;
      if (modThumb) modThumb.style.top = pct;
      if (sideModRoller) sideModRoller.style.top = pct;
      if (sideModBadge) {
        sideModBadge.textContent = `${Math.round(clamped * 100)}%`;
      }
    };

    // Bind Pitch Tracks (top mini-wheel & magnified side-wheel) with Pointer Events + Pointer Capture
    const bindPitchElement = (trackEl) => {
      if (!trackEl) return;
      let activePointerId = null;

      const setFromY = (clientY) => {
        const rect = trackEl.getBoundingClientRect();
        if (rect.height <= 0) return;
        const norm = (clientY - rect.top) / rect.height;
        updatePitch(norm);
      };

      trackEl.addEventListener("pointerdown", (e) => {
        if (e.cancelable) e.preventDefault();
        activePointerId = e.pointerId;
        try {
          trackEl.setPointerCapture(e.pointerId);
        } catch (_) {}
        setFromY(e.clientY);
      });

      trackEl.addEventListener("pointermove", (e) => {
        if (activePointerId !== null && e.pointerId === activePointerId) {
          if (e.cancelable) e.preventDefault();
          setFromY(e.clientY);
        }
      });

      const onPointerEnd = (e) => {
        if (
          activePointerId !== null &&
          (e.pointerId === activePointerId || e.pointerId === undefined)
        ) {
          activePointerId = null;
          try {
            trackEl.releasePointerCapture(e.pointerId);
          } catch (_) {}
          resetPitch();
        }
      };

      trackEl.addEventListener("pointerup", onPointerEnd);
      trackEl.addEventListener("pointercancel", onPointerEnd);
    };

    // Bind Mod Tracks (top mini-wheel & magnified side-wheel) with Pointer Events + Pointer Capture
    const bindModElement = (trackEl) => {
      if (!trackEl) return;
      let activePointerId = null;

      const setFromY = (clientY) => {
        const rect = trackEl.getBoundingClientRect();
        if (rect.height <= 0) return;
        const norm = (clientY - rect.top) / rect.height;
        updateMod(norm);
      };

      trackEl.addEventListener("pointerdown", (e) => {
        if (e.cancelable) e.preventDefault();
        activePointerId = e.pointerId;
        try {
          trackEl.setPointerCapture(e.pointerId);
        } catch (_) {}
        setFromY(e.clientY);
      });

      trackEl.addEventListener("pointermove", (e) => {
        if (activePointerId !== null && e.pointerId === activePointerId) {
          if (e.cancelable) e.preventDefault();
          setFromY(e.clientY);
        }
      });

      const onPointerEnd = (e) => {
        if (
          activePointerId !== null &&
          (e.pointerId === activePointerId || e.pointerId === undefined)
        ) {
          activePointerId = null;
          try {
            trackEl.releasePointerCapture(e.pointerId);
          } catch (_) {}
        }
      };

      trackEl.addEventListener("pointerup", onPointerEnd);
      trackEl.addEventListener("pointercancel", onPointerEnd);
    };

    bindPitchElement(pitchTrack);
    bindPitchElement(sidePitchTrack);
    bindModElement(modTrack);
    bindModElement(sideModTrack);
  }

  toggleSideWheels(forceState = null) {
    const bay = document.getElementById("side-wheels-bay");
    const wheelsBtn = document.getElementById("hud-wheels-btn");
    if (!bay) return;

    this.isSideWheelsVisible =
      forceState !== null ? forceState : !this.isSideWheelsVisible;
    bay.classList.toggle("is-open", this.isSideWheelsVisible);
    bay.style.display = this.isSideWheelsVisible ? "flex" : "none";
    wheelsBtn?.classList.toggle("active", this.isSideWheelsVisible);
    wheelsBtn?.setAttribute(
      "aria-pressed",
      this.isSideWheelsVisible ? "true" : "false",
    );
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(
        "midikey_side_wheels",
        this.isSideWheelsVisible ? "1" : "0",
      );
    }
    this._markGeomDirty?.();
    this._updatePanRailThumb?.();
    this._syncKbMoreIndicator();
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
  }

  _syncKbMoreIndicator() {
    const dot = document.getElementById("hud-kb-more-dot");
    if (!dot) return;
    const hasActive = Boolean(
      this.isXyVisible || this.isSideWheelsVisible || scaleLock.isLocked,
    );
    dot.classList.toggle("has-active", hasActive);
  }

  bindHudButtons() {
    const octDown = document.getElementById("oct-down-btn");
    const octUp = document.getElementById("oct-up-btn");
    const trDown = document.getElementById("tr-down-btn");
    const trUp = document.getElementById("tr-up-btn");
    const trDisplay = document.getElementById("tr-display-btn");
    const sustainBtn = document.getElementById("sustain-latch-btn");
    const panicBtn = document.getElementById("master-panic-btn");
    const qwertyToggle = document.getElementById("show-qwerty-labels");
    const chordBtn = document.getElementById("hud-chord-btn");
    const layoutBtn = document.getElementById("hud-layout-btn");
    const xyBtn = document.getElementById("hud-xy-btn");
    const wheelsBtn = document.getElementById("hud-wheels-btn");
    const scaleRoot = document.getElementById("hud-scale-root");
    const scaleType = document.getElementById("hud-scale-type");
    const kbMoreBtn = document.getElementById("hud-kb-more-btn");

    kbMoreBtn?.addEventListener("click", () => {
      this.kbHudCompact = !this.kbHudCompact;
      try {
        localStorage.setItem(
          "soundgig_kb_hud_compact",
          this.kbHudCompact ? "1" : "0",
        );
      } catch {}
      const bar = this.container?.querySelector(".keyboard-controls-bar");
      bar?.classList.toggle("is-compact", this.kbHudCompact);
      kbMoreBtn.classList.toggle("active", !this.kbHudCompact);
      kbMoreBtn.setAttribute("aria-pressed", String(!this.kbHudCompact));
      kbMoreBtn.setAttribute(
        "aria-label",
        this.kbHudCompact
          ? "Show extra keyboard controls"
          : "Hide extra keyboard controls",
      );
      kbMoreBtn.title = this.kbHudCompact
        ? "Show extra keyboard controls (X/Y, Wheels, Scale, Velocity, Key Size)"
        : "Hide extra keyboard controls";
      const ico = document.getElementById("hud-kb-more-icon");
      if (ico) ico.innerHTML = sgIcon(this.kbHudCompact ? "sliders" : "chevronLeft", 12);
    });
    this._syncKbMoreIndicator();

    xyBtn?.addEventListener("click", () => {
      this.toggleXyPad();
    });

    wheelsBtn?.addEventListener("click", () => {
      this.toggleSideWheels();
    });

    scaleRoot?.addEventListener("change", (e) => {
      scaleLock.setRootNote(parseInt(e.target.value));
    });

    scaleType?.addEventListener("change", (e) => {
      scaleLock.setScale(e.target.value);
    });

    octDown?.addEventListener("click", () => {
      qwertyKeyboard.shiftOctave(-1);
      this.scrollToMidi((qwertyKeyboard.baseOctave + 1) * 12 + 4, true);
    });

    trDown?.addEventListener("click", () => {
      this.setTranspose((this.transposeSemitones || 0) - 1);
    });

    trUp?.addEventListener("click", () => {
      this.setTranspose((this.transposeSemitones || 0) + 1);
    });

    trDisplay?.addEventListener("click", () => {
      this.setTranspose(0);
    });

    octUp?.addEventListener("click", () => {
      qwertyKeyboard.shiftOctave(1);
      this.scrollToMidi((qwertyKeyboard.baseOctave + 1) * 12 + 4, true);
    });

    chordBtn?.addEventListener("click", () => {
      qwertyKeyboard.cycleChordMode();
      this.updateHudState();
    });

    layoutBtn?.addEventListener("click", () => {
      qwertyKeyboard.cycleLayoutMode();
      this.updateHudState();
      this.updateQwertyLabels();
    });

    sustainBtn?.addEventListener("click", () => {
      qwertyKeyboard.toggleSustainLatch();
      this.updateHudState();
    });

    const triggerPanic = (e) => {
      if (e && e.cancelable) e.preventDefault();
      if (e) e.stopPropagation();

      arpeggiator.stop();
      multiLayerEngine.setSustainPedal(false);
      multiLayerEngine.panic();
      synthEngine.panic();

      // Reset keyboard touch & mouse memory
      this.activeTouches.clear();
      this.activeMouseChord = null;
      this.clearAllKeyVisuals();

      // Reset on-screen sustain button visual and latch state
      qwertyKeyboard.smartSustain.reset();
      qwertyKeyboard.sustainLatched = false;
      this.updateHudState();
      const panicBtn = document.getElementById("master-panic-btn");
      if (panicBtn) {
        panicBtn.classList.add("panic-confirmed");
        panicBtn.textContent = "CLEARED";
        setTimeout(() => {
          panicBtn.classList.remove("panic-confirmed");
          panicBtn.textContent = "PANIC";
        }, 650);
      }
    };

    panicBtn?.addEventListener("click", triggerPanic);
    panicBtn?.addEventListener("touchstart", triggerPanic, { passive: false });

    window.addEventListener("soundgig:panic", () => {
      this.activeTouches.clear();
      this.activeMouseChord = null;
      this.clearAllKeyVisuals();
      qwertyKeyboard.smartSustain.reset();
      qwertyKeyboard.sustainLatched = false;
      this.updateHudState();
    });

    qwertyToggle?.addEventListener("change", () => {
      this.updateQwertyLabels();
    });

    // Accent mini buttons (PP, MP, MF, FF, SFZ) & Tablet/Mobile Dropdown
    const accentBtns = this.container.querySelectorAll(
      ".accent-mini-btn[data-vel]",
    );
    const velSelect = document.getElementById("hud-velocity-select");

    velSelect?.addEventListener("change", (e) => {
      if (e.target.value === "dynamic") {
        this.touchFixedVelocity = null;
        accentBtns.forEach((b) => b.classList.remove("active"));
        return;
      }
      const vel = parseInt(e.target.value);
      this.touchFixedVelocity = vel;
      qwertyKeyboard.setVelocity(vel);
      accentBtns.forEach((b) => {
        b.classList.toggle(
          "active",
          parseInt(b.getAttribute("data-vel")) === vel,
        );
      });
      if (typeof this.updateHudReadouts === "function") {
        this.updateHudReadouts();
      }
    });

    accentBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        accentBtns.forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const vel = parseInt(btn.getAttribute("data-vel"));
        this.touchFixedVelocity = vel;
        qwertyKeyboard.setVelocity(vel);
        if (velSelect) {
          velSelect.value = vel.toString();
        }
      });
    });

    // Velocity curve buttons (LIN / PUNCH / SOFT) — keybed response shaping
    this.initCurveButtons();

    // Key Width Popover Slider & Quick Presets
    const keyWidthBtn = document.getElementById("hud-key-width-btn");
    const keyWidthPopover = document.getElementById("key-width-popover");
    const keyWidthSlider = document.getElementById("hud-key-width-slider");
    const presetBtns = keyWidthPopover?.querySelectorAll(".key-width-preset-btn");

    keyWidthBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleKeyWidthPopover();
    });

    keyWidthSlider?.addEventListener("input", (e) => {
      const target = /** @type {HTMLInputElement} */ (e.target);
      const px = Number.parseInt(target.value, 10);
      this.applyKeyWidth(px, { preserveCenter: true, save: true });
    });

    presetBtns?.forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-preset");
        if (mode) {
          this.setZoomMode(mode, true);
        }
      });
    });

    this._onWindow(document, "pointerdown", (e) => {
      if (!this.isKeyWidthPopoverOpen) return;
      const t = /** @type {HTMLElement | null} */ (e.target);
      if (t?.closest?.("#key-width-popover, #hud-key-width-btn")) return;
      this.toggleKeyWidthPopover(false);
    });

    this._onWindow(window, "keydown", (e) => {
      if (e.key === "Escape" && this.isKeyWidthPopoverOpen) {
        this.toggleKeyWidthPopover(false);
        keyWidthBtn?.focus?.();
      }
    });

    // C3-C5 2.5 Octaves Quick Jump & Frame button
    const c3c5Btn = document.getElementById("hud-c3-c5-btn");
    c3c5Btn?.addEventListener("click", () => {
      this.setZoomMode("touch", false);
      this.frameC3C5(true);
    });

    // Mobile / Tablet Fullscreen Stage Keys Mode Toggle
    const stageToggleBtn = document.getElementById("btn-mobile-stage-toggle");
    stageToggleBtn?.addEventListener("click", () => {
      const isStage = document.body.classList.toggle("mobile-stage-keys");
      stageToggleBtn.classList.toggle("active", isStage);
      stageToggleBtn.setAttribute("aria-pressed", isStage ? "true" : "false");
      const label = stageToggleBtn.querySelector(".stage-mode-label");
      if (label) {
        label.textContent = isStage ? "RESTORE" : "PHONE KEYS";
      }
      this._markGeomDirty?.();
      setTimeout(() => {
        this._markGeomDirty?.();
        if (this.currentZoomMode === "touch") {
          this.frameC3C5(false);
        } else {
          this.centerOnMiddleC(false);
        }
      }, 50);
    });

    // Collapse / Expand Piano Keyboard (Expands effects, synth parameters & sound banks to full screen)
    const collapseBtn = document.getElementById("btn-collapse-piano");
    const toggleCollapse = (forceState = null) => {
      const appRoot = document.getElementById("app-root");
      const isCurrentlyCollapsed =
        appRoot?.classList.contains("piano-collapsed");
      const nextCollapsed =
        forceState !== null ? forceState : !isCurrentlyCollapsed;

      appRoot?.classList.toggle("piano-collapsed", nextCollapsed);
      document.body.classList.toggle("piano-collapsed", nextCollapsed);
      this.clearAllRipples();

      if (collapseBtn) {
        collapseBtn.classList.toggle("active", nextCollapsed);
        collapseBtn.setAttribute("aria-pressed", nextCollapsed ? "true" : "false");
        const icon = collapseBtn.querySelector(".collapse-icon");
        const text = collapseBtn.querySelector(".collapse-text");
        if (icon) icon.textContent = nextCollapsed ? "▲" : "▼";
        if (text) text.textContent = nextCollapsed ? "SHOW KEYS" : "HIDE KEYS";
      }

      // Sync top HUD keys button
      const topKeysBtn = document.getElementById("btn-hud-toggle-keys");
      if (topKeysBtn) {
        topKeysBtn.classList.toggle("active", !nextCollapsed);
        topKeysBtn.setAttribute("aria-pressed", !nextCollapsed ? "true" : "false");
      }
      announceStatus(
        nextCollapsed ? "Piano keyboard hidden" : "Piano keyboard shown",
      );
    };

    collapseBtn?.addEventListener("click", () => toggleCollapse());

    // Listen for custom toggle events (from top HUD, hotkey, or outside)
    this._onWindow(window, "soundgig-toggle-piano-collapse", (e) => {
      toggleCollapse(e.detail?.collapsed ?? null);
    });

    // Ctrl+F4 toggles piano collapse (plain F1-F8 are rig-slot recalls)
    this._onWindow(window, "keydown", (e) => {
      if (e.key === "F4" && e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        toggleCollapse();
      }
    });
  }

  scrollToMidi(midiNote, smooth = true) {
    const el = this.keyElements.get(midiNote);
    const container = document.getElementById("piano-roll-container");
    if (!el || !container) return;

    const elLeft = el.offsetLeft;
    const elWidth = el.offsetWidth;
    const containerWidth = container.clientWidth;
    const currentScroll = container.scrollLeft;

    if (
      elLeft < currentScroll + 40 ||
      elLeft + elWidth > currentScroll + containerWidth - 40
    ) {
      const targetScroll = Math.max(
        0,
        elLeft - containerWidth / 2 + elWidth / 2,
      );
      container.scrollTo({
        left: targetScroll,
        behavior: smooth ? "smooth" : "auto",
      });
    }
  }

  setZoomMode(mode, smooth = true) {
    this.currentZoomMode = mode;
    try {
      localStorage.setItem("midikey_zoom_mode", mode);
    } catch (e) {}

    const rollContainer = document.getElementById("piano-roll-container");
    let targetPx = KEY_WIDTH_PRESETS[mode] || 32;
    if (mode === "full" && rollContainer && rollContainer.clientWidth > 0) {
      // Fit 52 white keys across the available keybed width without overflow
      targetPx = Math.max(
        18,
        Math.min(
          KEY_WIDTH_MAX,
          Math.floor((rollContainer.clientWidth - 20) / 52),
        ),
      );
    }

    if (rollContainer) {
      rollContainer.classList.remove(
        "zoom-touch",
        "zoom-wide",
        "zoom-compact",
        "zoom-full",
      );
      rollContainer.classList.add(`zoom-${mode}`);
    }

    this.applyKeyWidth(targetPx, {
      preserveCenter: false,
      save: true,
      presetMode: mode,
    });

    if (rollContainer) {
      if (mode === "full") {
        rollContainer.scrollTo({
          left: 0,
          behavior: smooth ? "smooth" : "auto",
        });
      } else if (mode === "touch") {
        this.frameC3C5(smooth);
      } else {
        this.centerOnMiddleC(smooth);
      }
      this._updatePanRailThumb?.();
    }
  }

  applyKeyWidth(
    px,
    { preserveCenter = true, save = true, presetMode = null } = {},
  ) {
    const minW = presetMode === "full" ? 18 : KEY_WIDTH_MIN;
    const clamped = Math.max(
      minW,
      Math.min(KEY_WIDTH_MAX, Math.round(Number(px) || 32)),
    );
    // Keep blackW even so negative half-margins stay exact integers with zero cumulative drift across 88 keys.
    // Slightly slimmer black-key ratio at narrow widths keeps white keys cleanly separated and readable.
    const ratio = clamped <= 28 ? 0.52 : 0.58;
    const rawBlackW = Math.max(8, Math.round(clamped * ratio));
    const blackW = rawBlackW % 2 === 0 ? rawBlackW : Math.max(8, rawBlackW - 1);
    const blackMargin = -(blackW / 2);

    this.keyWhiteWidth = clamped;

    const roll = document.getElementById("piano-roll-container");
    let centerRatio = null;
    if (
      preserveCenter &&
      roll &&
      roll.clientWidth > 0 &&
      roll.scrollWidth > roll.clientWidth
    ) {
      centerRatio = (roll.scrollLeft + roll.clientWidth / 2) / roll.scrollWidth;
    }

    if (roll) {
      roll.classList.add("has-custom-key-width");
      roll.classList.toggle("is-narrow-keys", clamped <= 30);
      roll.style.setProperty("--key-white-width", `${clamped}px`);
      roll.style.setProperty("--key-black-width", `${blackW}px`);
      roll.style.setProperty("--key-black-margin", `${blackMargin}px`);

      if (centerRatio !== null && roll.scrollWidth > roll.clientWidth) {
        const prevBehavior = roll.style.scrollBehavior;
        roll.style.scrollBehavior = "auto";
        const maxScroll = Math.max(0, roll.scrollWidth - roll.clientWidth);
        roll.scrollLeft = Math.max(
          0,
          Math.min(maxScroll, centerRatio * roll.scrollWidth - roll.clientWidth / 2),
        );
        roll.style.scrollBehavior = prevBehavior;
      }
    }

    const badge = document.getElementById("hud-key-width-badge");
    if (badge) badge.textContent = `${clamped}px`;

    const readout = document.getElementById("key-width-popover-readout");
    if (readout) readout.textContent = `${clamped}px`;

    const slider = /** @type {HTMLInputElement | null} */ (
      document.getElementById("hud-key-width-slider")
    );
    if (slider) {
      slider.value = String(Math.max(KEY_WIDTH_MIN, clamped));
    }

    const popover = document.getElementById("key-width-popover");
    popover?.querySelectorAll(".key-width-preset-btn").forEach((btn) => {
      const m = btn.getAttribute("data-preset");
      const matchesPreset =
        presetMode != null
          ? m === presetMode
          : KEY_WIDTH_PRESETS[m] === clamped;
      btn.classList.toggle("active", matchesPreset);
    });

    if (save && typeof localStorage !== "undefined") {
      try {
        localStorage.setItem("soundgig_key_white_width", String(clamped));
      } catch (_e) {}
    }

    this._markGeomDirty?.();
    this._updatePanRailThumb?.();
  }

  toggleKeyWidthPopover(forceState = null) {
    const popover = document.getElementById("key-width-popover");
    const trigger = document.getElementById("hud-key-width-btn");
    if (!popover || !trigger) return;

    const next =
      forceState !== null ? Boolean(forceState) : !this.isKeyWidthPopoverOpen;
    this.isKeyWidthPopoverOpen = next;
    popover.hidden = !next;
    popover.classList.toggle("is-open", next);
    trigger.classList.toggle("active", next);
    trigger.setAttribute("aria-expanded", next ? "true" : "false");

    if (next) {
      const tr = trigger.getBoundingClientRect();
      const popWidth = 236;
      const popHeight = popover.offsetHeight || 112;
      const left = Math.max(
        8,
        Math.min(
          window.innerWidth - popWidth - 8,
          tr.left + tr.width / 2 - popWidth / 2,
        ),
      );
      const top =
        tr.top - popHeight - 8 >= 8 ? tr.top - popHeight - 8 : tr.bottom + 8;
      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(top)}px`;
    }
  }

  _updatePanRailThumb() {
    const rail = document.getElementById("piano-pan-rail");
    const thumb = document.getElementById("piano-pan-thumb");
    const roll = document.getElementById("piano-roll-container");
    if (!rail || !thumb || !roll) return;

    const clientW = roll.clientWidth || 0;
    const scrollW = roll.scrollWidth || 0;
    const maxScroll = Math.max(0, scrollW - clientW);

    if (clientW <= 0 || scrollW <= 0 || maxScroll <= 1) {
      thumb.style.left = "0%";
      thumb.style.width = "100%";
      rail.classList.add("is-full-fit");
      rail.setAttribute("aria-valuenow", "0");
      return;
    }

    rail.classList.remove("is-full-fit");
    const widthPct = Math.max(12, Math.min(100, (clientW / scrollW) * 100));
    const scrollFrac = Math.max(0, Math.min(1, roll.scrollLeft / maxScroll));
    const leftPct = scrollFrac * (100 - widthPct);

    thumb.style.width = `${widthPct.toFixed(2)}%`;
    thumb.style.left = `${leftPct.toFixed(2)}%`;
    rail.setAttribute("aria-valuenow", String(Math.round(scrollFrac * 100)));
  }

  bindPanRail() {
    if (!isTouchGestureEnabled("keybedPan")) return;
    const rail = document.getElementById("piano-pan-rail");
    const thumb = document.getElementById("piano-pan-thumb");
    const roll = document.getElementById("piano-roll-container");
    if (!rail || !thumb || !roll) return;

    let dragging = false;
    let panTouchId = null;
    let dragMode = "thumb";
    let startClientX = 0;
    let startScrollLeft = 0;
    let prevScrollBehavior = "";

    const getScrollParams = () => {
      const maxScroll = Math.max(0, roll.scrollWidth - roll.clientWidth);
      const railRect = rail.getBoundingClientRect();
      const thumbWidth = Math.max(
        18,
        thumb.getBoundingClientRect().width ||
          (roll.scrollWidth > 0
            ? (roll.clientWidth / roll.scrollWidth) * railRect.width
            : railRect.width),
      );
      const usableWidth = Math.max(1, railRect.width - thumbWidth);
      return { maxScroll, railRect, thumbWidth, usableWidth };
    };

    const setScrollDirect = (targetLeft) => {
      const maxScroll = Math.max(0, roll.scrollWidth - roll.clientWidth);
      roll.scrollLeft = Math.max(0, Math.min(maxScroll, targetLeft));
      this._markGeomDirty?.();
      this._updatePanRailThumb();
    };

    const beginDrag = (clientX, targetEl, touchId = null) => {
      const { maxScroll, railRect, thumbWidth, usableWidth } = getScrollParams();
      if (maxScroll <= 1 || railRect.width <= 0) return;

      dragging = true;
      panTouchId = touchId;
      prevScrollBehavior = roll.style.scrollBehavior;
      roll.style.scrollBehavior = "auto";
      rail.classList.add("is-dragging");

      if (targetEl === thumb || targetEl?.closest?.("#piano-pan-thumb")) {
        dragMode = "thumb";
        startClientX = clientX;
        startScrollLeft = roll.scrollLeft;
      } else {
        dragMode = "track";
        const ratio = Math.max(
          0,
          Math.min(1, (clientX - railRect.left - thumbWidth / 2) / usableWidth),
        );
        startClientX = clientX;
        startScrollLeft = ratio * maxScroll;
        setScrollDirect(startScrollLeft);
      }
    };

    const moveDrag = (clientX) => {
      if (!dragging) return;
      const { maxScroll, usableWidth } = getScrollParams();
      if (maxScroll <= 1) return;
      const deltaX = clientX - startClientX;
      const deltaScroll = (deltaX / usableWidth) * maxScroll;
      if (dragMode === "thumb" || dragMode === "track") {
        setScrollDirect(startScrollLeft + deltaScroll);
      }
    };

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      panTouchId = null;
      roll.style.scrollBehavior = prevScrollBehavior;
      rail.classList.remove("is-dragging");
      this._markGeomDirty?.();
      this._updatePanRailThumb();
    };

    rail.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      beginDrag(e.clientX, /** @type {HTMLElement} */ (e.target), null);
    });

    this._onWindow(window, "mousemove", (e) => {
      if (!dragging || panTouchId !== null) return;
      moveDrag(e.clientX);
    });

    this._onWindow(window, "mouseup", () => {
      if (!dragging || panTouchId !== null) return;
      endDrag();
    });

    rail.addEventListener(
      "touchstart",
      (e) => {
        if (e.cancelable) e.preventDefault();
        e.stopPropagation();
        if (panTouchId !== null) return;
        const t = e.changedTouches[0];
        if (!t) return;
        beginDrag(t.clientX, /** @type {HTMLElement} */ (e.target), t.identifier);
      },
      { passive: false },
    );

    const handlePanTouchMove = (e) => {
      if (!dragging || panTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === panTouchId) {
          if (e.cancelable) e.preventDefault();
          moveDrag(t.clientX);
          break;
        }
      }
    };

    const handlePanTouchEnd = (e) => {
      if (!dragging || panTouchId === null) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === panTouchId) {
          endDrag();
          break;
        }
      }
    };

    this._onWindow(window, "touchmove", handlePanTouchMove, { passive: false });
    this._onWindow(window, "touchend", handlePanTouchEnd, { passive: false });
    this._onWindow(window, "touchcancel", handlePanTouchEnd, { passive: false });

    rail.addEventListener("keydown", (e) => {
      const step = Math.max(40, Math.round((roll.clientWidth || 300) * 0.25));
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setScrollDirect(roll.scrollLeft + step);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setScrollDirect(roll.scrollLeft - step);
      }
    });
  }

  frameC3C5(smooth = false) {
    const c3El = this.keyElements.get(48); // C3 = MIDI 48
    const c5El = this.keyElements.get(72); // C5 = MIDI 72
    const container = document.getElementById("piano-roll-container");
    if (!c3El || !c5El || !container) {
      this.centerOnMiddleC(smooth);
      return;
    }
    const rangeStart = c3El.offsetLeft;
    const rangeEnd = c5El.offsetLeft + c5El.offsetWidth;
    const rangeCenter = (rangeStart + rangeEnd) / 2;
    const targetScroll = Math.max(0, rangeCenter - container.clientWidth / 2);
    container.scrollTo({
      left: targetScroll,
      behavior: smooth ? "smooth" : "auto",
    });
  }

  centerOnMiddleC(smooth = false) {
    const el = this.keyElements.get(60); // Middle C = 60
    const container = document.getElementById("piano-roll-container");
    if (!el || !container) return;
    const targetScroll = Math.max(
      0,
      el.offsetLeft - container.clientWidth / 2 + el.offsetWidth / 2,
    );
    container.scrollTo({
      left: targetScroll,
      behavior: smooth ? "smooth" : "auto",
    });
  }

  updateQwertyLabels() {
    const show =
      document.getElementById("show-qwerty-labels")?.checked ?? false;
    const keyMap = qwertyKeyboard.activeKeyMap;
    const midiToKey = new Map();

    for (const mapping of Object.values(keyMap)) {
      const m =
        (qwertyKeyboard.baseOctave + 1 + mapping.octOffset) * 12 +
        mapping.noteOffset;
      midiToKey.set(m, mapping.label);
    }

    for (let m = this.startMidi; m <= this.endMidi; m++) {
      const labelEl = this.labelElements?.get(m);
      if (labelEl) {
        if (show && midiToKey.has(m)) {
          const text = midiToKey.get(m);
          if (labelEl.innerText !== text) labelEl.innerText = text;
          if (labelEl.style.display !== "block")
            labelEl.style.display = "block";
        } else {
          if (labelEl.innerText !== "") labelEl.innerText = "";
          if (labelEl.style.display !== "none") labelEl.style.display = "none";
        }
      }
    }
  }

  clearAllRipples() {
    if (!this._ripplePool) return;
    for (let i = 0; i < this._ripplePool.length; i++) {
      this._ripplePool[i].classList.remove("drop-a", "drop-b");
    }
  }

  clearAllKeyVisuals() {
    this.keyStates.fill(0);
    this.clearAllRipples();
    for (const el of this.keyElements.values()) {
      el.classList.remove("active");
      el.setAttribute("aria-pressed", "false");
    }
    this._updateChordTrace();
  }

  _spawnKeyWaterDrop(midiNote, el) {
    if (
      document.hidden ||
      document.body?.classList?.contains("piano-collapsed") ||
      document.documentElement?.classList?.contains("sg-key-ripple-off")
    ) {
      return;
    }
    if (!this._ripplePool || this._ripplePool.length === 0 || !el) return;
    const isBlack = el.classList.contains("black-key");
    const geom = this._keyGeomByMidi?.get(midiNote);
    let x;
    let y;
    if (
      this._pendingStrikePoint &&
      this._pendingStrikePoint.midi === midiNote &&
      geom
    ) {
      x = geom.localLeft + (this._pendingStrikePoint.clientX - geom.rect.left);
      y = geom.localTop + (this._pendingStrikePoint.clientY - geom.rect.top);
    } else if (geom) {
      x = geom.localLeft + geom.rect.width * 0.5;
      y = geom.localTop + geom.rect.height * (isBlack ? 0.62 : 0.72);
    } else {
      x = (el.offsetLeft || 0) + (el.offsetWidth || 32) * 0.5;
      y =
        (el.offsetTop || 0) +
        (el.offsetHeight || 120) * (isBlack ? 0.62 : 0.72);
    }
    const drop = this._ripplePool[this._rippleIdx];
    this._rippleIdx = (this._rippleIdx + 1) % this._ripplePool.length;
    if (!drop) return;
    const useAlt = drop.dataset?.alt === "1";
    if (drop.dataset) drop.dataset.alt = useAlt ? "0" : "1";
    drop.style.left = `${Math.round(x)}px`;
    drop.style.top = `${Math.round(y)}px`;
    drop.classList.toggle("is-black", isBlack);
    drop.classList.remove("drop-a", "drop-b");
    drop.classList.add(useAlt ? "drop-b" : "drop-a");
  }

  setKeyVisualState(midiNote, isPressed, velocity = 95) {
    if (midiNote < this.startMidi || midiNote > this.endMidi) return;
    const isNowPressed = !!isPressed;
    const wasPressed = this.keyStates[midiNote] > 0;
    if (wasPressed === isNowPressed) return; // Drop redundant DOM updates to eliminate lag

    this.keyStates[midiNote] = isNowPressed ? velocity || 95 : 0;
    const el = this.keyElements.get(midiNote);
    if (!el) return;

    if (isNowPressed) {
      el.classList.add("active");
      el.setAttribute("aria-pressed", "true");
      this._spawnKeyWaterDrop(midiNote, el);
    } else {
      el.classList.remove("active");
      el.setAttribute("aria-pressed", "false");
    }
    this._updateChordTrace();

    // Update live chord auto-detector readout
    const chordLiveEl = document.getElementById("hud-chord-live");
    if (chordLiveEl) {
      const held = [];
      for (let m = this.startMidi; m <= this.endMidi; m++) {
        if (this.keyStates[m] > 0) held.push(m);
      }

      const detected = identifyChord(held);
      const label = detected.name || "NO CHORD";
      setTextIfChanged(chordLiveEl, this._hudState, "chordLive", label);
      chordLiveEl.classList.toggle("has-chord", Boolean(detected.name));
    }

  }

  _updateChordTrace() {
    const roll = document.getElementById("piano-roll-container");
    if (!roll) return;
    if (document.documentElement?.classList.contains("sg-keyboard-chord-trace-off")) {
      roll.querySelector(".vk-chord-trace")?.remove();
      return;
    }
    let svg = roll.querySelector(".vk-chord-trace");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "vk-chord-trace");
      svg.setAttribute("aria-hidden", "true");
      roll.appendChild(svg);
    }
    const held = [];
    for (let m = this.startMidi; m <= this.endMidi; m++) {
      if (this.keyStates[m] > 0) held.push(m);
    }
    if (held.length < 2) {
      svg.replaceChildren();
      return;
    }
    const rect = roll.getBoundingClientRect();
    const contentWidth = Math.max(roll.scrollWidth, roll.clientWidth, rect.width);
    const contentHeight = Math.max(roll.scrollHeight, roll.clientHeight, rect.height);
    svg.setAttribute("viewBox", `0 0 ${contentWidth} ${contentHeight}`);
    svg.style.width = `${contentWidth}px`;
    svg.style.height = `${contentHeight}px`;
    svg.style.left = "0px";
    svg.style.top = "0px";
    const points = held.map((m) => {
      const el = this.keyElements.get(m);
      const r = el?.getBoundingClientRect();
      if (!r) return "";
      const { x, y } = getChordTracePoint(
        r,
        rect,
        roll.scrollLeft,
        roll.scrollTop,
      );
      return `${x},${y}`;
    }).filter(Boolean);
    if (points.length < 2) {
      svg.replaceChildren();
      return;
    }
    const makeLine = (className) => {
      const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      line.setAttribute("points", points.join(" "));
      line.setAttribute("class", className);
      return line;
    };
    const shadow = makeLine("vk-chord-trace-shadow");
    const highlight = makeLine("vk-chord-trace-highlight");
    const accent = makeLine("vk-chord-trace-line");
    svg.replaceChildren(shadow, highlight, accent);
  }

  updateHudState() {
    const octDisplay = document.getElementById("oct-display");
    setTextIfChanged(
      octDisplay,
      this._hudState,
      "octDisplay",
      `C${qwertyKeyboard.baseOctave}`,
    );

    const velReadout = document.getElementById("hud-velocity-readout");
    setTextIfChanged(
      velReadout,
      this._hudState,
      "velReadout",
      `VEL: ${qwertyKeyboard.velocity}`,
    );

    const chordBtn = document.getElementById("hud-chord-btn");
    if (chordBtn) {
      const chordActive = qwertyKeyboard.chordMode !== "off";
      setTextIfChanged(
        chordBtn,
        this._hudState,
        "chordLabel",
        `CHORD: ${qwertyKeyboard.chordMode.toUpperCase()}`,
      );
      toggleClassIfChanged(
        chordBtn,
        this._hudState,
        "chordActive",
        "active",
        chordActive,
      );
      chordBtn.setAttribute("aria-pressed", chordActive ? "true" : "false");
    }

    const velSelect = document.getElementById("hud-velocity-select");
    if (velSelect) {
      const v = qwertyKeyboard.velocity;
      let closest = "95";
      if (v <= 45) closest = "35";
      else if (v <= 75) closest = "60";
      else if (v <= 105) closest = "95";
      else if (v <= 124) closest = "120";
      else closest = "127";
      velSelect.value = this.touchFixedVelocity == null ? "dynamic" : closest;
    }

    const accentBadge = document.getElementById("hud-accent-badge");
    if (accentBadge) {
      const v = qwertyKeyboard.velocity;
      let tag = "MF";
      if (v <= 40) tag = "PP";
      else if (v <= 70) tag = "MP";
      else if (v <= 100) tag = "MF";
      else if (v <= 120) tag = "FF";
      else tag = "SFZ";
      setTextIfChanged(accentBadge, this._hudState, "accentBadge", tag);
    }

    const sustainBtn = document.getElementById("sustain-latch-btn");
    if (sustainBtn) {
      const mode = qwertyKeyboard.sustainMode;
      const isDown =
        qwertyKeyboard.sustainPedal || qwertyKeyboard.sustainLatched;
      toggleClassIfChanged(
        sustainBtn,
        this._hudState,
        "sustainDown",
        "active",
        isDown,
      );
      toggleClassIfChanged(
        sustainBtn,
        this._hudState,
        "sustainModeAuto",
        "mode-auto",
        mode === "auto",
      );
      toggleClassIfChanged(
        sustainBtn,
        this._hudState,
        "sustainModeHold",
        "mode-hold",
        mode === "hold",
      );
      const labelText =
        mode === "auto"
          ? "AUTO SUS"
          : mode === "hold"
            ? "HOLD SUS"
            : isDown
              ? "PEDAL ON"
              : "SUSTAIN";
      const labelEl = sustainBtn.querySelector(".sustain-btn-label");
      if (labelEl) {
        setTextIfChanged(labelEl, this._hudState, "sustainLabel", labelText);
      }
      const ariaLabel =
        mode === "auto"
          ? "Sustain Pedal: Auto Re-Pedal"
          : mode === "hold"
            ? "Sustain Pedal: Hold Latch"
            : isDown
              ? "Sustain Pedal: Momentary"
              : "Sustain Pedal: Off";
      sustainBtn.setAttribute("aria-label", ariaLabel);
      sustainBtn.setAttribute("aria-pressed", isDown ? "true" : "false");
      const led = sustainBtn.querySelector(".pedal-led");
      if (led) {
        led.classList.toggle("lit", isDown);
      }
    }

    this.updateQwertyLabels();
  }

  // Velocity curve (keybed response) selector — LIN / PUNCH / SOFT.
  // Applied at the performance inputs (touch keys + hardware MIDI) via
  // velocity-curve.js; programmed velocities (pads/arp/loops) are untouched.
  initCurveButtons() {
    const wrapper = document.getElementById("hud-curve-btns");
    const curveSelect = document.getElementById("hud-curve-select");
    const previewLine = document.getElementById("hud-curve-preview-line");
    const previewTrigger = document.getElementById("hud-curve-preview");
    const saved = getVelocityCurve();
    const syncPreview = (curveName) => {
      if (previewLine) {
        previewLine.setAttribute("points", getVelocityCurveSvgPoints(curveName));
      }
    };
    syncPreview(saved || "linear");

    const syncCurveControls = (val) => {
      const safe = val || "linear";
      if (curveSelect && curveSelect.value !== safe) curveSelect.value = safe;
      syncPreview(safe);
      if (wrapper) {
        wrapper.querySelectorAll(".accent-mini-btn").forEach((b) =>
          b.classList.toggle("active", b.getAttribute("data-curve") === safe),
        );
      }
    };
    if (this._unsubVelocityCurve) this._unsubVelocityCurve();
    this._unsubVelocityCurve = onVelocityCurveChange(({ curve }) => {
      syncCurveControls(curve);
    });

    if (curveSelect) {
      curveSelect.value = saved || "linear";
      curveSelect.addEventListener("change", (e) => {
        const val = e.target.value;
        setVelocityCurve(val);
        syncPreview(val);
        if (val === "custom") {
          this._openCurveEditor({ syncPreview, curveSelect });
        }
        if (wrapper) {
          const btns = wrapper.querySelectorAll(".accent-mini-btn");
          btns.forEach((b) =>
            b.classList.toggle("active", b.getAttribute("data-curve") === val),
          );
        }
      });
    }

    const openEditor = (e) => {
      if (e?.cancelable) e.preventDefault();
      curveSelect.value = "custom";
      setVelocityCurve("custom");
      syncPreview("custom");
      this._openCurveEditor({ syncPreview, curveSelect });
    };
    previewTrigger?.addEventListener("click", openEditor);
    previewTrigger?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") openEditor(e);
    });

    if (!wrapper) return;

    // Restore the previously chosen curve (if any) from localStorage.
    const active = wrapper.querySelector(`[data-curve="${saved}"]`);
    if (active) active.classList.add("active");

    const btns = wrapper.querySelectorAll(".accent-mini-btn");
    btns.forEach((btn) => {
      let lastHandled = 0;
      const handleCurve = (e) => {
        const now = performance.now();
        if (now - lastHandled < 200) return;
        lastHandled = now;
        if (e.cancelable && e.type === "touchstart") e.preventDefault();

        btns.forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const val = btn.getAttribute("data-curve");
        setVelocityCurve(val);
        syncPreview(val);
        if (curveSelect) curveSelect.value = val;
      };

      btn.addEventListener("touchstart", handleCurve, { passive: false });
      btn.addEventListener("click", handleCurve);
    });
  }

  /** Compact visual velocity-curve editor: drag RESPONSE or pick a preset. */
  _openCurveEditor({ syncPreview, curveSelect }) {
    const existing = document.getElementById("sg-curve-editor");
    if (existing) return;

    const pop = document.createElement("div");
    pop.id = "sg-curve-editor";
    pop.className = "curve-editor-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Velocity curve editor");
    // Static markup only — no user data is interpolated here.
    pop.innerHTML = `
      <div class="curve-editor-head">
        <span class="curve-editor-title">VELOCITY CURVE</span>
        <button type="button" class="curve-editor-close" id="sg-curve-editor-close" aria-label="Close velocity curve editor">${sgIcon("close", 14)}</button>
      </div>
      <svg class="curve-editor-graph" id="sg-curve-graph" viewBox="0 0 120 80" width="120" height="80" aria-hidden="true">
        <line x1="6" y1="74" x2="114" y2="74" class="curve-editor-axis" />
        <line x1="6" y1="74" x2="6" y2="6" class="curve-editor-axis" />
        <polyline id="sg-curve-graph-line" class="curve-editor-line" points="" />
      </svg>
      <label class="curve-editor-label" for="sg-curve-exp">RESPONSE <span id="sg-curve-exp-val"></span></label>
      <input type="range" id="sg-curve-exp" class="curve-editor-range" min="0.35" max="2.5" step="0.05" />
      <div class="curve-editor-presets">
        <button type="button" data-edit-curve="linear">LIN</button>
        <button type="button" data-edit-curve="punch">PUNCH</button>
        <button type="button" data-edit-curve="soft">SOFT</button>
      </div>
    `;
    document.body.appendChild(pop);

    const graphLine = pop.querySelector("#sg-curve-graph-line");
    const expRange = pop.querySelector("#sg-curve-exp");
    const expVal = pop.querySelector("#sg-curve-exp-val");

    const redraw = () => {
      const name = getVelocityCurve();
      const exponent = getCurveExponent();
      graphLine?.setAttribute(
        "points",
        getVelocityCurveSvgPoints(name, 120, 80, 6),
      );
      if (expRange) expRange.value = String(exponent);
      if (expVal) expVal.textContent = exponent.toFixed(2);
      syncPreview(name);
      if (curveSelect) curveSelect.value = name;
    };
    redraw();

    expRange?.addEventListener("input", () => {
      setCurveExponent(expRange.value);
      redraw();
    });
    pop.querySelectorAll("[data-edit-curve]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setVelocityCurve(btn.getAttribute("data-edit-curve"));
        redraw();
      });
    });
    const onKeyDown = (e) => {
      if (e.key === "Escape") closeEditor();
    };
    const closeEditor = () => {
      pop.remove();
      document.removeEventListener("keydown", onKeyDown, true);
    };
    pop.querySelector("#sg-curve-editor-close")?.addEventListener("click", closeEditor);
    document.addEventListener("keydown", onKeyDown, true);
  }

  _isPointInsideControlBay(clientX, clientY) {
    for (const id of ["xy-pad-mount", "side-wheels-bay", "key-width-popover"]) {
      const el = document.getElementById(id);
      if (!el || !el.classList.contains("is-open")) continue;
      const r = el.getBoundingClientRect();
      if (
        r.width > 0 &&
        r.height > 0 &&
        clientX >= r.left &&
        clientX <= r.right &&
        clientY >= r.top &&
        clientY <= r.bottom
      ) {
        return true;
      }
    }
    const panRail = document.getElementById("piano-pan-rail");
    if (panRail) {
      const pr = panRail.getBoundingClientRect();
      if (
        pr.width > 0 &&
        pr.height > 0 &&
        clientX >= pr.left &&
        clientX <= pr.right &&
        clientY >= pr.top &&
        clientY <= pr.bottom
      ) {
        return true;
      }
    }
    return false;
  }

  toggleXyPad(forceState = null) {
    const mount = document.getElementById("xy-pad-mount");
    const xyBtn = document.getElementById("hud-xy-btn");
    if (!mount) return;

    this.isXyVisible = forceState !== null ? forceState : !this.isXyVisible;
    mount.classList.toggle("is-open", this.isXyVisible);
    mount.style.display = this.isXyVisible ? "flex" : "none";
    xyBtn?.classList.toggle("active", this.isXyVisible);
    xyBtn?.setAttribute("aria-pressed", this.isXyVisible ? "true" : "false");

    if (this.isXyVisible && !this.xyPad) {
      this.xyPad = new XyPadUI("xy-pad-mount");
    }
    this._markGeomDirty?.();
    this._updatePanRailThumb?.();
    this._syncKbMoreIndicator();
  }

  updateScaleHighlights() {
    const isLocked = scaleLock.isLocked;
    const rootSelect = document.getElementById("hud-scale-root");
    const typeSelect = document.getElementById("hud-scale-type");
    if (rootSelect && document.activeElement !== rootSelect) {
      rootSelect.value = scaleLock.rootNote;
    }
    if (typeSelect && document.activeElement !== typeSelect) {
      typeSelect.value = scaleLock.scaleId;
    }

    for (let m = this.startMidi; m <= this.endMidi; m++) {
      const el = this.keyElements?.get(m);
      if (!el) continue;

      if (!isLocked) {
        el.classList.remove("scale-note", "out-of-scale");
      } else {
        const inScale = scaleLock.isNoteInScale(m);
        if (inScale) {
          el.classList.add("scale-note");
          el.classList.remove("out-of-scale");
        } else {
          el.classList.remove("scale-note");
          el.classList.add("out-of-scale");
        }
      }
    }
    this._syncKbMoreIndicator();
  }
}

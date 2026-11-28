/**
 * SoundGig Studio — Shared Keyboard Note Dispatch, Diff-Only HUD & Accessibility Helpers (M-3 / A-1)
 *
 * Consolidates duplicated note-on/note-off clamping and arpeggiator routing across
 * virtual piano, QWERTY, mouse, touch, and keyboard accessibility paths, alongside
 * diff-only DOM update helpers and a shared ARIA live-region announcer.
 */

/**
 * Clamp a MIDI note number to the valid 7-bit MIDI range `[0, 127]`.
 * Non-finite inputs fall back to `0`.
 *
 * @param {number} note - Raw MIDI note number.
 * @returns {number} Integer MIDI note in `[0, 127]`.
 */
export function clampMidiNote(note) {
  const n = Number(note);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(127, Math.round(n)));
}

/**
 * Clamp a MIDI note-on velocity to the valid range `[1, 127]`.
 * Non-finite inputs fall back to Mezzo-Forte (`95`).
 *
 * @param {number} velocity - Raw MIDI velocity.
 * @returns {number} Integer MIDI velocity in `[1, 127]`.
 */
export function clampMidiVelocity(velocity) {
  const v = Number(velocity);
  if (!Number.isFinite(v)) return 95;
  return Math.max(1, Math.min(127, Math.round(v)));
}

/**
 * Unified keyboard note-on dispatcher used across virtual piano, mouse, touch,
 * QWERTY, and keyboard accessibility paths.
 *
 * Clamps MIDI note and velocity, notifies optional visual feedback callback, and
 * routes to the arpeggiator when enabled or directly to the audio engine.
 *
 * @param {object} engine - Audio engine exposing `noteOn(note, velocity)` (e.g. `multiLayerEngine`).
 * @param {number} note - Target MIDI note number.
 * @param {number} [velocity=95] - Strike velocity (`1..127`).
 * @param {string} [source="virtual"] - Input origin (`"touch"`, `"mouse"`, `"qwerty"`, `"keyboard"`, `"virtual"`).
 * @param {object} [options] - Optional routing hooks.
 * @param {object} [options.arpeggiator] - Optional arpeggiator with `{ enabled, handleNoteOn }`.
 * @param {Function} [options.onVisual] - Optional visual callback `(midi, pressed, velocity, source) => void`.
 * @returns {{ note: number, velocity: number, source: string, active: true }} Dispatched note payload.
 */
export function activateKeyboardNote(
  engine,
  note,
  velocity = 95,
  source = "virtual",
  options = {},
) {
  const midi = clampMidiNote(note);
  const vel = clampMidiVelocity(velocity);
  const { arpeggiator = null, onVisual = null } = options || {};

  if (typeof onVisual === "function") {
    onVisual(midi, true, vel, source);
  }

  if (arpeggiator && arpeggiator.enabled && typeof arpeggiator.handleNoteOn === "function") {
    arpeggiator.handleNoteOn(midi, vel);
  } else if (engine && typeof engine.noteOn === "function") {
    engine.noteOn(midi, vel);
  }

  return { note: midi, velocity: vel, source, active: true };
}

/**
 * Unified keyboard note-off dispatcher paired with {@link activateKeyboardNote}.
 *
 * Clamps the MIDI note, clears optional visual state, and releases the note on
 * either the active arpeggiator or the audio engine.
 *
 * @param {object} engine - Audio engine exposing `noteOff(note)` (e.g. `multiLayerEngine`).
 * @param {number} note - Target MIDI note number to release.
 * @param {string} [source="virtual"] - Input origin (`"touch"`, `"mouse"`, `"qwerty"`, `"keyboard"`, `"virtual"`).
 * @param {object} [options] - Optional routing hooks.
 * @param {object} [options.arpeggiator] - Optional arpeggiator with `{ enabled, handleNoteOff }`.
 * @param {Function} [options.onVisual] - Optional visual callback `(midi, pressed, velocity, source) => void`.
 * @returns {{ note: number, source: string, active: false }} Released note payload.
 */
export function releaseKeyboardNote(
  engine,
  note,
  source = "virtual",
  options = {},
) {
  const midi = clampMidiNote(note);
  const { arpeggiator = null, onVisual = null } = options || {};

  if (typeof onVisual === "function") {
    onVisual(midi, false, 0, source);
  }

  if (arpeggiator && arpeggiator.enabled && typeof arpeggiator.handleNoteOff === "function") {
    arpeggiator.handleNoteOff(midi);
  } else if (engine && typeof engine.noteOff === "function") {
    engine.noteOff(midi);
  }

  return { note: midi, source, active: false };
}

/**
 * Update an element's `textContent` only when the value differs from the cached
 * entry in `stateMap`, preventing redundant layout/paint writes on hot HUD paths.
 *
 * @param {Element|null|undefined} el - Target DOM element.
 * @param {Map<string, any>|Record<string, any>} stateMap - State cache object or `Map`.
 * @param {string} key - Cache key identifying this element's text state.
 * @param {string|number} text - Next text value to write.
 * @returns {boolean} `true` if the DOM was updated, `false` if skipped.
 */
export function setTextIfChanged(el, stateMap, key, text) {
  if (!el || !stateMap) return false;
  const next = text === null || text === undefined ? "" : String(text);
  const isMap = stateMap instanceof Map;
  const prev = isMap ? stateMap.get(key) : stateMap[key];
  if (prev === next) return false;
  if (isMap) {
    stateMap.set(key, next);
  } else {
    stateMap[key] = next;
  }
  el.textContent = next;
  return true;
}

/**
 * Toggle a CSS class on an element only when `active` differs from the cached
 * boolean in `stateMap`.
 *
 * @param {Element|null|undefined} el - Target DOM element.
 * @param {Map<string, any>|Record<string, any>} stateMap - State cache object or `Map`.
 * @param {string} key - Cache key identifying this element's class state.
 * @param {string} className - CSS class name to add or remove.
 * @param {boolean} active - Desired active state of the class.
 * @returns {boolean} `true` if `classList` was mutated, `false` if skipped.
 */
export function toggleClassIfChanged(el, stateMap, key, className, active) {
  if (!el || !stateMap || !className || !el.classList) return false;
  const next = Boolean(active);
  const isMap = stateMap instanceof Map;
  const prev = isMap ? stateMap.get(key) : stateMap[key];
  if (prev === next) return false;
  if (isMap) {
    stateMap.set(key, next);
  } else {
    stateMap[key] = next;
  }
  el.classList.toggle(className, next);
  return true;
}

const LIVE_REGION_ID = "sg-a11y-live-region";

/**
 * Announce a polite status update to assistive technologies (NVDA, TalkBack, VoiceOver)
 * via a singleton `aria-live="polite"` region (`#sg-a11y-live-region`), creating it
 * cleanly if absent.
 *
 * @param {string} text - Human-readable status message to announce.
 * @returns {HTMLElement|null} The live region element, or `null` if no DOM is available.
 */
export function announceStatus(text) {
  if (typeof document === "undefined") return null;
  let region =
    typeof document.getElementById === "function"
      ? document.getElementById(LIVE_REGION_ID)
      : null;

  if (!region) {
    if (typeof document.createElement !== "function" || !document.body) {
      return null;
    }
    region = document.createElement("div");
    region.id = LIVE_REGION_ID;
    region.className = "sr-only sg-a11y-live-region";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    region.setAttribute("aria-atomic", "true");
    document.body.appendChild(region);
  }

  region.textContent = text === null || text === undefined ? "" : String(text);
  return region;
}

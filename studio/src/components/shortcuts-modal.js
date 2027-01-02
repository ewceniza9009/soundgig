/**
 * SoundGig Studio — Accessible Keyboard Shortcuts Reference Modal (A-3)
 *
 * Single source of truth (`SHORTCUT_GROUPS`) for all live keyboard shortcuts,
 * rendered purely with `document.createElement` / `textContent` (zero `innerHTML`)
 * and strict CSP external stylesheet bundling.
 */

import "../css/shortcuts-modal.css";
import { announceStatus } from "../utils/keyboard-note-helper.js";
import { onboardingModal } from "./onboarding-modal.js";

/**
 * Canonical keyboard shortcut groups matching live SoundGig Studio bindings
 * and mirrored in `README.md`.
 *
 * @type {ReadonlyArray<{ id: string, title: string, items: ReadonlyArray<{ keys: string, description: string }> }>}
 */
export const SHORTCUT_GROUPS = Object.freeze([
  Object.freeze({
    id: "qwerty-play",
    title: "Piano QWERTY Play",
    items: Object.freeze([
      Object.freeze({
        keys: "Melody: Q–P / Z–/ / [ ]",
        description: "Play white keys",
      }),
      Object.freeze({
        keys: "Melody: 2 3 5 6 7 9 0 = / S D G H J L ;",
        description: "Play black keys",
      }),
      Object.freeze({
        keys: "DAW: A–' / Z–/",
        description: "Play white keys",
      }),
      Object.freeze({
        keys: "DAW: W E T Y U O P [ ]",
        description: "Play black keys",
      }),
      Object.freeze({
        keys: "Space",
        description: "Hold Damper / Sustain pedal (when no button is focused)",
      }),
      Object.freeze({
        keys: "- / Shift+=",
        description: "Shift QWERTY octave down / up",
      }),
      Object.freeze({
        keys: "` (Backquote)",
        description: "Cycle Smart Chord voicing (Off, 7th, 9th, Dim)",
      }),
      Object.freeze({
        keys: "\\ (Backslash)",
        description: "Toggle QWERTY layout (Melody / DAW)",
      }),
    ]),
  }),
  Object.freeze({
    id: "virtual-keyboard-nav",
    title: "Virtual Keyboard Navigation",
    items: Object.freeze([
      Object.freeze({
        keys: "ArrowLeft / ArrowRight",
        description: "Move keyboard focus to adjacent piano key",
      }),
      Object.freeze({
        keys: "Home / End",
        description: "Jump to first / last visible piano key",
      }),
      Object.freeze({
        keys: "Enter / Space",
        description: "Play focused piano key",
      }),
      Object.freeze({
        keys: "Escape",
        description: "Release all held keyboard notes (Panic)",
      }),
    ]),
  }),
  Object.freeze({
    id: "rig-snapshots",
    title: "Stage Rig Snapshots",
    items: Object.freeze([
      Object.freeze({
        keys: "F1–F8",
        description: "Recall Rig Slot 1–8 in active bank",
      }),
      Object.freeze({
        keys: "Shift+F1–F8",
        description: "Store current sound & FX to Rig Slot 1–8",
      }),
      Object.freeze({
        keys: "F9–F12",
        description: "Switch Rig Banks A–D",
      }),
    ]),
  }),
  Object.freeze({
    id: "workspace-help",
    title: "Workspace & Help",
    items: Object.freeze([
      Object.freeze({
        keys: "Ctrl+F4 / F4",
        description: "Toggle Piano Keys visibility",
      }),
      Object.freeze({
        keys: "? (Shift+/)",
        description: "Open Keyboard Shortcuts dialog",
      }),
      Object.freeze({
        keys: "Escape",
        description: "Close open dialog / popover or release held notes",
      }),
    ]),
  }),
]);

export const QUICK_REFERENCE_GROUPS = Object.freeze([
  Object.freeze({
    id: "touch-gestures",
    title: "Touch Gestures",
    items: Object.freeze([
      Object.freeze({ keys: "Swipe left / right", description: "Media visualizer: skip next / previous track" }),
      Object.freeze({ keys: "Swipe left / right", description: "Setlist drawer: next / previous song preview" }),
      Object.freeze({ keys: "Drag pan rail", description: "Keybed: pan the 88-key scrollable keybed" }),
    ]),
  }),
  Object.freeze({
    id: "midi-reference",
    title: "MIDI Learn & Profiles",
    items: Object.freeze([
      Object.freeze({ keys: "Right-click control", description: "Start MIDI Learn for that control" }),
      Object.freeze({ keys: "Move knob / fader", description: "Bind live CC to the selected target" }),
      Object.freeze({ keys: "SAVE USER PROFILE", description: "Save current MIDI mappings under a custom name" }),
      Object.freeze({ keys: "USER · profile", description: "Load a saved user MIDI mapping profile" }),
    ]),
  }),
  Object.freeze({
    id: "setlist-reference",
    title: "Setlist Stage Reference",
    items: Object.freeze([
      Object.freeze({ keys: "NEXT / PREV", description: "Preview next / previous song before recall" }),
      Object.freeze({ keys: "NOW", description: "Recall the previewed song immediately" }),
      Object.freeze({ keys: "CANCEL", description: "Keep the current song and close the preview" }),
      Object.freeze({ keys: "ASSET RECOVERY", description: "Use linked Rig, remove missing patch link, or re-add a backing track" }),
    ]),
  }),
]);

/**
 * Accessible Keyboard Shortcuts dialog component.
 *
 * Uses `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, Escape dismissal,
 * and automatic focus restoration to the invoking control on close.
 */
export class ShortcutsModal {
  /**
   * @param {object} [options] - Optional configuration.
   * @param {ReadonlyArray} [options.groups=SHORTCUT_GROUPS] - Shortcut groups to display.
   */
  constructor(options = {}) {
    this.groups = options.groups || SHORTCUT_GROUPS;
    this.isOpen = false;
    this._backdrop = null;
    this._dialog = null;
    this._closeBtn = null;
    this._previousFocus = null;
    this._onKeyDown = this._handleKeyDown.bind(this);
  }

  /**
   * Open the Keyboard Shortcuts dialog.
   *
   * @param {HTMLElement|null} [triggerEl=null] - Element to restore focus to on close.
   * @returns {HTMLElement|null} The rendered dialog element.
   */
  open(triggerEl = null) {
    if (typeof document === "undefined" || !document.body) return null;
    if (this.isOpen && this._dialog) {
      this._closeBtn?.focus?.();
      return this._dialog;
    }

    this._previousFocus = triggerEl || document.activeElement || null;

    const backdrop = document.createElement("div");
    backdrop.className = "sg-shortcuts-backdrop";
    backdrop.id = "sg-shortcuts-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "sg-shortcuts-dialog";
    dialog.id = "sg-shortcuts-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "sg-shortcuts-title");
    dialog.setAttribute("tabindex", "-1");

    // Header
    const header = document.createElement("div");
    header.className = "sg-shortcuts-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "sg-shortcuts-title-wrap";

    const title = document.createElement("h2");
    title.className = "sg-shortcuts-title";
    title.id = "sg-shortcuts-title";
    title.textContent = "Keyboard Shortcuts";

    const subtitle = document.createElement("p");
    subtitle.className = "sg-shortcuts-subtitle";
    subtitle.textContent = "SoundGig Studio live performance & keyboard accessibility reference";

    titleWrap.appendChild(title);
    titleWrap.appendChild(subtitle);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "sg-shortcuts-close";
    closeBtn.id = "sg-shortcuts-close-btn";
    closeBtn.setAttribute("aria-label", "Close Keyboard Shortcuts");
    if (typeof document.createElementNS === "function") {
      const closeSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      closeSvg.setAttribute("class", "sg-svg-ico");
      closeSvg.setAttribute("width", "14");
      closeSvg.setAttribute("height", "14");
      closeSvg.setAttribute("viewBox", "0 0 24 24");
      closeSvg.setAttribute("fill", "none");
      closeSvg.setAttribute("stroke", "currentColor");
      closeSvg.setAttribute("stroke-width", "1.75");
      closeSvg.setAttribute("stroke-linecap", "round");
      closeSvg.setAttribute("stroke-linejoin", "round");
      closeSvg.setAttribute("aria-hidden", "true");
      const line1 = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line1.setAttribute("x1", "18");
      line1.setAttribute("y1", "6");
      line1.setAttribute("x2", "6");
      line1.setAttribute("y2", "18");
      const line2 = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line2.setAttribute("x1", "6");
      line2.setAttribute("y1", "6");
      line2.setAttribute("x2", "18");
      line2.setAttribute("y2", "18");
      closeSvg.append(line1, line2);
      closeBtn.appendChild(closeSvg);
    } else {
      closeBtn.textContent = "×";
    }
    closeBtn.addEventListener("click", () => this.close());

    header.appendChild(titleWrap);
    header.appendChild(closeBtn);

    // Body
    const body = document.createElement("div");
    body.className = "sg-shortcuts-body";

    const search = document.createElement("input");
    search.type = "search";
    search.className = "sg-shortcuts-search";
    search.placeholder = "Search shortcuts, gestures, MIDI, setlist...";
    search.setAttribute("aria-label", "Search quick reference");
    body.appendChild(search);

    const renderGroups = (query = "") => {
      body.querySelectorAll(".sg-shortcuts-group").forEach((el) => el.remove());
      const q = query.trim().toLowerCase();
      for (const group of [...this.groups, ...QUICK_REFERENCE_GROUPS]) {
        const items = group.items.filter((item) =>
          !q ||
          item.keys.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          group.title.toLowerCase().includes(q),
        );
        if (!items.length) continue;
      const section = document.createElement("section");
      section.className = "sg-shortcuts-group";
      section.setAttribute("aria-label", group.title);

      const groupTitle = document.createElement("h3");
      groupTitle.className = "sg-shortcuts-group-title";
      groupTitle.textContent = group.title;
      section.appendChild(groupTitle);

      const list = document.createElement("ul");
      list.className = "sg-shortcuts-list";

      for (const item of items) {
        const li = document.createElement("li");
        li.className = "sg-shortcuts-item";

        const keysSpan = document.createElement("span");
        keysSpan.className = "sg-shortcuts-keys";

        const kbd = document.createElement("kbd");
        kbd.className = "sg-shortcuts-kbd";
        kbd.textContent = item.keys;
        keysSpan.appendChild(kbd);

        const descSpan = document.createElement("span");
        descSpan.className = "sg-shortcuts-desc";
        descSpan.textContent = item.description;

        li.appendChild(keysSpan);
        li.appendChild(descSpan);
        list.appendChild(li);
      }

      section.appendChild(list);
      body.appendChild(section);
      }
    };
    renderGroups();
    search.addEventListener("input", () => renderGroups(search.value));

    // Footer
    const footer = document.createElement("div");
    footer.className = "sg-shortcuts-footer";

    const footerHint = document.createElement("span");
    footerHint.textContent = "Press Escape or click Close to return to your session.";
    footer.appendChild(footerHint);

    const tourBtn = document.createElement("button");
    tourBtn.type = "button";
    tourBtn.id = "sg-shortcuts-tour-btn";
    tourBtn.className = "sg-shortcuts-tour-btn";
    tourBtn.textContent = "Quick Tour";
    tourBtn.addEventListener("click", () => {
      this.close();
      onboardingModal.open({ startStep: 0 });
    });
    footer.appendChild(tourBtn);

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(footer);
    backdrop.appendChild(dialog);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        this.close();
      }
    });

    document.body.appendChild(backdrop);

    this._backdrop = backdrop;
    this._dialog = dialog;
    this._closeBtn = closeBtn;
    this.isOpen = true;

    if (typeof document.addEventListener === "function") {
      document.addEventListener("keydown", this._onKeyDown, true);
    }

    closeBtn.focus?.();
    announceStatus("Keyboard shortcuts dialog opened");
    return dialog;
  }

  /**
   * Close the Keyboard Shortcuts dialog and restore focus to the previous control.
   */
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;

    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("keydown", this._onKeyDown, true);
    }

    if (this._backdrop && typeof this._backdrop.remove === "function") {
      this._backdrop.remove();
    } else if (this._backdrop?.parentNode?.removeChild) {
      this._backdrop.parentNode.removeChild(this._backdrop);
    }

    const restoreTarget = this._previousFocus;
    this._backdrop = null;
    this._dialog = null;
    this._closeBtn = null;
    this._previousFocus = null;

    if (restoreTarget && typeof restoreTarget.focus === "function") {
      restoreTarget.focus();
    }

    announceStatus("Keyboard shortcuts dialog closed");
  }

  /**
   * Toggle dialog visibility.
   *
   * @param {HTMLElement|null} [triggerEl=null] - Invoking element for focus restoration.
   */
  toggle(triggerEl = null) {
    if (this.isOpen) {
      this.close();
    } else {
      this.open(triggerEl);
    }
  }

  /**
   * Clean up listeners and remove DOM nodes.
   */
  dispose() {
    this.close();
  }

  /**
   * Handle Escape dismissal and Tab focus containment while the dialog is open.
   *
   * @param {KeyboardEvent} e
   * @private
   */
  _handleKeyDown(e) {
    if (!this.isOpen) return;
    if (e.key === "Escape" || e.code === "Escape") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.close();
      return;
    }
    if (e.key === "Tab" && this._dialog && typeof this._dialog.querySelectorAll === "function") {
      const focusables = Array.from(
        this._dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault?.();
        last.focus?.();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault?.();
        first.focus?.();
      }
    }
  }
}

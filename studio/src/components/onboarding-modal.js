/**
 * SoundGig Studio — First-Run Quick-Start Tour Modal (P7)
 *
 * Skippable 4-step stage orientation built with pure DOM creation
 * (`document.createElement` / `textContent`, zero `innerHTML`) for strict CSP
 * compliance and clean Dark + Sunlight Light mode presentation.
 */

import { announceStatus } from "../utils/keyboard-note-helper.js";

export const ONBOARDING_STORAGE_KEY = "soundgig_onboarded_v1";

/**
 * @type {ReadonlyArray<{ badge: string, title: string, summary: string, tips: ReadonlyArray<string> }>}
 */
export const ONBOARDING_STEPS = Object.freeze([
  Object.freeze({
    badge: "STEP 1 OF 4 · SOUNDS",
    title: "Pick Sounds, Combis & Instant Layering",
    summary:
      "Tap the Sound Cockpit in the top bar (or browse MAIN) to search pianos, EPs, pads, and multi-layer combis. Use FAV to star your go-to gig patches.",
    tips: Object.freeze([
      "Tap the Sound Cockpit to filter by category — it remembers your last category.",
      "Open TOOLS to toggle LAYER + DUCK for instant pad swells under piano.",
    ]),
    targetSelector: "#hud-sound-cockpit",
  }),
  Object.freeze({
    badge: "STEP 2 OF 4 · STAGE RIGS & SETLIST",
    title: "Save 32 Rigs & Run Your Live Setlist",
    summary:
      "Store complete sounds, layers, splits, and FX into Banks A–D (Slots 1–8) inside the Stage Tools drawer, then link each song in your Live Setlist.",
    tips: Object.freeze([
      "Tap SETLIST in the Stage Tools drawer to reorder songs, edit chord charts, or export/import JSON.",
      "Use PREV / NEXT (or Arrow keys) to recall each song's Rig and Transpose live.",
    ]),
    targetSelector: "#btn-hud-toggle-tools",
  }),
  Object.freeze({
    badge: "STEP 3 OF 4 · KEYBED & EXPRESSION",
    title: "Playable Touch Keys, Scale Lock & Kaoss X/Y",
    summary:
      "Resize key width with KEYS, lock to any musical key with KEY/SCALE, shape MIDI touch with CURVE, and sweep filter + space live on the X/Y pad.",
    tips: Object.freeze([
      "Use the pan rail above the keys to jump octaves instantly on tablets.",
      "Tap HIDE KEYS (or F4) when using an external MIDI keyboard for full-screen controls.",
    ]),
    targetSelector: "#btn-hud-toggle-keys",
  }),
  Object.freeze({
    badge: "STEP 4 OF 4 · FX RACK & GIG BATTERY",
    title: "Zero-Buffer FX, A/B Compare & ECO Mode",
    summary:
      "Shape your tone in the FX Rack with per-patch memory, A/B compare, double-click knob reset, and one-tap BYPASS ALL. Access ECO, Theme, and RAM Logger inside the License dialog.",
    tips: Object.freeze([
      "Press ? anytime to open Keyboard Shortcuts or replay this Quick-Start Tour.",
      "Tap the floating License pill to toggle Dark Studio / Sunlight Light, ECO, or RAM Logger.",
    ]),
    targetSelector: '.ws-tab-btn[data-view="fx"], #hud-ws-tabs-select',
  }),
]);

export function shouldShowOnboarding() {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) !== "1";
  } catch {
    return false;
  }
}

export function markOnboardingComplete() {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export class OnboardingModal {
  constructor() {
    this.isOpen = false;
    this.stepIndex = 0;
    this._backdrop = null;
    this._dialog = null;
    this._previousFocus = null;
    this._onKeyDown = (e) => this._handleKeyDown(e);
    this._onResize = () => {
      if (!this.isOpen) return;
      this._paintSpotlight(ONBOARDING_STEPS[this.stepIndex]?.targetSelector);
    };
  }

  /**
   * @param {{ startStep?: number, triggerEl?: HTMLElement | null }} [opts]
   */
  open(opts = {}) {
    if (typeof document === "undefined") return null;
    if (this.isOpen) this.close({ markComplete: false });

    this._previousFocus =
      opts.triggerEl && typeof opts.triggerEl.focus === "function"
        ? opts.triggerEl
        : document.activeElement && typeof document.activeElement.focus === "function"
          ? document.activeElement
          : null;

    this.stepIndex = Math.max(
      0,
      Math.min(ONBOARDING_STEPS.length - 1, opts.startStep ?? 0),
    );

    const backdrop = document.createElement("div");
    backdrop.id = "sg-onboarding-backdrop";
    backdrop.className = "sg-onboarding-backdrop";

    const dialog = document.createElement("div");
    dialog.id = "sg-onboarding-dialog";
    dialog.className = "sg-onboarding-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "sg-onboarding-title");

    backdrop.appendChild(dialog);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) this.close({ markComplete: true });
    });

    document.body.appendChild(backdrop);
    this._backdrop = backdrop;
    this._dialog = dialog;
    this.isOpen = true;

    document.addEventListener("keydown", this._onKeyDown, true);
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this._onResize);
    }
    this._renderStep();
    announceStatus("Quick-start tour opened");
    return dialog;
  }

  _renderStep() {
    if (!this._dialog) return;
    const step = ONBOARDING_STEPS[this.stepIndex];
    const isFirst = this.stepIndex === 0;
    const isLast = this.stepIndex === ONBOARDING_STEPS.length - 1;

    this._dialog.replaceChildren();

    const header = document.createElement("div");
    header.className = "sg-onboarding-header";

    const badge = document.createElement("span");
    badge.className = "sg-onboarding-badge";
    badge.textContent = step.badge;

    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    skipBtn.id = "sg-onboarding-skip";
    skipBtn.className = "sg-onboarding-skip";
    skipBtn.textContent = "SKIP";
    skipBtn.addEventListener("click", () => this.skip());

    header.append(badge, skipBtn);

    const body = document.createElement("div");
    body.className = "sg-onboarding-body";

    const title = document.createElement("h2");
    title.id = "sg-onboarding-title";
    title.className = "sg-onboarding-title";
    title.textContent = step.title;

    const summary = document.createElement("p");
    summary.className = "sg-onboarding-summary";
    summary.textContent = step.summary;

    const tipList = document.createElement("ul");
    tipList.className = "sg-onboarding-tips";
    for (const tipText of step.tips) {
      const li = document.createElement("li");
      li.textContent = tipText;
      tipList.appendChild(li);
    }

    body.append(title, summary, tipList);

    const footer = document.createElement("div");
    footer.className = "sg-onboarding-footer";

    const dots = document.createElement("div");
    dots.className = "sg-onboarding-dots";
    dots.setAttribute("aria-label", `Step ${this.stepIndex + 1} of ${ONBOARDING_STEPS.length}`);
    ONBOARDING_STEPS.forEach((_, idx) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = `sg-onboarding-dot${idx === this.stepIndex ? " active" : ""}`;
      dot.setAttribute("aria-label", `Go to step ${idx + 1}`);
      dot.addEventListener("click", () => {
        this.stepIndex = idx;
        this._renderStep();
      });
      dots.appendChild(dot);
    });

    const nav = document.createElement("div");
    nav.className = "sg-onboarding-nav";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.id = "sg-onboarding-prev";
    prevBtn.className = "sg-onboarding-btn";
    prevBtn.textContent = "BACK";
    prevBtn.disabled = isFirst;
    prevBtn.addEventListener("click", () => this.prev());

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.id = "sg-onboarding-next";
    nextBtn.className = "sg-onboarding-btn sg-onboarding-btn-primary";
    nextBtn.textContent = isLast ? "START PLAYING" : "NEXT";
    nextBtn.addEventListener("click", () => this.next());

    const tryBtn = document.createElement("button");
    tryBtn.type = "button";
    tryBtn.className = "sg-onboarding-btn";
    tryBtn.textContent = "TRY THIS";
    tryBtn.addEventListener("click", () => {
      const target = this._resolveVisibleTarget(step.targetSelector);
      if (target) {
        this.close({ markComplete: false });
        target.click?.();
        target.focus?.();
      }
    });

    nav.append(prevBtn, tryBtn, nextBtn);
    footer.append(dots, nav);

    this._dialog.append(header, body, footer);
    this._paintSpotlight(step.targetSelector);
    nextBtn.focus?.();
  }

  _resolveVisibleTarget(selector) {
    if (
      !selector ||
      typeof document === "undefined" ||
      typeof document.querySelector !== "function"
    ) {
      return null;
    }
    const candidates = String(selector)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (!el || typeof el.getBoundingClientRect !== "function") continue;
      const rect = el.getBoundingClientRect();
      if (rect && rect.width >= 4 && rect.height >= 4) {
        return el;
      }
    }
    return null;
  }

  _paintSpotlight(selector) {
    const target = this._resolveVisibleTarget(selector);
    if (!target) {
      document.getElementById("sg-onboarding-spotlight")?.remove();
      this._backdrop?.classList?.remove("has-spotlight");
      return;
    }
    let spotlight = document.getElementById("sg-onboarding-spotlight");
    if (!spotlight) {
      spotlight = document.createElement("div");
      spotlight.id = "sg-onboarding-spotlight";
      spotlight.setAttribute("aria-hidden", "true");
      document.body.appendChild(spotlight);
    }
    const rect = target.getBoundingClientRect();
    spotlight.style.left = `${Math.max(4, rect.left - 6)}px`;
    spotlight.style.top = `${Math.max(4, rect.top - 6)}px`;
    spotlight.style.width = `${Math.max(12, rect.width + 12)}px`;
    spotlight.style.height = `${Math.max(12, rect.height + 12)}px`;
    this._backdrop?.classList?.add("has-spotlight");
    spotlight.classList.remove("is-painting");
    void spotlight.offsetWidth;
    spotlight.classList.add("is-painting");
  }

  next() {
    if (!this.isOpen) return;
    if (this.stepIndex < ONBOARDING_STEPS.length - 1) {
      this.stepIndex += 1;
      this._renderStep();
    } else {
      this.close({ markComplete: true });
    }
  }

  prev() {
    if (!this.isOpen) return;
    if (this.stepIndex > 0) {
      this.stepIndex -= 1;
      this._renderStep();
    }
  }

  skip() {
    this.close({ markComplete: true });
  }

  close({ markComplete = true } = {}) {
    if (!this.isOpen) return;
    this.isOpen = false;
    if (markComplete) markOnboardingComplete();

    if (typeof document !== "undefined") {
      document.removeEventListener("keydown", this._onKeyDown, true);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this._onResize);
    }
    this._backdrop?.remove?.();
    const restoreTarget = this._previousFocus;
    this._backdrop = null;
    this._dialog = null;
    document.getElementById("sg-onboarding-spotlight")?.remove();
    this._previousFocus = null;
    restoreTarget?.focus?.();
    announceStatus("Quick-start tour closed");
  }

  _handleKeyDown(e) {
    if (!this.isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.skip();
    } else if (e.key === "ArrowRight") {
      e.preventDefault?.();
      this.next();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault?.();
      this.prev();
    }
  }
}

export const onboardingModal = new OnboardingModal();

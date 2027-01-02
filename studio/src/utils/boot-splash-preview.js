/**
 * SoundGig Studio — On-demand Boot Loader & Launch Splash Previews
 * Triggered from the License Modal → Tools section so performers/owners can
 * inspect the Akord Hardware Boot Reveal and the Android-matched launch splash.
 */

import { announceStatus } from "./keyboard-note-helper.js";

/** @type {(() => void) | null} */
let activePreviewCleanup = null;

function clearActivePreview() {
  if (typeof activePreviewCleanup === "function") {
    const fn = activePreviewCleanup;
    activePreviewCleanup = null;
    fn();
  }
  document.documentElement?.classList?.remove?.("sg-preview-lock");
  document.getElementById("app-startup-loader")?.remove?.();
  document.getElementById("app-splash-preview")?.remove?.();
}

/**
 * Preview the Akord Hardware Boot Reveal overlay (#app-startup-loader).
 * Auto-dismisses after ~3.1s or immediately on tap/click/Escape without closing
 * any underlying modal.
 */
export function showBootLoaderPreview() {
  if (typeof document === "undefined" || !document.body) return null;
  clearActivePreview();

  const loader = document.createElement("div");
  loader.id = "app-startup-loader";
  loader.className = "app-startup-loader";
  loader.setAttribute("role", "status");
  loader.setAttribute("aria-live", "polite");
  loader.setAttribute("aria-label", "Starting SoundGig Studio");
  loader.innerHTML = `
    <div class="loader-content">
      <div class="loader-emblem" aria-hidden="true">
        <img src="./soundgig-logo.png" class="loader-wave-bars" width="76" height="76" alt="" />
      </div>
      <div class="loader-brand-row">
        <span class="loader-brand-name">SOUNDGIG</span>
        <span class="loader-pro-badge">PRO</span>
      </div>
      <div class="loader-subtitle">KEYBOARD LIVESTAGE DAW</div>
      <div class="loader-credit">CREATED BY <span class="loader-credit-name">ERWIN WILSON CENIZA</span></div>
      <div class="loader-progress-track">
        <div class="loader-progress-bar" id="loader-progress-bar"></div>
      </div>
      <div class="loader-telemetry" id="loader-telemetry">
        <div class="loader-telemetry-row loader-tel-1">
          <span class="loader-tel-dot"></span>
          <span class="loader-tel-label">AUDIO ENGINE</span>
          <span class="loader-tel-val">48 kHz LOW-LATENCY</span>
        </div>
        <div class="loader-telemetry-row loader-tel-2">
          <span class="loader-tel-dot"></span>
          <span class="loader-tel-label">MIDI &amp; TOUCH GUARD</span>
          <span class="loader-tel-val">READY</span>
        </div>
        <div class="loader-telemetry-row loader-tel-3">
          <span class="loader-tel-dot"></span>
          <span class="loader-tel-label">STAGE CONSOLE</span>
          <span class="loader-tel-val">ARMED</span>
        </div>
      </div>
      <div class="loader-status" id="loader-status-text">INITIALIZING WORKSTATION...</div>
      <div class="loader-skip-hint">TAP ANYWHERE TO CLOSE</div>
    </div>
  `;

  document.documentElement?.classList?.add?.("sg-preview-lock");
  document.body.appendChild(loader);
  const statusEl = loader.querySelector("#loader-status-text");
  const reduceMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let dismissed = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let readyTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let autoTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let removeTimer = null;

  const clearTimers = () => {
    if (readyTimer !== null) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
    if (autoTimer !== null) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
    if (removeTimer !== null) {
      clearTimeout(removeTimer);
      removeTimer = null;
    }
  };

  /** @param {KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault?.();
      e.stopPropagation?.();
      dismiss(true);
    }
  };

  /** @param {Event} e */
  const onPointerDismiss = (e) => {
    e.stopPropagation?.();
    dismiss(true);
  };

  const cleanupImmediate = () => {
    dismissed = true;
    clearTimers();
    document.removeEventListener("keydown", onKeyDown, true);
    loader.removeEventListener("pointerdown", onPointerDismiss);
    loader.removeEventListener("click", onPointerDismiss);
    document.documentElement?.classList?.remove?.("sg-preview-lock");
    loader.remove?.();
  };

  const dismiss = (instant = false) => {
    if (dismissed) return;
    dismissed = true;
    clearTimers();
    document.removeEventListener("keydown", onKeyDown, true);
    loader.removeEventListener("pointerdown", onPointerDismiss);
    loader.removeEventListener("click", onPointerDismiss);
    if (activePreviewCleanup === cleanupImmediate) {
      activePreviewCleanup = null;
    }
    document.documentElement?.classList?.remove?.("sg-preview-lock");
    if (statusEl) statusEl.textContent = "STAGE CONSOLE · ARMED";
    loader.classList.add("fade-out");
    announceStatus("Boot loader preview closed");
    removeTimer = setTimeout(() => {
      loader.remove?.();
      removeTimer = null;
    }, instant || reduceMotion ? 180 : 260);
  };

  activePreviewCleanup = cleanupImmediate;
  loader.addEventListener("pointerdown", onPointerDismiss);
  loader.addEventListener("click", onPointerDismiss);
  document.addEventListener("keydown", onKeyDown, true);

  const schedule = () => {
    if (dismissed) return;
    loader.classList.add("is-animating");
    if (reduceMotion) {
      if (statusEl) statusEl.textContent = "STAGE CONSOLE · READY";
      autoTimer = setTimeout(() => dismiss(false), 2600);
    } else {
      readyTimer = setTimeout(() => {
        if (!dismissed && statusEl) statusEl.textContent = "STAGE CONSOLE · READY";
      }, 2150);
      autoTimer = setTimeout(() => dismiss(false), 3100);
    }
  };

  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      requestAnimationFrame(schedule);
    });
  } else {
    schedule();
  }

  announceStatus("Boot loader preview opened");
  return loader;
}

/**
 * Preview the Android-matched Launch Splash Screen (#app-splash-preview).
 * Stays open until tapped/clicked or dismissed with Escape so the user can
 * inspect it at their own pace without closing the underlying modal.
 */
export function showSplashScreenPreview() {
  if (typeof document === "undefined" || !document.body) return null;
  clearActivePreview();

  const overlay = document.createElement("div");
  overlay.id = "app-splash-preview";
  overlay.className = "app-splash-preview";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "SoundGig Studio Launch Splash Screen");
  overlay.innerHTML = `
    <div class="splash-preview-emblem">
      <img src="./soundgig-logo.png" class="splash-preview-logo" width="200" height="200" alt="SoundGig Studio" />
    </div>
    <div class="splash-preview-branding">
      <div class="splash-preview-accent-bar" aria-hidden="true"></div>
      <div class="splash-preview-credit-label">CREATED BY</div>
      <div class="splash-preview-credit-name">ERWIN WILSON CENIZA</div>
      <div class="splash-preview-hint">TAP ANYWHERE TO CLOSE</div>
    </div>
  `;

  document.documentElement?.classList?.add?.("sg-preview-lock");
  document.body.appendChild(overlay);

  let dismissed = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let removeTimer = null;

  /** @param {KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault?.();
      e.stopPropagation?.();
      dismiss();
    }
  };

  /** @param {Event} e */
  const onPointerDismiss = (e) => {
    e.stopPropagation?.();
    dismiss();
  };

  const cleanupImmediate = () => {
    dismissed = true;
    if (removeTimer !== null) {
      clearTimeout(removeTimer);
      removeTimer = null;
    }
    document.removeEventListener("keydown", onKeyDown, true);
    overlay.removeEventListener("pointerdown", onPointerDismiss);
    overlay.removeEventListener("click", onPointerDismiss);
    document.documentElement?.classList?.remove?.("sg-preview-lock");
    overlay.remove?.();
  };

  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    document.removeEventListener("keydown", onKeyDown, true);
    overlay.removeEventListener("pointerdown", onPointerDismiss);
    overlay.removeEventListener("click", onPointerDismiss);
    if (activePreviewCleanup === cleanupImmediate) {
      activePreviewCleanup = null;
    }
    document.documentElement?.classList?.remove?.("sg-preview-lock");
    overlay.classList.add("fade-out");
    announceStatus("Splash screen preview closed");
    removeTimer = setTimeout(() => {
      overlay.remove?.();
      removeTimer = null;
    }, 240);
  };

  activePreviewCleanup = cleanupImmediate;
  overlay.addEventListener("pointerdown", onPointerDismiss);
  overlay.addEventListener("click", onPointerDismiss);
  document.addEventListener("keydown", onKeyDown, true);

  announceStatus("Splash screen preview opened");
  return overlay;
}

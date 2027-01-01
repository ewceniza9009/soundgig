// @ts-check
/**
 * Zero-dependency native UI motion engine for SoundGig Studio.
 *
 * Powered solely by Web Animations API (`element.animate()`), `requestAnimationFrame`,
 * and GPU-composited transforms — zero third-party runtime dependencies and zero cold-load
 * chunk overhead. Strictly control-plane only: NEVER touches piano keys, MIDI callbacks,
 * audio rendering, or live meters.
 */

/** @type {Map<string, Animation>} */
const activeAnimations = new Map();

/** @type {Map<string, number>} */
const activeRafs = new Map();

/** @type {WeakMap<Element, Animation>} */
const elementAnimations = new WeakMap();

const EASE_OUT_QUINT = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)";

export function prefersReducedMotion() {
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return true;
    }
    if (typeof document !== "undefined") {
      if (document.documentElement?.classList?.contains("battery-saver")) return true;
      if (document.body?.classList?.contains("battery-saver")) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * @param {Element | null | undefined} el
 * @returns {boolean}
 */
function canAnimateEl(el) {
  return Boolean(
    el &&
      el.isConnected &&
      typeof el.animate === "function" &&
      !prefersReducedMotion(),
  );
}

/**
 * @param {string} key
 */
function cancelTrackedAnimation(key) {
  const prev = activeAnimations.get(key);
  if (prev) {
    try {
      prev.cancel();
    } catch {}
    activeAnimations.delete(key);
  }
}

/**
 * Retained lightweight no-op export for API compatibility.
 * Native Web Animations need no lazy preload.
 */
export function preloadMotion() {}

/**
 * Subtle spring entrance for modals, dialogs, and custom select popovers.
 * @param {HTMLElement | null | undefined} el
 */
export function animateModalIn(el) {
  if (!canAnimateEl(el) || !el) return;
  try {
    el.animate(
      [
        { opacity: 0, transform: "translateY(8px) scale(0.96)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 210, easing: EASE_OUT_QUINT },
    );
  } catch {
    // Graceful no-op
  }
}

/**
 * Tactile spring lift for floating drag-and-drop card ghosts.
 * @param {HTMLElement | null | undefined} el
 */
export function animateDragLift(el) {
  if (!canAnimateEl(el) || !el) return;
  try {
    el.animate(
      [{ transform: "scale(0.98)" }, { transform: "scale(1.04)" }],
      { duration: 160, easing: EASE_SPRING },
    );
  } catch {
    // Graceful no-op
  }
}

/**
 * Subtle OLED LCD patch-title or chart micro-reveal on content swap.
 * Cancels any in-flight swap so rapid bank/rig stepping stays crisp.
 * @param {HTMLElement | null | undefined} el
 */
export function animateLcdSwap(el) {
  if (!canAnimateEl(el) || !el) return;
  cancelTrackedAnimation("lcd-swap");
  try {
    const anim = el.animate(
      [
        { opacity: 0.35, transform: "translateY(4px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 170, easing: EASE_OUT_QUINT },
    );
    activeAnimations.set("lcd-swap", anim);
    const cleanup = () => {
      if (activeAnimations.get("lcd-swap") === anim) {
        activeAnimations.delete("lcd-swap");
      }
    };
    anim.addEventListener("finish", cleanup, { once: true });
    anim.addEventListener("cancel", cleanup, { once: true });
  } catch {
    // Graceful no-op
  }

}

/**
 * Crossfades a short text identity (patch, rig, or live sound) without
 * changing layout width. The old text is cloned into a fixed overlay while
 * the live element receives the new text and a short entrance reveal.
 * @param {HTMLElement | null | undefined} el
 * @param {string} nextText
 */
export function animateTextCrossfade(el, nextText) {
  if (!el) return;
  const next = String(nextText ?? "");
  if (!canAnimateEl(el)) {
    el.textContent = next;
    return;
  }
  const oldText = el.textContent || "";
  if (oldText === next || !oldText) {
    el.textContent = next;
    return;
  }
  if (typeof document === "undefined") {
    el.textContent = next;
    return;
  }
  const rect = el.getBoundingClientRect();
  const clone = el.cloneNode(false);
  if (!(clone instanceof HTMLElement)) {
    el.textContent = next;
    return;
  }
  clone.textContent = oldText;
  clone.style.position = "fixed";
  clone.style.left = `${rect.left}px`;
  clone.style.top = `${rect.top}px`;
  clone.style.width = `${rect.width}px`;
  clone.style.height = `${rect.height}px`;
  clone.style.pointerEvents = "none";
  clone.style.zIndex = "999";
  clone.setAttribute("aria-hidden", "true");
  document.body.appendChild(clone);
  el.textContent = next;
  try {
    clone.animate(
      [
        { opacity: 1, transform: "translateY(0)" },
        { opacity: 0, transform: "translateY(-5px)" },
      ],
      { duration: 150, easing: EASE_OUT_QUINT },
    ).addEventListener("finish", () => clone.remove(), { once: true });
    el.animate(
      [
        { opacity: 0.25, transform: "translateY(5px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 180, easing: EASE_OUT_QUINT },
    );
  } catch {
    clone.remove();
  }
}

/**
 * Smoothly morphs a map of numeric FX SVG parameters on preset recall or reset.
 * Uses native `requestAnimationFrame` with ease-out cubic interpolation and
 * cancels any previous tween for the same `key` so rapid switches stay clean.
 * @param {string} key
 * @param {Record<string, number>} fromMap
 * @param {Record<string, number>} toMap
 * @param {(vals: Record<string, number>) => void} onFrame
 * @param {number} [durationMs]
 * @param {() => void} [onComplete]
 */
export function animateNumericValues(key, fromMap, toMap, onFrame, durationMs = 190, onComplete) {
  const prevRaf = activeRafs.get(key);
  if (prevRaf !== undefined && typeof cancelAnimationFrame === "function") {
    try {
      cancelAnimationFrame(prevRaf);
    } catch {}
    activeRafs.delete(key);
  }

  const keys = Object.keys(toMap);
  let changed = false;
  for (const k of keys) {
    if (Math.abs((toMap[k] ?? 0) - (fromMap[k] ?? 0)) > 1e-4) {
      changed = true;
      break;
    }
  }

  if (
    !changed ||
    durationMs <= 0 ||
    prefersReducedMotion() ||
    typeof document === "undefined" ||
    typeof requestAnimationFrame !== "function"
  ) {
    onFrame({ ...toMap });
    if (typeof onComplete === "function") onComplete();
    return;
  }

  const nowFn = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  const start = nowFn();
  /** @type {Record<string, number>} */
  const current = {};

  const step = () => {
    const t = Math.min(1, (nowFn() - start) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3);
    for (const k of keys) {
      const a = fromMap[k] ?? 0;
      const b = toMap[k] ?? 0;
      current[k] = a + (b - a) * eased;
    }
    if (t >= 1) {
      activeRafs.delete(key);
      onFrame({ ...toMap });
      if (typeof onComplete === "function") onComplete();
      return;
    }
    onFrame(current);
    activeRafs.set(key, requestAnimationFrame(step));
  };

  activeRafs.set(key, requestAnimationFrame(step));
}

/**
 * 2D diagonal wave stagger when switching program banks, categories, or Favorites.
 * Uses `fill: "backwards"` so zero residual transform traps fixed descendants.
 * @param {ParentNode | null | undefined} container
 * @param {string} [itemSelector]
 * @param {number} [maxItems]
 */
export function animateGridRipple(
  container,
  itemSelector = ".triton-prog-cell",
  maxItems = 24,
) {
  if (!container || prefersReducedMotion() || typeof container.querySelectorAll !== "function") {
    return;
  }

  const items = container.querySelectorAll(itemSelector);
  const count = Math.min(items.length, maxItems);
  for (let i = 0; i < count; i++) {
    const el = items[i];
    if (!el || typeof el.animate !== "function") continue;
    const prev = elementAnimations.get(el);
    if (prev) {
      try {
        prev.cancel();
      } catch {}
    }

    const col = i % 4;
    const row = Math.floor(i / 4);
    const delay = Math.min(140, (row + col) * 14);
    try {
      const anim = el.animate(
        [
          { opacity: 0.01, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: 185,
          delay,
          easing: EASE_OUT_QUINT,
          fill: "backwards",
        },
      );
      elementAnimations.set(el, anim);
    } catch {
      // Graceful no-op
    }

  }
}

/**
 * One-shot split-boundary snap feedback. Zone widths already use the existing
 * CSS width transition; this composited pulse makes the divider feel tactile
 * after keyboard drag release, preset recall, or keyboard stepping.
 * @param {HTMLElement | null | undefined} mapEl
 * @param {HTMLElement | null | undefined} dividerEl
 */
export function animateSplitBoundaryMorph(mapEl, dividerEl) {
  if (!mapEl || !dividerEl || !canAnimateEl(dividerEl)) return;
  try {
    dividerEl.animate(
      [
        { transform: "scaleY(1)", opacity: 1 },
        { transform: "scaleY(1.22)", opacity: 0.82, offset: 0.45 },
        { transform: "scaleY(1)", opacity: 1 },
      ],
      { duration: 180, easing: EASE_OUT_QUINT },
    );
    const badge = mapEl.querySelector?.(".split-map-point-badge");
    if (badge && typeof badge.animate === "function") {
      badge.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(1.09)", offset: 0.45 },
          { transform: "scale(1)" },
        ],
        { duration: 180, easing: EASE_OUT_QUINT },
      );
    }
  } catch {
    // Graceful no-op
  }
}

/**
 * Draws active FX curve SVG strokes smoothly into view when powering an FX unit ON.
 * @param {ParentNode | null | undefined} boxEl
 */
export function animateSvgStrokeDraw(boxEl) {
  if (!boxEl || prefersReducedMotion() || typeof boxEl.querySelectorAll !== "function") {
    return;
  }
  const paths = boxEl.querySelectorAll(
    ".fx-graph-box svg path, .easy-adsr-graph-box svg path",
  );
  paths.forEach((node) => {
    const stroke = node.getAttribute?.("stroke");
    if (!stroke || stroke === "none") return;
    const path = /** @type {SVGPathElement} */ (node);
    if (typeof path.getTotalLength !== "function" || typeof path.animate !== "function") {
      return;
    }
    let len = 0;
    try {
      len = path.getTotalLength();
    } catch {
      return;
    }
    if (!Number.isFinite(len) || len <= 1) return;
    const prev = elementAnimations.get(path);
    if (prev) {
      try {
        prev.cancel();
      } catch {}
    }
    path.style.strokeDasharray = String(len);
    try {
      const anim = path.animate(
        [{ strokeDashoffset: len }, { strokeDashoffset: 0 }],
        { duration: 280, easing: EASE_OUT_QUINT },
      );
      elementAnimations.set(path, anim);
      const resetDash = () => {
        path.style.strokeDasharray = "";
      };
      anim.addEventListener("finish", resetDash, { once: true });
      anim.addEventListener("cancel", resetDash, { once: true });
    } catch {
      path.style.strokeDasharray = "";
    }
  });
}

/**
 * Crisp tactile hardware-pad recoil for MPC drum and SFX pads.
 * Always invoke AFTER audio trigger so pad latency stays 0 ms.
 * @param {HTMLElement | null | undefined} el
 */
export function animatePadRecoil(el) {
  if (!canAnimateEl(el) || !el) return;
  const prev = elementAnimations.get(el);
  if (prev) {
    try {
      prev.cancel();
    } catch {}
  }
  try {
    const anim = el.animate(
      [
        { transform: "scale(0.94)" },
        { transform: "scale(1.015)", offset: 0.65 },
        { transform: "none" },
      ],
      { duration: 175, easing: EASE_OUT_QUINT },
    );
    elementAnimations.set(el, anim);
  } catch {
    // Graceful no-op
  }
}

/**
 * Staggered entrance cascade for the STAGE Perform Deck sections.
 * @param {ParentNode | null | undefined} deck
 */
export function animateStageDeckEnter(deck) {
  if (!deck || prefersReducedMotion() || typeof deck.querySelector !== "function") {
    return;
  }
  const selectors = [
    ".stage-perform-hero",
    ".stage-rig-bar",
    ".stage-perform-grid, .stage-perform-lower",
  ];
  let idx = 0;
  for (const sel of selectors) {
    const el = deck.querySelector(sel);
    if (!el || typeof el.animate !== "function") continue;
    try {
      el.animate(
        [
          { opacity: 0, transform: "translateY(8px)" },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: 210,
          delay: idx * 40,
          easing: EASE_OUT_QUINT,
          fill: "backwards",
        },
      );
      idx++;
    } catch {
      // Graceful no-op
    }
  }
}

/**
 * @typedef {{
 *   activeBtn: HTMLElement | null;
 *   observedBtn: HTMLElement | null;
 *   observer: ResizeObserver | null;
 *   rafId: number;
 *   fontsHooked: boolean;
 * }} TabSliderState
 */

/** @type {WeakMap<HTMLElement, TabSliderState>} */
const _tabSliderRegistry = new WeakMap();

/**
 * Measures activeBtn inside tablistEl (accounting for border clientLeft and scrollLeft)
 * and positions the GPU-composited underline bar.
 * @param {HTMLElement} tablistEl
 * @param {HTMLElement} slider
 * @param {HTMLElement | null | undefined} activeBtn
 */
function _positionTabSlider(tablistEl, slider, activeBtn) {
  if (
    !activeBtn ||
    typeof activeBtn.getBoundingClientRect !== "function" ||
    typeof tablistEl.getBoundingClientRect !== "function"
  ) {
    slider.style.opacity = "0";
    tablistEl.classList?.remove("has-tab-slider");
    return;
  }
  const tabRect = activeBtn.getBoundingClientRect();
  const listRect = tablistEl.getBoundingClientRect();
  if (!tabRect || tabRect.width <= 0) {
    slider.style.opacity = "0";
    tablistEl.classList?.remove("has-tab-slider");
    return;
  }
  const inset = tabRect.width > 20 ? 6 : 2;
  const width = Math.max(8, Math.round(tabRect.width - inset * 2));
  const clientLeft = Number(tablistEl.clientLeft) || 0;
  const scrollLeft = Number(tablistEl.scrollLeft) || 0;
  const x = Math.round(
    tabRect.left - listRect.left - clientLeft + scrollLeft + inset,
  );
  slider.style.width = `${width}px`;
  slider.style.transform = `translateX(${x}px)`;
  slider.style.opacity = "1";
  tablistEl.classList?.add("has-tab-slider");
}

/**
 * Slides a GPU-composited underline bar smoothly beneath the active tab button.
 * @param {HTMLElement | null | undefined} tablistEl
 * @param {HTMLElement | null | undefined} activeBtn
 */
export function syncSlidingTabIndicator(tablistEl, activeBtn) {
  if (!tablistEl || typeof document === "undefined") return;
  /** @type {HTMLElement | null} */
  let slider =
    typeof tablistEl.querySelector === "function"
      ? tablistEl.querySelector(".sg-tab-slider")
      : null;
  if (!slider) {
    slider = document.createElement("span");
    slider.className = "sg-tab-slider";
    slider.setAttribute("aria-hidden", "true");
    if (typeof tablistEl.appendChild === "function") {
      tablistEl.appendChild(slider);
    }
  }
  _positionTabSlider(tablistEl, slider, activeBtn);

  let state = _tabSliderRegistry.get(tablistEl);
  if (!state) {
    state = {
      activeBtn: activeBtn || null,
      observedBtn: null,
      observer: null,
      rafId: 0,
      fontsHooked: false,
    };
    _tabSliderRegistry.set(tablistEl, state);
  } else {
    state.activeBtn = activeBtn || null;
  }

  const resync = () => {
    const currentSlider =
      typeof tablistEl.querySelector === "function"
        ? tablistEl.querySelector(".sg-tab-slider")
        : slider;
    if (!currentSlider || !state) return;
    const btn =
      state.activeBtn && state.activeBtn.isConnected !== false
        ? state.activeBtn
        : typeof tablistEl.querySelector === "function"
          ? /** @type {HTMLElement | null} */ (
              tablistEl.querySelector(".active")
            )
          : null;
    _positionTabSlider(
      tablistEl,
      /** @type {HTMLElement} */ (currentSlider),
      btn,
    );
  };

  if (typeof ResizeObserver === "function") {
    if (!state.observer) {
      try {
        state.observer = new ResizeObserver(() => {
          if (!state) return;
          if (typeof requestAnimationFrame === "function") {
            if (state.rafId) return;
            state.rafId = requestAnimationFrame(() => {
              if (!state) return;
              state.rafId = 0;
              resync();
            });
          } else {
            resync();
          }
        });
        state.observer.observe(tablistEl);
      } catch {
        state.observer = null;
      }
    }
    if (state.observer && state.observedBtn !== (activeBtn || null)) {
      if (state.observedBtn) {
        try {
          state.observer.unobserve(state.observedBtn);
        } catch {}
      }
      if (activeBtn) {
        try {
          state.observer.observe(activeBtn);
        } catch {}
      }
      state.observedBtn = activeBtn || null;
    }
  }

  if (
    !state.fontsHooked &&
    typeof document !== "undefined" &&
    typeof document.fonts?.ready?.then === "function"
  ) {
    state.fontsHooked = true;
    document.fonts.ready.then(resync);
  }
}

/**
 * Subtle icon micro-pop inside navigation tabs when switching views.
 * @param {Element | null | undefined} tabBtn
 */
export function animateTabIconPop(tabBtn) {
  const svg =
    tabBtn && typeof tabBtn.querySelector === "function"
      ? tabBtn.querySelector("svg")
      : null;
  if (!svg || !canAnimateEl(svg)) return;
  try {
    svg.animate(
      [
        { transform: "scale(0.84)" },
        { transform: "scale(1.16)", offset: 0.55 },
        { transform: "none" },
      ],
      { duration: 250, easing: EASE_SPRING },
    );
  } catch {
    // Graceful no-op
  }
}

/**
 * Delightful star pop when favoriting/unfavoriting a program.
 * @param {Element | null | undefined} el
 * @param {boolean} [isFav]
 */
export function animateFavPop(el, isFav = true) {
  if (!el || !canAnimateEl(el)) return;
  try {
    if (isFav) {
      el.animate(
        [
          { transform: "scale(0.62)" },
          { transform: "scale(1.34) rotate(-12deg)", offset: 0.52 },
          { transform: "scale(0.94) rotate(4deg)", offset: 0.78 },
          { transform: "none" },
        ],
        { duration: 310, easing: EASE_SPRING },
      );
    } else {
      el.animate(
        [{ transform: "scale(0.82)" }, { transform: "none" }],
        { duration: 170, easing: EASE_OUT_QUINT },
      );
    }
  } catch {
    // Graceful no-op
  }
}

/**
 * Gentle horizontal shake for invalid inputs or Stage Lock blocked actions.
 * @param {Element | null | undefined} el
 */
export function animateInputShake(el) {
  if (!el || !canAnimateEl(el)) return;
  try {
    el.animate(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-6px)", offset: 0.2 },
        { transform: "translateX(5px)", offset: 0.42 },
        { transform: "translateX(-4px)", offset: 0.64 },
        { transform: "translateX(2px)", offset: 0.84 },
        { transform: "none" },
      ],
      { duration: 290, easing: "ease-in-out" },
    );
  } catch {
    // Graceful no-op
  }
}

/**
 * Directional horizontal slide when stepping Prev / Next between tracks or songs.
 * @param {Element | null | undefined} el
 * @param {number} [direction] positive slides in from right, negative from left
 * @param {string} [key]
 */
export function animateDirectionalSlide(el, direction = 1, key = "dir-slide") {
  if (!el || !canAnimateEl(el)) return;
  cancelTrackedAnimation(key);
  const offset = direction >= 0 ? 14 : -14;
  try {
    const anim = el.animate(
      [
        { opacity: 0.25, transform: `translateX(${offset}px)` },
        { opacity: 1, transform: "none" },
      ],
      { duration: 190, easing: EASE_OUT_QUINT },
    );
    activeAnimations.set(key, anim);
    const cleanup = () => {
      if (activeAnimations.get(key) === anim) {
        activeAnimations.delete(key);
      }
    };
    anim.addEventListener("finish", cleanup, { once: true });
    anim.addEventListener("cancel", cleanup, { once: true });
  } catch {
    // Graceful no-op
  }
}

/**
 * @param {Element | null | undefined} el
 */
function cancelElAnimations(el) {
  if (!el) return;
  const prev = elementAnimations.get(el);
  if (prev) {
    try {
      prev.cancel();
    } catch {}
    elementAnimations.delete(el);
  }
  if (typeof el.getAnimations === "function") {
    try {
      for (const anim of el.getAnimations()) {
        try {
          anim.cancel();
        } catch {}
      }
    } catch {}
  }
}

/**
 * Smooth entrance for the Live Setlist drawer backdrop + panel.
 * @param {HTMLElement | null | undefined} backdrop
 * @param {HTMLElement | null | undefined} panel
 */
export function animateDrawerIn(backdrop, panel) {
  if (backdrop && canAnimateEl(backdrop)) {
    cancelElAnimations(backdrop);
    try {
      const anim = backdrop.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: 200, easing: "ease-out" },
      );
      elementAnimations.set(backdrop, anim);
      const cleanup = () => {
        if (elementAnimations.get(backdrop) === anim) {
          elementAnimations.delete(backdrop);
        }
      };
      anim.addEventListener("finish", cleanup, { once: true });
      anim.addEventListener("cancel", cleanup, { once: true });
    } catch {}
  }
  if (panel && canAnimateEl(panel)) {
    cancelElAnimations(panel);
    try {
      const anim = panel.animate(
        [
          { opacity: 0, transform: "translateY(22px) scale(0.96)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 260, easing: EASE_OUT_QUINT },
      );
      elementAnimations.set(panel, anim);
      const cleanup = () => {
        if (elementAnimations.get(panel) === anim) {
          elementAnimations.delete(panel);
        }
      };
      anim.addEventListener("finish", cleanup, { once: true });
      anim.addEventListener("cancel", cleanup, { once: true });
    } catch {}
  }
}

/**
 * Smooth exit for the Live Setlist drawer backdrop + panel.
 * Calls `onDone` synchronously in headless/reduced-motion contexts.
 * Cancels `fill: "forwards"` animations right after `onDone()` so reused
 * modal DOM elements never retain a stale `opacity: 0` effect on next open.
 * @param {HTMLElement | null | undefined} backdrop
 * @param {HTMLElement | null | undefined} panel
 * @param {() => void} onDone
 */
export function animateDrawerOut(backdrop, panel, onDone) {
  if (!backdrop || !panel || !canAnimateEl(panel)) {
    cancelElAnimations(backdrop);
    cancelElAnimations(panel);
    if (backdrop?.style) backdrop.style.pointerEvents = "";
    if (typeof onDone === "function") onDone();
    return;
  }
  cancelElAnimations(backdrop);
  cancelElAnimations(panel);
  let finished = false;
  /** @type {Animation | null} */
  let backdropAnim = null;
  /** @type {Animation | null} */
  let panelAnim = null;
  const finish = () => {
    if (finished) return;
    finished = true;
    try {
      if (typeof onDone === "function") onDone();
    } finally {
      try {
        backdropAnim?.cancel();
      } catch {}
      try {
        panelAnim?.cancel();
      } catch {}
      if (backdropAnim && elementAnimations.get(backdrop) === backdropAnim) {
        elementAnimations.delete(backdrop);
      }
      if (panelAnim && elementAnimations.get(panel) === panelAnim) {
        elementAnimations.delete(panel);
      }
      if (backdrop.style) backdrop.style.pointerEvents = "";
    }
  };
  backdrop.style.pointerEvents = "none";
  try {
    backdropAnim = backdrop.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: 165, easing: "ease-in", fill: "forwards" },
    );
    elementAnimations.set(backdrop, backdropAnim);
    panelAnim = panel.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateY(14px) scale(0.97)" },
      ],
      { duration: 165, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
    );
    elementAnimations.set(panel, panelAnim);
    panelAnim.addEventListener("finish", finish, { once: true });
    panelAnim.addEventListener("cancel", finish, { once: true });
    setTimeout(finish, 210);
  } catch {
    finish();
  }
}

/**
 * Directional grid sweep for bank/category/sub-tab switches.
 * Uses `fill: "backwards"` so zero residual transform traps fixed descendants.
 * @param {ParentNode | null | undefined} container
 * @param {number} [direction] positive sweeps in from right, negative from left
 * @param {string} [itemSelector]
 * @param {number} [maxItems]
 */
export function animateGridDirectionalSweep(
  container,
  direction = 1,
  itemSelector = ".triton-prog-cell",
  maxItems = 24,
) {
  if (!container || prefersReducedMotion() || typeof container.querySelectorAll !== "function") {
    return;
  }
  const items = container.querySelectorAll(itemSelector);
  const count = Math.min(items.length, maxItems);
  const dx = direction >= 0 ? 14 : -14;
  for (let i = 0; i < count; i++) {
    const el = items[i];
    if (!el || typeof el.animate !== "function") continue;
    const prev = elementAnimations.get(el);
    if (prev) {
      try {
        prev.cancel();
      } catch {}
    }
    const col = i % 4;
    const row = Math.floor(i / 4);
    const delay = Math.min(110, (row + col) * 11);
    try {
      const anim = el.animate(
        [
          { opacity: 0.01, transform: `translateX(${dx}px) scale(0.985)` },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: 195,
          delay,
          easing: EASE_OUT_QUINT,
          fill: "backwards",
        },
      );
      elementAnimations.set(el, anim);
    } catch {
      // Graceful no-op
    }
  }
}

/**
 * Directional fan-in for horizontal bank / instrument category strips.
 * @param {ParentNode | null | undefined} container
 * @param {number} [direction]
 * @param {string} [itemSelector]
 * @param {number} [maxItems]
 */
export function animateRibbonFan(
  container,
  direction = 1,
  itemSelector = ".triton-bank-card",
  maxItems = 12,
) {
  if (!container || prefersReducedMotion() || typeof container.querySelectorAll !== "function") {
    return;
  }
  const items = container.querySelectorAll(itemSelector);
  const count = Math.min(items.length, maxItems);
  const dx = direction >= 0 ? 12 : -12;
  for (let i = 0; i < count; i++) {
    const el = items[i];
    if (!el || typeof el.animate !== "function") continue;
    const prev = elementAnimations.get(el);
    if (prev) {
      try {
        prev.cancel();
      } catch {}
    }
    const delay = Math.min(120, i * 14);
    try {
      const anim = el.animate(
        [
          { opacity: 0.01, transform: `translateX(${dx}px)` },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: 185,
          delay,
          easing: EASE_OUT_QUINT,
          fill: "backwards",
        },
      );
      elementAnimations.set(el, anim);
    } catch {
      // Graceful no-op
    }
  }
}

/**
 * Bespoke entrance choreography for MAIN workstation sub-tabs
 * (BROWSE | EASY EDIT | IFX / MFX | ARP).
 * @param {ParentNode | null | undefined} screen
 * @param {string} tabId
 * @param {number} [direction]
 */
export function animateTritonSubTab(screen, tabId, direction = 1) {
  if (!screen || prefersReducedMotion() || typeof screen.querySelectorAll !== "function") {
    return;
  }
  const dx = direction >= 0 ? 16 : -16;

  if (tabId === "EASY") {
    const groups = screen.querySelectorAll(".easy-group-card");
    const count = Math.min(groups.length, 10);
    for (let i = 0; i < count; i++) {
      const el = groups[i];
      if (!el || typeof el.animate !== "function") continue;
      const prev = elementAnimations.get(el);
      if (prev) {
        try {
          prev.cancel();
        } catch {}
      }
      try {
        const anim = el.animate(
          [
            { opacity: 0.01, transform: `translateX(${dx}px)` },
            { opacity: 1, transform: "none" },
          ],
          {
            duration: 210,
            delay: Math.min(140, i * 42),
            easing: EASE_OUT_QUINT,
            fill: "backwards",
          },
        );
        elementAnimations.set(el, anim);
      } catch {}
    }
    animateSvgStrokeDraw(screen);
    return;
  }

  if (tabId === "IFX/MFX") {
    const slots = screen.querySelectorAll(".ifx-slot-card, .mfx-slot-card, .meq-slot-card");
    const count = Math.min(slots.length, 16);
    for (let i = 0; i < count; i++) {
      const el = slots[i];
      if (!el || typeof el.animate !== "function") continue;
      const prev = elementAnimations.get(el);
      if (prev) {
        try {
          prev.cancel();
        } catch {}
      }
      try {
        const anim = el.animate(
          [
            { opacity: 0.01, transform: "translateY(8px) scale(0.965)" },
            { opacity: 1, transform: "none" },
          ],
          {
            duration: 200,
            delay: Math.min(140, i * 14),
            easing: EASE_OUT_QUINT,
            fill: "backwards",
          },
        );
        elementAnimations.set(el, anim);
      } catch {}
    }
    return;
  }

  if (tabId === "ARP") {
    const box = screen.querySelector?.(".arp-setup-box");
    const arpDx = direction >= 0 ? 14 : -14;
    if (box && typeof box.animate === "function") {
      const prev = elementAnimations.get(box);
      if (prev) {
        try {
          prev.cancel();
        } catch {}
      }
      try {
        const anim = box.animate(
          [
            { opacity: 0.01, transform: `translateX(${arpDx}px)` },
            { opacity: 1, transform: "none" },
          ],
          { duration: 195, easing: EASE_OUT_QUINT, fill: "backwards" },
        );
        elementAnimations.set(box, anim);
      } catch {}
    }
    const cards = screen.querySelectorAll(".arp-setup-box .easy-slider-card");
    const count = Math.min(cards.length, 12);
    for (let i = 0; i < count; i++) {
      const el = cards[i];
      if (!el || typeof el.animate !== "function") continue;
      const prev = elementAnimations.get(el);
      if (prev) {
        try {
          prev.cancel();
        } catch {}
      }
      try {
        const anim = el.animate(
          [
            { opacity: 0.01, transform: "translateY(7px)" },
            { opacity: 1, transform: "none" },
          ],
          {
            duration: 190,
            delay: Math.min(140, i * 22),
            easing: EASE_OUT_QUINT,
            fill: "backwards",
          },
        );
        elementAnimations.set(el, anim);
      } catch {}
    }
    return;
  }

  // Default: BROWSER
  animateRibbonFan(screen, direction, ".triton-bank-card", 12);
  animateGridDirectionalSweep(screen, direction, ".triton-prog-cell", 24);
}

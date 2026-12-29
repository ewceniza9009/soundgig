// @ts-check
/**
 * Safe lazy-loaded Anime.js v4 motion helper for SoundGig Studio.
 *
 * Only used for control-plane visual choreography (modal entrances, drag-lift
 * springs, and FX SVG curve morphing on preset recall/reset). NEVER used on
 * keyboard notes, MIDI callbacks, live meters, or active finger drags.
 *
 * Lazy-imports `animejs` only in browser environments so Node/headless tests
 * and cold audio boot never execute DOM-only module initialization.
 */

/** @type {Promise<{ animate: any, spring: any } | null> | null} */
let animeModPromise = null;

/** @type {Map<string, { pause?: () => void, cancel?: () => void }>} */
const activeTweens = new Map();

function loadAnime() {
  if (typeof document === "undefined" || typeof requestAnimationFrame !== "function") {
    return Promise.resolve(null);
  }
  if (!animeModPromise) {
    animeModPromise = import("animejs")
      .then((mod) => (mod && typeof mod.animate === "function" ? mod : null))
      .catch(() => null);
  }
  return animeModPromise;
}

export function prefersReducedMotion() {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

export function preloadMotion() {
  void loadAnime();
}

/**
 * Crisp spring entrance for modals/dialogs.
 * @param {HTMLElement | null | undefined} el
 */
export function animateModalIn(el) {
  if (!el || prefersReducedMotion()) return;
  void loadAnime().then((mod) => {
    if (!mod || !el.isConnected) return;
    try {
      mod.animate(el, {
        opacity: [0, 1],
        scale: [0.95, 1],
        y: [8, 0],
        ease: mod.spring({ bounce: 0.18, duration: 260 }),
        onComplete: () => {
          if (el.style) el.style.transform = "";
        },
      });
    } catch {
      // Graceful no-op
    }
  });
}

/**
 * Subtle OLED LCD patch-title micro-reveal when the active program changes.
 * Cancels any in-flight LCD swap so rapid bank/rig stepping stays crisp.
 * @param {HTMLElement | null | undefined} el
 */
export function animateLcdSwap(el) {
  if (!el || !el.isConnected || prefersReducedMotion()) return;
  const prev = activeTweens.get("lcd-swap");
  if (prev) {
    try {
      if (typeof prev.cancel === "function") prev.cancel();
      else if (typeof prev.pause === "function") prev.pause();
    } catch {}
    activeTweens.delete("lcd-swap");
  }
  void loadAnime().then((mod) => {
    if (!mod || !el.isConnected) return;
    try {
      const anim = mod.animate(el, {
        opacity: [0.35, 1],
        y: [4, 0],
        duration: 180,
        ease: "outCubic",
        onComplete: () => {
          activeTweens.delete("lcd-swap");
          if (el.style) el.style.transform = "";
        },
      });
      activeTweens.set("lcd-swap", anim);
    } catch {
      // Graceful no-op
    }
  });
}

/**
 * Tactile spring lift for floating drag-and-drop card ghosts.
 * @param {HTMLElement | null | undefined} el
 */
export function animateDragLift(el) {
  if (!el || prefersReducedMotion()) return;
  void loadAnime().then((mod) => {
    if (!mod || !el.isConnected) return;
    try {
      mod.animate(el, {
        scale: [0.98, 1.04],
        duration: 140,
        ease: mod.spring({ bounce: 0.28, duration: 200 }),
      });
    } catch {
      // Graceful no-op
    }
  });
}

/**
 * Smoothly morphs a map of numeric FX SVG parameters on preset recall or reset.
 * Cancels any previous tween for the same `key` so rapid switches stay clean.
 * @param {string} key
 * @param {Record<string, number>} fromMap
 * @param {Record<string, number>} toMap
 * @param {(vals: Record<string, number>) => void} onFrame
 * @param {number} [durationMs]
 */
export function animateNumericValues(key, fromMap, toMap, onFrame, durationMs = 190) {
  const prev = activeTweens.get(key);
  if (prev) {
    try {
      if (typeof prev.cancel === "function") prev.cancel();
      else if (typeof prev.pause === "function") prev.pause();
    } catch {}
    activeTweens.delete(key);
  }

  if (prefersReducedMotion() || typeof document === "undefined" || typeof requestAnimationFrame !== "function") {
    onFrame({ ...toMap });
    return;
  }

  let changed = false;
  for (const k of Object.keys(toMap)) {
    if (Math.abs((toMap[k] ?? 0) - (fromMap[k] ?? 0)) > 1e-4) {
      changed = true;
      break;
    }
  }
  if (!changed) {
    onFrame({ ...toMap });
    return;
  }

  // Render target immediately if anime hasn't loaded yet, otherwise morph smoothly
  void loadAnime().then((mod) => {
    if (!mod) {
      onFrame({ ...toMap });
      return;
    }
    const state = { ...fromMap };
    try {
      const anim = mod.animate(state, {
        ...toMap,
        duration: durationMs,
        ease: "outCubic",
        onUpdate: () => {
          onFrame(state);
        },
        onComplete: () => {
          activeTweens.delete(key);
          onFrame({ ...toMap });
        },
      });
      activeTweens.set(key, anim);
    } catch {
      onFrame({ ...toMap });
    }
  });
}

// @ts-check

/**
 * Lightweight zero-dependency typed UI state store for high-churn SoundGig Studio
 * surfaces (Setlist modal, Media Deck folders/track linking, Portrait Player).
 *
 * @template {Record<string, unknown>} T
 */
export class UiStore {
  /** @type {T} */
  #state;
  /** @type {Readonly<T>} */
  #initial;
  /** @type {Set<(next: Readonly<T>, prev: Readonly<T>) => void>} */
  #listeners = new Set();

  /**
   * @param {T} initialState
   */
  constructor(initialState) {
    this.#initial = Object.freeze({ ...initialState });
    this.#state = { ...initialState };
  }

  /**
   * Returns a shallow-frozen snapshot of the current state.
   * @returns {Readonly<T>}
   */
  get() {
    return Object.freeze({ ...this.#state });
  }

  /**
   * Merges a partial patch into state and notifies subscribers only if at least
   * one key changed (strict `Object.is` comparison).
   * @param {Partial<T>} patch
   * @returns {boolean} true if state changed
   */
  set(patch) {
    let changed = false;
    const prev = this.get();
    /** @type {T} */
    const next = { ...this.#state };
    for (const key of Object.keys(patch)) {
      const k = /** @type {keyof T} */ (key);
      if (!Object.is(this.#state[k], patch[k])) {
        next[k] = /** @type {T[keyof T]} */ (patch[k]);
        changed = true;
      }
    }
    if (!changed) return false;
    this.#state = next;
    const frozenNext = this.get();
    for (const fn of this.#listeners) {
      fn(frozenNext, prev);
    }
    return true;
  }

  /**
   * Functional updater helper.
   * @param {(current: Readonly<T>) => Partial<T>} updater
   * @returns {boolean}
   */
  update(updater) {
    return this.set(updater(this.get()));
  }

  /**
   * Subscribes to state changes and returns an unsubscribe function.
   * @param {(next: Readonly<T>, prev: Readonly<T>) => void} listener
   * @returns {() => void}
   */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Resets store back to initial state.
   * @returns {boolean}
   */
  reset() {
    return this.set({ ...this.#initial });
  }
}

/**
 * @typedef {"chart" | "rig"} SetlistEditTab
 * @typedef {{
 *   isOpen: boolean,
 *   editMode: boolean,
 *   activeTab: SetlistEditTab,
 *   activeSongIndex: number,
 *   isGeneratingAi: boolean,
 * }} SetlistUiState
 */

/**
 * Creates a typed UI store for the Live Setlist modal.
 * @param {Partial<SetlistUiState>} [overrides]
 * @returns {UiStore<SetlistUiState>}
 */
export function createSetlistUiStore(overrides = {}) {
  return new UiStore({
    isOpen: false,
    editMode: false,
    activeTab: "chart",
    activeSongIndex: 0,
    isGeneratingAi: false,
    ...overrides,
  });
}

/**
 * @typedef {"all" | "backing" | "songs"} PlaylistFolder
 * @typedef {{
 *   activeFolder: PlaylistFolder,
 *   portraitExpanded: boolean,
 *   linkedTrackId: string | null,
 * }} MediaDeckUiState
 */

/**
 * Creates a typed UI store for the Media Deck & Portrait Player.
 * @param {Partial<MediaDeckUiState>} [overrides]
 * @returns {UiStore<MediaDeckUiState>}
 */
export function createMediaDeckUiStore(overrides = {}) {
  return new UiStore({
    activeFolder: "all",
    portraitExpanded: false,
    linkedTrackId: null,
    ...overrides,
  });
}

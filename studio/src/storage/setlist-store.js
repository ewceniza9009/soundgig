// @ts-check
/**
 * Ordered Live Gig Setlist & Song Notes Store.
 *
 * Persists ordered songs with Registration Bank/Slot links, target BPM,
 * semitone Transpose, and plain-text chord/performance notes.
 */

export const SETLIST_STORAGE_KEY = "soundgig_setlist_v2";
export const MAX_SETLIST_SONGS = 64;

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   bank: string,
 *   slot: number,
 *   bpm: number | null,
 *   transpose: number,
 *   notes: string
 * }} SetlistSong
 */

/**
 * @param {Storage | null} [storage]
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

/**
 * @param {unknown} raw
 * @param {number} idx
 * @returns {SetlistSong | null}
 */
export function normalizeSetlistSong(raw, idx = 0) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  const title = String(r.title || "").trim().slice(0, 120);
  if (!title) return null;
  const bankRaw = String(r.bank || "A").toUpperCase();
  const bank = ["A", "B", "C", "D"].includes(bankRaw) ? bankRaw : "A";
  const slotNum = Math.trunc(Number(r.slot) || 1);
  const slot = Math.max(1, Math.min(8, slotNum));
  const bpmNum = Number(r.bpm);
  const bpm =
    Number.isFinite(bpmNum) && bpmNum >= 40 && bpmNum <= 240
      ? Math.round(bpmNum)
      : null;
  const trNum = Math.trunc(Number(r.transpose) || 0);
  const transpose = Math.max(-6, Math.min(6, trNum));
  const notes = String(r.notes || "").slice(0, 2000);
  const id =
    typeof r.id === "string" && r.id.trim().length > 0
      ? r.id.trim().slice(0, 64)
      : `song_${Date.now()}_${idx}`;
  return { id, title, bank, slot, bpm, transpose, notes };
}

export class SetlistStore {
  /**
   * @param {Storage | null} [storage]
   */
  constructor(storage) {
    this._storage = storage;
    this.activeIndex = 0;
    /** @type {SetlistSong[]} */
    this.songs = this.load();
  }

  /**
   * @returns {SetlistSong[]}
   */
  load() {
    const store = resolveStorage(this._storage);
    if (!store) return [];
    try {
      const raw = store.getItem(SETLIST_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      /** @type {SetlistSong[]} */
      const out = [];
      for (let i = 0; i < parsed.length && out.length < MAX_SETLIST_SONGS; i++) {
        const song = normalizeSetlistSong(parsed[i], i);
        if (song) out.push(song);
      }
      return out;
    } catch {
      return [];
    }
  }

  save() {
    const store = resolveStorage(this._storage);
    if (!store) return false;
    try {
      store.setItem(SETLIST_STORAGE_KEY, JSON.stringify(this.songs));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * @param {Partial<SetlistSong>} draft
   * @returns {SetlistSong | null}
   */
  addSong(draft) {
    if (this.songs.length >= MAX_SETLIST_SONGS) return null;
    const song = normalizeSetlistSong(
      {
        id: `song_${Date.now()}_${this.songs.length}`,
        ...draft,
      },
      this.songs.length,
    );
    if (!song) return null;
    this.songs.push(song);
    this.activeIndex = this.songs.length - 1;
    this.save();
    return song;
  }

  /**
   * @param {string} id
   * @param {Partial<SetlistSong>} patch
   */
  updateSong(id, patch) {
    const idx = this.songs.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    const updated = normalizeSetlistSong({ ...this.songs[idx], ...patch, id }, idx);
    if (!updated) return null;
    this.songs[idx] = updated;
    this.save();
    return updated;
  }

  /**
   * @param {string} id
   */
  removeSong(id) {
    const idx = this.songs.findIndex((s) => s.id === id);
    if (idx === -1) return false;
    this.songs.splice(idx, 1);
    if (this.activeIndex >= this.songs.length) {
      this.activeIndex = Math.max(0, this.songs.length - 1);
    }
    this.save();
    return true;
  }

  /**
   * @param {string} id
   * @param {-1 | 1} delta
   */
  moveSong(id, delta) {
    const idx = this.songs.findIndex((s) => s.id === id);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= this.songs.length) return false;
    const [item] = this.songs.splice(idx, 1);
    this.songs.splice(nextIdx, 0, item);
    if (this.activeIndex === idx) this.activeIndex = nextIdx;
    else if (this.activeIndex === nextIdx) this.activeIndex = idx;
    this.save();
    return true;
  }

  /**
   * @param {-1 | 1} delta
   * @returns {SetlistSong | null}
   */
  step(delta) {
    if (this.songs.length === 0) return null;
    this.activeIndex =
      (this.activeIndex + delta + this.songs.length) % this.songs.length;
    return this.songs[this.activeIndex];
  }

  /**
   * @returns {SetlistSong | null}
   */
  getActiveSong() {
    if (this.songs.length === 0) return null;
    const clamped = Math.max(0, Math.min(this.songs.length - 1, this.activeIndex));
    this.activeIndex = clamped;
    return this.songs[clamped];
  }
}

export const setlistStore = new SetlistStore();

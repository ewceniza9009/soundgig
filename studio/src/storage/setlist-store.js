// @ts-check
/**
 * Ordered Live Gig Setlist & Song Notes Store.
 *
 * Persists ordered songs with Registration Bank/Slot links, target BPM,
 * semitone Transpose, and plain-text chord/performance notes.
 */

import { escapeHtml } from "../utils/escape-html.js";

export const SETLIST_STORAGE_KEY = "soundgig_setlist_v2";
export const MAX_SETLIST_SONGS = 64;

/**
 * Safely format plain-text song notes / chord charts into stage-readable HTML.
 * Escapes all user text before wrapping recognized section headers and cue lines.
 * @param {string} raw
 * @returns {string}
 */
export function formatSetlistNotesHtml(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return `<div class="setlist-reader-empty">No song notes yet — switch to EDIT to add chords, cues, or structure.</div>`;
  }

  const lines = text.split(/\r?\n/);
  return lines
    .map((line, lineIndex) => {
      const trimmed = line.trim();
      if (!trimmed) return `<div class="setlist-note-spacer"></div>`;
      if (/^\[[^\]]{1,40}\]$/.test(trimmed)) {
        return `<div class="setlist-note-section" data-line-index="${lineIndex}">${escapeHtml(trimmed.slice(1, -1))}</div>`;
      }
      if (/^(cue|note|patch|rig|tip)\s*:/i.test(trimmed)) {
        return `<div class="setlist-note-cue" data-line-index="${lineIndex}">${escapeHtml(trimmed)}</div>`;
      }
      return `<div class="setlist-note-line" data-line-index="${lineIndex}">${escapeHtml(line)}</div>`;
    })
    .join("");
}

/**
 * Builds a tap-to-jump section timeline and ordered cue list from stage notes.
 * @param {string} raw
 * @returns {{ sections: Array<{ label: string, line: number }>, cues: Array<{ text: string, line: number }> }}
 */
export function buildSetlistTimeline(raw) {
  const sections = [];
  const cues = [];
  const lines = String(raw || "").split(/\r?\n/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    const section = trimmed.match(/^\[([^\]]{1,40})\]$/);
    if (section) {
      sections.push({ label: section[1], line: index });
      return;
    }
    const cue = trimmed.match(/^cue\s*:\s*(.+)$/i);
    if (cue) {
      cues.push({ text: cue[1].trim(), line: index });
    }
  });
  return { sections, cues };
}

const SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NOTES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
/** @type {Record<string, number>} */
const NOTE_INDEX = {
  C: 0, "B#": 0,
  "C#": 1, Db: 1,
  D: 2,
  "D#": 3, Eb: 3,
  E: 4, Fb: 4,
  F: 5, "E#": 5,
  "F#": 6, Gb: 6,
  G: 7,
  "G#": 8, Ab: 8,
  A: 9,
  "A#": 10, Bb: 10,
  B: 11, Cb: 11,
};

const CHORD_TOKEN_RE =
  /^([A-G][#b]?)((?:maj|min|m|M|dim|aug|sus|add)?\d*(?:[#b]\d+)*)(?:\/([A-G][#b]?))?$/;
const SEPARATOR_TOKEN_RE = /^(\|+|-+|–+|—+|\/+|%|\(?\d+x\)?|,|\.|;|:)$/i;

/**
 * @param {string} note
 * @param {number} semitones
 * @returns {string}
 */
function transposeNoteName(note, semitones) {
  const idx = NOTE_INDEX[note];
  if (idx === undefined) return note;
  const nextIdx = ((idx + semitones) % 12 + 12) % 12;
  const scale = note.includes("b") ? FLAT_NOTES : SHARP_NOTES;
  return scale[nextIdx];
}

/**
 * Transpose chord lines (including slash chords) in a stage chord chart.
 * Leaves section headers `[SECTION]`, cue/patch/tip lines, and lyric lines untouched.
 * @param {string} raw
 * @param {number} semitones
 * @returns {string}
 */
export function transposeChartText(raw, semitones) {
  const text = String(raw || "");
  const shift = Math.trunc(Number(semitones) || 0);
  if (!text || shift === 0) return text;

  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (/^\[[^\]]{1,40}\]$/.test(trimmed)) return line;
      if (/^(cue|note|patch|rig|tip)\s*:/i.test(trimmed)) return line;

      // Preserve trailing parenthetical performance notes, e.g. "(2x, soft EP swells)"
      const tailMatch = line.match(/(\s*\([^)]*\)\s*)$/);
      const tail = tailMatch ? tailMatch[1] : "";
      const head = tail ? line.slice(0, line.length - tail.length) : line;
      const chunks = head.match(/(\s+|\S+)/g);
      if (!chunks) return line;

      let chordCount = 0;
      let nonChordCount = 0;
      let hasBar = false;
      let onlyLoneA = true;

      for (const chunk of chunks) {
        if (/^\s+$/.test(chunk)) continue;
        if (chunk.includes("|")) hasBar = true;
        if (SEPARATOR_TOKEN_RE.test(chunk)) continue;
        const m = chunk.match(CHORD_TOKEN_RE);
        if (m) {
          chordCount += 1;
          if (chunk !== "A") onlyLoneA = false;
        } else {
          nonChordCount += 1;
        }
      }

      if (chordCount === 0 || nonChordCount > 0 || (onlyLoneA && !hasBar)) {
        return line;
      }

      const transposedHead = chunks
        .map((chunk) => {
          if (/^\s+$/.test(chunk) || SEPARATOR_TOKEN_RE.test(chunk)) return chunk;
          const m = chunk.match(CHORD_TOKEN_RE);
          if (!m) return chunk;
          const [, root, suffix, bass] = m;
          const nextRoot = transposeNoteName(root, shift);
          const nextBass = bass ? `/${transposeNoteName(bass, shift)}` : "";
          return `${nextRoot}${suffix}${nextBass}`;
        })
        .join("");
      return `${transposedHead}${tail}`;
    })
    .join("\n");
}

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   key: string,
 *   bank: string,
 *   slot: number,
 *   patchId: string,
 *   patchName: string,
 *   backingTrackId: string,
 *   backingTrackName: string,
 *   bpm: number | null,
 *   transpose: number,
 *   notes: string,
 *   fxPreset: string,
 *   fxSnapshot: Record<string, unknown> | null,
 *   splitPresetId: string,
 *   clickEnabled: boolean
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
  const key = String(r.key || "").trim().slice(0, 12);
  const bankRaw = String(r.bank || "A").toUpperCase();
  const bank = ["A", "B", "C", "D"].includes(bankRaw) ? bankRaw : "A";
  const slotNum = Math.trunc(Number(r.slot) || 1);
  const slot = Math.max(1, Math.min(8, slotNum));
  const patchId =
    typeof r.patchId === "string" ? r.patchId.trim().slice(0, 128) : "";
  const patchName =
    typeof r.patchName === "string" ? r.patchName.trim().slice(0, 80) : "";
  const backingTrackId =
    typeof r.backingTrackId === "string" ? r.backingTrackId.trim().slice(0, 128) : "";
  const backingTrackName =
    typeof r.backingTrackName === "string" ? r.backingTrackName.trim().slice(0, 120) : "";
  const bpmNum = Number(r.bpm);
  const bpm =
    Number.isFinite(bpmNum) && bpmNum >= 40 && bpmNum <= 240
      ? Math.round(bpmNum)
      : null;
  const trNum = Math.trunc(Number(r.transpose) || 0);
  const transpose = Math.max(-6, Math.min(6, trNum));
  const notes = String(r.notes || "").slice(0, 4000);
  const fxPreset =
    typeof r.fxPreset === "string" ? r.fxPreset.trim().slice(0, 64) : "";
  /** @type {Record<string, unknown> | null} */
  let fxSnapshot = null;
  if (r.fxSnapshot && typeof r.fxSnapshot === "object" && !Array.isArray(r.fxSnapshot)) {
    try {
      const serialized = JSON.stringify(r.fxSnapshot);
      if (serialized.length <= 16384) {
        fxSnapshot = /** @type {Record<string, unknown>} */ (JSON.parse(serialized));
      }
    } catch {
      fxSnapshot = null;
    }
  }
  const splitPresetId =
    typeof r.splitPresetId === "string" ? r.splitPresetId.trim().slice(0, 96) : "";
  const clickEnabled = Boolean(r.clickEnabled);
  const id =
    typeof r.id === "string" && r.id.trim().length > 0
      ? r.id.trim().slice(0, 64)
      : `song_${Date.now()}_${idx}`;
  return {
    id,
    title,
    key,
    bank,
    slot,
    patchId,
    patchName,
    backingTrackId,
    backingTrackName,
    bpm,
    transpose,
    notes,
    fxPreset,
    fxSnapshot,
    splitPresetId,
    clickEnabled,
  };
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
   * Reorder a song directly from sourceId's position to targetId's position.
   * Preserves which song is currently active.
   * @param {string} sourceId
   * @param {string} targetId
   */
  reorderSong(sourceId, targetId) {
    if (!sourceId || !targetId || sourceId === targetId) return false;
    const fromIdx = this.songs.findIndex((s) => s.id === sourceId);
    const toIdx = this.songs.findIndex((s) => s.id === targetId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return false;
    const activeId = this.songs[this.activeIndex]?.id || null;
    const [item] = this.songs.splice(fromIdx, 1);
    this.songs.splice(toIdx, 0, item);
    if (activeId) {
      const nextActive = this.songs.findIndex((s) => s.id === activeId);
      if (nextActive !== -1) this.activeIndex = nextActive;
    }
    this.save();
    return true;
  }

  /**
   * Duplicate an existing song right below it in the setlist.
   * @param {string} id
   * @returns {SetlistSong | null}
   */
  duplicateSong(id) {
    if (this.songs.length >= MAX_SETLIST_SONGS) return null;
    const idx = this.songs.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    const src = this.songs[idx];
    const copy = normalizeSetlistSong(
      {
        ...src,
        id: `song_${Date.now()}_${this.songs.length}`,
        title: `${src.title} (Copy)`.slice(0, 120),
      },
      this.songs.length,
    );
    if (!copy) return null;
    this.songs.splice(idx + 1, 0, copy);
    this.activeIndex = idx + 1;
    this.save();
    return copy;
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

  /**
   * Serialize the current setlist to a portable JSON string.
   * @returns {string}
   */
  exportJson() {
    return JSON.stringify(
      {
        format: "soundgig-setlist",
        version: 1,
        exportedAt: new Date().toISOString(),
        songs: this.songs,
      },
      null,
      2,
    );
  }

  /**
   * Validate and import a setlist JSON payload (either `{ songs: [...] }` or `[...]`).
   * @param {string} rawText
   * @param {{ mode?: "replace" | "append" }} [opts]
   * @returns {{ ok: boolean, count?: number, error?: string }}
   */
  importJson(rawText, opts = {}) {
    if (typeof rawText !== "string" || !rawText.trim()) {
      return { ok: false, error: "Empty setlist file." };
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, error: "Invalid JSON file." };
    }
    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.songs)
        ? parsed.songs
        : null;
    if (!rawList) {
      return { ok: false, error: "Setlist JSON must contain a songs array." };
    }
    const normalized = rawList
      .slice(0, MAX_SETLIST_SONGS)
      .map((item, idx) => normalizeSetlistSong(item, idx))
      .filter(Boolean);
    if (normalized.length === 0) {
      return { ok: false, error: "No valid songs found in setlist file." };
    }
    if (opts.mode === "append") {
      const merged = [...this.songs, ...normalized].slice(0, MAX_SETLIST_SONGS);
      this.songs = merged;
    } else {
      this.songs = normalized;
      this.activeIndex = 0;
    }
    this.save();
    return { ok: true, count: normalized.length };
  }
}

export const setlistStore = new SetlistStore();

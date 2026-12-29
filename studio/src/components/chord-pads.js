/**
 * Workstation Chord Harmony & Trigger Bank
 * - BASIC CHORDS (LEARN): all 12 major + all 12 minor triads starting keyboard
 * - 12-pad voicing banks across 10 authentic musical genres
 * (Worship Ballad, Neo-Soul, Gospel Praise, 90s R&B, Jazz Fusion, Pop Anthems, City Pop, Lofi Chill, Latin Bossa, Synthwave)
 * with single laptop keys (1-12) or touch.
 */

import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { audioCore as _audioCore } from "../audio/audio-core.js";
import { escapeHtml, escapeAttr } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";
import { animateGridRipple, animatePadRecoil } from "../utils/motion.js";

const PITCH_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

/**
 * Formats a MIDI note array as unique ascending pitch-class names (e.g. "C · E · G").
 * @param {number[]} notes
 */
export function formatChordVoicing(notes) {
  if (!Array.isArray(notes) || notes.length === 0) return "";
  const seen = new Set();
  const out = [];
  for (const n of notes) {
    if (!Number.isFinite(n)) continue;
    const pc = PITCH_NAMES[((Math.round(n) % 12) + 12) % 12];
    if (!seen.has(pc)) {
      seen.add(pc);
      out.push(pc);
      if (out.length >= 5) break;
    }
  }
  return out.join(" · ");
}

/**
 * Separates inline note spellings like "C Maj (C E G)" from true chord symbols like "Em7(9)".
 * @param {string} rawName
 */
export function parseChordDisplay(rawName) {
  const name = String(rawName || "").trim();
  const match = name.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (match) {
    const insideTokens = match[2].trim().split(/\s+/);
    if (
      insideTokens.length >= 2 &&
      insideTokens.every((t) => /^[A-G][#b]?$/i.test(t))
    ) {
      return {
        symbol: match[1].trim(),
        sub: insideTokens.join(" · "),
      };
    }
  }
  return { symbol: name, sub: null };
}

/**
 * Classifies chord quality for subtle harmonic color coding ("major" | "minor" | "dom").
 * @param {string} rawName
 */
export function classifyChordQuality(rawName) {
  const s = String(rawName || "").trim();
  if (/\bMin\b|dim|m7\(b5\)|^[A-G][#b]?m(?!aj)/i.test(s)) {
    return "minor";
  }
  if (/alt|sus|[A-G][#b]?(?:7|9|11|13)(?!.*maj)/i.test(s)) {
    return "dom";
  }
  return "major";
}

export const CHORD_GENRES = [
  { id: "basic_chords", name: "BASIC CHORDS (LEARN)", icon: "piano" },
  { id: "worship_ballad", name: "WORSHIP & BALLAD", icon: "spark" },
  { id: "neo_soul", name: "NEO-SOUL", icon: "layers" },
  { id: "gospel_praise", name: "GOSPEL PRAISE", icon: "music" },
  { id: "rnb_90s", name: "90s R&B & SOUL", icon: "mic" },
  { id: "jazz_fusion", name: "JAZZ FUSION", icon: "wind" },
  { id: "pop_anthems", name: "POP & ANTHEMS", icon: "zap" },
  { id: "city_pop", name: "CITY POP", icon: "disc" },
  { id: "lofi_chill", name: "LO-FI CHILL", icon: "headphones" },
  { id: "latin_bossa", name: "LATIN BOSSA", icon: "leaf" },
  { id: "synthwave_retro", name: "80s SYNTHWAVE", icon: "synth" },
];

export const CHORD_BANKS = {
  // 🌱 BASIC CHORDS (LEARN) - every major & minor chord for all 12 notes
  basic_chords: [
    { name: "C Maj (C E G)", notes: [36, 48, 52, 55], key: "1" },
    { name: "C Min (C Eb G)", notes: [36, 48, 51, 55], key: "2" },
    { name: "C# Maj (C# F G#)", notes: [37, 49, 53, 56], key: "3" },
    { name: "C# Min (C# E G#)", notes: [37, 49, 52, 56], key: "4" },
    { name: "D Maj (D F# A)", notes: [38, 50, 54, 57], key: "5" },
    { name: "D Min (D F A)", notes: [38, 50, 53, 57], key: "6" },
    { name: "D# Maj (D# G A#)", notes: [39, 51, 55, 58], key: "7" },
    { name: "D# Min (D# F# A#)", notes: [39, 51, 54, 58], key: "8" },
    { name: "E Maj (E G# B)", notes: [40, 52, 56, 59], key: "9" },
    { name: "E Min (E G B)", notes: [40, 52, 55, 59], key: "10" },
    { name: "F Maj (F A C)", notes: [41, 53, 57, 60], key: "11" },
    { name: "F Min (F Ab C)", notes: [41, 53, 56, 60], key: "12" },
    { name: "F# Maj (F# A# C#)", notes: [42, 54, 58, 61], key: "13" },
    { name: "F# Min (F# A C#)", notes: [42, 54, 57, 61], key: "14" },
    { name: "G Maj (G B D)", notes: [43, 55, 59, 62], key: "15" },
    { name: "G Min (G Bb D)", notes: [43, 55, 58, 62], key: "16" },
    { name: "G# Maj (G# C D#)", notes: [44, 56, 60, 63], key: "17" },
    { name: "G# Min (G# B D#)", notes: [44, 56, 59, 63], key: "18" },
    { name: "A Maj (A C# E)", notes: [45, 57, 61, 64], key: "19" },
    { name: "A Min (A C E)", notes: [45, 57, 60, 64], key: "20" },
    { name: "A# Maj (A# D F)", notes: [46, 58, 62, 65], key: "21" },
    { name: "A# Min (A# C# F)", notes: [46, 58, 61, 65], key: "22" },
    { name: "B Maj (B D# F#)", notes: [47, 59, 63, 66], key: "23" },
    { name: "B Min (B D F#)", notes: [47, 59, 62, 66], key: "24" },
  ],
  worship_ballad: [
    { name: "D2 (add9)", notes: [38, 50, 57, 62, 64, 69], key: "1" },
    { name: "G/B", notes: [35, 47, 55, 59, 62, 67], key: "2" },
    { name: "A/C#", notes: [37, 49, 57, 61, 64, 69], key: "3" },
    { name: "Bm7", notes: [35, 47, 54, 59, 62, 66], key: "4" },
    { name: "Gmaj9", notes: [43, 50, 55, 59, 62, 66], key: "5" },
    { name: "D/F#", notes: [42, 49, 54, 57, 62, 66], key: "6" },
    { name: "Em7(9)", notes: [40, 47, 52, 55, 59, 62], key: "7" },
    { name: "A9sus4", notes: [45, 52, 57, 62, 64, 69], key: "8" },
    { name: "Bm7(add11)", notes: [35, 47, 52, 57, 59, 64], key: "9" },
    { name: "G(add2)", notes: [43, 50, 55, 59, 62, 64], key: "10" },
    { name: "A7sus4", notes: [45, 52, 55, 57, 62, 64], key: "11" },
    { name: "Em11", notes: [40, 47, 54, 57, 62, 64], key: "12" },
  ],
  neo_soul: [
    { name: "Cmaj9", notes: [36, 48, 55, 59, 62, 64], key: "1" },
    { name: "Am11", notes: [45, 52, 55, 60, 62, 67], key: "2" },
    { name: "Dm9", notes: [38, 50, 57, 60, 64, 65], key: "3" },
    { name: "G13sus", notes: [43, 53, 55, 59, 64, 67], key: "4" },
    { name: "Em9", notes: [40, 52, 59, 62, 66, 67], key: "5" },
    { name: "Fmaj7#11", notes: [41, 53, 60, 64, 65, 71], key: "6" },
    { name: "E7(#9)", notes: [40, 52, 58, 62, 67, 75], key: "7" },
    { name: "Abmaj9", notes: [44, 51, 55, 58, 60, 63], key: "8" },
    { name: "C#m7(9)", notes: [37, 49, 52, 56, 59, 63], key: "9" },
    { name: "F#m9", notes: [42, 49, 54, 57, 61, 64], key: "10" },
    { name: "Gmaj13", notes: [43, 47, 55, 59, 62, 66], key: "11" },
    { name: "Dbmaj9", notes: [37, 49, 53, 56, 60, 63], key: "12" },
  ],
  gospel_praise: [
    { name: "Db2 (add9)", notes: [37, 49, 56, 61, 63, 68], key: "1" },
    { name: "Bbm9", notes: [46, 53, 56, 60, 65, 68], key: "2" },
    { name: "Gbmaj9", notes: [42, 49, 54, 58, 61, 65], key: "3" },
    { name: "Ab7(b9)", notes: [44, 52, 56, 59, 62, 66], key: "4" },
    { name: "Ebm11", notes: [39, 51, 58, 61, 64, 68], key: "5" },
    { name: "Fm7", notes: [41, 53, 60, 63, 68, 72], key: "6" },
    { name: "Bb7alt", notes: [46, 52, 56, 62, 67, 70], key: "7" },
    { name: "Eb9sus", notes: [39, 51, 58, 61, 65, 70], key: "8" },
    { name: "Ebm9", notes: [39, 51, 54, 58, 61, 65], key: "9" },
    { name: "Abmaj7#11", notes: [44, 51, 55, 58, 62, 67], key: "10" },
    { name: "Fm9", notes: [41, 48, 53, 56, 60, 63], key: "11" },
    { name: "C7(b9)", notes: [36, 48, 55, 58, 61, 65], key: "12" },
  ],
  rnb_90s: [
    { name: "F#m9", notes: [42, 49, 54, 57, 61, 64], key: "1" },
    { name: "B13sus", notes: [35, 47, 54, 57, 61, 66], key: "2" },
    { name: "Emaj9", notes: [40, 47, 51, 54, 59, 63], key: "3" },
    { name: "C#m11", notes: [37, 49, 56, 59, 63, 66], key: "4" },
    { name: "Amaj9", notes: [45, 52, 56, 59, 63, 68], key: "5" },
    { name: "G#m7", notes: [44, 51, 54, 59, 63, 66], key: "6" },
    { name: "F#m11", notes: [42, 49, 52, 56, 61, 64], key: "7" },
    { name: "B7(b13)", notes: [47, 55, 57, 63, 67, 71], key: "8" },
    { name: "Fmaj7", notes: [41, 53, 57, 60, 64], key: "9" },
    { name: "Dm9", notes: [38, 50, 57, 60, 64, 65], key: "10" },
    { name: "Dbmaj7", notes: [37, 49, 53, 56, 60, 63], key: "11" },
    { name: "C#m7", notes: [37, 49, 52, 56, 59], key: "12" },
  ],
  jazz_fusion: [
    { name: "Fmaj9#11", notes: [41, 48, 55, 60, 64, 65, 71], key: "1" },
    { name: "D7alt", notes: [38, 50, 56, 60, 64, 68], key: "2" },
    { name: "Gm11", notes: [43, 50, 53, 57, 62, 65], key: "3" },
    { name: "C13(b9)", notes: [36, 48, 55, 58, 62, 65, 69], key: "4" },
    { name: "Am9", notes: [45, 52, 55, 59, 64, 67], key: "5" },
    { name: "Ab7#11", notes: [44, 50, 56, 62, 66, 70], key: "6" },
    { name: "Dbmaj9", notes: [37, 49, 56, 60, 63, 68], key: "7" },
    { name: "C7alt", notes: [48, 54, 58, 62, 66, 70], key: "8" },
    { name: "Em11", notes: [40, 52, 55, 59, 62, 66], key: "9" },
    { name: "Gb7(#11)", notes: [42, 49, 55, 58, 62, 67], key: "10" },
    { name: "Bmaj7#11", notes: [35, 47, 51, 54, 59, 66], key: "11" },
    { name: "Cmaj7#11", notes: [36, 48, 55, 59, 62, 64], key: "12" },
  ],
  pop_anthems: [
    { name: "C (I)", notes: [36, 48, 55, 60, 64, 67], key: "1" },
    { name: "G/B (V)", notes: [35, 47, 55, 59, 62, 67], key: "2" },
    { name: "Am7 (vi)", notes: [45, 52, 57, 60, 64, 67], key: "3" },
    { name: "Fadd9 (IV)", notes: [41, 48, 53, 57, 60, 67], key: "4" },
    { name: "Em7 (iii)", notes: [40, 47, 52, 55, 59, 64], key: "5" },
    { name: "Dm7 (ii)", notes: [38, 50, 57, 60, 65, 69], key: "6" },
    { name: "Gsus4", notes: [43, 50, 55, 60, 62, 67], key: "7" },
    { name: "G7 (V7)", notes: [43, 50, 53, 59, 62, 67], key: "8" },
    { name: "C/E (I6)", notes: [40, 48, 55, 60, 64], key: "9" },
    { name: "D (II)", notes: [38, 50, 57, 62, 66, 69], key: "10" },
    { name: "Bb (IV-bVI)", notes: [34, 46, 53, 58, 62, 65], key: "11" },
    { name: "F#m (iii)", notes: [42, 54, 57, 61, 66], key: "12" },
  ],
  city_pop: [
    { name: "Fmaj7", notes: [41, 48, 53, 57, 60, 64], key: "1" },
    { name: "E7(b9)", notes: [40, 47, 52, 56, 59, 65], key: "2" },
    { name: "Am9", notes: [45, 52, 55, 59, 64, 67], key: "3" },
    { name: "Gm7-C7", notes: [43, 50, 53, 58, 62, 67], key: "4" },
    { name: "Dm9", notes: [38, 50, 57, 60, 64, 67], key: "5" },
    { name: "G13", notes: [43, 50, 53, 57, 62, 65], key: "6" },
    { name: "Em7", notes: [40, 47, 52, 55, 59, 62], key: "7" },
    { name: "A7alt", notes: [45, 51, 55, 61, 65, 69], key: "8" },
    { name: "C7sus", notes: [36, 48, 55, 58, 62, 65], key: "9" },
    { name: "F#m11", notes: [42, 49, 54, 57, 61, 64], key: "10" },
    { name: "D7(add9)", notes: [38, 50, 54, 57, 62, 64], key: "11" },
    { name: "Bb13", notes: [46, 53, 57, 60, 65, 69], key: "12" },
  ],
  lofi_chill: [
    { name: "Ebmaj9", notes: [39, 46, 51, 55, 58, 62], key: "1" },
    { name: "Cm11", notes: [36, 48, 55, 58, 62, 65, 70], key: "2" },
    { name: "Fm9", notes: [41, 48, 51, 55, 58, 63], key: "3" },
    { name: "Bb13sus", notes: [46, 53, 56, 60, 65, 68], key: "4" },
    { name: "Gm7", notes: [43, 50, 53, 58, 62, 65], key: "5" },
    { name: "Abmaj7#11", notes: [44, 51, 55, 58, 62, 67], key: "6" },
    { name: "G7(#9)", notes: [43, 49, 53, 58, 66, 70], key: "7" },
    { name: "Bb7(b9)", notes: [46, 52, 56, 60, 65, 68], key: "8" },
    { name: "Am9", notes: [45, 52, 55, 59, 64, 67], key: "9" },
    { name: "Fmaj7(9)", notes: [41, 48, 53, 57, 60, 64], key: "10" },
    { name: "Bmaj7", notes: [47, 51, 54, 58], key: "11" },
    { name: "C#m7", notes: [37, 49, 52, 56, 61, 64], key: "12" },
  ],
  latin_bossa: [
    { name: "Dm7(9)", notes: [38, 50, 57, 60, 64, 65], key: "1" },
    { name: "G7(13)", notes: [43, 50, 53, 57, 62, 65], key: "2" },
    { name: "Cmaj7(9)", notes: [36, 48, 55, 59, 62, 64, 67], key: "3" },
    { name: "C#dim7", notes: [37, 49, 55, 58, 61, 64], key: "4" },
    { name: "Dm9", notes: [50, 57, 60, 64, 69, 72], key: "5" },
    { name: "G7(b9)", notes: [43, 49, 53, 59, 62, 65], key: "6" },
    { name: "Em7(b5)", notes: [40, 46, 52, 55, 58, 62], key: "7" },
    { name: "A7(b13)", notes: [45, 52, 55, 61, 65, 69], key: "8" },
    { name: "Am7(9)", notes: [45, 52, 57, 60, 64, 67], key: "9" },
    { name: "Dm7(b5)", notes: [38, 50, 53, 56, 60, 65], key: "10" },
    { name: "Gm11", notes: [43, 50, 53, 57, 62, 65], key: "11" },
    { name: "Bb13", notes: [46, 53, 57, 58, 62, 65], key: "12" },
  ],
  synthwave_retro: [
    { name: "Am(add9)", notes: [45, 52, 57, 60, 64, 71], key: "1" },
    { name: "Fmaj7", notes: [41, 48, 53, 57, 60, 64], key: "2" },
    { name: "C(add9)", notes: [36, 48, 55, 60, 62, 64, 67], key: "3" },
    { name: "G(sus4)", notes: [43, 50, 55, 59, 62, 67], key: "4" },
    { name: "Dm7", notes: [38, 50, 57, 60, 65, 69], key: "5" },
    { name: "Em7", notes: [40, 47, 52, 55, 59, 64], key: "6" },
    { name: "Bbmaj7", notes: [46, 53, 57, 60, 65, 69], key: "7" },
    { name: "E7sus4", notes: [40, 47, 52, 57, 59, 64], key: "8" },
    { name: "Fmaj7(add11)", notes: [41, 53, 57, 60, 64, 71], key: "9" },
    { name: "Cmaj7", notes: [36, 48, 55, 59, 62, 64], key: "10" },
    { name: "G(add9)", notes: [43, 50, 55, 59, 62, 67], key: "11" },
    { name: "Dsus4", notes: [38, 50, 55, 57, 62], key: "12" },
  ],
};

export class ChordPadsUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    let savedBank = "basic_chords";
    try {
      savedBank = localStorage.getItem("soundgig_chord_active_bank") || "basic_chords";
    } catch (e) {}
    if (!CHORD_BANKS[savedBank]) savedBank = "basic_chords";

    this.activeBank = savedBank;
    this.activeNotesMap = new Map(); // PadIndex -> Array of active midi notes
    this.genresExpanded = false;

    this.render();
    this.bindEvents();
    this._bindMobilePaneToggle();

    // Exactly one registration: panic() invokes hooks AND dispatches the
    // window event, so registering both runs this cleanup twice.
    if (typeof multiLayerEngine?.registerPanicHook === "function") {
      multiLayerEngine.registerPanicHook(() => this.releaseAllChords(true));
    } else if (typeof window !== "undefined") {
      window.addEventListener("soundgig:panic", () => this.releaseAllChords(true));
    }
  }

  _bindMobilePaneToggle() {
    const grid = document.getElementById("middle-grid-section");
    if (!grid || grid.dataset.paneToggleBound === "1") return;
    grid.dataset.paneToggleBound = "1";
    const toggleBar = grid.querySelector(".chords-mobile-pane-toggle");
    toggleBar?.addEventListener("click", (e) => {
      const btn = e.target.closest(".chords-pane-btn");
      if (!btn) return;
      const nextPane = btn.getAttribute("data-chords-pane");
      if (nextPane !== "chords" && nextPane !== "looper") return;
      grid.setAttribute("data-mobile-pane", nextPane);
      toggleBar.querySelectorAll(".chords-pane-btn").forEach((b) => {
        const isActive = b.getAttribute("data-chords-pane") === nextPane;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-selected", String(isActive));
      });
    });
  }

  render() {
    if (!this.container) return;

    const prevBankScrollLeft =
      this.container.querySelector(".bank-selector")?.scrollLeft ?? 0;
    const prevBankWrapScrollLeft =
      this.container.querySelector(".bank-selector-scroll")?.scrollLeft ?? 0;

    const chords = CHORD_BANKS[this.activeBank] || CHORD_BANKS.worship_ballad;

    this.container.innerHTML = `
      <div class="chord-station-header">
        <div class="station-title-group">
          <span class="station-badge">CHORD HARMONY PADS</span>
          <span class="genre-tag">${escapeHtml(CHORD_GENRES.find(g => g.id === this.activeBank)?.name || "GENRE")}</span>
        </div>
        <div class="bank-selector-scroll">
          <div class="bank-selector ${this.genresExpanded ? "expanded" : ""}">
            ${CHORD_GENRES.map(
              g => `
              <button class="bank-btn ${this.activeBank === g.id ? "active" : ""}" data-bank="${escapeAttr(g.id)}">
                ${sgIcon(g.icon, 11)} ${escapeHtml(g.name)}
              </button>
            `
            ).join("")}
          </div>
          <button class="genre-toggle-btn desktop-only" id="genre-toggle-btn">
            ${this.genresExpanded ? "Less" : "More"}
          </button>
        </div>
      </div>
      <div class="chord-pads-grid">
        ${chords
          .map((c, i) => {
            const display = parseChordDisplay(c.name);
            const voicing = display.sub || formatChordVoicing(c.notes);
            const quality = classifyChordQuality(c.name);
            return `
          <div class="chord-pad chord-q-${quality}" id="chord-pad-${i}" data-index="${i}" role="button" tabindex="0" aria-pressed="false" aria-label="Trigger chord ${escapeAttr(c.name)} (key ${escapeAttr(c.key)})" title="Trigger chord ${escapeAttr(c.name)} (Key: ${escapeAttr(c.key)})">
            <div class="pad-top-row">
              <span class="pad-num">${escapeHtml(c.key)}</span>
              <span class="pad-light" aria-hidden="true"></span>
            </div>
            <div class="pad-name">${escapeHtml(display.symbol)}</div>
            <div class="pad-voicing">${escapeHtml(voicing)}</div>
          </div>
        `;
          })
          .join("")}
      </div>
    `;

    const nextBankSel = this.container.querySelector(".bank-selector");
    if (nextBankSel && prevBankScrollLeft > 0) {
      nextBankSel.scrollLeft = prevBankScrollLeft;
    }
    const nextBankWrap = this.container.querySelector(".bank-selector-scroll");
    if (nextBankWrap && prevBankWrapScrollLeft > 0) {
      nextBankWrap.scrollLeft = prevBankWrapScrollLeft;
    }

    this.bindBankButtons();
    this.bindGenreToggle();
  }

  bindBankButtons() {
    this.container.querySelectorAll(".bank-btn").forEach(btn => {
      let lastTap = 0;
      const handleBank = (e) => {
        if (e) {
          e.preventDefault();
          e.stopPropagation();
        }
        const now = performance.now();
        if (now - lastTap < 120) return;
        lastTap = now;
        const newBank = btn.getAttribute("data-bank");
        if (this.activeBank === newBank) return;
        this.activeBank = newBank;
        try {
          localStorage.setItem("soundgig_chord_active_bank", this.activeBank);
        } catch (e) {}
        this.render();
        this.bindEvents();
        animateGridRipple(
          this.container?.querySelector?.(".chord-pads-grid"),
          ".chord-pad",
          16,
        );
      };
      btn.addEventListener("click", handleBank);
    });
  }

  bindGenreToggle() {
    const toggleBtn = this.container?.querySelector("#genre-toggle-btn");
    if (!toggleBtn) return;
    toggleBtn.addEventListener("click", () => {
      this.genresExpanded = !this.genresExpanded;
      this.render();
      this.bindEvents();
    });
  }

  bindEvents() {
    if (!this._activePadPointers) {
      this._activePadPointers = new Map();
    }
    const pads = this.container.querySelectorAll(".chord-pad");

    pads.forEach(pad => {
      const idx = parseInt(pad.getAttribute("data-index"));

      const triggerOn = (pointerId = null) => {
        if (pointerId !== null && pointerId !== undefined) {
          this._activePadPointers.set(pointerId, idx);
        }
        this.playChord(idx);
        animatePadRecoil(pad);
        pad.classList.add("active");
        pad.setAttribute("aria-pressed", "true");
      };

      const triggerOff = (pointerId = null) => {
        if (pointerId !== null && pointerId !== undefined) {
          this._activePadPointers.delete(pointerId);
        }
        this.releaseChord(idx);
        pad.classList.remove("active");
        pad.setAttribute("aria-pressed", "false");
      };

      pad.addEventListener("pointerdown", e => {
        if (e.cancelable) e.preventDefault();
        triggerOn(e.pointerId);
      });

      pad.addEventListener("mousedown", e => {
        e.preventDefault();
        if (!this._activePadPointers.size) {
          triggerOn("mouse");
        }
      });

      pad.addEventListener(
        "touchstart",
        e => {
          if (e.cancelable) e.preventDefault();
          const touchId = e.changedTouches?.[0]?.identifier ?? "touch";
          if (!this._activePadPointers.size) {
            triggerOn(touchId);
          }
        },
        { passive: false }
      );

      pad.addEventListener(
        "touchend",
        e => {
          if (e.cancelable) e.preventDefault();
          const touchId = e.changedTouches?.[0]?.identifier ?? "touch";
          triggerOff(touchId);
        },
        { passive: false }
      );

      pad.addEventListener(
        "touchcancel",
        e => {
          if (e.cancelable) e.preventDefault();
          const touchId = e.changedTouches?.[0]?.identifier ?? "touch";
          triggerOff(touchId);
        },
        { passive: false }
      );
    });

    // Global window-level release to handle pointer release outside the pad or window blur
    if (!this._globalPadMouseUp) {
      this._globalPadMouseUp = (e) => {
        if (e && (e.type === "pointerup" || e.type === "pointercancel")) {
          if (this._activePadPointers && this._activePadPointers.size > 0) {
            if (!this._activePadPointers.has(e.pointerId)) {
              // Another finger lifted elsewhere (e.g. right hand on keyboard) — keep chord pad held!
              return;
            }
            const padIdx = this._activePadPointers.get(e.pointerId);
            this._activePadPointers.delete(e.pointerId);
            this.releaseChord(padIdx);
            const padEl = this.container?.querySelector(`.chord-pad[data-index="${padIdx}"]`);
            if (padEl) {
              padEl.classList.remove("active");
              padEl.setAttribute("aria-pressed", "false");
            }
            return;
          }
        }
        // If other touch fingers are still on the screen, don't release all chords
        if (e && e.touches && e.touches.length > 0) return;
        if (this._activePadPointers) this._activePadPointers.clear();
        if (this.activeNotesMap && this.activeNotesMap.size > 0) {
          this.releaseAllChords(false);
        }
      };
      window.addEventListener("mouseup", this._globalPadMouseUp);
      window.addEventListener("pointerup", this._globalPadMouseUp);
      window.addEventListener("pointercancel", this._globalPadMouseUp);
      window.addEventListener("touchend", this._globalPadMouseUp, { passive: true });
      window.addEventListener("touchcancel", this._globalPadMouseUp, { passive: true });
      window.addEventListener("blur", this._globalPadMouseUp);
    }
  }

  playChord(index) {
    const chords = CHORD_BANKS[this.activeBank] || CHORD_BANKS.worship_ballad;
    const chord = chords[index];
    if (!chord) return;

    // Force-kill any sustained voices from previous chord (bypass sustain pedal)
    // so old chord doesn't bleed into new chord during fast switching
    this.releaseAllChords(true);

    const activeNotes = [...chord.notes];
    this.activeNotesMap.set(index, activeNotes);

    // Real-time notes (when = 0): route pads through the AudioWorklet engine,
    // the same path as keys/touch — NOT the scheduled main-thread path (which
    // only accepts when > 0 and reintroduces lag/dropped voices on pad bursts).
    try {
      activeNotes.forEach((m, _i) => {
        multiLayerEngine.noteOn(m, 105, 0);
      });
    } catch (e) {
      activeNotes.forEach(m => {
        multiLayerEngine.noteOn(m, 105);
      });
    }
    this.emitKeyVisual(activeNotes, true, 105);
  }

  releaseAllChords(forceKill = false) {
    this.activeNotesMap.forEach((notes, idx) => {
      if (forceKill && multiLayerEngine) {
        // Fast-choke old chord voices immediately so previous chord does not pile up
        // during fast chord switching, while preserving the user's sustain latch state
        notes.forEach(m => {
          if (typeof multiLayerEngine.fastNoteOff === "function") {
            multiLayerEngine.fastNoteOff(m);
          } else {
            multiLayerEngine.noteOff(m);
          }
        });
      } else if (multiLayerEngine) {
        notes.forEach(m => multiLayerEngine.noteOff(m));
      }
      this.emitKeyVisual(notes, false);
      const pad = this.container?.querySelector(`#chord-pad-${idx}`);
      if (pad) {
        pad.classList.remove("active");
        pad.setAttribute("aria-pressed", "false");
      }
    });
    this.activeNotesMap.clear();
  }

  releaseChord(index) {
    const notes = this.activeNotesMap.get(index);
    if (notes) {
      notes.forEach(m => multiLayerEngine.noteOff(m));
      this.activeNotesMap.delete(index);
      this.emitKeyVisual(notes, false);
    }
  }

  emitKeyVisual(notes, pressed, velocity = 95) {
    try {
      window.dispatchEvent(
        new CustomEvent("soundgig-keys-visual", { detail: { notes, pressed, velocity } })
      );
    } catch (e) {}
  }
}

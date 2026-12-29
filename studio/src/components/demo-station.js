/**
 * Demo Station - 30-Second Song Clip Player & Interactive Practice Studio
 * Live interactive playback through the MIDIKey engine (pedal + note events),
 * driving both the audible engine and the on-screen key visual bridge.
 * Features an integrated Synthesia-style interactive piano tutor canvas.
 */

import { DEMO_SONGS } from "../audio/demo-songs/index.js";
import { MidiConverterEngine } from "../audio/midi-converter-engine.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { audioCore } from "../audio/audio-core.js";
import { noteScheduler } from "../audio/lookahead-scheduler.js";
import { arpeggiator } from "../audio/arpeggiator.js";
import { escapeAttr, escapeHtml } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";
import {
  KEYBOARD_SIZE_LIST,
  KEYBOARD_SIZE_PRESETS,
  detectKeyboardSizeFromMidiName,
  formatMidiRange,
  midiToNoteName,
  normalizeKeyRange,
} from "../utils/keyboard-range.js";
import { PianoTutorCanvas } from "./piano-tutor-canvas.js";
import { TheoryCourseDeck } from "./theory-course-deck.js";
import { THEORY_EXERCISES } from "./theory-exercises.js";

export class DemoStationUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.currentSong = null;
    this.isPlaying = false;
    this._isStarting = false;
    this._playGeneration = 0;
    this._pendingSong = null;
    this.startTime = 0;
    this.timers = [];
    this.progressInterval = null;
    this._demoRefillFn = null;
    this.activeMidiNotes = new Set();
    this.searchQuery = "";
    this.volume = 0.70;
    this.customSongs = this.loadCustomSongs();

    // Internal Sub-Tab State
    this.activeSubTab = "songs";
    this.theoryDeck = null;

    // Interactive Practice Studio
    this.tutorCanvas = null;
    this.isPracticing = false;
    this.currentPracticeSong = null;
    this._unsubNoteHook = null;
    this.tutorKeyRange = this.loadTutorKeyRange();
    this._rangeLearnStep = null; // null | "low" | "high"
    this._rangeLearnLow = null;

    this.render();
    this.renderList();
    this.bindEvents();

    // Exactly one registration — panic() runs hooks AND the window event.
    if (typeof multiLayerEngine?.registerPanicHook === "function") {
      multiLayerEngine.registerPanicHook(() => {
        this.stop(false);
        this.exitPractice();
      });
    } else if (typeof window !== "undefined") {
      window.addEventListener("soundgig:panic", () => {
        this.stop(false);
        this.exitPractice();
      });
    }
  }

  loadCustomSongs() {
    try {
      const saved = localStorage.getItem("soundgig_custom_demo_songs");
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  }

  saveCustomSongs() {
    try {
      localStorage.setItem("soundgig_custom_demo_songs", JSON.stringify(this.customSongs));
      return true;
    } catch (e) {
      console.warn("[Demo] Failed to persist custom MIDI songs to localStorage:", e);
      return false;
    }
  }

  loadTutorKeyRange() {
    try {
      const raw = localStorage.getItem("soundgig_tutor_key_range");
      if (raw) {
        const parsed = JSON.parse(raw);
        const norm = normalizeKeyRange(parsed);
        return {
          ...norm,
          outOfRangeMode: parsed?.outOfRangeMode === "auto" ? "auto" : "fold",
          userSet: Boolean(parsed?.userSet),
        };
      }
    } catch (e) {}
    return { keys: 88, low: 21, high: 108, outOfRangeMode: "fold", userSet: false };
  }

  saveTutorKeyRange() {
    try {
      localStorage.setItem("soundgig_tutor_key_range", JSON.stringify(this.tutorKeyRange));
    } catch (e) {}
  }

  _tryAutoDetectMidiKeyRange() {
    if (this.tutorKeyRange?.userSet) return;
    const devName =
      rustBridge?._lastDetectedMidiDevice ||
      (typeof window !== "undefined" ? window.__soundgigMidiDeviceName : "") ||
      "";
    const detectedKeys = detectKeyboardSizeFromMidiName(devName);
    if (detectedKeys && KEYBOARD_SIZE_PRESETS[detectedKeys]) {
      const preset = KEYBOARD_SIZE_PRESETS[detectedKeys];
      this.tutorKeyRange = {
        ...this.tutorKeyRange,
        keys: preset.keys,
        low: preset.low,
        high: preset.high,
        userSet: false,
      };
    }
  }

  get allSongs() {
    return [...this.customSongs, ...DEMO_SONGS];
  }

  render() {
    if (!this.container) return;

    this.container.innerHTML = `
      <div class="demo-station-card" id="demo-station-card">
        <!-- Internal Sub-Navigation Tabs inside DEMO card -->
        <div class="demo-subnav-bar">
          <button class="demo-subtab-btn active" id="demo-subtab-songs" data-subtab="songs">
            ${sgIcon("play", 12)} SONG CLIPS & PRACTICE
          </button>
          <button class="demo-subtab-btn" id="demo-subtab-theory" data-subtab="theory">
            ${sgIcon("book", 12)} THEORY & PRO CRASH COURSE
          </button>
        </div>

        <!-- Sub-Tab 1: Main Demo Song List View -->
        <div class="demo-main-view" id="demo-main-view">
          <div class="demo-station-header">
            <div class="station-title-group">
              <span class="station-badge">${sgIcon("play", 11)} DEMO STATION</span>
              <span class="genre-tag">INTERACTIVE SONG CLIPS & LEARNING</span>
            </div>
            <span class="demo-hint">Listen to stage clips or hit PRACTICE to learn notes with falling visuals!</span>
          </div>
          <div class="demo-toolbar">
            <div class="demo-search-wrap">
              <input type="text" class="demo-search-input" id="demo-search" placeholder="Search songs..." value="" autocomplete="off" />
              <div class="demo-volume-control">
                <span class="demo-vol-icon">${sgIcon("volume", 13)}</span>
                <span class="demo-vol-label">VOL</span>
                <input type="range" class="demo-vol-slider" id="demo-volume-slider" min="15" max="100" value="70" title="Demo playback volume" />
                <span class="demo-vol-pct" id="demo-vol-pct">70%</span>
              </div>
            </div>
            <div class="demo-actions-bar">
              <button class="demo-import-btn" id="demo-import-midi-btn" title="Convert and play any standard .mid or .midi file">
                ${sgIcon("plus", 12)} IMPORT MIDI FILE
              </button>
              <input type="file" id="demo-midi-file-input" accept=".mid,.midi" style="display:none" />
              <span class="demo-drop-hint">or drop any .mid here</span>
            </div>
          </div>
          <div class="demo-error-banner" id="demo-error-banner" role="alert" hidden></div>
          <div class="demo-song-list" id="demo-song-list"></div>
        </div>

        <!-- Sub-Tab 2: Music Theory & Fast-Paced Piano Crash Course -->
        <div class="demo-theory-view" id="demo-theory-view" style="display:none;"></div>

        <!-- Interactive Practice Studio Deck (Hidden until PRACTICE clicked) -->
        <div class="tutor-deck-container" id="tutor-deck-container" style="display:none;"></div>
      </div>
    `;
  }

  renderList() {
    const list = this.container.querySelector("#demo-song-list");
    if (!list) return;

    const q = this.searchQuery.toLowerCase().trim();
    const songs = this.allSongs;
    const filtered = q
      ? songs.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.subtitle.toLowerCase().includes(q),
        )
      : songs;

    list.innerHTML = filtered
      .map(
        (song) => `
      <div class="demo-song-row ${song.isCustom ? "demo-custom-row" : ""}" data-song="${song.id}">
        <div class="demo-song-label">
          <div class="demo-title-line">
            <span class="demo-song-title">${escapeHtml(song.title)}</span>
            ${song.isCustom ? '<span class="demo-custom-badge">USER MIDI</span>' : ""}
          </div>
          <span class="demo-song-subtitle">${escapeHtml(song.subtitle)}</span>
        </div>
        <div class="demo-song-controls">
          <div class="demo-progress-track">
            <div class="demo-progress-fill" id="demo-progress-${song.id}"></div>
          </div>
          <button class="demo-station-practice-btn" id="demo-practice-${song.id}" title="Learn and practice this song interactively">
            ${sgIcon("graduation", 12)} PRACTICE
          </button>
          <button class="demo-station-play-btn" id="demo-play-${song.id}" title="Play demo clip">
            ▶ PLAY
          </button>
          ${
            song.isCustom
              ? `<button class="demo-song-delete-btn" data-delete-id="${song.id}" title="Remove custom song">✕</button>`
              : ""
          }
        </div>
      </div>
    `,
      )
      .join("");

    // Bind play and practice buttons
    filtered.forEach((song) => {
      const playBtn = list.querySelector(`#demo-play-${song.id}`);
      playBtn?.addEventListener("click", () => {
        if (this.isPlaying && this.currentSong === song.id) {
          this.stop();
        } else {
          this.play(song);
        }
      });

      const pracBtn = list.querySelector(`#demo-practice-${song.id}`);
      pracBtn?.addEventListener("click", () => {
        this.startPractice(song);
      });
    });

    // Bind delete buttons for custom songs
    list.querySelectorAll(".demo-song-delete-btn").forEach((delBtn) => {
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = delBtn.getAttribute("data-delete-id");
        if (id) this.deleteCustomSong(id);
      });
    });
  }

  deleteCustomSong(id) {
    if (this.isPlaying && this.currentSong === id) {
      this.stop();
    }
    if (this.isPracticing && this.currentPracticeSong?.id === id) {
      this.exitPractice();
    }
    this.customSongs = this.customSongs.filter((s) => s.id !== id);
    this.saveCustomSongs();
    this.renderList();
  }

  bindEvents() {
    const searchInput = this.container.querySelector("#demo-search");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        this.searchQuery = e.target.value;
        this.renderList();
      });
    }

    const volSlider = this.container.querySelector("#demo-volume-slider");
    const volPct = this.container.querySelector("#demo-vol-pct");
    if (volSlider) {
      volSlider.addEventListener("input", (e) => {
        const val = parseInt(e.target.value, 10) || 70;
        this.volume = val / 100;
        if (volPct) volPct.textContent = `${val}%`;
      });
    }

    const importBtn = this.container.querySelector("#demo-import-midi-btn");
    const fileInput = this.container.querySelector("#demo-midi-file-input");
    if (importBtn && fileInput) {
      importBtn.addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) {
          this.handleMidiFile(file);
          fileInput.value = "";
        }
      });
    }

    // Drag-and-drop MIDI file onto card
    const card = this.container.querySelector("#demo-station-card");
    if (card) {
      ["dragenter", "dragover"].forEach((eventName) => {
        card.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          card.classList.add("drag-over");
        });
      });
      ["dragleave", "drop"].forEach((eventName) => {
        card.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          card.classList.remove("drag-over");
        });
      });
      card.addEventListener("drop", (e) => {
        const file = e.dataTransfer?.files?.[0];
        if (file) this.handleMidiFile(file);
      });
    }

    // Sub-Navigation Tabs inside DEMO card
    const subtabSongs = this.container.querySelector("#demo-subtab-songs");
    const subtabTheory = this.container.querySelector("#demo-subtab-theory");
    subtabSongs?.addEventListener("click", () => this.switchSubTab("songs"));
    subtabTheory?.addEventListener("click", () => this.switchSubTab("theory"));
  }

  switchSubTab(tabName) {
    this.activeSubTab = tabName;
    const songsBtn = this.container.querySelector("#demo-subtab-songs");
    const theoryBtn = this.container.querySelector("#demo-subtab-theory");
    const mainView = this.container.querySelector("#demo-main-view");
    const theoryView = this.container.querySelector("#demo-theory-view");
    const tutorDeck = this.container.querySelector("#tutor-deck-container");

    if (this.isPracticing) {
      this.exitPractice();
    }

    if (tabName === "songs") {
      songsBtn?.classList.add("active");
      theoryBtn?.classList.remove("active");
      if (mainView) mainView.style.display = "";
      if (theoryView) theoryView.style.display = "none";
      if (tutorDeck) tutorDeck.style.display = "none";
    } else if (tabName === "theory") {
      theoryBtn?.classList.add("active");
      songsBtn?.classList.remove("active");
      if (mainView) mainView.style.display = "none";
      if (theoryView) {
        theoryView.style.display = "block";
        this.initTheoryDeck();
      }
      if (tutorDeck) tutorDeck.style.display = "none";
    }
  }

  initTheoryDeck() {
    const theoryView = this.container.querySelector("#demo-theory-view");
    if (!theoryView || this.theoryDeck) return;

    this.theoryDeck = new TheoryCourseDeck(theoryView, {
      onLaunchExercise: (exerciseKey) => {
        this.launchTheoryExercise(exerciseKey);
      },
      audioEngine: multiLayerEngine,
      keyboardContainer: document.getElementById("piano-roll-container"),
    });
  }

  launchTheoryExercise(exerciseKey) {
    const exerciseSong = THEORY_EXERCISES[exerciseKey];
    if (!exerciseSong) {
      console.warn("Exercise not found:", exerciseKey);
      return;
    }
    this.startPractice(exerciseSong);
  }

  showErrorBanner(message, { showManageAction = false } = {}) {
    const banner = this.container?.querySelector("#demo-error-banner");
    if (!banner) return;
    banner.hidden = false;
    banner.innerHTML = `
      <span class="demo-error-banner-text">${sgIcon("alert", 13)} ${escapeHtml(message)}</span>
      <div class="demo-error-banner-actions">
        ${showManageAction ? `<button type="button" class="demo-error-action-btn" id="demo-error-manage-btn">SHOW CUSTOM</button>` : ""}
        <button type="button" class="demo-error-dismiss-btn" id="demo-error-dismiss-btn" aria-label="Dismiss notice">${sgIcon("close", 12)}</button>
      </div>
    `;
    banner
      .querySelector("#demo-error-dismiss-btn")
      ?.addEventListener("click", () => this.clearErrorBanner());
    banner
      .querySelector("#demo-error-manage-btn")
      ?.addEventListener("click", () => {
        const search = this.container?.querySelector("#demo-search");
        if (search) {
          search.value = "Custom";
          this.searchQuery = "Custom";
          this.renderList();
          search.focus();
        }
        this.clearErrorBanner();
      });
  }

  clearErrorBanner() {
    const banner = this.container?.querySelector("#demo-error-banner");
    if (!banner) return;
    banner.hidden = true;
    banner.innerHTML = "";
  }

  async handleMidiFile(file) {
    if (!file || !file.name.match(/\.(mid|midi)$/i)) {
      this.showErrorBanner(
        "Please choose or drop a valid .mid or .midi file.",
      );
      return;
    }

    try {
      const song = await MidiConverterEngine.fromFile(file, {
        combi: "clean_electric_piano",
        mode: "full",
        velocityScale: 0.80,
        stripPedal: true,
      });

      this.customSongs.unshift(song);
      const persisted = this.saveCustomSongs();
      if (!persisted) {
        this.showErrorBanner(
          "Song loaded for this session, but local storage is full. Remove older custom MIDI songs to save permanently.",
          { showManageAction: true },
        );
      } else {
        this.clearErrorBanner();
      }
      this.renderList();
      this.play(song);
    } catch (err) {
      console.error("MIDI conversion error:", err);
      this.showErrorBanner(`Could not convert MIDI file: ${err.message}`);
    }
  }

  // =========================================================================
  // INTERACTIVE PRACTICE & LEARNING STUDIO METHODS
  // =========================================================================

  startPractice(song) {
    if (!song) return;
    if (this.isPlaying) {
      this.stop();
    }
    this.isPracticing = true;
    this.currentPracticeSong = song;
    this._rangeLearnStep = null;
    this._rangeLearnLow = null;
    this._tryAutoDetectMidiKeyRange();

    // 1. Prepare stage audio rig for the song preset
    try {
      const ctx = audioCore.init();
      if (ctx && ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      audioCore.unlock();
      multiLayerEngine.init();
      multiLayerEngine.toggleCombiMode(true);
      multiLayerEngine.setCombiPreset(song.combi);
      if (audioCore.fxRack && song.fxPreset) {
        if (typeof audioCore.fxRack.applyPresetSync === "function") {
          audioCore.fxRack.applyPresetSync(song.fxPreset);
        } else {
          audioCore.fxRack.applyPreset(song.fxPreset);
        }
      }
    } catch (e) {
      console.warn("Practice audio preset setup:", e);
    }

    // 2. Switch views
    const subnav = this.container.querySelector(".demo-subnav-bar");
    const mainView = this.container.querySelector("#demo-main-view");
    const theoryView = this.container.querySelector("#demo-theory-view");
    const tutorDeck = this.container.querySelector("#tutor-deck-container");

    if (subnav) subnav.style.display = "none";
    if (mainView) mainView.style.display = "none";
    if (theoryView) theoryView.style.display = "none";
    if (tutorDeck) {
      tutorDeck.style.display = "flex";
      this.renderPracticeDeck(song);
    }

    // 3. Initialize canvas
    const canvas = this.container.querySelector("#tutor-falling-canvas");
    const keyboardContainer = document.getElementById("piano-roll-container");

    if (this.tutorCanvas) {
      this.tutorCanvas.dispose();
    }

    this.tutorCanvas = new PianoTutorCanvas(canvas, keyboardContainer, {
      engine: multiLayerEngine,
      mode: "wait",
      speed: 1.0,
      hand: "both",
      keyRange: this.tutorKeyRange,
      outOfRangeMode: this.tutorKeyRange.outOfRangeMode,
      onScoreUpdate: (stats) => this.updateTutorStats(stats),
      onSongComplete: (stats) => this.handleTutorComplete(stats),
      onWaitNotesChange: (notes, satisfied, chordName) =>
        this.updateTargetPrompt(notes, satisfied, chordName),
    });

    // 4. Hook note triggers from all sources (USB MIDI, virtual keyboard, QWERTY)
    if (typeof multiLayerEngine.registerNoteHook === "function") {
      if (this._unsubNoteHook) this._unsubNoteHook();
      this._unsubNoteHook = multiLayerEngine.registerNoteHook((note, pressed, _vel) => {
        if (pressed && this._rangeLearnStep) {
          this._handleRangeLearnNote(note);
          return;
        }
        if (this.tutorCanvas) {
          this.tutorCanvas.handleUserNote(note, pressed);
        }
      });
    }

    // 5. Load and start song
    this.tutorCanvas.loadSong(song);
    this.tutorCanvas.start();
  }

  exitPractice() {
    if (!this.isPracticing && !this.tutorCanvas) return;
    this.isPracticing = false;
    this.currentPracticeSong = null;
    this._rangeLearnStep = null;
    this._rangeLearnLow = null;

    if (this._unsubNoteHook) {
      this._unsubNoteHook();
      this._unsubNoteHook = null;
    }
    if (this.tutorCanvas) {
      this.tutorCanvas.dispose();
      this.tutorCanvas = null;
    }

    const subnav = this.container.querySelector(".demo-subnav-bar");
    const mainView = this.container.querySelector("#demo-main-view");
    const theoryView = this.container.querySelector("#demo-theory-view");
    const tutorDeck = this.container.querySelector("#tutor-deck-container");

    if (subnav) subnav.style.display = "flex";
    if (tutorDeck) {
      tutorDeck.style.display = "none";
      tutorDeck.innerHTML = "";
    }

    if (this.activeSubTab === "theory") {
      if (theoryView) theoryView.style.display = "block";
      if (mainView) mainView.style.display = "none";
    } else {
      if (mainView) mainView.style.display = "";
      if (theoryView) theoryView.style.display = "none";
    }
  }

  renderPracticeDeck(song) {
    const deck = this.container.querySelector("#tutor-deck-container");
    if (!deck) return;

    deck.innerHTML = `
      <div class="tutor-header-bar">
        <button class="tutor-back-btn" id="tutor-exit-btn" title="Back">
          ${sgIcon("chevronLeft", 12)}<span>${this.activeSubTab === "theory" ? "BACK TO THEORY" : "BACK TO SONGS"}</span>
        </button>
        <div class="tutor-song-badge-group">
          <span class="tutor-badge">${sgIcon("graduation", 12)}<span>TUTOR</span></span>
          <span class="tutor-song-title" title="${escapeAttr(song.title)}">${escapeHtml(song.title)}</span>
          <span class="tutor-song-sub" title="${escapeAttr(song.subtitle || "")}">${escapeHtml(song.subtitle || "")}</span>
        </div>
        <div class="tutor-target-prompt" id="tutor-target-prompt">
          <span class="tutor-prompt-label">TARGET</span>
          <span class="tutor-prompt-keys" id="tutor-target-keys-text">Watch notes falling...</span>
        </div>
      </div>

      <div class="tutor-controls-bar">
        <!-- Mode Selector -->
        <div class="tutor-control-group">
          <span class="tutor-grp-label">MODE</span>
          <button class="tutor-pill-btn active" id="tutor-mode-wait" title="Pauses at the hit-line until you press the right key">
            WAIT FOR KEY
          </button>
          <button class="tutor-pill-btn" id="tutor-mode-flow" title="Plays continuously — hit keys in rhythm">
            PLAY ALONG
          </button>
        </div>

        <!-- Speed Selector -->
        <div class="tutor-control-group">
          <span class="tutor-grp-label">SPEED</span>
          <button class="tutor-pill-btn" data-speed="0.5">0.5x</button>
          <button class="tutor-pill-btn" data-speed="0.75">0.75x</button>
          <button class="tutor-pill-btn active" data-speed="1.0">1.0x</button>
        </div>

        <!-- Hand Splitting -->
        <div class="tutor-control-group">
          <span class="tutor-grp-label">HAND</span>
          <button class="tutor-pill-btn active" data-hand="both" title="Practice both hands">BOTH</button>
          <button class="tutor-pill-btn" data-hand="right" title="Practice right hand melody (>= C4)">RIGHT</button>
          <button class="tutor-pill-btn" data-hand="left" title="Practice left hand bass (< C4)">LEFT</button>
        </div>

        <!-- Physical MIDI Keyboard Range -->
        <div class="tutor-control-group">
          <span class="tutor-grp-label">KEYS</span>
          <select class="tutor-range-select" id="tutor-key-range-select" title="Match your physical MIDI keyboard size"></select>
          <button class="tutor-pill-btn ${this.tutorKeyRange.outOfRangeMode === "fold" ? "active" : ""}" id="tutor-oor-mode-btn" title="FOLD: shift out-of-range notes by octave into your keyboard | AUTO: auto-play out-of-range notes">
            ${this.tutorKeyRange.outOfRangeMode === "auto" ? "AUTO-PLAY OOR" : "FOLD"}
          </button>
          <button class="tutor-pill-btn" id="tutor-learn-range-btn" title="Press lowest then highest key on your MIDI keyboard to calibrate">
            DETECT
          </button>
        </div>

        <!-- Score & Streak HUD -->
        <div class="tutor-stats-hud">
          <div class="tutor-stat-item">
            <span class="tutor-stat-val text-green" id="tutor-stat-accuracy">100%</span>
            <span class="tutor-stat-lbl">ACC</span>
          </div>
          <div class="tutor-stat-item">
            <span class="tutor-stat-val text-orange" id="tutor-stat-streak">0</span>
            <span class="tutor-stat-lbl">STREAK ${sgIcon("flame", 10)}</span>
          </div>
          <div class="tutor-stat-item">
            <span class="tutor-stat-val text-cyan" id="tutor-stat-score">0</span>
            <span class="tutor-stat-lbl">SCORE</span>
          </div>
        </div>

        <!-- Transport -->
        <div class="tutor-transport-group">
          <button class="tutor-transport-btn" id="tutor-pause-btn" title="Pause / Resume">PAUSE</button>
          <button class="tutor-transport-btn" id="tutor-restart-btn" title="Restart from beginning">${sgIcon("refresh", 12)}<span>RESTART</span></button>
        </div>
      </div>

      <div class="tutor-canvas-wrapper" id="tutor-canvas-wrapper">
        <canvas id="tutor-falling-canvas" class="tutor-falling-canvas"></canvas>
      </div>
    `;

    // 1. Back button
    deck.querySelector("#tutor-exit-btn")?.addEventListener("click", () => this.exitPractice());

    // 2. Mode buttons
    const btnWait = deck.querySelector("#tutor-mode-wait");
    const btnFlow = deck.querySelector("#tutor-mode-flow");
    btnWait?.addEventListener("click", () => {
      btnWait.classList.add("active");
      btnFlow?.classList.remove("active");
      if (this.tutorCanvas) this.tutorCanvas.setMode("wait");
    });
    btnFlow?.addEventListener("click", () => {
      btnFlow.classList.add("active");
      btnWait?.classList.remove("active");
      if (this.tutorCanvas) this.tutorCanvas.setMode("flow");
    });

    // 3. Speed buttons
    deck.querySelectorAll("[data-speed]").forEach((btn) => {
      btn.addEventListener("click", () => {
        deck.querySelectorAll("[data-speed]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const speed = parseFloat(btn.getAttribute("data-speed")) || 1.0;
        if (this.tutorCanvas) this.tutorCanvas.setSpeed(speed);
      });
    });

    // 4. Hand buttons
    deck.querySelectorAll("[data-hand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        deck.querySelectorAll("[data-hand]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const hand = btn.getAttribute("data-hand") || "both";
        if (this.tutorCanvas) this.tutorCanvas.setHand(hand);
      });
    });

    // 4b. Keyboard Range selector, Out-of-Range mode toggle & 2-key Detect
    const rangeSelect = deck.querySelector("#tutor-key-range-select");
    if (rangeSelect) {
      let matchedPreset = false;
      for (const k of KEYBOARD_SIZE_LIST) {
        const p = KEYBOARD_SIZE_PRESETS[k];
        const opt = document.createElement("option");
        opt.value = String(k);
        opt.textContent = p.label;
        if (this.tutorKeyRange.low === p.low && this.tutorKeyRange.high === p.high) {
          opt.selected = true;
          matchedPreset = true;
        }
        rangeSelect.appendChild(opt);
      }
      if (!matchedPreset) {
        const customOpt = document.createElement("option");
        customOpt.value = "custom";
        customOpt.textContent = formatMidiRange(this.tutorKeyRange.low, this.tutorKeyRange.high);
        customOpt.selected = true;
        rangeSelect.appendChild(customOpt);
      }
    }
    rangeSelect?.addEventListener("change", () => {
      const val = Number(rangeSelect.value);
      const preset = KEYBOARD_SIZE_PRESETS[val];
      if (!preset) return;
      this._rangeLearnStep = null;
      this._rangeLearnLow = null;
      this.tutorKeyRange = {
        ...this.tutorKeyRange,
        keys: preset.keys,
        low: preset.low,
        high: preset.high,
        userSet: true,
      };
      this.saveTutorKeyRange();
      if (this.tutorCanvas) {
        this.tutorCanvas.setKeyRange(preset.low, preset.high);
      }
    });

    const oorBtn = deck.querySelector("#tutor-oor-mode-btn");
    oorBtn?.addEventListener("click", () => {
      const next = this.tutorKeyRange.outOfRangeMode === "fold" ? "auto" : "fold";
      this.tutorKeyRange.outOfRangeMode = next;
      this.saveTutorKeyRange();
      oorBtn.textContent = next === "auto" ? "AUTO-PLAY OOR" : "FOLD";
      oorBtn.classList.toggle("active", next === "fold");
      if (this.tutorCanvas) {
        this.tutorCanvas.setOutOfRangeMode(next);
      }
    });

    const learnBtn = deck.querySelector("#tutor-learn-range-btn");
    learnBtn?.addEventListener("click", () => {
      if (this._rangeLearnStep) {
        this._rangeLearnStep = null;
        this._rangeLearnLow = null;
        learnBtn.classList.remove("active");
        learnBtn.textContent = "DETECT";
        if (this.tutorCanvas && this.tutorCanvas.isPaused) {
          this.tutorCanvas.resume();
        }
        return;
      }
      this._rangeLearnStep = "low";
      this._rangeLearnLow = null;
      learnBtn.classList.add("active");
      learnBtn.textContent = "PRESS LOW...";
      if (this.tutorCanvas && !this.tutorCanvas.isPaused) {
        this.tutorCanvas.pause();
      }
      const prompt = deck.querySelector("#tutor-target-keys-text");
      if (prompt) {
        prompt.textContent = "Press LOWEST key on your MIDI keyboard...";
      }
    });

    // 5. Transport buttons
    const pauseBtn = deck.querySelector("#tutor-pause-btn");
    pauseBtn?.addEventListener("click", () => {
      if (!this.tutorCanvas) return;
      if (this.tutorCanvas.isPaused) {
        this.tutorCanvas.resume();
        pauseBtn.innerText = "PAUSE";
        pauseBtn.classList.remove("paused");
      } else {
        this.tutorCanvas.pause();
        pauseBtn.innerText = "RESUME";
        pauseBtn.classList.add("paused");
      }
    });

    const restartBtn = deck.querySelector("#tutor-restart-btn");
    restartBtn?.addEventListener("click", () => {
      if (this.tutorCanvas) {
        this.tutorCanvas.restart();
        if (pauseBtn) {
          pauseBtn.innerText = "PAUSE";
          pauseBtn.classList.remove("paused");
        }
      }
    });
  }

  _handleRangeLearnNote(midiNote) {
    const deck = this.container?.querySelector("#tutor-deck-container");
    const learnBtn = deck?.querySelector("#tutor-learn-range-btn");
    const prompt = deck?.querySelector("#tutor-target-keys-text");
    const rangeSelect = deck?.querySelector("#tutor-key-range-select");

    if (this._rangeLearnStep === "low") {
      this._rangeLearnLow = midiNote;
      this._rangeLearnStep = "high";
      if (learnBtn) learnBtn.textContent = "PRESS HIGH...";
      if (prompt) {
        prompt.textContent = `Lowest: ${midiToNoteName(midiNote)} — now press HIGHEST key...`;
      }
      return;
    }

    if (this._rangeLearnStep === "high") {
      const norm = normalizeKeyRange({ low: this._rangeLearnLow, high: midiNote });
      this._rangeLearnStep = null;
      this._rangeLearnLow = null;
      this.tutorKeyRange = {
        ...this.tutorKeyRange,
        keys: norm.keys,
        low: norm.low,
        high: norm.high,
        userSet: true,
      };
      this.saveTutorKeyRange();
      if (learnBtn) {
        learnBtn.classList.remove("active");
        learnBtn.textContent = "DETECT";
      }
      if (rangeSelect) {
        const matchedPreset = KEYBOARD_SIZE_LIST.find(
          (k) =>
            KEYBOARD_SIZE_PRESETS[k].low === norm.low &&
            KEYBOARD_SIZE_PRESETS[k].high === norm.high,
        );
        if (matchedPreset) {
          rangeSelect.value = String(matchedPreset);
        } else {
          let customOpt = rangeSelect.querySelector('option[value="custom"]');
          if (!customOpt) {
            customOpt = document.createElement("option");
            customOpt.value = "custom";
            rangeSelect.appendChild(customOpt);
          }
          customOpt.textContent = formatMidiRange(norm.low, norm.high);
          rangeSelect.value = "custom";
        }
      }
      if (this.tutorCanvas) {
        this.tutorCanvas.setKeyRange(norm.low, norm.high);
        if (this.tutorCanvas.isPaused) this.tutorCanvas.resume();
      }
      if (prompt) {
        prompt.textContent = `Range set: ${formatMidiRange(norm.low, norm.high)}`;
      }
    }
  }

  updateTutorStats(stats) {
    const deck = this.container.querySelector("#tutor-deck-container");
    if (!deck) return;

    const accEl = deck.querySelector("#tutor-stat-accuracy");
    const streakEl = deck.querySelector("#tutor-stat-streak");
    const scoreEl = deck.querySelector("#tutor-stat-score");

    if (accEl) accEl.textContent = `${stats.accuracy}%`;
    if (streakEl) streakEl.textContent = `${stats.streak}`;
    if (scoreEl) scoreEl.textContent = `${stats.score}`;
  }

  updateTargetPrompt(notes, satisfied = [], chordName = "") {
    const el = this.container.querySelector("#tutor-target-keys-text");
    if (!el) return;
    if (!notes || notes.length === 0) {
      el.textContent = "Great! Rolling...";
      el.classList.remove("active-wait");
    } else {
      const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
      const formatNote = (n) => `${names[n % 12]}${Math.floor(n / 12) - 1}`;
      const totalNotes = notes.length + satisfied.length;

      if (totalNotes > 1) {
        const remainingStr = notes.map(formatNote).join(" + ");
        el.textContent = "";
        const label = document.createElement("span");
        label.style.fontWeight = "800";
        const bold = document.createElement("b");
        bold.textContent = remainingStr;
        if (satisfied.length > 0) {
          label.style.color = "#00e5ff";
          label.textContent = chordName ? `[${chordName}]` : "HOLD";
          el.append(
            label,
            document.createTextNode(" "),
            bold,
            document.createTextNode(` (${satisfied.length}/${totalNotes})`),
          );
        } else {
          label.style.color = "#ffb300";
          label.textContent = chordName ? `[${chordName}]` : "CHORD";
          el.append(label, document.createTextNode(" "), bold);
        }
        el.title = `${chordName ? `${chordName}: ` : ""}${remainingStr}`;
      } else {
        const single = formatNote(notes[0]);
        el.textContent = single;
        el.title = single;
      }
      el.classList.add("active-wait");
    }
  }

  handleTutorComplete(stats) {
    const prompt = this.container.querySelector("#tutor-target-keys-text");
    if (prompt) {
      prompt.textContent = `Completed! Acc: ${stats.accuracy}%, Best Streak: ${stats.bestStreak}`;
    }
  }

  // =========================================================================
  // STANDARD DEMO PLAYER METHODS
  // =========================================================================

  async play(song) {
    if (this.isPracticing) {
      this.exitPractice();
    }
    // Release any previously pinned demo instruments so they can be evicted
    if (
      this._pinnedDemoInsts &&
      multiLayerEngine.pcmEngine &&
      typeof multiLayerEngine.pcmEngine.removePinnedInstruments === "function"
    ) {
      multiLayerEngine.pcmEngine.removePinnedInstruments(this._pinnedDemoInsts);
    }
    this._pinnedDemoInsts = new Set();
    if (this.isPlaying) {
      this.stop();
    }
    console.log("[Demo] play()", song?.id);
    const generation = ++this._playGeneration;
    if (this._isStarting) {
      this._pendingSong = song;
      return;
    }
    this._isStarting = true;

    try {
      noteScheduler.queue = noteScheduler.queue.filter(
        (ev) => !String(ev.author).startsWith("demo-"),
      );

      try {
        multiLayerEngine.panic();
        if (arpeggiator?.enabled) {
          arpeggiator.setEnabled(false);
        } else {
          arpeggiator?.stop();
        }
      } catch (e) {}

      try {
        const ctx = audioCore.init();
        if (ctx && ctx.state === "suspended") {
          try { await ctx.resume(); } catch (e) {}
        }
        audioCore.unlock();
        multiLayerEngine.init();
        multiLayerEngine.toggleCombiMode(true);
        multiLayerEngine.setCombiPreset(song.combi);
        if (audioCore.fxRack && song.fxPreset) {
          if (typeof audioCore.fxRack.applyPresetSync === "function") {
            audioCore.fxRack.applyPresetSync(song.fxPreset);
          } else {
            audioCore.fxRack.applyPreset(song.fxPreset);
          }
        }

        const ready = async (promise) => {
          try { await promise; } catch (e) {}
        };
        const allPromises = [];
        if (multiLayerEngine.pcmEngine) {
          const pcm = multiLayerEngine.pcmEngine;
          const insts = [];
          if (multiLayerEngine.layers) {
            multiLayerEngine.layers.forEach((layer) => {
              if (layer.enabled && layer.inst && !layer.inst.startsWith("va:")) {
                insts.push(multiLayerEngine.resolveBankKey(layer.inst));
              }
            });
          }
          (song.embeddedInsts || []).forEach((inst) => insts.push(inst));
          (song.soundfontInsts || []).forEach((inst) => insts.push(inst));
          const unique = [...new Set(insts)];
          unique.forEach((inst) => {
            if (inst.startsWith("soundfont:") || inst.endsWith("-mp3")) {
              allPromises.push(ready(pcm.loadSoundfont(inst)));
            } else {
              allPromises.push(ready(pcm.preloadInstrument(inst)));
            }
          });
        }
        const deadline = new Promise((resolve) => setTimeout(resolve, 4500));
        await Promise.race([Promise.all(allPromises), deadline]);
      } catch (e) {
        console.warn("Demo player audio setup:", e);
      }

      // A newer demo selection (or an explicit stop) arrived while setup was
      // awaiting sample loads. Do not let this stale start mutate live state.
      if (generation !== this._playGeneration) return;

      this.currentSong = song.id;
      this.isPlaying = true;

      this._pinnedDemoInsts = new Set();
      if (multiLayerEngine.layers) {
        multiLayerEngine.layers.forEach((layer) => {
          if (layer.enabled && layer.inst && !layer.inst.startsWith("va:")) {
            this._pinnedDemoInsts.add(multiLayerEngine.resolveBankKey(layer.inst));
          }
        });
      }
      (song.embeddedInsts || []).forEach((i) => this._pinnedDemoInsts.add(i));
      (song.soundfontInsts || []).forEach((i) => this._pinnedDemoInsts.add(i));
      if (multiLayerEngine.pcmEngine && typeof multiLayerEngine.pcmEngine.addPinnedInstruments === "function") {
        multiLayerEngine.pcmEngine.addPinnedInstruments(this._pinnedDemoInsts);
      }

      // Use the same monotonic clock as noteScheduler and the engine visuals.
      // In native mode ctx.currentTime belongs to a suspended WebAudio context
      // and must not be mixed with the performance clock used by the scheduler.
      const clockStart = audioCore.now();
      const songStart = clockStart + 0.08;
      this.startTime = clockStart;
      this.activeMidiNotes.clear();
      this.clearTimers();
      this.updateButtons();

      const volRatio = typeof this.volume === "number" ? this.volume : 0.70;
      const author = "demo-" + song.id;
      const events = Array.isArray(song.events) ? song.events : [];
      let nextEventIdx = 0;
      const STREAM_HORIZON_SEC = 0.5;

      const enqueueWindow = (sched) => {
        if (!this.isPlaying || this.currentSong !== song.id) return;
        const limitTime = audioCore.now() + STREAM_HORIZON_SEC;
        while (nextEventIdx < events.length) {
          const ev = events[nextEventIdx];
          const at = songStart + ev.time / 1000;
          if (at > limitTime) break;
          nextEventIdx++;
          if (ev.type === "pedal") {
            sched.pedal(ev.down, at, author);
          } else if (ev.note) {
            const scaledVel = Math.max(1, Math.min(127, Math.round((ev.vel || 80) * volRatio)));
            sched.noteOn(ev.note, scaledVel, at, author);
            this.activeMidiNotes.add(ev.note);
            const offAt = songStart + (ev.time + (ev.dur || 600)) / 1000;
            sched.noteOff(ev.note, offAt, author);
          }
        }
        if (nextEventIdx >= events.length && this._demoRefillFn) {
          sched.removeRefill(this._demoRefillFn);
          this._demoRefillFn = null;
        }
      };

      if (this._demoRefillFn) {
        noteScheduler.removeRefill(this._demoRefillFn);
        this._demoRefillFn = null;
      }
      this._demoRefillFn = enqueueWindow;
      noteScheduler.addRefill(enqueueWindow);
      enqueueWindow(noteScheduler);

      noteScheduler.start();

      this.progressInterval = setInterval(() => {
        if (!this.isPlaying) return;
        const elapsed = (audioCore.now() - this.startTime) * 1000;
        if (elapsed >= song.durationMs) {
          this.stop();
          return;
        }
        this.updateProgress(song.id, elapsed, song.durationMs);
      }, 100);

      this.updateProgress(song.id, 0, song.durationMs);
      console.log("[Demo] play() streaming", events.length, "events");
    } catch (e) {
      console.error("[Demo] play() failed:", e);
    } finally {
      this._isStarting = false;
      const pendingSong = this._pendingSong;
      this._pendingSong = null;
      if (pendingSong) {
        this.play(pendingSong);
      }
    }
  }

  stop(triggerEnginePanic = true) {
    if (this._isStopping) return;
    this._isStopping = true;
    if (triggerEnginePanic) {
      // Explicit stop cancels an in-flight start. Panic-driven stop(false)
      // must not, because play() itself panics during normal setup.
      this._playGeneration += 1;
      this._pendingSong = null;
    }
    try {
      const wasActive = Boolean(
        this.isPlaying ||
        this._isStarting ||
        this.activeMidiNotes?.size > 0 ||
        this._demoRefillFn ||
        this.progressInterval,
      );
      this.isPlaying = false;
      this.clearTimers();
      if (this._demoRefillFn) {
        noteScheduler.removeRefill(this._demoRefillFn);
        this._demoRefillFn = null;
      }
      if (this.currentSong) {
        noteScheduler.discard("demo-" + this.currentSong);
      }
      if (this.progressInterval) {
        clearInterval(this.progressInterval);
        this.progressInterval = null;
      }

      for (const note of this.activeMidiNotes) {
        try {
          multiLayerEngine.noteOff(note);
        } catch (e) {}
        this.emitKeyVisual([note], false, 0);
      }
      this.activeMidiNotes.clear();
      this.emitKeyVisual([], false, 0);

      if (triggerEnginePanic && wasActive) {
        try {
          multiLayerEngine.setSustainPedal(false);
          multiLayerEngine.panic();
          if (arpeggiator && arpeggiator.enabled) {
            arpeggiator.stop();
          }
        } catch (e) {}
      }

      if (this._pinnedDemoInsts && multiLayerEngine.pcmEngine && typeof multiLayerEngine.pcmEngine.removePinnedInstruments === "function") {
        multiLayerEngine.pcmEngine.removePinnedInstruments(this._pinnedDemoInsts);
        this._pinnedDemoInsts = null;
      }

      this.updateButtons();
      if (this.currentSong) {
        this.updateProgress(this.currentSong, 0, 30000);
      }
    } finally {
      this._isStopping = false;
    }
  }

  clearTimers() {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
  }

  updateButtons() {
    this.allSongs.forEach((song) => {
      const btn = this.container.querySelector(`#demo-play-${song.id}`);
      if (!btn) return;
      const isThisSong = this.isPlaying && this.currentSong === song.id;
      btn.innerText = isThisSong ? "⏹ STOP" : "▶ PLAY";
      btn.classList.toggle("playing", isThisSong);
    });
  }

  updateProgress(songId, elapsed, durationMs) {
    const fill = this.container.querySelector(`#demo-progress-${songId}`);
    if (!fill) return;
    const pct = Math.min(100, (elapsed / durationMs) * 100);
    fill.style.width = `${pct}%`;
  }

  emitKeyVisual(notes, pressed, velocity = 95) {
    try {
      window.dispatchEvent(
        new CustomEvent("soundgig-keys-visual", {
          detail: { notes, pressed, velocity },
        }),
      );
    } catch (e) {}
  }
}

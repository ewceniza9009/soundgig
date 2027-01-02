/**
 * Ableton-Style Synchronized 12-Track Clip Looper — HARDENED STAGE BUILD
 *
 * - 12 independent clip slots backed by lazy per-track/per-layer buses
 * - Count-in start with downbeat pre-roll capture (-60ms clamped to 0), beat-snapped loop length
 * - Drift-free master clock phase alignment across active tracks + wake catch-up guard
 * - Per-track Mute (phase-preserving), orphan off/sustain cleanup, ghost-clip rejection
 * - PER-TRACK PRESET PRESERVATION: each track snapshots the full 4-layer
 *   combi (instruments, gains, octaves, per-layer FX) at record time and
 *   replays through dedicated looper buses. Live playing never collides.
 */

import { audioCore } from "../audio/audio-core.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { noteScheduler } from "../audio/lookahead-scheduler.js";
import { getTritonProgramById } from "../triton/combi-timbres.js";
import {
  identifyChord,
  midiToNoteName,
  chordSignature,
} from "../utils/chord-detection.js";
import { escapeHtml } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";

export const LOOPER_TRACK_COUNT = 12;

let __clipLooperHooked = false;
/** @type {ClipLooper | null} */
let __activeClipLooper = null;

export class ClipLooper {
  constructor(containerId, options = {}) {
    this.container = document.getElementById(containerId);
    this.bpm = Math.max(40, Math.min(240, Number(options.bpm ?? 120) || 120));
    this.beatsPerBar = options.beatsPerBar ?? 4;
    // Count-in mode: "wait" (first-note auto-start, zero click), "off" (instant), "1b" (1-bar click)
    this.countInMode =
      options.countInMode ??
      (options.countInBars === 1 ? "1b" : options.countInBars === 0 ? "off" : "wait");
    this.countInBars = this.countInMode === "1b" ? 1 : 0;
    this.snapToBeats = options.snapToBeats ?? true;
    this.seamGuardSec = options.seamGuardSec ?? 0.03;
    this.startLeadSec = options.startLeadSec ?? 0.05;
    this.looperGain = typeof options.looperGain === "number" ? options.looperGain : 0.35;

    this.tracks = Array.from({ length: LOOPER_TRACK_COUNT }, (_, id) =>
      this._blankTrack(id),
    );
    this.scenes = { A: null, B: null, C: null, D: null };
    this.activeScene = null;
    this.editingTrackId = null;
    this.selectedNoteIndex = null;

    this.MAX_EVENTS_PER_TRACK = 2000;

    this.armedTrackId = null;
    this.recordingTrackId = null;
    this.recordStartTime = 0;
    this.countInNodes = [];
    this._masterOriginSec = null;
    this._progressInterval = null;
    this._noteHookUnsub = null;

    // Real-time Chord Namer state: UI-side bookkeeping on main thread
    this._heldNotes = new Set(); // MIDI notes currently pressed live (when===0)
    this._currentChord = null; // identifyChord() result for the held set
    this._lastShownChord = null; // snapshot kept across the release gap
    this._richChord = null; // fullest voicing of current execution (sealed)
    this._history = []; // executed chords, newest last, trimmed to 5
    this._sealTimer = null; // debounce for finalizing a released chord

    __activeClipLooper = this;

    this.render();
    this.bindEvents();
    this.hookSynthEngine();
    this._subscribeLiveNotes();

    // Exactly one registration — panic() runs hooks AND the window event.
    if (typeof multiLayerEngine?.registerPanicHook === "function") {
      multiLayerEngine.registerPanicHook(() => this.stopAllPlayback());
    } else if (typeof window !== "undefined") {
      window.addEventListener("soundgig:panic", () => this.stopAllPlayback());
    }
  }

  _blankTrack(id) {
    return {
      id,
      state: "empty",
      muted: false,
      label: "",
      barCount: 0,
      events: [],
      resolvedEvents: [],
      activeNotes: new Set(),
      soundingNotes: new Set(),
      timers: new Set(),
      playToken: 0,
      progressTimer: null,
      iterStart: 0,
      baseIterStart: 0,
      iterIndex: 0,
      refill: null,
      nextIterStart: 0,
      loopLen: 0,
      countIn: null,
      preset: null, // snapshot taken at record start
      pinnedInsts: null,
      initialSustain: false,
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  // UI
  // ──────────────────────────────────────────────────────────────────────

  render() {
    if (!this.container) return;
    this.container.innerHTML = `
      <div class="looper-station">
        <div class="looper-header">
          <span class="looper-title">SESSION CLIP LOOPER</span>
          <div class="demo-vol-control">
            <span class="demo-vol-label">LOOP VOL</span>
            <input
              type="range"
              class="demo-vol-slider"
              id="looper-volume-slider"
              min="10"
              max="100"
              value="${Math.round(this.looperGain * 100)}"
              title="Session clip playback volume (rides under your live preset)"
            />
            <span class="demo-vol-pct" id="looper-vol-pct">${Math.round(this.looperGain * 100)}%</span>
          </div>
          <div class="looper-tempo-badge">
            <button type="button" class="looper-bpm-step" id="looper-bpm-dec" title="Decrease looper BPM">-</button>
            <span id="looper-bpm-display">${this.bpm} BPM</span>
            <button type="button" class="looper-bpm-step" id="looper-bpm-inc" title="Increase looper BPM">+</button>
            <span class="bar-count-badge">${this.beatsPerBar}/4</span>
          </div>
        </div>
        <div class="looper-controls-row" role="group" aria-label="Session looper master controls">
          <button type="button" class="looper-ctrl-btn looper-ctrl-play" id="looper-play-all" title="Start all recorded tracks in phase sync">▶ PLAY ALL</button>
          <button type="button" class="looper-ctrl-btn looper-ctrl-stop" id="looper-stop-all" title="Stop all recording and playback">■ STOP ALL</button>
          <button type="button" class="looper-ctrl-btn ${this.countInMode !== "off" ? "active" : ""}" id="looper-countin-btn" title="Cycle start mode: WAIT (start on first note, no click), OFF (instant record), 1B (1-bar metronome count-in)">COUNT: ${this._countInLabel()}</button>
          <button type="button" class="looper-ctrl-btn ${this.snapToBeats ? "active" : ""}" id="looper-snap-btn" title="Toggle beat-snapped loop length">SNAP: ${this.snapToBeats ? "BEAT" : "FREE"}</button>
          <div class="looper-scenes-bar" role="group" aria-label="Song section scenes">
            <span class="looper-scenes-lbl">SCENES</span>
            ${["A", "B", "C", "D"]
              .map(
                (k) =>
                  `<button type="button" class="looper-scene-btn${this.activeScene === k ? " active" : ""}${this.scenes[k] ? " has-data" : ""}" data-scene="${k}" title="Recall Scene ${k} (shift-click or press SAVE to overwrite)">${k}</button>`,
              )
              .join("")}
            <button type="button" class="looper-ctrl-btn" id="looper-scene-save-btn" title="Save current mute/active pattern to active scene">SAVE</button>
          </div>
        </div>
        <div class="chord-namer">
          <div class="chord-namer-head">
            <span class="chord-namer-label">▶ LIVE CHORD NAMER</span>
            <span class="chord-namer-current" id="chord-namer-current-name">—</span>
            <span class="chord-namer-current-notes" id="chord-namer-current-notes"></span>
          </div>
          <div class="chord-namer-history" id="chord-namer-history">
            <span class="chord-namer-history-label">LAST 5:</span>
            <span class="chord-namer-history-empty">—</span>
          </div>
        </div>
        <div class="looper-tracks-grid">
          ${this.tracks
            .map(
              (t) => `
            <div class="loop-slot-card state-${t.state}${t.muted ? " is-muted" : ""}" id="loop-slot-${t.id}">
              <div class="slot-head">
                <span class="slot-num">TRACK ${t.id + 1}</span>
                <span class="slot-status-pill" id="slot-status-${t.id}">${t.state.toUpperCase()}</span>
              </div>
              <div class="slot-meta" id="slot-meta-${t.id}">READY</div>
              <div class="slot-visualizer">
                <div class="slot-progress-bar" id="slot-progress-${t.id}"></div>
              </div>
              <div class="slot-actions">
                <button type="button" class="slot-btn rec-btn" data-track="${t.id}" data-action="rec" aria-label="Record or stop track ${t.id + 1}" title="Record / Stop track ${t.id + 1}">●</button>
                <button type="button" class="slot-btn play-btn" data-track="${t.id}" data-action="play" aria-label="Play or pause track ${t.id + 1}" title="Play / Pause track ${t.id + 1}">▶</button>
                <button type="button" class="slot-btn mute-btn" data-track="${t.id}" data-action="mute" aria-pressed="${t.muted}" title="Mute / Unmute track ${t.id + 1}">M</button>
                <button type="button" class="slot-btn quant-btn" data-track="${t.id}" data-action="quant" title="Quantize track ${t.id + 1} to 1/16 grid">Q</button>
                <button type="button" class="slot-btn edit-btn" data-track="${t.id}" data-action="edit" title="Open Piano-Roll editor for track ${t.id + 1}">✎</button>
                <button type="button" class="slot-btn clear-btn" data-track="${t.id}" data-action="clear" title="Clear track ${t.id + 1}">✕</button>
              </div>
            </div>
          `,
            )
            .join("")}
        </div>
      </div>
    `;

    this._paintNamer();
  }

  _subscribeLiveNotes() {
    if (typeof multiLayerEngine?.registerNoteHook !== "function") return;
    if (this._noteHookUnsub) this._noteHookUnsub();
    this._noteHookUnsub = multiLayerEngine.registerNoteHook((note, pressed, velocity, when) => {
      if (when !== 0) return; // scheduled playback — ignore
      if (pressed) {
        if (this._heldNotes.size === 0) {
          // Fresh execution begins: forget last execution's best voicing.
          this._richChord = null;
        }
        this._heldNotes.add(note);
      } else {
        this._heldNotes.delete(note);
      }
      this._recomputeCurrent();
      this._scheduleSeal();
      this._paintNamer();
    });
  }

  dispose() {
    this.stopAllPlayback();
    if (this._noteHookUnsub) {
      this._noteHookUnsub();
      this._noteHookUnsub = null;
    }
    if (__activeClipLooper === this) {
      __activeClipLooper = null;
    }
  }

  _recomputeCurrent() {
    if (this._heldNotes.size === 0) {
      this._currentChord = null;
      return;
    }
    const chord = {
      ...identifyChord([...this._heldNotes]),
      notes: [...this._heldNotes]
        .map((n) => midiToNoteName(n))
        .sort(
          (a, b) => this._pcIndex(a) - this._pcIndex(b) || a.localeCompare(b),
        ),
    };
    this._currentChord = chord;
    this._lastShownChord = chord;
    // Track the fullest voicing seen during this execution so sealing later
    // preserves the intended chord even if notes were lifted one at a time.
    if (!this._richChord || chord.pitchClasses.length >= this._richChord.pitchClasses.length) {
      this._richChord = chord;
    }
  }

  _pcIndex(noteName) {
    const pc = noteName.replace(/\d+$/, "");
    const order = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    return order.indexOf(pc);
  }

  _scheduleSeal() {
    if (this._sealTimer) clearTimeout(this._sealTimer);
    if (this._heldNotes.size > 0) {
      // Continue ringing out the current chord; keep it live while held.
      return;
    }
    // All keys released: after a short debounce, seal the fullest voicing of
    // the last execution into history. Older entries beyond MAX_HISTORY are
    // disposed.
    const chord = this._richChord || this._lastShownChord;
    this._sealTimer = setTimeout(() => {
      this._sealTimer = null;
      if (!chord || !chord.isChord || !chord.name) return;
      const sig = chordSignature(chord.pitchClasses || []);
      const last = this._history[this._history.length - 1];
      if (last && last.signature === sig) return; // consecutive duplicate
      this._history.push({
        signature: sig,
        name: chord.name,
        notes: chord.notes || [],
      });
      if (this._history.length > 5) this._history.shift();
      this._paintNamer();
    }, 180);
  }

  _paintNamer() {
    const nameEl = document.getElementById("chord-namer-current-name");
    const notesEl = document.getElementById("chord-namer-current-notes");
    const histEl = document.getElementById("chord-namer-history");
    if (nameEl) {
      const cur = this._currentChord;
      nameEl.textContent = cur && cur.name ? cur.name : "—";
      nameEl.classList.toggle("namer-active", !!cur);
    }
    if (notesEl) {
      const cur = this._currentChord;
      notesEl.innerHTML = cur && cur.notes && cur.notes.length > 0 ? escapeHtml(cur.notes.join(" · ")) : "";
    }
    if (histEl) {
      const empty = histEl.querySelector(".chord-namer-history-empty");
      const chips = Array.from(histEl.querySelectorAll(".chord-namer-chip"));
      if (this._history.length === 0) {
        chips.forEach((c) => c.remove());
        if (empty) empty.style.display = "";
      } else {
        if (empty) empty.style.display = "none";
        const wanted = this._history.length;
        // Reuse existing chips, add or remove extras to keep exactly _history.length
        while (chips.length < wanted) {
          const chip = document.createElement("span");
          chip.className = "chord-namer-chip";
          histEl.appendChild(chip);
          chips.push(chip);
        }
        while (chips.length > wanted) {
          histEl.removeChild(chips.pop());
        }
        this._history.forEach((h, i) => {
          chips[i].dataset.idx = String(i);
          chips[i].textContent = h.name;
        });
      }
    }
  }

  bindEvents() {
    if (!this.container) return;
    const volSlider = this.container.querySelector("#looper-volume-slider");
    const volPct = this.container.querySelector("#looper-vol-pct");
    if (volSlider) {
      volSlider.addEventListener("input", (e) => {
        const v = parseFloat(e.target.value) / 100;
        this.looperGain = v;
        if (volPct) volPct.textContent = `${Math.round(v * 100)}%`;
        this._updateAllLooperBusGains();
      });
    }

    const bpmEl = this.container.querySelector("#looper-bpm-display");
    const setBpm = (delta) => {
      this.bpm = Math.max(40, Math.min(240, this.bpm + delta));
      if (bpmEl) bpmEl.textContent = `${this.bpm} BPM`;
    };
    this.container.querySelector("#looper-bpm-dec")?.addEventListener("click", () => setBpm(-5));
    this.container.querySelector("#looper-bpm-inc")?.addEventListener("click", () => setBpm(5));
    this.container.querySelector("#looper-play-all")?.addEventListener("click", () => this.playAllTracks());
    this.container.querySelector("#looper-stop-all")?.addEventListener("click", () => this.stopAllPlayback());

    const countBtn = this.container.querySelector("#looper-countin-btn");
    countBtn?.addEventListener("click", () => {
      this._cycleCountInMode();
      countBtn.textContent = `COUNT: ${this._countInLabel()}`;
      countBtn.classList.toggle("active", this.countInMode !== "off");
    });

    const snapBtn = this.container.querySelector("#looper-snap-btn");
    snapBtn?.addEventListener("click", () => {
      this.snapToBeats = !this.snapToBeats;
      snapBtn.textContent = `SNAP: ${this.snapToBeats ? "BEAT" : "FREE"}`;
      snapBtn.classList.toggle("active", this.snapToBeats);
    });

    this.container.querySelectorAll(".looper-scene-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const key = btn.getAttribute("data-scene");
        if (!key) return;
        if (e.shiftKey || !this.scenes[key]) {
          this.saveScene(key);
        } else {
          this.recallScene(key);
        }
        this._paintScenesBar();
      });
    });

    this.container.querySelector("#looper-scene-save-btn")?.addEventListener("click", () => {
      const target = this.activeScene || "A";
      this.saveScene(target);
      this._paintScenesBar();
    });

    this.container.querySelectorAll(".slot-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const trackId = parseInt(btn.getAttribute("data-track"), 10);
        const track = this.tracks[trackId];
        if (!track) return;
        const action = btn.getAttribute("data-action");
        if (action === "rec") this.toggleRecord(trackId);
        else if (action === "play") this.togglePlay(trackId);
        else if (action === "mute") this.toggleMute(trackId);
        else if (action === "quant") this.quantizeTrack(trackId, "1/16");
        else if (action === "edit") this.openPianoRoll(trackId);
        else if (action === "clear") {
          const st = track.state;
          if (st === "recording" || st === "counting" || st === "armed")
            this.stopRecording(trackId);
          else this.clearTrack(trackId);
        }
      });
    });
  }

  updateTrackUi(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;
    const card = document.getElementById(`loop-slot-${trackId}`);
    const pill = document.getElementById(`slot-status-${trackId}`);
    if (!card || !pill) return;

    card.className = `loop-slot-card state-${track.state}${track.muted ? " is-muted" : ""}`;
    pill.innerText = track.muted && track.state === "playing" ? "MUTED" : track.state.toUpperCase();

    const meta = document.getElementById(`slot-meta-${trackId}`);
    if (meta) {
      if (track.state === "empty") {
        meta.textContent = "READY";
      } else if (track.state === "armed") {
        meta.textContent = "PLAY TO START";
      } else if (track.state === "counting") {
        meta.textContent = "COUNT-IN...";
      } else if (track.state === "recording") {
        meta.textContent = track.label || "RECORDING...";
      } else {
        const bars = track.barCount > 0 ? `${track.barCount}B` : `${track.loopLen.toFixed(1)}s`;
        meta.textContent = `${track.label || "CLIP"} · ${bars}`;
      }
    }

    const recBtn = card.querySelector(".rec-btn");
    if (recBtn) {
      recBtn.innerText =
        track.state === "recording"
          ? "■"
          : track.state === "armed"
            ? "■"
            : track.state === "counting"
              ? "…"
              : "●";
    }
    const playBtn = card.querySelector(".play-btn");
    if (playBtn) {
      playBtn.innerText = track.state === "playing" ? "❚❚" : "▶";
    }
    const muteBtn = card.querySelector(".mute-btn");
    if (muteBtn) {
      muteBtn.classList.toggle("active", !!track.muted);
      muteBtn.setAttribute("aria-pressed", String(!!track.muted));
    }
  }

  beatSec() {
    return 60 / this.bpm;
  }
  barSec() {
    return this.beatSec() * this.beatsPerBar;
  }

  // ──────────────────────────────────────────────────────────────────────
  // Preset snapshot / restore
  // ──────────────────────────────────────────────────────────────────────

  /**
   * Capture the current 4-layer combi state (or single-instrument state as a
   * 1-layer snapshot) at record time. Replayed by startPlayback through the
   * dedicated looper buses, so switching presets live never touches the loop.
   */
  _snapshotPreset() {
    const snap = { layers: [], isCombiMode: false, isTritonVaMode: false };

    if (
      multiLayerEngine.isCombiMode &&
      Array.isArray(multiLayerEngine.layers)
    ) {
      snap.isCombiMode = true;
      for (let i = 0; i < 4; i++) {
        const L = multiLayerEngine.layers[i] || {};
        snap.layers.push({
          inst: L.inst || "acoustic_grand_piano",
          gain: typeof L.gain === "number" ? L.gain : 1.0,
          oct: typeof L.oct === "number" ? L.oct : 0,
          fx: L.fx || "clean",
          enabled: L.enabled !== false,
          vaProg: L.vaProg ? L.vaProg.id : null,
        });
      }
    } else if (
      multiLayerEngine.isTritonVaMode &&
      multiLayerEngine.activeTritonVaProg
    ) {
      snap.isTritonVaMode = true;
      snap.layers.push({
        inst: "va:" + multiLayerEngine.activeTritonVaProg.id,
        gain: 1.0,
        oct: 0,
        fx: "clean",
        enabled: true,
        vaProg: multiLayerEngine.activeTritonVaProg.id,
      });
    } else {
      snap.layers.push({
        inst: multiLayerEngine.activeSingleInst || "acoustic_grand_piano",
        gain: 1.0,
        oct: 0,
        fx: "clean",
        enabled: true,
        vaProg: null,
      });
    }
    return snap;
  }

  _describePreset(preset) {
    if (!preset || !Array.isArray(preset.layers) || preset.layers.length === 0) {
      return "CLIP";
    }
    if (preset.isCombiMode && multiLayerEngine?.activeCombi?.name) {
      return String(multiLayerEngine.activeCombi.name).slice(0, 20);
    }
    if (preset.isTritonVaMode && multiLayerEngine?.activeTritonVaProg?.name) {
      return String(multiLayerEngine.activeTritonVaProg.name).slice(0, 20);
    }
    const raw = String(preset.layers[0]?.inst || "Piano").replace(/^(va:|soundfont:|sf_)/, "");
    const pretty = raw
      .split(/[_-]+/)
      .filter(Boolean)
      .slice(0, 3)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
    return (pretty || "CLIP").slice(0, 20);
  }

  _applyPresetToLooperBuses(trackId, preset) {
    const pcm = multiLayerEngine.pcmEngine;
    if (!pcm) return;
    if (typeof pcm.setLooperTrackFx !== "function") {
      console.warn("[Looper] pcmEngine missing setLooperTrackFx");
      return;
    }
    const activeLayers = (preset.layers || []).filter((l) => l && l.enabled);
    const layerNorm = activeLayers.length > 1 ? 1 / Math.sqrt(activeLayers.length) : 1.0;
    for (let slot = 0; slot < 4; slot++) {
      const L = preset.layers[slot];
      const fx = L ? L.fx : "clean";
      const g = L && L.enabled ? (typeof L.gain === "number" ? L.gain : 1.0) * layerNorm * this.looperGain : 0.0;
      try {
        pcm.setLooperTrackFx(trackId, slot, fx);
        if (pcm.setLooperTrackGain) {
          pcm.setLooperTrackGain(trackId, slot, g);
        }
      } catch (e) {
        console.warn("[Looper] _applyPresetToLooperBuses error", e);
      }
    }
  }

  _updateAllLooperBusGains() {
    const pcm = multiLayerEngine.pcmEngine;
    if (!pcm || typeof pcm.setLooperTrackGain !== "function") return;
    this.tracks.forEach((track, trackId) => {
      if (!track.preset || !track.preset.layers) return;
      const activeLayers = track.preset.layers.filter((l) => l && l.enabled);
      const layerNorm = activeLayers.length > 1 ? 1 / Math.sqrt(activeLayers.length) : 1.0;
      for (let slot = 0; slot < 4; slot++) {
        const L = track.preset.layers[slot];
        if (L && L.enabled) {
          const g = (typeof L.gain === "number" ? L.gain : 1.0) * layerNorm * this.looperGain;
          pcm.setLooperTrackGain(trackId, slot, g);
        }
      }
    });
  }

  // ──────────────────────────────────────────────────────────────────────
  // Engine hooks — capture live input
  // ──────────────────────────────────────────────────────────────────────

  _countInLabel() {
    if (this.countInMode === "wait") return "WAIT";
    if (this.countInMode === "1b") return "1B";
    return "OFF";
  }

  _cycleCountInMode() {
    const order = ["wait", "off", "1b"];
    const next = order[(order.indexOf(this.countInMode) + 1) % order.length];
    this.countInMode = next;
    this.countInBars = next === "1b" ? 1 : 0;
  }

  _cancelArmed(trackId) {
    const track = this.tracks[trackId];
    if (this.armedTrackId === trackId) {
      this.armedTrackId = null;
    }
    if (!track || track.state !== "armed") return;
    track.state = track.events.some((e) => e.type === "on") ? "stopped" : "empty";
    this.updateTrackUi(trackId);
  }

  _captureEvent(ev) {
    if (multiLayerEngine._schedAuthor) return;
    // First-note auto-start: silently arm on REC, begin loop clock at the exact first note-on.
    if (this.armedTrackId !== null) {
      if (ev.type !== "on") return;
      const armedId = this.armedTrackId;
      this.armedTrackId = null;
      this._beginRecordingAt(armedId, audioCore.now());
    }
    if (this.recordingTrackId === null) return;
    const track = this.tracks[this.recordingTrackId];
    if (!track || track.state !== "recording") return;
    const rawOffset = audioCore.now() - this.recordStartTime;
    // Allow a small 60ms downbeat pre-roll clamped to time=0 so tight attacks aren't dropped.
    if (rawOffset < -0.06) return;
    const offset = Math.max(0, rawOffset);
    if (track.events.length >= this.MAX_EVENTS_PER_TRACK) return;
    track.events.push({ ...ev, time: offset });
  }

  hookSynthEngine() {
    if (__clipLooperHooked) return;
    __clipLooperHooked = true;

    const origMlOn = multiLayerEngine.noteOn.bind(multiLayerEngine);
    const origMlOff = multiLayerEngine.noteOff.bind(multiLayerEngine);
    const origMlSus = multiLayerEngine.setSustainPedal.bind(multiLayerEngine);

    multiLayerEngine.noteOn = (note, vel, when) => {
      origMlOn(note, vel, when);
      __activeClipLooper?._captureEvent({ type: "on", note, vel, time: 0 });
    };

    multiLayerEngine.noteOff = (note, when) => {
      origMlOff(note, when);
      __activeClipLooper?._captureEvent({ type: "off", note, time: 0 });
    };

    if (typeof multiLayerEngine.fastNoteOff === "function") {
      const origMlFastOff = multiLayerEngine.fastNoteOff.bind(multiLayerEngine);
      multiLayerEngine.fastNoteOff = (note, when) => {
        origMlFastOff(note, when);
        __activeClipLooper?._captureEvent({ type: "off", note, time: 0 });
      };
    }

    multiLayerEngine.setSustainPedal = (down, when) => {
      origMlSus(down, when);
      __activeClipLooper?._captureEvent({ type: "sustain", down: !!down, time: 0 });
    };

    // Capture hardware USB MIDI notes & sustain pedal events coming from Rust telemetry
    multiLayerEngine._onHardwareMidiNote = (note, isDown, vel) => {
      const self = __activeClipLooper;
      if (!self) return;
      if (isDown) {
        self._captureEvent({ type: "on", note, vel: vel || 96, time: 0 });
      } else {
        self._captureEvent({ type: "off", note, time: 0 });
      }
    };

    multiLayerEngine._onHardwareMidiSustain = (down) => {
      __activeClipLooper?._captureEvent({ type: "sustain", down: !!down, time: 0 });
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  // Recording
  // ──────────────────────────────────────────────────────────────────────

  toggleRecord(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;

    if (
      this.recordingTrackId === trackId ||
      this.armedTrackId === trackId ||
      track.state === "counting"
    ) {
      this.stopRecording(trackId);
      return;
    }

    if (this.armedTrackId !== null) {
      this._cancelArmed(this.armedTrackId);
    }
    if (this.recordingTrackId !== null)
      this.finishRecording(this.recordingTrackId);
    this.tracks.forEach((t, i) => {
      if (t.state === "counting") this._cancelCountIn(i);
    });

    if (track.state === "playing") {
      this.stopPlayback(trackId);
      track.state = "stopped";
    }

    if (
      track.pinnedInsts &&
      multiLayerEngine.pcmEngine &&
      typeof multiLayerEngine.pcmEngine.unpinLooperInstruments === "function"
    ) {
      multiLayerEngine.pcmEngine.unpinLooperInstruments(track.pinnedInsts);
    }
    track.pinnedInsts = null;
    track.events = [];
    track.resolvedEvents = [];
    track.loopLen = 0;
    track.barCount = 0;
    track.muted = false;
    track.label = "";
    track.preset = null;

    if (this.countInMode === "wait") {
      this.armedTrackId = trackId;
      track.state = "armed";
      this.updateTrackUi(trackId);
    } else if (this.countInMode === "1b" || this.countInBars > 0) {
      this._startCountIn(trackId);
    } else {
      this._beginRecordingAt(trackId, audioCore.now());
    }
  }

  _startCountIn(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;

    track.state = "counting";
    this.updateTrackUi(trackId);

    const beat = this.beatSec();
    const countInBeats = this.countInBars * this.beatsPerBar;
    const now = audioCore.now();
    const startAt = now + 0.1;
    const recordAt = startAt + countInBeats * beat;

    this._scheduleCountInClicks(startAt, countInBeats, beat);

    const delayMs = Math.max(0, (recordAt - now) * 1000);
    track.countIn = {
      timerId: setTimeout(() => {
        track.countIn = null;
        if (track.state !== "counting") return;
        this._beginRecordingAt(trackId, audioCore.now());
      }, delayMs),
    };
  }

  _cancelCountIn(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;
    if (track.countIn) {
      clearTimeout(track.countIn.timerId);
      track.countIn = null;
    }
    this._stopCountInClicks();
    track.state = track.events.length > 0 ? "stopped" : "empty";
    this.updateTrackUi(trackId);
  }

  _scheduleCountInClicks(startAt, beats, beatSec) {
    this._stopCountInClicks();
    if (typeof window !== "undefined" && window.__SOUNDGIG_NATIVE__ && window.rustBridge?.enabled) {
      const now = audioCore.now();
      for (let i = 0; i < beats; i++) {
        const t = startAt + i * beatSec;
        const downbeat = i % this.beatsPerBar === 0;
        window.rustBridge.playBankNote(
          "rx7_drums",
          downbeat ? 75 : 37,
          downbeat ? 115 : 88,
          downbeat ? 1.0 : 0.75,
          t,
          now,
        );
      }
      return;
    }
    const ctx = audioCore.ctx;
    if (!ctx) return;
    for (let i = 0; i < beats; i++) {
      const t = startAt + i * beatSec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const downbeat = i % this.beatsPerBar === 0;
      osc.type = "square";
      osc.frequency.value = downbeat ? 1600 : 1000;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(downbeat ? 0.35 : 0.2, t + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.06);
      this.countInNodes.push(osc);
    }
  }

  _stopCountInClicks() {
    this.countInNodes.forEach((o) => {
      try {
        o.stop();
      } catch (_) {}
    });
    this.countInNodes = [];
  }

  _beginRecordingAt(trackId, startAt) {
    const track = this.tracks[trackId];
    if (!track) return;

    this.recordingTrackId = trackId;
    this.recordStartTime = startAt;

    // FREEZE THE PRESET NOW — this is what the loop will always sound like.
    track.preset = this._snapshotPreset();
    track.label = this._describePreset(track.preset);

    // PIN the frozen preset's instruments so budget-bounded eviction can never
    // drop them mid-session (evicted instruments → silent clip playback).
    const pcmEngineForPin = multiLayerEngine.pcmEngine;
    const pinnedIds = (track.preset.layers || [])
      .map((l) => l && l.inst)
      .filter(Boolean);
    track.pinnedInsts = pinnedIds;
    if (pcmEngineForPin && typeof pcmEngineForPin.pinLooperInstruments === "function") {
      pcmEngineForPin.pinLooperInstruments(pinnedIds);
    }

    // Initial sustain state.
    let initialSustain = false;
    if (typeof multiLayerEngine.getSustainPedal === "function") {
      initialSustain = !!multiLayerEngine.getSustainPedal();
    } else if (typeof multiLayerEngine.sustainPedalActive === "boolean") {
      initialSustain = multiLayerEngine.sustainPedalActive;
    } else if (typeof multiLayerEngine.sustainPedal === "boolean") {
      initialSustain = multiLayerEngine.sustainPedal;
    } else if (multiLayerEngine.pcmEngine?.sustainPedal) {
      initialSustain = true;
    }
    track.initialSustain = initialSustain;
    if (initialSustain) {
      track.events.push({ type: "sustain", down: true, time: 0 });
    }

    // Start this track's looper buses from the current pedal state so a clip
    // recorded with sustain OFF never inherits a leftover sustain flag from a
    // previously played clip (each bus holds its own sticky sustainActive bit).
    const pcm = multiLayerEngine.pcmEngine;
    if (pcm && typeof pcm.setLooperTrackSustain === "function") {
      pcm.setLooperTrackSustain(trackId, initialSustain);
    }

    track.state = "recording";
    this.updateTrackUi(trackId);
  }

  stopRecording(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;

    if (this.armedTrackId === trackId || track.state === "armed") {
      this._cancelArmed(trackId);
      return;
    }
    if (track.countIn) {
      clearTimeout(track.countIn.timerId);
      track.countIn = null;
      this._stopCountInClicks();
      track.state = track.events.some((e) => e.type === "on") ? "stopped" : "empty";
      this.updateTrackUi(trackId);
      return;
    }
    if (this.recordingTrackId !== trackId) return;
    this.finishRecording(trackId);
  }

  finishRecording(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;

    const elapsed = Math.max(0, audioCore.now() - this.recordStartTime);
    this.recordingTrackId = null;
    this.recordStartTime = 0;
    this._stopCountInClicks();

    // Reject empty / sustain-only recordings with zero note-on events so no ghost loop is created.
    if (!track.events.some((e) => e.type === "on")) {
      if (
        track.pinnedInsts &&
        multiLayerEngine.pcmEngine &&
        typeof multiLayerEngine.pcmEngine.unpinLooperInstruments === "function"
      ) {
        multiLayerEngine.pcmEngine.unpinLooperInstruments(track.pinnedInsts);
      }
      track.pinnedInsts = null;
      track.events = [];
      track.resolvedEvents = [];
      track.loopLen = 0;
      track.barCount = 0;
      track.label = "";
      track.preset = null;
      track.state = "empty";
      this.updateTrackUi(trackId);
      return;
    }

    // 1) Loop length — never round DOWN below the actual played phrase.
    let loopLen = elapsed;
    if (this.snapToBeats) {
      const beat = this.beatSec();
      const beats = Math.max(1, Math.ceil(Math.max(0.01, elapsed - 0.05) / beat));
      loopLen = beats * beat;
    }
    loopLen = Math.max(loopLen, this.beatSec());

    const seamTime = Math.max(0.01, loopLen - this.seamGuardSec);

    // 2) Release sustain if held at STOP (at seamTime so it is never trimmed out).
    const lastSus = [...track.events]
      .reverse()
      .find((e) => e.type === "sustain");
    if (lastSus && lastSus.down) {
      track.events.push({ type: "sustain", down: false, time: seamTime });
    }

    // 3) Close open notes 30ms before seam.
    const open = new Map();
    track.events.forEach((e) => {
      if (e.type === "on") open.set(e.note, true);
      else if (e.type === "off") open.delete(e.note);
    });
    open.forEach((_, note) => {
      track.events.push({
        type: "off",
        note,
        time: seamTime,
      });
    });

    // 4) Drop orphan off events (releases with no matching on).
    const seen = new Set();
    const cleaned = [];
    track.events.forEach((e) => {
      if (e.type === "on") {
        seen.add(e.note);
        cleaned.push(e);
      } else if (e.type === "off") {
        if (seen.has(e.note)) {
          seen.delete(e.note);
          cleaned.push(e);
        }
      } else {
        cleaned.push(e);
      }
    });
    track.events = cleaned;

    // 5) Trim to loop (inclusive of seamTime).
    track.events = track.events.filter((e) => e.time < loopLen);

    // 6) Sort.
    track.events.sort((a, b) => a.time - b.time);

    track.loopLen = Math.round(loopLen * 1000) / 1000;
    track.barCount = Math.max(1, Math.round(track.loopLen / Math.max(0.25, this.barSec())));
    if (!track.label) track.label = this._describePreset(track.preset);
    // 7) Resolve sustain pedal into exact effective note-off timestamps so
    //    both Native Rust and WebAudio playback preserve sustain 100% faithfully
    //    without colliding with the live keyboard's sustain pedal.
    track.resolvedEvents = this._resolvePlaybackEvents(
      track.events,
      track.loopLen,
      track.initialSustain,
    );
    track.state = "playing";
    this.startPlayback(trackId);
    this.updateTrackUi(trackId);
  }

  /**
   * Convert raw recorded events (`on`, `off`, `sustain`) into a resolved
   * playback list (`on`, `off`) where any note released while the sustain
   * pedal is down is held until the sustain pedal releases (or loop seam).
   */
  _resolvePlaybackEvents(events, loopLen, initialSustain = false) {
    const seamTime = Math.max(0.01, loopLen - this.seamGuardSec);
    let sustainDown = !!initialSustain;
    const heldKeys = new Set();
    const sustainedNotes = new Set();
    const resolved = [];

    for (const e of events) {
      const t = Math.max(0, Math.min(seamTime, e.time));
      if (e.type === "on") {
        // Re-striking a note that is already ringing under sustain: remove from
        // sustained set so the new strike owns its release.
        sustainedNotes.delete(e.note);
        heldKeys.add(e.note);
        resolved.push({ type: "on", note: e.note, vel: e.vel, time: t });
      } else if (e.type === "off") {
        heldKeys.delete(e.note);
        if (sustainDown) {
          sustainedNotes.add(e.note);
        } else {
          resolved.push({ type: "off", note: e.note, time: t });
        }
      } else if (e.type === "sustain") {
        const nextDown = !!e.down;
        if (sustainDown && !nextDown) {
          // Pedal lifted: release every note that was held only by sustain.
          sustainedNotes.forEach((note) => {
            if (!heldKeys.has(note)) {
              resolved.push({ type: "off", note, time: t });
            }
          });
          sustainedNotes.clear();
        }
        sustainDown = nextDown;
      }
    }

    // Flush any notes still held or sustained at the loop seam so they never
    // hang across iterations.
    const remaining = new Set([...heldKeys, ...sustainedNotes]);
    remaining.forEach((note) => {
      resolved.push({ type: "off", note, time: seamTime });
    });

    // Sort by time; at identical timestamps put `off` before `on` so a
    // re-trigger is never immediately silenced by a simultaneous release.
    resolved.sort((a, b) => {
      if (a.time !== b.time) return a.time - b.time;
      if (a.type === b.type) return 0;
      return a.type === "off" ? -1 : 1;
    });

    return resolved;
  }

  // ──────────────────────────────────────────────────────────────────────
  // Playback — routed through dedicated looper buses with the frozen preset
  // ──────────────────────────────────────────────────────────────────────

  togglePlay(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;
    if (audioCore && typeof audioCore.ensureRunning === "function") {
      audioCore.ensureRunning();
    }
    if (track.state === "playing") {
      this.stopPlayback(trackId);
      track.state = "stopped";
    } else if (track.events.length > 0) {
      track.state = "playing";
      this.startPlayback(trackId);
    }
    this.updateTrackUi(trackId);
  }

  toggleMute(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;
    track.muted = !track.muted;
    if (track.muted) {
      this._releaseTrackVoices(trackId, track);
    }
    this.updateTrackUi(trackId);
  }

  playAllTracks() {
    if (audioCore && typeof audioCore.ensureRunning === "function") {
      audioCore.ensureRunning();
    }
    this.tracks.forEach((track, idx) => {
      if (track.state === "stopped" && track.events.length > 0) {
        track.state = "playing";
        this.startPlayback(idx);
        this.updateTrackUi(idx);
      }
    });
  }

  _ensureProgressLoop() {
    if (this._progressInterval || typeof document === "undefined") return;
    this._progressInterval = setInterval(() => {
      if (document.hidden === true) return;
      let anyPlaying = false;
      const now = audioCore.now();
      for (const track of this.tracks) {
        if (track.state !== "playing" || !(track.loopLen > 0)) continue;
        anyPlaying = true;
        const progressEl = document.getElementById(`slot-progress-${track.id}`);
        if (progressEl) {
          const pos = Math.max(0, now - track.iterStart);
          const pct = Math.min(100, ((pos % track.loopLen) / track.loopLen) * 100);
          progressEl.style.width = `${pct.toFixed(1)}%`;
        }
      }
      if (!anyPlaying) {
        this._stopProgressLoopIfIdle();
      }
    }, 60);
  }

  _stopProgressLoopIfIdle() {
    if (!this._progressInterval) return;
    const anyPlaying = this.tracks.some((t) => t.state === "playing");
    if (!anyPlaying) {
      clearInterval(this._progressInterval);
      this._progressInterval = null;
      this._masterOriginSec = null;
    }
  }

  startPlayback(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;
    if (audioCore && typeof audioCore.ensureRunning === "function") {
      audioCore.ensureRunning();
    }
    this.stopPlayback(trackId);
    track.state = "playing";
    if (!track.preset) track.preset = this._snapshotPreset();
    if (!track.label) track.label = this._describePreset(track.preset);

    // Re-pin (idempotent) — a clip played later must keep its instruments
    // protected from eviction too.
    if (track.pinnedInsts && multiLayerEngine.pcmEngine &&
        typeof multiLayerEngine.pcmEngine.pinLooperInstruments === "function") {
      multiLayerEngine.pcmEngine.pinLooperInstruments(track.pinnedInsts);
    }

    // Preload / kick async decode for any non-loaded PCM instruments in this preset
    if (track.preset.layers && multiLayerEngine.pcmEngine) {
      for (const L of track.preset.layers) {
        if (L && L.enabled && L.inst && !L.inst.startsWith("va:") && !L.vaProg) {
          if (!multiLayerEngine.pcmEngine.decodedBuffers.has(L.inst)) {
            multiLayerEngine.pcmEngine.decodeEmbeddedAnchors(L.inst).catch(() => {});
          }
        }
      }
    }

    // Reset looper bus sustain state to avoid drift from prior presets
    // (worklet nodes persist across preset changes; this ensures a clean start)
    const pcm = multiLayerEngine.pcmEngine;
    if (pcm && typeof pcm.setLooperTrackSustain === "function") {
      pcm.setLooperTrackSustain(trackId, false);
    }

    const loopLen = track.loopLen > 0 ? track.loopLen : this.barSec();
    if (!Array.isArray(track.resolvedEvents) || track.resolvedEvents.length === 0) {
      track.resolvedEvents = this._resolvePlaybackEvents(
        track.events,
        loopLen,
        track.initialSustain,
      );
    }
    const events = track.resolvedEvents.slice();
    const preset = track.preset;

    // Push the frozen preset FX + gains into this track's dedicated buses.
    this._applyPresetToLooperBuses(trackId, preset);

    // Playback start diagnostics: logs the frozen preset composition once per
    // playback so silent-playback reports can be traced to a specific layer.
    try {
      const sum = (preset.layers || [])
        .map((l, i) => `${i}:${l && l.enabled ? l.inst : "off"}@${l && typeof l.gain === "number" ? l.gain.toFixed(2) : "0"}`)
        .join(" ");
      console.log(`[Looper] playback start: track ${trackId}, combi=${!!preset.isCombiMode}, loop=${loopLen.toFixed(2)}s, events=${events.length} — ${sum}`);
    } catch (e) {}

    const token = ++track.playToken;
    const now = audioCore.now();
    const lead = Math.min(
      this.startLeadSec,
      noteScheduler.scheduleAheadSec * 0.5,
    );

    const otherPlaying = this.tracks.some((t, idx) => idx !== trackId && t.state === "playing");
    if (!otherPlaying || this._masterOriginSec === null) {
      this._masterOriginSec = now + lead;
      track.baseIterStart = this._masterOriginSec;
    } else {
      const beat = Math.max(0.15, this.beatSec());
      const elapsed = Math.max(0, now + lead - this._masterOriginSec);
      const nextBeat = Math.ceil(elapsed / beat) * beat;
      track.baseIterStart = this._masterOriginSec + nextBeat;
    }
    track.iterIndex = 0;
    track.iterStart = track.baseIterStart;
    track.nextIterStart = track.baseIterStart;

    const scheduleTrackTimer = (delayMs, fn) => {
      const id = setTimeout(() => {
        track.timers.delete(id);
        if (track.state !== "playing" || track.playToken !== token) return;
        fn();
      }, Math.max(0, delayMs));
      track.timers.add(id);
      return id;
    };

    const scheduleOneIteration = () => {
      if (track.state !== "playing" || track.playToken !== token) return;

      let iterStartSec = track.baseIterStart + track.iterIndex * loopLen;
      const curNow = audioCore.now();
      // Sleep / background catch-up guard: never fire a burst of stale iterations after tab wake.
      if (curNow - iterStartSec > loopLen) {
        track.baseIterStart = curNow + lead;
        track.iterIndex = 0;
        iterStartSec = track.baseIterStart;
      }
      track.iterStart = iterStartSec;

      events.forEach((e) => {
        const at = iterStartSec + e.time;
        const delayMs = Math.max(0, (at - curNow) * 1000);
        scheduleTrackTimer(delayMs, () => {
          if (e.type === "on") {
            if (track.muted) return;
            track.soundingNotes.add(e.note);
            track.activeNotes.add(e.note);
            this._playLooperEvent(trackId, preset, e.note, e.vel, 0, token);
          } else if (e.type === "off") {
            const wasSounding = track.soundingNotes.has(e.note) || track.activeNotes.has(e.note);
            track.soundingNotes.delete(e.note);
            track.activeNotes.delete(e.note);
            if (!track.muted || wasSounding) {
              this._stopLooperEvent(trackId, preset, e.note, 0, token);
            }
          }
        });
      });

      track.iterIndex += 1;
      const nextStartSec = track.baseIterStart + track.iterIndex * loopLen;
      track.nextIterStart = nextStartSec;
      const nextDelayMs = Math.max(10, (nextStartSec - audioCore.now()) * 1000);
      scheduleTrackTimer(nextDelayMs, () => {
        scheduleOneIteration();
      });
    };

    scheduleOneIteration();
    this._ensureProgressLoop();
  }

  _playLooperEvent(trackId, preset, midiNote, velocity, at, token = null) {
    const track = this.tracks[trackId];
    for (let slot = 0; slot < 4; slot++) {
      const L = preset.layers[slot];
      if (!L || !L.enabled) continue;
      const transposed = Math.max(
        21,
        Math.min(108, midiNote + (L.oct || 0) * 12),
      );

      // 1. Virtual Analog (VA) Synth Timbre Route (Triton VA / Combi VA layers)
      const isVa = !!(L.vaProg || (L.inst && L.inst.startsWith("va:")));
      if (isVa) {
        const progId = L.vaProg || L.inst.slice(3);
        const prog = typeof getTritonProgramById === "function" ? getTritonProgramById(progId) : null;
        if (prog && typeof multiLayerEngine.getVaEngineFor === "function") {
          const activeLayers = (preset.layers || []).filter((l) => l && l.enabled);
          const layerNorm = activeLayers.length > 1 ? 1 / Math.sqrt(activeLayers.length) : 1.0;
          const effectiveGain = (typeof L.gain === "number" ? L.gain : 1.0) * layerNorm * this.looperGain;
          const va = multiLayerEngine.getVaEngineFor(prog, effectiveGain, slot);
          if (va && typeof va.noteOn === "function") {
            const now = audioCore.now();
            const delaySec = at > 0 ? Math.max(0, at - now) : 0;
            if (delaySec > 0.005) {
              const id = setTimeout(() => {
                track?.timers?.delete(id);
                if (!track || track.state !== "playing" || track.muted) return;
                if (token !== null && track.playToken !== token) return;
                va.noteOn(transposed, velocity, 0);
              }, delaySec * 1000);
              track?.timers?.add(id);
            } else {
              va.noteOn(transposed, velocity, 0);
            }
            continue;
          }
        }
      }

      // 2. PCM Sample Engine Route
      const pcm = multiLayerEngine.pcmEngine;
      if (!pcm || typeof pcm.playLooperNote !== "function") continue;

      const activeLayers = (preset.layers || []).filter((l) => l && l.enabled);
      const layerNorm = activeLayers.length > 1 ? 1 / Math.sqrt(activeLayers.length) : 1.0;
      const isNative = typeof window !== "undefined" && !!(window.__SOUNDGIG_NATIVE__ && window.rustBridge);
      const gainArg = isNative
        ? Math.max(0.15, (typeof L.gain === "number" ? L.gain : 1.0) * layerNorm * Math.max(0.4, this.looperGain * 2.0))
        : 1.0;

      try {
        const voice = pcm.playLooperNote(
          trackId,
          slot,
          L.inst,
          transposed,
          velocity,
          gainArg,
          at,
        );
        if (!voice) {
          if (pcm.decodeEmbeddedAnchors) {
            pcm.decodeEmbeddedAnchors(L.inst).catch(() => {});
          }
        }
      } catch (e) {}
    }
  }

  _stopLooperEvent(trackId, preset, midiNote, at, token = null) {
    const track = this.tracks[trackId];
    for (let slot = 0; slot < 4; slot++) {
      const L = preset.layers[slot];
      if (!L || !L.enabled) continue;
      const transposed = Math.max(
        21,
        Math.min(108, midiNote + (L.oct || 0) * 12),
      );

      // 1. Virtual Analog (VA) Synth Timbre Route
      const isVa = !!(L.vaProg || (L.inst && L.inst.startsWith("va:")));
      if (isVa) {
        const progId = L.vaProg || L.inst.slice(3);
        const prog = typeof getTritonProgramById === "function" ? getTritonProgramById(progId) : null;
        if (prog && typeof multiLayerEngine.getVaEngineFor === "function") {
          const va = multiLayerEngine.getVaEngineFor(prog, L.gain || 1.0, slot);
          if (va && typeof va.noteOff === "function") {
            const now = audioCore.now();
            const delaySec = at > 0 ? Math.max(0, at - now) : 0;
            if (delaySec > 0.005) {
              const id = setTimeout(() => {
                track?.timers?.delete(id);
                if (token !== null && track && track.playToken !== token) return;
                va.noteOff(transposed, 0);
              }, delaySec * 1000);
              track?.timers?.add(id);
            } else {
              va.noteOff(transposed, 0);
            }
            continue;
          }
        }
      }

      // 2. PCM Sample Engine Route
      const pcm = multiLayerEngine.pcmEngine;
      if (!pcm || typeof pcm.stopLooperNote !== "function") continue;

      try {
        pcm.stopLooperNote(trackId, slot, L.inst, transposed, at);
      } catch (e) {}
    }
  }

  _releaseTrackVoices(trackId, track) {
    if (!track) return;
    const toRelease = new Set([
      ...(track.soundingNotes || []),
      ...(track.activeNotes || []),
    ]);
    toRelease.forEach((note) => {
      for (let slot = 0; slot < 4; slot++) {
        const L = track.preset?.layers?.[slot];
        if (!L) continue;
        const transposed = Math.max(
          21,
          Math.min(108, note + (L.oct || 0) * 12),
        );
        const isVa = !!(L.vaProg || (L.inst && L.inst.startsWith("va:")));
        if (isVa) {
          const progId = L.vaProg || L.inst.slice(3);
          const prog = typeof getTritonProgramById === "function" ? getTritonProgramById(progId) : null;
          if (prog && typeof multiLayerEngine.getVaEngineFor === "function") {
            const va = multiLayerEngine.getVaEngineFor(prog, L.gain || 1.0, slot);
            if (va && typeof va.noteOff === "function") {
              va.noteOff(transposed);
            }
          }
        } else {
          const pcm = multiLayerEngine.pcmEngine;
          if (pcm) {
            try {
              pcm.stopLooperNote(trackId, slot, L.inst, transposed, 0);
            } catch (e) {}
          }
        }
      }
    });

    const pcm = multiLayerEngine.pcmEngine;
    if (pcm && pcm.looperInserts && pcm.looperInserts[trackId]) {
      try {
        pcm.clearLooperTrack(trackId);
      } catch (e) {}
      if (pcm && typeof pcm.setLooperTrackSustain === "function") {
        pcm.setLooperTrackSustain(trackId, false);
      }
    }
    if (track.soundingNotes) track.soundingNotes.clear();
    track.activeNotes.clear();
  }

  stopPlayback(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;

    // Invalidate any in-flight callbacks and cancel every pending timer for this track.
    track.playToken++;
    if (track.timers) {
      for (const id of track.timers) {
        clearTimeout(id);
      }
      track.timers.clear();
    }
    if (track.progressTimer) {
      clearInterval(track.progressTimer);
      track.progressTimer = null;
    }
    const progressEl = document.getElementById(`slot-progress-${trackId}`);
    if (progressEl) {
      progressEl.style.width = "0%";
    }

    if (track.refill) {
      noteScheduler.removeRefill(track.refill);
      track.refill = null;
    }

    // Cancel any events this track had scheduled.
    noteScheduler.discard("looper-" + trackId);
    this._releaseTrackVoices(trackId, track);
    this._stopProgressLoopIfIdle();
  }

  clearTrack(trackId) {
    const track = this.tracks[trackId];
    if (!track) return;
    if (this.armedTrackId === trackId) {
      this.armedTrackId = null;
    }
    if (this.recordingTrackId === trackId) {
      this.recordingTrackId = null;
      this.recordStartTime = 0;
    }
    this.stopPlayback(trackId);
    if (track.countIn) {
      clearTimeout(track.countIn.timerId);
      track.countIn = null;
    }
    this._stopCountInClicks();
    if (track.pinnedInsts && multiLayerEngine.pcmEngine &&
        typeof multiLayerEngine.pcmEngine.unpinLooperInstruments === "function") {
      multiLayerEngine.pcmEngine.unpinLooperInstruments(track.pinnedInsts);
    }
    track.pinnedInsts = null;
    track.events = [];
    track.resolvedEvents = [];
    track.loopLen = 0;
    track.barCount = 0;
    track.muted = false;
    track.label = "";
    track.preset = null;
    track.state = "empty";
    this.updateTrackUi(trackId);
  }

  stopAllPlayback() {
    this._stopCountInClicks();
    if (this._sealTimer) {
      clearTimeout(this._sealTimer);
      this._sealTimer = null;
    }
    if (this.armedTrackId !== null) {
      this._cancelArmed(this.armedTrackId);
    }
    if (this.recordingTrackId !== null) {
      this.stopRecording(this.recordingTrackId);
    }
    this.tracks.forEach((track, idx) => {
      if (track.countIn) {
        clearTimeout(track.countIn.timerId);
        track.countIn = null;
      }
      if (
        track.state === "playing" ||
        track.state === "counting" ||
        track.state === "armed" ||
        track.state === "recording"
      ) {
        this.stopPlayback(idx);
        track.state = track.events.some((e) => e.type === "on") ? "stopped" : "empty";
        this.updateTrackUi(idx);
      }
    });
    this._masterOriginSec = null;
    if (this._progressInterval) {
      clearInterval(this._progressInterval);
      this._progressInterval = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Phase 3 — Mini-DAW: MIDI Quantize, Piano-Roll API & Section Scene Chaining
  // ---------------------------------------------------------------------------

  _gridStepSec(division = "1/16") {
    const beatSec = 60 / Math.max(40, Math.min(240, this.bpm || 120));
    if (division === "1/8") return beatSec / 2;
    if (division === "1/8T") return beatSec / 3;
    return beatSec / 4;
  }

  _pairNoteIndices(events) {
    const pairs = [];
    const open = new Map();
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === "on") {
        const list = open.get(ev.note) || [];
        list.push(i);
        open.set(ev.note, list);
      } else if (ev.type === "off") {
        const list = open.get(ev.note);
        if (list && list.length > 0) {
          const onIdx = list.shift();
          pairs.push({ onIdx, offIdx: i });
        }
      }
    }
    open.forEach((list) => {
      for (const onIdx of list) pairs.push({ onIdx, offIdx: -1 });
    });
    pairs.sort((a, b) => a.onIdx - b.onIdx);
    return pairs;
  }

  _rebuildTrackPlayback(track) {
    track.events.sort((a, b) => a.time - b.time);
    if (typeof this._resolvePlaybackEvents === "function" && track.loopLen > 0) {
      track.resolvedEvents = this._resolvePlaybackEvents(
        track.events,
        track.loopLen,
        track.initialSustain,
      );
    }
  }

  quantizeTrack(trackId, division = "1/16") {
    const track = this.tracks[trackId];
    if (!track || !Array.isArray(track.events) || !(track.loopLen > 0)) {
      return { ok: false, count: 0, division };
    }
    const step = this._gridStepSec(division);
    const maxStart = Math.max(0, track.loopLen - (this.seamGuardSec ?? 0.03));
    const pairs = this._pairNoteIndices(track.events);
    let count = 0;
    for (const { onIdx, offIdx } of pairs) {
      const onEv = track.events[onIdx];
      const offEv = offIdx >= 0 ? track.events[offIdx] : null;
      const dur = offEv ? Math.max(0.02, offEv.time - onEv.time) : 0.25;
      const snapped = Math.max(0, Math.min(maxStart, Math.round(onEv.time / step) * step));
      onEv.time = Math.round(snapped * 1000) / 1000;
      if (offEv) {
        offEv.time = Math.round(Math.min(track.loopLen, snapped + dur) * 1000) / 1000;
      }
      count++;
    }
    this._rebuildTrackPlayback(track);
    if (this.editingTrackId === trackId) this._renderPianoRoll();
    return { ok: true, count, division };
  }

  getTrackNotes(trackId) {
    const track = this.tracks[trackId];
    if (!track || !Array.isArray(track.events)) return [];
    const pairs = this._pairNoteIndices(track.events);
    const loopLen = track.loopLen || 1;
    return pairs.map(({ onIdx, offIdx }) => {
      const onEv = track.events[onIdx];
      const offEv = offIdx >= 0 ? track.events[offIdx] : null;
      const dur = offEv ? Math.max(0.02, offEv.time - onEv.time) : Math.min(0.25, loopLen);
      return {
        index: onIdx,
        note: onEv.note,
        velocity: Math.max(1, Math.min(127, Math.round(onEv.velocity ?? 100))),
        startSec: onEv.time,
        durationSec: Math.round(dur * 1000) / 1000,
      };
    });
  }

  deleteTrackNote(trackId, noteOnIndex) {
    const track = this.tracks[trackId];
    if (!track || !Array.isArray(track.events)) return false;
    const pairs = this._pairNoteIndices(track.events);
    const match = pairs.find((p) => p.onIdx === noteOnIndex);
    if (!match) return false;
    const removeSet = new Set([match.onIdx]);
    if (match.offIdx >= 0) removeSet.add(match.offIdx);
    track.events = track.events.filter((_, i) => !removeSet.has(i));
    this._rebuildTrackPlayback(track);
    if (this.editingTrackId === trackId) {
      this.selectedNoteIndex = null;
      this._renderPianoRoll();
    }
    this.updateTrackUi(trackId);
    return true;
  }

  updateTrackNote(trackId, noteOnIndex, patch = {}) {
    const track = this.tracks[trackId];
    if (!track || !Array.isArray(track.events)) return false;
    const pairs = this._pairNoteIndices(track.events);
    const match = pairs.find((p) => p.onIdx === noteOnIndex);
    if (!match) return false;
    const onEv = track.events[match.onIdx];
    const offEv = match.offIdx >= 0 ? track.events[match.offIdx] : null;
    if (typeof patch.velocity === "number" && Number.isFinite(patch.velocity)) {
      onEv.velocity = Math.max(1, Math.min(127, Math.round(patch.velocity)));
    }
    if (typeof patch.startSec === "number" && Number.isFinite(patch.startSec) && track.loopLen > 0) {
      const dur = offEv ? Math.max(0.02, offEv.time - onEv.time) : 0.25;
      const maxStart = Math.max(0, track.loopLen - (this.seamGuardSec ?? 0.03));
      const nextStart = Math.max(0, Math.min(maxStart, patch.startSec));
      onEv.time = Math.round(nextStart * 1000) / 1000;
      if (offEv) {
        offEv.time = Math.round(Math.min(track.loopLen, nextStart + dur) * 1000) / 1000;
      }
    }
    this._rebuildTrackPlayback(track);
    if (this.editingTrackId === trackId) this._renderPianoRoll();
    return true;
  }

  saveScene(sceneKey) {
    if (!["A", "B", "C", "D"].includes(sceneKey)) return false;
    this.scenes[sceneKey] = this.tracks.map((t) => ({
      muted: Boolean(t.muted),
    }));
    this.activeScene = sceneKey;
    return true;
  }

  recallScene(sceneKey) {
    const snap = this.scenes[sceneKey];
    if (!Array.isArray(snap)) return false;
    for (let i = 0; i < this.tracks.length && i < snap.length; i++) {
      const track = this.tracks[i];
      const nextMuted = Boolean(snap[i].muted);
      if (track.muted !== nextMuted) {
        track.muted = nextMuted;
        if (nextMuted) this._releaseTrackVoices?.(i, track);
        this.updateTrackUi(i);
      }
    }
    this.activeScene = sceneKey;
    return true;
  }

  _paintScenesBar() {
    if (!this.container) return;
    this.container.querySelectorAll(".looper-scene-btn").forEach((btn) => {
      const key = btn.getAttribute("data-scene");
      btn.classList.toggle("active", this.activeScene === key);
      btn.classList.toggle("has-data", Boolean(key && this.scenes[key]));
    });
  }

  openPianoRoll(trackId) {
    if (typeof document === "undefined") return;
    const track = this.tracks[trackId];
    if (!track || !(track.loopLen > 0)) return;
    this.editingTrackId = trackId;
    const notes = this.getTrackNotes(trackId);
    this.selectedNoteIndex = notes.length > 0 ? notes[0].index : null;
    if (!this._prEl) {
      const overlay = document.createElement("div");
      overlay.id = "looper-piano-roll-overlay";
      overlay.className = "looper-pr-overlay";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Looper Piano-Roll Editor");
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) this.closePianoRoll();
      });
      document.body.appendChild(overlay);
      this._prEl = overlay;
    }
    this._renderPianoRoll();
    this._prEl.classList.add("open");
  }

  closePianoRoll() {
    this.editingTrackId = null;
    this.selectedNoteIndex = null;
    if (this._prEl) this._prEl.classList.remove("open");
  }

  _renderPianoRoll() {
    if (!this._prEl || this.editingTrackId === null) return;
    const trackId = this.editingTrackId;
    const track = this.tracks[trackId];
    if (!track) return;
    const notes = this.getTrackNotes(trackId);
    const loopLen = Math.max(0.1, track.loopLen || 1);
    const pitches = Array.from(new Set(notes.map((n) => n.note))).sort((a, b) => b - a);
    const selected = notes.find((n) => n.index === this.selectedNoteIndex) || null;
    const step16 = this._gridStepSec("1/16");

    const rowsHtml = pitches.length
      ? pitches
          .map((pitch) => {
            const laneNotes = notes.filter((n) => n.note === pitch);
            return `<div class="looper-pr-row">
              <span class="looper-pr-pitch">${escapeHtml(midiToNoteName(pitch))}</span>
              <div class="looper-pr-lane">
                ${laneNotes
                  .map((n) => {
                    const left = Math.min(98, Math.max(0, (n.startSec / loopLen) * 100));
                    const width = Math.max(1.5, Math.min(100 - left, (n.durationSec / loopLen) * 100));
                    const cls = selected && selected.index === n.index ? "looper-pr-note selected" : "looper-pr-note";
                    return `<button type="button" class="${cls}" data-note-idx="${n.index}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" title="${escapeHtml(midiToNoteName(pitch))} vel ${n.velocity}"></button>`;
                  })
                  .join("")}
              </div>
            </div>`;
          })
          .join("")
      : `<div class="sg-ui-bank-empty">No notes recorded on this track.</div>`;

    const inspectorHtml = selected
      ? `
        <span><strong>${escapeHtml(midiToNoteName(selected.note))}</strong></span>
        <button type="button" class="sg-ui-btn sg-ui-btn--sm" id="looper-pr-nudge-left">−1/16</button>
        <button type="button" class="sg-ui-btn sg-ui-btn--sm" id="looper-pr-nudge-right">+1/16</button>
        <label>VEL <input type="range" id="looper-pr-vel" min="1" max="127" value="${selected.velocity}" /> <span class="looper-pr-vel-val" id="looper-pr-vel-val">${selected.velocity}</span></label>
        <button type="button" class="sg-ui-btn sg-ui-btn--sm sg-ui-btn--danger" id="looper-pr-del">DELETE</button>`
      : `<span class="sg-ui-bank-empty">Select a note to nudge, change velocity, or delete.</span>`;

    this._prEl.innerHTML = `
      <div class="looper-pr-card">
        <div class="looper-pr-head">
          <span class="looper-pr-title">TRACK ${trackId + 1} PIANO ROLL (${notes.length} notes · ${loopLen.toFixed(2)}s)</span>
          <div class="sg-ui-actions">
            <button type="button" class="sg-ui-btn sg-ui-btn--sm" id="looper-pr-q16">Q 1/16</button>
            <button type="button" class="sg-ui-btn sg-ui-btn--sm" id="looper-pr-q8">Q 1/8</button>
            <button type="button" class="sg-ui-close" id="looper-pr-close" aria-label="Close">${sgIcon("close", 15)}</button>
          </div>
        </div>
        <div class="looper-pr-grid">${rowsHtml}</div>
        <div class="looper-pr-inspector">${inspectorHtml}</div>
      </div>
    `;

    this._prEl.querySelector("#looper-pr-close")?.addEventListener("click", () => this.closePianoRoll());
    this._prEl.querySelector("#looper-pr-q16")?.addEventListener("click", () => this.quantizeTrack(trackId, "1/16"));
    this._prEl.querySelector("#looper-pr-q8")?.addEventListener("click", () => this.quantizeTrack(trackId, "1/8"));
    this._prEl.querySelectorAll(".looper-pr-note").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedNoteIndex = parseInt(btn.dataset.noteIdx || "0", 10);
        this._renderPianoRoll();
      });
    });
    if (selected) {
      this._prEl.querySelector("#looper-pr-nudge-left")?.addEventListener("click", () => {
        this.updateTrackNote(trackId, selected.index, { startSec: selected.startSec - step16 });
      });
      this._prEl.querySelector("#looper-pr-nudge-right")?.addEventListener("click", () => {
        this.updateTrackNote(trackId, selected.index, { startSec: selected.startSec + step16 });
      });
      this._prEl.querySelector("#looper-pr-del")?.addEventListener("click", () => {
        this.deleteTrackNote(trackId, selected.index);
      });
      const velEl = this._prEl.querySelector("#looper-pr-vel");
      velEl?.addEventListener("input", (e) => {
        const v = parseInt(e.target.value, 10) || 100;
        const valOut = this._prEl?.querySelector("#looper-pr-vel-val");
        if (valOut) valOut.textContent = String(v);
        const ev = track.events[selected.index];
        if (ev) ev.velocity = v;
        this._rebuildTrackPlayback(track);
      });
    }
  }
}

/**
 * Ableton-Style Synchronized 4-Track Clip Looper — CHAMPION BUILD
 *
 * - Count-in start, manual STOP, beat-snapped loop length
 * - Orphan off events filtered (count-in key holds no longer poison the loop)
 * - Orphan sustain releases cleaned up
 * - Seam guard never cancels the first note of an iteration
 * - PER-TRACK PRESET PRESERVATION: each track snapshots the full 4-layer
 *   combi (instruments, gains, octaves, per-layer FX) at record time and
 *   replays through dedicated looper buses. Live playing uses whatever
 *   preset you switch to and never collides with the loop's sound.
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

let __clipLooperHooked = false;

export class ClipLooper {
  constructor(containerId, options = {}) {
    this.container = document.getElementById(containerId);
    this.bpm = options.bpm ?? 120;
    this.beatsPerBar = options.beatsPerBar ?? 4;
    this.countInBars = options.countInBars ?? 1;
    this.snapToBeats = options.snapToBeats ?? true;
    this.seamGuardSec = options.seamGuardSec ?? 0.03;
    this.startLeadSec = options.startLeadSec ?? 0.05;
    this.looperGain = typeof options.looperGain === "number" ? options.looperGain : 0.35;

    this.tracks = [
      this._blankTrack(0),
      this._blankTrack(1),
      this._blankTrack(2),
      this._blankTrack(3),
    ];

    this.MAX_EVENTS_PER_TRACK = 2000;

    this.recordingTrackId = null;
    this.recordStartTime = 0;
    this.countInNodes = [];

    // Real-time Chord Namer state: UI-side bookkeeping on main thread
    this._heldNotes = new Set(); // MIDI notes currently pressed live (when===0)
    this._currentChord = null; // identifyChord() result for the held set
    this._lastShownChord = null; // snapshot kept across the release gap
    this._richChord = null; // fullest voicing of current execution (sealed)
    this._history = []; // executed chords, newest last, trimmed to 5
    this._sealTimer = null; // debounce for finalizing a released chord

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
      events: [],
      resolvedEvents: [],
      activeNotes: new Set(),
      soundingNotes: new Set(),
      timers: new Set(),
      playToken: 0,
      progressTimer: null,
      iterStart: 0,
      refill: null,
      nextIterStart: 0,
      loopLen: 0,
      countIn: null,
      preset: null, // snapshot taken at record start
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
            <span id="looper-bpm-display">${this.bpm} BPM</span>
            <span class="bar-count-badge">${this.beatsPerBar}/4</span>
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
            <div class="loop-slot-card" id="loop-slot-${t.id}">
              <div class="slot-head">
                <span class="slot-num">TRACK ${t.id + 1}</span>
                <span class="slot-status-pill" id="slot-status-${t.id}">EMPTY</span>
              </div>
              <div class="slot-visualizer">
                <div class="slot-progress-bar" id="slot-progress-${t.id}"></div>
              </div>
              <div class="slot-actions">
                <button class="slot-btn rec-btn" data-track="${t.id}" data-action="rec">● REC</button>
                <button class="slot-btn play-btn" data-track="${t.id}" data-action="play">▶ PLAY</button>
                <button class="slot-btn clear-btn" data-track="${t.id}" data-action="clear">✕</button>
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
    multiLayerEngine.registerNoteHook((note, pressed, velocity, when) => {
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
    this.container.querySelectorAll(".slot-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const trackId = parseInt(btn.getAttribute("data-track"));
        const action = btn.getAttribute("data-action");
        if (action === "rec") this.toggleRecord(trackId);
        else if (action === "play") this.togglePlay(trackId);
        else if (action === "clear") {
          const st = this.tracks[trackId].state;
          if (st === "recording" || st === "counting")
            this.stopRecording(trackId);
          else this.clearTrack(trackId);
        }
      });
    });
  }

  updateTrackUi(trackId) {
    const track = this.tracks[trackId];
    const card = document.getElementById(`loop-slot-${trackId}`);
    const pill = document.getElementById(`slot-status-${trackId}`);
    if (!card || !pill) return;

    card.className = `loop-slot-card state-${track.state}`;
    pill.innerText = track.state.toUpperCase();

    const recBtn = card.querySelector(".rec-btn");
    if (recBtn) {
      recBtn.innerText =
        track.state === "recording"
          ? "■ STOP"
          : track.state === "counting"
            ? "… WAIT"
            : "● REC";
    }
    const playBtn = card.querySelector(".play-btn");
    if (playBtn) {
      playBtn.innerText = track.state === "playing" ? "❚❚ PAUSE" : "▶ PLAY";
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

  hookSynthEngine() {
    if (__clipLooperHooked) return;
    __clipLooperHooked = true;

    const origMlOn = multiLayerEngine.noteOn.bind(multiLayerEngine);
    const origMlOff = multiLayerEngine.noteOff.bind(multiLayerEngine);
    const origMlSus = multiLayerEngine.setSustainPedal.bind(multiLayerEngine);

    multiLayerEngine.noteOn = (note, vel, when) => {
      origMlOn(note, vel, when);
      if (this.recordingTrackId !== null && !multiLayerEngine._schedAuthor) {
        const offset = audioCore.now() - this.recordStartTime;
        if (offset >= 0) {
          const track = this.tracks[this.recordingTrackId];
          track.events.push({ type: "on", note, vel, time: offset });
          if (track.events.length > this.MAX_EVENTS_PER_TRACK) {
            track.events = track.events.slice(-this.MAX_EVENTS_PER_TRACK);
          }
        }
      }
    };

    multiLayerEngine.noteOff = (note, when) => {
      origMlOff(note, when);
      if (this.recordingTrackId !== null && !multiLayerEngine._schedAuthor) {
        const offset = audioCore.now() - this.recordStartTime;
        if (offset >= 0) {
          const track = this.tracks[this.recordingTrackId];
          track.events.push({ type: "off", note, time: offset });
          if (track.events.length > this.MAX_EVENTS_PER_TRACK) {
            track.events = track.events.slice(-this.MAX_EVENTS_PER_TRACK);
          }
        }
      }
    };

    if (typeof multiLayerEngine.fastNoteOff === "function") {
      const origMlFastOff = multiLayerEngine.fastNoteOff.bind(multiLayerEngine);
      multiLayerEngine.fastNoteOff = (note, when) => {
        origMlFastOff(note, when);
        if (this.recordingTrackId !== null && !multiLayerEngine._schedAuthor) {
          const offset = audioCore.now() - this.recordStartTime;
          if (offset >= 0) {
            this.tracks[this.recordingTrackId].events.push({
              type: "off",
              note,
              time: offset,
            });
          }
        }
      };
    }

    multiLayerEngine.setSustainPedal = (down, when) => {
      origMlSus(down, when);
      if (this.recordingTrackId !== null && !multiLayerEngine._schedAuthor) {
        const offset = audioCore.now() - this.recordStartTime;
        if (offset >= 0) {
          const track = this.tracks[this.recordingTrackId];
          track.events.push({ type: "sustain", down: !!down, time: offset });
          if (track.events.length > this.MAX_EVENTS_PER_TRACK) {
            track.events = track.events.slice(-this.MAX_EVENTS_PER_TRACK);
          }
        }
      }
    };

    // Capture hardware USB MIDI notes & sustain pedal events coming from Rust telemetry
    multiLayerEngine._onHardwareMidiNote = (note, isDown, vel) => {
      if (this.recordingTrackId === null) return;
      const offset = audioCore.now() - this.recordStartTime;
      if (offset < 0) return;
      const track = this.tracks[this.recordingTrackId];
      if (isDown) {
        track.events.push({ type: "on", note, vel: vel || 96, time: offset });
      } else {
        track.events.push({ type: "off", note, time: offset });
      }
      if (track.events.length > this.MAX_EVENTS_PER_TRACK) {
        track.events = track.events.slice(-this.MAX_EVENTS_PER_TRACK);
      }
    };

    multiLayerEngine._onHardwareMidiSustain = (down) => {
      if (this.recordingTrackId === null) return;
      const offset = audioCore.now() - this.recordStartTime;
      if (offset < 0) return;
      const track = this.tracks[this.recordingTrackId];
      track.events.push({ type: "sustain", down: !!down, time: offset });
      if (track.events.length > this.MAX_EVENTS_PER_TRACK) {
        track.events = track.events.slice(-this.MAX_EVENTS_PER_TRACK);
      }
    };
  }

  // ──────────────────────────────────────────────────────────────────────
  // Recording
  // ──────────────────────────────────────────────────────────────────────

  toggleRecord(trackId) {
    const track = this.tracks[trackId];

    if (this.recordingTrackId === trackId || track.state === "counting") {
      this.stopRecording(trackId);
      return;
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

    track.events = [];
    track.loopLen = 0;
    track.preset = null;

    if (this.countInBars > 0) {
      this._startCountIn(trackId);
    } else {
      this._beginRecordingAt(trackId, audioCore.now());
    }
  }

  _startCountIn(trackId) {
    const track = this.tracks[trackId];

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

    this.recordingTrackId = trackId;
    this.recordStartTime = startAt;

    // FREEZE THE PRESET NOW — this is what the loop will always sound like.
    track.preset = this._snapshotPreset();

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

    if (track.countIn) {
      clearTimeout(track.countIn.timerId);
      track.countIn = null;
      this._stopCountInClicks();
      track.state = track.events.length > 0 ? "stopped" : "empty";
      this.updateTrackUi(trackId);
      return;
    }
    if (this.recordingTrackId !== trackId) return;
    this.finishRecording(trackId);
  }

  finishRecording(trackId) {
    const track = this.tracks[trackId];

    const elapsed = Math.max(0, audioCore.now() - this.recordStartTime);
    this.recordingTrackId = null;
    this.recordStartTime = 0;
    this._stopCountInClicks();

    if (track.events.length === 0) {
      track.loopLen = 0;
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
    if (audioCore && typeof audioCore.ensureRunning === "function") {
      audioCore.ensureRunning();
    }
    const track = this.tracks[trackId];
    if (track.state === "playing") {
      this.stopPlayback(trackId);
      track.state = "stopped";
    } else if (track.events.length > 0) {
      track.state = "playing";
      this.startPlayback(trackId);
    }
    this.updateTrackUi(trackId);
  }

  startPlayback(trackId) {
    if (audioCore && typeof audioCore.ensureRunning === "function") {
      audioCore.ensureRunning();
    }
    const track = this.tracks[trackId];
    this.stopPlayback(trackId);
    if (!track.preset) track.preset = this._snapshotPreset();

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
    const lead = Math.min(
      this.startLeadSec,
      noteScheduler.scheduleAheadSec * 0.5,
    );
    track.iterStart = audioCore.now() + lead;
    track.nextIterStart = track.iterStart;

    const scheduleTrackTimer = (delayMs, fn) => {
      const id = setTimeout(() => {
        track.timers.delete(id);
        if (track.state !== "playing" || track.playToken !== token) return;
        fn();
      }, Math.max(0, delayMs));
      track.timers.add(id);
      return id;
    };

    const scheduleOneIteration = (iterStartSec) => {
      if (track.state !== "playing" || track.playToken !== token) return;
      track.iterStart = iterStartSec;

      const now = audioCore.now();
      events.forEach((e) => {
        const at = iterStartSec + e.time;
        const delayMs = Math.max(0, (at - now) * 1000);
        scheduleTrackTimer(delayMs, () => {
          if (e.type === "on") {
            track.soundingNotes.add(e.note);
            track.activeNotes.add(e.note);
            this._playLooperEvent(trackId, preset, e.note, e.vel, 0);
          } else if (e.type === "off") {
            track.soundingNotes.delete(e.note);
            track.activeNotes.delete(e.note);
            this._stopLooperEvent(trackId, preset, e.note, 0);
          }
        });
      });

      const nextStartSec = iterStartSec + loopLen;
      track.nextIterStart = nextStartSec;
      const nextDelayMs = Math.max(10, (nextStartSec - audioCore.now()) * 1000);
      scheduleTrackTimer(nextDelayMs, () => {
        scheduleOneIteration(nextStartSec);
      });
    };

    scheduleOneIteration(track.iterStart);

    // Smoothly animate the track progress bar while playing.
    const progressEl = document.getElementById(`slot-progress-${trackId}`);
    if (progressEl && loopLen > 0) {
      track.progressTimer = setInterval(() => {
        if (track.state !== "playing" || track.playToken !== token) return;
        const pos = Math.max(0, audioCore.now() - track.iterStart);
        const pct = Math.min(100, ((pos % loopLen) / loopLen) * 100);
        progressEl.style.width = `${pct.toFixed(1)}%`;
      }, 50);
    }
  }

  _playLooperEvent(trackId, preset, midiNote, velocity, at) {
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
              setTimeout(() => {
                const trk = this.tracks[trackId];
                if (trk && trk.state === "playing") {
                  va.noteOn(transposed, velocity, 0);
                }
              }, delaySec * 1000);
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

  _stopLooperEvent(trackId, preset, midiNote, at) {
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
              setTimeout(() => {
                va.noteOff(transposed, 0);
              }, delaySec * 1000);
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

  stopPlayback(trackId) {
    const track = this.tracks[trackId];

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

    // Release every note that is currently sounding on this track (both VA and PCM).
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

  clearTrack(trackId) {
    const track = this.tracks[trackId];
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
    track.preset = null;
    track.state = "empty";
    this.updateTrackUi(trackId);
  }

  stopAllPlayback() {
    this._stopCountInClicks();
    if (this.recordingTrackId !== null) {
      this.stopRecording(this.recordingTrackId);
    }
    this.tracks.forEach((track, idx) => {
      if (track.state === "playing" || track.state === "counting" || track.state === "recording") {
        this.stopPlayback(idx);
        track.state = track.events.length > 0 ? "stopped" : "empty";
        this.updateTrackUi(idx);
      }
    });
  }
}

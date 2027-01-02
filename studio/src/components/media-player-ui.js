import { mediaPlayer } from "../audio/media-player-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { setlistStore } from "../storage/setlist-store.js";
import { licenseManager } from "../security/license-manager.js";
import { sgIcon } from "../utils/icons.js";
import { batterySaver } from "../utils/battery-saver.js";
import { CustomModal } from "./custom-modal.js";
import { announceStatus } from "../utils/keyboard-note-helper.js";
import { isTouchGestureEnabled } from "../utils/touch-gesture-settings.js";
import {
  animateDirectionalSlide,
  animateTextCrossfade,
  syncSlidingTabIndicator,
} from "../utils/motion.js";

const SVG_PLAY = `<svg class="media-svg-icon media-svg-play" viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M7.5 5.6a1 1 0 011.52-.85l10.1 6.4a1 1 0 010 1.7l-10.1 6.4a1 1 0 01-1.52-.85V5.6z"/></svg>`;
const SVG_PAUSE = `<svg class="media-svg-icon media-svg-pause" viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M7 5a1 1 0 011 1v12a1 1 0 11-2 0V6a1 1 0 011-1zm10 0a1 1 0 011 1v12a1 1 0 11-2 0V6a1 1 0 011-1z"/></svg>`;
const SVG_STOP = `<svg class="media-svg-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;
const SVG_PREV = `<svg class="media-svg-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 6a1 1 0 012 0v12a1 1 0 11-2 0V6zm4.5 6.75l7.5 5.25a1 1 0 001.5-.82V6.82a1 1 0 00-1.5-.82L10.5 11.25a1 1 0 000 1.5z"/></svg>`;
const SVG_NEXT = `<svg class="media-svg-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M18 6a1 1 0 00-2 0v12a1 1 0 102 0V6zm-4.5 6.75L6 18a1 1 0 01-1.5-.82V6.82a1 1 0 011.5-.82l7.5 5.25a1 1 0 010 1.5z"/></svg>`;
const SVG_VOLUME = `<svg class="media-svg-icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>`;

const EXT_META = {
  mp3: { icon: "♪", color: "#f59e0b", label: "MP3" },
  mp2: { icon: "♪", color: "#f59e0b", label: "MP2" },
  wav: { icon: "≋", color: "#22d3ee", label: "WAV" },
  aif: { icon: "≋", color: "#22d3ee", label: "AIFF" },
  aiff: { icon: "≋", color: "#22d3ee", label: "AIFF" },
  flac: { icon: "≈", color: "#34d399", label: "FLAC" },
  ogg: { icon: "≈", color: "#34d399", label: "OGG" },
  oga: { icon: "≈", color: "#34d399", label: "OGG" },
  opus: { icon: "≈", color: "#34d399", label: "OPUS" },
  m4a: { icon: "◆", color: "#a78bfa", label: "M4A" },
  aac: { icon: "◆", color: "#a78bfa", label: "AAC" },
  mp4: { icon: "▶", color: "#fb7185", label: "MP4" },
  m4v: { icon: "▶", color: "#fb7185", label: "M4V" },
  mov: { icon: "▶", color: "#fb7185", label: "MOV" },
  webm: { icon: "▶", color: "#fb7185", label: "WEBM" },
  wma: { icon: "◆", color: "#a78bfa", label: "WMA" },
};

function extMeta(ext) {
  return (
    EXT_META[ext] || {
      icon: "●",
      color: "#9ca3af",
      label: (ext || "?").toUpperCase(),
    }
  );
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtSize(bytes) {
  if (!bytes) return "—";
  const mb = bytes / 1048576;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

const VIZ_MODES = ["scope", "trance"];
const VIZ_MODE_LABELS = {
  scope: "OSCILLOSCOPE · TRIGGERED",
  trance: "TRANCE · CYBERDRIVE",
};
const TRANCE_PRESETS = [
  "cyberdrive",
  "disco",
  "neoncity",
  "alchemy",
  "tunnel",
  "kaleido",
  "aurora",
  "nebula",
  "laser",
];
const TRANCE_PRESET_OPTIONS = ["random", ...TRANCE_PRESETS];
const TRANCE_PRESET_LABELS = {
  random: "RANDOM",
  cyberdrive: "CYBERDRIVE HIGHWAY",
  disco: "DISCO CLUB LIGHTS",
  neoncity: "NEON CITY FLYTHROUGH",
  alchemy: "ALCHEMY WAVE",
  tunnel: "NEON HYPERSPACE",
  kaleido: "PRISM KALEIDOSCOPE",
  aurora: "AURORA CURTAINS",
  nebula: "STARFIELD NEBULA",
  laser: "CYBER LASER MATRIX",
};
const TRANCE_RANDOM_INTERVAL_MS = 12000;

export class MediaPlayerUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.fileInput = null;
    this.dragDepth = 0;
    this._raf = 0;
    this._tickTimer = 0;
    this._renderQueue = [];
    this.searchQuery = "";
    this.activeGroup = (() => {
      try {
        const raw = localStorage.getItem("soundgig_media_prefs_v1");
        const parsed = raw ? JSON.parse(raw) : null;
        const grp = parsed?.folderFilter;
        if (grp === "all" || grp === "backing" || grp === "songs") return grp;
      } catch {}
      return "all";
    })();
    this.vizMode = this._loadVizMode();
    this.trancePreset = this._loadTrancePreset();
    this._activeRandomTrance = TRANCE_PRESETS[Math.floor(Math.random() * TRANCE_PRESETS.length)];
    this._lastTranceSwitchMs = 0;
    this._lastTranceTrackId = null;
    this._meterPeakL = 0;
    this._meterPeakR = 0;
    this._meterHoldL = 0;
    this._meterHoldR = 0;
    this._canvasW = 0;
    this._canvasH = 0;
    this._canvasDpr = 1;
    this._pendingTitleDir = 0;
    this._lastDisplayedTitle = "";
    this._loopA = null;
    this._loopB = null;
    this._abTrackId = null;
    this._fadeRaf = 0;
    this._fadeActive = false;
    this._preFadeVol = null;
    this._duckActive = false;
    this._duckRaf = 0;
    this._preDuckVol = null;
    this._cuesByTrack = this._loadTrackCues();
    this._linkFlashTimer = null;
  }

  _loadTrackCues() {
    try {
      const raw = localStorage.getItem("soundgig_media_cues_v1");
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  _saveTrackCues() {
    try {
      localStorage.setItem("soundgig_media_cues_v1", JSON.stringify(this._cuesByTrack));
    } catch {}
  }

  _syncAbButtons() {
    const aBtn = this.container?.querySelector("#btn-media-ab-a");
    const bBtn = this.container?.querySelector("#btn-media-ab-b");
    const clrBtn = this.container?.querySelector("#btn-media-ab-clear");
    if (aBtn) {
      aBtn.textContent = this._loopA !== null ? `A ${fmtTime(this._loopA)}` : "A";
      aBtn.classList.toggle("active", this._loopA !== null);
    }
    if (bBtn) {
      bBtn.textContent = this._loopB !== null ? `B ${fmtTime(this._loopB)}` : "B";
      bBtn.classList.toggle("active", this._loopB !== null);
    }
    if (clrBtn) {
      clrBtn.disabled = this._loopA === null && this._loopB === null;
    }
    this._syncSeekMarkers();
  }

  _syncSeekMarkers() {
    const abEl = this.container?.querySelector("#media-seek-ab-range");
    const pinsEl = this.container?.querySelector("#media-seek-cue-pins");
    const dur = mediaPlayer.audioEl?.duration;
    const validDur = Number.isFinite(dur) && dur > 0 ? dur : 0;

    if (abEl) {
      if (validDur > 0 && this._loopA !== null && this._loopB !== null) {
        const startPct = Math.max(0, Math.min(100, (this._loopA / validDur) * 100));
        const endPct = Math.max(startPct, Math.min(100, (this._loopB / validDur) * 100));
        abEl.style.left = `${startPct.toFixed(2)}%`;
        abEl.style.width = `${Math.max(0.8, endPct - startPct).toFixed(2)}%`;
        abEl.hidden = false;
      } else {
        abEl.hidden = true;
      }
    }

    if (pinsEl) {
      const track = mediaPlayer.current;
      const cues = track ? this._cuesByTrack[track.id] || [] : [];
      if (!track || validDur <= 0 || cues.length === 0) {
        pinsEl.replaceChildren();
      } else {
        pinsEl.replaceChildren();
        for (const cue of cues) {
          const pin = document.createElement("span");
          pin.className = "media-seek-cue-pin";
          const pct = Math.max(0, Math.min(100, (cue.time / validDur) * 100));
          pin.style.left = `${pct.toFixed(2)}%`;
          pinsEl.appendChild(pin);
        }
      }
    }
  }

  _cancelFade(restore = false) {
    if (this._fadeRaf) {
      cancelAnimationFrame(this._fadeRaf);
      this._fadeRaf = 0;
    }
    if (this._fadeActive) {
      this._fadeActive = false;
      if (restore && this._preFadeVol !== null) {
        mediaPlayer.setVolume(this._preFadeVol);
        this._syncVolumeControl();
      }
      this._preFadeVol = null;
      const btn = this.container?.querySelector("#btn-media-fadeout");
      if (btn) {
        btn.classList.remove("active");
        btn.setAttribute("aria-pressed", "false");
        btn.textContent = "FADE OUT";
      }
    }
  }

  _animateVolumeTo(targetVol, durationMs, onDone = null) {
    if (this._duckRaf) {
      cancelAnimationFrame(this._duckRaf);
      this._duckRaf = 0;
    }
    const startVol = mediaPlayer.volume;
    const startTs = performance.now();
    const step = (ts) => {
      const p = Math.min(1, (ts - startTs) / durationMs);
      const next = startVol + (targetVol - startVol) * p;
      mediaPlayer.setVolume(next);
      this._syncVolumeControl();
      if (p < 1) {
        this._duckRaf = requestAnimationFrame(step);
      } else {
        this._duckRaf = 0;
        onDone?.();
      }
    };
    this._duckRaf = requestAnimationFrame(step);
  }

  _renderCueStrip() {
    const strip = this.container?.querySelector("#media-cue-strip");
    if (!strip) return;
    const track = mediaPlayer.current;
    const cues = track ? this._cuesByTrack[track.id] || [] : [];
    if (!track || cues.length === 0) {
      strip.hidden = true;
      strip.innerHTML = "";
      this._syncSeekMarkers();
      return;
    }
    strip.hidden = false;
    strip.replaceChildren();
    for (const cue of cues) {
      const wrap = document.createElement("span");
      wrap.className = "media-cue-pill";
      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "media-cue-jump";
      jumpBtn.textContent = `${cue.label} ${fmtTime(cue.time)}`;
      jumpBtn.title = `Jump to ${fmtTime(cue.time)}`;
      jumpBtn.addEventListener("click", () => {
        mediaPlayer.seek(cue.time);
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "media-cue-del";
      delBtn.textContent = "×";
      delBtn.setAttribute("aria-label", `Remove ${cue.label}`);
      delBtn.addEventListener("click", () => {
        this._cuesByTrack[track.id] = (this._cuesByTrack[track.id] || []).filter(
          (item) => item.id !== cue.id,
        );
        if (this._cuesByTrack[track.id].length === 0) delete this._cuesByTrack[track.id];
        this._saveTrackCues();
        this._renderCueStrip();
      });
      wrap.append(jumpBtn, delBtn);
      strip.appendChild(wrap);
    }
    this._syncSeekMarkers();
  }

  _loadVizMode() {
    try {
      const saved = localStorage.getItem("soundgig_media_viz_mode");
      if (saved && VIZ_MODES.includes(saved)) return saved;
      // Migrate removed RTA / Mirror modes smoothly to Trance
      if (saved === "rta" || saved === "mirror") return "trance";
    } catch {}
    return "trance";
  }

  _saveVizMode(mode) {
    try {
      localStorage.setItem("soundgig_media_viz_mode", mode);
    } catch {}
  }

  _loadTrancePreset() {
    try {
      const saved = localStorage.getItem("soundgig_media_trance_preset");
      if (saved && TRANCE_PRESET_OPTIONS.includes(saved)) return saved;
    } catch {}
    return "random";
  }

  _saveTrancePreset(preset) {
    try {
      localStorage.setItem("soundgig_media_trance_preset", preset);
    } catch {}
  }

  _getOledTagText() {
    if (this.vizMode !== "trance") return VIZ_MODE_LABELS[this.vizMode];
    if (this.trancePreset === "random") {
      return `TRANCE · RANDOM · ${TRANCE_PRESET_LABELS[this._activeRandomTrance]}`;
    }
    return `TRANCE · ${TRANCE_PRESET_LABELS[this.trancePreset]}`;
  }

  _pickNextRandomTrance(clearCanvas = false) {
    const pool = TRANCE_PRESETS.filter((p) => p !== this._activeRandomTrance);
    this._activeRandomTrance = pool[Math.floor(Math.random() * pool.length)];
    this._lastTranceSwitchMs = performance.now();
    this._lastTranceTrackId = mediaPlayer.current?.id ?? null;
    if (clearCanvas && this.ctx2d && this.canvas) {
      const { w, h } = this._resizeCanvasIfNeeded();
      this.ctx2d.fillStyle = "#040710";
      this.ctx2d.fillRect(0, 0, w, h);
    }
    const tag = this.container?.querySelector("#media-oled-tag");
    if (tag) tag.textContent = this._getOledTagText();
  }

  setTrancePreset(preset) {
    if (!TRANCE_PRESET_OPTIONS.includes(preset)) return;
    this.trancePreset = preset;
    this._saveTrancePreset(preset);
    const select = this.container?.querySelector("#media-trance-preset");
    if (select && select.value !== preset) select.value = preset;
    if (preset === "random") {
      this._pickNextRandomTrance(true);
    } else {
      if (this.ctx2d && this.canvas) {
        const { w, h } = this._resizeCanvasIfNeeded();
        this.ctx2d.fillStyle = "rgba(4, 7, 16, 0.85)";
        this.ctx2d.fillRect(0, 0, w, h);
      }
      const tag = this.container?.querySelector("#media-oled-tag");
      if (tag) tag.textContent = this._getOledTagText();
    }
    if (mediaPlayer.isPlaying) {
      this._drawLiveVisualizer();
    }
  }

  render() {
    if (!this.container) return;
    this.mount();
  }

  mount() {
    if (!this.container) return;
    mediaPlayer.init();
    mediaPlayer.setOnState(() => this._refresh());
    mediaPlayer.setOnTime(() => this._syncTimeReadout());

    this.container.innerHTML = `
      <div class="media-console">
        <div class="media-header">
          <div class="media-header-left">
            <span class="media-header-badge">LIVE STAGE PLAYER</span>
            <h2 class="media-station-title">MEDIA DECK</h2>
          </div>
          <div class="media-header-right">
            <button class="media-btn media-btn-primary" id="btn-media-open">
              ${mediaPlayer.isTauri ? `${sgIcon("folder", 12)} OPEN` : `${sgIcon("folder", 12)} ADD FILES`}
            </button>
            <button class="media-btn media-btn-danger" id="btn-media-clear">CLEAR</button>
          </div>
        </div>

        <div class="media-body">
          <div class="media-player-panel">
            <div class="media-dropzone" id="media-dropzone">
              <div class="media-drop-inner">
                <span class="media-drop-icon" aria-hidden="true">${sgIcon("upload", 16)}</span>
                <span class="media-drop-text">DROP AUDIO / VIDEO FILES HERE</span>
                <span class="media-drop-sub">mp3 · wav · flac · m4a · mp4 · ogg · opus</span>
              </div>
            </div>

            <div class="media-nowplaying">
              <div class="media-np-top">
                <span class="media-np-tag" id="media-np-ext-badge">—</span>
                <div class="media-np-title-wrap">
                  <span class="media-np-title" id="media-np-title">NO MEDIA LOADED</span>
                  <span class="media-np-sub" id="media-np-sub">Drop files or click ADD FILES</span>
                </div>
                <span class="media-np-status" id="media-np-status"></span>
                <button type="button" class="media-portrait-expand-btn" id="btn-media-portrait-expand" aria-label="Expand or collapse Now Playing" title="Expand / Collapse Now Playing">▲</button>
              </div>

              <div class="media-oled-stage">
                <div class="media-oled-bar">
                  <span class="media-oled-tag" id="media-oled-tag">${this._getOledTagText()}</span>
                  <div class="media-viz-switch" role="group" aria-label="Visualizer mode">
                    <button type="button" class="media-viz-btn ${this.vizMode === "scope" ? "active" : ""}" data-viz-mode="scope" aria-pressed="${this.vizMode === "scope"}">SCOPE</button>
                    <button type="button" class="media-viz-btn ${this.vizMode === "trance" ? "active" : ""}" data-viz-mode="trance" aria-pressed="${this.vizMode === "trance"}">TRANCE</button>
                    <select id="media-trance-preset" class="media-trance-select" aria-label="Trance visualizer style" style="display:${this.vizMode === "trance" ? "inline-block" : "none"}">
                      <option value="random" ${this.trancePreset === "random" ? "selected" : ""}>RANDOM</option>
                      <option value="cyberdrive" ${this.trancePreset === "cyberdrive" ? "selected" : ""}>CYBERDRIVE</option>
                      <option value="disco" ${this.trancePreset === "disco" ? "selected" : ""}>DISCO</option>
                      <option value="neoncity" ${this.trancePreset === "neoncity" ? "selected" : ""}>NEON CITY</option>
                      <option value="alchemy" ${this.trancePreset === "alchemy" ? "selected" : ""}>ALCHEMY</option>
                      <option value="tunnel" ${this.trancePreset === "tunnel" ? "selected" : ""}>HYPERSPACE</option>
                      <option value="kaleido" ${this.trancePreset === "kaleido" ? "selected" : ""}>KALEIDO</option>
                      <option value="aurora" ${this.trancePreset === "aurora" ? "selected" : ""}>AURORA</option>
                      <option value="nebula" ${this.trancePreset === "nebula" ? "selected" : ""}>NEBULA</option>
                      <option value="laser" ${this.trancePreset === "laser" ? "selected" : ""}>LASERS</option>
                    </select>
                  </div>
                </div>
                <canvas class="media-waveform" id="media-wave-canvas" width="900" height="180"></canvas>
              </div>

              <div class="media-meters">
                <div class="media-meter-ch">
                  <span class="media-meter-lbl">L</span>
                  <div class="media-meter">
                    <div class="media-meter-fill" id="media-meter-l"></div>
                    <div class="media-meter-peak" id="media-meter-peak-l"></div>
                  </div>
                </div>
                <div class="media-meter-ch">
                  <span class="media-meter-lbl">R</span>
                  <div class="media-meter">
                    <div class="media-meter-fill" id="media-meter-r"></div>
                    <div class="media-meter-peak" id="media-meter-peak-r"></div>
                  </div>
                </div>
                <div class="media-meter-scale" aria-hidden="true">
                  <span>-36</span>
                  <span>-24</span>
                  <span>-12</span>
                  <span>-6</span>
                  <span>0 dB</span>
                </div>
              </div>

              <div class="media-seek-row">
                <span class="media-time" id="media-time-cur">0:00</span>
                <div class="media-seek-wrap">
                  <div class="media-seek-markers" aria-hidden="true">
                    <span class="media-seek-ab-range" id="media-seek-ab-range" hidden></span>
                    <span class="media-seek-cue-pins" id="media-seek-cue-pins"></span>
                  </div>
                  <input type="range" class="media-seek" id="media-seek" min="0" max="1000" value="0" />
                </div>
                <span class="media-time" id="media-time-total">0:00</span>
              </div>

              <div class="media-transport">
                <div class="media-transport-left">
                  <button class="media-tbtn" id="btn-media-prev" aria-label="Previous" title="Previous">${SVG_PREV}</button>
                  <button class="media-tbtn media-tbtn-play" id="btn-media-play" aria-label="Play / Pause" title="Play / Pause">${SVG_PLAY}</button>
                  <button class="media-tbtn" id="btn-media-stop" aria-label="Stop" title="Stop">${SVG_STOP}</button>
                  <button class="media-tbtn" id="btn-media-next" aria-label="Next" title="Next">${SVG_NEXT}</button>
                </div>
                <div class="media-transport-right">
                  <button class="media-chip" id="btn-media-loop" title="Loop mode">${sgIcon("repeat", 12)} OFF</button>
                  <select class="media-select" id="media-rate" title="Playback speed">
                    <option value="0.5">0.5×</option>
                    <option value="0.75">0.75×</option>
                    <option value="1" selected>1.0×</option>
                    <option value="1.25">1.25×</option>
                    <option value="1.5">1.5×</option>
                    <option value="2">2.0×</option>
                  </select>
                  <div class="media-vol-wrap">
                    <span class="media-vol-icon">${SVG_VOLUME}</span>
                    <input type="range" class="media-volume" id="media-volume" min="0" max="200" value="175" title="Media deck volume (175% default boost, 200% max)" />
                    <span class="media-vol-text" id="media-vol-text">175%</span>
                  </div>
                </div>
              </div>

              <div class="media-stage-tools-bar" role="group" aria-label="Live stage player tools">
                <button type="button" class="media-stage-tool-btn" id="btn-media-skip-back" title="Jump back 10 seconds">−10s</button>
                <button type="button" class="media-stage-tool-btn" id="btn-media-skip-fwd" title="Jump forward 10 seconds">+10s</button>
                <span class="media-stage-tool-sep" aria-hidden="true"></span>
                <button type="button" class="media-stage-tool-btn" id="btn-media-ab-a" title="Set A–B loop start point">A</button>
                <button type="button" class="media-stage-tool-btn" id="btn-media-ab-b" title="Set A–B loop end point">B</button>
                <button type="button" class="media-stage-tool-btn" id="btn-media-ab-clear" title="Clear A–B loop" disabled>✕</button>
                <span class="media-stage-tool-sep" aria-hidden="true"></span>
                <button type="button" class="media-stage-tool-btn" id="btn-media-duck" aria-pressed="false" title="Smoothly dip backing track to 50% for talkover or piano solo">DUCK</button>
                <button type="button" class="media-stage-tool-btn" id="btn-media-fadeout" aria-pressed="false" title="3-second smooth fade-out to pause">FADE OUT</button>
                <button type="button" class="media-stage-tool-btn" id="btn-media-add-cue" title="Save cue marker at current timestamp">+ CUE</button>
                <button type="button" class="media-stage-tool-btn ${mediaPlayer.stopAtEnd ? "active" : ""}" id="btn-media-stop-end" aria-pressed="${mediaPlayer.stopAtEnd ? "true" : "false"}" title="Stop after current track ends instead of auto-playing the next song">STOP AT END</button>
                <button type="button" class="media-stage-tool-btn" id="btn-media-link-setlist" title="Link current track to the active Setlist song">LINK SETLIST</button>
              </div>
              <div class="media-cue-strip" id="media-cue-strip" hidden></div>
            </div>
          </div>

          <div class="media-playlist">
            <div class="media-pl-header media-pl-header-compact">
              <span class="media-pl-title">PLAYLIST</span>
              <div class="media-folder-tabs" id="media-folder-tabs" role="tablist" aria-label="Playlist folders">
                <button type="button" class="media-folder-tab ${this.activeGroup === "all" ? "active" : ""}" data-group="all" role="tab" aria-selected="${this.activeGroup === "all" ? "true" : "false"}">ALL <span class="media-folder-count" id="media-folder-count-all">0</span></button>
                <button type="button" class="media-folder-tab ${this.activeGroup === "backing" ? "active" : ""}" data-group="backing" role="tab" aria-selected="${this.activeGroup === "backing" ? "true" : "false"}">BACKING <span class="media-folder-count" id="media-folder-count-backing">0</span></button>
                <button type="button" class="media-folder-tab ${this.activeGroup === "songs" ? "active" : ""}" data-group="songs" role="tab" aria-selected="${this.activeGroup === "songs" ? "true" : "false"}">SONGS <span class="media-folder-count" id="media-folder-count-songs">0</span></button>
              </div>
            </div>
            <div class="media-pl-search-row">
              <div class="media-pl-search-wrap">
                <span class="media-pl-search-icon" aria-hidden="true">${sgIcon("search", 12)}</span>
                <input type="search" class="media-pl-search" id="media-pl-search" placeholder="Search tracks..." />
              </div>
              <span class="media-pl-count" id="media-pl-count">0</span>
              <div class="media-pl-tools">
                <button class="media-pl-tool" id="btn-media-move-up" aria-label="Move track up" title="Move up" disabled>${sgIcon("chevronUp", 11)}</button>
                <button class="media-pl-tool" id="btn-media-move-down" aria-label="Move track down" title="Move down" disabled>${sgIcon("chevronDown", 11)}</button>
              </div>
            </div>
            <div class="media-pl-list" id="media-pl-list"></div>
          </div>
        </div>
      </div>
    `;

    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.multiple = true;
    this.fileInput.accept =
      ".mp3,.mp4,.m4a,.m4v,.mov,.wav,.aac,.ogg,.oga,.opus,.flac,.webm,.aiff,.wma,audio/*,video/*";
    this.fileInput.style.display = "none";
    document.body.appendChild(this.fileInput);

    this.canvas = this.container.querySelector("#media-wave-canvas");
    this.ctx2d = this.canvas ? this.canvas.getContext("2d") : null;
    this.meterL = this.container.querySelector("#media-meter-l");
    this.meterR = this.container.querySelector("#media-meter-r");
    this.meterPeakL = this.container.querySelector("#media-meter-peak-l");
    this.meterPeakR = this.container.querySelector("#media-meter-peak-r");

    this._bind();
    this._syncVolumeControl();
    this._drawStaticWave();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const ftabs = this.container?.querySelector("#media-folder-tabs");
        syncSlidingTabIndicator(ftabs, ftabs?.querySelector(".media-folder-tab.active"));
      });
    }
    // Event-driven rAF: render initial time readout once and only spin rAF while playing.
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    this._syncTimeReadout();
    this._ensureTick();

    mediaPlayer.restore().then(() => {
      this.renderPlaylist();
      const first = mediaPlayer.playlist.find((t) => !t.missing);
      if (first && mediaPlayer.currentIndex < 0) {
        mediaPlayer.select(first.id);
      }
    });
  }

  _bind() {
    this.els = {
      open: this.container.querySelector("#btn-media-open"),
      clear: this.container.querySelector("#btn-media-clear"),
      dropzone: this.container.querySelector("#media-dropzone"),
      play: this.container.querySelector("#btn-media-play"),
      stop: this.container.querySelector("#btn-media-stop"),
      prev: this.container.querySelector("#btn-media-prev"),
      next: this.container.querySelector("#btn-media-next"),
      seek: this.container.querySelector("#media-seek"),
      volume: this.container.querySelector("#media-volume"),
      volText: this.container.querySelector("#media-vol-text"),
      rate: this.container.querySelector("#media-rate"),
      loop: this.container.querySelector("#btn-media-loop"),
      list: this.container.querySelector("#media-pl-list"),
      plCount: this.container.querySelector("#media-pl-count"),
      moveUp: this.container.querySelector("#btn-media-move-up"),
      moveDown: this.container.querySelector("#btn-media-move-down"),
      timeCur: this.container.querySelector("#media-time-cur"),
      timeTotal: this.container.querySelector("#media-time-total"),
    };
    this._lastTimeCur = null;
    this._lastTimeTotal = null;
    this._lastSeekVal = null;

    this.els.moveUp.addEventListener("click", () => {
      const cur = mediaPlayer.current;
      if (cur && mediaPlayer.currentIndex > 0) mediaPlayer.move(cur.id, -1);
    });
    this.els.moveDown.addEventListener("click", () => {
      const cur = mediaPlayer.current;
      if (cur && mediaPlayer.currentIndex < mediaPlayer.playlist.length - 1)
        mediaPlayer.move(cur.id, 1);
    });
    this.els.open.addEventListener("click", () => this._open());
    this.els.clear.addEventListener("click", () => this._clearAll());
    this.els.play.addEventListener("click", () => mediaPlayer.toggle());
    this.els.stop.addEventListener("click", () => mediaPlayer.stop());
    this.els.prev.addEventListener("click", () => {
      this._pendingTitleDir = -1;
      mediaPlayer.prev();
    });
    this.els.next.addEventListener("click", () => {
      this._pendingTitleDir = 1;
      mediaPlayer.next();
    });
    this.els.volume.addEventListener("input", (e) => {
      const v = parseInt(e.target.value, 10);
      this._cancelFade(false);
      if (this._duckActive) {
        if (this._duckRaf) {
          cancelAnimationFrame(this._duckRaf);
          this._duckRaf = 0;
        }
        this._duckActive = false;
        this._preDuckVol = null;
        const duckBtn = this.container?.querySelector("#btn-media-duck");
        if (duckBtn) {
          duckBtn.classList.remove("active");
          duckBtn.setAttribute("aria-pressed", "false");
        }
      }
      mediaPlayer.setVolume(v / 100);
      this.els.volText.textContent = `${v}%`;
    });
    this.els.rate.addEventListener("change", (e) => {
      mediaPlayer.setRate(parseFloat(e.target.value));
    });
    this.els.loop.addEventListener("click", () => {
      const order = ["off", "one", "all"];
      const cur = order.indexOf(mediaPlayer.loopMode);
      mediaPlayer.setLoop(order[(cur + 1) % 3]);
    });

    // Live Stage Player Tools: Skip ±10s, A-B Loop, Duck, Fade-Out, Cues, Setlist Link
    const getDuration = () => {
      const trk = mediaPlayer.current;
      if (trk?.duration > 0) return trk.duration;
      return Number.isFinite(mediaPlayer.audioEl?.duration) && mediaPlayer.audioEl.duration > 0
        ? mediaPlayer.audioEl.duration
        : 0;
    };
    const skipBy = (delta) => {
      if (!mediaPlayer.current) return;
      const cur = mediaPlayer.getCurrentTime();
      const dur = getDuration();
      const next = dur > 0 ? Math.max(0, Math.min(dur, cur + delta)) : Math.max(0, cur + delta);
      mediaPlayer.seek(next);
    };
    this.container.querySelector("#btn-media-skip-back")?.addEventListener("click", () => skipBy(-10));
    this.container.querySelector("#btn-media-skip-fwd")?.addEventListener("click", () => skipBy(10));

    this.container.querySelector("#btn-media-ab-a")?.addEventListener("click", () => {
      const track = mediaPlayer.current;
      if (!track) return;
      this._abTrackId = track.id;
      this._loopA = mediaPlayer.getCurrentTime();
      if (this._loopB !== null && this._loopB <= this._loopA) {
        this._loopB = null;
      }
      this._syncAbButtons();
    });
    this.container.querySelector("#btn-media-ab-b")?.addEventListener("click", () => {
      const track = mediaPlayer.current;
      if (!track) return;
      this._abTrackId = track.id;
      const now = mediaPlayer.getCurrentTime();
      if (this._loopA !== null && now <= this._loopA) {
        this._loopB = this._loopA;
        this._loopA = now;
      } else {
        this._loopB = now;
      }
      this._syncAbButtons();
    });
    this.container.querySelector("#btn-media-ab-clear")?.addEventListener("click", () => {
      this._loopA = null;
      this._loopB = null;
      this._abTrackId = null;
      this._syncAbButtons();
    });

    const duckBtn = this.container.querySelector("#btn-media-duck");
    duckBtn?.addEventListener("click", () => {
      this._cancelFade(false);
      if (this._duckActive) {
        const restore = this._preDuckVol ?? 1.75;
        this._duckActive = false;
        this._preDuckVol = null;
        duckBtn.classList.remove("active");
        duckBtn.setAttribute("aria-pressed", "false");
        this._animateVolumeTo(restore, 220);
      } else {
        this._preDuckVol = mediaPlayer.volume;
        this._duckActive = true;
        duckBtn.classList.add("active");
        duckBtn.setAttribute("aria-pressed", "true");
        this._animateVolumeTo(this._preDuckVol * 0.5, 220);
      }
    });

    const fadeBtn = this.container.querySelector("#btn-media-fadeout");
    fadeBtn?.addEventListener("click", () => {
      if (this._fadeActive) {
        this._cancelFade(true);
        return;
      }
      if (!mediaPlayer.isPlaying) return;
      this._fadeActive = true;
      this._preFadeVol = this._duckActive && this._preDuckVol !== null ? this._preDuckVol : mediaPlayer.volume;
      const startVol = mediaPlayer.volume;
      const startTs = performance.now();
      fadeBtn.classList.add("active");
      fadeBtn.setAttribute("aria-pressed", "true");
      fadeBtn.textContent = "FADING…";
      const step = (ts) => {
        if (!this._fadeActive) return;
        const p = Math.min(1, (ts - startTs) / 3000);
        mediaPlayer.setVolume(startVol * (1 - p));
        this._syncVolumeControl();
        if (p < 1) {
          this._fadeRaf = requestAnimationFrame(step);
        } else {
          this._fadeRaf = 0;
          mediaPlayer.pause();
          this._cancelFade(true);
        }
      };
      this._fadeRaf = requestAnimationFrame(step);
    });

    this.container.querySelector("#btn-media-add-cue")?.addEventListener("click", () => {
      const track = mediaPlayer.current;
      if (!track) return;
      const list = this._cuesByTrack[track.id] || [];
      if (list.length >= 6) {
        audioCore._diagToast?.("Max 6 cue markers per track");
        return;
      }
      const time = Math.max(0, mediaPlayer.getCurrentTime());
      const next = [
        ...list,
        { id: `cue_${Date.now()}_${list.length}`, label: `CUE ${list.length + 1}`, time },
      ].sort((a, b) => a.time - b.time);
      this._cuesByTrack[track.id] = next;
      this._saveTrackCues();
      this._renderCueStrip();
    });

    const stopEndBtn = this.container.querySelector("#btn-media-stop-end");
    stopEndBtn?.addEventListener("click", () => {
      const next = !mediaPlayer.stopAtEnd;
      mediaPlayer.setStopAtEnd(next);
      stopEndBtn.classList.toggle("active", next);
      stopEndBtn.setAttribute("aria-pressed", next ? "true" : "false");
    });

    const linkBtn = this.container.querySelector("#btn-media-link-setlist");
    linkBtn?.addEventListener("click", () => {
      const track = mediaPlayer.current;
      if (!track) {
        audioCore._diagToast?.("Load a track first");
        return;
      }
      if (!setlistStore.songs.length) {
        setlistStore.songs = setlistStore.load();
      }
      const activeSong = setlistStore.getActiveSong();
      if (!activeSong) {
        audioCore._diagToast?.("Add a Setlist song first");
        return;
      }
      setlistStore.updateSong(activeSong.id, {
        backingTrackId: track.id,
        backingTrackName: track.name,
      });
      if (linkBtn) {
        linkBtn.textContent = "LINKED ✓";
        linkBtn.classList.add("active");
        if (this._linkFlashTimer) clearTimeout(this._linkFlashTimer);
        this._linkFlashTimer = setTimeout(() => {
          if (linkBtn.isConnected) {
            linkBtn.textContent = "LINK SETLIST";
            linkBtn.classList.remove("active");
          }
          this._linkFlashTimer = null;
        }, 1500);
      }
      audioCore._diagToast?.(`Linked "${track.name}" to "${activeSong.title}"`);
    });
    this.els.search = this.container.querySelector("#media-pl-search");
    if (this.els.search) {
      this.els.search.addEventListener("input", (e) => {
        this.searchQuery = e.target.value;
        this.renderPlaylist();
      });
    }
    const portraitExpandBtn = this.container.querySelector("#btn-media-portrait-expand");
    const consoleEl = this.container.querySelector(".media-console");
    const npTop = this.container.querySelector(".media-np-top");
    const togglePortraitExpanded = () => {
      if (!consoleEl) return;
      const expanded = consoleEl.classList.toggle("portrait-expanded");
      if (portraitExpandBtn) portraitExpandBtn.textContent = expanded ? "▼" : "▲";
    };
    portraitExpandBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePortraitExpanded();
    });
    npTop?.addEventListener("click", () => {
      if (window.matchMedia?.("(orientation: portrait)")?.matches) {
        togglePortraitExpanded();
      }
    });

    this.container.querySelectorAll(".media-folder-tab[data-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const grp = btn.getAttribute("data-group") || "all";
        this.activeGroup = grp;
        mediaPlayer._defaultImportGroup = grp === "backing" ? "backing" : null;
        mediaPlayer._savePrefs?.({ folderFilter: grp });
        this.container.querySelectorAll(".media-folder-tab[data-group]").forEach((b) => {
          const isActive = b.getAttribute("data-group") === grp;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-selected", isActive ? "true" : "false");
        });
        const ftabs = this.container.querySelector("#media-folder-tabs");
        syncSlidingTabIndicator(ftabs, btn);
        this.renderPlaylist();
      });
    });
    this.container.querySelectorAll(".media-viz-btn[data-viz-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-viz-mode");
        if (mode === "trance" && this.vizMode === "trance" && this.trancePreset === "random") {
          this._pickNextRandomTrance(true);
          if (mediaPlayer.isPlaying) this._drawLiveVisualizer();
          return;
        }
        if (mode && VIZ_MODES.includes(mode)) {
          this.setVizMode(mode);
        }
      });
    });
    this.container.querySelector("#media-trance-preset")?.addEventListener("change", (e) => {
      this.setTrancePreset(e.target.value);
    });

    // Poweramp-style swipe left/right on the visualizer canvas to skip tracks
    if (this.canvas && isTouchGestureEnabled("mediaSwipe")) {
      let swipeStartX = 0;
      let swipeStartY = 0;
      this.canvas.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length !== 1) return;
          swipeStartX = e.touches[0].clientX;
          swipeStartY = e.touches[0].clientY;
        },
        { passive: true },
      );
      this.canvas.addEventListener(
        "touchend",
        (e) => {
          if (!e.changedTouches.length) return;
          const dx = e.changedTouches[0].clientX - swipeStartX;
          const dy = e.changedTouches[0].clientY - swipeStartY;
          if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            if (dx < 0) mediaPlayer.next?.();
            else mediaPlayer.prev?.();
          }
        },
        { passive: true },
      );
    }
    this.els.seek.addEventListener("input", (e) => {
      const track = mediaPlayer.current;
      if (!track || !Number.isFinite(track.duration) || track.duration <= 0)
        return;
      const ratio = parseInt(e.target.value, 10) / 1000;
      mediaPlayer.seek(ratio * track.duration);
    });

    const handleFiles = (fileList) => {
      if (!fileList || !fileList.length) return;
      mediaPlayer.addFiles(fileList).then((added) => {
        const pending = this._pendingPick;
        if (pending) {
          this._pendingPick = null;
          const rebound = mediaPlayer.playlist.find(
            (t) => t.id === pending && !t.missing && !t.placeholder,
          );
          if (rebound) {
            mediaPlayer.play(rebound.id);
            return;
          }
        }
        if (added.length && !mediaPlayer.isPlaying && mediaPlayer.currentIndex < 0) {
          this._selectTrack(added[0].id);
        }
      });
    };

    ["dragenter", "dragover"].forEach((ev) => {
      this.els.dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.els.dropzone.classList.add("media-dropzone-over");
      });
    });
    this.els.dropzone.addEventListener("dragleave", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.els.dropzone.classList.remove("media-dropzone-over");
    });
    this.els.dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.els.dropzone.classList.remove("media-dropzone-over");
      if (e.dataTransfer && e.dataTransfer.files.length) {
        handleFiles(e.dataTransfer.files);
      }
    });

    // Global drop + Space shortcut: bound exactly once. mount() rewrites
    // container HTML, but window/document listeners would stack on every
    // re-render (handleFiles only touches instance state, so the first
    // closure stays valid).
    if (!this._globalEventsBound) {
      this._globalEventsBound = true;
      window.addEventListener("dragover", (e) => e.preventDefault());
      window.addEventListener("drop", (e) => {
        e.preventDefault();
        if (e.dataTransfer && e.dataTransfer.files.length) {
          handleFiles(e.dataTransfer.files);
        }
      });

      document.addEventListener("keydown", (e) => {
        if (e.defaultPrevented) return;
        if (e.code === "Space" && e.target === document.body) {
          e.preventDefault();
          mediaPlayer.toggle();
        }
      });
    }
  }

  /* ===================== Internal actions ===================== */

  async _open() {
    if (!licenseManager.hasProAccess("Backing Track Player")) {
      licenseManager.requirePro("Backing Track Player");
      return;
    }
    if (mediaPlayer.isTauri) {
      try {
        const paths = await mediaPlayer._invoke("pick_media");
        if (Array.isArray(paths) && paths.length) {
          await mediaPlayer.addPaths(paths);
          if (mediaPlayer.currentIndex < 0) {
            this._selectTrack(
              mediaPlayer.playlist[mediaPlayer.playlist.length - paths.length]
                .id,
            );
          }
          return;
        }
      } catch (err) {
        console.warn("pick_media unavailable, falling back to file input:", err);
      }
    }
    this.fileInput.value = "";
    this.fileInput.onchange = async () => {
      if (this.fileInput.files.length) {
        const added = await mediaPlayer.addFiles(this.fileInput.files);
        const pending = this._pendingPick;
        this._pendingPick = null;
        const rebound = pending
          ? mediaPlayer.playlist.find(
              (t) => t.id === pending && !t.missing && !t.placeholder,
            )
          : null;
        if (rebound) {
          mediaPlayer.play(rebound.id);
        } else if (added.length && mediaPlayer.currentIndex < 0) {
          this._selectTrack(added[0].id);
        }
      }
    };
    this.fileInput.click();
  }

  async _clearAll() {
    const prevCount = mediaPlayer.playlist.length;
    const confirmed = await CustomModal.confirm(
      "Clear Playlist",
      "Clear entire playlist? This cannot be undone.",
    );
    if (!confirmed) return;
    mediaPlayer.clear();
    announceStatus(
      prevCount > 0 ? `Cleared ${prevCount} playlist tracks` : "Playlist cleared",
    );
  }

  _selectTrack(id) {
    const track = mediaPlayer.playlist.find((t) => t.id === id);
    if (track && (track.missing || track.placeholder)) {
      this._pendingPick = id;
      this._open();
      return;
    }
    this._pendingPick = null;
    mediaPlayer.play(id);
  }

  /* ===================== Rendering ===================== */

  _refresh() {
    if (!this.els) return;
    this.renderPlaylist();
    this._renderNowPlaying();
    this._syncVolumeControl();
    this._drawStaticWave();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const ftabs = this.container?.querySelector("#media-folder-tabs");
        syncSlidingTabIndicator(ftabs, ftabs?.querySelector(".media-folder-tab.active"));
      });
    }
    this._syncTimeReadout();
    this._updatePlayButtonState();
    this._ensureTick();
  }

  _ensureTick() {
    if (mediaPlayer?.isPlaying && !this._raf && !this._tickTimer) {
      this._raf = requestAnimationFrame(() => this._tick());
    }
  }

  _scheduleNextTick(delayMs = 0) {
    if (this._tickTimer) {
      clearTimeout(this._tickTimer);
      this._tickTimer = 0;
    }
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
    if (delayMs > 20) {
      this._tickTimer = setTimeout(() => {
        this._tickTimer = 0;
        this._tick();
      }, delayMs);
    } else {
      this._raf = requestAnimationFrame(() => this._tick());
    }
  }

  _syncTimeReadout() {
    const track = mediaPlayer.current;
    const timeCur = this.els?.timeCur;
    const timeTotal = this.els?.timeTotal;
    const seek = this.els?.seek;

    if (track && mediaPlayer.audioEl) {
      const ct = mediaPlayer.getCurrentTime();
      if (
        this._abTrackId === track.id &&
        this._loopA !== null &&
        this._loopB !== null &&
        this._loopB > this._loopA + 0.25 &&
        ct >= this._loopB
      ) {
        mediaPlayer.seek(this._loopA);
      }
      const dur = (track.duration > 0)
        ? track.duration
        : (Number.isFinite(mediaPlayer.audioEl.duration) && mediaPlayer.audioEl.duration > 0)
          ? mediaPlayer.audioEl.duration
          : 0;

      const curText = fmtTime(ct);
      const totalText = fmtTime(dur);
      if (timeCur && this._lastTimeCur !== curText) {
        this._lastTimeCur = curText;
        timeCur.textContent = curText;
      }
      if (timeTotal && this._lastTimeTotal !== totalText) {
        this._lastTimeTotal = totalText;
        timeTotal.textContent = totalText;
      }
      if (dur > 0 && seek) {
        const ratio = Math.max(0, Math.min(1, ct / dur));
        const nextSeek = String(Math.min(1000, Math.round(ratio * 1000)));
        if (this._lastSeekVal !== nextSeek) {
          this._lastSeekVal = nextSeek;
          seek.value = nextSeek;
          seek.style.setProperty("--seek-pct", `${(ratio * 100).toFixed(2)}%`);
        }
      } else if (seek) {
        seek.value = "0";
        seek.style.setProperty("--seek-pct", "0%");
      }
    } else {
      if (seek) {
        seek.value = "0";
        seek.style.setProperty("--seek-pct", "0%");
      }
      if (timeCur && this._lastTimeCur !== "0:00") {
        this._lastTimeCur = "0:00";
        timeCur.textContent = "0:00";
      }
      if (timeTotal && this._lastTimeTotal !== "0:00") {
        this._lastTimeTotal = "0:00";
        timeTotal.textContent = "0:00";
      }
    }
  }

  _syncVolumeControl() {
    if (!this.els) return;
    const pct = Math.round((mediaPlayer.volume || 0) * 100);
    const text = `${pct}%`;
    if (this.els.volume && Number(this.els.volume.value) !== pct) {
      this.els.volume.value = String(pct);
    }
    if (this.els.volText && this.els.volText.textContent !== text) {
      this.els.volText.textContent = text;
    }
  }

  renderPlaylist() {
    const list = this.els.list;
    if (!list) return;
    const tracks = mediaPlayer.playlist;
    const backingCount = tracks.filter((t) => t.group === "backing").length;
    const songsCount = tracks.length - backingCount;
    const countAllEl = this.container.querySelector("#media-folder-count-all");
    const countBackingEl = this.container.querySelector("#media-folder-count-backing");
    const countSongsEl = this.container.querySelector("#media-folder-count-songs");
    if (countAllEl) countAllEl.textContent = String(tracks.length);
    if (countBackingEl) countBackingEl.textContent = String(backingCount);
    if (countSongsEl) countSongsEl.textContent = String(songsCount);

    const q = this.searchQuery.trim().toLowerCase();
    const visible = tracks.filter((t) => {
      if (this.activeGroup === "backing" && t.group !== "backing") return false;
      if (this.activeGroup === "songs" && t.group === "backing") return false;
      if (q && !t.name.toLowerCase().includes(q)) return false;
      return true;
    });
    this.els.plCount.textContent = `${visible.length} / ${tracks.length} TRACK${tracks.length === 1 ? "" : "S"}`;
    this.els.moveUp.disabled = mediaPlayer.currentIndex <= 0;
    this.els.moveDown.disabled =
      mediaPlayer.currentIndex < 0 ||
      mediaPlayer.currentIndex >= tracks.length - 1;

    if (this.els.dropzone) {
      this.els.dropzone.classList.toggle(
        "media-dropzone-compact",
        tracks.length > 0,
      );
    }

    list.innerHTML = "";
    visible.forEach((t) => {
      const meta = extMeta(t.ext);
      const realIdx = mediaPlayer.playlist.indexOf(t);
      const row = document.createElement("div");
      row.className = "media-pl-row";
      if (realIdx === mediaPlayer.currentIndex)
        row.classList.add("media-pl-row-active");
      if (t.missing) row.classList.add("media-pl-row-missing");
      const playing =
        realIdx === mediaPlayer.currentIndex && mediaPlayer.isPlaying;

      const playIconHtml = playing
        ? `<span class="media-pl-eq" title="Playing"><span class="eq-bar b1"></span><span class="eq-bar b2"></span><span class="eq-bar b3"></span></span>`
        : `<span class="media-pl-badge" style="color:${meta.color};border-color:${meta.color}44">${meta.label}</span>`;

      const isBacking = t.group === "backing";
      row.innerHTML = `
        <span class="media-pl-idx">${String(realIdx + 1).padStart(2, "0")}</span>
        <div class="media-pl-icon-box">${playIconHtml}</div>
        <div class="media-pl-info">
          <span class="media-pl-name">${this._esc(t.name)}</span>
          <span class="media-pl-meta">${fmtTime(t.duration)} · ${fmtSize(t.size)}</span>
        </div>
        <button type="button" class="media-pl-group-pill ${isBacking ? "is-backing" : "is-song"}" data-id="${this._esc(t.id)}" title="Tap to switch folder (Backing Track / Song)">${isBacking ? "BACKING" : "SONG"}</button>
        <span class="media-pl-status" title="${t.missing ? (t.placeholder ? "File path is not stored (privacy): re-add this file to play again" : "File not found on disk") : t.source === "session" ? "Session file (re-add after restart in browser)" : "Ready"}">${t.missing ? (t.placeholder ? "↪" : "✕") : "✓"}</span>
        <button class="media-pl-del" data-id="${this._esc(t.id)}" title="Remove">✕</button>
      `;

      row.addEventListener("click", () => this._selectTrack(t.id));

      list.appendChild(row);

      const grpBtn = row.querySelector(".media-pl-group-pill");
      grpBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        mediaPlayer.setTrackGroup(t.id, isBacking ? "songs" : "backing");
      });

      const delBtn = row.querySelector(".media-pl-del");
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        mediaPlayer.remove(t.id);
      });

      // Drag reorder
      row.draggable = true;
      row.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", String(realIdx));
        row.classList.add("media-pl-row-dragging");
      });
      row.addEventListener("dragend", () =>
        row.classList.remove("media-pl-row-dragging"),
      );
      row.addEventListener("dragover", (e) => e.preventDefault());
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        const from = parseInt(e.dataTransfer.getData("text/plain"), 10);
        if (Number.isInteger(from) && from !== realIdx) {
          mediaPlayer.reorder(from, realIdx);
        }
      });
    });
  }

  _renderNowPlaying() {
    const track = mediaPlayer.current;
    const title = this.container.querySelector("#media-np-title");
    const sub = this.container.querySelector("#media-np-sub");
    const badge = this.container.querySelector("#media-np-ext-badge");
    const status = this.container.querySelector("#media-np-status");
    if (!track) {
      title.textContent = "NO MEDIA LOADED";
      sub.textContent = "Add files or drop them into the bay";
      badge.textContent = "—";
      status.textContent = "";
      this._renderCueStrip();
      return;
    }
    if (this._abTrackId && this._abTrackId !== track.id) {
      this._loopA = null;
      this._loopB = null;
      this._abTrackId = null;
      this._syncAbButtons();
    }
    this._renderCueStrip();
    const meta = extMeta(track.ext);
    const nextTitle = track.name || "";
    const titleChanged = nextTitle !== this._lastDisplayedTitle;
    animateTextCrossfade(title, nextTitle);
    this._lastDisplayedTitle = nextTitle;
    if (titleChanged && this._pendingTitleDir !== 0) {
      animateDirectionalSlide(title, this._pendingTitleDir, "media-np-title");
      this._pendingTitleDir = 0;
    }
    sub.textContent = `${meta.label} · ${fmtSize(track.size)} · ${track.source === "disk" ? "DESKTOP FILE" : "SESSION FILE"}`;
    badge.textContent = meta.label;
    badge.style.color = meta.color;
    badge.style.borderColor = meta.color;
    status.className =
      "media-np-status " +
      (mediaPlayer.error
        ? "media-np-status-error"
        : mediaPlayer.stalled
          ? "media-np-status-stalled"
          : track.missing
            ? "media-np-status-missing"
            : mediaPlayer.isPlaying
              ? "media-np-status-playing"
              : "media-np-status-ready");
    status.textContent = mediaPlayer.error
      ? mediaPlayer.error
      : mediaPlayer.stalled
        ? "BUFFERING…"
        : track.missing
          ? track.placeholder
            ? "RE-ADD FILE"
            : "MISSING FILE"
          : mediaPlayer.isPlaying
            ? "PLAYING"
            : "READY";
    this._updatePlayButtonState();
  }

  _updatePlayButtonState() {
    const playBtn = this.els ? this.els.play : null;
    if (!playBtn) return;
    const isPlaying = mediaPlayer && mediaPlayer.isPlaying;
    if (isPlaying) {
      if (!playBtn.classList.contains("media-tbtn-playing") || !playBtn.querySelector(".media-svg-pause")) {
        playBtn.innerHTML = SVG_PAUSE;
        playBtn.classList.add("media-tbtn-playing");
        playBtn.setAttribute("title", "Pause");
        playBtn.setAttribute("aria-label", "Pause");
      }
    } else {
      if (playBtn.classList.contains("media-tbtn-playing") || !playBtn.querySelector(".media-svg-play")) {
        playBtn.innerHTML = SVG_PLAY;
        playBtn.classList.remove("media-tbtn-playing");
        playBtn.setAttribute("title", "Play");
        playBtn.setAttribute("aria-label", "Play");
      }
    }
  }

  setVizMode(mode) {
    if (!VIZ_MODES.includes(mode)) return;
    this.vizMode = mode;
    this._saveVizMode(mode);
    if (mode === "trance" && this.trancePreset === "random") {
      this._lastTranceSwitchMs = performance.now();
    }
    const tag = this.container?.querySelector("#media-oled-tag");
    if (tag) tag.textContent = this._getOledTagText();
    const tranceSel = this.container?.querySelector("#media-trance-preset");
    if (tranceSel) tranceSel.style.display = mode === "trance" ? "inline-block" : "none";
    this.container?.querySelectorAll(".media-viz-btn[data-viz-mode]").forEach((btn) => {
      const active = btn.getAttribute("data-viz-mode") === mode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    if (mediaPlayer.isPlaying) {
      this._drawLiveVisualizer();
    } else {
      this._drawStaticWave();
    }
  }

  _resizeCanvasIfNeeded() {
    if (!this.canvas || !this.ctx2d) return { w: 900, h: 180 };
    const cssW = this.canvas.clientWidth;
    const cssH = this.canvas.clientHeight;
    if (cssW > 0 && cssH > 0) {
      const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (
        this.canvas.width !== targetW ||
        this.canvas.height !== targetH ||
        this._canvasDpr !== dpr
      ) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
        this._canvasW = cssW;
        this._canvasH = cssH;
        this._canvasDpr = dpr;
      }
      this.ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w: cssW, h: cssH };
    }
    this.ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    return { w: this.canvas.width || 900, h: this.canvas.height || 180 };
  }

  _drawOledGrid(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    // Subtle dark OLED reticle grid
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    const rows = 4;
    for (let r = 1; r < rows; r++) {
      const y = Math.round((r / rows) * h) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    const cols = 6;
    for (let c = 1; c < cols; c++) {
      const x = Math.round((c / cols) * w) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    ctx.stroke();

    // Horizontal center hairline
    ctx.strokeStyle = "rgba(34, 211, 238, 0.14)";
    ctx.beginPath();
    const midY = Math.round(h * 0.5) + 0.5;
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();
  }

  _drawStaticWave() {
    if (!this.ctx2d || !this.canvas) return;
    const { w, h } = this._resizeCanvasIfNeeded();
    const ctx = this.ctx2d;
    this._drawOledGrid(ctx, w, h);

    // Subtle standby baseline glow (no fake sine waveform)
    const midY = h * 0.5;
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, "rgba(34, 211, 238, 0.08)");
    grad.addColorStop(0.5, "rgba(34, 211, 238, 0.45)");
    grad.addColorStop(1, "rgba(245, 158, 11, 0.14)");
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(12, midY);
    ctx.lineTo(w - 12, midY);
    ctx.stroke();

    ctx.fillStyle = "rgba(148, 163, 184, 0.42)";
    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "right";
    ctx.fillText(mediaPlayer.current ? "READY · STANDBY" : "NO SIGNAL", w - 12, h - 10);
  }

  _drawTranceVisualizer(ctx, w, h, freq) {
    const perfNow = performance.now();
    const trackId = mediaPlayer.current?.id ?? null;
    if (this.trancePreset === "random") {
      if (this._lastTranceSwitchMs === 0) {
        this._lastTranceSwitchMs = perfNow;
        this._lastTranceTrackId = trackId;
      } else if (
        trackId !== this._lastTranceTrackId ||
        perfNow - this._lastTranceSwitchMs >= TRANCE_RANDOM_INTERVAL_MS
      ) {
        this._pickNextRandomTrance(true);
      }
    }

    const now = perfNow * 0.001;
    const cx = w * 0.5;
    const cy = h * 0.52;
    const minDim = Math.min(w, h);

    // Extract Bass, Mid, and High energy bands
    let bassSum = 0;
    let midSum = 0;
    let highSum = 0;
    const len = freq.length;
    const bassEnd = Math.max(4, Math.floor(len * 0.08));
    const midEnd = Math.max(bassEnd + 8, Math.floor(len * 0.35));
    const highEnd = Math.max(midEnd + 8, Math.floor(len * 0.75));
    for (let i = 1; i < bassEnd && i < len; i++) bassSum += freq[i];
    for (let i = bassEnd; i < midEnd && i < len; i++) midSum += freq[i];
    for (let i = midEnd; i < highEnd && i < len; i++) highSum += freq[i];

    const bass = Math.min(1, bassSum / Math.max(1, (bassEnd - 1) * 220));
    const mid = Math.min(1, midSum / Math.max(1, (midEnd - bassEnd) * 200));
    const high = Math.min(1, highSum / Math.max(1, (highEnd - midEnd) * 180));
    const baseHue = (now * 28 + bass * 45) % 360;
    const state = { now, cx, cy, minDim, bass, mid, high, baseHue, len };

    const active = this.trancePreset === "random" ? this._activeRandomTrance : this.trancePreset;
    switch (active) {
      case "cyberdrive":
        this._drawTranceCyberdrive(ctx, w, h, freq, state);
        break;
      case "disco":
        this._drawTranceDisco(ctx, w, h, freq, state);
        break;
      case "neoncity":
        this._drawTranceNeonCity(ctx, w, h, freq, state);
        break;
      case "alchemy":
        this._drawTranceAlchemy(ctx, w, h, freq, state);
        break;
      case "tunnel":
        this._drawTranceTunnel(ctx, w, h, freq, state);
        break;
      case "kaleido":
        this._drawTranceKaleido(ctx, w, h, freq, state);
        break;
      case "aurora":
        this._drawTranceAurora(ctx, w, h, freq, state);
        break;
      case "nebula":
        this._drawTranceNebula(ctx, w, h, freq, state);
        break;
      case "laser":
        this._drawTranceLaser(ctx, w, h, freq, state);
        break;
      default:
        this._drawTranceCyberdrive(ctx, w, h, freq, state);
        break;
    }
  }

  /** Synthwave / Cyberpunk 3D neon highway rushing toward the viewer. */
  _drawTranceCyberdrive(ctx, w, h, freq, s) {
    const { now, cx, bass, mid, high, len } = s;
    const horizonY = h * 0.46;

    // Deep synthwave twilight sky
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
    sky.addColorStop(0, "#050214");
    sky.addColorStop(0.6, "#160630");
    sky.addColorStop(1, "#3b0a4d");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, horizonY);

    // Twinkling stars
    ctx.fillStyle = `rgba(226, 232, 240, ${0.45 + high * 0.4})`;
    for (let i = 0; i < 24; i++) {
      const sx = ((i * 197.3) % w);
      const sy = ((i * 61.7) % Math.max(12, horizonY - 12));
      ctx.fillRect(sx, sy, i % 5 === 0 ? 2 : 1, i % 5 === 0 ? 2 : 1);
    }

    // Pulsing sliced Outrun neon sun
    const sunR = Math.min(w, h) * (0.24 + bass * 0.05);
    const sunGrad = ctx.createLinearGradient(cx, horizonY - sunR, cx, horizonY + sunR * 0.2);
    sunGrad.addColorStop(0, "#fde047");
    sunGrad.addColorStop(0.48, "#fb7185");
    sunGrad.addColorStop(1, "#c026d3");
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, horizonY - sunR * 0.14, sunR, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = sunGrad;
    ctx.fillRect(cx - sunR, horizonY - sunR * 1.2, sunR * 2, sunR * 1.4);
    ctx.fillStyle = "#1a0635";
    for (let b = 0; b < 5; b++) {
      const bandY = horizonY - sunR * (0.04 - b * 0.09) + ((now * 10 + b * 7) % 10) * 0.4;
      const bandH = 1.5 + b * 1.1;
      ctx.fillRect(cx - sunR, bandY, sunR * 2, bandH);
    }
    ctx.restore();

    // Wireframe neon mountain silhouette pulsing with FFT bins
    ctx.strokeStyle = "#f472b6";
    ctx.fillStyle = "rgba(18, 5, 38, 0.9)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    const peaks = 18;
    for (let i = 0; i <= peaks; i++) {
      const px = (i / peaks) * w;
      const distCenter = Math.abs(i / peaks - 0.5) * 2;
      const bin = Math.min(len - 1, Math.floor((i / peaks) * len * 0.45) + 2);
      const spec = freq[bin] / 255;
      const ridge = (14 + distCenter * 28) * (0.55 + spec * 0.75 + mid * 0.25);
      ctx.lineTo(px, horizonY - Math.max(2, ridge * (0.35 + distCenter * 0.65)));
    }
    ctx.lineTo(w, horizonY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Ground plane
    const ground = ctx.createLinearGradient(0, horizonY, 0, h);
    ground.addColorStop(0, "#120324");
    ground.addColorStop(1, "#05020d");
    ctx.fillStyle = ground;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    // 3D perspective rushing neon grid lines
    const speed = now * (2.4 + bass * 2.2);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // Horizontal depth bars rushing toward viewer
    const rows = 11;
    for (let r = 0; r < rows; r++) {
      const z = ((r + (speed % 1)) / rows);
      const persp = z * z;
      const y = horizonY + persp * (h - horizonY);
      ctx.strokeStyle = `rgba(232, 121, 249, ${0.18 + persp * 0.72})`;
      ctx.lineWidth = 0.8 + persp * 1.8;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Converging perspective highway lanes
    const cols = 12;
    for (let c = -cols; c <= cols; c++) {
      const xBot = cx + c * (w * 0.085);
      const isCenterLane = Math.abs(c) === 2 || c === 0;
      ctx.strokeStyle = isCenterLane
        ? `rgba(34, 211, 238, ${0.42 + bass * 0.45})`
        : "rgba(192, 38, 211, 0.36)";
      ctx.lineWidth = isCenterLane ? 1.8 : 1.0;
      ctx.beginPath();
      ctx.moveTo(cx, horizonY);
      ctx.lineTo(xBot, h);
      ctx.stroke();
    }

    // Rushing roadside neon light pillars / arches
    for (let p = 0; p < 5; p++) {
      const z = ((p + (speed * 0.55) % 1) / 5);
      const persp = z * z;
      const roadHalfW = (w * 0.14) + persp * (w * 0.38);
      const baseY = horizonY + persp * (h - horizonY);
      const pillarH = (12 + persp * 52) * (0.85 + mid * 0.45);
      const alpha = Math.min(1, 0.25 + persp * 0.75);
      ctx.strokeStyle = p % 2 === 0 ? `rgba(34, 211, 238, ${alpha})` : `rgba(251, 113, 133, ${alpha})`;
      ctx.lineWidth = 1.6 + persp * 2.4;
      ctx.beginPath();
      ctx.moveTo(cx - roadHalfW, baseY);
      ctx.lineTo(cx - roadHalfW, baseY - pillarH);
      ctx.moveTo(cx + roadHalfW, baseY);
      ctx.lineTo(cx + roadHalfW, baseY - pillarH);
      ctx.stroke();
    }

    // Bright horizon glow line
    ctx.strokeStyle = `rgba(34, 211, 238, ${0.65 + bass * 0.35})`;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(w, horizonY);
    ctx.stroke();
    ctx.restore();
  }

  /** Spinning faceted disco ball, sweeping club beams & beat-synced dance floor. */
  _drawTranceDisco(ctx, w, h, freq, s) {
    const { now, cx, bass, mid, high, baseHue, len } = s;
    ctx.fillStyle = "rgba(5, 4, 14, 0.28)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // Sweeping club light cones from ceiling corners
    for (let i = 0; i < 6; i++) {
      const originX = i < 3 ? w * (0.08 + i * 0.14) : w * (0.58 + (i - 3) * 0.14);
      const sweep = Math.sin(now * (1.1 + i * 0.23) + i * 1.4) * (w * 0.28);
      const beamHue = (baseHue + i * 58) % 360;
      const g = ctx.createLinearGradient(originX, 0, originX + sweep, h);
      g.addColorStop(0, `hsla(${beamHue}, 100%, 72%, ${0.24 + bass * 0.28})`);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(originX - 4, 0);
      ctx.lineTo(originX + 4, 0);
      ctx.lineTo(originX + sweep + 26 + bass * 22, h);
      ctx.lineTo(originX + sweep - 26 - bass * 22, h);
      ctx.closePath();
      ctx.fill();
    }

    // Pulsing disco dance floor tiles at bottom
    const floorY = h * 0.66;
    const cols = 10;
    const rows = 3;
    for (let r = 0; r < rows; r++) {
      const y0 = floorY + (r / rows) * (h - floorY);
      const y1 = floorY + ((r + 1) / rows) * (h - floorY);
      for (let c = 0; c < cols; c++) {
        const bin = Math.min(len - 1, (r * cols + c) * 2 + 1);
        const energy = Math.min(1, freq[bin] / 210);
        const hue = (baseHue + c * 28 + r * 55) % 360;
        const spread0 = 0.72 + (r / rows) * 0.28;
        const spread1 = 0.72 + ((r + 1) / rows) * 0.28;
        const x0L = cx + (c / cols - 0.5) * w * spread0;
        const x0R = cx + ((c + 1) / cols - 0.5) * w * spread0;
        const x1L = cx + (c / cols - 0.5) * w * spread1;
        const x1R = cx + ((c + 1) / cols - 0.5) * w * spread1;
        ctx.fillStyle = `hsla(${hue}, 95%, 60%, ${0.08 + energy * 0.42})`;
        ctx.beginPath();
        ctx.moveTo(x0L, y0);
        ctx.lineTo(x0R, y0);
        ctx.lineTo(x1R, y1);
        ctx.lineTo(x1L, y1);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Center rotating disco ball & sparkling flecks
    const ballY = h * 0.30;
    const ballR = Math.min(w, h) * (0.14 + bass * 0.03);
    ctx.strokeStyle = "rgba(226, 232, 240, 0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, ballY - ballR);
    ctx.stroke();

    const ballGrad = ctx.createRadialGradient(cx - ballR * 0.3, ballY - ballR * 0.3, 2, cx, ballY, ballR);
    ballGrad.addColorStop(0, "#ffffff");
    ballGrad.addColorStop(0.55, "#94a3b8");
    ballGrad.addColorStop(1, "#1e293b");
    ctx.fillStyle = ballGrad;
    ctx.beginPath();
    ctx.arc(cx, ballY, ballR, 0, Math.PI * 2);
    ctx.fill();

    // Sparkling orbiting mirror dots
    for (let i = 0; i < 20; i++) {
      const ang = now * 0.9 + i * 0.72;
      const dist = ballR * (1.8 + (i % 5) * 0.95) * (1 + mid * 0.25);
      const sx = cx + Math.cos(ang) * dist * 1.45;
      const sy = ballY + Math.sin(ang * 1.2) * dist * 0.65;
      const twinkle = 0.25 + 0.75 * Math.abs(Math.sin(now * 4.2 + i * 1.7));
      ctx.fillStyle = `hsla(${(baseHue + i * 32) % 360}, 100%, 82%, ${twinkle * (0.4 + high * 0.6)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, 1.5 + twinkle * (1.5 + bass * 1.5), 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  /** 3D cyberpunk skyscraper corridor with equalizer-lit windows & neon rings. */
  _drawTranceNeonCity(ctx, w, h, freq, s) {
    const { now, cx, cy, bass, mid, high, baseHue, len } = s;
    ctx.fillStyle = "rgba(4, 6, 18, 0.24)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    const horizonY = cy * 0.96;
    const towers = 7;
    const speed = now * 1.45;

    // Rushing neon corridor rings
    for (let i = 0; i < 6; i++) {
      const z = ((i + (speed % 1)) / 6);
      const p = z * z;
      const rw = (w * 0.08) + p * (w * 0.95);
      const rh = (h * 0.1) + p * (h * 1.1);
      ctx.strokeStyle = `hsla(${(baseHue + i * 40) % 360}, 95%, 64%, ${0.12 + p * (0.4 + bass * 0.35)})`;
      ctx.lineWidth = 1 + p * 2.2;
      ctx.strokeRect(cx - rw * 0.5, horizonY - rh * 0.5, rw, rh);
    }

    // Left & right cyberpunk skyscraper silhouettes with EQ-reactive windows
    for (let side = -1; side <= 1; side += 2) {
      for (let t = 0; t < towers; t++) {
        const depth = (t + 0.3) / towers;
        const bw = w * (0.045 + depth * 0.04);
        const bh = h * (0.28 + ((t * 37) % 10) * 0.04 + mid * 0.12);
        const bx = side < 0 ? cx - w * (0.08 + depth * 0.43) - bw : cx + w * (0.08 + depth * 0.43);
        const by = h - bh;
        ctx.fillStyle = "rgba(10, 14, 34, 0.85)";
        ctx.fillRect(bx, by, bw, bh);
        const edgeCol = side < 0 ? "rgba(34, 211, 238, 0.65)" : "rgba(232, 121, 249, 0.65)";
        ctx.strokeStyle = edgeCol;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(bx, by, bw, bh);

        // Glowing EQ windows
        const bin = Math.min(len - 1, t * 4 + (side < 0 ? 1 : 6));
        const litRows = Math.floor((freq[bin] / 255) * 6) + 1;
        for (let r = 0; r < litRows; r++) {
          ctx.fillStyle = side < 0
            ? `rgba(34, 211, 238, ${0.3 + high * 0.5})`
            : `rgba(251, 113, 133, ${0.3 + high * 0.5})`;
          ctx.fillRect(bx + 3, h - 8 - r * 9, Math.max(2, bw - 6), 3);
        }
      }
    }

    // Diagonal neon rain / speed streaks
    ctx.strokeStyle = `rgba(103, 232, 249, ${0.2 + high * 0.35})`;
    ctx.lineWidth = 1;
    for (let i = 0; i < 16; i++) {
      const rx = ((i * 83 + now * 220) % w);
      const ry = ((i * 47 + now * 310) % h);
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 4, ry + 14 + bass * 8);
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawTranceAlchemy(ctx, w, h, freq, s) {
    const { now, cx, cy, minDim, bass, mid, high, baseHue, len } = s;
    // Silky Windows Media Player Alchemy-style motion-trail fade
    ctx.fillStyle = "rgba(4, 7, 16, 0.18)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // 1. Pulsing radial plasma core glow
    const coreR = minDim * (0.28 + bass * 0.34);
    const coreGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, coreR);
    coreGrad.addColorStop(0, `hsla(${baseHue}, 95%, 65%, ${0.26 + bass * 0.32})`);
    coreGrad.addColorStop(0.55, `hsla(${(baseHue + 65) % 360}, 90%, 52%, ${0.12 + mid * 0.18})`);
    coreGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();

    // 2. Concentric expanding Alchemy energy rings
    for (let r = 0; r < 3; r++) {
      const phase = (now * 0.55 + r / 3) % 1;
      const radius = minDim * (0.14 + phase * 0.46) * (1 + bass * 0.22);
      const alpha = (1 - phase) * (0.28 + bass * 0.45);
      ctx.strokeStyle = `hsla(${(baseHue + r * 48) % 360}, 95%, 64%, ${alpha})`;
      ctx.lineWidth = 1.4 + (1 - phase) * 2.2;
      ctx.beginPath();
      ctx.ellipse(
        cx,
        cy,
        radius * (1.25 + mid * 0.35),
        radius * (0.68 + bass * 0.2),
        Math.sin(now * 0.7 + r) * 0.35,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }

    // 3. Radial Spectrum Halo (36 spikes around the core)
    const spokes = 36;
    const innerR = minDim * (0.18 + bass * 0.08);
    for (let i = 0; i < spokes; i++) {
      const angle = (i / spokes) * Math.PI * 2 + now * 0.45;
      const bin = Math.min(len - 1, Math.floor((i / spokes) * len * 0.55) + 2);
      const mag = (freq[bin] / 255) * (0.65 + high * 0.6);
      const spokeLen = minDim * (0.04 + mag * 0.26);
      const x1 = cx + Math.cos(angle) * innerR * 1.35;
      const y1 = cy + Math.sin(angle) * innerR * 0.75;
      const x2 = cx + Math.cos(angle) * (innerR + spokeLen) * 1.35;
      const y2 = cy + Math.sin(angle) * (innerR + spokeLen) * 0.75;
      ctx.strokeStyle = `hsla(${(baseHue + i * 6) % 360}, 95%, 65%, ${0.22 + mag * 0.65})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // 4. Dual Morphing WMP Harmonic Ribbons across the full width
    const steps = 96;
    for (let layer = 0; layer < 2; layer++) {
      ctx.beginPath();
      const hue = (baseHue + layer * 135) % 360;
      ctx.strokeStyle = `hsla(${hue}, 95%, 66%, ${0.5 + mid * 0.4})`;
      ctx.lineWidth = layer === 0 ? 2.2 : 1.5;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = t * w;
        const env = Math.sin(t * Math.PI);
        const bin = Math.min(len - 1, Math.floor(t * len * 0.45) + 1);
        const spec = (freq[bin] / 255) * (0.5 + bass * 0.7);
        const wave1 = Math.sin(t * Math.PI * (3 + layer * 2) + now * (2.6 - layer * 0.9));
        const wave2 = Math.cos(t * Math.PI * 5 - now * 1.7 + layer * 1.4);
        const y = cy + (wave1 * 0.6 + wave2 * 0.4) * env * h * (0.16 + spec * 0.3);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawTranceTunnel(ctx, w, h, freq, s) {
    const { now, cx, cy, minDim, bass, mid, high, baseHue, len } = s;
    ctx.fillStyle = "rgba(4, 7, 16, 0.22)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    const sides = 8;
    const rings = 14;
    const maxR = Math.hypot(w, h) * 0.56;
    const speed = 0.55 + bass * 0.9;

    // 8 radial hyperspace depth rails
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2 + now * 0.35;
      ctx.strokeStyle = `hsla(${(baseHue + i * 24) % 360}, 92%, 60%, ${0.14 + high * 0.26})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
      ctx.stroke();
    }

    // 14 concentric 3D-projected rotating octagonal vortex rings
    for (let r = 0; r < rings; r++) {
      const z = (now * speed + r / rings) % 1;
      const depth = z * z;
      const rad = minDim * 0.05 + depth * maxR;
      const rot = now * (0.4 + mid * 0.45) + (1 - z) * 1.4;
      const bin = Math.min(len - 1, Math.floor(z * len * 0.5) + 1);
      const spec = freq[bin] / 255;
      const hue = (baseHue + z * 190) % 360;
      const alpha = Math.min(0.95, z * (0.35 + bass * 0.5 + spec * 0.3));

      ctx.strokeStyle = `hsla(${hue}, 96%, 64%, ${alpha})`;
      ctx.lineWidth = 1.0 + depth * (2.6 + bass * 1.6);
      ctx.beginPath();
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2 + rot;
        const wobble = 1 + Math.sin(a * 2 + now * 3) * (0.04 + spec * 0.14);
        const x = cx + Math.cos(a) * rad * wobble * (1.12 + mid * 0.12);
        const y = cy + Math.sin(a) * rad * wobble * 0.82;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Glowing vortex vanishing core
    const coreR = minDim * (0.14 + bass * 0.22);
    const coreGrad = ctx.createRadialGradient(cx, cy, 1, cx, cy, coreR);
    coreGrad.addColorStop(0, `hsla(${(baseHue + 180) % 360}, 100%, 82%, ${0.42 + bass * 0.4})`);
    coreGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  _drawTranceKaleido(ctx, w, h, freq, s) {
    const { now, cx, cy, minDim, bass, mid, high, baseHue, len } = s;
    ctx.fillStyle = "rgba(4, 7, 16, 0.16)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.translate(cx, cy);

    const folds = 8;
    const scale = minDim * (0.44 + bass * 0.14);

    for (let layer = 0; layer < 3; layer++) {
      const freqMult = 2 + layer;
      const hue = (baseHue + layer * 110) % 360;
      const rotSpeed = (layer % 2 === 0 ? 1 : -1) * (0.35 + layer * 0.14);
      const binBase = Math.min(len - 1, 2 + layer * 12);
      const mag = freq[binBase] / 255;

      for (let f = 0; f < folds; f++) {
        ctx.save();
        ctx.rotate((f / folds) * Math.PI * 2 + now * rotSpeed);
        ctx.strokeStyle = `hsla(${(hue + f * 18) % 360}, 95%, 66%, ${0.28 + mag * 0.48 + mid * 0.18})`;
        ctx.lineWidth = layer === 0 ? 1.8 : 1.3;
        ctx.beginPath();
        const steps = 18;
        let tipX = 0;
        let tipY = 0;
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * Math.PI;
          const r =
            Math.sin(t * freqMult + now * (1.8 + layer * 0.5)) *
            scale *
            (0.45 + layer * 0.22 + mag * 0.25);
          const x = Math.cos(t * 0.5) * r * (1.1 + bass * 0.16);
          const y = Math.sin(t * 0.5) * r * 0.72;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          if (i === 9) {
            tipX = x;
            tipY = y;
          }
        }
        ctx.stroke();

        // Glowing harmonic vertex node
        ctx.fillStyle = `hsla(${(hue + 50) % 360}, 100%, 76%, ${0.35 + high * 0.55})`;
        ctx.beginPath();
        ctx.arc(tipX, tipY, 1.5 + bass * 2.4 + mag * 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.restore();
  }

  _drawTranceAurora(ctx, w, h, freq, s) {
    const { now, bass, mid, high, baseHue, len } = s;
    ctx.fillStyle = "rgba(3, 6, 14, 0.20)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    const curtains = 5;
    const steps = 64;
    for (let c = 0; c < curtains; c++) {
      const frac = c / (curtains - 1);
      const hue = (155 + baseHue * 0.35 + c * 38) % 360;
      const baseY = h * (0.28 + frac * 0.44);
      const grad = ctx.createLinearGradient(0, baseY - h * 0.26, 0, baseY + h * 0.18);
      grad.addColorStop(0, `hsla(${hue}, 95%, 62%, 0)`);
      grad.addColorStop(0.45, `hsla(${hue}, 92%, 58%, ${0.14 + mid * 0.18})`);
      grad.addColorStop(1, `hsla(${(hue + 48) % 360}, 95%, 66%, ${0.04 + bass * 0.12})`);

      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = t * w;
        const bin = Math.min(len - 1, Math.floor(t * len * 0.42) + c * 2);
        const spec = freq[bin] / 255;
        const drift =
          Math.sin(t * Math.PI * (2.5 + c * 0.6) + now * (0.9 + c * 0.18)) *
          h *
          (0.08 + bass * 0.08);
        const ripple = Math.cos(t * Math.PI * 5 - now * 1.4 + c) * h * (0.04 + spec * 0.14);
        const y = baseY + drift + ripple;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      // Luminous upper silk crest stroke
      ctx.strokeStyle = `hsla(${(hue + 20) % 360}, 96%, 70%, ${0.42 + high * 0.45})`;
      ctx.lineWidth = 1.6 + bass * 1.2;
      ctx.stroke();

      // Translucent vertical curtain fill below
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Twinkling high-frequency starlight sparks (deterministic, zero allocation)
    const sparks = 24;
    for (let i = 0; i < sparks; i++) {
      const px = (((i * 73.13 + now * 6) % 100) / 100) * w;
      const py = (((i * 41.7 + Math.sin(now + i) * 4) % 72) / 100) * h;
      const bin = Math.min(len - 1, Math.floor((i / sparks) * len * 0.6) + 4);
      const twinkle = (freq[bin] / 255) * (0.5 + high * 0.7);
      if (twinkle > 0.15) {
        ctx.fillStyle = `hsla(${(baseHue + i * 15) % 360}, 100%, 84%, ${Math.min(0.9, twinkle)})`;
        ctx.beginPath();
        ctx.arc(px, py, 1.0 + twinkle * 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  _drawTranceNebula(ctx, w, h, freq, s) {
    const { now, cx, cy, minDim, bass, mid, high, baseHue, len } = s;
    ctx.fillStyle = "rgba(4, 5, 14, 0.24)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // Deterministic 72-star 3D radial warp streaks
    const stars = 72;
    const maxR = Math.hypot(w, h) * 0.58;
    const warp = 0.28 + bass * 0.68;
    for (let i = 0; i < stars; i++) {
      const angle = i * 2.399963 + now * 0.08;
      const seed = ((i * 19.37) % 100) / 100;
      const z = (now * warp + seed) % 1;
      const prevZ = Math.max(0.01, z - (0.04 + bass * 0.09));
      const r1 = prevZ * prevZ * maxR;
      const r2 = z * z * maxR;
      const bin = Math.min(len - 1, (i % Math.max(1, len - 2)) + 1);
      const spec = freq[bin] / 255;
      const hue = (baseHue + i * 5) % 360;
      const alpha = Math.min(0.95, z * (0.4 + high * 0.45 + spec * 0.25));

      ctx.strokeStyle = `hsla(${hue}, 95%, 74%, ${alpha})`;
      ctx.lineWidth = 0.9 + z * (1.8 + bass * 1.4);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1 * 0.72);
      ctx.lineTo(cx + Math.cos(angle) * r2, cy + Math.sin(angle) * r2 * 0.72);
      ctx.stroke();
    }

    // Two orbiting plasma moons linked by a frequency-modulated energy arc
    const orbitX = Math.min(w * 0.34, minDim * 0.85);
    const orbitY = minDim * 0.26;
    const m1x = cx + Math.cos(now * 0.9) * orbitX;
    const m1y = cy + Math.sin(now * 1.2) * orbitY;
    const m2x = cx + Math.cos(now * 0.9 + Math.PI) * orbitX;
    const m2y = cy + Math.sin(now * 1.2 + Math.PI) * orbitY;

    // Energy arc connecting the moons
    ctx.strokeStyle = `hsla(${(baseHue + 160) % 360}, 98%, 70%, ${0.45 + mid * 0.48})`;
    ctx.lineWidth = 1.6 + bass * 1.5;
    ctx.beginPath();
    const arcSteps = 28;
    for (let i = 0; i <= arcSteps; i++) {
      const t = i / arcSteps;
      const env = Math.sin(t * Math.PI);
      const bin = Math.min(len - 1, Math.floor(t * len * 0.38) + 2);
      const jitter = ((freq[bin] / 255) - 0.15) * minDim * 0.45 * Math.sin(t * Math.PI * 6 + now * 8);
      const x = m1x + (m2x - m1x) * t;
      const y = m1y + (m2y - m1y) * t + jitter * env;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Draw plasma moons
    for (let m = 0; m < 2; m++) {
      const mx = m === 0 ? m1x : m2x;
      const my = m === 0 ? m1y : m2y;
      const mr = minDim * (0.09 + bass * 0.08);
      const mHue = (baseHue + m * 150) % 360;
      const g = ctx.createRadialGradient(mx, my, 1, mx, my, mr);
      g.addColorStop(0, `hsla(${mHue}, 100%, 84%, ${0.75 + bass * 0.25})`);
      g.addColorStop(0.45, `hsla(${mHue}, 95%, 56%, ${0.32 + mid * 0.25})`);
      g.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(mx, my, mr, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  _drawTranceLaser(ctx, w, h, freq, s) {
    const { now, cx, bass, mid, high, baseHue, len } = s;
    ctx.fillStyle = "rgba(3, 5, 12, 0.26)";
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    const horizonY = h * 0.68;

    // 1. Perspective synthwave horizon grid (bottom third)
    const gridHue = (baseHue + 280) % 360;
    ctx.strokeStyle = `hsla(${gridHue}, 92%, 58%, ${0.26 + bass * 0.3})`;
    ctx.lineWidth = 1.1;
    const hLines = 6;
    const scroll = (now * (0.8 + bass * 1.1)) % 1;
    for (let i = 0; i < hLines; i++) {
      const p = (i + scroll) / hLines;
      const y = horizonY + p * p * (h - horizonY);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    const vLines = 12;
    for (let i = 0; i <= vLines; i++) {
      const t = i / vLines - 0.5;
      ctx.beginPath();
      ctx.moveTo(cx + t * w * 0.28, horizonY);
      ctx.lineTo(cx + t * w * 1.9, h);
      ctx.stroke();
    }

    // 2. Three top stage emitters sweeping additive neon laser fans
    const emitters = 3;
    const raysPerEmitter = 5;
    for (let e = 0; e < emitters; e++) {
      const ex = w * (0.2 + e * 0.3);
      const ey = 4;
      const eHue = (baseHue + e * 115) % 360;

      // Emitter lens flash
      ctx.fillStyle = `hsla(${eHue}, 100%, 82%, ${0.45 + bass * 0.5})`;
      ctx.beginPath();
      ctx.arc(ex, ey, 3 + bass * 3.5, 0, Math.PI * 2);
      ctx.fill();

      for (let r = 0; r < raysPerEmitter; r++) {
        const bin = Math.min(len - 1, (e * raysPerEmitter + r) * 3 + 2);
        const spec = freq[bin] / 255;
        const spread = (r / (raysPerEmitter - 1) - 0.5) * 0.65;
        const sweep = Math.sin(now * (1.2 + e * 0.35) + e * 1.7 + r * 0.4) * 0.55;
        const targetX = ex + Math.tan(spread + sweep) * h * 0.85;
        const rayHue = (eHue + r * 18) % 360;
        const rayGrad = ctx.createLinearGradient(ex, ey, targetX, h);
        rayGrad.addColorStop(0, `hsla(${rayHue}, 100%, 76%, ${0.38 + spec * 0.45 + high * 0.16})`);
        rayGrad.addColorStop(0.75, `hsla(${rayHue}, 96%, 58%, ${0.14 + mid * 0.25})`);
        rayGrad.addColorStop(1, "rgba(0, 0, 0, 0)");

        ctx.strokeStyle = rayGrad;
        ctx.lineWidth = 1.6 + spec * 2.8 + bass * 1.5;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(targetX, h);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  _drawLiveVisualizer() {
    if (!this.ctx2d || !this.canvas || !mediaPlayer.isPlaying) return;
    const { w, h } = this._resizeCanvasIfNeeded();
    const ctx = this.ctx2d;
    if (this.vizMode === "trance") {
      const freq = mediaPlayer.getFrequencyData();
      if (freq && freq.length) this._drawTranceVisualizer(ctx, w, h, freq);
      return;
    }
    this._drawOledGrid(ctx, w, h);

    const topPad = 24;
    const bottomPad = 14;
    const usableH = Math.max(24, h - topPad - bottomPad);

    if (this.vizMode === "scope") {
      const wave = mediaPlayer.getWaveformData();
      if (!wave || !wave.length) return;

      // Trigger on first rising zero-crossing for a rock-steady oscilloscope trace
      let start = 0;
      const limit = Math.min(wave.length >> 1, 512);
      for (let i = 1; i < limit; i++) {
        if (wave[i - 1] < 128 && wave[i] >= 128) {
          start = i;
          break;
        }
      }
      const span = Math.max(128, wave.length - start);
      const midY = topPad + usableH * 0.5;
      const amp = usableH * 0.46;

      ctx.beginPath();
      const pxCount = Math.max(64, Math.floor(w));
      for (let i = 0; i <= pxCount; i++) {
        const idx = start + Math.min(span - 1, Math.floor((i / pxCount) * span));
        const sample = (wave[idx] - 128) / 128;
        const x = (i / pxCount) * w;
        const y = midY + sample * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      // Soft translucent under-fill + luminous cyan trace
      ctx.save();
      ctx.lineTo(w, midY);
      ctx.lineTo(0, midY);
      ctx.closePath();
      const fillGrad = ctx.createLinearGradient(0, topPad, 0, topPad + usableH);
      fillGrad.addColorStop(0, "rgba(34, 211, 238, 0.22)");
      fillGrad.addColorStop(0.5, "rgba(34, 211, 238, 0.04)");
      fillGrad.addColorStop(1, "rgba(245, 158, 11, 0.16)");
      ctx.fillStyle = fillGrad;
      ctx.fill();
      ctx.restore();

      const strokeGrad = ctx.createLinearGradient(0, 0, w, 0);
      strokeGrad.addColorStop(0, "#22d3ee");
      strokeGrad.addColorStop(0.55, "#38bdf8");
      strokeGrad.addColorStop(1, "#f59e0b");
      ctx.strokeStyle = strokeGrad;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.stroke();
      return;
    }

    // Only SCOPE and TRANCE modes remain (RTA & Mirror removed)
    const freq = mediaPlayer.getFrequencyData();
    if (freq && freq.length) {
      this._drawTranceVisualizer(ctx, w, h, freq);
    }
  }

  _tick() {
    this._raf = 0;
    if (this._tickTimer) {
      clearTimeout(this._tickTimer);
      this._tickTimer = 0;
    }
    const isPlaying = !!(mediaPlayer && mediaPlayer.isPlaying);
    if (!isPlaying) {
      this._syncTimeReadout();
      this._updatePlayButtonState();
      this._meterPeakL = 0;
      this._meterPeakR = 0;
      this._meterHoldL = 0;
      this._meterHoldR = 0;
      if (this.meterL) this.meterL.style.width = "0%";
      if (this.meterR) this.meterR.style.width = "0%";
      if (this.meterPeakL) this.meterPeakL.style.left = "0%";
      if (this.meterPeakR) this.meterPeakR.style.left = "0%";
      this._drawStaticWave();
      return;
    }

    if (document.hidden) {
      this._scheduleNextTick(500);
      return;
    }

    const canvasVisible = !this.canvas || this.canvas.offsetParent !== null;
    if (!canvasVisible) {
      this._syncTimeReadout();
      this._updatePlayButtonState();
      const hasAbLoop =
        this._abTrackId === mediaPlayer.current?.id &&
        this._loopA !== null &&
        this._loopB !== null;
      this._scheduleNextTick(hasAbLoop ? 150 : 500);
      return;
    }

    const now = performance.now();
    const minInterval = batterySaver.getMediaVisualizerIntervalMs();
    if (now - (this._lastTick || 0) < minInterval) {
      this._scheduleNextTick(Math.max(16, minInterval - (now - (this._lastTick || 0))));
      return;
    }
    this._lastTick = now;

    this._syncTimeReadout();
    this._updatePlayButtonState();
    this._drawLiveVisualizer();

    // True stereo L/R RMS + ballistic peak hold meters
    const lvls = mediaPlayer.getStereoLevels();
    const pctL = Math.min(100, Math.round(lvls.left * 100));
    const pctR = Math.min(100, Math.round(lvls.right * 100));
    const pkL = Math.min(100, lvls.peakL * 100);
    const pkR = Math.min(100, lvls.peakR * 100);

    if (pkL >= this._meterPeakL) {
      this._meterPeakL = pkL;
      this._meterHoldL = 22;
    } else if (this._meterHoldL > 0) {
      this._meterHoldL -= 1;
    } else {
      this._meterPeakL = Math.max(pctL, this._meterPeakL - 1.8);
    }

    if (pkR >= this._meterPeakR) {
      this._meterPeakR = pkR;
      this._meterHoldR = 22;
    } else if (this._meterHoldR > 0) {
      this._meterHoldR -= 1;
    } else {
      this._meterPeakR = Math.max(pctR, this._meterPeakR - 1.8);
    }

    if (this.meterL) {
      const wL = `${pctL}%`;
      if (this.meterL.style.width !== wL) this.meterL.style.width = wL;
    }
    if (this.meterR) {
      const wR = `${pctR}%`;
      if (this.meterR.style.width !== wR) this.meterR.style.width = wR;
    }
    if (this.meterPeakL) {
      this.meterPeakL.style.left = `${Math.min(99, Math.round(this._meterPeakL))}%`;
    }
    if (this.meterPeakR) {
      this.meterPeakR.style.left = `${Math.min(99, Math.round(this._meterPeakR))}%`;
    }

    this._scheduleNextTick(minInterval > 20 ? minInterval : 0);
  }

  _esc(s) {
    const d = document.createElement("div");
    d.textContent = s;
    return d.innerHTML;
  }
}

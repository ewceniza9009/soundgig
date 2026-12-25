/**
 * MidiKey Elite - Groove Station & SFX Performance Soundboard UI
 * Provides full controls for:
 * 1. Synchronized Backing Groove & Sample Music Player (5 Genres, BPM tempo, volume, live 16-step LED visualizer)
 * 2. Instant Soundboard for Nature Sounds, Human Vox, Weird Sci-Fi FX, DJ Drops, and TR-808/World Percussions.
 */

import {
  SampleGroovePlayer,
  GROOVE_TRACKS,
} from "../audio/sample-groove-player.js";
import { SfxSoundGenerator } from "../audio/sfx-sound-generator.js";
import { multiLayerEngine } from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { MULTISAMPLE_BANKS } from "../audio/multisample-manifest.js";
import { escapeHtml, escapeAttr } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";

export const SFX_CATEGORIES = [
  { id: "sax", icon: "wind", label: "GENUINE SAX" },
  { id: "crowd", icon: "users", label: "CONCERT CROWD" },
  { id: "vox", icon: "mic", label: "HUMAN VOX" },
  { id: "nature", icon: "leaf", label: "NATURE SOUNDS" },
  { id: "percussion", icon: "drum", label: "PERCUSSIONS" },
  { id: "drums", icon: "disc", label: "DRUM KITS" },
  { id: "dj", icon: "headphones", label: "DJ & CINEMATIC" },
  { id: "weird", icon: "radio", label: "WEIRD SCI-FI" },
];

export const DRUM_KITS = [
  { id: "rx7_drums", label: "Yamaha RX7" },
  { id: "mth_std1", label: "Standard 1" },
  { id: "mth_std2", label: "Standard 2" },
  { id: "mth_room88", label: "Room Kit 88" },
  { id: "mth_room55", label: "Room Kit 55" },
  { id: "mth_power", label: "Power Rock" },
  { id: "mth_electronic", label: "Electronic" },
  { id: "mth_tr909", label: "TR-909" },
  { id: "mth_dance", label: "Dance" },
  { id: "mth_jazz", label: "Jazz" },
  { id: "mth_brush", label: "Brush" },
  { id: "mth_orchestra", label: "Orchestra" },
  { id: "mth_kicksnare", label: "Kick & Snare" },
  { id: "mth_chaos", label: "FX / Chaos" },
  { id: "mth_cm64", label: "Roland CM-64" },
  { id: "dsp", label: "Studio Acoustic" },
];

// Dedicated studio acoustic single-hit banks for "STUDIO" (dsp) kit and broken/missing MTH drum keys
const STUDIO_DRUM_MAP = {
  36: { inst: "sf_drum_kick_r", note: 60 },
  37: { inst: "rx7_drums", note: 37 },
  38: { inst: "sf_drum_snare_r", note: 60 },
  39: { inst: "percussion_clap", note: 60 },
  42: { inst: "sf_drum_hhclosed_r", note: 60 },
  44: { inst: "rx7_drums", note: 44 },
  46: { inst: "sf_drum_hhopen_r", note: 60 },
  45: { inst: "rx7_drums", note: 45 },
  47: { inst: "rx7_drums", note: 47 },
  48: { inst: "rx7_drums", note: 48 },
  50: { inst: "rx7_drums", note: 50 },
  49: { inst: "sf_drum_crash_r", note: 60 },
  51: { inst: "sf_drum_ride_r", note: 60 },
  56: { inst: "percussion_cowbell", note: 60 },
};

// Keys in bank_mth_* kits that are 18–28ms truncated glitches or absent from reduced kits
const MTH_BROKEN_KEYS = new Set([44, 45]);
const MTH_TR909_BROKEN_KEYS = new Set([44, 45, 47, 48, 50, 56]);
const MTH_REDUCED_MISSING_KEYS = new Set([42, 44, 45, 46, 47, 49, 50, 51]);

// Long ambient/riser SFX (> 3.5s) where a second tap should toggle stop instead of stacking
const LONG_TOGGLE_SFX_MS = {
  thunder_storm: 30000,
  sf_thunder_storm: 30000,
  sf_lightning_bolt: 6000,
  lightning_bolt: 6000,
  dj_siren_r: 8000,
  fx_ghost_r: 8000,
  fx_mystic_r: 8000,
  fx_static_r: 6000,
  animal_fx_riser_1: 15000,
  animal_fx_downlifter_1: 8400,
  animal_fx_impact_1: 7300,
};

// Ergonomic 4x4 MPC / Push Finger-Drumming Layout (Main Beat on Bottom Row, Toms Mid, Cymbals Top)
const GM_DRUM_PADS = [
  // Row 1 (Top — Cymbals & Accents)
  { key: 49, name: "Crash 1", short: "CRASH", group: "cymbal", icon: "zap", tag: "CYMBAL" },
  { key: 51, name: "Ride", short: "RIDE", group: "cymbal", icon: "disc", tag: "BOW" },
  { key: 53, name: "Ride Bell", short: "BELL", group: "cymbal", icon: "bell", tag: "PING" },
  { key: 55, name: "Splash", short: "SPLASH", group: "cymbal", icon: "spark", tag: "ACCENT" },
  // Row 2 (Toms — Natural Left-to-Right Fill)
  { key: 50, name: "High Tom", short: "HI TOM", group: "tom", icon: "drum", tag: "TOM 1" },
  { key: 48, name: "Hi-Mid Tom", short: "MID HI", group: "tom", icon: "drum", tag: "TOM 2" },
  { key: 47, name: "Mid Tom", short: "MID TOM", group: "tom", icon: "drum", tag: "TOM 3" },
  { key: 45, name: "Floor Tom", short: "FLR TOM", group: "tom", icon: "drum", tag: "FLOOR" },
  // Row 3 (Secondary Snare & Percussion)
  { key: 37, name: "Rim Shot", short: "RIM", group: "snare", icon: "disc", tag: "SIDE STICK" },
  { key: 39, name: "Hand Clap", short: "CLAP", group: "snare", icon: "spark", tag: "CLAP" },
  { key: 54, name: "Tambourine", short: "TAMB", group: "perc", icon: "spark", tag: "PERC" },
  { key: 56, name: "Cowbell", short: "COWBELL", group: "perc", icon: "bell", tag: "PERC" },
  // Row 4 (Bottom — Main Beat Closest to Hands on Table)
  { key: 36, name: "Kick", short: "KICK", group: "kick", icon: "drum", tag: "BASS" },
  { key: 38, name: "Snare", short: "SNARE", group: "snare", icon: "zap", tag: "BACKBEAT" },
  { key: 42, name: "Closed Hat", short: "CL HAT", group: "hat", icon: "disc", tag: "TIGHT" },
  { key: 46, name: "Open Hat", short: "OP HAT", group: "hat", icon: "spark", tag: "OPEN" },
];

const PERC_FAMILIES = {
  latin: [
    { inst: "percussion_conga", key: 60, name: "Conga Open" },
    { inst: "rx7_drums", key: 64, name: "Conga Low" },
    { inst: "percussion_bongo", key: 60, name: "Bongo Hi" },
    { inst: "rx7_drums", key: 61, name: "Bongo Low" },
    { inst: "percussion_timbales", key: 60, name: "Timbale Hi" },
    { inst: "rx7_drums", key: 66, name: "Timbale Low" },
    { inst: "rx7_drums", key: 67, name: "Agogo Hi" },
    { inst: "rx7_drums", key: 68, name: "Agogo Low" },
    { inst: "percussion_cowbell", key: 60, name: "Cowbell" },
    { inst: "rx7_drums", key: 69, name: "Cabasa" },
    { inst: "percussion_tambourine", key: 60, name: "Tambourine" },
    { inst: "percussion_shaker", key: 60, name: "Shaker" },
    { inst: "rx7_drums", key: 75, name: "Claves" },
    { inst: "rx7_drums", key: 58, name: "Vibraslap" },
  ],
  world: [
    { inst: "percussion_whistle", key: 60, name: "Whistle Short" },
    { inst: "rx7_drums", key: 72, name: "Whistle Long" },
    { inst: "rx7_drums", key: 73, name: "Guiro Short" },
    { inst: "rx7_drums", key: 74, name: "Guiro Long" },
    { inst: "mth_std1", key: 78, name: "Cuica Mute" },
    { inst: "rx7_drums", key: 79, name: "Cuica Open" },
    { inst: "rx7_drums", key: 84, name: "Bell Tree" },
    { inst: "mth_std1", key: 86, name: "Surdo Mute" },
    { inst: "mth_std1", key: 87, name: "Surdo Open" },
    { inst: "percussion_triangle", key: 60, name: "Triangle" },
  ],
  orchestra: [
    { inst: "rx7_timpani", key: 63, name: "Timpani" },
    { inst: "mth_orchestra", key: 48, name: "Timpani SC-88" },
    { inst: "mth_orchestra", key: 55, name: "Orchestral Crash" },
    { inst: "mth_orchestra", key: 39, name: "Orchestral Castanets" },
  ],
  synth: [
    { id: "percussion_taiko", name: "Taiko Thunder Drum" },
    { id: "percussion_synthdrum", name: "Analog Synth Drum" },
    { id: "tr808_kick", name: "808 Sub Kick" },
    { id: "tr808_snare", name: "808 Snare Drum" },
    { id: "tr808_hat_c", name: "808 Closed Hat" },
    { id: "tr808_hat_o", name: "808 Open Hat" },
    { id: "percussion_conga_hi", name: "High Conga Slap" },
    { id: "percussion_shaker", name: "Latin Shaker" },
  ],
};

function safeGetStorage(key, fallback = null) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch (e) {
    return fallback;
  }
}

function safeSetStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {}
}

export class GroovePlayerUI {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.groovePlayer = new SampleGroovePlayer();
    this.sfxGen = null;

    let savedCat = "sax";
    const storedCat = safeGetStorage("midikey_groove_sfx_cat");
    if (storedCat && SFX_CATEGORIES.some((c) => c.id === storedCat)) {
      savedCat = storedCat;
    }
    this.activeSfxCategory = savedCat;
    this.sfxTabsExpanded = false;
    this.loopsCollapsed = safeGetStorage("soundgig_grooves_loops_collapsed") === "1";
    this.mobilePane = "pads";

    this.activeDrumKit = safeGetStorage("midikey_groove_drumkit", "rx7_drums");
    this.activePercFamily = safeGetStorage(
      "midikey_groove_perc_family",
      "latin",
    );
    this._activeTimeouts = new Set();
    this._eventsBound = false;
    this._lastPadTime = 0;
    this._lastPadId = "";

    try {
      multiLayerEngine.pcmEngine
        ?.preloadInstrument?.(this.activeDrumKit)
        ?.catch?.(() => {});
    } catch (e) {}

    this.initSfx();
    this.render();
    this.setupGrooveCallbacks();

    if (typeof window !== "undefined") {
      window.addEventListener("soundgig:panic", () => {
        this.stopAll();
      });
      this._onResizeSfxTabs = () => this._syncSfxTabToggleVisibility();
      window.addEventListener("resize", this._onResizeSfxTabs);
    }
  }

  _scheduleSfxNote(fn, delay) {
    if (!this._activeTimeouts) this._activeTimeouts = new Set();
    const id = setTimeout(() => {
      this._activeTimeouts.delete(id);
      fn();
    }, delay);
    this._activeTimeouts.add(id);
    return id;
  }

  _clearActiveTimeouts() {
    if (this._activeTimeouts) {
      for (const id of this._activeTimeouts) {
        clearTimeout(id);
      }
      this._activeTimeouts.clear();
    }
  }

  stopAll() {
    this.cancelLongSfx();
    if (this.groovePlayer && this.groovePlayer.isPlaying) {
      this.groovePlayer.stop();
      this.updatePlayState();
    }
  }

  initSfx() {
    try {
      audioCore.init();
      audioCore.ensureRunning();
      if (audioCore.ctx) {
        this.sfxGen = new SfxSoundGenerator(
          audioCore.ctx,
          audioCore.masterGain || audioCore.ctx.destination,
        );
      }
    } catch (e) {
      console.warn("GroovePlayerUI sfxGen init:", e);
    }
  }

  setupGrooveCallbacks() {
    this.groovePlayer.onStepChange = (step) => {
      const step16 = step % 16;
      const leds = this.container?.querySelectorAll(".groove-step-led");
      if (leds) {
        leds.forEach((led, idx) => {
          led.classList.toggle("active", idx === step16);
        });
      }
    };

    this.groovePlayer.onStateChange = () => {
      this.updatePlayState();
    };
  }

  updatePlayState() {
    if (!this.container) return;
    const playBtn = this.container.querySelector("#btn-groove-play-toggle");
    if (playBtn) {
      if (this.groovePlayer.isPlaying) {
        playBtn.innerHTML = "⏹ STOP GROOVE";
        playBtn.classList.add("playing");
      } else {
        playBtn.innerHTML = "▶ START GROOVE";
        playBtn.classList.remove("playing");
      }
    }

    const cards = this.container.querySelectorAll(".groove-track-card");
    cards.forEach((card, idx) => {
      const isActive = idx === this.groovePlayer.activeTrackIndex;
      card.classList.toggle("active", isActive);
      const btn = card.querySelector(".track-card-select-btn");
      if (btn) {
        btn.innerHTML =
          isActive && this.groovePlayer.isPlaying
            ? "⏹ PLAYING"
            : "▶ LOAD & PLAY";
      }
    });

    const bpmDisplay = this.container.querySelector("#groove-bpm-display");
    if (bpmDisplay) {
      bpmDisplay.innerText = `${this.groovePlayer.bpm} BPM`;
    }
  }

  render() {
    if (!this.container) return;

    this.container.innerHTML = `
      <div class="groove-station-console" data-mobile-pane="${this.mobilePane}">
        <!-- Header Banner -->
        <div class="groove-station-header">
          <div class="groove-header-left">
            <span class="groove-header-badge">LIVE PERFORMANCE ENGINE</span>
            <h2 class="groove-station-title">SAMPLE GROOVES & SFX SOUNDBOARD</h2>
          </div>
          <div class="groove-header-right">
            <div class="groove-mobile-pane-toggle" role="tablist" aria-label="Grooves View">
              <button class="groove-pane-btn ${this.mobilePane === "loops" ? "active" : ""}" data-groove-pane="loops" role="tab" aria-selected="${this.mobilePane === "loops"}">LOOPS</button>
              <button class="groove-pane-btn ${this.mobilePane === "pads" ? "active" : ""}" data-groove-pane="pads" role="tab" aria-selected="${this.mobilePane === "pads"}">PADS</button>
            </div>
            <!-- Global Groove Transport Controls -->
            <button class="groove-transport-btn ${this.groovePlayer.isPlaying ? "playing" : ""}" id="btn-groove-play-toggle">
              ${this.groovePlayer.isPlaying ? "⏹ STOP GROOVE" : "▶ START GROOVE"}
            </button>
            <div class="groove-tempo-capsule">
              <button class="bpm-step-btn" id="btn-groove-bpm-down">-</button>
              <span class="groove-bpm-text" id="groove-bpm-display">${this.groovePlayer.bpm} BPM</span>
              <button class="bpm-step-btn" id="btn-groove-bpm-up">+</button>
            </div>
            <div class="groove-vol-capsule">
              <span class="groove-vol-icon" aria-hidden="true">${sgIcon("volume", 13)}</span>
              <input type="range" class="groove-vol-slider" id="groove-vol-slider" min="0" max="100" value="${Math.round(this.groovePlayer.volume * 100)}" />
              <span class="groove-vol-text" id="groove-vol-display">${Math.round(this.groovePlayer.volume * 100)}%</span>
            </div>
          </div>
        </div>

        <!-- 16-Step Synchronized Beat Sequencer Visualizer -->
        <div class="groove-step-tracker">
          <span class="step-tracker-label">4-BAR LOOP SYNC:</span>
          <div class="groove-step-leds-bar">
            ${Array.from({ length: 16 })
              .map(
                (_, i) => `
              <div class="groove-step-led ${i % 4 === 0 ? "downbeat" : ""}" data-step="${i}">
                <span class="step-num">${i + 1}</span>
              </div>
            `,
              )
              .join("")}
          </div>
        </div>

        <!-- Main Body: Two Columns (Left: Collapsible Backing Grooves / Sample Music, Right: SFX Soundboard) -->
        <div class="groove-station-body ${this.loopsCollapsed ? "loops-collapsed" : ""}" id="groove-station-body">
          <!-- Left Column: Collapsible Backing Grooves / Samples List -->
          <div class="groove-tracks-panel ${this.loopsCollapsed ? "is-collapsed" : ""}" id="groove-tracks-panel">
            <button type="button" class="groove-loops-rail-btn" id="btn-groove-loops-expand" aria-label="Show Samples & Backing Groove Loops" title="Expand Samples & Backing Groove Loops">
              ${sgIcon("music", 13)}
              <span class="groove-rail-label">SAMPLES</span>
              ${sgIcon("chevronRight", 12)}
            </button>
            <div class="groove-tracks-inner">
              <div class="panel-subhead">
                <span>${sgIcon("music", 12)} SYNCHRONIZED BACKING GROOVE LOOPS</span>
                <span class="panel-hint">Select a track to play backing music while you perform</span>
                <button type="button" class="groove-loops-collapse-btn" id="btn-groove-loops-collapse" aria-expanded="${this.loopsCollapsed ? "false" : "true"}" aria-label="Collapse Samples List" title="Collapse Samples list to give pads full width">
                  ${sgIcon("chevronLeft", 11)} <span>HIDE</span>
                </button>
              </div>
              <div class="groove-tracks-grid">
                ${GROOVE_TRACKS.map(
                  (track, idx) => `
                  <div class="groove-track-card ${idx === this.groovePlayer.activeTrackIndex ? "active" : ""}" data-track-index="${idx}" style="--track-accent: ${track.color}">
                    <div class="track-card-top">
                      <span class="track-genre-pill">${track.genre}</span>
                      <span class="track-bpm-pill">${track.bpm} BPM</span>
                    </div>
                    <div class="track-card-title">${track.name}</div>
                    <div class="track-card-desc">${track.description}</div>
                    <button class="track-card-select-btn" data-track-index="${idx}">
                      ${idx === this.groovePlayer.activeTrackIndex && this.groovePlayer.isPlaying ? "⏹ PLAYING" : "▶ LOAD & PLAY"}
                    </button>
                  </div>
                `,
                ).join("")}
              </div>
            </div>
          </div>

          <!-- Right Column: SFX & Soundboard Studio -->
          <div class="sfx-soundboard-panel">
            <div class="panel-subhead">
              <span>${sgIcon("zap", 12)} LIVE SOUND EFFECTS & VOX PADS</span>
              <span class="panel-hint">Instant low-latency trigger pads</span>
              <button class="sfx-cancel-btn" id="btn-sfx-cancel" title="Stop all running sound effects & long samples">⏹ CANCEL FX</button>
            </div>

            <!-- SFX Category Tabs Bar with More/Less Toggle -->
            <div class="sfx-cat-tabs-row">
              <div class="sfx-cat-tabs ${this.sfxTabsExpanded ? "expanded" : ""}" id="sfx-cat-tabs-cont">
                ${SFX_CATEGORIES.map(
                  (cat) => `
                  <button class="sfx-cat-btn ${this.activeSfxCategory === cat.id ? "active" : ""}" data-sfx-cat="${cat.id}">
                    ${sgIcon(cat.icon, 12)} ${cat.label}
                  </button>
                `,
                ).join("")}
              </div>
              <button class="sfx-tab-toggle-btn ${this.sfxTabsExpanded ? "active" : ""}" id="btn-sfx-tab-toggle" aria-expanded="${this.sfxTabsExpanded ? "true" : "false"}" title="Toggle full category list">
                ${this.sfxTabsExpanded ? "▴ LESS" : "▾ MORE"}
              </button>
            </div>

            <!-- Drum Kit Pill Row (shown only for drums category) -->
            ${
              this.activeSfxCategory === "drums"
                ? `
              <div class="drumkit-pill-row">
                ${DRUM_KITS.map(
                  (kit) => `
                  <button class="drumkit-pill-btn ${this.activeDrumKit === kit.id ? "active" : ""}" data-drum-kit="${escapeAttr(kit.id)}">
                    ${escapeHtml(kit.label)}
                  </button>
                `,
                ).join("")}
              </div>
            `
                : ""
            }

            <!-- Percussion Family Pill Row (shown only for percussion category) -->
            ${
              this.activeSfxCategory === "percussion"
                ? `
              <div class="drumkit-pill-row">
                <button class="perc-pill-btn ${this.activePercFamily === "latin" ? "active" : ""}" data-perc-family="latin">LATIN</button>
                <button class="perc-pill-btn ${this.activePercFamily === "world" ? "active" : ""}" data-perc-family="world">WORLD</button>
                <button class="perc-pill-btn ${this.activePercFamily === "orchestra" ? "active" : ""}" data-perc-family="orchestra">ORCHESTRA</button>
                <button class="perc-pill-btn ${this.activePercFamily === "synth" ? "active" : ""}" data-perc-family="synth">808 / SYNTH</button>
              </div>
            `
                : ""
            }

            <!-- SFX Trigger Pads Grid -->
            <div class="sfx-pads-container ${this.activeSfxCategory === "drums" ? "drum-mpc-grid" : ""}" id="sfx-pads-container">
              ${this.renderSfxPads()}
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
    this.updatePlayState();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => this._syncSfxTabToggleVisibility());
    } else {
      this._syncSfxTabToggleVisibility();
    }
  }

  _syncSfxTabToggleVisibility() {
    const tabsCont = this.container?.querySelector("#sfx-cat-tabs-cont");
    const toggleBtn = this.container?.querySelector("#btn-sfx-tab-toggle");
    if (!tabsCont || !toggleBtn) return;
    const isAndroidNative =
      typeof document !== "undefined" &&
      Boolean(document.documentElement?.classList?.contains("sg-android-native"));
    const isFinePointerHover =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(hover: hover) and (pointer: fine)").matches
        : true;
    if (isAndroidNative || !isFinePointerHover) {
      this.sfxTabsExpanded = false;
      tabsCont.classList.remove("expanded");
      toggleBtn.hidden = true;
      return;
    }
    if (this.sfxTabsExpanded) {
      toggleBtn.hidden = false;
      return;
    }
    // Wait until the Grooves tab is visible & laid out before hiding
    if (tabsCont.clientWidth === 0) return;
    const hasOverflow = tabsCont.scrollWidth > tabsCont.clientWidth + 2;
    toggleBtn.hidden = !hasOverflow;
  }

  renderSfxPads() {
    const percussionFamily = this.activePercFamily || "latin";
    const isDrumsCategory = this.activeSfxCategory === "drums";
    const isPercussionCategory = this.activeSfxCategory === "percussion";

    // Drum kit pads (GM map) - Chord-Pad-inspired tactile MPC hardware pad grid
    const activeKitLabel =
      DRUM_KITS.find((k) => k.id === this.activeDrumKit)?.label ||
      this.activeDrumKit;
    const drumPads = GM_DRUM_PADS.map((pad, idx) => {
      const sfxId = `dkit_${this.activeDrumKit}_${pad.key}`;
      const padNum = String(idx + 1).padStart(2, "0");
      return `
    <div class="sfx-pad-card groove-mpc-pad drum-mpc-pad drum-group-${escapeAttr(pad.group)}" data-sfx-id="${escapeAttr(sfxId)}" role="button" tabindex="0" aria-label="${escapeAttr(pad.name)} (${escapeAttr(activeKitLabel)})">
      <div class="groove-pad-top">
        <span class="groove-pad-num">${padNum}</span>
        <span class="drum-pad-tag">${escapeHtml(pad.tag)}</span>
        <span class="groove-pad-light" aria-hidden="true"></span>
      </div>
      <div class="drum-pad-center">
        <span class="drum-pad-icon" aria-hidden="true">${sgIcon(pad.icon, 15)}</span>
        <div class="drum-pad-title">${escapeHtml(pad.name)}</div>
      </div>
      <div class="drum-pad-foot">${escapeHtml(activeKitLabel)} &bull; M${escapeHtml(pad.key)}</div>
    </div>
`;
    }).join("");

    // Percussion family pads - Chord-Pad-inspired tactile MPC pads
    const percFamilyPads = (
      PERC_FAMILIES[percussionFamily] || PERC_FAMILIES.latin
    )
      .map((pad, idx) => {
        const padNum = String(idx + 1).padStart(2, "0");
        if (pad.id) {
          return `
    <div class="sfx-pad-card groove-mpc-pad sfx-cat-percussion" data-sfx-id="${escapeAttr(pad.id)}" role="button" tabindex="0" aria-label="${escapeAttr(pad.name)}">
      <div class="groove-pad-top">
        <span class="groove-pad-num">${padNum}</span>
        <span class="groove-pad-badge">808 / SYNTH</span>
        <span class="groove-pad-light" aria-hidden="true"></span>
      </div>
      <div class="groove-pad-main">
        <span class="sfx-pad-icon" aria-hidden="true">${sgIcon("drum", 15)}</span>
        <div class="sfx-pad-name">${escapeHtml(pad.name)}</div>
      </div>
      <div class="sfx-pad-desc">Electronic &amp; 808 percussion</div>
    </div>`;
        }
        const inst = pad.inst || this.activeDrumKit;
        const kitSamples = MULTISAMPLE_BANKS[inst]?.samples || [];
        const hasSample = kitSamples.some((s) => s.m === pad.key);
        const percId = `perc_${inst}_${pad.key}`;
        return `
    <div class="sfx-pad-card groove-mpc-pad sfx-cat-percussion" data-sfx-id="${escapeAttr(percId)}" role="button" tabindex="0" aria-label="${escapeAttr(pad.name)}">
      <div class="groove-pad-top">
        <span class="groove-pad-num">${padNum}</span>
        <span class="groove-pad-badge">${escapeHtml(percussionFamily.toUpperCase())}</span>
        <span class="groove-pad-light" aria-hidden="true"></span>
      </div>
      <div class="groove-pad-main">
        <span class="sfx-pad-icon" aria-hidden="true">${sgIcon("drum", 15)}</span>
        <div class="sfx-pad-name">${escapeHtml(pad.name)}</div>
      </div>
      <div class="sfx-pad-desc">${hasSample ? "Percussion sample" : "Acoustic GM percussion"}</div>
    </div>
`;
      })
      .join("");

    if (isDrumsCategory) {
      return drumPads;
    }
    if (isPercussionCategory) {
      return percFamilyPads;
    }

    const sfxMap = {
      sax: [
        {
          id: "sax_genuine_solo",
          icon: "🎷",
          name: "Solo Alto Sax",
          desc: "Genuine expressive solo with natural reed breath & delayed vibrato",
        },
        {
          id: "sax_sensual",
          icon: "💋",
          name: "Sensual 80s Sax",
          desc: "80s Careless Whisper style breathy tenor sax with warm plate reverb",
        },
        {
          id: "sax_blues_growl",
          icon: "🔥",
          name: "Dirty Blues Growl",
          desc: "Authentic throat flutter growl with raspy overtones",
        },
        {
          id: "sax_funk_stab",
          icon: "💥",
          name: "Funk Section Stab",
          desc: "Explosive tight brass & horn section stab for grooves",
        },
        {
          id: "sax_fall",
          icon: "📉",
          name: "Big Band Sax Fall",
          desc: "Classic expressive pitch fall and slide off note",
        },
        {
          id: "sax_scoop",
          icon: "📈",
          name: "Sax Pitch Scoop",
          desc: "Deep expressive pitch scoop into warm acoustic reed sustain",
        },
      ],
      crowd: [
        {
          id: "applause_clapping",
          icon: "👏",
          name: "Concert Clapping",
          desc: "Real rhythmic concert audience applause",
        },
        {
          id: "applause_roar",
          icon: "🏟️",
          name: "Stadium Crowd Roar",
          desc: "Massive roaring arena ovation",
        },
        {
          id: "applause_cheers",
          icon: "🎉",
          name: "Cheering & Whistles",
          desc: "Excited concert fan cheers & whistles",
        },
        {
          id: "applause_ovation",
          icon: "🌟",
          name: "Encore Ovation",
          desc: "Full standing ovation & celebration",
        },
      ],
      vox: [
        {
          id: "m1_ooh_ahh",
          icon: "🎶",
          name: "Korg M1 Ooh-Ahh",
          desc: "Doctor Mix authentic dual-formant choir",
        },
        {
          id: "choir_aahs",
          icon: "⛪",
          name: "Cathedral Choir Aahs",
          desc: "Multi-sampled angelic sacred choir",
        },
        {
          id: "voice_oohs",
          icon: "✨",
          name: "Angelic Voice Oohs",
          desc: "Warm recorded human 'Ooh' voices",
        },
        {
          id: "vox_breath",
          icon: "💨",
          name: "Human Breath",
          desc: "Real recorded breath & atmospheric air",
        },
        {
          id: "vox_hey",
          icon: "🔥",
          name: "Hype Vocal 'Hey!'",
          desc: "Real recorded group vocal shout",
        },
        {
          id: "vox_yeah",
          icon: "🎤",
          name: "Vocal 'Yeah!'",
          desc: "Real recorded passionate shout",
        },
        {
          id: "vox_sigh",
          icon: "😮‍💨",
          name: "Real Human Sigh",
          desc: "Genuine field-recorded woman sigh",
        },
        {
          id: "vox_beatbox_kick",
          icon: "🥊",
          name: "Beatbox Kick",
          desc: "Vocal throat sub kick",
        },
        {
          id: "vox_beatbox_snare",
          icon: "💥",
          name: "Beatbox Snare",
          desc: "Vocal crack snare 'kchhh'",
        },
        {
          id: "vox_beatbox_hat",
          icon: "🎩",
          name: "Beatbox Hat",
          desc: "Vocal crisp hat 'ts-ts'",
        },
      ],
      nature: [
        {
          id: "nature_ocean",
          icon: "🌊",
          name: "Ocean Waves",
          desc: "Real multi-sampled tidal surf swell",
        },
        {
          id: "nature_birds",
          icon: "🐦",
          name: "Forest Birdsong",
          desc: "Real field recording of wild birds",
        },
        {
          id: "nature_thunder",
          icon: "⛈️",
          name: "Thunder Clap & Lightning",
          desc: "REAL field-recorded thunder clap with lightning crack",
        },
        {
          id: "nature_thunderstorm",
          icon: "🌩️",
          name: "Full Thunderstorm",
          desc: "REAL full rainstorm with rolling thunder",
        },
        {
          id: "nature_rain",
          icon: "🌧️",
          name: "Rainstorm",
          desc: "Continuous soothing natural rainfall",
        },
        {
          id: "nature_wind",
          icon: "💨",
          name: "Wind Gusts",
          desc: "Atmospheric resonant breeze",
        },
      ],
      percussion: [
        {
          id: "percussion_taiko",
          icon: "🪘",
          name: "Taiko Thunder Drum",
          desc: "Real Japanese heavy acoustic drum",
        },
        {
          id: "percussion_synthdrum",
          icon: "⚡",
          name: "Analog Synth Drum",
          desc: "Real 80s punchy synth percussion",
        },
        {
          id: "tr808_kick",
          icon: "🥁",
          name: "808 Sub Kick",
          desc: "Deep punchy analog sub kick",
        },
        {
          id: "tr808_snare",
          icon: "🎯",
          name: "808 Snare Drum",
          desc: "Crisp white-noise tone snap",
        },
        {
          id: "tr808_hat_c",
          icon: "🥢",
          name: "808 Closed Hat",
          desc: "Tight metallic 16th hat",
        },
        {
          id: "tr808_hat_o",
          icon: "🔔",
          name: "808 Open Hat",
          desc: "Sizzling high-frequency ring",
        },
        {
          id: "percussion_conga_hi",
          icon: "🪘",
          name: "High Conga Slap",
          desc: "Afro-Cuban slap tone",
        },
        {
          id: "percussion_shaker",
          icon: "🪇",
          name: "Latin Shaker",
          desc: "Dynamic forward & back shake",
        },
      ],
      drums: [
        {
          id: "drum_kick",
          icon: "🥁",
          name: "Acoustic Kick",
          desc: "Studio maple kick with beater snap & sub thump",
        },
        {
          id: "drum_snare",
          icon: "🥁",
          name: "Acoustic Snare",
          desc: "14in brass/wood snare with snappy wire crack",
        },
        {
          id: "drum_hhclosed",
          icon: "🥢",
          name: "Closed Hi-Hat",
          desc: "Instant metallic 0.00ms closed-hat tick (Zero Latency)",
        },
        {
          id: "drum_hhopen",
          icon: "🔔",
          name: "Open Hi-Hat",
          desc: "Sizzling bronze open-hat wash with instant choke",
        },
        {
          id: "drum_tom_hi",
          icon: "🪘",
          name: "Rack Tom",
          desc: "Tuned high rack tom with warm acoustic resonance",
        },
        {
          id: "drum_tom_low",
          icon: "🪘",
          name: "Floor Tom",
          desc: "Deep thunderous 16in floor tom punch",
        },
        {
          id: "drum_crash",
          icon: "💥",
          name: "Crash Cymbal",
          desc: "18in explosive bronze crash splash with long shimmer",
        },
        {
          id: "drum_ride",
          icon: "✨",
          name: "Ride Cymbal & Bell",
          desc: "Crisp stick tip ping with resonant bell ping",
        },
        {
          id: "drum_cowbell",
          icon: "🔔",
          name: "Latin Cowbell",
          desc: "Authentic Latin/Rock acoustic cowbell strike",
        },
        {
          id: "drum_chimes",
          icon: "🎐",
          name: "Studio Wind Chimes",
          desc: "12-note cascading metallic bar chimes glissando",
        },
        {
          id: "drum_conga_hi",
          icon: "🪘",
          name: "High Conga Slap",
          desc: "Crisp Afro-Cuban high palm slap",
        },
        {
          id: "drum_conga_low",
          icon: "🪘",
          name: "Low Conga Open",
          desc: "Deep resonant open conga drum tone",
        },
        {
          id: "drum_synth_analog",
          icon: "⚡",
          name: "Analog Synth Drum",
          desc: "Classic 80s Simmons SDSV space drum pitch sweep",
        },
        {
          id: "drum_tambourine",
          icon: "🪇",
          name: "Tambourine",
          desc: "Acoustic jingle tambourine slap",
        },
      ],
      dj: [
        {
          id: "fx_subboom",
          icon: "💣",
          name: "Cinematic Sub-Boom",
          desc: "Real sub-bass explosive impact",
        },
        {
          id: "fx_scratch",
          icon: "💿",
          name: "Vinyl Scratch",
          desc: "Hip-hop turntable needle scrub",
        },
        {
          id: "fx_tapestop",
          icon: "🛑",
          name: "Tape Stop",
          desc: "Analog motor speed-down",
        },
        {
          id: "fx_airhorn",
          icon: "🎺",
          name: "Reggae Airhorn",
          desc: "Stadium dancehall blast",
        },
        {
          id: "fx_siren",
          icon: "🚨",
          name: "Police Siren",
          desc: "REAL police siren wail",
        },
        {
          id: "fx_whistle",
          icon: "🥅",
          name: "Referee Whistle",
          desc: "REAL sharp referee whistle blast",
        },
        {
          id: "fx_cheer",
          icon: "📣",
          name: "Crowd Cheer",
          desc: "REAL excited audience cheer",
        },
        {
          id: "fx_boom",
          icon: "💥",
          name: "Explosion Boom",
          desc: "REAL heavy explosion impact",
        },
        {
          id: "fx_partyhorn",
          icon: "🎉",
          name: "Party Horn",
          desc: "REAL blower party horn",
        },
        {
          id: "fx_scratchreal",
          icon: "💿",
          name: "Real Vinyl Scratch",
          desc: "REAL turntable needle scrub",
        },
        {
          id: "fx_edm_riser",
          icon: "🚀",
          name: "EDM Festival Riser",
          desc: "Studio 15s tension build sweep for live drops",
        },
        {
          id: "fx_downlifter",
          icon: "☄️",
          name: "Cinematic Downlifter",
          desc: "Massive studio impact & sub-sweeping drop tail",
        },
      ],
      weird: [
        {
          id: "fx_laser",
          icon: "⚡",
          name: "Laser Beam Zap",
          desc: "Resonant sci-fi pitch drop",
        },
        {
          id: "fx_alien",
          icon: "👽",
          name: "Alien Drone",
          desc: "Metallic modulation hyperspace",
        },
        {
          id: "fx_bionic",
          icon: "🤖",
          name: "Bionic Glitch",
          desc: "High-speed frequency cascade",
        },
        {
          id: "fx_heartbeat",
          icon: "🫀",
          name: "Human Heartbeat",
          desc: "REAL deep heartbeat pound",
        },
        {
          id: "fx_sonar",
          icon: "📡",
          name: "Submarine Sonar",
          desc: "REAL sonar ping",
        },
        {
          id: "fx_ufo",
          icon: "🛸",
          name: "UFO Whoosh",
          desc: "REAL UFO flyby whoosh",
        },
        {
          id: "fx_static",
          icon: "📻",
          name: "Radio Static",
          desc: "REAL crackling radio static",
        },
        {
          id: "fx_ghost",
          icon: "👻",
          name: "Ghostly Whisper",
          desc: "REAL eerie ghost whispering",
        },
        {
          id: "fx_robot",
          icon: "🤖",
          name: "Cyber Robot Voice",
          desc: "REAL robotic voice FX",
        },
        {
          id: "fx_zombie",
          icon: "🧟",
          name: "Zombie Moan",
          desc: "REAL groaning zombie moan",
        },
        {
          id: "fx_mystic",
          icon: "🔮",
          name: "Mystical Whisper",
          desc: "REAL mysterious chanting whisper",
        },
        {
          id: "fx_laserreal",
          icon: "✨",
          name: "Retro Laser Shot",
          desc: "REAL 80s arcade laser zap",
        },
      ],
    };

    const pads = sfxMap[this.activeSfxCategory] || [];
    const catMeta = SFX_CATEGORIES.find((c) => c.id === this.activeSfxCategory);
    const catIcon = catMeta?.icon || "spark";
    const catTag = (catMeta?.label || this.activeSfxCategory || "SFX").split(" ")[0];
    return pads
      .map((pad, idx) => {
        const cleanName = String(pad.name || "").replace(
          /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]\uFE0F?\s*/gu,
          "",
        );
        const padNum = String(idx + 1).padStart(2, "0");
        return `
      <div class="sfx-pad-card groove-mpc-pad sfx-cat-${escapeAttr(this.activeSfxCategory)}" data-sfx-id="${escapeAttr(pad.id)}" role="button" tabindex="0" aria-label="${escapeAttr(cleanName)}">
        <div class="groove-pad-top">
          <span class="groove-pad-num">${padNum}</span>
          <span class="groove-pad-badge">${escapeHtml(catTag)}</span>
          <span class="groove-pad-light" aria-hidden="true"></span>
        </div>
        <div class="groove-pad-main">
          <span class="sfx-pad-icon" aria-hidden="true">${sgIcon(catIcon, 15)}</span>
          <div class="sfx-pad-name">${escapeHtml(cleanName)}</div>
        </div>
        <div class="sfx-pad-desc">${escapeHtml(pad.desc)}</div>
      </div>
    `;
      })
      .join("");
  }

  bindEvents() {
    if (!this.container || this._eventsBound) return;
    this._eventsBound = true;

    // 1. Delegated click listener on this.container
    this.container.addEventListener("click", (e) => {
      // Collapsible Samples / Backing Groove Loops toggle
      const collapseBtn = e.target.closest("#btn-groove-loops-collapse");
      const expandBtn = e.target.closest("#btn-groove-loops-expand");
      if (collapseBtn || expandBtn) {
        this.loopsCollapsed = Boolean(collapseBtn);
        safeSetStorage("soundgig_grooves_loops_collapsed", this.loopsCollapsed ? "1" : "0");
        const bodyEl = this.container.querySelector("#groove-station-body");
        const panelEl = this.container.querySelector("#groove-tracks-panel");
        if (bodyEl) bodyEl.classList.toggle("loops-collapsed", this.loopsCollapsed);
        if (panelEl) panelEl.classList.toggle("is-collapsed", this.loopsCollapsed);
        const cBtn = this.container.querySelector("#btn-groove-loops-collapse");
        if (cBtn) cBtn.setAttribute("aria-expanded", String(!this.loopsCollapsed));
        return;
      }

      // Phone-landscape LOOPS | PADS pane switcher
      const paneBtn = e.target.closest(".groove-pane-btn");
      if (paneBtn) {
        const nextPane = paneBtn.getAttribute("data-groove-pane");
        if (nextPane === "loops" || nextPane === "pads") {
          this.mobilePane = nextPane;
          const consoleEl = this.container.querySelector(".groove-station-console");
          if (consoleEl) {
            consoleEl.setAttribute("data-mobile-pane", nextPane);
          }
          this.container.querySelectorAll(".groove-pane-btn").forEach((btn) => {
            const isActive = btn.getAttribute("data-groove-pane") === nextPane;
            btn.classList.toggle("active", isActive);
            btn.setAttribute("aria-selected", String(isActive));
          });
        }
        return;
      }

      // Play / Stop master toggle
      const playToggleBtn = e.target.closest("#btn-groove-play-toggle");
      if (playToggleBtn) {
        audioCore.ensureRunning();
        if (this.groovePlayer.isPlaying) {
          this.groovePlayer.stop();
        } else {
          this.groovePlayer.start();
        }
        this.updatePlayState();
        return;
      }

      // Track selection cards (handles clicking anywhere on card or the button inside it)
      const trackCard = e.target.closest(".groove-track-card");
      if (trackCard) {
        const idx = parseInt(trackCard.getAttribute("data-track-index"), 10);
        if (!isNaN(idx)) {
          audioCore.ensureRunning();
          if (
            this.groovePlayer.activeTrackIndex === idx &&
            this.groovePlayer.isPlaying
          ) {
            this.groovePlayer.stop();
          } else {
            this.groovePlayer.selectTrack(idx);
            this.groovePlayer.start();
          }
          this.updatePlayState();
        }
        return;
      }

      // BPM buttons
      const bpmDown = e.target.closest("#btn-groove-bpm-down");
      if (bpmDown) {
        this.groovePlayer.setBpm(this.groovePlayer.bpm - 2);
        this.updatePlayState();
        return;
      }
      const bpmUp = e.target.closest("#btn-groove-bpm-up");
      if (bpmUp) {
        this.groovePlayer.setBpm(this.groovePlayer.bpm + 2);
        this.updatePlayState();
        return;
      }

      // SFX Category Tabs toggle (More / Less)
      const toggleBtn = e.target.closest("#btn-sfx-tab-toggle");
      if (toggleBtn) {
        this.sfxTabsExpanded = !this.sfxTabsExpanded;
        const tabsCont = this.container.querySelector("#sfx-cat-tabs-cont");
        if (tabsCont) {
          tabsCont.classList.toggle("expanded", this.sfxTabsExpanded);
        }
        toggleBtn.innerHTML = this.sfxTabsExpanded ? "▴ LESS" : "▾ MORE";
        toggleBtn.classList.toggle("active", this.sfxTabsExpanded);
        toggleBtn.setAttribute("aria-expanded", String(this.sfxTabsExpanded));
        this._syncSfxTabToggleVisibility();
        return;
      }

      // SFX Category switchers
      const catBtn = e.target.closest(".sfx-cat-btn");
      if (catBtn) {
        const cat = catBtn.getAttribute("data-sfx-cat");
        if (cat && cat !== this.activeSfxCategory) {
          this.activeSfxCategory = cat;
          safeSetStorage("midikey_groove_sfx_cat", cat);
          this.render();
        }
        return;
      }

      // Drum kit pill buttons
      const kitBtn = e.target.closest(".drumkit-pill-btn");
      if (kitBtn) {
        const newKit = kitBtn.getAttribute("data-drum-kit");
        if (newKit && newKit !== this.activeDrumKit) {
          this.activeDrumKit = newKit;
          safeSetStorage("midikey_groove_drumkit", newKit);
          try {
            multiLayerEngine.pcmEngine
              ?.preloadInstrument?.(newKit)
              ?.catch?.(() => {});
          } catch (e) {}
          this.render();
        }
        return;
      }

      // Percussion family pill buttons
      const percBtn = e.target.closest(".perc-pill-btn");
      if (percBtn) {
        const newFam = percBtn.getAttribute("data-perc-family");
        if (newFam && newFam !== this.activePercFamily) {
          this.activePercFamily = newFam;
          safeSetStorage("midikey_groove_perc_family", newFam);
          this.render();
        }
        return;
      }

      // Cancel / stop all running sound effects & long samples
      const cancelBtn = e.target.closest("#btn-sfx-cancel");
      if (cancelBtn) {
        audioCore.ensureRunning();
        this.cancelLongSfx();
        cancelBtn.classList.add("active");
        setTimeout(() => cancelBtn.classList.remove("active"), 200);
        return;
      }

      // SFX Pad Cards (click fallback if pointerdown was not used)
      const pad = e.target.closest(".sfx-pad-card");
      if (pad) {
        const sfxId = pad.getAttribute("data-sfx-id");
        if (sfxId) {
          const now = performance.now();
          if (now - this._lastPadTime < 350 && this._lastPadId === sfxId) {
            return;
          }
          this._lastPadTime = now;
          this._lastPadId = sfxId;
          this._triggerPadCard(pad, sfxId);
        }
        return;
      }
    });

    // 2. Delegated pointerdown listener for 0ms low-latency touch response
    this.container.addEventListener("pointerdown", (e) => {
      const cancelBtn = e.target.closest("#btn-sfx-cancel");
      if (cancelBtn) {
        e.preventDefault();
        audioCore.ensureRunning();
        this.cancelLongSfx();
        cancelBtn.classList.add("active");
        setTimeout(() => cancelBtn.classList.remove("active"), 200);
        return;
      }

      const pad = e.target.closest(".sfx-pad-card");
      if (pad) {
        const sfxId = pad.getAttribute("data-sfx-id");
        if (sfxId) {
          e.preventDefault();
          this._lastPadTime = performance.now();
          this._lastPadId = sfxId;
          this._triggerPadCard(pad, sfxId);
        }
      }
    });

    // 3. Delegated input listener for Volume slider
    this.container.addEventListener("input", (e) => {
      if (e.target.id === "groove-vol-slider") {
        const v = parseInt(e.target.value, 10) / 100;
        this.groovePlayer.setVolume(v);
        const volText = this.container.querySelector("#groove-vol-display");
        if (volText) volText.innerText = `${Math.round(v * 100)}%`;
      }
    });

    // 4. Horizontal wheel scroll when tabs row is collapsed
    this.container.addEventListener(
      "wheel",
      (e) => {
        const tabsCont = e.target.closest("#sfx-cat-tabs-cont");
        if (
          tabsCont &&
          !this.sfxTabsExpanded &&
          Math.abs(e.deltaY) > Math.abs(e.deltaX)
        ) {
          e.preventDefault();
          tabsCont.scrollLeft += e.deltaY;
        }
      },
      { passive: false },
    );
  }

  _triggerPadCard(pad, sfxId) {
    audioCore.ensureRunning();
    if (!this.sfxGen) this.initSfx();

    pad.classList.add("firing");
    setTimeout(() => pad.classList.remove("firing"), 250);

    this.triggerSfx(sfxId);
  }

  _isNative() {
    return (
      typeof window !== "undefined" &&
      Boolean(window.__SOUNDGIG_NATIVE__ && window.rustBridge?.enabled)
    );
  }

  _playNativeOrDsp(instId, midi, vel, gain, dspFallback) {
    if (this._isNative()) {
      window.rustBridge.playBankNote(instId, midi, vel, gain);
      return;
    }
    if (typeof dspFallback === "function") {
      dspFallback();
    }
  }

  toggleRealSample(instId, midi, vel, gain) {
    if (this._isNative()) {
      const longMs = LONG_TOGGLE_SFX_MS[instId] || 0;
      if (longMs > 0) {
        if (!this._nativeSfxActive) this._nativeSfxActive = new Map();
        if (this._nativeSfxActive.has(instId)) {
          clearTimeout(this._nativeSfxActive.get(instId));
          this._nativeSfxActive.delete(instId);
          window.rustBridge.stopOneShots();
          return;
        }
        window.rustBridge.playBankNote(instId, midi, vel, gain);
        const t = setTimeout(() => {
          this._nativeSfxActive?.delete(instId);
        }, longMs);
        this._nativeSfxActive.set(instId, t);
        return;
      }
      // Short punchy one-shots always re-trigger immediately on every tap
      window.rustBridge.playBankNote(instId, midi, vel, gain);
      return;
    }
    const pcm = multiLayerEngine.pcmEngine;
    if (!pcm) return;
    if (pcm.hasActiveSfxSample(instId)) {
      pcm.stopSfxSamples(instId);
      return;
    }
    pcm.playNote(instId, midi, vel, gain);
  }

  cancelLongSfx() {
    this._clearActiveTimeouts();
    if (this._nativeSfxActive) {
      for (const t of this._nativeSfxActive.values()) clearTimeout(t);
      this._nativeSfxActive.clear();
    }
    try {
      window.rustBridge?.stopOneShots?.();
    } catch (e) {}
    try {
      multiLayerEngine.pcmEngine?.stopSfxSamples?.();
    } catch (e) {}
    try {
      multiLayerEngine.pcmEngine?.allNotesOff?.(true);
    } catch (e) {}
    if (this.sfxGen) {
      try {
        this.sfxGen.stopAll();
      } catch (e) {}
    }
    if (this.container) {
      this.container
        .querySelectorAll(".sfx-pad-card.playing")
        .forEach((el) => el.classList.remove("playing"));
    }
  }

  bindSfxPads() {
    // Handled via delegated container listeners
  }

  triggerSfx(sfxId) {
    audioCore.ensureRunning();
    if (!this._isNative()) {
      if (!this.sfxGen) this.initSfx();
      if (!this.sfxGen) return;
    }

    // Handle drum kit pads: dkit_${kitId}_${key}
    if (sfxId.startsWith("dkit_")) {
      const lastUnderscore = sfxId.lastIndexOf("_");
      const kitId = sfxId.substring(5, lastUnderscore);
      const note = parseInt(sfxId.substring(lastUnderscore + 1), 10);

      // In native Rust mode, route "dsp" (STUDIO) and any truncated/missing MTH drum keys
      // to verified full-length studio drum samples so EVERY kit & pad hits loud and clean.
      if (this._isNative()) {
        const useStudioFallback =
          kitId === "dsp" ||
          (kitId === "mth_tr909" && MTH_TR909_BROKEN_KEYS.has(note)) ||
          ((kitId === "mth_kicksnare" || kitId === "mth_orchestra") &&
            MTH_REDUCED_MISSING_KEYS.has(note)) ||
          (kitId.startsWith("mth_") && MTH_BROKEN_KEYS.has(note));

        if (useStudioFallback) {
          const hit = STUDIO_DRUM_MAP[note] || { inst: "rx7_drums", note };
          window.rustBridge.playBankNote(hit.inst, hit.note, 120, 1.3);
        } else {
          window.rustBridge.playBankNote(kitId, note, 120, 1.3);
        }
        return;
      }

      const pcm = multiLayerEngine.pcmEngine;
      let played = false;
      if (pcm && kitId !== "dsp") {
        try {
          const v = pcm.playNote(kitId, note, 118, 1.25);
          if (v) played = true;
        } catch (e) {}
      }
      if (!played && this.sfxGen) {
        // Zero-latency acoustic DSP fallback so drums never fail to trigger
        if (typeof this.sfxGen.triggerRealDrumKit === "function") {
          this.sfxGen.triggerRealDrumKit(note, 118, 1.25);
        } else if (typeof this.sfxGen.trigger === "function") {
          this.sfxGen.trigger("real_drum_kit", note, 118, 1.25);
        }
      }
      return;
    }

    // Handle percussion family pads: perc_${inst}_${key}
    if (sfxId.startsWith("perc_")) {
      const lastUnderscore = sfxId.lastIndexOf("_");
      const inst = sfxId.substring(5, lastUnderscore);
      const note = parseInt(sfxId.substring(lastUnderscore + 1), 10);
      if (this._isNative()) {
        window.rustBridge.playBankNote(inst, note, 120, 1.3);
        return;
      }
      const pcm = multiLayerEngine.pcmEngine;
      let played = false;
      if (pcm) {
        try {
          const v = pcm.playNote(inst, note, 118, 1.25);
          if (v) played = true;
        } catch (e) {}
      }
      if (!played && this.sfxGen) {
        // Zero-latency acoustic DSP fallback
        if (typeof this.sfxGen.triggerRealDrumKit === "function") {
          this.sfxGen.triggerRealDrumKit(note, 118, 1.25);
        } else if (typeof this.sfxGen.trigger === "function") {
          this.sfxGen.trigger("real_drum_kit", note, 118, 1.25);
        }
      }
      return;
    }

    switch (sfxId) {
      // 1. Concert & Crowd (REAL recorded stadium applause & concert crowd)
      case "applause_clapping":
        multiLayerEngine.pcmEngine?.playNote("applause", 60, 115, 1.25);
        break;
      case "applause_roar":
        multiLayerEngine.pcmEngine?.playNote("applause", 48, 125, 1.35);
        break;
      case "applause_cheers":
        multiLayerEngine.pcmEngine?.playNote("dj_cheer_r", 60, 122, 1.35);
        multiLayerEngine.pcmEngine?.playNote("applause", 66, 105, 0.9);
        break;
      case "applause_ovation":
        multiLayerEngine.pcmEngine?.playNote("applause", 62, 125, 1.35);
        multiLayerEngine.pcmEngine?.playNote("dj_cheer_r", 62, 118, 1.2);
        break;

      // 2. Human Vox & Choir (REAL multi-sampled human choirs & vocal air)
      case "m1_ooh_ahh":
        multiLayerEngine.pcmEngine?.playNote("korg_choir_aahs", 60, 115, 1.25);
        multiLayerEngine.pcmEngine?.playNote("voice_oohs", 60, 100, 0.9);
        break;
      case "choir_aahs":
        multiLayerEngine.pcmEngine?.playNote("choir_aahs", 60, 115, 1.25);
        break;
      case "voice_oohs":
        multiLayerEngine.pcmEngine?.playNote("sc55_angelic_choir", 64, 115, 1.25);
        break;
      case "vox_breath":
        multiLayerEngine.pcmEngine?.playNote("breath_noise", 60, 112, 1.25);
        break;
      case "vox_hey":
        this.toggleRealSample("vox_hey_r", 60, 120, 1.35);
        break;
      case "vox_yeah":
        this.toggleRealSample("vox_yeah_r", 60, 120, 1.35);
        break;
      case "vox_sigh":
        this.toggleRealSample("vox_sigh_r", 60, 115, 1.35);
        break;
      case "vox_beatbox_kick":
        this._playNativeOrDsp("bank_mth_electronic", 36, 124, 1.4, () =>
          this.sfxGen.triggerBeatbox("kick", 110, 1.0),
        );
        break;
      case "vox_beatbox_snare":
        if (this._isNative()) {
          window.rustBridge.playBankNote("percussion_clap", 60, 122, 1.35);
          window.rustBridge.playBankNote("breath_noise", 64, 95, 0.75);
        } else {
          this.sfxGen.triggerBeatbox("snare", 100, 1.0);
        }
        break;
      case "vox_beatbox_hat":
        if (this._isNative()) {
          window.rustBridge.playBankNote("sf_drum_hhclosed_r", 64, 118, 1.3);
        } else {
          this.sfxGen.triggerBeatbox("hat", 90, 1.0);
        }
        break;

      // 3. Real Nature Field Recordings
      case "nature_ocean":
        multiLayerEngine.pcmEngine?.playNote("seashore", 60, 118, 1.35);
        break;
      case "nature_birds":
        multiLayerEngine.pcmEngine?.playNote("bird_tweet", 60, 115, 1.25);
        multiLayerEngine.pcmEngine?.playNote("bird_tweet", 67, 100, 1.0);
        break;
      case "nature_thunder":
        // Use loud real sf_lightning_bolt (peak 0.90) + animal_fx_impact_1 instead of quiet -35dB thunder_clap
        this.toggleRealSample("sf_lightning_bolt", 60, 126, 1.5);
        if (this._isNative()) {
          window.rustBridge.playBankNote("animal_fx_impact_1", 55, 120, 1.2);
        }
        break;
      case "nature_thunderstorm":
        this.toggleRealSample("thunder_storm", 60, 122, 1.55);
        break;
      case "nature_rain":
        if (this._isNative()) {
          this.toggleRealSample("thunder_storm", 67, 105, 1.35);
        } else {
          this.sfxGen.triggerRain(4.5, 95, 1.0);
        }
        break;
      case "nature_wind":
        if (this._isNative()) {
          window.rustBridge.playBankNote("seashore", 52, 110, 1.3);
          window.rustBridge.playBankNote("breath_noise", 54, 105, 1.05);
        } else {
          this.sfxGen.triggerWind(4.5, 90, 1.0);
        }
        break;

      // 4. Percussion families (LATIN/WORLD/ORCHESTRA/SYNTH)
      case "perc_latin":
        multiLayerEngine.pcmEngine?.playNote("percussion_conga", 60, 125, 1.35);
        multiLayerEngine.pcmEngine?.playNote("percussion_cowbell", 60, 120, 1.2);
        break;
      case "perc_world":
        multiLayerEngine.pcmEngine?.playNote("percussion_whistle", 60, 115, 1.25);
        break;
      case "perc_orchestra":
        multiLayerEngine.pcmEngine?.playNote("orchestra_timpani", 63, 125, 1.35);
        break;
      case "perc_synth":
        this._playNativeOrDsp("bank_mth_electronic", 36, 124, 1.4, () =>
          this.sfxGen.trigger808Kick(120, 1.25),
        );
        break;

      // 4a. Electronic & 808 Percussion Pads (Synth Family)
      case "percussion_taiko":
        this._playNativeOrDsp("taiko_drum", 60, 125, 1.4, () =>
          multiLayerEngine.pcmEngine?.playNote("taiko_drum", 60, 125, 1.3) ||
            this.sfxGen.triggerAcousticTom("low", 120, 1.25),
        );
        break;
      case "percussion_synthdrum":
        this._playNativeOrDsp("sf_synth_drum", 60, 122, 1.35, () =>
          this.sfxGen.triggerAnalogSynthDrum(118, 1.25),
        );
        break;
      case "tr808_kick":
        this._playNativeOrDsp("bank_mth_electronic", 36, 125, 1.45, () =>
          this.sfxGen.trigger808Kick(120, 1.25),
        );
        break;
      case "tr808_snare":
        this._playNativeOrDsp("bank_mth_electronic", 38, 122, 1.35, () =>
          this.sfxGen.trigger808Snare(118, 1.2),
        );
        break;
      case "tr808_hat_c":
        this._playNativeOrDsp("bank_mth_tr909", 42, 118, 1.3, () =>
          this.sfxGen.trigger808Hat(true, 110, 1.15),
        );
        break;
      case "tr808_hat_o":
        this._playNativeOrDsp("bank_mth_tr909", 46, 120, 1.35, () =>
          this.sfxGen.trigger808Hat(false, 115, 1.2),
        );
        break;
      case "percussion_conga_hi":
        this._playNativeOrDsp("percussion_conga", 62, 122, 1.35, () =>
          this.sfxGen.triggerConga(true, 118, 1.25),
        );
        break;
      case "percussion_shaker":
        this._playNativeOrDsp("percussion_shaker", 60, 120, 1.35, () =>
          this.sfxGen.triggerShaker(115, 1.2),
        );
        break;

      // 4b. REAL Acoustic Drum Kit, Chimes, Cowbell & Congas
      case "drum_kick":
        this._playNativeOrDsp("sf_drum_kick_r", 60, 122, 1.35, () =>
          this.sfxGen.triggerAcousticKick(118, 1.25),
        );
        break;
      case "drum_snare":
        this._playNativeOrDsp("sf_drum_snare_r", 60, 120, 1.35, () =>
          this.sfxGen.triggerAcousticSnare(112, 1.2),
        );
        break;
      case "drum_hhclosed":
        this._playNativeOrDsp("sf_drum_hhclosed_r", 60, 115, 1.25, () =>
          this.sfxGen.triggerAcousticHiHat(true, 108, 1.15),
        );
        break;
      case "drum_hhopen":
        this._playNativeOrDsp("sf_drum_hhopen_r", 60, 118, 1.3, () =>
          this.sfxGen.triggerAcousticHiHat(false, 112, 1.2),
        );
        break;
      case "drum_tom_hi":
        this._playNativeOrDsp("rx7_drums", 50, 118, 1.3, () =>
          this.sfxGen.triggerAcousticTom("high", 110, 1.2),
        );
        break;
      case "drum_tom_low":
        this._playNativeOrDsp("rx7_drums", 45, 120, 1.35, () =>
          this.sfxGen.triggerAcousticTom("low", 115, 1.25),
        );
        break;
      case "drum_crash":
        this._playNativeOrDsp("sf_drum_crash_r", 60, 120, 1.35, () =>
          this.sfxGen.triggerAcousticCrash(115, 1.25),
        );
        break;
      case "drum_ride":
        this._playNativeOrDsp("sf_drum_ride_r", 60, 115, 1.25, () =>
          this.sfxGen.triggerAcousticRide(108, 1.2),
        );
        break;
      case "drum_cowbell":
        this._playNativeOrDsp("percussion_cowbell", 60, 120, 1.3, () =>
          this.sfxGen.triggerCowbell(118, 1.25),
        );
        break;
      case "drum_chimes":
        this._playNativeOrDsp("rx7_drums", 84, 118, 1.35, () =>
          this.sfxGen.triggerWindChimes(110, 1.3),
        );
        break;
      case "drum_conga_hi":
        this._playNativeOrDsp("percussion_conga", 62, 120, 1.3, () =>
          this.sfxGen.triggerConga(true, 112, 1.2),
        );
        break;
      case "drum_conga_low":
        this._playNativeOrDsp("rx7_drums", 64, 122, 1.35, () =>
          this.sfxGen.triggerConga(false, 115, 1.25),
        );
        break;
      case "drum_synth_analog":
        this._playNativeOrDsp("sf_synth_drum", 60, 120, 1.35, () =>
          this.sfxGen.triggerAnalogSynthDrum(115, 1.25),
        );
        break;
      case "drum_tambourine":
        this._playNativeOrDsp("percussion_tambourine", 60, 118, 1.3, () =>
          this.sfxGen.triggerTambourine(108, 1.15),
        );
        break;

      // 5. DJ & Cinematic (Upgraded with massive studio impacts, risers, downlifters & real turntable FX)
      case "fx_subboom":
        if (this._isNative()) {
          this.toggleRealSample("animal_fx_impact_1", 60, 127, 1.5);
        } else {
          multiLayerEngine.pcmEngine?.playNote("gunshot", 48, 125, 1.4);
          this.sfxGen.triggerSubBoom(110, 1.0);
        }
        break;
      case "fx_scratch":
        this._playNativeOrDsp("dj_scratch_r", 64, 122, 1.35, () =>
          this.sfxGen.triggerVinylScratch(105, 1.0),
        );
        break;
      case "fx_tapestop":
        // Authentic studio tape-stop drop from sample_synthesizer_you (MIDI 55)
        this._playNativeOrDsp("sample_synthesizer_you", 55, 124, 1.4, () =>
          this.sfxGen.triggerTapeStop(100, 1.0),
        );
        break;
      case "fx_airhorn":
        if (this._isNative()) {
          window.rustBridge.playBankNote("dj_partyhorn_r", 55, 125, 1.4);
          window.rustBridge.playBankNote("juno_brass_stab", 60, 115, 1.05);
        } else {
          this.sfxGen.triggerReggaeAirhorn(100, 1.0);
        }
        break;
      case "fx_siren":
        this.toggleRealSample("dj_siren_r", 60, 122, 1.35);
        break;
      case "fx_whistle":
        this.toggleRealSample("dj_whistle_r", 60, 118, 1.3);
        break;
      case "fx_cheer":
        this.toggleRealSample("dj_cheer_r", 60, 125, 1.35);
        break;
      case "fx_boom":
        this.toggleRealSample("fx_boom_r", 54, 126, 1.5);
        break;
      case "fx_partyhorn":
        this.toggleRealSample("dj_partyhorn_r", 60, 122, 1.3);
        break;
      case "fx_scratchreal":
        this.toggleRealSample("dj_scratch_r", 60, 122, 1.35);
        break;
      case "fx_edm_riser":
        this.toggleRealSample("animal_fx_riser_1", 60, 125, 1.45);
        break;
      case "fx_downlifter":
        this.toggleRealSample("animal_fx_downlifter_1", 60, 125, 1.45);
        break;

      // 6. Weird Sci-Fi
      case "fx_laser":
        this._playNativeOrDsp("fx_laser_r", 67, 124, 1.35, () =>
          this.sfxGen.triggerLaserZap(100, 1.0),
        );
        break;
      case "fx_alien":
        if (this._isNative()) {
          window.rustBridge.playBankNote("fx_ufo_r", 52, 122, 1.35);
          window.rustBridge.playBankNote("sf_roland_space_voice", 48, 110, 1.05);
        } else {
          this.sfxGen.triggerAlienDrone(48, 95, 1.0);
        }
        break;
      case "fx_bionic":
        if (this._isNative()) {
          window.rustBridge.playBankNote("fx_robot_r", 65, 122, 1.35);
          window.rustBridge.playBankNote("fx_laser_r", 53, 110, 1.0);
        } else {
          this.sfxGen.triggerBionicGlitch(100, 1.0);
        }
        break;
      case "fx_heartbeat":
        if (this._isNative()) {
          // sf_fx_heartbeat_r is 32 Hz sub-bass (inaudible on mobile speakers);
          // play a realistic 2-beat "LUB-DUB" pitched into audible low-end + warm taiko body.
          const pulse = (offsetMs) => {
            setTimeout(() => {
              window.rustBridge.playBankNote("fx_heartbeat_r", 74, 127, 1.8);
              window.rustBridge.playBankNote("taiko_drum", 40, 108, 0.95);
            }, offsetMs);
            setTimeout(() => {
              window.rustBridge.playBankNote("fx_heartbeat_r", 71, 124, 1.55);
              window.rustBridge.playBankNote("taiko_drum", 38, 92, 0.78);
            }, offsetMs + 220);
          };
          pulse(0);
          pulse(880);
        } else {
          this.toggleRealSample("fx_heartbeat_r", 72, 124, 1.5);
        }
        break;
      case "fx_sonar":
        this.toggleRealSample("fx_sonar_r", 60, 120, 1.3);
        break;
      case "fx_ufo":
        this.toggleRealSample("fx_ufo_r", 60, 122, 1.35);
        break;
      case "fx_static":
        this.toggleRealSample("fx_static_r", 60, 118, 1.3);
        break;
      case "fx_ghost":
        this.toggleRealSample("fx_ghost_r", 60, 118, 1.3);
        break;
      case "fx_robot":
        this.toggleRealSample("fx_robot_r", 60, 122, 1.35);
        break;
      case "fx_zombie":
        this.toggleRealSample("fx_zombie_r", 60, 118, 1.3);
        break;
      case "fx_mystic":
        this.toggleRealSample("fx_mystic_r", 60, 120, 1.3);
        break;
      case "fx_laserreal":
        this.toggleRealSample("fx_laser_r", 60, 122, 1.35);
        break;

      // 7. Genuine Saxophone Effects (Authentic Studio Roland SC-55 / Korg X5D Acoustic Sax Banks)
      case "sax_genuine_solo":
      case "sax_solo": {
        const pcm = multiLayerEngine.pcmEngine;
        if (pcm) {
          const playPhraseNote = (inst, note, vel, gain, startMs, durMs) => {
            const fire = () => {
              pcm.playNote(inst, note, vel, gain);
              this._scheduleSfxNote(() => pcm.stopNote(inst, note), durMs);
            };
            if (startMs <= 0) fire();
            else this._scheduleSfxNote(fire, startMs);
          };
          playPhraseNote("breath_noise", 60, 80, 0.4, 0, 120);
          playPhraseNote("korg_alto_sax", 65, 112, 1.3, 0, 135);
          playPhraseNote("korg_alto_sax", 67, 116, 1.3, 140, 145);
          playPhraseNote("korg_alto_sax", 70, 120, 1.3, 290, 165);
          playPhraseNote("korg_alto_sax", 72, 126, 1.4, 460, 440);
        }
        break;
      }
      case "sax_sensual": {
        const pcm = multiLayerEngine.pcmEngine;
        if (pcm) {
          const playPhraseNote = (inst, note, vel, gain, startMs, durMs) => {
            const fire = () => {
              pcm.playNote(inst, note, vel, gain);
              this._scheduleSfxNote(() => pcm.stopNote(inst, note), durMs);
            };
            if (startMs <= 0) fire();
            else this._scheduleSfxNote(fire, startMs);
          };
          playPhraseNote("breath_noise", 60, 88, 0.45, 0, 130);
          playPhraseNote("sf_tenor_sax", 62, 108, 1.3, 0, 145);
          playPhraseNote("sf_tenor_sax", 65, 112, 1.3, 150, 145);
          playPhraseNote("sf_tenor_sax", 69, 118, 1.35, 300, 155);
          playPhraseNote("sf_tenor_sax", 67, 110, 1.25, 460, 165);
          playPhraseNote("sf_tenor_sax", 65, 118, 1.35, 630, 480);
        }
        break;
      }
      case "sax_blues_growl": {
        const pcm = multiLayerEngine.pcmEngine;
        if (pcm) {
          const playPhraseNote = (inst, note, vel, gain, startMs, durMs) => {
            const fire = () => {
              pcm.playNote(inst, note, vel, gain);
              this._scheduleSfxNote(() => pcm.stopNote(inst, note), durMs);
            };
            if (startMs <= 0) fire();
            else this._scheduleSfxNote(fire, startMs);
          };
          playPhraseNote("sf_tenor_sax", 58, 118, 1.3, 0, 115);
          playPhraseNote("sf_tenor_sax", 60, 120, 1.3, 120, 135);
          playPhraseNote("sf_tenor_sax", 63, 124, 1.3, 260, 155);
          playPhraseNote("sf_tenor_sax", 65, 126, 1.4, 420, 420);
        }
        break;
      }
      case "sax_funk_stab": {
        const pcm = multiLayerEngine.pcmEngine;
        if (pcm) {
          const stabNotes = [
            ["sf_alto_sax", 65, 125, 1.25],
            ["sf_alto_sax", 69, 125, 1.25],
            ["sf_alto_sax", 72, 127, 1.35],
            ["korg_brass_section", 53, 122, 0.95],
            ["korg_brass_section", 65, 122, 0.95],
          ];
          stabNotes.forEach(([inst, note, vel, gain]) => {
            pcm.playNote(inst, note, vel, gain);
            this._scheduleSfxNote(() => pcm.stopNote(inst, note), 260);
          });
        }
        break;
      }
      case "sax_fall": {
        const pcm = multiLayerEngine.pcmEngine;
        if (pcm) {
          const notes = [74, 72, 70, 67];
          notes.forEach((n, idx) => {
            this._scheduleSfxNote(() => {
              pcm.playNote("sf_alto_sax", n, 122 - idx * 8, 1.35);
              this._scheduleSfxNote(() => pcm.stopNote("sf_alto_sax", n), 130);
            }, idx * 85);
          });
        }
        break;
      }
      case "sax_scoop": {
        const pcm = multiLayerEngine.pcmEngine;
        if (pcm) {
          pcm.playNote("breath_noise", 60, 85, 0.45);
          this._scheduleSfxNote(() => pcm.stopNote("breath_noise", 60), 100);
          pcm.playNote("sf_alto_sax", 63, 112, 1.2);
          this._scheduleSfxNote(() => pcm.stopNote("sf_alto_sax", 63), 90);
          this._scheduleSfxNote(() => {
            pcm.playNote("sf_alto_sax", 65, 125, 1.4);
            this._scheduleSfxNote(() => pcm.stopNote("sf_alto_sax", 65), 520);
          }, 80);
        }
        break;
      }

      default:
        break;
    }
  }
}

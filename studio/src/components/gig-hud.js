/**
 * SoundGig Studio - Live Gig HUD & Stage Performance Dashboard
 * Floating lightweight latency analysis popover (anchored, non-blocking),
 * GIG mode, sound & layer selectors, Rig snapshots, WAV recorder, and workspace tabs.
 */

import { synthEngine } from "../audio/synth-engine.js";
import {
  multiLayerEngine,
  HD_SOUNDBANKS,
  COMBI_PRESETS,
  isPadSound,
} from "../audio/multi-layer-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { sampleCache } from "../audio/sample-cache.js";
import { licenseManager } from "../security/license-manager.js";
import { masterRecorder } from "../audio/master-recorder.js";
import { arpeggiator } from "../audio/arpeggiator.js";
import { registrationManager } from "./registration-manager.js";
import {
  getTritonProgramById,
  resolveTritonProgram,
} from "../triton/combi-timbres.js";
import { midiManager } from "../midi/midi-manager.js";
import { midiOutManager } from "../midi/midi-out.js";
import {
  APP_VERSION,
  BUILD_NUMBER,
  BUILD_DATE,
  getFullVersionString,
} from "../version.js";
import { getComponent } from "./component-registry.js";
import { escapeHtml, escapeAttr } from "../utils/escape-html.js";
import { latencyMeter, runLoopbackBench } from "../audio/latency-meter.js";
import { LoggerUI } from "./logger-ui.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { getDeviceConfig } from "../audio/device-capabilities.js";
import { nativeAudioCockpit } from "./native-audio-cockpit.js";
import {
  setTextIfChanged,
  toggleClassIfChanged,
  announceStatus,
} from "../utils/keyboard-note-helper.js";
import { sgIcon, setSvgIconIfChanged } from "../utils/icons.js";
import { ShortcutsModal } from "./shortcuts-modal.js";

export class GigHudUI {
  constructor(containerId, onOpenLicenseModal) {
    this.container = document.getElementById(containerId);
    this.onOpenLicenseModal = onOpenLicenseModal;
    this.bpm = 120;
    this.lastTapTimes = [];
    this._latencySmoothed = null;
    this.gigMode = localStorage.getItem("midikey_gig_mode") === "1";

    if (typeof window !== "undefined") {
      window.SOUNDGIG_VERSION = {
        version: APP_VERSION,
        build: BUILD_NUMBER,
        date: BUILD_DATE,
      };
      console.log(
        `%c[SoundGig Studio]%c ${getFullVersionString()}`,
        "color: #ff764d; font-weight: bold;",
        "color: #94a3b8;",
      );
    }
    this.sunlightMode = localStorage.getItem("soundgig_sunlight_mode") === "1";
    this._vuRunning = false;
    this.vuAnimationId = null;
    this._shellRendered = false;
    this._refs = {};
    this._lastState = {
      liveText: null,
      liveIcon: null,
      layerLabel: null,
      layerActive: null,
      layerPad: null,
      activeRigCode: null,
      activeRigName: null,
      memText: null,
      memState: null,
      latText: null,
      latWarm: null,
      latHot: null,
    };
    this._popoverState = null;
    this.shortcutsModal = new ShortcutsModal();

    const savedTools = localStorage.getItem("midikey_tools_expanded");
    if (savedTools !== null) {
      this.toolsExpanded = savedTools === "1";
    } else {
      this.toolsExpanded = window.innerWidth > 1024;
    }

    if (this.sunlightMode) {
      document.body.classList.add("stage-sunlight-mode");
    }

    this.render();
    this._cacheDomRefs();
    this.bindPillInteractions();
    this.bindRecorder();
    this.bindRegistration();
    this.syncToolsIndicator();

    // Bidirectional sync: keep HUD sound dropdown updated with whatever sound is loaded
    multiLayerEngine.addLayerChangeListener(() => {
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      this.updateMemoryLogger();
    });

    // Sound-loading feedback (P1): a newly selected preset whose instruments
    // are still decoding shows an instant "loading" readout on the live badge
    // instead of silent lag; the end callback re-syncs to the current state.
    multiLayerEngine.onSoundLoadingCallback = (loading, presetName) => {
      const liveText = this._refs.liveText || document.getElementById("hud-live-text");
      const liveIcon = this._refs.liveIcon || document.getElementById("hud-live-icon");
      if (!liveText) return;
      if (loading) {
        const nextText = `⏳ Loading ${presetName || "preset"}…`;
        setTextIfChanged(liveText, this._lastState, "liveText", nextText);
        setSvgIconIfChanged(liveIcon, this._lastState, "liveIcon", "loader", 13);
      } else {
        this.syncSoundDisplay();
        this.updateMemoryLogger();
      }
    };

    if (!this.gigMode) {
      this.startVuMonitor();
    }
    this.startMemoryLogger();
  }

  _cacheDomRefs() {
    if (!this.container) return;
    const byId = (id) =>
      this.container.querySelector(`#${id}`) || document.getElementById(id);
    this._refs = {
      liveText: byId("hud-live-text"),
      liveIcon: byId("hud-live-icon"),
      perfSelect: byId("hud-perf-select"),
      layerBtn: byId("btn-toggle-layer"),
      layerSelect: byId("hud-layer-select"),
      memPill: byId("hud-mem-logger"),
      latencyPill: byId("hud-latency-pill"),
      latencyVal: byId("hud-latency-val"),
      midiPill: byId("hud-midi-pill"),
      toolsBtn: byId("btn-hud-toggle-tools"),
      toolsDrawer: byId("hud-tools-drawer"),
      toolsIcon: this.container.querySelector(".tools-btn-icon"),
      activeRigChip: byId("hud-active-rig-chip"),
      clockBtn: byId("btn-midi-clock"),
      sunBtn: byId("hud-sunlight-btn"),
      themeIcon: byId("hud-theme-icon"),
      themeLabel: byId("hud-theme-label"),
      volSlider: byId("hud-master-vol"),
      volReadout: byId("hud-master-vol-val"),
      rigBankBtns: Array.from(this.container.querySelectorAll(".rig-bank-pill")),
      rigSlotBtns: Array.from(this.container.querySelectorAll(".rig-slot-pill")),
      rigSaveBtn: byId("hud-rig-save-btn"),
    };
  }

  refresh() {
    // PF-1: Render static HUD shell once; subsequent refreshes patch cached DOM nodes in place.
    if (this._shellRendered && this.container?.firstElementChild) {
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      this.updateMemoryLogger();
      return;
    }
    this.render();
    this._cacheDomRefs();
    this.bindPillInteractions();
    this.bindRecorder();
    this.bindRegistration();
    // Initial render created the DOM, so restart the VU loop to capture nodes.
    this.stopVuMonitor();
    if (!this.gigMode) {
      this.startVuMonitor();
    }
  }

  getPerformancePresetGroups() {
    return [
      {
        label: "SIGNATURE 4-TIMBRE COMBIS",
        items: [
          {
            id: "combi:neo_soul_chill",
            name: "Neo-Soul Chill (Studio Rhodes + Universe Pad + Nylon + Sub)",
            type: "combi",
            combiId: "neo_soul_chill",
          },
          {
            id: "combi:lofi_study_beats",
            name: "Lo-Fi Study Beats (Felt Upright Piano + Vibraphone + Upright Bass)",
            type: "combi",
            combiId: "lofi_study_beats",
          },
          {
            id: "combi:lofi_vinyl_ep",
            name: "Lo-Fi Vintage Tape Rhodes (Vintage EP + Kalimba + Wow & Flutter)",
            type: "combi",
            combiId: "lofi_vinyl_ep",
          },
          {
            id: "combi:bossa_nova_sunset",
            name: "Bossa Nova Sunset (Nylon Guitar + Grand + Vibraphone)",
            type: "combi",
            combiId: "bossa_nova_sunset",
          },
          {
            id: "combi:acid_jazz_groove",
            name: "Acid Jazz Groove (Rhodes + B3 Rotary + Slap Bass)",
            type: "combi",
            combiId: "acid_jazz_afterhours",
          },
          {
            id: "combi:blue_note_trio",
            name: "Blue Note Trio (Upright + Nylon + Upright Bass)",
            type: "combi",
            combiId: "bebop_quartet",
          },
          {
            id: "combi:reggae_bubble",
            name: "Kingston Bubble & Reggae Skank (B3 + Piano + Guitar)",
            type: "combi",
            combiId: "reggae_bubble",
          },
          {
            id: "combi:shimmer_worship_celestial",
            name: "Celestial Shimmer & Grand (Octave Reverb)",
            type: "combi",
            combiId: "shimmer_worship_celestial",
          },
          {
            id: "combi:talkbox_funk_master",
            name: "Roger Troutman Talkbox Lead (Zapp & Roger)",
            type: "combi",
            combiId: "talkbox_funk_master",
          },
          {
            id: "combi:ballad_master",
            name: "Concert Grand & Triton Strings",
            type: "combi",
            combiId: "ballad_master",
          },
          {
            id: "combi:tokyo_city_pop",
            name: "Tokyo City Pop (FM + Strat + Sax)",
            type: "combi",
            combiId: "tokyo_city_pop",
          },
          {
            id: "combi:chicago_blues_rock",
            name: "Chicago Blues (Strat + B3 + Bass)",
            type: "combi",
            combiId: "chicago_blues_rock",
          },
          {
            id: "combi:sunday_pipe_praise",
            name: "Sunday Pipe Praise (Organ + Choir)",
            type: "combi",
            combiId: "sunday_pipe_praise",
          },
          {
            id: "combi:gospel_praise",
            name: "Gospel Praise (Grand + B3 + Strings)",
            type: "combi",
            combiId: "gospel_praise",
          },
          {
            id: "combi:neo_classical_ambient",
            name: "Neo-Classical (Grand + Nylon + Strings)",
            type: "combi",
            combiId: "neo_classical_ambient",
          },
          {
            id: "combi:synthesizer_you",
            name: "Synthesizer You (Neo-Soul Rhodes Bed)",
            type: "combi",
            combiId: "synthesizer_you",
          },
          {
            id: "combi:animal_festival_stack",
            name: "Stadium EDM Anthems (Festival Pluck + Saw Lead + Sub)",
            type: "combi",
            combiId: "animal_festival_stack",
          },
          {
            id: "combi:bloom_future_bass_stack",
            name: "Modern Future Pop (Vocal Lead + Lush Saw + Warm Pad + Reese)",
            type: "combi",
            combiId: "bloom_future_bass_stack",
          },
        ],
      },
      {
        label: "STADIUM EDM & DANCE LEADS",
        items: [
          {
            id: "combi:animal_festival_stack",
            name: "Stadium Festival Anthem Stack",
            type: "combi",
            combiId: "animal_festival_stack",
          },
          {
            id: "inst:animal_drop_pluck_1",
            name: "Stadium Drop Pluck 1",
            type: "inst",
            instId: "animal_drop_pluck_1",
          },
          {
            id: "inst:animal_garrix_pluck",
            name: "Martin Garrix Festival Pluck",
            type: "inst",
            instId: "animal_garrix_pluck",
          },
          {
            id: "inst:animal_festival_lead_1",
            name: "Stadium Festival Lead 1",
            type: "inst",
            instId: "animal_festival_lead_1",
          },
          {
            id: "inst:animal_dutch_pluck",
            name: "Dutch Festival Drop Pluck",
            type: "inst",
            instId: "animal_dutch_pluck",
          },
          {
            id: "inst:animal_screamer_lead",
            name: "Screamer Synth Lead",
            type: "inst",
            instId: "animal_screamer_lead",
          },
          {
            id: "inst:animal_punch_bass_1",
            name: "Punchy Club Synth Bass",
            type: "inst",
            instId: "animal_punch_bass_1",
          },
          {
            id: "inst:animal_sub_drop_bass_1",
            name: "Deep Sub Drop Bass",
            type: "inst",
            instId: "animal_sub_drop_bass_1",
          },
          {
            id: "inst:animal_rave_stab",
            name: "Rave Drop Brass Stab",
            type: "inst",
            instId: "animal_rave_stab",
          },
        ],
      },
      {
        label: "MODERN FUTURE BASS & POP SYNTHS",
        items: [
          {
            id: "combi:bloom_future_bass_stack",
            name: "Modern Future Bass Anthem Stack",
            type: "combi",
            combiId: "bloom_future_bass_stack",
          },
          {
            id: "inst:bloom_closer_lead",
            name: "Future Pop Lead - Closer Style",
            type: "inst",
            instId: "bloom_closer_lead",
          },
          {
            id: "inst:bloom_roses_lead",
            name: "Future Pop Lead - Roses Style",
            type: "inst",
            instId: "bloom_roses_lead",
          },
          {
            id: "inst:bloom_inside_out_lead",
            name: "Wide Stereo Saw Lead",
            type: "inst",
            instId: "bloom_inside_out_lead",
          },
          {
            id: "inst:bloom_let_you_go_lead",
            name: "Glide Saw Lead",
            type: "inst",
            instId: "bloom_let_you_go_lead",
          },
          {
            id: "inst:bloom_wise_lead",
            name: "Analog Punch Lead",
            type: "inst",
            instId: "bloom_wise_lead",
          },
          {
            id: "inst:bloom_paris_pad",
            name: "Lush Ambient Pad - Paris",
            type: "inst",
            instId: "bloom_paris_pad",
          },
          {
            id: "inst:bloom_knowledge_pad",
            name: "Dream Atmosphere Pad",
            type: "inst",
            instId: "bloom_knowledge_pad",
          },
          {
            id: "inst:bloom_outside_in_pad",
            name: "Ambient Air Swell Pad",
            type: "inst",
            instId: "bloom_outside_in_pad",
          },
          {
            id: "inst:bloom_all_we_know_pluck",
            name: "Flume Style Wave Pluck",
            type: "inst",
            instId: "bloom_all_we_know_pluck",
          },
          {
            id: "inst:bloom_breakdown_bass",
            name: "Heavy Reese Breakdown Bass",
            type: "inst",
            instId: "bloom_breakdown_bass",
          },
          {
            id: "inst:bloom_crushed_sub",
            name: "Crushed Sub 808 Bass",
            type: "inst",
            instId: "bloom_crushed_sub",
          },
          {
            id: "inst:bloom_so_far_pad",
            name: "Warm Analog Pad - So Far",
            type: "inst",
            instId: "bloom_so_far_pad",
          },
        ],
      },
      {
        label: "KEYBOARD SPLIT PRESETS",
        items: [
          {
            id: "split:dub_roots",
            name: "Split: Roots Dub Sub / Bubble Organ (G3)",
            type: "split",
            splitPoint: 55,
            lower: {
              inst: "synth_bass_1",
              name: "Deep Dub Sub Bass",
              fx: "warm_eq",
              gain: 1.0,
              oct: -1,
            },
            upper: {
              inst: "drawbar_organ",
              name: "Bubble Organ & Chop",
              fx: "reggae_dub",
              gain: 1.0,
              oct: 0,
            },
          },
          {
            id: "split:moog_ep",
            name: "Split: Moog Bass / Suitcase EP (C4)",
            type: "split",
            splitPoint: 60,
            lower: {
              inst: "synth_bass_1",
              name: "Moog Punch Bass",
              fx: "punch_comp",
              gain: 1.0,
              oct: 0,
            },
            upper: {
              inst: "electric_piano_1",
              name: "Suitcase EP",
              fx: "autopan_wide",
              gain: 1.0,
              oct: 0,
            },
          },
          {
            id: "split:slap_brass",
            name: "Split: 90s Slap Bass / Fat Brass (A3)",
            type: "split",
            splitPoint: 57,
            lower: {
              inst: "m1_slap_bass",
              name: "Korg M1 Slap Bass",
              fx: "punch_comp",
              gain: 1.0,
              oct: 0,
            },
            upper: {
              inst: "brass_section",
              name: "Triton Fat Brass",
              fx: "tube_warm",
              gain: 1.0,
              oct: 0,
            },
          },
          {
            id: "split:upright_piano",
            name: "Split: Upright Bass / Concert Grand (C4)",
            type: "split",
            splitPoint: 60,
            lower: {
              inst: "acoustic_bass",
              name: "Upright Walking Bass",
              fx: "warm_eq",
              gain: 1.0,
              oct: 0,
            },
            upper: {
              inst: "acoustic_grand_piano",
              name: "Concert Grand",
              fx: "clean",
              gain: 1.0,
              oct: 0,
            },
          },
          {
            id: "split:synth_sync",
            name: "Split: Sub Bass / Brian's Sync Lead (C4)",
            type: "split",
            splitPoint: 60,
            lower: {
              inst: "synth_bass_1",
              name: "Analog Sub Bass",
              fx: "punch_comp",
              gain: 1.0,
              oct: 0,
            },
            upper: {
              inst: "va:A017",
              name: "Brian's Sync Lead",
              fx: "tube_warm",
              gain: 1.0,
              oct: 0,
            },
          },
        ],
      },
      {
        label: "REGGAE, DUB & STAGE SOUND EFFECTS",
        items: [
          {
            id: "inst:dub_siren",
            name: "Jamaican Dub Siren (Tape Echo Feedback)",
            type: "inst",
            instId: "dub_siren",
          },
          {
            id: "inst:spring_splash",
            name: "Vintage Spring Reverb Splash (Dub Crash)",
            type: "inst",
            instId: "spring_splash",
          },
          {
            id: "inst:laser_zap",
            name: "Sound System Laser Zap",
            type: "inst",
            instId: "laser_zap",
          },
          {
            id: "inst:dub_horn",
            name: "Dancehall Stage Airhorn Blast",
            type: "inst",
            instId: "dub_horn",
          },
          {
            id: "inst:sub_boom",
            name: "Heavy 808 Sub-Boom / Bass Drop",
            type: "inst",
            instId: "sub_boom",
          },
          {
            id: "inst:noise_riser",
            name: "White Noise Sweep & Transition Riser",
            type: "inst",
            instId: "noise_riser",
          },
        ],
      },
      {
        label: "STAGE SOLO RIGS & FAMOUS SOUNDS",
        items: [
          {
            id: "inst:violin",
            name: "Solo Violin (Expressive Acoustic)",
            type: "inst",
            instId: "violin",
          },
          {
            id: "inst:cello",
            name: "Warm Cello (Solo Acoustic)",
            type: "inst",
            instId: "cello",
          },
          {
            id: "inst:sax_genuine_solo",
            name: "Solo Alto Sax (Expressive Breath & Vibrato)",
            type: "inst",
            instId: "sax_genuine_solo",
          },
          {
            id: "inst:sax_sensual",
            name: "Sensual 80s Breathy Sax",
            type: "inst",
            instId: "sax_sensual",
          },
          {
            id: "inst:sax_blues_growl",
            name: "Dirty Blues Sax Growl",
            type: "inst",
            instId: "sax_blues_growl",
          },
          {
            id: "va:A045",
            name: "Roger Troutman Zapp Talkbox Lead (Solo)",
            type: "va",
            progId: "A045",
          },
          {
            id: "va:A017",
            name: "Brian's Sync Lead (Triton VA)",
            type: "va",
            progId: "A017",
          },
          {
            id: "va:A010",
            name: "Smooth Sine Lead (Triton VA)",
            type: "va",
            progId: "A010",
          },
          {
            id: "inst:abletunes_upright",
            name: "Abletunes Studio Upright Piano",
            type: "inst",
            instId: "abletunes_upright",
          },
          {
            id: "inst:abletunes_fm_piano",
            name: "Abletunes Studio FM DX7 Piano",
            type: "inst",
            instId: "abletunes_fm_piano",
          },
          {
            id: "inst:m1_organ_2",
            name: "Korg M1 House Organ 2",
            type: "inst",
            instId: "m1_organ_2",
          },
          {
            id: "inst:m1_universe",
            name: "Korg M1 Universe Celestial Pad",
            type: "inst",
            instId: "m1_universe",
          },
          {
            id: "inst:m1_ooh_ahh",
            name: "Korg M1 03 Ooh-Ahh Formant Choir",
            type: "inst",
            instId: "m1_ooh_ahh",
          },
          {
            id: "inst:church_organ",
            name: "Cathedral Pipe Organ",
            type: "inst",
            instId: "church_organ",
          },
        ],
      },
    ];
  }

  getActiveSoundId() {
    if (multiLayerEngine.isSplitMode) {
      return "split:custom";
    }
    if (
      multiLayerEngine.isTritonVaMode &&
      multiLayerEngine.activeTritonVaProg
    ) {
      return `va:${multiLayerEngine.activeTritonVaProg.id}`;
    }
    if (
      multiLayerEngine.isDualLayerActive &&
      multiLayerEngine.layers[1]?.enabled
    ) {
      const id0 =
        multiLayerEngine.activeSingleInst ||
        multiLayerEngine.layers[0]?.inst ||
        "acoustic_grand_piano";
      const id1 = multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
      return `dual:${id0}+${id1}`;
    }
    if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
      return `combi:${multiLayerEngine.activeCombi.id}`;
    }
    const id =
      multiLayerEngine.activeSingleInst ||
      synthEngine.activePatch?.id ||
      "acoustic_grand_piano";
    return `inst:${id}`;
  }

  getActiveSoundName() {
    if (multiLayerEngine.isSplitMode) {
      const lower = multiLayerEngine.splitZones?.lower?.name || "Bass";
      const upper = multiLayerEngine.splitZones?.upper?.name || "Upper";
      return `Split: ${lower} / ${upper}`;
    }
    if (
      multiLayerEngine.isTritonVaMode &&
      multiLayerEngine.activeTritonVaProg
    ) {
      return multiLayerEngine.activeTritonVaProg.name;
    }
    if (
      multiLayerEngine.isDualLayerActive &&
      multiLayerEngine.layers[1]?.enabled
    ) {
      const id0 =
        multiLayerEngine.activeSingleInst ||
        multiLayerEngine.layers[0]?.inst ||
        "acoustic_grand_piano";
      const id1 = multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
      const name0 =
        HD_SOUNDBANKS[id0]?.name || multiLayerEngine.layers[0]?.name || id0;
      const name1 =
        HD_SOUNDBANKS[id1]?.name || multiLayerEngine.layers[1]?.name || id1;
      return `${name0} + ${name1}`;
    }
    if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
      return multiLayerEngine.activeCombi.name;
    }
    const id =
      multiLayerEngine.activeSingleInst ||
      synthEngine.activePatch?.id ||
      "acoustic_grand_piano";
    return HD_SOUNDBANKS[id]?.name || id;
  }

  getSoundIcon() {
    if (multiLayerEngine.isSplitMode) return "split";
    if (
      multiLayerEngine.isDualLayerActive &&
      multiLayerEngine.layers[1]?.enabled
    ) {
      return "layers";
    }
    if (
      multiLayerEngine.activeTritonVaProg?.id === "A045" ||
      multiLayerEngine.activeCombi?.id === "talkbox_funk_master"
    )
      return "mic";
    if (multiLayerEngine.isTritonVaMode) return "synth";
    if (multiLayerEngine.isCombiMode) return "layers";
    const inst = (multiLayerEngine.activeSingleInst || "").toLowerCase();
    if (inst.includes("choir") || inst.includes("ooh_ahh")) return "mic";
    if (inst.includes("drum") || inst.includes("808")) return "drum";
    return "piano";
  }

  getLayerSoundbanks() {
    const LAYER_CATEGORY_ORDER = [
      "Strings",
      "Strings & Choir",
      "Synth Pad",
      "Bells & Pad",
      "Human Voices",
      "Organ",
      "Organ & Bass",
      "Organ & Pad",
      "Electric Piano",
      "Acoustic Piano",
      "Keyboard",
      "Guitar",
      "Bass & Sub",
      "Bells & Mallet",
      "Orchestral & Hit",
      "Brass",
      "Woodwind",
      "Synth",
      "Synth Lead",
      "VA Synth",
      "Nature Sounds",
      "Weird & Sci-Fi FX",
      "DJ & Cinematic FX",
      "Reggae & Dub SFX",
      "Percussion & Drums",
      "Synthesizer You (80s)",
      "EDM Melodic (Bloom)",
      "EDM Festival (Animal)",
      "EDM Festival FX",
    ];
    const rank = (cat) => {
      const i = LAYER_CATEGORY_ORDER.indexOf(cat);
      return i === -1 ? LAYER_CATEGORY_ORDER.length : i;
    };
    return Object.values(HD_SOUNDBANKS).sort(
      (a, b) => rank(a.category) - rank(b.category),
    );
  }

  isPadSound(instKey) {
    return isPadSound(instKey);
  }

  getLayerSoundbankGroups() {
    const warmPads = [
      { id: "roland_sc55_warm_pad", name: "Roland SC-55 Warm Pad" },
      { id: "m1_universe", name: "Korg M1 Universe (Celestial Pad)" },
      { id: "x5d_solar_flare", name: "X5D Solar Flare (Warm Swell)" },
      { id: "x5d_ancient_sun", name: "X5D Ancient Sun (Ambient Pad)" },
      { id: "va:A051", name: "Deep Ambient Sine (VA Synth)" },
      { id: "va:A016", name: "Pop Synth Pad (VA Synth)" },
      { id: "sy_chorus_swell", name: "Juno Chorus Pad Swell" },
      { id: "bloom_paris_pad", name: "Bloom PAD - Paris" },
    ];

    const shimmerAirPads = [
      { id: "x5d_moonstone", name: "X5D Moonstone (Celestial Shimmer)" },
      { id: "x5d_ariana", name: "X5D Ariana (Vocal Air Pad)" },
      { id: "roland_d50_fantasia", name: "Roland D-50 Fantasia" },
      { id: "roland_metal_pad", name: "Roland Shimmer Metal Pad" },
      { id: "va:A018", name: "Icy Piano Pad (VA Synth)" },
    ];

    const stringsChoir = [
      { id: "string_ensemble_1", name: "Triton Stereo Strings Swell" },
      { id: "choir_aahs", name: "Cathedral Choir Aahs" },
      { id: "angelic_choir", name: "Angelic Worship Choir" },
      { id: "x5d_full_strings", name: "X5D Full Symphonic Strings" },
      { id: "m1_symphonic", name: "Korg M1 Symphonic Strings" },
      { id: "m1_ooh_ahh", name: "Korg M1 03 Ooh-Ahh" },
      { id: "violin", name: "Solo Violin" },
      { id: "cello", name: "Warm Cello" },
    ];

    const padIds = new Set([
      ...warmPads.map((p) => p.id),
      ...shimmerAirPads.map((p) => p.id),
      ...stringsChoir.map((p) => p.id),
    ]);

    const otherInstruments = Object.values(HD_SOUNDBANKS)
      .filter((b) => !padIds.has(b.id))
      .map((b) => ({ id: b.id, name: b.name }));

    return [
      { label: "🌌 WARM & WORSHIP PADS (BACKGROUND)", items: warmPads },
      { label: "✨ SHIMMER & VOCAL AIR PADS", items: shimmerAirPads },
      { label: "🎻 STRINGS & CHOIR SWELLS", items: stringsChoir },
      { label: "🎹 KEYS, ORGANS & OTHER LAYERS", items: otherInstruments },
    ];
  }

  getActiveRigDisplay() {
    const bank =
      registrationManager.activeBank || registrationManager.currentBank || "A";
    const slot =
      registrationManager.activeSlot || registrationManager.currentSlot || 1;
    const name =
      registrationManager.banks[bank]?.[slot - 1]?.name ||
      `Rig ${bank}-${slot}`;
    return { bank, slot, name };
  }

  render() {
    if (!this.container) return;

    const presetGroups = this.getPerformancePresetGroups();
    const layerGroups = this.getLayerSoundbankGroups();
    const activeSoundId = this.getActiveSoundId();
    const activeSoundName = this.getActiveSoundName();
    const soundIcon = this.getSoundIcon();

    const isLayerActive =
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false);
    const activeLayerBank =
      multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
    const isLayerPad = this.isPadSound(activeLayerBank);
    const layerBtnLabel = isLayerActive
      ? isLayerPad
        ? "PAD ON"
        : "LAYER ON"
      : isLayerPad
        ? "PAD"
        : "LAYER";

    const curBank = registrationManager.currentBank || "A";
    const curSlot = registrationManager.currentSlot || 1;
    const activeRig = this.getActiveRigDisplay();
    const activeRigDescription =
      `Active rig: Bank ${activeRig.bank}, slot ${activeRig.slot}: ${activeRig.name}`;
    const currentBankSlots = registrationManager.banks[curBank] || [];
    const curTheme = multiLayerEngine.settings?.theme;
    const isLight = curTheme ? curTheme === "light" : this.sunlightMode;
    const shortcutsHelpButton = getDeviceConfig().isAndroid
      ? ""
      : '<button class="ws-tab-btn shortcuts-help-btn" id="btn-hud-shortcuts" aria-label="Keyboard Shortcuts" aria-haspopup="dialog" title="Keyboard Shortcuts (?)">?</button>';

    this.container.innerHTML = `
      <div class="gig-hud-wrapper">
        <!-- 1. PRIMARY TOP BAR (Balanced 3-column workstation cockpit) -->
        <header class="gig-hud-bar" role="banner" aria-label="SoundGig Performance HUD">
          <!-- LEFT: Brand & Live Performance Readout + Stacks Selector -->
          <div class="hud-section hud-left-group">
            <div class="brand-logo">
              <span class="logo-accent">SOUNDGIG</span><span class="brand-sub"> PRO</span>
            </div>

            <!-- Integrated Master Sound Cockpit (Touch-friendly, zero collisions) -->
            <div class="hud-sound-cockpit" id="hud-sound-cockpit" title="Active Sound & Performance Preset Selector">
              <span class="sound-cockpit-icon" id="hud-live-icon" aria-hidden="true">${sgIcon(soundIcon, 13)}</span>
              <span class="sound-cockpit-text" id="hud-live-text">${escapeHtml(activeSoundName)}</span>
              <select class="hud-perf-select" id="hud-perf-select" aria-label="Active Sound and Performance Preset" title="Switch Signature Combis, Keyboard Splits & Solo Rigs">
                ${presetGroups
                  .map(
                    (grp) => `
                  <optgroup label="${escapeAttr(grp.label)}">
                    ${grp.items
                      .map(
                        (s) => `
                      <option value="${escapeAttr(s.id)}" ${s.id === activeSoundId ? "selected" : ""}>
                        ${escapeHtml(s.name)}
                      </option>
                    `,
                      )
                      .join("")}
                  </optgroup>
                `,
                  )
                  .join("")}
              </select>
              <span class="sound-cockpit-chevron" aria-hidden="true">${sgIcon("chevronDown", 11)}</span>
            </div>
            <button type="button" class="hud-active-rig-chip ${this.toolsExpanded ? "is-drawer-open" : ""}" id="hud-active-rig-chip" aria-label="${escapeAttr(`${activeRigDescription}. Open Stage Tools`)}" title="${escapeAttr(`${activeRigDescription}. Click to open Stage Tools`)}">
              <span class="hud-active-rig-code">RIG ${escapeHtml(activeRig.bank)}-${escapeHtml(activeRig.slot)}</span>
              <span class="hud-active-rig-name">${escapeHtml(activeRig.name)}</span>
            </button>
          </div>

          <!-- CENTER: Workspace Navigation Engine (Fills the center void) -->
          <div class="hud-section hud-center-group">
            <nav class="ws-tabs-bar" id="hud-workspace-tabs" aria-label="Workspace Views">
              <select class="ws-tabs-dropdown" id="hud-ws-tabs-select" aria-label="Switch Workspace View" title="Switch Workspace View">
                <option value="triton">MAIN</option>
                <option value="combi">STAGE</option>
                <option value="split">SPLIT</option>
                <option value="fx">FX RACK</option>
                <option value="chords">CHORDS</option>
                <option value="grooves">GROOVES</option>
                <option value="demo">DEMO</option>
                <option value="player">PLAYER</option>
              </select>
              <div class="ws-tabs-buttons" role="tablist" aria-label="Workspace Tabs">
                <button class="ws-tab-btn active" data-view="triton" role="tab" aria-selected="true" title="Main Workstation Console">MAIN</button>
                <button class="ws-tab-btn" data-view="combi" role="tab" aria-selected="false" title="SoundGig Stage Console & 4-Timbre Mixer">STAGE</button>
                <button class="ws-tab-btn" data-view="split" role="tab" aria-selected="false" title="Split Keyboard Console">SPLIT</button>
                <button class="ws-tab-btn" data-view="fx" role="tab" aria-selected="false" title="Master FX Rack">FX</button>
                <button class="ws-tab-btn" data-view="chords" role="tab" aria-selected="false" title="Chord Harmony Pads">CHORDS</button>
                <button class="ws-tab-btn" data-view="grooves" role="tab" aria-selected="false" title="Backing Grooves">GROOVES</button>
                <button class="ws-tab-btn" data-view="demo" role="tab" aria-selected="false" title="30s Interactive Song Clips">DEMO</button>
                <button class="ws-tab-btn" data-view="player" role="tab" aria-selected="false" title="Media Player">PLAYER</button>
              </div>
            </nav>
          </div>

          <!-- RIGHT: Master Volume, Keys, Tools Drawer Toggle, Shortcuts & Fullscreen -->
          <div class="hud-section hud-right-group">
            <!-- Master Volume Console (Proper studio fader + readout) -->
            <div class="hud-volume-unit" data-midi-param="master_vol" title="Master Volume (Right-click to MIDI Learn)">
              <span class="hud-vol-icon" aria-hidden="true">${sgIcon("volume", 13)}</span>
              <input type="range" id="hud-master-vol" min="0" max="100" value="${multiLayerEngine.settings?.masterVolumePct ?? 80}" class="hud-vol-slider" aria-label="Master Volume" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${multiLayerEngine.settings?.masterVolumePct ?? 80}" />
              <span class="hud-vol-readout" id="hud-master-vol-val">${multiLayerEngine.settings?.masterVolumePct ?? 80}%</span>
            </div>

            <div class="hud-quick-actions">
              <button type="button" class="hud-btn panic-btn hud-panic-fallback" id="hud-panic-btn" aria-label="Panic: Silence All Notes" title="Silence All Notes (ESC)">PANIC</button>
              <button class="ws-tab-btn keys-toggle-btn active" id="btn-hud-toggle-keys" aria-label="Toggle Piano Keyboard" aria-pressed="true" title="Toggle Piano Keyboard (F4)">${sgIcon("piano", 12)} <span>KEYS</span></button>

              <!-- Collapsible Tools Shelf Toggle Button -->
              <button class="hud-tools-toggle ${this.toolsExpanded ? "active" : ""}" id="btn-hud-toggle-tools" aria-label="Toggle Stage Tools Drawer" aria-expanded="${this.toolsExpanded ? "true" : "false"}" aria-controls="hud-tools-drawer" aria-pressed="${this.toolsExpanded ? "true" : "false"}" title="Toggle Rig Snapshots, Sound Layers, Arp & Transport">
                <span class="tools-btn-icon" aria-hidden="true">${sgIcon(this.toolsExpanded ? "chevronUp" : "sliders", 12)}</span>
                <span class="tools-btn-label">TOOLS</span>
                ${isLayerActive || arpeggiator.enabled || multiLayerEngine.isPadDuckingEnabled ? `<span class="tools-active-dot" aria-hidden="true"></span>` : ""}
              </button>

              ${shortcutsHelpButton}

              <button class="ws-tab-btn fullscreen-btn" id="btn-toggle-fullscreen" aria-label="Toggle Fullscreen" aria-pressed="false" title="Toggle Fullscreen">${sgIcon("maximize", 12)}</button>
            </div>
          </div>
        </header>

        <!-- 2. COLLAPSIBLE SECONDARY STAGE TOOLS SHELF -->
        <div class="hud-tools-drawer ${this.toolsExpanded ? "expanded" : "collapsed"}" id="hud-tools-drawer" role="region" aria-label="Stage Tools Shelf">
          <div class="tools-drawer-inner">
            <!-- Bay 1: Live Stage Rig Quick Bar -->
            <div class="hud-drawer-bay rig-bay">
              <div class="hud-rig-widget" role="group" aria-label="Live Stage Rig Snapshots" title="Live Stage Rig Snapshot (Press F1-F8 to switch, Shift+F1-F8 or STORE to save)">
                <span class="rig-label">RIG:</span>
                <div class="rig-bank-pills" role="group" aria-label="Rig Banks">
                  <button class="rig-bank-pill ${curBank === "A" ? "active" : ""}" data-bank="A" aria-label="Rig Bank A" aria-pressed="${curBank === "A" ? "true" : "false"}" title="Bank A: Pop / Ballad Stage Set (F9)">A</button>
                  <button class="rig-bank-pill ${curBank === "B" ? "active" : ""}" data-bank="B" aria-label="Rig Bank B" aria-pressed="${curBank === "B" ? "true" : "false"}" title="Bank B: Studio & Groove Set (F10)">B</button>
                  <button class="rig-bank-pill ${curBank === "C" ? "active" : ""}" data-bank="C" aria-label="Rig Bank C" aria-pressed="${curBank === "C" ? "true" : "false"}" title="Bank C: Gospel & Worship Set (F11)">C</button>
                  <button class="rig-bank-pill ${curBank === "D" ? "active" : ""}" data-bank="D" aria-label="Rig Bank D" aria-pressed="${curBank === "D" ? "true" : "false"}" title="Bank D: Solo Leads & Sax Set (F12)">D</button>
                </div>
                <div class="rig-slot-pills" role="group" aria-label="Rig Slots">
                  ${[1, 2, 3, 4, 5, 6, 7, 8]
                    .map((num) => {
                      const slotData = currentBankSlots[num - 1];
                      const slotTitle =
                        slotData?.name || `Rig ${curBank}-${num}`;
                      const isSlotActive =
                        (registrationManager.activeBank || curBank) ===
                          curBank &&
                        (registrationManager.activeSlot || curSlot) === num;
                      return `
                          <button class="rig-slot-pill ${isSlotActive ? "active" : ""}" data-slot="${num}" aria-label="Rig Slot ${num}: ${escapeAttr(slotTitle)}" aria-pressed="${isSlotActive ? "true" : "false"}" title="Rig ${curBank}-${num}: ${escapeHtml(slotTitle)} (Press F${num}, Shift+F${num} to Store)">${num}</button>
                        `;
                    })
                    .join("")}
                </div>
                <div class="rig-actions-capsule">
                  <button class="rig-save-btn" id="hud-rig-save-btn" aria-label="Store Current Rig to Active Slot" title="Store Current Sound & FX to Active Slot (Shift+F${curSlot})">${sgIcon("save", 12)}</button>
                  <button class="rig-save-btn" id="hud-setlist-export" aria-label="Export Rigs and Setlist" title="Export Rigs & Setlist (.mkgig)">${sgIcon("download", 12)}</button>
                  <button class="rig-save-btn" id="hud-setlist-import-btn" aria-label="Import Rigs and Setlist" title="Import Rigs & Setlist (.mkgig)">${sgIcon("upload", 12)}</button>
                </div>
                <input type="file" id="hud-setlist-import" accept=".mkgig,application/json,.json" hidden />
              </div>
            </div>

            <!-- Bay 2: Sound Layer 2 & Pad Ducking -->
            <div class="hud-drawer-bay layer-bay">
              <div class="hud-layer-box">
                <button class="layer-toggle-btn ${isLayerActive ? "active" : ""} ${isLayerPad ? "is-pad" : ""}" id="btn-toggle-layer" aria-label="Toggle 2nd Sound Layer" aria-pressed="${isLayerActive ? "true" : "false"}" title="${isLayerPad ? "Toggle Background Ambient Pad Layer" : "Toggle 2nd Sound Layer"}">
                  ${layerBtnLabel}
                </button>
                <select class="hud-layer-select ${isLayerActive ? "active" : ""}" id="hud-layer-select" aria-label="2nd Layer Instrument" title="Choose 2nd Layer Instrument">
                  ${layerGroups
                    .map(
                      (grp) => `
                    <optgroup label="${escapeAttr(grp.label)}">
                      ${grp.items
                        .map(
                          (b) => `
                        <option value="${escapeAttr(b.id)}" ${activeLayerBank === b.id ? "selected" : ""}>
                          + ${escapeHtml(b.name)}
                        </option>
                      `,
                        )
                        .join("")}
                    </optgroup>
                  `,
                    )
                    .join("")}
                </select>
              </div>

              <!-- Ambient Pad Sidechain Ducking Toggle -->
              <button class="duck-toggle-btn ${multiLayerEngine.isPadDuckingEnabled ? "active" : ""}" id="btn-toggle-duck" aria-label="Toggle Ambient Pad Sidechain Ducker" aria-pressed="${multiLayerEngine.isPadDuckingEnabled ? "true" : "false"}" title="Auto Ambient Pad Sidechain Ducker (Smoothly dips background pad/strings when piano strikes)">
                <span class="duck-led" aria-hidden="true"></span>
                DUCK
              </button>
            </div>

            <!-- Bay 3: Master Lossless WAV Recorder & Arpeggiator -->
            <div class="hud-drawer-bay transport-bay">
              <button class="hud-rec-btn" id="hud-master-rec-btn" aria-label="Record Master Bus to Lossless WAV" aria-pressed="false" title="Record Master Bus to Lossless WAV">
                <span class="rec-dot" aria-hidden="true"></span>
                <span class="rec-label" id="hud-rec-label">REC</span>
              </button>

              <div class="tempo-control-box">
                <button class="arp-btn ${arpeggiator.enabled ? "active" : ""}" id="btn-toggle-arp" aria-label="Toggle Arpeggiator" aria-pressed="${arpeggiator.enabled ? "true" : "false"}" title="Live Groove Arpeggiator (Rhythmic Chord Rolls)">
                  <span class="arp-led" aria-hidden="true"></span>
                  ARP
                </button>
                <button class="tempo-tap-btn" id="btn-tap-tempo" aria-label="Tap Tempo" title="Tap Tempo">TAP</button>
                <span class="bpm-counter" id="bpm-val">${this.bpm}</span>
                <span class="bpm-label">BPM</span>
              </div>
            </div>

            <!-- Bay 5: Live Status Cluster -->
            <div class="hud-drawer-bay status-bay">
              <div class="hud-status-cluster">
                <!-- GIG Mode Pill -->
                <button class="gig-mode-btn ${this.gigMode ? "active" : ""}" id="hud-gig-btn" aria-label="Toggle Gig Mode" aria-pressed="${this.gigMode ? "true" : "false"}" title="GIG MODE: Disables background UI meters to eliminate audio jitter during live stage gigs">
                  GIG
                </button>

                <!-- Floating Anchored Latency Pill (Click or Enter/Space for analysis popover) -->
                <div class="latency-hud-pill interactive" id="hud-latency-pill" role="button" tabindex="0" aria-label="Audio Output Latency and Buffer Control" aria-haspopup="dialog" title="Audio output latency (browser-reported) — tap for analysis">
                  <span class="latency-dot" aria-hidden="true"></span>
                  <span id="hud-latency-val">--</span>
                </div>

                <!-- MIDI Status Pill -->
                <div class="midi-status-pill" id="hud-midi-pill" role="button" tabindex="0" aria-label="Hardware MIDI Status and Cockpit" aria-haspopup="dialog" title="Hardware MIDI Status">
                  <span class="midi-indicator" aria-hidden="true"></span>
                  <span>MIDI</span>
                </div>

                <!-- Memory / Performance Logger Pill (always reachable on tablet & desktop) -->
                <span class="hud-mem-logger" id="hud-mem-logger" role="button" tabindex="0" aria-label="Memory Usage and Performance Logger" title="Memory Logger: decoded sample RAM vs budget (green = healthy, yellow = warning, red = over budget)">MEM --</span>

                <!-- License Activation Button (always reachable in Stage Tools) -->
                <button type="button" class="ws-tab-btn hud-license-drawer-btn" id="hud-license-btn" aria-label="License Status and Activation" title="Open License Status & Activation">${sgIcon("key", 11)} <span>PRO</span></button>

                <!-- Hardware Theme & Stage Contrast Capsule Switch -->
                <button class="hud-theme-toggle-btn ${isLight ? "light-active" : "dark-active"}" id="hud-sunlight-btn" title="Toggle Theme (Dark / Light)" aria-label="Toggle Theme (Dark or Light)" aria-pressed="${isLight ? "true" : "false"}">
                  <span class="theme-icon-indicator" id="hud-theme-icon">
                    ${
                      isLight
                        ? `<svg class="theme-svg theme-svg-sun" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`
                        : `<svg class="theme-svg theme-svg-moon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`
                    }
                  </span>
                  <span class="theme-toggle-label" id="hud-theme-label">${isLight ? "LIGHT" : "DARK"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    this._shellRendered = true;
  }

  bindRecorder() {
    const recBtn = document.getElementById("hud-master-rec-btn");
    const recLabel = document.getElementById("hud-rec-label");

    recBtn?.addEventListener("click", async () => {
      const wasRecording = recBtn.classList.contains("recording");
      if (!wasRecording && !licenseManager.hasProAccess("Master WAV Audio Recording")) {
        licenseManager.requirePro("Master WAV Audio Recording");
        return;
      }
      if (rustBridge.enabled) {
        const res = await rustBridge.toggleNativeRecorder();
        const nowRec = !recBtn.classList.contains("recording") && !!res;
        recBtn.classList.toggle("recording", nowRec);
        recBtn.setAttribute("aria-pressed", nowRec ? "true" : "false");
        if (recLabel) recLabel.innerText = nowRec ? "● REC" : "REC";
        announceStatus(
          nowRec ? "Master WAV recording started" : "Master WAV recording stopped",
        );
        this.syncToolsIndicator();
        return;
      }
      if (!masterRecorder.isRecording) {
        masterRecorder.start();
        recBtn.classList.add("recording");
        recBtn.setAttribute("aria-pressed", "true");
        announceStatus("Master WAV recording started");
      } else {
        masterRecorder.stopAndExport();
        recBtn.classList.remove("recording");
        recBtn.setAttribute("aria-pressed", "false");
        if (recLabel) recLabel.innerText = "REC";
        announceStatus("Master WAV recording stopped");
      }
    });

    masterRecorder.onStateChange = (state) => {
      if (state.isRecording) {
        if (recLabel) recLabel.innerText = state.formattedTime;
      } else {
        if (recLabel) recLabel.innerText = "REC";
      }
      this.syncToolsIndicator();
    };
  }

  bindRegistration() {
    const bankBtns = this.container.querySelectorAll(".rig-bank-pill");
    const slotBtns = this.container.querySelectorAll(".rig-slot-pill");

    bankBtns.forEach((btn) => {
      let lastTap = 0;
      const handleBank = (e) => {
        if (e) {
          e.preventDefault();
          e.stopPropagation();
        }
        const now = performance.now();
        if (now - lastTap < 80) return;
        lastTap = now;

        const bank = btn.getAttribute("data-bank");
        registrationManager.selectBank(bank);
      };
      btn.addEventListener("pointerdown", handleBank);
      btn.addEventListener("click", handleBank);
    });

    slotBtns.forEach((btn) => {
      let lastTap = 0;
      const handleSlot = (e) => {
        if (e && e.type === "pointerdown") {
          e.preventDefault();
        }
        const now = performance.now();
        if (now - lastTap < 80) return;
        lastTap = now;

        slotBtns.forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const slot = parseInt(btn.getAttribute("data-slot"), 10);
        registrationManager.recallSlot(registrationManager.currentBank, slot);
      };
      btn.addEventListener("pointerdown", handleSlot);
      btn.addEventListener("click", handleSlot);
    });

    document
      .getElementById("hud-rig-save-btn")
      ?.addEventListener("click", () => {
        if (!licenseManager.hasProAccess("Storing Custom Stage Rigs")) {
          licenseManager.requirePro("Storing Custom Stage Rigs");
          return;
        }
        const saved = registrationManager.saveCurrentToSlot(
          registrationManager.currentBank,
          registrationManager.currentSlot,
        );
        if (registrationManager.onRecallCallback) {
          registrationManager.onRecallCallback({
            bank: registrationManager.currentBank,
            slot: registrationManager.currentSlot,
            preset: saved,
          });
        }
      });

    // P3.7: Export/Import setlist (.mkgig) — Pro-gated, validated via importSetlist
    document
      .getElementById("hud-setlist-export")
      ?.addEventListener("click", () => {
        if (!licenseManager.hasProAccess("Exporting Stage Rigs & Setlist")) {
          licenseManager.requirePro("Exporting Stage Rigs & Setlist");
          return;
        }
        registrationManager.exportSetlist();
      });

    const importInput = document.getElementById("hud-setlist-import");
    document
      .getElementById("hud-setlist-import-btn")
      ?.addEventListener("click", () => {
        if (!licenseManager.hasProAccess("Importing Stage Rigs & Setlist")) {
          licenseManager.requirePro("Importing Stage Rigs & Setlist");
          return;
        }
        importInput?.click();
      });
    importInput?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const ok = registrationManager.importSetlist(text);
      if (ok) {
        // Full refresh: render() alone leaves every pill/slot/recorder control
        // unbound (bindings live in refresh()).
        this.refresh();
        this.syncSoundDisplay();
      } else {
        alert("Invalid .mkgig file — could not import setlist.");
      }
      e.target.value = "";
    });

    // P3.8: MIDI OUT bindings
    const midiOutSelect = document.getElementById("hud-midi-out-select");
    midiOutSelect?.addEventListener("change", (e) => {
      const selected = Array.from(e.target.selectedOptions).map((o) => o.value);
      midiManager.clearMidiOutputs();
      selected.forEach((id, i) => midiManager.selectMidiOutput(id, i > 0));
    });

    document.getElementById("btn-midi-clock")?.addEventListener("click", () => {
      if (midiOutManager.clockRunning) {
        midiOutManager.stopClock();
      } else {
        midiOutManager.startClock(this.bpm);
      }
      this.syncToolsIndicator();
    });

    registrationManager.onRecallCallback = ({ bank, slot }) => {
      bankBtns.forEach((b) => {
        const isActive = b.getAttribute("data-bank") === bank;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      slotBtns.forEach((b) => {
        const isActive = parseInt(b.getAttribute("data-slot")) === slot;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
      this.syncSoundDisplay();
      announceStatus(`Rig ${bank}-${slot} recalled: ${this.getActiveSoundName()}`);
      // P3.8: Send Program Change on registration recall (Bank A=0..7, B=8..15, C=16..23, D=24..31)
      const bankLetters = ["A", "B", "C", "D"];
      const bankIdx = bankLetters.indexOf(bank);
      if (bankIdx >= 0) {
        const program = bankIdx * 8 + (slot - 1);
        try {
          midiOutManager.programChange(0, program);
        } catch (e) {}
      }

      const layerBtn = document.getElementById("btn-toggle-layer");
      const layerSelect = document.getElementById("hud-layer-select");
      const duckBtn = document.getElementById("btn-toggle-duck");
      const isLayerOn =
        multiLayerEngine.isDualLayerActive &&
        (multiLayerEngine.layers[1]?.enabled ?? false);
      const activeLayerBank =
        multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
      const isLayerPad = this.isPadSound(activeLayerBank);

      if (layerBtn) {
        layerBtn.classList.toggle("active", !!isLayerOn);
        layerBtn.classList.toggle("is-pad", !!isLayerOn && isLayerPad);
        layerBtn.setAttribute("aria-pressed", isLayerOn ? "true" : "false");
        layerBtn.innerText = isLayerOn
          ? isLayerPad
            ? "🌌 PAD ON"
            : "LAYER ON"
          : isLayerPad
            ? "🌌 PAD"
            : "LAYER";
      }
      if (layerSelect) {
        layerSelect.classList.toggle("active", !!isLayerOn);
      }
      if (duckBtn) {
        duckBtn.classList.toggle(
          "active",
          multiLayerEngine.isPadDuckingEnabled,
        );
        duckBtn.setAttribute(
          "aria-pressed",
          multiLayerEngine.isPadDuckingEnabled ? "true" : "false",
        );
      }
    };
  }

  applySelectedSound(selectedId) {
    if (!selectedId) return;

    if (selectedId.startsWith("combi:")) {
      if (!licenseManager.hasProAccess("4-Timbre Layered Combi Presets")) {
        licenseManager.requirePro("4-Timbre Layered Combi Presets");
        this.syncSoundDisplay();
        return;
      }
      const combiId = selectedId.slice(6);
      multiLayerEngine.setCombiPreset(combiId);
      this.syncSoundDisplay();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      return;
    }

    if (selectedId.startsWith("split:")) {
      if (!licenseManager.hasProAccess("Split Keyboard Zones")) {
        licenseManager.requirePro("Split Keyboard Zones");
        this.syncSoundDisplay();
        return;
      }
      const splitType = selectedId.slice(6);
      if (splitType === "dub_roots") {
        multiLayerEngine.toggleSplitMode(true);
        multiLayerEngine.setSplitPointMidi(55);
        multiLayerEngine.setSplitZoneInstrument("lower", "synth_bass_1");
        multiLayerEngine.setSplitZoneInstrument("upper", "drawbar_organ");
        multiLayerEngine.setSplitZoneFx("lower", "warm_eq");
        multiLayerEngine.setSplitZoneFx("upper", "reggae_dub");
      } else if (splitType === "moog_ep") {
        multiLayerEngine.toggleSplitMode(true);
        multiLayerEngine.setSplitPointMidi(60);
        multiLayerEngine.setSplitZoneInstrument("lower", "synth_bass_1");
        multiLayerEngine.setSplitZoneInstrument("upper", "electric_piano_1");
        multiLayerEngine.setSplitZoneFx("lower", "punch_comp");
        multiLayerEngine.setSplitZoneFx("upper", "autopan_wide");
      } else if (splitType === "slap_brass") {
        multiLayerEngine.toggleSplitMode(true);
        multiLayerEngine.setSplitPointMidi(57);
        multiLayerEngine.setSplitZoneInstrument("lower", "m1_slap_bass");
        multiLayerEngine.setSplitZoneInstrument("upper", "brass_section");
        multiLayerEngine.setSplitZoneFx("lower", "punch_comp");
        multiLayerEngine.setSplitZoneFx("upper", "tube_warm");
      } else if (splitType === "upright_piano") {
        multiLayerEngine.toggleSplitMode(true);
        multiLayerEngine.setSplitPointMidi(60);
        multiLayerEngine.setSplitZoneInstrument("lower", "acoustic_bass");
        multiLayerEngine.setSplitZoneInstrument(
          "upper",
          "acoustic_grand_piano",
        );
        multiLayerEngine.setSplitZoneFx("lower", "warm_eq");
        multiLayerEngine.setSplitZoneFx("upper", "clean");
      } else if (splitType === "synth_sync") {
        multiLayerEngine.toggleSplitMode(true);
        multiLayerEngine.setSplitPointMidi(60);
        multiLayerEngine.setSplitZoneInstrument("lower", "synth_bass_1");
        multiLayerEngine.setSplitZoneInstrument("upper", "va:A017");
      }
      this.syncSoundDisplay();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      return;
    }

    if (selectedId.startsWith("va:")) {
      const progId = selectedId.slice(3);
      const prog = getTritonProgramById(progId);
      if (prog) {
        multiLayerEngine.setTritonVaProgram(prog);
        getComponent("tritonConsole")?.selectProgramById?.(progId);
      }
      this.syncSoundDisplay();
      return;
    }

    if (selectedId.startsWith("inst:")) {
      const instId = selectedId.slice(5);
      multiLayerEngine.setSingleInstrument(instId);
      synthEngine.setPatch(instId);
      this.syncSoundDisplay();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      return;
    }

    // Direct fallback (raw combi id, no "combi:" prefix)
    if (COMBI_PRESETS[selectedId]) {
      if (!licenseManager.hasProAccess("4-Timbre Layered Combi Presets")) {
        licenseManager.requirePro("4-Timbre Layered Combi Presets");
        this.syncSoundDisplay();
        return;
      }
      multiLayerEngine.setCombiPreset(selectedId);
      this.syncSoundDisplay();
      getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
      return;
    }
    const tritonProg = getTritonProgramById(selectedId);
    if (tritonProg) {
      const resolved = resolveTritonProgram(tritonProg);
      if (resolved && resolved.type === "pcm") {
        multiLayerEngine.setSingleInstrument(resolved.instKey);
      } else {
        multiLayerEngine.setTritonVaProgram(tritonProg);
      }
      getComponent("tritonConsole")?.selectProgramById?.(selectedId);
      this.syncSoundDisplay();
      return;
    }
    multiLayerEngine.setSingleInstrument(selectedId);
    synthEngine.setPatch(selectedId);
    this.syncSoundDisplay();
    getComponent("tritonConsole")?.syncLcdFromRigSelection?.();
  }

  syncSoundDisplay() {
    // 1. Update Live Active Sound Badge via cached refs (diff-only, textContent avoids reflow)
    const liveText = this._refs.liveText || document.getElementById("hud-live-text");
    const liveIcon = this._refs.liveIcon || document.getElementById("hud-live-icon");
    const nextName = this.getActiveSoundName();
    const nextIcon = this.getSoundIcon();
    setTextIfChanged(liveText, this._lastState, "liveText", nextName);
    setSvgIconIfChanged(liveIcon, this._lastState, "liveIcon", nextIcon, 13);

    // 2. Sync Performance Stacks / Combi / Split select dropdown
    const perfSelect = this._refs.perfSelect || document.getElementById("hud-perf-select");
    if (perfSelect) {
      const activeId = this.getActiveSoundId();
      if (perfSelect.value !== activeId) {
        let found = false;
        for (let i = 0; i < perfSelect.options.length; i++) {
          if (perfSelect.options[i].value === activeId) {
            perfSelect.selectedIndex = i;
            found = true;
            break;
          }
        }
        if (!found) {
          let customOpt = perfSelect.querySelector(
            'option[data-dynamic-active="true"]',
          );
          if (!customOpt) {
            customOpt = document.createElement("option");
            customOpt.setAttribute("data-dynamic-active", "true");
            perfSelect.appendChild(customOpt);
          }
          customOpt.value = activeId;
          customOpt.textContent = nextName;
          customOpt.selected = true;
        } else {
          const customOpt = perfSelect.querySelector(
            'option[data-dynamic-active="true"]',
          );
          if (customOpt) customOpt.remove();
        }
      }
    }

    // 3. Sync Layer 2 Toggle button & dropdown
    const layerBtn = this._refs.layerBtn || document.getElementById("btn-toggle-layer");
    const layerSelect = this._refs.layerSelect || document.getElementById("hud-layer-select");
    const isLayerActive =
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false);
    const activeLayerBank =
      multiLayerEngine.layers[1]?.inst || "string_ensemble_1";
    const isLayerPad = this.isPadSound(activeLayerBank);

    if (layerBtn) {
      const nextLabel = isLayerActive
        ? isLayerPad
          ? "PAD ON"
          : "LAYER ON"
        : isLayerPad
          ? "PAD"
          : "LAYER";
      if (
        toggleClassIfChanged(
          layerBtn,
          this._lastState,
          "layerActive",
          "active",
          isLayerActive,
        )
      ) {
        layerBtn.setAttribute("aria-pressed", isLayerActive ? "true" : "false");
      }
      if (
        toggleClassIfChanged(
          layerBtn,
          this._lastState,
          "layerPad",
          "is-pad",
          isLayerPad,
        )
      ) {
        layerBtn.title = isLayerPad
          ? "Toggle Background Ambient Pad Layer"
          : "Toggle 2nd Sound Layer";
      }
      setTextIfChanged(layerBtn, this._lastState, "layerLabel", nextLabel);
    }
    if (layerSelect) {
      if (layerSelect.classList.contains("active") !== isLayerActive) {
        layerSelect.classList.toggle("active", isLayerActive);
      }
      if (layerSelect.value !== activeLayerBank) {
        layerSelect.value = activeLayerBank;
      }
    }

    // 4. Refresh rig bank & slot pill states for current bank
    this.syncRegistrationUi();
  }

  syncRegistrationUi() {
    const curBank = registrationManager.currentBank || "A";
    const bankSlots = registrationManager.banks[curBank] || [];
    const bankBtns =
      this._refs.rigBankBtns?.length
        ? this._refs.rigBankBtns
        : this.container.querySelectorAll(".rig-bank-pill");
    bankBtns.forEach((b) => {
      const active = b.getAttribute("data-bank") === curBank;
      if (b.classList.contains("active") !== active) {
        b.classList.toggle("active", active);
      }
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
    const slotBtns =
      this._refs.rigSlotBtns?.length
        ? this._refs.rigSlotBtns
        : this.container.querySelectorAll(".rig-slot-pill");
    slotBtns.forEach((btn) => {
      const slotNum = parseInt(btn.getAttribute("data-slot"), 10);
      const slotData = bankSlots[slotNum - 1];
      const slotTitle = slotData?.name || `Rig ${curBank}-${slotNum}`;
      const nextTitle = `Rig ${curBank}-${slotNum}: ${slotTitle} (Press F${slotNum}, Shift+F${slotNum} to Store)`;
      if (btn.title !== nextTitle) btn.title = nextTitle;
      const isSlotActive =
        registrationManager.activeBank === curBank &&
        registrationManager.activeSlot === slotNum;
      if (btn.classList.contains("active") !== isSlotActive) {
        btn.classList.toggle("active", isSlotActive);
      }
      btn.setAttribute("aria-pressed", isSlotActive ? "true" : "false");
    });
    const saveBtn = this._refs.rigSaveBtn || this.container.querySelector("#hud-rig-save-btn");
    if (saveBtn) {
      const nextSaveTitle = `Store Current Sound & FX to Active Slot (Shift+F${registrationManager.currentSlot || 1})`;
      if (saveBtn.title !== nextSaveTitle) saveBtn.title = nextSaveTitle;
    }
    this.syncActiveRigChip();
  }

  syncActiveRigChip() {
    const chip =
      this._refs.activeRigChip ||
      this.container?.querySelector("#hud-active-rig-chip");
    if (!chip) return;

    const activeRig = this.getActiveRigDisplay();
    const activeRigDescription =
      `Active rig: Bank ${activeRig.bank}, slot ${activeRig.slot}: ${activeRig.name}`;
    const code = chip.querySelector(".hud-active-rig-code");
    const name = chip.querySelector(".hud-active-rig-name");
    setTextIfChanged(
      code,
      this._lastState,
      "activeRigCode",
      `RIG ${activeRig.bank}-${activeRig.slot}`,
    );
    setTextIfChanged(name, this._lastState, "activeRigName", activeRig.name);

    const ariaLabel = `${activeRigDescription}. Open Stage Tools`;
    if (chip.getAttribute("aria-label") !== ariaLabel) {
      chip.setAttribute("aria-label", ariaLabel);
    }
    const title = `${activeRigDescription}. Click to open Stage Tools`;
    if (chip.title !== title) chip.title = title;
  }

  updateMemoryLogger() {
    if (rustBridge.enabled) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const pill = this._refs.memPill || document.getElementById("hud-mem-logger");
    if (!pill) return;
    let usedMB = null;
    let budgetMB = null;
    try {
      const s = multiLayerEngine.pcmEngine?.getDecodedBufferStats?.();
      if (
        s &&
        Number.isFinite(s.bytes) &&
        Number.isFinite(s.budget) &&
        s.budget > 0
      ) {
        usedMB = Math.round(s.bytes / 1024 / 1024);
        budgetMB = Math.round(s.budget / 1024 / 1024);
      }
    } catch (e) {}
    if (usedMB === null) {
      setTextIfChanged(pill, this._lastState, "memText", "MEM --");
      if (this._lastState.memState !== "") {
        if (this._lastState.memState) pill.classList.remove(this._lastState.memState);
        this._lastState.memState = "";
      }
      return;
    }
    const pct = (usedMB / budgetMB) * 100;
    const state = pct > 100 ? "error" : pct > 70 ? "warn" : "good";
    const nextText = `MEM ${usedMB}/${budgetMB}MB`;
    setTextIfChanged(pill, this._lastState, "memText", nextText);
    if (this._lastState.memState !== state) {
      if (this._lastState.memState) pill.classList.remove(this._lastState.memState);
      pill.classList.add(state);
      this._lastState.memState = state;
    }
  }

  startMemoryLogger() {
    if (rustBridge.enabled || this._memLoggerTimer) return;
    this.updateMemoryLogger();
    // Event-driven updates happen on layer/sound loads; keep only a low-frequency 10s fallback.
    this._memLoggerTimer = setInterval(() => this.updateMemoryLogger(), 10000);
  }

  toggleLoggerPanel() {
    let overlay = document.getElementById("logger-panel-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "logger-panel-overlay";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Performance Logger");
      overlay.style.cssText =
        "position:fixed;inset:0;background:rgba(0,0,0,0.78);display:none;align-items:center;justify-content:center;z-index:9998;padding:24px;";
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "\u00d7";
      close.setAttribute("aria-label", "Close Performance Logger");
      close.style.cssText =
        "position:absolute;top:10px;right:22px;color:#e5e7eb;background:transparent;border:none;font-size:30px;min-width:48px;min-height:48px;cursor:pointer;z-index:9999;line-height:1;";
      close.addEventListener("click", () => this.toggleLoggerPanel());
      const mount = document.createElement("div");
      mount.id = "logger-mount";
      mount.style.cssText = "width:min(1500px,98vw);height:min(950px,96vh);";
      overlay.appendChild(close);
      overlay.appendChild(mount);
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) this.toggleLoggerPanel();
      });
      document.body.appendChild(overlay);
      this._loggerUI = new LoggerUI("logger-mount");
    }
    const isOpen = overlay.style.display !== "none";
    const willOpen = !isOpen;
    overlay.style.display = willOpen ? "flex" : "none";
    this._loggerUI?.setVisible?.(willOpen);
    const pill = this._refs.memPill || document.getElementById("hud-mem-logger");
    if (pill) pill.classList.toggle("logger-open", willOpen);
  }

  bindPillInteractions() {
    // 0. Memory Logger pill — opens the Performance Logger panel (click or Enter/Space)
    const memLoggerPill = document.getElementById("hud-mem-logger");
    if (memLoggerPill) {
      const openLogger = (e) => {
        e.stopPropagation();
        this.toggleLoggerPanel();
      };
      memLoggerPill.addEventListener("click", openLogger);
      memLoggerPill.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openLogger(e);
        }
      });
    }

    // 1. License modal
    document
      .getElementById("hud-license-btn")
      ?.addEventListener("click", () => {
        if (this.onOpenLicenseModal) this.onOpenLicenseModal();
      });

    // 2. Performance Stacks & Signature Sounds Picker
    const perfSelect = document.getElementById("hud-perf-select");
    perfSelect?.addEventListener("change", (e) => {
      this.applySelectedSound(e.target.value);
      this.syncSoundDisplay();
      announceStatus(`Preset loaded: ${this.getActiveSoundName()}`);
    });

    // 3. Layer Toggle & Sound Selection
    const layerBtn = document.getElementById("btn-toggle-layer");
    const layerSelect = document.getElementById("hud-layer-select");

    layerBtn?.addEventListener("click", () => {
      const nextActive = !multiLayerEngine.isDualLayerActive;
      multiLayerEngine.setDualLayerEnabled(nextActive);
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      announceStatus(
        nextActive ? "Second sound layer enabled" : "Second sound layer disabled",
      );
    });

    layerSelect?.addEventListener("change", (e) => {
      const bankId = e.target.value;
      multiLayerEngine.setDualLayerInstrument(bankId);
      const isPad = this.isPadSound(bankId);
      if (isPad) {
        multiLayerEngine.togglePadDucking(true);
      }
      this.syncSoundDisplay();
      this.syncToolsIndicator();
      announceStatus(`Second layer set to ${this.getActiveSoundName()}`);
    });

    // Ambient Pad Sidechain Ducking Toggle
    const duckBtn = document.getElementById("btn-toggle-duck");
    duckBtn?.addEventListener("click", () => {
      multiLayerEngine.togglePadDucking();
      const isActive = multiLayerEngine.isPadDuckingEnabled;
      duckBtn.classList.toggle("active", isActive);
      duckBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
      announceStatus(
        isActive ? "Pad sidechain ducking enabled" : "Pad sidechain ducking disabled",
      );
      this.syncToolsIndicator();
    });

    // Arpeggiator Toggle
    const arpBtn = document.getElementById("btn-toggle-arp");
    arpBtn?.addEventListener("click", () => {
      arpeggiator.setEnabled();
      const isActive = arpeggiator.enabled;
      arpBtn.classList.toggle("active", isActive);
      arpBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
      announceStatus(isActive ? "Arpeggiator enabled" : "Arpeggiator disabled");
      this.syncToolsIndicator();
    });

    // Sync Arpeggiator callback
    arpeggiator.onStateChangeCallback = (enabled, bpm) => {
      const b = document.getElementById("btn-toggle-arp");
      if (b) {
        b.classList.toggle("active", enabled);
        b.setAttribute("aria-pressed", enabled ? "true" : "false");
      }
      const bpmEl = document.getElementById("bpm-val");
      if (bpmEl && typeof bpm === "number") {
        bpmEl.innerText = bpm;
        this.bpm = bpm;
      }
      if (midiOutManager.clockRunning && typeof bpm === "number") {
        midiOutManager.setBpm(bpm);
      }
      this.syncToolsIndicator();
    };

    // Tap Tempo Interaction
    const tapBtn = document.getElementById("btn-tap-tempo");
    const bpmVal = document.getElementById("bpm-val");
    tapBtn?.addEventListener("click", () => {
      const now = performance.now();
      this.lastTapTimes.push(now);
      if (this.lastTapTimes.length > 4) this.lastTapTimes.shift();

      if (this.lastTapTimes.length >= 2) {
        const intervals = [];
        for (let i = 1; i < this.lastTapTimes.length; i++) {
          intervals.push(this.lastTapTimes[i] - this.lastTapTimes[i - 1]);
        }
        const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
        if (avg > 150 && avg < 2000) {
          this.bpm = Math.round(60000 / avg);
          if (bpmVal) bpmVal.innerText = this.bpm;
          arpeggiator.setBpm(this.bpm);
          if (midiOutManager.clockRunning) midiOutManager.setBpm(this.bpm);
        }
      }
    });

    // 4. GIG Mode Toggle
    const gigBtn = document.getElementById("hud-gig-btn");
    gigBtn?.addEventListener("click", () => {
      this.gigMode = !this.gigMode;
      localStorage.setItem("midikey_gig_mode", this.gigMode ? "1" : "0");
      gigBtn.classList.toggle("active", this.gigMode);
      gigBtn.setAttribute("aria-pressed", this.gigMode ? "true" : "false");
      announceStatus(this.gigMode ? "Gig Mode enabled" : "Gig Mode disabled");
      if (this.gigMode) {
        this._vuRunning = false;
        if (this.vuAnimationId) cancelAnimationFrame(this.vuAnimationId);
      } else {
        this.startVuMonitor();
      }
    });

    // 5. Floating Anchored Latency Popover (Old Non-Blocking Implementation)
    const latencyVal = document.getElementById("hud-latency-val");
    const latencyPill = document.getElementById("hud-latency-pill");

    const paintLatency = (l) => {
      const shown = l.measuredMs || l.reportedMs;
      if (!shown || !latencyVal) return;
      this._latencySmoothed =
        this._latencySmoothed === null
          ? shown
          : this._latencySmoothed * 0.6 + shown * 0.4;
      if (
        typeof this._latencySmoothed === "number" &&
        !isNaN(this._latencySmoothed)
      ) {
        latencyVal.innerText = `${l.estimated ? "~" : ""}${this._latencySmoothed.toFixed(1)}ms`;
        latencyPill?.classList.toggle(
          "latency-warm",
          this._latencySmoothed > 20,
        );
        latencyPill?.classList.toggle(
          "latency-hot",
          this._latencySmoothed > 50,
        );
      }
      if (latencyPill && this._latencyPillTitleEst !== l.estimated) {
        this._latencyPillTitleEst = l.estimated;
        latencyPill.title = l.estimated
          ? "Browser estimate — device did not report output latency. Tap for analysis."
          : "Audio output latency (browser-reported). Tap for analysis.";
      }
    };

    const openLatencyPopover = (e) => {
      e.stopPropagation();
      if (rustBridge.enabled) {
        nativeAudioCockpit.toggle(latencyPill);
        return;
      }
      const l = audioCore.measureLatency();
      this._renderLatencyPopover(l, this._latencySmoothed);
      paintLatency(l);
    };

    latencyPill?.addEventListener("click", openLatencyPopover);
    latencyPill?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openLatencyPopover(e);
      }
    });

    const midiPill = document.getElementById("hud-midi-pill");
    if (midiPill) {
      const openMidiCockpit = (e) => {
        e.stopPropagation();
        if (rustBridge.enabled) {
          nativeAudioCockpit.toggle(midiPill);
        } else {
          const l = audioCore.measureLatency();
          this._renderLatencyPopover(l, this._latencySmoothed);
          paintLatency(l);
        }
      };
      if (rustBridge.enabled) {
        midiPill.style.cursor = "pointer";
      }
      midiPill.addEventListener("click", openMidiCockpit);
      midiPill.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openMidiCockpit(e);
        }
      });
    }

    // Keep the latency pill active state in sync whenever the profile changes
    // from any surface (picker here, settings, future devices), and reflect
    // the "applies next launch" state the moment it is saved.
    // De-dup: refresh() re-runs this bind, so subscribe once per instance
    // (audioCore.onLatencyProfileChange PUSHES a listener each call).
    if (!this._latencyProfileBound) {
      this._latencyProfileBound = true;
      audioCore.onLatencyProfileChange((prof) => {
        const newL = audioCore.measureLatency();
        paintLatency(newL);
        this._pendingLatencyProfile = prof;
      });
    }

    // De-dup window-level close & global shortcut listeners: anonymous per-bind
    // closes would otherwise stack one listener per refresh() call.
    if (!this._latencyCloseBound) {
      this._latencyCloseBound = true;
      window.addEventListener("click", () => this._closeLatencyPopover());
      window.addEventListener("keydown", (e) => {
        const tag = e.target?.tagName;
        const isTyping =
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          e.target?.isContentEditable === true;

        if (e.key === "Escape") {
          const pop = document.getElementById("hud-latency-popover");
          if (pop) {
            e.preventDefault();
            this._closeLatencyPopover();
            document.getElementById("hud-latency-pill")?.focus?.();
            return;
          }
          const loggerOverlay = document.getElementById("logger-panel-overlay");
          if (loggerOverlay && loggerOverlay.style.display !== "none") {
            e.preventDefault();
            this.toggleLoggerPanel();
            document.getElementById("hud-mem-logger")?.focus?.();
            return;
          }
        }

        if (
          !isTyping &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey &&
          (e.key === "?" || (e.code === "Slash" && e.shiftKey))
        ) {
          e.preventDefault();
          this.shortcutsModal.toggle(document.activeElement);
        }
      });
    }

    // 6. Keyboard Shortcuts Help Button
    const shortcutsBtn = document.getElementById("btn-hud-shortcuts");
    shortcutsBtn?.addEventListener("click", () => {
      this.shortcutsModal.open(shortcutsBtn);
    });

    // 7. Theme Toggle (Dark / Light Mode)
    const sunBtn = document.getElementById("hud-sunlight-btn");
    sunBtn?.addEventListener("click", () => {
      const curTheme =
        document.documentElement.getAttribute("data-theme") || "dark";
      const nextTheme = curTheme === "light" ? "dark" : "light";
      const isLight = nextTheme === "light";

      multiLayerEngine.updateSetting("theme", nextTheme);
      this.sunlightMode = isLight;
      document.body.classList.toggle("stage-sunlight-mode", isLight);
      localStorage.setItem("soundgig_sunlight_mode", isLight ? "1" : "0");

      sunBtn.className = `hud-theme-toggle-btn ${isLight ? "light-active" : "dark-active"}`;
      sunBtn.setAttribute("aria-pressed", isLight ? "true" : "false");
      announceStatus(
        isLight ? "Sunlight Light theme enabled" : "Dark Studio theme enabled",
      );
      const iconSpan = document.getElementById("hud-theme-icon");
      const labelSpan = document.getElementById("hud-theme-label");

      if (iconSpan) {
        iconSpan.innerHTML = isLight
          ? `<svg class="theme-svg theme-svg-sun" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`
          : `<svg class="theme-svg theme-svg-moon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;
      }
      if (labelSpan) {
        labelSpan.textContent = isLight ? "LIGHT" : "DARK";
      }
    });

    // 8. Master Volume Slider
    const volSlider = document.getElementById("hud-master-vol");
    const volReadout = document.getElementById("hud-master-vol-val");
    volSlider?.addEventListener("input", (e) => {
      const val = parseInt(e.target.value);
      audioCore.ensureRunning();
      multiLayerEngine.setMasterVolumePct(val);
      volSlider.setAttribute("aria-valuenow", String(val));
      if (volReadout) volReadout.innerText = `${val}%`;
    });

    // 9. Top HUD Piano Keys Toggle Button
    const topKeysBtn = document.getElementById("btn-hud-toggle-keys");
    topKeysBtn?.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("soundgig-toggle-piano-collapse"));
    });

    // 10. Tools Drawer Toggle Button
    const toolsBtn = document.getElementById("btn-hud-toggle-tools");
    toolsBtn?.addEventListener("click", () => {
      this.toggleToolsDrawer();
    });

    const activeRigChip = document.getElementById("hud-active-rig-chip");
    activeRigChip?.addEventListener("click", () => {
      this.openToolsDrawer();
    });

    const hudPanicBtn = document.getElementById("hud-panic-btn");
    hudPanicBtn?.addEventListener("click", () => {
      document.getElementById("master-panic-btn")?.click();
    });
  }

  openToolsDrawer() {
    if (!this.toolsExpanded) this.toggleToolsDrawer();
  }

  toggleToolsDrawer() {
    this.toolsExpanded = !this.toolsExpanded;
    localStorage.setItem(
      "midikey_tools_expanded",
      this.toolsExpanded ? "1" : "0",
    );
    const drawer = document.getElementById("hud-tools-drawer");
    const btn = document.getElementById("btn-hud-toggle-tools");
    const chip =
      this._refs?.activeRigChip ||
      document.getElementById("hud-active-rig-chip");
    if (chip) {
      chip.classList.toggle("is-drawer-open", this.toolsExpanded);
    }
    if (drawer) {
      drawer.classList.toggle("expanded", this.toolsExpanded);
      drawer.classList.toggle("collapsed", !this.toolsExpanded);
    }
    if (btn) {
      btn.classList.toggle("active", this.toolsExpanded);
      btn.setAttribute("aria-expanded", this.toolsExpanded ? "true" : "false");
      btn.setAttribute("aria-pressed", this.toolsExpanded ? "true" : "false");
      const icon = btn.querySelector(".tools-btn-icon");
      if (icon) icon.innerHTML = sgIcon(this.toolsExpanded ? "chevronUp" : "sliders", 12);
    }
    announceStatus(
      this.toolsExpanded ? "Tools drawer expanded" : "Tools drawer collapsed",
    );
  }

  syncToolsIndicator() {
    const btn = document.getElementById("btn-hud-toggle-tools");
    if (!btn) return;
    const isLayerActive =
      multiLayerEngine.isDualLayerActive &&
      (multiLayerEngine.layers[1]?.enabled ?? false);
    const isArpActive = arpeggiator.enabled;
    const isDuckActive = multiLayerEngine.isPadDuckingEnabled;
    const recBtn = document.getElementById("hud-master-rec-btn");
    const isRecActive =
      masterRecorder.isRecording ||
      Boolean(recBtn?.classList.contains("recording"));
    const activeTools = [];
    if (isLayerActive) activeTools.push("Layer");
    if (isArpActive) activeTools.push("Arpeggiator");
    if (isDuckActive) activeTools.push("Pad Ducker");
    if (isRecActive) activeTools.push("Recorder");
    const activeToolsText = activeTools.length
      ? `Active tools: ${activeTools.join(", ")}`
      : "No active tools";
    const description = `Toggle Stage Tools Drawer. ${activeToolsText}`;
    if (btn.getAttribute("aria-label") !== description) {
      btn.setAttribute("aria-label", description);
    }
    if (btn.title !== description) btn.title = description;
    const hasActiveTools = activeTools.length > 0;

    let dot = btn.querySelector(".tools-active-dot");
    if (hasActiveTools) {
      if (!dot) {
        dot = document.createElement("span");
        dot.className = "tools-active-dot";
        btn.appendChild(dot);
      }
    } else if (dot) {
      dot.remove();
    }

    // P3.8: MIDI Clock button sync
    const clockBtn = document.getElementById("btn-midi-clock");
    if (clockBtn) {
      clockBtn.classList.toggle("active", midiOutManager.clockRunning);
    }
  }

  _paintLatencyPill(l) {
    const latencyVal =
      this._refs.latencyVal || document.getElementById("hud-latency-val");
    const latencyPill =
      this._refs.latencyPill || document.getElementById("hud-latency-pill");
    const shown = l?.measuredMs || l?.reportedMs;
    if (!shown || !latencyVal) return;
    this._latencySmoothed =
      this._latencySmoothed === null
        ? shown
        : this._latencySmoothed * 0.6 + shown * 0.4;
    if (
      typeof this._latencySmoothed === "number" &&
      !isNaN(this._latencySmoothed)
    ) {
      const nextText = `${l.estimated ? "~" : ""}${this._latencySmoothed.toFixed(1)}ms`;
      setTextIfChanged(latencyVal, this._lastState, "latText", nextText);
      const warm = this._latencySmoothed > 20;
      const hot = this._latencySmoothed > 50;
      if (latencyPill) {
        toggleClassIfChanged(
          latencyPill,
          this._lastState,
          "latWarm",
          "latency-warm",
          warm,
        );
        toggleClassIfChanged(
          latencyPill,
          this._lastState,
          "latHot",
          "latency-hot",
          hot,
        );
      }
    }
  }

  startVuMonitor() {
    if (rustBridge.enabled) return;
    if (this._vuRunning) return;
    this._vuRunning = true;

    let lastUpdate = 0;

    const updateFrame = (now) => {
      if (!this._vuRunning) return;

      // PF-1: Low-frequency 2Hz fallback (500ms), skipped when hidden, diff-only DOM writes.
      if (
        !(typeof document !== "undefined" && document.hidden) &&
        now - lastUpdate >= 500
      ) {
        lastUpdate = now;
        this._paintLatencyPill(audioCore.measureLatency());
      }
      this.vuAnimationId = requestAnimationFrame(updateFrame);
    };

    this.vuAnimationId = requestAnimationFrame(updateFrame);
  }

  stopVuMonitor() {
    this._vuRunning = false;
    if (this.vuAnimationId) {
      cancelAnimationFrame(this.vuAnimationId);
      this.vuAnimationId = null;
    }
  }

  _updateLatencyPopoverInPlace(pop, l, smoothed) {
    const shown =
      typeof l.measuredMs === "number"
        ? l.measuredMs
        : typeof l.reportedMs === "number"
          ? l.reportedMs
          : null;
    const primary =
      typeof smoothed === "number" && !isNaN(smoothed)
        ? `${smoothed.toFixed(1)}ms`
        : typeof shown === "number" && !isNaN(shown)
          ? `${shown.toFixed(1)}ms`
          : "—";
    const bufferMs =
      typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 0;
    const sampleRate =
      typeof l.sampleRate === "number" && l.sampleRate > 0
        ? l.sampleRate
        : 48000;
    const bufferSamples = bufferMs
      ? Math.round((bufferMs / 1000) * sampleRate)
      : 0;
    const measuredFrames = l.measuredFrames || bufferSamples;
    const stalled = typeof l.lockMs === "number" && Math.abs(l.lockMs) > 50;
    const currentProf = l.profile || "balanced";
    const recom = l.recommendedProfile;

    pop.querySelectorAll(".latency-prof-btn").forEach((btn) => {
      const isAct = btn.getAttribute("data-profile") === currentProf;
      if (btn.classList.contains("active") !== isAct) {
        btn.classList.toggle("active", isAct);
      }
    });

    const metricValues = [
      l.profileLabel || "Balanced Studio",
      `${(typeof l.measuredMs === "number" && !isNaN(l.measuredMs) ? l.measuredMs : 7.6).toFixed(1)} ms${l.estimated ? " (browser est.)" : ""}`,
      primary,
      `${(typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 2.6).toFixed(1)} ms (${bufferSamples} samples @ ${(sampleRate / 1000).toFixed(1)} kHz)`,
      measuredFrames > 0 ? `${measuredFrames} frames` : "—",
      typeof l.lockMs === "number" && !isNaN(l.lockMs)
        ? `${l.lockMs.toFixed(1)} ms`
        : "—",
      l.state || "running",
    ];
    const rowsContainer = pop.querySelector("#latency-pop-metrics");
    if (rowsContainer) {
      const valEls = rowsContainer.querySelectorAll(".latency-pop-val");
      metricValues.forEach((val, idx) => {
        if (valEls[idx] && valEls[idx].textContent !== val) {
          valEls[idx].textContent = val;
        }
      });
    }

    const recoEl = pop.querySelector("#latency-pop-reco");
    if (recoEl && recom) {
      recoEl.classList.toggle("reco-active", !!recom.isActive);
      const nextReco = recom.isActive
        ? "✔ Negotiated buffer matches this profile."
        : `💡 Device negotiated ${measuredFrames} frames — closest: ${recom.label}.`;
      if (recoEl.textContent !== nextReco) recoEl.textContent = nextReco;
    }

    const tipEl = pop.querySelector("#latency-pop-tip-text");
    if (tipEl) {
      const nextTip = stalled
        ? "⚠️ Audio clock stalled — play a note to re-lock."
        : l.pendingRestart
          ? "🔄 Saved — buffer profile applies on next launch (no audio restart needed)."
          : "🔹 Real latency = base buffer + OS output buffer.";
      if (tipEl.textContent !== nextTip) tipEl.textContent = nextTip;
    }
  }

  _renderLatencyPopover(l, smoothed, forceRebuild = false) {
    const existingPop = document.getElementById("hud-latency-popover");
    if (existingPop && !forceRebuild) {
      this._updateLatencyPopoverInPlace(existingPop, l, smoothed);
      return;
    }
    this._closeLatencyPopover();

    const pill = document.getElementById("hud-latency-pill");
    if (!pill) return;
    const rect = pill.getBoundingClientRect();

    const pop = document.createElement("div");
    pop.className = "latency-popover";
    pop.id = "hud-latency-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-modal", "true");
    pop.setAttribute("aria-label", "Audio Latency and Buffer Control");

    const shown =
      typeof l.measuredMs === "number"
        ? l.measuredMs
        : typeof l.reportedMs === "number"
          ? l.reportedMs
          : null;
    const primary =
      typeof smoothed === "number" && !isNaN(smoothed)
        ? `${smoothed.toFixed(1)}ms`
        : typeof shown === "number" && !isNaN(shown)
          ? `${shown.toFixed(1)}ms`
          : "—";
    const bufferMs =
      typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 0;
    const sampleRate =
      typeof l.sampleRate === "number" && l.sampleRate > 0
        ? l.sampleRate
        : 48000;
    const bufferSamples = bufferMs
      ? Math.round((bufferMs / 1000) * sampleRate)
      : 0;
    const measuredFrames = l.measuredFrames || bufferSamples;
    const stalled = typeof l.lockMs === "number" && Math.abs(l.lockMs) > 50;
    const currentProf = l.profile || "balanced";
    const recom = l.recommendedProfile;

    // Native Oboe output bridge status (Phase A POC, ?bridge=1).
    const bridge = audioCore.outputBridge;
    const bSum = bridge ? bridge.getSummary() : null;
    let nativeSection = "";
    if (bridge && bSum && bSum.active && l.nativeBridge) {
      const bs = bSum.stats || {};
      const validNum = (v) => typeof v === "number" && !isNaN(v);
      const nativeLatStr = validNum(l.nativeLatencyMs)
        ? `${l.nativeLatencyMs.toFixed(1)} ms`
        : "0.0 ms";
      const nativeFillStr = validNum(l.nativeFillMs)
        ? `${l.nativeFillMs.toFixed(1)} ms`
        : "0.0 ms";
      nativeSection = `
          <div class="latency-device-section" id="latency-native-section">
            <div class="latency-profile-title">⚡ NATIVE OUTPUT (OBOE) — ACTIVE · POC v6</div>
            <div class="latency-pop-body">
              <div class="latency-pop-row"><span class="latency-pop-key">Stream latency (Oboe)</span><span class="latency-pop-val">${nativeLatStr}${l.estimated ? " (est.)" : ""}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Ring fill (queue)</span><span class="latency-pop-val">${nativeFillStr}${bs.prefilling ? " (building…)" : ""}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Buffer burst</span><span class="latency-pop-val">${bs.burst ? `${bs.burst} frames` : "—"}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Bridge round-trip</span><span class="latency-pop-val">${bSum.rttMs != null ? `${bSum.rttMs} ms` : "—"}</span></div>
              <div class="latency-pop-row"><span class="latency-pop-key">Xruns (underruns)</span><span class="latency-pop-val">${bs.xruns ?? 0}${bs.droppedFrames ? ` (+${bs.droppedFrames} drift frames)` : ""}</span></div>
            </div>
            <div class="latency-pop-reco">⚡ Audible path bypasses Chromium's ~45ms buffer — ${bSum.chunksSent} chunks shipped${bSum.droppedChunks ? `, ${bSum.droppedChunks} dropped during stalls` : ""}.</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-native-disable" title="Switch back to the WebView's own audio output path.">
                <span>■ SWITCH BACK TO WEB OUTPUT</span>
              </button>
            </div>
          </div>`;
    } else if (bridge && bSum && bSum.attempted && bSum.fallbackReason) {
      const diag =
        bSum.rttMs != null
          ? ` — bridge RTT ${bSum.rttMs} ms, ${bSum.droppedChunks} drops, ${bSum.chunksSent} sent`
          : "";
      nativeSection = `
          <div class="latency-device-section" id="latency-native-section">
            <div class="latency-profile-title">⚡ NATIVE OUTPUT (OBOE) · POC v6</div>
            <div class="latency-pop-reco">⚠️ Fell back to web path — ${escapeHtml(bSum.fallbackReason)}${diag}</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-native-enable" title="Try the native low-latency output again.">
                <span>⟳ RETRY NATIVE OUTPUT</span>
              </button>
            </div>
          </div>`;
    } else {
      nativeSection = `
          <div class="latency-device-section" id="latency-native-section">
            <div class="latency-profile-title">⚡ NATIVE OUTPUT (OBOE) · POC v6</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-native-enable" title="Streams the final mix to the native Oboe/AAudio engine, bypassing Chromium's ~45ms output buffer. Auto-restores the web path on any failure. Choice persists across launches.">
                <span>⚡ ENABLE NATIVE OUTPUT (POC)</span>
              </button>
            </div>
            <div class="latency-pop-reco">Bypasses Chromium's ~45ms buffer. Any failure falls back to the web path automatically.</div>
          </div>`;
    }

    // Measured key-to-sound: input delivery + JS dispatch + output path.
    const outputTotalMs =
      typeof (l.measuredMs ?? l.reportedMs) === "number" &&
      !isNaN(l.measuredMs ?? l.reportedMs)
        ? (l.measuredMs ?? l.reportedMs)
        : 0;
    const keyRow = (label, source) => {
      const st = latencyMeter.getStats(source);
      if (!st) {
        return `<div class="latency-pop-row"><span class="latency-pop-key">${label}</span><span class="latency-pop-val">— play a note first</span></div>`;
      }
      const delivery =
        typeof st.deliveryMs === "number" && !isNaN(st.deliveryMs)
          ? st.deliveryMs
          : null;
      const dispatch =
        typeof st.dispatchMs === "number" && !isNaN(st.dispatchMs)
          ? st.dispatchMs
          : 0;
      if (delivery === null) {
        return `<div class="latency-pop-row"><span class="latency-pop-key">${label}</span><span class="latency-pop-val">input not timestamped on this platform</span></div>`;
      }
      const estTag = l.estimated ? " (out est.)" : "";
      const parts = `${delivery.toFixed(1)} in + ${dispatch.toFixed(1)} js + ${outputTotalMs.toFixed(1)} out${estTag}`;
      const total = (delivery + dispatch + outputTotalMs).toFixed(1);
      return `<div class="latency-pop-row"><span class="latency-pop-key">${label}</span><span class="latency-pop-val">${total} ms — ${parts}</span></div>`;
    };

    const rows = [
      ["BUFFER PROFILE", l.profileLabel || "Balanced Studio"],
      [
        "OUTPUT PATH (buffer + output)",
        `${(typeof l.measuredMs === "number" && !isNaN(l.measuredMs) ? l.measuredMs : 7.6).toFixed(1)} ms${l.estimated ? " (browser est.)" : ""}`,
      ],
      ["SMOOTHED (10Hz avg)", primary],
      [
        "Base buffer (input side)",
        `${(typeof l.baseMs === "number" && !isNaN(l.baseMs) ? l.baseMs : 2.6).toFixed(1)} ms (${bufferSamples} samples @ ${(sampleRate / 1000).toFixed(1)} kHz)`,
      ],
      [
        "Negotiated buffer",
        measuredFrames > 0 ? `${measuredFrames} frames` : "—",
      ],
      [
        "Audio clock lock (drift)",
        typeof l.lockMs === "number" && !isNaN(l.lockMs)
          ? `${l.lockMs.toFixed(1)} ms`
          : "—",
      ],
      ["Engine state", l.state || "running"],
    ]
      .map(
        ([k, v]) => `
      <div class="latency-pop-row">
        <span class="latency-pop-key">${escapeHtml(k)}</span>
        <span class="latency-pop-val">${escapeHtml(v)}</span>
      </div>`,
      )
      .join("");

    pop.innerHTML = `
      <div class="latency-pop-head">
        <span>LATENCY & BUFFER CONTROL</span>
        <button class="latency-pop-close" id="hud-latency-close" title="Close">✕</button>
      </div>
      <div class="latency-pop-columns">
        <!-- COLUMN 1: AUDIO ENGINE & HARDWARE OUTPUT -->
        <div class="latency-pop-col">
          <div class="latency-profile-section">
            <div class="latency-profile-title">BUFFER / LATENCY PROFILE</div>
            <div class="latency-profile-pills">
              <button class="latency-prof-btn ${currentProf === "ultra-low" ? "active" : ""}" data-profile="ultra-low" title="64–128 frames / Fastest response for dedicated audio interfaces">
                <span class="prof-title">STAGE ULTRA-LOW</span>
                <span class="prof-sub">≤128 frames</span>
              </button>
              <button class="latency-prof-btn ${currentProf === "balanced" ? "active" : ""}" data-profile="balanced" title="256 frames / Stable performance for general laptop audio">
                <span class="prof-title">BALANCED STUDIO</span>
                <span class="prof-sub">256 frames</span>
              </button>
              <button class="latency-prof-btn ${currentProf === "safe" ? "active" : ""}" data-profile="safe" title="512 frames / Maximum glitch-free headroom for heavy polyphony">
                <span class="prof-title">SAFE STAGE</span>
                <span class="prof-sub">512 frames</span>
              </button>
            </div>
          </div>
          <div class="latency-pop-body" id="latency-pop-metrics">${rows}</div>
          ${
            recom
              ? `<div class="latency-pop-reco ${recom.isActive ? "reco-active" : ""}" id="latency-pop-reco">
                  ${
                    recom.isActive
                      ? "✔ Negotiated buffer matches this profile."
                      : `💡 Device negotiated ${measuredFrames} frames — closest: <b>${escapeHtml(recom.label)}</b>.`
                  }
                </div>`
              : ""
          }
          <div class="latency-pop-tip">
            <span id="latency-pop-tip-text">${
              stalled
                ? "⚠️ Audio clock stalled — play a note to re-lock."
                : l.pendingRestart
                  ? "🔄 Saved — buffer profile applies on next launch (no audio restart needed)."
                  : "🔹 Real latency = base buffer + OS output buffer."
            }</span>
          </div>

          <!-- MEASURED KEY-TO-SOUND -->
          <div class="latency-device-section" id="latency-inputs-section">
            <div class="latency-profile-title">🎹 KEY-TO-SOUND (MEASURED)</div>
            <div class="latency-pop-body">
              ${keyRow("MIDI key → sound", "midi")}
              ${keyRow("On-screen key → sound", "touch")}
              ${keyRow("QWERTY key → sound", "qwerty")}
            </div>
            <div class="latency-pop-reco">
              🎚 input delivery + JS dispatch + audio output path. Play the input you want measured.
            </div>
          </div>

          ${nativeSection}

          <!-- ACOUSTIC LOOPBACK BENCH -->
          <div class="latency-device-section" id="latency-loopback-section">
            <div class="latency-profile-title">🔊 ACOUSTIC LOOPBACK TEST</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-loopback" title="Plays clicks on the speaker and times when the microphone hears them. Speaker ON (~70% volume), headphones unplugged, quiet room.">
                <span>⚡ RUN SPEAKER→MIC TEST (~5s)</span>
              </button>
            </div>
            <div class="cache-usage-row" id="latency-loopback-status">Measures the REAL output path end to end.</div>
            <div class="latency-pop-reco">
              🔊 Result includes ~5–20 ms mic input depth on top of speaker latency.
            </div>
          </div>

          <!-- Audio Output Device -->
          <div class="latency-device-section" id="latency-device-section">
            <div class="latency-profile-title">🔈 AUDIO OUTPUT DEVICE</div>
            <select class="latency-device-select" id="latency-device-select">
              <option value="">Default</option>
            </select>
            <div class="latency-pop-reco">
              🔌 Select USB audio interface or wired output.
              ⚠️ Never use Bluetooth for live keyboards.
            </div>
          </div>

          <!-- Binaural Monitor -->
          <div class="latency-device-section" id="latency-spatial-section">
            <div class="latency-profile-title">🎧 BINAURAL MONITOR</div>
            <select class="latency-device-select" id="latency-spatial-select">
              <option value="off" selected>OFF (Dry Signal)</option>
            </select>
            <div class="latency-pop-reco">
              🎧 HRTF 3D spatial for headphones. Best with wired IEMs.
            </div>
          </div>
        </div>

        <!-- COLUMN 2: CONTROLLER & PERFORMANCE -->
        <div class="latency-pop-col">
          <!-- MIDI OUT & SYNC -->
          <div class="latency-device-section" id="latency-midi-section">
            <div class="latency-profile-title">🔌 MIDI OUT & SYNC</div>
            <div class="midi-out-popover-widget">
              <div class="midi-out-row">
                <label for="latency-midi-out-select" class="midi-out-label">
                  <span>OUTPUT PORTS:</span>
                  <span class="midi-out-subhint">Ctrl+Click for multi</span>
                </label>
                <select id="latency-midi-out-select" class="midi-out-select" title="Select MIDI Output Port(s)" multiple>
                  ${
                    midiManager.getMidiOutputList().length > 0
                      ? midiManager
                          .getMidiOutputList()
                          .map(
                            (o) =>
                              `<option value="${escapeAttr(o.id)}" ${midiManager.getSelectedMidiOutputs().some((s) => s.id === o.id) ? "selected" : ""}>${escapeHtml(o.name)}</option>`,
                          )
                          .join("")
                      : `<option value="" disabled>(No MIDI outputs detected)</option>`
                  }
                </select>
              </div>
              <div class="midi-out-controls-row">
                <div class="midi-out-row">
                  <label for="latency-midi-channel" class="midi-out-label">CHANNEL:</label>
                  <select id="latency-midi-channel" class="midi-out-select">
                    ${Array.from({ length: 16 }, (_, i) => `<option value="${escapeAttr(i)}" ${i === 0 ? "selected" : ""}>Ch ${i + 1}</option>`).join("")}
                  </select>
                </div>
                <div class="midi-out-row">
                  <label class="midi-out-label">CLOCK SYNC:</label>
                  <div class="midi-out-sync-row">
                    <button class="midi-clock-btn ${midiOutManager.clockRunning ? "active" : ""}" id="latency-btn-midi-clock" title="Toggle MIDI Clock Sync (Start/Stop sends MIDI Start/Stop)">
                      <span class="clock-led"></span>
                      <span>CLK</span>
                    </button>
                    <span class="midi-clock-bpm" id="latency-midi-clock-bpm">${this.bpm} BPM</span>
                  </div>
                </div>
              </div>
              <div class="midi-out-status ${midiManager.getSelectedMidiOutputs().length > 0 ? "has-output" : ""}" id="latency-midi-status">
                ${
                  midiManager.getSelectedMidiOutputs().length > 0
                    ? midiManager
                        .getSelectedMidiOutputs()
                        .map((o) => escapeHtml(o.name))
                        .join(", ")
                    : "No output selected"
                }
              </div>
            </div>
          </div>

          <!-- PERFORMANCE SETTINGS -->
          <div class="latency-device-section" id="latency-settings-section">
            <div class="latency-profile-title">⚙️ PERFORMANCE SETTINGS</div>
            <div class="settings-grid">
              <label class="settings-row">
                <span class="settings-label">Sustain Hold</span>
                <input type="range" class="settings-slider" id="settings-sustain-hold" min="3" max="30" step="1" value="${multiLayerEngine.settings.sustainHoldSec}">
                <span class="settings-val" id="settings-sustain-hold-val">${multiLayerEngine.settings.sustainHoldSec}s</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Sustain Tone</span>
                <input type="range" class="settings-slider" id="settings-sustain-decay" min="0.5" max="8" step="0.1" value="${multiLayerEngine.settings.sustainDecayTau}">
                <span class="settings-val" id="settings-sustain-decay-val">${(typeof multiLayerEngine.settings?.sustainDecayTau === "number" ? multiLayerEngine.settings.sustainDecayTau : 2.5).toFixed(1)}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Held Note Max</span>
                <input type="range" class="settings-slider" id="settings-held-note" min="2" max="60" step="1" value="${multiLayerEngine.settings.heldNoteSec}">
                <span class="settings-val" id="settings-held-note-val">${multiLayerEngine.settings.heldNoteSec}s</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Polyphony Cap</span>
                <input type="range" class="settings-slider" id="settings-polyphony" min="16" max="128" step="16" value="${multiLayerEngine.settings.polyphonyCap}">
                <span class="settings-val" id="settings-polyphony-val">${multiLayerEngine.settings.polyphonyCap}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Velocity</span>
                <input type="range" class="settings-slider" id="settings-velocity" min="1" max="127" step="1" value="${multiLayerEngine.settings.defaultVelocity}">
                <span class="settings-val" id="settings-velocity-val">${multiLayerEngine.settings.defaultVelocity}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Octave</span>
                <input type="range" class="settings-slider" id="settings-octave" min="1" max="7" step="1" value="${multiLayerEngine.settings.defaultOctave}">
                <span class="settings-val" id="settings-octave-val">C${multiLayerEngine.settings.defaultOctave}</span>
              </label>
              <label class="settings-row">
                <span class="settings-label">Theme</span>
                <select class="latency-device-select settings-select" id="settings-theme">
                  <option value="dark" ${multiLayerEngine.settings.theme === "dark" ? "selected" : ""}>Dark</option>
                  <option value="light" ${multiLayerEngine.settings.theme === "light" ? "selected" : ""}>Light</option>
                </select>
              </label>
              <label class="settings-row">
                <span class="settings-label">Restore Tab</span>
                <input type="checkbox" class="settings-check" id="settings-tab-restore" ${multiLayerEngine.settings.tabRestore ? "checked" : ""}>
              </label>
            </div>
            <div class="latency-pop-reco">
              💾 Settings save instantly and persist across sessions.
            </div>
          </div>

          <!-- MAINTENANCE: SAMPLE CACHE -->
          <div class="latency-device-section" id="latency-maintenance-section">
            <div class="latency-profile-title">🧹 MAINTENANCE</div>
            <div class="cache-maint-row">
              <button class="midi-clock-btn cache-clear-btn" id="latency-btn-clear-cache" title="Wipe the persistent sample cache (IndexedDB). Use if sounds go silent after long use — corrupted cached samples are healed automatically, but a full wipe forces a clean refetch.">
                <span>🗑 CLEAR SAMPLE CACHE</span>
              </button>
            </div>
            <div class="cache-usage-row" id="cache-usage-row">Checking cache usage…</div>
            <div class="latency-pop-reco">
              🛠 Fixes silent presets & clips without reinstalling.
            </div>
          </div>
        </div>
      </div>
    `;

    pop.style.position = "fixed";
    pop.style.top = `${rect.bottom + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 868, (window.innerWidth - 860) / 2))}px`;
    pop.style.zIndex = "10000";

    pop.addEventListener("click", (e) => e.stopPropagation());

    document.body.appendChild(pop);

    pop.querySelectorAll(".latency-prof-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const prof = btn.getAttribute("data-profile");
        if (prof) {
          audioCore.setLatencyProfile(prof);
          const newL = audioCore.measureLatency();
          this._renderLatencyPopover(newL, this._latencySmoothed);
        }
      });
    });

    pop.querySelector("#hud-latency-close")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._closeLatencyPopover();
    });

    // Acoustic loopback bench: real speaker→mic measurement of the output path.
    const loopBtn = pop.querySelector("#latency-btn-loopback");
    loopBtn?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const statusRow = pop.querySelector("#latency-loopback-status");
      if (statusRow)
        statusRow.innerText = "Starting… speaker ON, headphones unplugged.";
      loopBtn.disabled = true;
      const result = await runLoopbackBench({
        ctx: audioCore.ctx,
        onStatus: (m) => {
          if (statusRow) statusRow.innerText = m;
        },
      });
      loopBtn.disabled = false;
      if (statusRow) {
        statusRow.innerText = result.ok
          ? `✔ Loopback ${result.loopbackMs} ms median (spread ${result.spreadMs} ms, heard ${result.matched}/${result.clicks}). Speaker path ≈ ${Math.max(1, result.loopbackMs - 20)}–${Math.max(1, result.loopbackMs - 5)} ms.`
          : `✖ ${result.error}`;
      }
    });

    // Native Oboe bridge toggle. Lives here because APK launches carry no
    // query string - ?bridge=1 only works for dev/browser launches.
    pop
      .querySelector("#latency-btn-native-enable")
      ?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        btn.disabled = true;
        await audioCore.outputBridge.retryEnable();
        if (!pop.isConnected) return;
        const newL = audioCore.measureLatency();
        this._renderLatencyPopover(newL, this._latencySmoothed, true);
      });
    pop
      .querySelector("#latency-btn-native-disable")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        audioCore.outputBridge.disable();
        const newL = audioCore.measureLatency();
        this._renderLatencyPopover(newL, this._latencySmoothed, true);
      });

    // Sample cache maintenance: live usage readout + full IndexedDB wipe.
    const usageRow = pop.querySelector("#cache-usage-row");
    if (usageRow) {
      sampleCache.getStorageUsage().then((u) => {
        if (!usageRow.isConnected) return;
        const mb = ((u?.usageBytes || 0) / (1024 * 1024)).toFixed(1);
        const quotaMb = ((u?.quotaBytes || 0) / (1024 * 1024)).toFixed(0);
        usageRow.textContent = `Cache: ${mb} MB used of ${quotaMb} MB quota`;
      });
    }
    pop
      .querySelector("#latency-btn-clear-cache")
      ?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        btn.disabled = true;
        if (usageRow) usageRow.textContent = "Clearing cache…";
        try {
          await sampleCache.clearCache();
          if (
            typeof multiLayerEngine?.pcmEngine?.resetDecodedBuffers ===
            "function"
          ) {
            multiLayerEngine.pcmEngine.resetDecodedBuffers();
          }
          if (usageRow)
            usageRow.textContent =
              "✔ Cache cleared — sounds reload fresh on next preset select.";
        } catch (err) {
          if (usageRow)
            usageRow.textContent = "⚠ Cache clear failed — try again.";
        } finally {
          btn.disabled = false;
        }
      });

    // Populate output device list
    const deviceSelect = pop.querySelector("#latency-device-select");
    if (deviceSelect && audioCore.enumerateOutputDevices) {
      const currentSink = audioCore.currentSinkId;
      audioCore.enumerateOutputDevices().then((devices) => {
        if (!devices.length || !deviceSelect.isConnected) return;
        deviceSelect.innerHTML =
          `<option value="">Default</option>` +
          devices
            .map(
              (d) =>
                `<option value="${escapeAttr(d.deviceId)}" ${d.deviceId === currentSink ? "selected" : ""}>${escapeHtml(d.label || "Speaker " + d.deviceId.slice(0, 6))}</option>`,
            )
            .join("");
      });
      deviceSelect.addEventListener("change", (e) => {
        e.stopPropagation();
        audioCore.setSinkId(deviceSelect.value);
      });
    }

    // Populate spatial environment list
    const spatialSelect = pop.querySelector("#latency-spatial-select");
    if (spatialSelect && audioCore.getSpatialEnvironments) {
      const envs = audioCore.getSpatialEnvironments();
      const currentEnv = audioCore.getCurrentSpatialEnv();
      if (envs.length) {
        spatialSelect.innerHTML = envs
          .map(
            (env) =>
              `<option value="${escapeAttr(env.id)}" ${env.id === currentEnv ? "selected" : ""}>${escapeHtml(env.name)}</option>`,
          )
          .join("");
      }
      spatialSelect.addEventListener("change", (e) => {
        e.stopPropagation();
        audioCore.setSpatialEnvironment(spatialSelect.value);
      });
    }

    // MIDI OUT popover controls
    const midiOutSelectPop = pop.querySelector("#latency-midi-out-select");
    midiOutSelectPop?.addEventListener("change", (e) => {
      e.stopPropagation();
      const selected = Array.from(e.target.selectedOptions)
        .map((o) => o.value)
        .filter(Boolean);
      midiManager.clearMidiOutputs();
      selected.forEach((id, i) => midiManager.selectMidiOutput(id, i > 0));
      const statusEl = pop.querySelector("#latency-midi-status");
      if (statusEl) {
        const hasOut = midiManager.getSelectedMidiOutputs().length > 0;
        statusEl.textContent = hasOut
          ? midiManager
              .getSelectedMidiOutputs()
              .map((o) => escapeHtml(o.name))
              .join(", ")
          : "No output selected";
        statusEl.classList.toggle("has-output", hasOut);
      }
    });

    const midiChannelSelectPop = pop.querySelector("#latency-midi-channel");
    if (midiChannelSelectPop) {
      midiChannelSelectPop.value = String(midiOutManager.channel || 0);
      midiChannelSelectPop.addEventListener("change", (e) => {
        e.stopPropagation();
        midiOutManager.channel = parseInt(e.target.value, 10) || 0;
      });
    }

    const midiClockBtn = pop.querySelector("#latency-btn-midi-clock");
    midiClockBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (midiOutManager.clockRunning) {
        midiOutManager.stopClock();
      } else {
        midiOutManager.startClock(this.bpm);
      }
      this.syncToolsIndicator();
      midiClockBtn.classList.toggle("active", midiOutManager.clockRunning);
    });

    // Settings sliders
    const bindSlider = (id, valId, key, fmt) => {
      const slider = pop.querySelector(`#${id}`);
      const valEl = pop.querySelector(`#${valId}`);
      if (!slider) return;
      slider.addEventListener("input", (e) => {
        const v = parseFloat(e.target.value);
        multiLayerEngine.updateSetting(key, v);
        if (valEl) valEl.textContent = fmt(v);
      });
    };
    bindSlider(
      "settings-sustain-hold",
      "settings-sustain-hold-val",
      "sustainHoldSec",
      (v) => `${v}s`,
    );
    bindSlider(
      "settings-sustain-decay",
      "settings-sustain-decay-val",
      "sustainDecayTau",
      (v) => v.toFixed(1),
    );
    bindSlider(
      "settings-held-note",
      "settings-held-note-val",
      "heldNoteSec",
      (v) => `${v}s`,
    );
    bindSlider(
      "settings-polyphony",
      "settings-polyphony-val",
      "polyphonyCap",
      (v) => `${v}`,
    );
    bindSlider(
      "settings-velocity",
      "settings-velocity-val",
      "defaultVelocity",
      (v) => `${v}`,
    );
    bindSlider(
      "settings-octave",
      "settings-octave-val",
      "defaultOctave",
      (v) => `C${v}`,
    );

    // Theme select
    const themeSelect = pop.querySelector("#settings-theme");
    if (themeSelect) {
      themeSelect.addEventListener("change", (e) => {
        e.stopPropagation();
        multiLayerEngine.updateSetting("theme", e.target.value);
      });
    }

    // Tab restore checkbox
    const tabRestoreCheck = pop.querySelector("#settings-tab-restore");
    if (tabRestoreCheck) {
      tabRestoreCheck.addEventListener("change", (e) => {
        e.stopPropagation();
        multiLayerEngine.updateSetting("tabRestore", e.target.checked);
      });
    }
  }

  _closeLatencyPopover() {
    const pop = document.getElementById("hud-latency-popover");
    if (pop) pop.remove();
  }
}

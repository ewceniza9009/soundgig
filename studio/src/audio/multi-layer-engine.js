/**
 * Workstation Multi-Layer (COMBI) & Triton Program Sound Engine
 * Driven by NativePcmEngine with pre-decoded RAM AudioBuffers for TRUE 0.00ms touch-to-sound latency.
 * Stacks up to 4 simultaneous genuine 24-bit PCM instrument layers on every keypress
 * with independent volume faders, octave transpositions, and Korg IFX/MFX effects.
 */

import {
  NativePcmEngine,
  getInstrumentTrimGain,
  INST_ALIASES,
} from "./native-pcm-engine.js";
import { audioCore } from "./audio-core.js";
import { synthEngine, INSTRUMENT_PATCHES } from "./synth-engine.js";
import {
  tritonVaEngine,
  TritonVirtualAnalogEngine,
} from "./triton-va-engine.js";
import {
  getTritonProgramById,
  getTritonBankName,
  getTritonPcmEntries,
  getTritonVaPrograms,
} from "../triton/combi-timbres.js";
import { SynthWorkletNode } from "./worklet/synth-worklet-node.js";
import { PcmWorkletNode } from "./worklet/pcm-worklet-node.js";
import { HD_SOUNDBANKS, isPadSound } from "./soundbanks.js";
import { midiOutManager } from "../midi/midi-out.js";
import { registerBudgetProvider, onMemoryEvict } from "./memory-manager.js";
import { rustBridge } from "./rust-native-bridge.js";

export { HD_SOUNDBANKS, isPadSound };

export const MAX_COMBI_LAYERS = 8;

// Unified combi timbre catalog: HD workstation banks + every Triton tab bank
// (M1/PCM programs resolve to a real PCM/SFX instrument, VA programs route to
// their genuine Triton VA oscillator voice). Kept here so the engine and the
// picker UI read from one source of truth.
export const COMBI_TIMBRES = (() => {
  const out = [];
  const seenValues = new Set();
  const seenNames = new Set();

  Object.values(HD_SOUNDBANKS).forEach((inst) => {
    if (seenValues.has(inst.id)) return;
    seenValues.add(inst.id);
    seenNames.add(inst.name.toLowerCase());
    out.push({
      value: inst.id,
      name: inst.name,
      category: inst.category,
      bank: "PCM WORKSTATION",
      kind: "pcm",
      code: "",
    });
  });
  getTritonPcmEntries().forEach((entry) => {
    if (HD_SOUNDBANKS[entry.instKey] || seenValues.has(entry.instKey)) return;
    const nameKey = entry.name.toLowerCase();
    if (seenNames.has(nameKey)) return;
    seenValues.add(entry.instKey);
    seenNames.add(nameKey);
    out.push({
      value: entry.instKey,
      name: entry.name,
      category: entry.category,
      bank: getTritonBankName(entry.bank),
      kind: "pcm",
      code: entry.id,
    });
  });
  getTritonVaPrograms().forEach((prog) => {
    const val = "va:" + prog.id;
    if (seenValues.has(val)) return;
    const nameKey = prog.name.toLowerCase();
    if (seenNames.has(nameKey)) return;
    seenValues.add(val);
    seenNames.add(nameKey);
    out.push({
      value: val,
      name: prog.name,
      category: prog.category || "VA Synth",
      bank: getTritonBankName(prog.bank),
      kind: "va",
      code: prog.id,
    });
  });
  // Picker order: the playable singles (pianos, keys, strings, brass,
  // woodwinds, mallets, organs, voices) come FIRST and the EDM/FX/percussion
  // banks come LAST. The combi picker shows the first 60 rows with no search
  // query — the old map order (Animal/Bloom EDM spread first in
  // HD_SOUNDBANKS) swarmed it with EDM entries and buried the sax/vibes-style
  // singles past the cap (measured complaint).
  const CATEGORY_ORDER = [
    "Acoustic Piano",
    "Electric Piano",
    "Organ",
    "Organ & Bass",
    "Organ & Pad",
    "Strings",
    "Strings & Choir",
    "Brass",
    "Woodwind",
    "Guitar",
    "Bells & Mallet",
    "Bells & Pad",
    "Bass & Sub",
    "Synth Pad",
    "Synth",
    "Human Voices",
    "VA Synth",
  ];
  const rank = (cat) => {
    const i = CATEGORY_ORDER.indexOf(cat);
    return i === -1 ? CATEGORY_ORDER.length : i;
  };
  out.sort((a, b) => rank(a.category) - rank(b.category));
  return out;
})();

export function getTimbreDisplayName(instKey, fallbackName = "") {
  if (!instKey) return fallbackName || "Select Timbre";
  if (instKey === "current_stack") return "Follow Current Stack";
  const found = COMBI_TIMBRES.find((t) => t.value === instKey);
  if (found && found.name) return found.name;
  if (typeof instKey === "string" && instKey.startsWith("va:")) {
    const progId = instKey.slice(3);
    const prog = getTritonProgramById(progId);
    if (prog && prog.name) return prog.name;
  }
  const aliased = INST_ALIASES?.[instKey] || instKey;
  if (HD_SOUNDBANKS[aliased]?.name) return HD_SOUNDBANKS[aliased].name;
  if (HD_SOUNDBANKS[instKey]?.name) return HD_SOUNDBANKS[instKey].name;
  return fallbackName || instKey;
}

const USER_BANK_REGISTRY = new Map();

export function getUserBanks() {
  return Array.from(USER_BANK_REGISTRY.values());
}

export function registerUserBank(entry) {
  if (!entry || typeof entry.id !== "string" || !entry.id.startsWith("user_")) {
    return null;
  }
  const id = entry.id.trim();
  const name = String(entry.name || id.replace(/^user_/, "").replace(/_/g, " ")).trim();
  const category = "User Imported";
  const record = { id, name, category };
  USER_BANK_REGISTRY.set(id, record);
  HD_SOUNDBANKS[id] = record;

  const existingIdx = COMBI_TIMBRES.findIndex((t) => t.value === id);
  const timbre = {
    value: id,
    name,
    category,
    bank: "USER",
    kind: "pcm",
    code: id,
  };
  if (existingIdx >= 0) {
    COMBI_TIMBRES[existingIdx] = timbre;
  } else {
    COMBI_TIMBRES.unshift(timbre);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sg-user-banks-changed", { detail: { banks: getUserBanks() } }));
  }
  return record;
}

export function unregisterUserBank(id) {
  if (!id || !id.startsWith("user_")) return false;
  const existed = USER_BANK_REGISTRY.delete(id);
  delete HD_SOUNDBANKS[id];
  const idx = COMBI_TIMBRES.findIndex((t) => t.value === id);
  if (idx >= 0) {
    COMBI_TIMBRES.splice(idx, 1);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sg-user-banks-changed", { detail: { banks: getUserBanks() } }));
  }
  return existed || idx >= 0;
}

/**
 * Default master-chain FX preset per combi id — used when the combi object
 * has no fxPreset of its own. MEASURED FIX: 52 of 56 combis had no fxPreset,
 * so applyPreset(null) fell to the default rack state and the WORKSTATION
 * DEVICE RACK looked identical for nearly every preset switch. This map gives
 * each stack a master FX character matching its genre.
 */
export const DEFAULT_COMBI_FX_PRESETS = {
  synthesizer_you_surf: "synthesizer_you_surf",
  synthesizer_you_pad: "synthesizer_you_pad",
  synthesizer_you: "synthesizer_you_pad",
  animal_festival_stack: "dub_space_echo",
  bloom_future_bass_stack: "juno_synth_pad",
  whitney_ballad: "whitney_ballad",
  ballad_master: "foster_ballad",
  celestial_worship: "shimmer_ethereal",
  m1_90s_house: "rnb_ep",
  clean_electric_piano: "dx7_ep1",
  smooth_rnb: "rnb_ep",
  neo_soul_chill: "rnb_ep",
  lofi_vinyl_ep: "lofi_vinyl_tape",
  gospel_praise: "rooftop_cathedral",
  ambient_space: "shimmer_ethereal",
  stadium_synth: "synth_lead",
  hard_rock_shred: "shreddage_lead_guitar",
  smooth_latin_jazz: "rnb_ep",
  synthwave_80s_drive: "juno_synth_pad",
  acoustic_cafe_lounge: "lofi_vinyl_tape",
  vintage_funk_fusion: "funk_auto_wah",
  power_ballad_1989: "foster_ballad",
  gospel_cathedral: "rooftop_cathedral",
  cyberpunk_arena: "dub_space_echo",
  cinematic_symphony: "warm_strings",
  chicago_blues_rock: "rock_lead",
  tokyo_city_pop: "dx7_ep1",
  neo_classical_ambient: "shimmer_ethereal",
  acid_jazz_groove: "m1_organ",
  jazz_funk_soul: "funk_auto_wah",
  bossa_nova_sunset: "m1_universe",
  sun_rai_street: "triton_ep",
  acid_jazz_afterhours: "m1_organ",
  smooth_jazz_radio: "rnb_ep",
  funk_brothers: "funk_auto_wah",
  soul_train_70s: "slapback_vocal",
  lofi_study_beats: "lofi_vinyl_tape",
  gospel_shout: "rooftop_cathedral",
  yamaha_cfx_stage: "triton_dyno_ep",
  sweet_soprano_ballad: "whitney_ballad",
  unplugged_morning: "m1_fresh_air",
  sunday_pipe_praise: "rooftop_cathedral",
  yacht_rock_79: "whitney_ballad",
  shreddage_arena: "shreddage_lead_guitar",
  final_countdown: "synth_lead",
  europe_ambient: "shimmer_ethereal",
  afro_cuban_congas: "reggae_dub",
  analog_synth_drum_space: "dub_space_echo",
  studio_acoustic_kit: "gated_snare_room",
  korg_01w_dyno_dx: "dx7_ep1",
  korg_01w_dyno_sbell: "shimmer_ethereal",
  korg_01w_dyno_pad: "warm_strings",
  korg_90s_piano_dream: "foster_ballad",
  korg_audiolounge_affair: "dx7_ep1",
  korg_crystal_affair: "shimmer_ethereal",
  versace_dx7_ballad: "dx7_ep1",
  versace_live_split: "dx7_ep1",
  true_83_ballad_stack: "warm_strings",
  locked_out_heaven_stack: "locked_out_heaven",
  locked_out_heaven_split: "locked_out_heaven",
};

export const COMBI_PRESETS = {
  rnb_ballad_one_last_cry: {
    id: "rnb_ballad_one_last_cry",
    name: "90s R&B Ballad Grand (One Last Cry)",
    category: "Signature Ballad",
    layers: [
      {
        id: 0,
        name: "Concert Grand Core",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Roland SA Bright Tine",
        inst: "roland_bright_ep",
        fx: "analog_juno_chorus",
        gain: 0.38,
        pan: 0.05,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "SC-55 Silky Warm Pad",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.28,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Sub Bass Foundation",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.5,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  sunday_worship_shimmer_piano: {
    id: "sunday_worship_shimmer_piano",
    name: "Sunday Keys Shimmer Grand",
    category: "Worship Keys",
    layers: [
      {
        id: 0,
        name: "Stage Grand Piano",
        inst: "stereo_grand_piano",
        fx: "worship_shimmer",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Warm Pad Swell",
        inst: "roland_sc55_warm_pad",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Angelic Choir",
        inst: "roland_u20_choir",
        fx: "clean",
        gain: 0.4,
        pan: 0,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Analog Worship Sub Bass",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  sunday_worship_ambient_cloud: {
    id: "sunday_worship_ambient_cloud",
    name: "Ambient Cloud Pad",
    category: "Worship Keys",
    layers: [
      {
        id: 0,
        name: "Fantasia Bell Swell",
        inst: "roland_d50_fantasia",
        fx: "shimmer_ethereal",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Analog Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.6,
        pan: 0.2,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Warm Sub Pad",
        inst: "synth_pad_1",
        fx: "clean",
        gain: 0.75,
        pan: -0.2,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Sub Bass Foundation",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  sunday_worship_pulse_lead: {
    id: "sunday_worship_pulse_lead",
    name: "Modern Worship Pulse",
    category: "Worship Keys",
    layers: [
      {
        id: 0,
        name: "Bright DX EP",
        inst: "roland_bright_ep",
        fx: "delay_pingpong",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Staccato Pluck",
        inst: "sc55_synth_brass",
        fx: "clean",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 60,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Huge Reverb Strings",
        inst: "string_ensemble_1",
        fx: "worship_shimmer",
        gain: 0.5,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Analog Sub Bass",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  roland_d50_masterpiece: {
    id: "roland_d50_masterpiece",
    name: "Roland D-50 Masterpiece Stack",
    category: "Roland Legendary Signature",
    layers: [
      {
        id: 0,
        name: "D-50 Fantasia Bell/Pad",
        inst: "roland_d50_fantasia",
        fx: "chorus_lush",
        gain: 0.95,
        pan: -0.1,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "SC-55 Warm Pad Swell",
        inst: "roland_sc55_warm_pad",
        fx: "analog_juno_chorus",
        gain: 0.7,
        pan: 0.1,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "SC-55 Space Voice Ambience",
        inst: "roland_space_voice",
        fx: "slapback_vocal",
        gain: 0.6,
        pan: 0,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "SC-55 Punchy Finger Bass",
        inst: "roland_sc55_finger_bass",
        fx: "tape_sat_master",
        gain: 0.9,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  roland_ballad_power_ep: {
    id: "roland_ballad_power_ep",
    name: "Roland 90s Ballad Power EP",
    category: "Roland Legendary Signature",
    layers: [
      {
        id: 0,
        name: "Roland SA Bright E.Piano",
        inst: "roland_bright_ep",
        fx: "chorus_lush",
        gain: 0.95,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "U-20 Airy Vocal Choir",
        inst: "roland_u20_choir",
        fx: "slapback_vocal",
        gain: 0.65,
        pan: 0.15,
        oct: 0,
        minVel: 15,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "SC-55 Warm String Pad",
        inst: "roland_sc55_warm_pad",
        fx: "analog_juno_chorus",
        gain: 0.55,
        pan: -0.15,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Triton Stereo Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.5,
        pan: 0,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  roland_cyberpunk_soundtrack: {
    id: "roland_cyberpunk_soundtrack",
    name: "Roland Cyberpunk Soundtrack Stack",
    category: "Roland Legendary Signature",
    layers: [
      {
        id: 0,
        name: "MV-30 Shimmer Metal Pad",
        inst: "roland_metal_pad",
        fx: "chorus_lush",
        gain: 0.9,
        pan: -0.1,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Jupiter Synth Brass",
        inst: "roland_synth_brass",
        fx: "clean",
        gain: 0.85,
        pan: 0.1,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "SC-55 Space Voice",
        inst: "roland_space_voice",
        fx: "analog_juno_chorus",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "SC-55 Orchestra Hit Velocity Stab",
        inst: "roland_orchestra_hit",
        fx: "gated_cannon",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 95,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  roland_enigma_chillout: {
    id: "roland_enigma_chillout",
    name: "Roland Enigma Ambient Chillout",
    category: "Roland Legendary Signature",
    layers: [
      {
        id: 0,
        name: "U-20 Breathy Shakuhachi",
        inst: "roland_u20_shakuhachi",
        fx: "slapback_vocal",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "D-50 Celestial Bell Shimmer",
        inst: "roland_d50_fantasia",
        fx: "chorus_lush",
        gain: 0.7,
        pan: 0.2,
        oct: 1,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "SC-55 Warm Pad Background",
        inst: "roland_sc55_warm_pad",
        fx: "analog_juno_chorus",
        gain: 0.6,
        pan: -0.2,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "SC-55 Finger Bass Foundation",
        inst: "roland_sc55_finger_bass",
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  synthesizer_you_surf: {
    id: "synthesizer_you_surf",
    name: "Synthesizer You - 80s Surf & Beach Rock Stack",
    category: "Synthesizer You Signature",
    layers: [
      {
        id: 0,
        name: "Strat Clean Lead (Spring Drip)",
        inst: "electric_guitar_clean",
        fx: "spring_surf",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Juno Stereo Synth Pad",
        inst: "m1_universe",
        fx: "analog_juno_chorus",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Analog Synth Bass (Tape Sat)",
        inst: "synth_bass_1",
        fx: "tape_sat_master",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "80s Shimmer Tine EP",
        inst: "electric_piano_2",
        fx: "chorus_lush",
        gain: 0.45,
        pan: 0.08,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  synthesizer_you_pad: {
    id: "synthesizer_you_pad",
    name: "Synthesizer You - Lush Juno & Vocal Pad Stack",
    category: "Synthesizer You Signature",
    layers: [
      {
        id: 0,
        name: "Juno Analog Poly Synth",
        inst: "m1_universe",
        fx: "analog_juno_chorus",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Lush Vocal Choir Pad",
        inst: "choir_aahs",
        fx: "reverb_hall",
        gain: 0.58,
        pan: 0.06,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Warm Analog Strings Bed",
        inst: "string_ensemble_1",
        fx: "chorus_lush",
        gain: 0.55,
        pan: -0.06,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Korg M1 Fresh Air Shimmer",
        inst: "m1_fresh_air",
        fx: "spring_surf",
        gain: 0.5,
        pan: 0,
        oct: 1,
        minVel: 60,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  animal_festival_stack: {
    id: "animal_festival_stack",
    name: "Stadium EDM Anthems (Festival Pluck + Saw Lead + Sub)",
    category: "Electronic Stage",
    layers: [
      {
        id: 0,
        name: "Festival Drop Pluck 1",
        inst: "animal_drop_pluck_1",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Stadium SuperSaw Stack",
        inst: "sf_x5d_layersynth",
        fx: "reverb_hall",
        gain: 0.72,
        pan: 0,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Club Sub Bass Split",
        inst: "synth_bass_1",
        fx: "warm_eq",
        gain: 0.82,
        pan: 0,
        oct: -1,
        minNote: 21,
        maxNote: 59,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Stadium Bounce Lead",
        inst: "animal_bounce_lead",
        fx: "clean",
        gain: 0.6,
        pan: 0.05,
        oct: 1,
        minVel: 60,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  bloom_future_bass_stack: {
    id: "bloom_future_bass_stack",
    name: "Modern Future Pop (Vocal Lead + Lush Saw + Warm Pad + Reese)",
    category: "Modern Pop / Synth",
    layers: [
      {
        id: 0,
        name: "Future Pop Lead - Pure",
        inst: "bloom_closer_lead",
        fx: "reverb_hall",
        gain: 0.95,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Future Pop Lead - Wide",
        inst: "bloom_inside_out_lead",
        fx: "stereo_chorus",
        gain: 0.85,
        pan: 0.05,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Ambient Dream Pad",
        inst: "bloom_paris_pad",
        fx: "clean",
        gain: 0.8,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Reese Sub Bass",
        inst: "bloom_breakdown_bass",
        fx: "warm_eq",
        gain: 0.9,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  whitney_ballad: {
    id: "whitney_ballad",
    name: "Whitney 1992 - I Have Nothing (Foster Rig)",
    category: "Power Ballad",
    layers: [
      {
        id: 0,
        name: "David Foster Concert Grand",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Hollywood Warm Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Dyno 80s Bell Tine (Foster Ding)",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.5,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Foster Shimmer Chime (+12)",
        inst: "electric_piano_1",
        fx: "reverb_hall",
        gain: 0.4,
        pan: -0.05,
        oct: 1,
        minVel: 75,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  ballad_master: {
    id: "ballad_master",
    name: "Ballad Master (Synthage + Triton Strings + Tine)",
    category: "Worship / Ballad",
    layers: [
      {
        id: 0,
        name: "Velo Piano Grand",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Triton Full Strings",
        inst: "eos_jp_strings",
        fx: "clean",
        gain: 0.65,
        pan: -0.06,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 FM Bell Tine",
        inst: "abletunes_fm_piano",
        fx: "clean",
        gain: 0.55,
        pan: 0.06,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Shreddage Lead Guitar",
        inst: "distortion_guitar",
        fx: "tube_warm",
        gain: 0.75,
        pan: 0,
        oct: 0,
        minVel: 95,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  celestial_worship: {
    id: "celestial_worship",
    name: "Celestial Worship (Piano + Universe + Choir)",
    category: "Worship / Ambient",
    layers: [
      {
        id: 0,
        name: "Velo Piano Concert Grand",
        inst: "acoustic_grand_piano",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Triton Warm Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.65,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Korg M1 Ooh-Ahh Vocal Choir",
        inst: "choir_aahs",
        fx: "chorus_lush",
        gain: 0.75,
        pan: 0.05,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Dyno Bell Tine",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.45,
        pan: 0,
        oct: 1,
        minVel: 50,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  m1_90s_house: {
    id: "m1_90s_house",
    name: "90s House Anthem (M1 Piano 16' + Organ 2 + Strings)",
    category: "90s Dance / House",
    layers: [
      {
        id: 0,
        name: "Concert Grand Piano",
        inst: "acoustic_grand_piano",
        fx: "punch_comp",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "B3 Rock Organ (Bass)",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Symphony Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.55,
        pan: 0.05,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Moog Synth Bass",
        inst: "synth_bass_1",
        fx: "warm_eq",
        gain: 0.65,
        pan: -0.05,
        oct: -1,
        minVel: 75,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  clean_electric_piano: {
    id: "clean_electric_piano",
    name: "Clean Stage Electric Piano (Suit & Stage EP + Bell)",
    category: "Electric Piano",
    layers: [
      {
        id: 0,
        name: "Suit & Stage EP",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "FM Bell Tine",
        inst: "electric_piano_2",
        fx: "clean",
        gain: 0.45,
        pan: 0.05,
        oct: 0,
        minVel: 50,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Warm Soft Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.35,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Pocket Bass",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.65,
        pan: -0.05,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
    ],
  },
  smooth_rnb: {
    id: "smooth_rnb",
    name: "Smooth R&B Soul (Stage EP + Breathy Sax + Strings)",
    category: "R&B / Soul",
    layers: [
      {
        id: 0,
        name: "Suit & Stage EP",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Breathy Alto Sax",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Triton Stereo Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Punch Bass (Left)",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  rooftop_cathedral: {
    id: "rooftop_cathedral",
    name: "1985 DX7 E.Piano 1 (FM Bell + Dimension Chorus + Hall)",
    category: "Electric Piano",
    fxPreset: "rooftop_cathedral",
    layers: [
      {
        id: 0,
        name: "DX7 E.Piano 1 Bell",
        inst: "electric_piano_2",
        fx: "chorus_lush",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Studio FM DX7 Body",
        inst: "abletunes_fm_piano",
        fx: "reverb_hall",
        gain: 0.52,
        pan: 0.04,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Fantasia Bell Air",
        inst: "roland_d50_fantasia",
        fx: "chorus_vintage",
        gain: 0.28,
        pan: -0.05,
        oct: 1,
        minVel: 25,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Angelic String Shimmer",
        inst: "string_ensemble_1",
        fx: "reverb_plate",
        gain: 0.18,
        pan: 0.03,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  neo_soul_chill: {
    id: "neo_soul_chill",
    name: "Neo-Soul Chill (Studio Rhodes + Universe Pad + Nylon + Sub)",
    category: "R&B / Neo-Soul",
    layers: [
      {
        id: 0,
        name: "Studio DX7 FM / Stage Rhodes",
        inst: "abletunes_fm_piano",
        fx: "autopan_wide",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Celestial Universe Pad",
        inst: "m1_universe",
        fx: "reverb_hall",
        gain: 0.45,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Warm Nylon Comping Chords",
        inst: "acoustic_guitar_nylon",
        fx: "clean",
        gain: 0.7,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Moog Analog Sub Bass",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.75,
        pan: -0.05,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
    ],
  },
  reggae_bubble: {
    id: "reggae_bubble",
    name: "Kingston Bubble & Reggae Skank (B3 + Piano + Guitar)",
    category: "Reggae & Dub",
    fxPreset: "reggae_dub",
    layers: [
      {
        id: 0,
        name: "Percussive B3 Bubble Organ",
        inst: "drawbar_organ",
        fx: "rotary_fast",
        gain: 0.95,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Staccato Grand Chop",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 0.9,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Muted Clean Guitar Skank",
        inst: "electric_guitar_clean",
        fx: "punch_comp",
        gain: 0.7,
        pan: 0.1,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Dub Sub Bass",
        inst: "synth_bass_1",
        fx: "warm_eq",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  shimmer_worship_celestial: {
    id: "shimmer_worship_celestial",
    name: "Celestial Shimmer & Felt Upright (Octave Reverb)",
    category: "Worship & Ambient",
    fxPreset: "shimmer_ethereal",
    layers: [
      {
        id: 0,
        name: "Intimate Studio Upright",
        inst: "abletunes_upright_piano",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Ethereal Sweep Pad",
        inst: "eos_sweeppad",
        fx: "reverb_hall",
        gain: 0.72,
        pan: -0.08,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Crystal FM EP Sparkle",
        inst: "abletunes_fm_piano",
        fx: "clean",
        gain: 0.48,
        pan: 0.08,
        oct: 1,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Cathedral Choir Aahs",
        inst: "choir_aahs",
        fx: "chorus_lush",
        gain: 0.45,
        pan: 0,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  talkbox_funk_master: {
    id: "talkbox_funk_master",
    name: "Roger Troutman Talkbox Lead (Zapp & Roger)",
    category: "Funk & Groove",
    fxPreset: "talkbox_vocal",
    layers: [
      {
        id: 0,
        name: "Roger Talkbox Lead (Zapp)",
        inst: "va:A045",
        fx: "tube_warm",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Korg M1 Slap Bass",
        inst: "m1_slap_bass",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
      {
        id: 2,
        name: "Funky Clavinet D6",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.65,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
      {
        id: 3,
        name: "Fat Brass Horns",
        inst: "brass_section",
        fx: "air_eq",
        gain: 0.6,
        pan: -0.05,
        oct: 0,
        minVel: 60,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  lofi_vinyl_ep: {
    id: "lofi_vinyl_ep",
    name: "Lo-Fi Vintage Tape Rhodes (Vintage EP + Kalimba + Wow & Flutter)",
    category: "Lo-Fi & Vintage",
    layers: [
      {
        id: 0,
        name: "Vintage Stage Rhodes",
        inst: "rhodes_stage_mp3",
        fx: "lofi_vinyl",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Organic Kalimba Bell",
        inst: "kalimba",
        fx: "reverb_room",
        gain: 0.55,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Mellow Upright Bass",
        inst: "acoustic_bass",
        fx: "warm_eq",
        gain: 0.7,
        pan: -0.05,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
      {
        id: 3,
        name: "Vinyl String Pad",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.25,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  gospel_praise: {
    id: "gospel_praise",
    name: "Gospel Praise (Grand Piano + B3 Organ + Brass)",
    category: "Gospel & Praise",
    layers: [
      {
        id: 0,
        name: "Concert Grand",
        inst: "acoustic_grand_piano",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "B3 Rock Organ",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.75,
        pan: 0,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Triton Stereo Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Fat Brass Horns",
        inst: "brass_section",
        fx: "tube_warm",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 75,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  ambient_space: {
    id: "ambient_space",
    name: "Deep Space Ambient (Universe + Fresh Air + Choir)",
    category: "Ambient / Cinematic",
    layers: [
      {
        id: 0,
        name: "Triton Stereo Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.85,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Dyno Bell Chime",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.65,
        pan: 0,
        oct: 1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Korg M1 Ooh-Ahh Vocal Choir",
        inst: "choir_aahs",
        fx: "reverb_hall",
        gain: 0.8,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Warm Analog Space Pad",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  stadium_synth: {
    id: "stadium_synth",
    name: "80s Stadium Anthem (Fat Brass + Dyno EP + Bass)",
    category: "Pop & Synth",
    layers: [
      {
        id: 0,
        name: "Fat Brass",
        inst: "brass_section",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Dyno Tine EP",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Prodigy Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.75,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Triton Warm Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.5,
        pan: 0,
        oct: 1,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  hard_rock_shred: {
    id: "hard_rock_shred",
    name: "Hard Rock Shred (Distortion Lead + Overdrive + Bass)",
    category: "Rock / Metal",
    layers: [
      {
        id: 0,
        name: "Distortion Guitar Lead",
        inst: "distortion_guitar",
        fx: "tube_lead",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Heavy Overdrive Rhythm",
        inst: "overdriven_guitar",
        fx: "tube_warm",
        gain: 0.8,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Punch Rock Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "B3 Rock Organ Pad",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.6,
        pan: 0,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  smooth_latin_jazz: {
    id: "smooth_latin_jazz",
    name: "Smooth Latin Jazz (Nylon Guitar + Breathy Sax + Grand)",
    category: "Jazz / Fusion",
    layers: [
      {
        id: 0,
        name: "Fantom Nylon Guitar",
        inst: "acoustic_guitar_nylon",
        fx: "reverb_room",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Breathy Alto Sax",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Concert Grand Chords",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Acoustic Sub Bass",
        inst: "synth_bass_1",
        fx: "warm_eq",
        gain: 0.65,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  synthwave_80s_drive: {
    id: "synthwave_80s_drive",
    name: "Cyberpunk Synthwave (Fat Brass + FM Tine + Moog Bass)",
    category: "Synthwave / Retro",
    layers: [
      {
        id: 0,
        name: "Fat Brass Lead",
        inst: "brass_section",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "FM 80s Crystal Bell",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: 1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Moog Prodigy Punch Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Stereo Chorus Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  acoustic_cafe_lounge: {
    id: "acoustic_cafe_lounge",
    name: "Acoustic Cafe Lounge (Nylon Guitar + Sax + Upright)",
    category: "Acoustic / Lounge",
    layers: [
      {
        id: 0,
        name: "Acoustic Nylon Guitar",
        inst: "acoustic_guitar_nylon",
        fx: "reverb_room",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Abletunes Upright Piano",
        inst: "abletunes_upright",
        fx: "warm_eq",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Breathy Alto Saxophone",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.8,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Soft Strings Background",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.45,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  vintage_funk_fusion: {
    id: "vintage_funk_fusion",
    name: "Vintage Funk Fusion (M1 Slap Bass + Rock Organ + Strat)",
    category: "Funk / Fusion",
    layers: [
      {
        id: 0,
        name: "Fender Strat Clean Guitar",
        inst: "electric_guitar_clean",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Korg M1 B3 Rock Organ",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Punch Slap Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Fat Horn Stabs",
        inst: "brass_section",
        fx: "tube_warm",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 75,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  power_ballad_1989: {
    id: "power_ballad_1989",
    name: "Power Ballad 1989 (Foster Piano + Dyno EP + Warm Strings)",
    category: "Power Ballad",
    layers: [
      {
        id: 0,
        name: "Concert Grand Piano",
        inst: "acoustic_grand_piano",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Dyno 80s Stage EP",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Triton Warm Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Strat Clean Arp",
        inst: "electric_guitar_clean",
        fx: "clean",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  gospel_cathedral: {
    id: "gospel_cathedral",
    name: "Gospel Cathedral (M1 Organ 2 + Choir + Grand)",
    category: "Gospel & Praise",
    layers: [
      {
        id: 0,
        name: "Concert Grand Piano",
        inst: "acoustic_grand_piano",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Korg M1 / B3 Gospel Organ",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Korg M1 Ooh-Ahh Vocal Choir",
        inst: "choir_aahs",
        fx: "reverb_hall",
        gain: 0.75,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Fat Brass Fanfare",
        inst: "brass_section",
        fx: "tube_warm",
        gain: 0.6,
        pan: 0,
        oct: 0,
        minVel: 85,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  cyberpunk_arena: {
    id: "cyberpunk_arena",
    name: "Cyberpunk 2077 Arena (Distortion + Moog Bass + Fresh Air)",
    category: "Rock / Synth",
    layers: [
      {
        id: 0,
        name: "Distortion Heavy Lead",
        inst: "distortion_guitar",
        fx: "distortion_metal",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Moog Prodigy Punch Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.9,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Fat Brass Swell",
        inst: "brass_section",
        fx: "air_eq",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Stereo Tine Chime",
        inst: "electric_piano_1",
        fx: "clean",
        gain: 0.55,
        pan: 0,
        oct: 1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  cinematic_symphony: {
    id: "cinematic_symphony",
    name: "Cinematic Symphony (Stereo Strings + Fat Brass + Grand)",
    category: "Cinematic / Film",
    layers: [
      {
        id: 0,
        name: "Triton Stereo Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Fat Brass Horns",
        inst: "brass_section",
        fx: "air_eq",
        gain: 0.8,
        pan: 0,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Velo Piano Accent",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 0.8,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Breathy Alto Saxophone",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.75,
        pan: 0,
        oct: 0,
        minVel: 50,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  chicago_blues_rock: {
    id: "chicago_blues_rock",
    name: "Chicago Blues & Rock (Clean Strat + B3 Organ + Bass)",
    category: "Blues / Rock",
    layers: [
      {
        id: 0,
        name: "Fender Strat Clean Guitar",
        inst: "electric_guitar_clean",
        fx: "tube_warm",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Korg M1 B3 Rock Organ",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Punch Blues Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Breathy Blues Sax",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.8,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  tokyo_city_pop: {
    id: "tokyo_city_pop",
    name: "Tokyo City Pop (FM Piano + Clean Strat + Sax + EP)",
    category: "Pop / Funk",
    layers: [
      {
        id: 0,
        name: "Abletunes FM Piano",
        inst: "abletunes_fm_piano",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Fender Strat Clean",
        inst: "electric_guitar_clean",
        fx: "clean",
        gain: 0.75,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Breathy Alto Sax Solo",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Punch Synth Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.8,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  neo_classical_ambient: {
    id: "neo_classical_ambient",
    name: "Neo-Classical Ambient (Grand + Nylon + Strings)",
    category: "Neo-Classical",
    layers: [
      {
        id: 0,
        name: "Velo Piano Concert Grand",
        inst: "acoustic_grand_piano",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Fantom Acoustic Nylon",
        inst: "acoustic_guitar_nylon",
        fx: "reverb_hall",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Triton Stereo Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Breathy Alto Sax",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 50,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  acid_jazz_groove: {
    id: "acid_jazz_groove",
    name: "Acid Jazz Groove (FM Tine + Slap Bass + B3 + Sax)",
    category: "Jazz / Acid Jazz",
    layers: [
      {
        id: 0,
        name: "Dyno FM Tine",
        inst: "electric_piano_1",
        fx: "chorus_lush",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Korg M1 Slap Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "B3 Groove Organ",
        inst: "drawbar_organ",
        fx: "rotary_slow",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Breathy Sax Stabs",
        inst: "alto_sax",
        fx: "reverb_room",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 80,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  blue_note_trio: {
    id: "blue_note_trio",
    name: "Blue Note Trio (Upright + Nylon + Walking Bass)",
    category: "Jazz / Straight-Ahead",
    layers: [
      {
        id: 0,
        name: "Upright Acoustic Piano",
        inst: "abletunes_upright",
        fx: "warm_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Nylon Comping Guitar",
        inst: "acoustic_guitar_nylon",
        fx: "reverb_room",
        gain: 0.7,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Walking Sub Bass",
        inst: "synth_bass_1",
        fx: "warm_eq",
        gain: 0.75,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Late Night Sax",
        inst: "alto_sax",
        fx: "reverb_plate",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 45,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  jazz_funk_soul: {
    id: "jazz_funk_soul",
    name: "Jazz-Funk Soul (Suitcase EP + Moog Bass + Horns)",
    category: "Jazz / Funk",
    layers: [
      {
        id: 0,
        name: "Suitcase Stage EP",
        inst: "electric_piano_1",
        fx: "autopan_wide",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Moog Funk Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Fat Horn Stabs",
        inst: "brass_section",
        fx: "tube_warm",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 75,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Gospel B3 Swell",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  bossa_nova_sunset: {
    id: "bossa_nova_sunset",
    name: "Bossa Nova Sunset (Nylon Guitar + Grand + Vibraphone)",
    category: "Latin / Bossa Nova",
    layers: [
      {
        id: 0,
        name: "Nylon Fingerstyle Lead",
        inst: "acoustic_guitar_nylon",
        fx: "reverb_room",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Warm Acoustic Piano",
        inst: "abletunes_upright",
        fx: "clean",
        gain: 0.7,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Vibraphone Chime",
        inst: "vibraphone",
        fx: "chorus_vintage",
        gain: 0.45,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        minNote: 60,
        enabled: true,
      },
      {
        id: 3,
        name: "Upright Acoustic Bass",
        inst: "acoustic_bass",
        fx: "warm_eq",
        gain: 0.8,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
    ],
  },
  sun_rai_street: {
    id: "sun_rai_street",
    name: "San Francisco Street (Sun Rai Rhodes)",
    category: "Soul-Pop / R&B",
    layers: [
      {
        id: 0,
        name: "Sun Rai Suitcase Rhodes 73",
        inst: "rhodes_stage_mp3",
        fx: "triton_ep",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Velvet Tine Bark (Hard Vel)",
        inst: "x5d_velo_roads",
        fx: "warm_eq",
        gain: 0.34,
        pan: 0.06,
        oct: 0,
        minVel: 82,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Pocket Bass (Left Split)",
        inst: "synth_bass_1",
        fx: "warm_eq",
        gain: 0.68,
        pan: 0,
        oct: -1,
        minNote: 21,
        maxNote: 55,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
      {
        id: 3,
        name: "Silky Neo-Soul Air Pad",
        inst: "dx7_shimmer",
        fx: "reverb_hall",
        gain: 0.18,
        pan: -0.06,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  acid_jazz_afterhours: {
    id: "acid_jazz_afterhours",
    name: "Acid Jazz Groove (Rhodes + B3 Rotary + Slap Bass)",
    category: "Jazz / Acid Jazz",
    layers: [
      {
        id: 0,
        name: "Vintage Stage Rhodes",
        inst: "rhodes_stage_mp3",
        fx: "delay_tape",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Korg M1 Slap Bass",
        inst: "m1_slap_bass",
        fx: "punch_comp",
        gain: 0.85,
        pan: -0.05,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
      {
        id: 2,
        name: "Midnight B3 Bed",
        inst: "drawbar_organ",
        fx: "rotary_slow",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Sensual Alto Sax",
        inst: "alto_sax",
        fx: "reverb_plate",
        gain: 0.8,
        pan: 0.05,
        oct: 0,
        minVel: 85,
        maxVel: 127,
        minNote: 60,
        enabled: true,
      },
    ],
  },
  bebop_quartet: {
    id: "bebop_quartet",
    name: "Blue Note Trio (Upright + Nylon + Upright Bass)",
    category: "Jazz / Blue Note",
    layers: [
      {
        id: 0,
        name: "Abletunes Studio Upright",
        inst: "abletunes_upright",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Celestial Universe Pad",
        inst: "m1_universe",
        fx: "reverb_hall",
        gain: 0.35,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Warm Upright Bass",
        inst: "acoustic_bass",
        fx: "warm_eq",
        gain: 0.8,
        pan: -0.05,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
      {
        id: 3,
        name: "Warm Nylon Comping",
        inst: "acoustic_guitar_nylon",
        fx: "clean",
        gain: 0.35,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  smooth_jazz_radio: {
    id: "smooth_jazz_radio",
    name: "Smooth Jazz Radio (FM Lead + Sax Melody + Silk Pad)",
    category: "Jazz / Smooth",
    layers: [
      {
        id: 0,
        name: "Silk FM Lead",
        inst: "abletunes_fm_piano",
        fx: "chorus_vintage",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Soprano-Style Sax Melody",
        inst: "alto_sax",
        fx: "reverb_hall",
        gain: 0.8,
        pan: 0,
        oct: 1,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Silk Pad Underneath",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.5,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Smooth Sub Bass",
        inst: "synth_bass_1",
        fx: "warm_eq",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  jazz_waltz_3am: {
    id: "jazz_waltz_3am",
    name: "3AM Jazz Waltz (Upright + Strings + Nylon Lullaby)",
    category: "Jazz / Ballad",
    layers: [
      {
        id: 0,
        name: "3AM Upright Piano",
        inst: "abletunes_upright",
        fx: "reverb_hall",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Lullaby Strings",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.6,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Nylon Whisper",
        inst: "acoustic_guitar_nylon",
        fx: "reverb_room",
        gain: 0.6,
        pan: 0.05,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Distant Sax Memory",
        inst: "alto_sax",
        fx: "reverb_plate",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 60,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  funk_brothers: {
    id: "funk_brothers",
    name: "Funk Brothers (Strat Wah + Slap Bass + B3 + Horns)",
    category: "Funk / Soul",
    layers: [
      {
        id: 0,
        name: "Wah Strat Rhythm",
        inst: "electric_guitar_clean",
        fx: "autopan_fast",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Slap Funk Bass",
        inst: "synth_bass_1",
        fx: "punch_comp",
        gain: 0.9,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "B3 Funk Comp",
        inst: "drawbar_organ",
        fx: "rotary_fast",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Tower Horn Stabs",
        inst: "brass_section",
        fx: "tube_warm",
        gain: 0.75,
        pan: 0,
        oct: 0,
        minVel: 75,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  soul_train_70s: {
    id: "soul_train_70s",
    name: "Soul Train 70s (FM Soul EP + Strings + Brass + B3)",
    category: "Soul / 70s",
    layers: [
      {
        id: 0,
        name: "70s Soul FM EP",
        inst: "abletunes_fm_piano",
        fx: "tremolo_pulse",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Philly Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Soul Brass Section",
        inst: "brass_section",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 60,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Church B3 Underneath",
        inst: "drawbar_organ",
        fx: "clean",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  lofi_study_beats: {
    id: "lofi_study_beats",
    name: "Lo-Fi Study Beats (Felt Upright Piano + Vibraphone + Upright Bass)",
    category: "Lo-Fi / Chill",
    layers: [
      {
        id: 0,
        name: "Abletunes Felt Upright Piano",
        inst: "abletunes_upright",
        fx: "clean",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Cool Jazzy Vibraphone",
        inst: "vibraphone",
        fx: "reverb_room",
        gain: 0.55,
        pan: 0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        minNote: 60,
        enabled: true,
      },
      {
        id: 2,
        name: "Mellow Upright Bass",
        inst: "acoustic_bass",
        fx: "warm_eq",
        gain: 0.65,
        pan: -0.05,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
      {
        id: 3,
        name: "Korg M1 Universe Air",
        inst: "m1_universe",
        fx: "clean",
        gain: 0.5,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  gospel_shout: {
    id: "gospel_shout",
    name: "Gospel Shout (Shouting B3 + Piano + Brass + Choir)",
    category: "Gospel / Shout",
    layers: [
      {
        id: 0,
        name: "Shouting B3 Organ",
        inst: "drawbar_organ",
        fx: "rotary_fast",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Gospel Piano Drive",
        inst: "acoustic_grand_piano",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Shout Brass Fanfare",
        inst: "brass_section",
        fx: "tube_warm",
        gain: 0.75,
        pan: 0,
        oct: 0,
        minVel: 70,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Mass Choir Lift",
        inst: "m1_choir",
        fx: "reverb_hall",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  yamaha_cfx_stage: {
    id: "yamaha_cfx_stage",
    name: "CFX Stage Grand (Bright Grand + Strings + Shimmer)",
    category: "Piano / Stage",
    layers: [
      {
        id: 0,
        name: "Bright Stage Grand",
        inst: "acoustic_grand_piano",
        fx: "air_eq",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Live Concert Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.6,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "FM Sparkle Top",
        inst: "abletunes_fm_piano",
        fx: "clean",
        gain: 0.4,
        pan: 0.05,
        oct: 1,
        minVel: 50,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Stage Sub Bass",
        inst: "acoustic_bass",
        fx: "warm_eq",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  sweet_soprano_ballad: {
    id: "sweet_soprano_ballad",
    name: "Sweet Soprano Ballad (Soprano Lead + Grand + Pad)",
    category: "Ballad / Smooth",
    layers: [
      {
        id: 0,
        name: "Concert Grand Bed",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Sweet Soprano Lead",
        inst: "soprano_sax",
        fx: "reverb_hall",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Velvet Warm Pad",
        inst: "string_ensemble_1",
        fx: "clean",
        gain: 0.5,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Upright Bass Walk",
        inst: "acoustic_bass",
        fx: "warm_eq",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  unplugged_morning: {
    id: "unplugged_morning",
    name: "Unplugged Morning (Steel Guitar + Upright Bass + Nylon)",
    category: "Acoustic / Unplugged",
    layers: [
      {
        id: 0,
        name: "Steel-String Strum",
        inst: "acoustic_guitar_steel",
        fx: "reverb_room",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Upright Bass Root",
        inst: "acoustic_bass",
        fx: "warm_eq",
        gain: 0.8,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Nylon Fingerpick",
        inst: "acoustic_guitar_nylon",
        fx: "clean",
        gain: 0.6,
        pan: 0.05,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Morning Flute Air",
        inst: "flute",
        fx: "reverb_hall",
        gain: 0.5,
        pan: 0,
        oct: 1,
        minVel: 60,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  sunday_pipe_praise: {
    id: "sunday_pipe_praise",
    name: "Sunday Pipe Praise (Pipe Organ + Choir + Trumpet)",
    category: "Gospel / Worship",
    layers: [
      {
        id: 0,
        name: "Cathedral Pipe Organ",
        inst: "church_organ",
        fx: "reverb_hall",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Aahs Choir Swell",
        inst: "choir_aahs",
        fx: "reverb_hall",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Grand Piano Accent",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Trumpet Fanfare Lift",
        inst: "trumpet",
        fx: "clean",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 75,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  yacht_rock_79: {
    id: "yacht_rock_79",
    name: "Yacht Rock 79 (FM EP + Steel Guitar + Muted Horns)",
    category: "Pop / Yacht Rock",
    layers: [
      {
        id: 0,
        name: "Yacht FM EP",
        inst: "abletunes_fm_piano",
        fx: "chorus_lush",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Steel Guitar Licks",
        inst: "acoustic_guitar_steel",
        fx: "clean",
        gain: 0.65,
        pan: 0.05,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Muted Horn Stabs",
        inst: "muted_trumpet",
        fx: "reverb_room",
        gain: 0.65,
        pan: 0,
        oct: 0,
        minVel: 75,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Slap Pocket Bass",
        inst: "slap_bass_1",
        fx: "punch_comp",
        gain: 0.8,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  shreddage_arena: {
    id: "shreddage_arena",
    name: "Shreddage Arena (High-Gain Lead + Rhythm + Punch Bass)",
    category: "Rock / Metal",
    layers: [
      {
        id: 0,
        name: "Shreddage Lead Guitar",
        inst: "distortion_guitar",
        fx: "shred_stack",
        gain: 1.0,
        pan: 0.14,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Wide Crunch Rhythm Double",
        inst: "sf_x5d_guitarman",
        fx: "tube_warm",
        gain: 0.8,
        pan: -0.18,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Punch Arena Bass",
        inst: "slap_bass_1",
        fx: "punch_comp",
        gain: 0.85,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Arena Rock Organ Pad",
        inst: "sf_x5d_rock_organ",
        fx: "clean",
        gain: 0.5,
        pan: 0,
        oct: 0,
        minVel: 30,
        maxVel: 127,
        enabled: true,
      },
    ],
  },

  synthesizer_you: {
    id: "synthesizer_you",
    name: "Synthesizer You (Neo-Soul Rhodes Bed)",
    category: "Neo-Soul / Chill",
    layers: [
      {
        id: 0,
        name: "Studio DX7 FM / Stage EP",
        inst: "abletunes_fm_piano",
        fx: "autopan_wide",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Celestial Universe Pad",
        inst: "m1_universe",
        fx: "reverb_hall",
        gain: 0.35,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Analog Sub Bass",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: -0.05,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        maxNote: 59,
        enabled: true,
      },
      {
        id: 3,
        name: "Silky Ambient Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.3,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },

  final_countdown: {
    id: "final_countdown",
    name: "The Final Countdown (Europe - Synth Lead & Pad)",
    category: "Synthesizer / Retro",
    layers: [
      {
        id: 0,
        name: "Final Countdown Lead",
        inst: "supersaw_lead",
        fx: "synth_lead",
        gain: 0.95,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Final Countdown Pad",
        inst: "m1_universe",
        fx: "reverb_hall",
        gain: 0.7,
        pan: 0.1,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Brass Accent",
        inst: "brass_section",
        fx: "air_eq",
        gain: 0.65,
        pan: -0.1,
        oct: 0,
        minVel: 40,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Sub Bass Foundation",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },

  europe_ambient: {
    id: "europe_ambient",
    name: "Europe Ambient (Choir Shimmer Pad)",
    category: "Synthesizer / Ambient",
    layers: [
      {
        id: 0,
        name: "Universe Shimmer Pad",
        inst: "m1_universe",
        fx: "reverb_hall",
        gain: 0.9,
        pan: -0.1,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Choir Aahs Ambience",
        inst: "choir_aahs",
        fx: "slapback_vocal",
        gain: 0.65,
        pan: 0.1,
        oct: 0,
        minVel: 15,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Warm String Bed",
        inst: "string_ensemble_1",
        fx: "analog_juno_chorus",
        gain: 0.55,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Sub Foundation",
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },

  afro_cuban_congas: {
    id: "afro_cuban_congas",
    name: "Afro-Cuban Congas & Latin Percussion Stack",
    category: "Percussion & Drums",
    layers: [
      {
        id: 0,
        name: "High & Low Congas",
        inst: "percussion_conga",
        fx: "clean",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Latin Shaker & Maracas",
        inst: "percussion_shaker",
        fx: "air_eq",
        gain: 0.65,
        pan: 0.15,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Brass Section Cowbell",
        inst: "percussion_cowbell",
        fx: "clean",
        gain: 0.7,
        pan: -0.15,
        oct: 0,
        minVel: 60,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Mark Tree Wind Chimes",
        inst: "wind_chimes",
        fx: "reverb_hall",
        gain: 0.6,
        pan: 0.1,
        oct: 1,
        minVel: 85,
        maxVel: 127,
        enabled: false,
      },
    ],
  },

  analog_synth_drum_space: {
    id: "analog_synth_drum_space",
    name: "Simmons SDSV Analog Synth Drum (80s Space)",
    category: "Percussion & Drums",
    layers: [
      {
        id: 0,
        name: "Simmons SDSV Pitch-Sweep Drum",
        inst: "synth_drum",
        fx: "tape_sat_master",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "TR-808 Analog Kit",
        inst: "tr808_kit",
        fx: "clean",
        gain: 0.8,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Analog Synth Bassline",
        inst: "synth_bass_1",
        fx: "tape_sat_master",
        gain: 0.75,
        pan: 0,
        oct: -1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "White Noise Sweep Riser",
        inst: "noise_riser",
        fx: "reverb_hall",
        gain: 0.5,
        pan: 0,
        oct: 0,
        minVel: 90,
        maxVel: 127,
        enabled: false,
      },
    ],
  },

  studio_acoustic_kit: {
    id: "studio_acoustic_kit",
    name: "Real Studio Acoustic Drum Kit (Low-Latency)",
    category: "Percussion & Drums",
    layers: [
      {
        id: 0,
        name: "Acoustic Drum Kit Master",
        inst: "real_drum_kit",
        fx: "punch_comp",
        gain: 1.0,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Latin Cowbell & Ride Bell",
        inst: "percussion_cowbell",
        fx: "clean",
        gain: 0.75,
        pan: 0.15,
        oct: 0,
        minVel: 65,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Afro-Cuban Congas",
        inst: "percussion_conga",
        fx: "clean",
        gain: 0.7,
        pan: -0.15,
        oct: 0,
        minVel: 45,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Studio Wind Chimes",
        inst: "wind_chimes",
        fx: "reverb_hall",
        gain: 0.6,
        pan: 0.2,
        oct: 0,
        minVel: 85,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  dx7_80s_ballad_stack: {
    id: "dx7_80s_ballad_stack",
    name: "DX7 80s FM Ballad Stack",
    category: "Electric Piano",
    layers: [
      {
        id: 0,
        name: "DX7 Galaxy Crystal EP 5",
        inst: "dx7_galaxy_ep5",
        fx: "chorus",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "DX7 Ethereal Shimmer Pad",
        inst: "dx7_shimmer",
        fx: "shimmer",
        gain: 0.42,
        pan: -0.18,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 80s FM Synth Brass",
        inst: "dx7_synth_brass",
        fx: "warm_eq",
        gain: 0.36,
        pan: 0.18,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Juno-106 Stereo Strings",
        inst: "roland_juno_strings",
        fx: "reverb_hall",
        gain: 0.4,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  wurlitzer_mighty_216_full: {
    id: "wurlitzer_mighty_216_full",
    name: "Mighty Wurlitzer 216 Full Theatre",
    category: "Organ",
    layers: [
      {
        id: 0,
        name: "Wurlitzer Tibia Clausa",
        inst: "wurlitzer_tibia_clausa",
        fx: "reverb_hall",
        gain: 0.84,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Wurlitzer Vox Humana",
        inst: "wurlitzer_vox_humana",
        fx: "chorus",
        gain: 0.56,
        pan: -0.18,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Wurlitzer Open Diapason",
        inst: "wurlitzer_diapason",
        fx: "warm_eq",
        gain: 0.62,
        pan: 0.18,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Wurlitzer Viol String",
        inst: "wurlitzer_viol_string",
        fx: "reverb_hall",
        gain: 0.48,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  korg_01w_dyno_dx: {
    id: "korg_01w_dyno_dx",
    name: "01W Dyno + DX / TX816",
    category: "Electric Piano",
    layers: [
      {
        id: 0,
        name: "01W Dyno Piano",
        inst: "x5d_super_ep",
        fx: "chorus",
        gain: 0.86,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "DX7 Galaxy Crystal EP 5",
        inst: "dx7_galaxy_ep5",
        fx: "chorus",
        gain: 0.56,
        pan: -0.14,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "TX816 Studio FM Piano",
        inst: "abletunes_fm_piano",
        fx: "reverb_hall",
        gain: 0.44,
        pan: 0.14,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "DX7 Shimmer Air",
        inst: "dx7_shimmer",
        fx: "shimmer",
        gain: 0.24,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  korg_01w_dyno_sbell: {
    id: "korg_01w_dyno_sbell",
    name: "01W Dyno + Shimmer Bell",
    category: "Electric Piano",
    layers: [
      {
        id: 0,
        name: "01W Dyno Piano",
        inst: "x5d_super_ep",
        fx: "chorus",
        gain: 0.86,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "DX7 Celestial Chime Bell",
        inst: "dx7_chime_voice",
        fx: "reverb_hall",
        gain: 0.46,
        pan: -0.16,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Ice Bell Sparkle (Hard Vel)",
        inst: "x5d_ice_bells",
        fx: "shimmer",
        gain: 0.36,
        pan: 0.18,
        oct: 0,
        minVel: 78,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Warm Analog Air Bed",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.28,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  korg_01w_dyno_pad: {
    id: "korg_01w_dyno_pad",
    name: "01W Dyno + Pad & Strings",
    category: "Electric Piano",
    layers: [
      {
        id: 0,
        name: "01W Dyno Piano",
        inst: "x5d_super_ep",
        fx: "chorus",
        gain: 0.84,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Analog Warm Dream Pad",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.48,
        pan: -0.15,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Juno-106 Stereo Strings",
        inst: "roland_juno_strings",
        fx: "reverb_hall",
        gain: 0.42,
        pan: 0.15,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "DX7 Ethereal Shimmer",
        inst: "dx7_shimmer",
        fx: "shimmer",
        gain: 0.26,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  korg_90s_piano_dream: {
    id: "korg_90s_piano_dream",
    name: "90s Piano Dream (LA 85/86)",
    category: "Acoustic Piano",
    layers: [
      {
        id: 0,
        name: "Concert Grand Piano",
        inst: "acoustic_grand_piano",
        fx: "reverb_hall",
        gain: 0.88,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "01W Dyno Sparkle",
        inst: "x5d_super_ep",
        fx: "chorus",
        gain: 0.56,
        pan: -0.14,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 ROM1A E.Piano 1",
        inst: "dx7_epiano_1",
        fx: "chorus",
        gain: 0.42,
        pan: 0.14,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Ballad Warm Pad",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.34,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  korg_audiolounge_affair: {
    id: "korg_audiolounge_affair",
    name: "AudioLounge Affair",
    category: "Electric Piano",
    layers: [
      {
        id: 0,
        name: "01W Dyno Piano",
        inst: "x5d_super_ep",
        fx: "chorus",
        gain: 0.8,
        pan: -0.08,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Stage Rhodes 73 Body",
        inst: "electric_piano_1",
        fx: "warm_eq",
        gain: 0.62,
        pan: 0.08,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 Shimmer Tine EP 7",
        inst: "dx7_galaxy_ep7",
        fx: "shimmer",
        gain: 0.42,
        pan: -0.16,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Celestial Space Voice Pad",
        inst: "roland_space_voice",
        fx: "reverb_hall",
        gain: 0.32,
        pan: 0.16,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  korg_crystal_affair: {
    id: "korg_crystal_affair",
    name: "Crystal Affair (LTR Celest)",
    category: "Electric Piano",
    layers: [
      {
        id: 0,
        name: "01W Dyno Piano",
        inst: "x5d_super_ep",
        fx: "chorus",
        gain: 0.8,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "DX7 Celestial Chime Bell",
        inst: "dx7_chime_voice",
        fx: "shimmer",
        gain: 0.48,
        pan: -0.16,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 Ethereal Shimmer Pad",
        inst: "dx7_shimmer",
        fx: "shimmer",
        gain: 0.4,
        pan: 0.16,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Juno-106 Cathedral Strings",
        inst: "roland_juno_strings",
        fx: "reverb_hall",
        gain: 0.36,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  versace_dx7_ballad: {
    id: "versace_dx7_ballad",
    name: "Versace DX7 Ballad",
    category: "Signature Ballad",
    fxPreset: "dx7_ep1",
    layers: [
      {
        id: 0,
        name: "DX7 E.Piano 1",
        inst: "dx7_epiano_1",
        fx: "chorus",
        gain: 0.88,
        pan: -0.05,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "DX7 Galaxy Tine",
        inst: "dx7_galaxy_ep5",
        fx: "chorus",
        gain: 0.7,
        pan: 0.08,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 Glass Shimmer",
        inst: "dx7_shimmer",
        fx: "shimmer_air",
        gain: 0.38,
        pan: 0.14,
        oct: 0,
        minVel: 20,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Warm Ballad Pad",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.34,
        pan: -0.1,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  versace_live_split: {
    id: "versace_live_split",
    name: "Versace Live Split (DX7 + Silk Lead)",
    category: "Split Stage",
    fxPreset: "dx7_ep1",
    layers: [
      {
        id: 0,
        name: "Versace Silk Lead",
        inst: "va:A084",
        fx: "chorus",
        gain: 0.96,
        pan: 0,
        oct: 0,
        minNote: 60,
        maxNote: 108,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "DX7 Ballad Chords",
        inst: "dx7_epiano_1",
        fx: "chorus",
        gain: 0.86,
        pan: -0.06,
        oct: 0,
        minNote: 21,
        maxNote: 59,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Left-Hand Warm Pad",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.42,
        pan: 0.1,
        oct: 0,
        minNote: 21,
        maxNote: 59,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Upper Shimmer Accent",
        inst: "dx7_shimmer",
        fx: "shimmer_air",
        gain: 0.34,
        pan: 0.12,
        oct: 0,
        minNote: 60,
        maxNote: 108,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  true_83_ballad_stack: {
    id: "true_83_ballad_stack",
    name: "True 83 Ballad Stack (Velvet Pad)",
    category: "Signature Ballad",
    fxPreset: "warm_strings",
    layers: [
      {
        id: 0,
        name: "True 83 Warm Analog Pad",
        inst: "roland_sc55_warm_pad",
        fx: "chorus",
        gain: 0.56,
        pan: -0.22,
        oct: 0,
        cutoffHz: 2200,
        attackS: 0.42,
        releaseS: 1.75,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Juno-60 Velvet Strings",
        inst: "roland_juno_strings",
        fx: "chorus_lush",
        gain: 0.42,
        pan: 0.22,
        oct: 0,
        cutoffHz: 2500,
        attackS: 0.48,
        releaseS: 1.85,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "80s Warm Swell Cushion",
        inst: "x5d_solar_flare",
        fx: "reverb_hall",
        gain: 0.18,
        pan: 0,
        oct: 0,
        cutoffHz: 2600,
        attackS: 0.6,
        releaseS: 2.0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "True 83 Warm Rhodes Core",
        inst: "electric_piano_1",
        fx: "chorus",
        gain: 0.92,
        pan: 0,
        oct: 0,
        cutoffHz: 4400,
        attackS: 0.008,
        releaseS: 0.85,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  locked_out_heaven_stack: {
    id: "locked_out_heaven_stack",
    name: "Locked Out Of Heaven Stack (80s Pop-Rock)",
    category: "Signature Pop-Rock",
    fxPreset: "locked_out_heaven",
    layers: [
      {
        id: 0,
        name: "Heaven 80s Chorus Brass",
        inst: "dx7_synth_brass",
        fx: "chorus",
        gain: 0.88,
        pan: -0.1,
        oct: 0,
        cutoffHz: 5600,
        attackS: 0.012,
        releaseS: 0.48,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "New-Wave Funk Chop",
        inst: "x5d_chorusclavi",
        fx: "chorus",
        gain: 0.66,
        pan: 0.14,
        oct: 0,
        cutoffHz: 5200,
        attackS: 0.003,
        releaseS: 0.26,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Paradise Rock Organ",
        inst: "x5d_rock_organ",
        fx: "rotary",
        gain: 0.52,
        pan: -0.16,
        oct: 0,
        cutoffHz: 4600,
        attackS: 0.006,
        releaseS: 0.42,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "80s Paradise Air Pad",
        inst: "roland_juno_strings",
        fx: "chorus_lush",
        gain: 0.34,
        pan: 0.12,
        oct: 0,
        cutoffHz: 3200,
        attackS: 0.22,
        releaseS: 1.4,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  locked_out_heaven_split: {
    id: "locked_out_heaven_split",
    name: "Locked Out Live Split (Bass + Chorus Hook)",
    category: "Split Stage",
    fxPreset: "locked_out_heaven",
    layers: [
      {
        id: 0,
        name: "Right-Hand Chorus Brass",
        inst: "dx7_synth_brass",
        fx: "chorus",
        gain: 0.92,
        pan: -0.06,
        oct: 0,
        minNote: 60,
        maxNote: 108,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Right-Hand Paradise Organ",
        inst: "x5d_rock_organ",
        fx: "rotary",
        gain: 0.48,
        pan: 0.12,
        oct: 0,
        minNote: 60,
        maxNote: 108,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Left-Hand Funk Solid Bass",
        inst: "dx7_solid_bass",
        fx: "clean",
        gain: 0.9,
        pan: 0,
        oct: 0,
        minNote: 21,
        maxNote: 59,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Left-Hand Reggae Chop",
        inst: "x5d_chorusclavi",
        fx: "chorus",
        gain: 0.42,
        pan: 0.08,
        oct: 0,
        minNote: 21,
        maxNote: 59,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  rule_the_world_80s: {
    id: "rule_the_world_80s",
    name: "Rule The World 80s (Juno Poly + 12-Str + Shimmer)",
    category: "80s Icons",
    fxPreset: "juno_synth_pad",
    layers: [
      {
        id: 0,
        name: "Juno Warm Poly Pad",
        inst: "roland_sc55_warm_pad",
        fx: "analog_juno_chorus",
        gain: 0.52,
        pan: -0.14,
        oct: 0,
        cutoffHz: 5500,
        hpfHz: 120,
        attackS: 0.16,
        releaseS: 1.25,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Chorus 12-String Pluck",
        inst: "x5d_12_string",
        fx: "analog_juno_chorus",
        gain: 0.78,
        pan: 0.22,
        oct: 0,
        cutoffHz: 6800,
        attackS: 0.003,
        releaseS: 0.36,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 Glass Bell Shimmer",
        inst: "dx7_shimmer",
        fx: "reverb_hall",
        gain: 0.24,
        pan: 0.16,
        oct: 1,
        cutoffHz: 14000,
        hpfHz: 400,
        attackS: 0.02,
        releaseS: 1.65,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Juno Analog Strings",
        inst: "roland_juno_strings",
        fx: "reverb_hall",
        gain: 0.42,
        pan: -0.22,
        oct: 0,
        cutoffHz: 3200,
        hpfHz: 150,
        attackS: 0.28,
        releaseS: 1.35,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  prince_1999_brass: {
    id: "prince_1999_brass",
    name: "1999 Purple Synth Brass (OB-Xa + DX7 + Poly)",
    category: "80s Icons",
    fxPreset: "juno_synth_pad",
    layers: [
      {
        id: 0,
        name: "OB-Xa Fat Synth Brass",
        inst: "roland_synth_brass",
        fx: "analog_juno_chorus",
        gain: 0.92,
        pan: 0,
        oct: 0,
        cutoffHz: 3600,
        hpfHz: 100,
        attackS: 0.032,
        releaseS: 0.38,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "DX7 Punchy Brass",
        inst: "dx7_synth_brass",
        fx: "punch_comp",
        gain: 0.64,
        pan: 0,
        oct: 0,
        cutoffHz: 5200,
        attackS: 0.004,
        releaseS: 0.26,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Bright Poly Octave (+12)",
        inst: "x5d_x_brass",
        fx: "reverb_hall",
        gain: 0.32,
        pan: 0.18,
        oct: 1,
        cutoffHz: 6500,
        hpfHz: 500,
        attackS: 0.008,
        releaseS: 0.32,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Warm Analog Poly Glue",
        inst: "roland_sc55_warm_pad",
        fx: "analog_juno_chorus",
        gain: 0.24,
        pan: -0.18,
        oct: 0,
        cutoffHz: 2000,
        hpfHz: 150,
        attackS: 0.24,
        releaseS: 1.2,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  mj_thriller_nights: {
    id: "mj_thriller_nights",
    name: "Thriller / Human Nature (DX7 EP + Juno + 80s Brass)",
    category: "80s Icons",
    fxPreset: "dx7_ep1",
    layers: [
      {
        id: 0,
        name: "Human Nature DX7 Tine",
        inst: "dx7_epiano_1",
        fx: "analog_juno_chorus",
        gain: 0.86,
        pan: -0.05,
        oct: 0,
        cutoffHz: 5600,
        attackS: 0.004,
        releaseS: 0.65,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Juno Lush Analog Strings",
        inst: "roland_juno_strings",
        fx: "reverb_hall",
        gain: 0.44,
        pan: 0.2,
        oct: 0,
        cutoffHz: 3000,
        hpfHz: 150,
        attackS: 0.3,
        releaseS: 1.4,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "DX7 Air Shimmer",
        inst: "dx7_shimmer",
        fx: "reverb_hall",
        gain: 0.2,
        pan: -0.22,
        oct: 1,
        cutoffHz: 14000,
        hpfHz: 1000,
        attackS: 0.04,
        releaseS: 1.8,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Thriller Brass Swell",
        inst: "roland_synth_brass",
        fx: "reverb_hall",
        gain: 0.46,
        pan: 0.14,
        oct: 0,
        cutoffHz: 1700,
        hpfHz: 80,
        attackS: 0.32,
        releaseS: 0.9,
        minVel: 60,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  bruno_24k_magic_funk: {
    id: "bruno_24k_magic_funk",
    name: "24K Magic Retro Funk (Talkbox + DX7 + Synth Brass)",
    category: "Modern Pop & Funk",
    fxPreset: "rnb_ep",
    layers: [
      {
        id: 0,
        name: "24K Talkbox Lead",
        inst: "va:A045",
        fx: "clean",
        gain: 0.94,
        pan: 0,
        oct: 0,
        cutoffHz: 4200,
        hpfHz: 200,
        attackS: 0.008,
        releaseS: 0.22,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Glossy DX7 EP",
        inst: "dx7_epiano_1",
        fx: "analog_juno_chorus",
        gain: 0.54,
        pan: -0.1,
        oct: 0,
        cutoffHz: 4400,
        attackS: 0.004,
        releaseS: 0.48,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "24K Synth Brass Stab",
        inst: "dx7_synth_brass",
        fx: "punch_comp",
        gain: 0.66,
        pan: 0,
        oct: 0,
        cutoffHz: 3000,
        attackS: 0.004,
        releaseS: 0.18,
        minVel: 58,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Funk Clav",
        inst: "x5d_chorusclavi",
        fx: "punch_comp",
        gain: 0.34,
        pan: 0.16,
        oct: 0,
        cutoffHz: 3600,
        hpfHz: 300,
        attackS: 0.002,
        releaseS: 0.16,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      },
    ],
  },
  silk_sonic_velvet: {
    id: "silk_sonic_velvet",
    name: "Silk Sonic Velvet Soul (Rhodes + Strings + Vibes)",
    category: "Modern Pop & Funk",
    fxPreset: "rnb_ep",
    layers: [
      {
        id: 0,
        name: "70s Suitcase Rhodes",
        inst: "electric_piano_1",
        fx: "autopan_wide",
        gain: 0.88,
        pan: 0,
        oct: 0,
        cutoffHz: 3000,
        attackS: 0.004,
        releaseS: 0.72,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Velvet Soul Strings",
        inst: "string_ensemble_1",
        fx: "reverb_hall",
        gain: 0.42,
        pan: -0.18,
        oct: 0,
        cutoffHz: 2400,
        hpfHz: 150,
        attackS: 0.3,
        releaseS: 1.35,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Glock/Vibes Sparkle (+12)",
        inst: "vibraphone",
        fx: "reverb_hall",
        gain: 0.26,
        pan: 0.2,
        oct: 1,
        cutoffHz: 7500,
        hpfHz: 600,
        attackS: 0.004,
        releaseS: 0.85,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Warm Velvet Pad",
        inst: "roland_sc55_warm_pad",
        fx: "warm_eq",
        gain: 0.22,
        pan: 0.08,
        oct: 0,
        cutoffHz: 1600,
        hpfHz: 150,
        attackS: 0.38,
        releaseS: 1.5,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  espresso_disco_pop: {
    id: "espresso_disco_pop",
    name: "Espresso Disco Pop (Rhodes + Funk Clav + Juno Gloss)",
    category: "Modern Pop & Funk",
    fxPreset: "rnb_ep",
    layers: [
      {
        id: 0,
        name: "Bouncy Disco Pop EP",
        inst: "electric_piano_2",
        fx: "autopan_wide",
        gain: 0.82,
        pan: 0,
        oct: 0,
        cutoffHz: 4000,
        attackS: 0.004,
        releaseS: 0.45,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Crisp Funk Clavinet",
        inst: "x5d_chorusclavi",
        fx: "punch_comp",
        gain: 0.56,
        pan: 0.14,
        oct: 0,
        cutoffHz: 4200,
        hpfHz: 400,
        attackS: 0.002,
        releaseS: 0.16,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Clean Pop Funk Guitar",
        inst: "electric_guitar_clean",
        fx: "clean",
        gain: 0.46,
        pan: -0.18,
        oct: 0,
        cutoffHz: 4500,
        hpfHz: 250,
        attackS: 0.002,
        releaseS: 0.18,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Warm Juno Gloss Pad",
        inst: "roland_sc55_warm_pad",
        fx: "reverb_hall",
        gain: 0.26,
        pan: 0,
        oct: 0,
        cutoffHz: 2100,
        hpfHz: 150,
        attackS: 0.26,
        releaseS: 1.25,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
  levitating_nu_disco: {
    id: "levitating_nu_disco",
    name: "Levitating Nu-Disco (Juno Brass + Disco Strings + Clav)",
    category: "Modern Pop & Funk",
    fxPreset: "juno_synth_pad",
    layers: [
      {
        id: 0,
        name: "Nu-Disco Juno Stabs",
        inst: "roland_synth_brass",
        fx: "analog_juno_chorus",
        gain: 0.84,
        pan: -0.12,
        oct: 0,
        cutoffHz: 3600,
        attackS: 0.004,
        releaseS: 0.2,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 1,
        name: "Glossy Disco Strings",
        inst: "roland_juno_strings",
        fx: "reverb_hall",
        gain: 0.52,
        pan: 0.22,
        oct: 0,
        cutoffHz: 3800,
        hpfHz: 200,
        attackS: 0.2,
        releaseS: 1.1,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 2,
        name: "Crisp Pop Clav Bite",
        inst: "x5d_chorusclavi",
        fx: "punch_comp",
        gain: 0.44,
        pan: -0.16,
        oct: 0,
        cutoffHz: 4600,
        hpfHz: 500,
        attackS: 0.002,
        releaseS: 0.15,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
      {
        id: 3,
        name: "Pop Synth Shimmer",
        inst: "dx7_shimmer",
        fx: "reverb_hall",
        gain: 0.2,
        pan: 0.18,
        oct: 1,
        cutoffHz: 14000,
        hpfHz: 1000,
        attackS: 0.18,
        releaseS: 1.6,
        minVel: 1,
        maxVel: 127,
        enabled: true,
      },
    ],
  },
};

export class MultiLayerEngine {
  constructor() {
    this.pcmEngine = null;
    this.activeCombi = COMBI_PRESETS.ballad_master;
    this.isCombiMode = true; // Signature Synthage + Triton Strings Combi active on boot!
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.activeSingleInst = "acoustic_grand_piano";
    this.synthPatch = null;
    this.layers = JSON.parse(JSON.stringify(this.activeCombi.layers));
    this._resolveLayerVaProgs(this.layers);
    this.isDualLayerActive = false; // Dedicated dual-layer toggle state for live stage performance

    // Keyboard split: two fully assignable zones. Notes below splitPointMidi hit the
    // LOWER zone; notes at/above hit the UPPER zone. Each zone carries its own
    // instrument, insert FX, gain and octave shift, routed through dedicated split
    // insert buses (lower/upper) exactly like a combi rack strip.
    this.isSplitMode = false;
    this.splitPointMidi = 60; // Middle C split
    this.splitZones = {
      lower: {
        inst: "synth_bass_1",
        name: "Moog Prodigy Punch Bass",
        fx: "clean",
        gain: 1.0,
        oct: 0,
      },
      upper: { inst: null, name: null, fx: "clean", gain: 1.0, oct: 0 }, // inst null = follow current stack
    };
    this.onSplitChangeCallback = null;
    this.splitChangeListeners = new Set();

    this.onPanicCallback = null;
    this._panicHooks = new Set();
    this._noteHooks = new Set();

    this.onLayerChangeCallback = null;
    this.layerChangeListeners = new Set();
    this.onLayerActivityCallback = null;
    this._layerActivityListeners = new Set();
    this._vaEngines = new Map(); // VA oscillator engine per combi layer program

    // Sound-loading feedback: fires true while a newly selected preset's
    // instruments are still decoding, false when playback-ready. Consumed by
    // the HUD live-text display so a still-decoding preset never reads as
    // "laggy silence".
    this.onSoundLoadingCallback = null;

    // AudioWorklet bridge: live VA notes route here for zero-jank playback
    this._workletNode = null;
    this._workletReady = false;

    // PCM AudioWorklet: sample playback on the audio thread
    this._pcmWorkletNode = null;
    this._pcmWorkletReady = false;

    // Held-note max sustain (no pedal): notes ring while keys are held, then
    // fade after heldNoteSec. Sustain pedal state tracked here for the timers.
    this.sustainPedalActive = false;
    this.heldNotes = new Set();
    this._heldNoteTimers = new Map();

    // Scheduled visual callbacks must not outlive the song/scheduler generation
    // that created them. Demo switching panics the audio engine, so visuals are
    // canceled through the same lifecycle instead of lingering as raw timers.
    this._scheduledVisualTimers = new Set();
    this._visualGeneration = 0;

    // Ambient Pad Sidechain Ducking: smoothly dips Layer 1 (pad/strings) when Layer 0 (piano/lead) plays.
    // Modern stage workstation standard (MainStage / Sunday Keys): active by default so ambient pads never blast.
    this.isPadDuckingEnabled = true;
    try {
      if (typeof localStorage !== "undefined") {
        const stored = localStorage.getItem("soundgig_pad_ducking");
        if (stored !== null) {
          this.isPadDuckingEnabled = stored === "1";
        }
      }
    } catch (e) {}
    this.activeLeadNotes = 0;
    this.padDuckingListeners = new Set();

    // User settings (persisted to localStorage)
    this.settings = {
      // Sustain
      sustainHoldSec: 7, // pedal held: auto-release timeout (3–30s)
      sustainDecayTau: 2.4, // pedal held: decay rate (0.5–8s)
      heldNoteSec: 15, // NO pedal, key held: rings for this long, then fades (2–60s)
      // Audio
      polyphonyCap:
        typeof navigator !== "undefined" &&
        /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
          ? 48
          : 96, // max simultaneous voices (16–128)
      masterVolumePct: 80, // default master volume on load (0–100)
      // Keyboard
      defaultOctave: 4, // starting octave (1–7)
      defaultVelocity: 95, // default note velocity (1–127)
      // UI
      theme: "dark", // "dark" or "light"
      tabRestore: true, // remember last active tab on reload
      lastTab: "triton", // default active view: Triton Workstation Main Bay
    };
    try {
      if (typeof localStorage !== "undefined") {
        const raw = JSON.parse(localStorage.getItem("soundgig_settings"));
        if (raw && typeof raw === "object") {
          const s = this.settings;
          if (typeof raw.sustainHoldSec === "number")
            s.sustainHoldSec = Math.max(3, Math.min(30, raw.sustainHoldSec));
          if (typeof raw.sustainDecayTau === "number")
            s.sustainDecayTau = Math.max(0.5, Math.min(8, raw.sustainDecayTau));
          if (typeof raw.heldNoteSec === "number")
            s.heldNoteSec = Math.max(2, Math.min(60, raw.heldNoteSec));
          if (typeof raw.polyphonyCap === "number")
            s.polyphonyCap = Math.max(16, Math.min(128, raw.polyphonyCap));
          if (typeof raw.masterVolumePct === "number")
            s.masterVolumePct = Math.max(0, Math.min(100, raw.masterVolumePct));
          if (typeof raw.defaultOctave === "number")
            s.defaultOctave = Math.max(1, Math.min(7, raw.defaultOctave));
          if (typeof raw.defaultVelocity === "number")
            s.defaultVelocity = Math.max(1, Math.min(127, raw.defaultVelocity));
          if (raw.theme === "dark" || raw.theme === "light")
            s.theme = raw.theme;
          if (typeof raw.tabRestore === "boolean")
            s.tabRestore = raw.tabRestore;
          if (
            typeof raw.lastTab === "string" &&
            raw.lastTab &&
            raw.lastTab !== "keys"
          ) {
            s.lastTab = raw.lastTab;
          } else {
            s.lastTab = "triton";
          }
        }
      }
    } catch (e) {}

    this._masterPct = this.settings.masterVolumePct ?? 80;
    try {
      if (typeof localStorage !== "undefined") {
        const savedVol = localStorage.getItem("soundgig_master_volume_pct");
        if (savedVol !== null) {
          const parsed = parseInt(savedVol, 10);
          if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) {
            this._masterPct = parsed;
            this.settings.masterVolumePct = parsed;
          }
        }
      }
    } catch (e) {}
  }

  updateSetting(key, value) {
    const s = this.settings;
    switch (key) {
      case "sustainHoldSec":
        s.sustainHoldSec = Math.max(3, Math.min(30, Number(value) || 7));
        break;
      case "sustainDecayTau":
        s.sustainDecayTau = Math.max(0.5, Math.min(8, Number(value) || 2.4));
        break;
      case "heldNoteSec":
        s.heldNoteSec = Math.max(2, Math.min(60, Number(value) || 15));
        break;
      case "polyphonyCap":
        s.polyphonyCap = Math.max(16, Math.min(128, Number(value) || 64));
        break;
      case "masterVolumePct":
        s.masterVolumePct = Math.max(0, Math.min(100, Number(value) || 50));
        break;
      case "defaultOctave":
        s.defaultOctave = Math.max(1, Math.min(7, Number(value) || 4));
        break;
      case "defaultVelocity":
        s.defaultVelocity = Math.max(1, Math.min(127, Number(value) || 95));
        break;
      case "theme":
        s.theme = value === "light" ? "light" : "dark";
        break;
      case "tabRestore":
        s.tabRestore = !!value;
        break;
      case "lastTab":
        s.lastTab = value && value !== "keys" ? String(value) : "triton";
        break;
    }
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_settings", JSON.stringify(s));
      }
    } catch (e) {}
    // Apply immediately where needed
    if (key === "masterVolumePct" && audioCore) {
      try {
        audioCore.setMasterVolume(s.masterVolumePct / 100);
      } catch (e) {}
    }
    if (key === "polyphonyCap" && this.pcmEngine) {
      if (typeof this.pcmEngine.setPolyphonyCap === "function") {
        this.pcmEngine.setPolyphonyCap(s.polyphonyCap);
      } else {
        this.pcmEngine.MAX_VOICES = s.polyphonyCap;
      }
      if (
        this._pcmWorkletNode &&
        typeof this._pcmWorkletNode.setPolyphonyCap === "function"
      ) {
        this._pcmWorkletNode.setPolyphonyCap(s.polyphonyCap);
      }
    }
    if (key === "sustainDecayTau" && this._workletReady && this._workletNode) {
      try {
        this._workletNode.setParam("sustainTau", s.sustainDecayTau);
      } catch (e) {}
    }
    if (
      key === "sustainHoldSec" ||
      key === "sustainDecayTau" ||
      key === "heldNoteSec"
    ) {
      if (this._pcmWorkletNode && this._pcmWorkletNode.setSustainSettings) {
        this._pcmWorkletNode.setSustainSettings(
          s.sustainHoldSec,
          s.sustainDecayTau,
          s.heldNoteSec,
        );
      }
      if (this.pcmEngine && this.pcmEngine.updateSustainSettings) {
        this.pcmEngine.updateSustainSettings(
          s.sustainHoldSec,
          s.sustainDecayTau,
          s.heldNoteSec,
        );
      }
    }
    if (key === "theme") {
      document.documentElement.setAttribute("data-theme", s.theme);
    }
  }

  togglePadDucking(enabled) {
    this.isPadDuckingEnabled =
      enabled !== undefined ? !!enabled : !this.isPadDuckingEnabled;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(
          "soundgig_pad_ducking",
          this.isPadDuckingEnabled ? "1" : "0",
        );
      }
    } catch (e) {}

    // If disabled while notes are sustained, restore all secondary layers (1, 2, 3) and reset lead counter
    if (!this.isPadDuckingEnabled) {
      this.activeLeadNotes = 0;
      if (this.pcmEngine && this.pcmEngine.layerInserts) {
        const ctx = audioCore.ctx;
        if (ctx) {
          for (let i = 1; i < 4; i++) {
            if (this.pcmEngine.layerInserts[i]) {
              this.pcmEngine.layerInserts[i].input.gain.setTargetAtTime(
                1.0,
                ctx.currentTime,
                0.05,
              );
            }
          }
        }
      }
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("soundgig-pad-ducking-changed", {
          detail: { enabled: this.isPadDuckingEnabled },
        }),
      );
    }
    for (const cb of this.padDuckingListeners) {
      try {
        cb(this.isPadDuckingEnabled);
      } catch (e) {}
    }
  }

  addPadDuckingListener(cb) {
    if (typeof cb === "function") this.padDuckingListeners.add(cb);
  }

  removePadDuckingListener(cb) {
    this.padDuckingListeners.delete(cb);
  }

  setMasterFilter(cutoffHz, resonance = 1.0) {
    audioCore.setMasterFilter(cutoffHz, resonance);
  }

  setSpaceSend(amount) {
    audioCore.setSpaceSend(amount);
  }

  getVaEngineFor(prog, gain = 1, slotIdx = 0) {
    const key = "va_slot_" + slotIdx;
    let eng = this._vaEngines.get(key);
    if (!eng) {
      eng = new TritonVirtualAnalogEngine();
      eng._sustainSettings = this.settings;
      this.init();
      let dest = null;
      if (this.pcmEngine) {
        if (slotIdx >= 0 && slotIdx < 4 && this.pcmEngine.layerInserts?.[slotIdx]) {
          dest = this.pcmEngine.layerInserts[slotIdx].input;
        } else if (slotIdx === 4 && this.pcmEngine.splitZoneInserts?.lower) {
          dest = this.pcmEngine.splitZoneInserts.lower.input;
        } else if (slotIdx === 5 && this.pcmEngine.splitZoneInserts?.upper) {
          dest = this.pcmEngine.splitZoneInserts.upper.input;
        }
      }
      eng.init(dest);
      this._vaEngines.set(key, eng);
    }
    eng.setProgram(prog);
    this._syncWorkletParams(prog);
    if (typeof gain === "number" && gain > 0 && eng.config) {
      eng.config.masterGain = 0.82 * Math.min(1.15, Math.max(0.5, gain));
    }
    return eng;
  }

  vaAllNotesOff() {
    this._vaEngines.forEach((eng) => {
      try {
        eng.allNotesOff();
      } catch (err) {
        /* voice pool may be mid-init */
      }
    });
  }

  allNotesOff(preserveLooper = false) {
    this.setSustainPedal(false);
    if (this.pcmEngine) {
      try { this.pcmEngine.allNotesOff(preserveLooper); } catch (e) {}
    }
    try { tritonVaEngine.allNotesOff(); } catch (e) {}
    tritonVaEngine.sustainPedal = false;
    this.vaAllNotesOff();
    try { synthEngine.panic(); } catch (e) {}
    if (this._workletReady && this._workletNode) {
      try { this._workletNode.allNotesOff(); } catch (e) {}
    }
    this._clearHeldNoteState();
  }

  isPadSound(instKey) {
    return isPadSound(instKey);
  }

  addLayerChangeListener(cb) {
    if (typeof cb === "function") this.layerChangeListeners.add(cb);
  }

  removeLayerChangeListener(cb) {
    this.layerChangeListeners.delete(cb);
  }

  notifyLayerChange() {
    if (rustBridge.enabled) {
      rustBridge.queuePatchSync(this);
    }
    if (this.onLayerChangeCallback) {
      try {
        this.onLayerChangeCallback(this.layers);
      } catch (e) {}
    }
    for (const cb of this.layerChangeListeners) {
      try {
        cb(this.layers);
      } catch (e) {}
    }
    this.saveSessionSoon();
  }

  setMasterVolumePct(pct) {
    this._masterPct = Math.max(0, Math.min(100, Math.round(pct)));
    this.settings.masterVolumePct = this._masterPct;
    if (rustBridge.enabled) {
      rustBridge.setMasterVolumePct(this._masterPct);
    }
    try {
      audioCore.setMasterVolume(this._masterPct / 100);
    } catch (e) {}
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_master_volume_pct", String(this._masterPct));
        localStorage.setItem("soundgig_settings", JSON.stringify(this.settings));
      }
    } catch (e) {}
    this.saveSessionSoon();
  }

  // ---- Crash/refresh-proof session: autosaved working state, restored on boot ----
  markCleanShutdown() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem("soundgig_clean_prev", "1");
    } catch (e) {}
  }

  checkCrashRecovery() {
    try {
      if (typeof localStorage === "undefined") return false;
      const clean = localStorage.getItem("soundgig_clean_prev") === "1";
      localStorage.removeItem("soundgig_clean_prev");
      return !clean;
    } catch (e) {
      return false;
    }
  }

  saveSessionSoon() {
    try {
      clearTimeout(this._sessTimer);
    } catch (e) {}
    this._sessTimer = setTimeout(() => this.saveSessionNow(), 400);
  }

  // ---- Combi Scenes (8 fixed mix-variation slots) & performance macros ----
  _sanitizeSnapshots(snaps) {
    return Array.from({ length: 8 }, (_, i) => {
      const s = Array.isArray(snaps) ? snaps[i] : null;
      if (!s || !Array.isArray(s.gains) || !Array.isArray(s.enabled))
        return null;
      return JSON.parse(JSON.stringify(s));
    });
  }

  setSnapshots(snaps, activeIdx = null) {
    this.snapshots = this._sanitizeSnapshots(snaps);
    this.activeSnapshotIndex =
      Number.isInteger(activeIdx) && this.snapshots[activeIdx]
        ? activeIdx
        : null;
    this._notifyScenesChanged();
    this.saveSessionSoon();
  }

  setMacros(macros) {
    if (!macros || typeof macros !== "object") return;
    this.macros = { swell: 0.35, shimmer: 0.2, tone: 0.5, pad: 0.5, ...macros };
    this._notifyScenesChanged();
    this.saveSessionSoon();
  }

  _notifyScenesChanged() {
    try {
      window.dispatchEvent(new CustomEvent("soundgig-scenes-changed"));
    } catch (e) {}
  }

  saveSessionNow() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(
        "soundgig_session_v1",
        JSON.stringify({
          layers: this.layers,
          isCombiMode: this.isCombiMode,
          activeCombiId: this.activeCombi?.id || null,
          activeCombiName: this.activeCombi?.name || null,
          activeSingleInst: this.activeSingleInst,
          masterPct: this._masterPct ?? this.settings.masterVolumePct ?? 80,
          split: {
            enabled: this.isSplitMode,
            pointMidi: this.splitPointMidi,
            zones: this.splitZones,
          },
          snapshots: this.snapshots || null,
          activeSnapshotIndex: this.activeSnapshotIndex ?? null,
          macros: this.macros || null,
        }),
      );
    } catch (e) {}
  }

  restoreSession() {
    try {
      if (typeof localStorage === "undefined") return null;
      const raw = localStorage.getItem("soundgig_session_v1");
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !Array.isArray(s.layers) || s.layers.length !== 4) return null;
      if (!s.layers.every((l) => l && typeof l.inst === "string")) return null;
      this.layers = s.layers;
      this._resolveLayerVaProgs(this.layers);
      this.isCombiMode = s.isCombiMode !== false;
      this.isSynthMode = false;
      if (this.isCombiMode && s.activeCombiId) {
        this.activeCombi = COMBI_PRESETS[s.activeCombiId] || {
          id: s.activeCombiId,
          name: s.activeCombiName || "Restored Stack",
          layers: this.layers,
        };
      } else if (!this.isCombiMode && s.activeSingleInst) {
        this.activeSingleInst = s.activeSingleInst;
      }
      if (typeof s.masterPct === "number") {
        this._masterPct = Math.max(0, Math.min(100, Math.round(s.masterPct)));
      }
      if (s.split && typeof s.split === "object") {
        this.isSplitMode = !!s.split.enabled;
        if (typeof s.split.pointMidi === "number") {
          this.splitPointMidi = Math.max(
            21,
            Math.min(108, Math.round(s.split.pointMidi)),
          );
        }
        if (s.split.zones && s.split.zones.lower)
          this.splitZones.lower = {
            ...this.splitZones.lower,
            ...s.split.zones.lower,
          };
        if (s.split.zones && s.split.zones.upper)
          this.splitZones.upper = {
            ...this.splitZones.upper,
            ...s.split.zones.upper,
          };
      }
      if (Array.isArray(s.snapshots)) {
        this.snapshots = this._sanitizeSnapshots(s.snapshots);
        this.activeSnapshotIndex =
          Number.isInteger(s.activeSnapshotIndex) &&
          this.snapshots[s.activeSnapshotIndex]
            ? s.activeSnapshotIndex
            : null;
      }
      if (s.macros && typeof s.macros === "object") {
        this.macros = {
          swell: 0.35,
          shimmer: 0.2,
          tone: 0.5,
          pad: 0.5,
          ...s.macros,
        };
      }
      this.init();
      this.syncLayerFx();
      this.syncSplitFx();
      return s;
    } catch (e) {
      return null;
    }
  }

  init() {
    if (!this.pcmEngine) {
      const ctx = audioCore.init();
      if (ctx) {
        // Route through FX Rack Input so Tube Overdrive, Distortion, Chorus, Rotary work on ALL sounds!
        this.pcmEngine = new NativePcmEngine(ctx, audioCore.fxRack.input);
        this._wireMemoryProviders();
      }
    }
    if (this.pcmEngine) {
      this.pcmEngine.MAX_VOICES = this.settings.polyphonyCap;
      this.pcmEngine._sustainSettings = this.settings;
      if (this.pcmEngine.updateSustainSettings) {
        this.pcmEngine.updateSustainSettings(
          this.settings.sustainHoldSec,
          this.settings.sustainDecayTau,
          this.settings.heldNoteSec,
        );
      }
      this.syncLayerFx();
      this.syncSplitFx();
    }
    // Thread sustain settings to VA engines
    tritonVaEngine._sustainSettings = this.settings;
    this._vaEngines.forEach((eng) => {
      eng._sustainSettings = this.settings;
    });

    // Bring up the audio worklets (VA synth + native PCM) on the high-priority
    // audio thread. This MUST run or every PCM/VA note silently falls back to
    // the main thread, which chokes under layered/combi or swept material
    // (choppy + dropped notes). Idempotent, so safe to call repeatedly.
    this._initWorklet().catch((e) =>
      console.warn("[MLE] _initWorklet failed:", e),
    );
  }

  /**
   * Registers the PCM engine with the memory manager so decoded sample RAM is
   * actually reclaimed under pressure (and monitored even without
   * performance.memory). The engine's own safe eviction guarantees only cold,
   * unpinned instruments are dropped — never the current preset or sounding
   * voices — so this adds no hiss/lag risk.
   */
  _wireMemoryProviders() {
    if (this._memoryWired) return;
    this._memoryWired = true;
    const getEngine = () => this.pcmEngine;
    const provider = () => {
      const eng = getEngine();
      if (!eng || typeof eng.getDecodedBufferStats !== "function") return null;
      const s = eng.getDecodedBufferStats();
      return { bytes: s.bytes, budget: s.budget };
    };
    const onEvict = (force = true) => {
      const eng = getEngine();
      if (!eng || typeof eng._safeEvictDecodedBuffers !== "function") return;
      try {
        eng._safeEvictDecodedBuffers(!!force);
      } catch (e) {}
    };
    registerBudgetProvider(provider);
    onMemoryEvict(() => onEvict(true));
    this.memoryProvider = provider;
  }

  /** Total active PCM voices (used by the Performance Logger's spike context). */
  getActiveVoiceCount() {
    try {
      return this.pcmEngine?.activeVoices?.size || 0;
    } catch (e) {
      return 0;
    }
  }

  async _initWorklet() {
    if (this._workletReady || this._workletNode) return this._workletNode;
    const ctx = audioCore.ctx;
    if (!ctx) return null;
    try {
      // Route through the FX Rack input (same as NativePcmEngine) so the worklet
      // gets the rack, masterFilter, busPad trim and DC blocker before the
      // limiter. Connecting straight to hardwareLimiter previously slammed the
      // limiter with an un-trimmed 16-voice sum - no busPad headroom, no DC
      // blocker - which read as constant limiter grab/release buzz.
      const dest =
        (audioCore.fxRack && audioCore.fxRack.input) ||
        audioCore.dcBlocker ||
        audioCore.masterGain ||
        ctx.destination;
      this._workletNode = new SynthWorkletNode(ctx, dest);
      // Synchronous visual feedback is dispatched directly from noteOn/noteOff with 0.00ms latency.
      // We explicitly avoid queuing asynchronous postMessage visual callbacks across threads to prevent visual lag.
      this._workletNode.onVisualCallback = null;
      const ok = await this._workletNode.init();
      if (ok) {
        this._workletReady = true;
        try {
          this._workletNode.setParam(
            "sustainTau",
            this.settings.sustainDecayTau,
          );
        } catch (e) {}
      } else {
        this._workletNode = null;
      }
    } catch (e) {
      console.warn("[MLE] Worklet init failed:", e);
      this._workletNode = null;
    }

    // PCM AudioWorklet: routes sample playback to the audio thread
    try {
      const pcmDest =
        (audioCore.fxRack && audioCore.fxRack.input) ||
        audioCore.dcBlocker ||
        audioCore.masterGain ||
        (audioCore.ctx && audioCore.ctx.destination);
      this._pcmWorkletNode = new PcmWorkletNode(
        audioCore.ctx,
        pcmDest,
        this.pcmEngine?.layerInserts || null,
      );
      const pcmOk = await this._pcmWorkletNode.init();
      if (pcmOk) {
        this._pcmWorkletReady = true;
        this._pcmWorkletNode.setSustainSettings(
          this.settings.sustainHoldSec,
          this.settings.sustainDecayTau,
          this.settings.heldNoteSec,
        );
        if (typeof this._pcmWorkletNode.setPolyphonyCap === "function") {
          this._pcmWorkletNode.setPolyphonyCap(this.settings.polyphonyCap);
        }
        // Connect to NativePcmEngine so playNote routes to worklet
        if (this.pcmEngine) {
          this.pcmEngine.pcmWorkletNode = this._pcmWorkletNode;
          if (this.pcmEngine.layerInserts && typeof this._pcmWorkletNode.connectLayerOutputs === "function") {
            this._pcmWorkletNode.connectLayerOutputs(this.pcmEngine.layerInserts);
          }
          if (this.pcmEngine.updateSustainSettings) {
            this.pcmEngine.updateSustainSettings(
              this.settings.sustainHoldSec,
              this.settings.sustainDecayTau,
              this.settings.heldNoteSec,
            );
          }
          if (this.pcmEngine.flushPendingPrewarms) {
            this.pcmEngine.flushPendingPrewarms();
          }
        }
        this.syncLayerFx();
        // Pre-load decoded sample buffers into worklet
        this._loadBuffersToWorklet();
      } else {
        this._pcmWorkletNode = null;
      }
    } catch (e) {
      console.warn("[MLE] PCM Worklet init failed:", e);
      this._pcmWorkletNode = null;
    }

    return this._workletNode;
  }

  _loadBuffersToWorklet() {
    if (!this._pcmWorkletReady || !this._pcmWorkletNode || !this.pcmEngine)
      return;
    try {
      const decodedBuffers = this.pcmEngine.decodedBuffers;
      if (!decodedBuffers) return;
      const w = this._pcmWorkletNode;
      decodedBuffers.forEach((instMap, instId) => {
        const baseId =
          (instId && INST_ALIASES && INST_ALIASES[instId]) || instId;
        instMap.forEach((buf, anchorKey) => {
          if (!buf) return;
          w.ensureBuffer(baseId, anchorKey, buf);
        });
      });
    } catch (e) {
      console.warn("[MLE] Failed to load buffers to PCM worklet:", e);
    }
  }

  _syncWorkletParams(prog) {
    if (!this._workletReady || !this._workletNode || !prog) return;
    const WAVE_MAP = { sawtooth: 0, square: 1, triangle: 2, sine: 3 };
    const wave1 = WAVE_MAP[prog.osc1] ?? 0;
    const wave2 = WAVE_MAP[prog.osc2] ?? 1;
    this._workletNode.setParam("wave1", wave1);
    this._workletNode.setParam("wave2", wave2);
    this._workletNode.setParam("ratio1", prog.r1 || 1.0);
    this._workletNode.setParam("ratio2", prog.r2 || 1.0);
    const isBass = /(bass|sub)/i.test(
      (prog.category || "") + " " + (prog.name || ""),
    );
    this._workletNode.setParam("subLevel", isBass ? 0.35 : 0.0);
    if (prog.cutoff != null)
      this._workletNode.setParam(
        "cutoff",
        Math.min(18000, Math.max(800, prog.cutoff * 1.5)),
      );
    if (prog.Q != null)
      this._workletNode.setParam(
        "resonance",
        Math.min(4.0, Math.max(0.5, prog.Q * 1.5)),
      );
    if (prog.attack != null)
      this._workletNode.setParam("attack", Math.max(0.003, prog.attack));
    if (prog.decay != null) this._workletNode.setParam("decay", prog.decay);
    if (prog.sustain != null)
      this._workletNode.setParam("sustain", prog.sustain);
    if (prog.release != null)
      this._workletNode.setParam("release", Math.max(0.06, prog.release));
  }

  _syncWorkletParamsByInst(instKey) {
    if (!this._workletReady || !this._workletNode || !instKey) return;
    const resolved = this.resolveBankKey(instKey);
    const instDef = HD_SOUNDBANKS[resolved];
    if (!instDef) return;
    // Sync basic parameters from the instrument definition
    if (instDef.category)
      this._workletNode.setParam("category", instDef.category);
    if (instDef.name) this._workletNode.setParam("name", instDef.name);
    // Map common wave/params based on instrument category
    const cat = (instDef.category || "").toLowerCase();
    if (cat.includes("bass") || cat.includes("sub")) {
      this._workletNode.setParam("subLevel", 0.35);
    } else {
      this._workletNode.setParam("subLevel", 0.0);
    }
  }

  resolveBankKey(instKey) {
    if (!instKey) return "acoustic_grand_piano";
    const BANK_MAP = {
      synthage_grand: "acoustic_grand_piano",
      whitney_ballad: "acoustic_grand_piano",
      triton_dyno_ep: "electric_piano_1",
      triton_warm_strings: "string_ensemble_1",
      m1_rock_organ: "drawbar_organ",
      fantom_nylon_pluck: "acoustic_guitar_nylon",
      moog_punch_bass: "synth_bass_1",
      supersaw_lead: "brass_section",
      abletunes_fm_dx7: "abletunes_fm_piano",
      fat_brass_horns: "brass_section",
      alto_sax: "alto_sax",
      breathy_alto_sax: "alto_sax",
      sax_genuine_solo: "alto_sax",
      sax_sensual: "tenor_sax",
      sax_blues_growl: "tenor_sax",
      sax_funk_stab: "alto_sax",
      sax_fall: "soprano_sax",
      sax_scoop: "alto_sax",
      sax_solo: "alto_sax",
      trombone: "trombone",
      harmonica: "alto_sax",
      m1_fresh_air: "electric_piano_1",
      m1_universe: "string_ensemble_1",
      m1_choir: "choir_aahs",
      m1_ooh_ahh: "choir_aahs",
      ooh_ahh: "choir_aahs",
      choir_aahs: "choir_aahs",
      voice_oohs: "voice_oohs",
      tubular_bells: "tubular_bells",
      wind_chimes: "wind_chimes",
      crystal_chimes: "crystal_chimes",
      m1_piano_16: "acoustic_grand_piano",
      m1_organ_2: "drawbar_organ",
      m1_slap_bass: "slap_bass_1",
      m1_symphonic: "string_ensemble_1",
      m1_guitar_1: "acoustic_guitar_steel",
      m1_fretless: "sc55_fretless_bass",
      m1_pan_flute: "roland_u20_shakuhachi",
      pan_flute: "roland_u20_shakuhachi",
      m1_flute: "flute",
      flute: "flute",
      m1_bottle_bell: "vibraphone",
      m1_kalimba: "kalimba",
      kalimba: "kalimba",
      juno_kalimba_lofi: "kalimba",
      m1_12string: "x5d_12_string",
      m1_koto: "x5d_warm_koto",
      m1_bell_ring: "vibraphone",
      taiko_drum: "taiko_drum",
      percussion_taiko: "taiko_drum",
      thunder_taiko: "taiko_drum",
    };
    return BANK_MAP[instKey] || instKey;
  }

  setSingleInstrument(instKey, envOpts = null) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    if (this._workletReady && this._workletNode)
      this._workletNode.allNotesOff();
    this._clearHeldNoteState();

    this.isSplitMode = false;
    this.isCombiMode = false;
    this.activeCombi = null;
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    const resolved = this.resolveBankKey(instKey);
    this.activeSingleInst = resolved;
    // Budget guard: if decoded RAM is near budget, skip the eager preload and
    // let this instrument lazy-decode on first note (prevents OOM on low-RAM).
    let preloadEnabled = true;
    if (
      this.pcmEngine &&
      typeof this.pcmEngine.getDecodedBufferStats === "function"
    ) {
      const stats = this.pcmEngine.getDecodedBufferStats();
      const currentBytes = stats?.bytes || 0;
      const budget = stats?.budget || this.pcmEngine._getDecodedMemoryBudget();
      if (currentBytes + 1024 * 1024 > budget * 0.8) preloadEnabled = false;
    }
    // Fire-and-forget preload - don't block UI thread
    if (preloadEnabled && this.pcmEngine) {
      const p = this.pcmEngine.preloadInstrument(resolved);
      this._trackSoundLoading([p], HD_SOUNDBANKS[resolved]?.name || resolved);
    }

    if (Array.isArray(this.layers)) {
      for (const l of this.layers) {
        if (l) l.solo = false;
      }
    }

    // Synchronize Layer 0 with the active single instrument and scrub any stale Combi/Split/VA fields
    if (this.layers[0]) {
      this.layers[0].inst = resolved;
      delete this.layers[0].vaProg;
      delete this.layers[0].minNote;
      delete this.layers[0].maxNote;
      this.layers[0].name =
        HD_SOUNDBANKS[resolved]?.name ||
        HD_SOUNDBANKS[instKey]?.name ||
        resolved;
      this.layers[0].gain = 1.0;
      this.layers[0].pan = 0;
      this.layers[0].oct = 0;
      this.layers[0].minVel = 1;
      this.layers[0].maxVel = 127;
      this.layers[0].muted = false;
      this.layers[0].solo = false;
      this.layers[0].enabled = true;
      if (envOpts && typeof envOpts.attackS === "number") {
        this.layers[0].attackS = envOpts.attackS;
      } else {
        delete this.layers[0].attackS;
      }
      if (envOpts && typeof envOpts.releaseS === "number") {
        this.layers[0].releaseS = envOpts.releaseS;
      } else {
        delete this.layers[0].releaseS;
      }
      if (envOpts && typeof envOpts.cutoffHz === "number") {
        this.layers[0].cutoffHz = envOpts.cutoffHz;
      } else {
        delete this.layers[0].cutoffHz;
      }
    }

    // If dual layer is active and layer 1 is enabled, stay in Combi mode so Layer 0 + Layer 1 play together!
    if (this.isDualLayerActive && this.layers[1]?.enabled) {
      this.isCombiMode = true;
      if (this.layers[2]) this.layers[2].enabled = false;
      if (this.layers[3]) this.layers[3].enabled = false;
    } else {
      this.isCombiMode = false;
      if (this.layers[1]) this.layers[1].enabled = false;
      if (this.layers[2]) this.layers[2].enabled = false;
      if (this.layers[3]) this.layers[3].enabled = false;
    }

    // Sync worklet parameters to prevent state drift without full recreation
    if (this._workletReady && this._workletNode && this.activeSingleInst) {
      this._syncWorkletParamsByInst(this.activeSingleInst);
    }

    this.syncPinnedInstruments();
    this.init();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  setDualLayerEnabled(enabled) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    this._clearHeldNoteState();

    this.isDualLayerActive =
      enabled !== undefined ? !!enabled : !this.isDualLayerActive;
    this.isSynthMode = false;

    if (Array.isArray(this.layers)) {
      for (const l of this.layers) {
        if (l) l.solo = false;
      }
    }

    if (this.isDualLayerActive) {
      const wasCombi = !!this.activeCombi;
      this.activeCombi = null;

      if (this.isTritonVaMode && this.activeTritonVaProg && this.layers[0]) {
        // Keep active solo VA sound as Layer 0 and layer the Pad underneath in Combi mode
        const vaProg = this.activeTritonVaProg;
        this.layers[0].inst = `va:${vaProg.id}`;
        this.layers[0].vaProg = vaProg;
        this.layers[0].name = vaProg.name || vaProg.id;
        delete this.layers[0].minNote;
        delete this.layers[0].maxNote;
        delete this.layers[0].attackS;
        delete this.layers[0].releaseS;
        delete this.layers[0].cutoffHz;
        this.layers[0].gain = 1.0;
        this.layers[0].pan = 0;
        this.layers[0].oct = 0;
        this.layers[0].minVel = 1;
        this.layers[0].maxVel = 127;
        this.layers[0].muted = false;
        this.layers[0].solo = false;
        this.layers[0].enabled = true;
        this.isTritonVaMode = false;
      } else if (wasCombi && this.layers[0]?.inst) {
        // Switching from a Combi into Dual Layer: preserve Layer 0's sound without split traps
        const raw0 = this.layers[0].inst;
        if (raw0.startsWith("va:")) {
          const prog = this.layers[0].vaProg || getTritonProgramById(raw0.slice(3));
          if (prog) {
            this.layers[0].vaProg = prog;
            this.layers[0].name = prog.name || raw0;
          } else {
            delete this.layers[0].vaProg;
          }
        } else {
          const resolved0 = this.resolveBankKey(raw0);
          this.layers[0].inst = resolved0;
          this.activeSingleInst = resolved0;
          this.layers[0].name = HD_SOUNDBANKS[resolved0]?.name || resolved0;
          delete this.layers[0].vaProg;
        }
        delete this.layers[0].minNote;
        delete this.layers[0].maxNote;
        this.layers[0].minVel = 1;
        this.layers[0].maxVel = 127;
        this.layers[0].oct = 0;
        this.layers[0].muted = false;
        this.layers[0].solo = false;
        this.layers[0].gain = Math.max(0.85, this.layers[0].gain || 1.0);
        this.layers[0].enabled = true;
      } else {
        // Ensure Layer 0 matches current single PCM instrument with clean full-range state
        const rawFallback =
          this.activeSingleInst ||
          (this.layers[0]?.inst && !this.layers[0].inst.startsWith("va:")
            ? this.layers[0].inst
            : null) ||
          "acoustic_grand_piano";
        const primaryInst = this.resolveBankKey(rawFallback);
        this.activeSingleInst = primaryInst;
        if (this.layers[0]) {
          this.layers[0].inst = primaryInst;
          delete this.layers[0].vaProg;
          delete this.layers[0].minNote;
          delete this.layers[0].maxNote;
          this.layers[0].name = HD_SOUNDBANKS[primaryInst]?.name || primaryInst;
          this.layers[0].gain = 1.0;
          this.layers[0].pan = 0;
          this.layers[0].oct = 0;
          this.layers[0].minVel = 1;
          this.layers[0].maxVel = 127;
          this.layers[0].muted = false;
          this.layers[0].solo = false;
          this.layers[0].enabled = true;
        }
      }

      // Normalize Layer 1 (2nd sound / pad) so split/velocity leftovers never mask it
      if (this.layers[1]) {
        if (!this.layers[1].inst) {
          this.layers[1].inst = "string_ensemble_1";
          this.layers[1].name =
            HD_SOUNDBANKS["string_ensemble_1"]?.name || "String Ensemble 1";
        }
        if (this.layers[1].inst.startsWith("va:")) {
          const prog1 =
            this.layers[1].vaProg || getTritonProgramById(this.layers[1].inst.slice(3));
          if (prog1) this.layers[1].vaProg = prog1;
          else delete this.layers[1].vaProg;
        } else {
          delete this.layers[1].vaProg;
        }
        delete this.layers[1].minNote;
        delete this.layers[1].maxNote;
        delete this.layers[1].attackS;
        delete this.layers[1].releaseS;
        delete this.layers[1].cutoffHz;
        this.layers[1].minVel = 1;
        this.layers[1].maxVel = 127;
        this.layers[1].oct = 0;
        this.layers[1].muted = false;
        this.layers[1].solo = false;
        this.layers[1].gain = this.layers[1].gain > 0.1 ? this.layers[1].gain : 0.85;
        this.layers[1].enabled = true;
        if (this.isPadSound(this.layers[1].inst || this.layers[1].name)) {
          try {
            if (typeof localStorage === "undefined" || localStorage.getItem("soundgig_pad_ducking") !== "0") {
              this.isPadDuckingEnabled = true;
            }
          } catch (e) {}
        }
      }
      // Disable layers 2 & 3 so dual layer is clean 2-instrument layer
      if (this.layers[2]) this.layers[2].enabled = false;
      if (this.layers[3]) this.layers[3].enabled = false;

      this.isCombiMode = true;
    } else {
      if (this.layers[1]) {
        this.layers[1].enabled = false;
      }
      this.isCombiMode = false;
      this.activeCombi = null;
      if (this.layers[0]?.inst?.startsWith("va:") && this.layers[0]?.vaProg) {
        this.isTritonVaMode = true;
        this.activeTritonVaProg = this.layers[0].vaProg;
      }
    }

    this.syncPinnedInstruments();
    this.init();
    this.notifyLayerChange();
  }

  setDualLayerInstrument(instKey) {
    if (this.layers[1]) {
      delete this.layers[1].minNote;
      delete this.layers[1].maxNote;
      delete this.layers[1].attackS;
      delete this.layers[1].releaseS;
      delete this.layers[1].cutoffHz;
      this.layers[1].minVel = 1;
      this.layers[1].maxVel = 127;
      this.layers[1].oct = 0;
      this.layers[1].muted = false;
      this.layers[1].solo = false;
      this.layers[1].gain = 0.85;
    }
    if (instKey.startsWith("va:")) {
      const prog = getTritonProgramById(instKey.slice(3));
      if (prog && this.layers[1]) {
        this.layers[1].inst = instKey;
        this.layers[1].vaProg = prog;
        this.layers[1].name = prog.name;
      }
    } else {
      const resolved = this.resolveBankKey(instKey);
      if (this.layers[1]) {
        this.layers[1].inst = resolved;
        delete this.layers[1].vaProg;
        this.layers[1].name =
          HD_SOUNDBANKS[resolved]?.name ||
          HD_SOUNDBANKS[instKey]?.name ||
          resolved;
      }
      if (this.pcmEngine) {
        this.pcmEngine.preloadInstrument(resolved);
      }
    }
    if (this.isPadSound(instKey)) {
      this.isPadDuckingEnabled = true;
    }
    this.setDualLayerEnabled(true);
  }

  setSynthProgram(patchConfig) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    this._clearHeldNoteState();

    this.isSplitMode = false;
    this.isSynthMode = true;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.isCombiMode = false;
    this.synthPatch = patchConfig;
    synthEngine.activePatch = patchConfig;
    this.init();
    this.notifySplitChange();
  }

  setTritonVaProgram(prog) {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    tritonVaEngine.sustainPedal = false;
    this.vaAllNotesOff();
    synthEngine.panic();
    this._clearHeldNoteState();

    this.isSplitMode = false;
    this.isTritonVaMode = true;
    this.isCombiMode = false;
    this.isSynthMode = true;
    this.activeTritonVaProg = prog;
    audioCore.init();
    tritonVaEngine.setProgram(prog);
    this._syncWorkletParams(prog);
    if ((prog.id === "A045" || prog.ifx === "Talkbox") && audioCore.fxRack) {
      audioCore.fxRack.applyPreset("talkbox_vocal");
    }
    this.init();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  toggleCombiMode(enabled) {
    this.isCombiMode = enabled !== undefined ? enabled : !this.isCombiMode;
    if (this.isCombiMode) {
      this.isSplitMode = false;
      this.isSynthMode = false;
      this.isTritonVaMode = false;
      this.activeTritonVaProg = null;
      this.setSustainPedal(false);
      if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
      tritonVaEngine.allNotesOff();
      this.vaAllNotesOff();
      synthEngine.panic();
      this._clearHeldNoteState();

      // If single-instrument mode had disabled layers 1..3 and overwritten layer 0,
      // restore the active Combi preset (or default Combi) so all layers play!
      const enabledCount = Array.isArray(this.layers)
        ? this.layers.filter((l) => l && l.enabled && l.inst).length
        : 0;
      if (enabledCount <= 1 && !this.isDualLayerActive) {
        const targetCombiId =
          (this.activeCombi && COMBI_PRESETS[this.activeCombi.id]
            ? this.activeCombi.id
            : null) || "ballad_master";
        if (COMBI_PRESETS[targetCombiId]) {
          this.setCombiPreset(targetCombiId, { seamless: true });
          return;
        }
      }
    }
    this.init();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  syncLayerFx() {
    if (this.pcmEngine && this.pcmEngine.layerInserts) {
      this.layers.forEach((layer, idx) => {
        const bus = this.pcmEngine.layerInserts[idx];
        if (bus) {
          bus.setEffect(layer.fx || "clean");
          if (typeof bus.setPan === "function") {
            bus.setPan(layer.pan || 0);
          }
          if (typeof bus.setEq === "function") {
            bus.setEq(layer.eq || null);
          }
          if (typeof bus.setComp === "function") {
            bus.setComp(layer.comp || null);
          }
          if (typeof bus.setAuxSends === "function") {
            bus.setAuxSends(layer.reverbSendA || 0, layer.reverbSendB || 0);
          }
        }
      });
    }
  }

  /**
   * Re-attaches resolved Triton VA programs to layers whose `inst` is a
   * "va:<progId>" key. Every path that assigns `this.layers` from a cloned or
   * deserialized source MUST call this: `vaProg` is a live program object, so
   * JSON cloning and session restore both drop it. Without it a VA layer falls
   * through to playNote("va:A045"), which is not a PCM bank and is silently
   * discarded - the layer goes quiet instead of erroring.
   */
  _resolveLayerVaProgs(layers) {
    if (!Array.isArray(layers)) return;
    for (const layer of layers) {
      if (layer && layer.inst && layer.inst.startsWith("va:")) {
        const prog = getTritonProgramById(layer.inst.slice(3));
        if (prog) layer.vaProg = prog;
        else delete layer.vaProg;
      }
    }
  }

  /**
   * Collects fire-and-forget preload promises for a preset's layers. Only
   * instruments that are NOT already decoded are tracked — already-decoded
   * layers resolve instantly and must not flash a "loading" state. VA layers
   * resolve their Triton program inline (no async work).
   */
  _collectPreloadPromises(layers, enabled) {
    const promises = [];
    if (!enabled) return promises;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (layer.inst && layer.inst.startsWith("va:")) {
        const prog = getTritonProgramById(layer.inst.slice(3));
        if (prog) layer.vaProg = prog;
      } else if (layer.inst && this.pcmEngine) {
        const resolved = this.resolveBankKey(layer.inst);
        const decoded = this.pcmEngine.decodedBuffers?.get(resolved);
        if (decoded && decoded.size > 0) continue;
        promises.push(
          this.pcmEngine.preloadInstrument(resolved).catch(() => {}),
        );
      }
    }
    return promises;
  }

  /**
   * Notifies the onSoundLoadingCallback while a selected preset's instruments
   * decode (true → false). The end callback re-syncs the display to the
   * CURRENT state, so a preset switched mid-load shows correctly.
   */
  _trackSoundLoading(promises, presetName) {
    const pending = (promises || []).filter(
      (p) => p && typeof p.then === "function",
    );
    if (pending.length === 0) return;
    if (typeof this.onSoundLoadingCallback === "function") {
      try {
        this.onSoundLoadingCallback(true, presetName);
      } catch (e) {}
    }
    Promise.all(pending).finally(() => {
      if (typeof this.onSoundLoadingCallback === "function") {
        try {
          this.onSoundLoadingCallback(false, presetName);
        } catch (e) {}
      }
    });
  }

  /**
   * Speculative preload (P1): decodes a preset's instruments BEFORE it is
   * selected — wired to pointerenter/pointerdown on preset chips. Fire-and-
   * forget, budget-guarded, deduped by preloadInstrument, and never touches
   * the live layer state. Starting the fetch/decode a beat earlier (hover on
   * desktop, press-first on touch) removes most of the perceived lag when a
   * still-decoding preset is tapped.
   */
  preloadCombi(presetId) {
    const combi = COMBI_PRESETS[presetId];
    if (!combi || !Array.isArray(combi.layers)) return;
    let preloadEnabled = true;
    if (
      this.pcmEngine &&
      typeof this.pcmEngine.getDecodedBufferStats === "function"
    ) {
      const stats = this.pcmEngine.getDecodedBufferStats();
      const currentBytes = stats?.bytes || 0;
      const budget = stats?.budget || this.pcmEngine._getDecodedMemoryBudget();
      const pcmLayers = combi.layers.filter(
        (l) => l.inst && !l.inst.startsWith("va:"),
      ).length;
      if (currentBytes + pcmLayers * 1024 * 1024 > budget * 0.8)
        preloadEnabled = false;
    }
    if (!preloadEnabled) return;
    for (let i = 0; i < combi.layers.length; i++) {
      const layer = combi.layers[i];
      if (!layer.inst || layer.inst.startsWith("va:")) continue;
      if (this.pcmEngine) {
        this.pcmEngine
          .preloadInstrument(this.resolveBankKey(layer.inst))
          .catch(() => {});
      }
    }
  }

  async setCombiPreset(presetId, { seamless = true } = {}) {
    if (!COMBI_PRESETS[presetId]) return;

    try {
      localStorage.removeItem("soundgig_active_patch_id");
    } catch (e) {}

    const newCombi = COMBI_PRESETS[presetId];

    if (!seamless) {
      // Hard reset requested (e.g. panic or clean init)
      this.setSustainPedal(false);
      if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
      tritonVaEngine.allNotesOff();
      this.vaAllNotesOff();
      synthEngine.panic();
      if (this._workletReady && this._workletNode)
        this._workletNode.allNotesOff();
      this._clearHeldNoteState();
    } else {
      // Seamless transition: existing sounding notes continue ringing & release naturally
      // Clean up held note tracking for new strokes only
      if (typeof this._cleanOrphanHeldNotes === "function") {
        this._cleanOrphanHeldNotes();
      }
    }

    this.activeCombi = newCombi;
    this.isCombiMode = true;
    this.isSplitMode = false;
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.isDualLayerActive = false;
    // Preserve worklet nodes across combi changes — only update layer state,
    // don't recreate worklets which causes 2-4s main-thread blocks on Android.
    this.layers = JSON.parse(JSON.stringify(this.activeCombi.layers));
    // Guard: always guarantee exactly 4 layers in combi mode
    while (this.layers.length < 4) {
      const idx = this.layers.length;
      this.layers.push({
        id: idx,
        name: idx === 3 ? "Sub / Bass Layer" : `Layer ${idx + 1}`,
        inst: "synth_bass_1",
        fx: "clean",
        gain: 0.7,
        pan: 0,
        oct: idx === 3 ? -1 : 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
      });
    }
    this.layers.forEach((l) => {
      l.solo = false;
    });
    this._resolveLayerVaProgs(this.layers);

    // Budget guard: if decoded RAM is near budget, skip eager preloads and
    // let layer instruments lazy-decode on first note (prevents OOM on low-RAM).
    let preloadEnabled = true;
    if (
      this.pcmEngine &&
      typeof this.pcmEngine.getDecodedBufferStats === "function"
    ) {
      const stats = this.pcmEngine.getDecodedBufferStats();
      const currentBytes = stats?.bytes || 0;
      const budget = stats?.budget || this.pcmEngine._getDecodedMemoryBudget();
      const pcmLayers = this.layers.filter(
        (l) => l.inst && !l.inst.startsWith("va:"),
      ).length;
      if (currentBytes + pcmLayers * 1024 * 1024 > budget * 0.8)
        preloadEnabled = false;
    }
    // Fire-and-forget preloads - don't block UI thread
    const preloadPromises = this._collectPreloadPromises(
      this.layers,
      preloadEnabled,
    );
    // Surface "sound loading" on the HUD until every layer is playback-ready —
    // a still-decoding preset shows progress instead of silent lag.
    this._trackSoundLoading(preloadPromises, this.activeCombi.name);

    // NO init() call - engine already initialized at startup
    // Only sync layer FX
    this.syncLayerFx();

    // Always apply FX preset when switching combi presets
    if (audioCore.fxRack) {
      const fxPreset =
        this.activeCombi.fxPreset ||
        DEFAULT_COMBI_FX_PRESETS[this.activeCombi.id] ||
        null;
      audioCore.fxRack.applyPreset(fxPreset);
    }

    if (INSTRUMENT_PATCHES[presetId]) {
      synthEngine.activePatch = INSTRUMENT_PATCHES[presetId];
    }
    this.syncPinnedInstruments();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  setLayerFx(layerIndex, fxId) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].fx = fxId || "clean";
      this.init();
      if (
        this.pcmEngine &&
        this.pcmEngine.layerInserts &&
        this.pcmEngine.layerInserts[layerIndex]
      ) {
        this.pcmEngine.layerInserts[layerIndex].setEffect(fxId);
      }
      this.notifyLayerChange();
    }
  }

  setLayerSustain(layerIndex, enabled) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].sustain = Boolean(enabled);
      this.notifyLayerChange();
    }
  }

  setLayerExpression(layerIndex, enabled) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].expressionEnabled = Boolean(enabled);
      this.notifyLayerChange();
    }
  }

  setLayerModWheel(layerIndex, enabled) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].modWheelEnabled = Boolean(enabled);
      this.notifyLayerChange();
    }
  }

  setLayerFxSend(layerIndex, send) {
    if (this.layers[layerIndex]) {
      const v = Number(send);
      this.layers[layerIndex].fxSend = Number.isFinite(v)
        ? Math.max(0, Math.min(1, v))
        : 1.0;
      this.notifyLayerChange();
    }
  }

  setLayerEqBand(layerIndex, band, db) {
    if (!this.layers[layerIndex]) return;
    const key =
      band === "low"
        ? "eqLowDb"
        : band === "mid"
          ? "eqMidDb"
          : band === "high"
            ? "eqHighDb"
            : null;
    if (!key) return;
    const v = Number(db);
    this.layers[layerIndex][key] = Number.isFinite(v)
      ? Math.max(-12, Math.min(12, v))
      : 0;
    this.notifyLayerChange();
  }

  addLayer(preset = {}) {
    if (!Array.isArray(this.layers)) this.layers = [];
    if (this.layers.length >= MAX_COMBI_LAYERS) return null;
    const idx = this.layers.length;
    const layer = {
      id: idx,
      name: `Layer ${idx + 1}`,
      inst: "roland_sc55_warm_pad",
      fx: "clean",
      gain: 0.55,
      pan: 0,
      oct: 0,
      minVel: 1,
      maxVel: 127,
      enabled: true,
      sustain: true,
      expressionEnabled: true,
      modWheelEnabled: true,
      fxSend: 1.0,
      eqLowDb: 0,
      eqMidDb: 0,
      eqHighDb: 0,
      ...preset,
    };
    layer.id = idx;
    this.layers.push(layer);
    this.isCombiMode = true;
    this.isSynthMode = false;
    this.syncPinnedInstruments?.();
    this.notifyLayerChange?.();
    return layer;
  }

  removeLayer(layerIndex) {
    if (!Array.isArray(this.layers)) return false;
    if (layerIndex < 4 || layerIndex >= this.layers.length) return false;
    this.layers.splice(layerIndex, 1);
    for (let i = 0; i < this.layers.length; i++) {
      if (this.layers[i]) this.layers[i].id = i;
    }
    this.syncPinnedInstruments?.();
    this.notifyLayerChange?.();
    return true;
  }

  toggleLayer(layerIndex, enabled) {
    if (layerIndex === 1 && !this.isCombiMode) {
      this.setDualLayerEnabled(enabled);
      return;
    }
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].enabled =
        enabled !== undefined ? enabled : !this.layers[layerIndex].enabled;
      this.isCombiMode = true;
      this.isSynthMode = false;
      this.syncPinnedInstruments();
      this.init();
      this.notifyLayerChange();
    }
  }

  toggleLayerSolo(layerIndex) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].solo = !this.layers[layerIndex].solo;
      this.notifyLayerChange();
    }
  }

  _notifyLayerActivity(layerIndex, velocity, gain) {
    if (this.layers[layerIndex]) {
      const velNorm = Math.max(0.05, Math.min(1.0, (velocity || 95) / 127));
      this.layers[layerIndex].activityLevel = Math.min(1.0, velNorm * Math.max(0.15, gain ?? 0.85));
      this.layers[layerIndex]._activityTime = Date.now();
    }
    if (this.onLayerActivityCallback) {
      try {
        this.onLayerActivityCallback(layerIndex, velocity, gain);
      } catch (e) {}
    }
    for (const cb of this._layerActivityListeners) {
      try {
        cb(layerIndex, velocity, gain);
      } catch (e) {}
    }
  }

  setLayerGain(layerIndex, gain) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].gain = Math.max(0, Math.min(1.5, gain));
      this.notifyLayerChange();
    }
  }

  setLayerPan(layerIndex, pan) {
    if (this.layers[layerIndex]) {
      const p = Math.max(-1, Math.min(1, Number(pan) || 0));
      this.layers[layerIndex].pan = p;
      this.init();
      const bus = this.pcmEngine?.layerInserts?.[layerIndex];
      if (bus && typeof bus.setPan === "function") {
        bus.setPan(p);
      }
      this.notifyLayerChange();
    }
  }

  setLayerEq(layerIndex, eqState) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].eq = eqState ? { ...eqState } : null;
      this.init();
      const bus = this.pcmEngine?.layerInserts?.[layerIndex];
      if (bus && typeof bus.setEq === "function") {
        bus.setEq(this.layers[layerIndex].eq);
      }
      this.saveSessionSoon();
    }
  }

  setLayerComp(layerIndex, compState) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].comp = compState ? { ...compState } : null;
      this.init();
      const bus = this.pcmEngine?.layerInserts?.[layerIndex];
      if (bus && typeof bus.setComp === "function") {
        bus.setComp(this.layers[layerIndex].comp);
      }
      this.saveSessionSoon();
    }
  }

  getLayerCompReductionDb(layerIndex) {
    const bus = this.pcmEngine?.layerInserts?.[layerIndex];
    if (bus && typeof bus.getCompReductionDb === "function") {
      return bus.getCompReductionDb();
    }
    return 0;
  }

  setLayerAuxSend(layerIndex, sendA, sendB) {
    const layer = this.layers[layerIndex];
    if (!layer) return;
    if (sendA !== undefined && sendA !== null) {
      layer.reverbSendA = Math.max(0, Math.min(1, Number(sendA) || 0));
    }
    if (sendB !== undefined && sendB !== null) {
      layer.reverbSendB = Math.max(0, Math.min(1, Number(sendB) || 0));
    }
    this.init();
    const bus = this.pcmEngine?.layerInserts?.[layerIndex];
    if (bus && typeof bus.setAuxSends === "function") {
      bus.setAuxSends(layer.reverbSendA || 0, layer.reverbSendB || 0);
    }
    this.saveSessionSoon();
  }

  setLayerOctave(layerIndex, oct) {
    if (this.layers[layerIndex]) {
      this.layers[layerIndex].oct = Math.max(-2, Math.min(2, oct));
      this.notifyLayerChange();
    }
  }

  setLayerKeyRange(layerIndex, minNote, maxNote) {
    const layer = this.layers[layerIndex];
    if (!layer) return;
    const lo = Math.max(0, Math.min(127, Math.round(Number(minNote) || 0)));
    const hi = Math.max(0, Math.min(127, Math.round(Number(maxNote) || 127)));
    layer.minNote = Math.min(lo, hi);
    layer.maxNote = Math.max(lo, hi);
    this.notifyLayerChange();
  }

  setLayerVelRange(layerIndex, minVel, maxVel) {
    const layer = this.layers[layerIndex];
    if (!layer) return;
    const lo = Math.max(1, Math.min(127, Math.round(Number(minVel) || 1)));
    const hi = Math.max(1, Math.min(127, Math.round(Number(maxVel) || 127)));
    layer.minVel = Math.min(lo, hi);
    layer.maxVel = Math.max(lo, hi);
    this.notifyLayerChange();
  }

  setLayerInstrument(layerIndex, instKey) {
    // If not in Combi mode, changing layer 1 triggers the simple Dual Layer feature
    if (layerIndex === 1 && !this.isCombiMode) {
      this.setDualLayerInstrument(instKey);
      return;
    }
    if (!this.layers[layerIndex]) return;

    if (!instKey) {
      this.layers[layerIndex].inst = null;
      delete this.layers[layerIndex].vaProg;
      this.layers[layerIndex].name = "Empty Layer";
      this.syncPinnedInstruments();
      this.notifyLayerChange();
      return;
    }

    if (instKey.startsWith("va:")) {
      const prog = getTritonProgramById(instKey.slice(3));
      if (prog) {
        this.layers[layerIndex].inst = instKey;
        this.layers[layerIndex].vaProg = prog;
        this.layers[layerIndex].name = prog.name;
      }
    } else {
      const resolvedKey = this.resolveBankKey(instKey);
      this.layers[layerIndex].inst = resolvedKey;
      delete this.layers[layerIndex].vaProg;
      this.layers[layerIndex].name =
        HD_SOUNDBANKS[resolvedKey]?.name ||
        HD_SOUNDBANKS[instKey]?.name ||
        instKey;
      if (this.pcmEngine) {
        this.pcmEngine.preloadInstrument(resolvedKey);
      }
    }
    this.isCombiMode = true;
    this.isSynthMode = false;
    this.syncPinnedInstruments();
    this.init();
    this.notifyLayerChange();
  }

  clearAllLayers() {
    this.setSustainPedal(false);
    if (this.pcmEngine) this.pcmEngine.allNotesOff(true);
    tritonVaEngine.allNotesOff();
    this.vaAllNotesOff();
    synthEngine.panic();
    if (this._workletReady && this._workletNode)
      this._workletNode.allNotesOff();
    this._clearHeldNoteState();

    this.isCombiMode = true;
    this.isSplitMode = false;
    this.isSynthMode = false;
    this.isTritonVaMode = false;
    this.activeTritonVaProg = null;
    this.isDualLayerActive = false;

    this.layers = [
      {
        id: 0,
        name: "Stage Grand Piano",
        inst: "acoustic_grand_piano",
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: true,
        solo: false,
      },
      {
        id: 1,
        name: "Empty Layer",
        inst: null,
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
        solo: false,
      },
      {
        id: 2,
        name: "Empty Layer",
        inst: null,
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
        solo: false,
      },
      {
        id: 3,
        name: "Empty Layer",
        inst: null,
        fx: "clean",
        gain: 0.85,
        pan: 0,
        oct: 0,
        minVel: 1,
        maxVel: 127,
        enabled: false,
        solo: false,
      },
    ];

    this.activeCombi = {
      id: "init",
      name: "Init Program",
      category: "User Custom",
      layers: JSON.parse(JSON.stringify(this.layers)),
    };

    if (this.pcmEngine) {
      this.pcmEngine.preloadInstrument("acoustic_grand_piano");
    }
    this.syncLayerFx();
    this.syncPinnedInstruments();
    this.notifyLayerChange();
    this.notifySplitChange();
  }

  toggleSplitMode(enabled) {
    this.isSplitMode = enabled !== undefined ? enabled : !this.isSplitMode;
    this.notifySplitChange();
  }

  notifySplitChange() {
    if (rustBridge.enabled) {
      rustBridge.queuePatchSync(this);
    }
    if (this.onSplitChangeCallback) {
      try {
        this.onSplitChangeCallback(this.isSplitMode);
      } catch (e) {}
    }
    for (const cb of this.splitChangeListeners) {
      try {
        cb(this.isSplitMode);
      } catch (e) {}
    }
    this.saveSessionSoon();
  }

  addSplitChangeListener(cb) {
    if (typeof cb === "function") this.splitChangeListeners.add(cb);
  }

  removeSplitChangeListener(cb) {
    this.splitChangeListeners.delete(cb);
  }

  splitZone(zoneKey) {
    return this.splitZones[zoneKey === "upper" ? "upper" : "lower"];
  }

  /**
   * Recomputes the PCM engine's "never evict" pin set from whatever sound is
   * currently selected (single instrument, combi layers, split zones). This is
   * what guarantees the budget evictor never drops the sound being performed —
   * only long-idle instruments — so no hiss/lag/decoded-notes regressions.
   */
  syncPinnedInstruments() {
    if (
      !this.pcmEngine ||
      typeof this.pcmEngine.setPinnedInstruments !== "function"
    )
      return;
    const ids = new Set();
    if (this.activeSingleInst) {
      ids.add(this.resolveBankKey(this.activeSingleInst));
    }
    if (this.isCombiMode && this.layers) {
      for (const layer of this.layers) {
        if (
          layer &&
          layer.enabled &&
          layer.inst &&
          !layer.inst.startsWith("va:")
        ) {
          ids.add(this.resolveBankKey(layer.inst));
        }
      }
    }
    if (this.isSplitMode && this.splitZones) {
      for (const key of Object.keys(this.splitZones)) {
        const zone = this.splitZones[key];
        if (zone && zone.inst && !zone.inst.startsWith("va:")) {
          ids.add(this.resolveBankKey(zone.inst));
        }
      }
    }
    this.pcmEngine.setPinnedInstruments(ids);
    if (typeof this.pcmEngine._safeEvictDecodedBuffers === "function") {
      this.pcmEngine._safeEvictDecodedBuffers(true);
    }
  }

  setSplitPointMidi(midi) {
    this.splitPointMidi = Math.max(21, Math.min(108, Math.round(midi)));
    this.notifySplitChange();
  }

  setSplitZoneInstrument(zoneKey, instKey) {
    const zone = this.splitZone(zoneKey);
    if (!zone || !instKey) return;
    if (instKey.startsWith("va:")) {
      const prog = getTritonProgramById(instKey.slice(3));
      if (prog) {
        zone.inst = "va:" + prog.id;
        zone.name = prog.name;
        zone.vaProg = prog;
      }
    } else {
      const resolved = this.resolveBankKey(instKey);
      zone.inst = resolved;
      delete zone.vaProg;
      zone.name =
        HD_SOUNDBANKS[resolved]?.name ||
        HD_SOUNDBANKS[instKey]?.name ||
        instKey;
    }
    this.init();
    this.notifySplitChange();
  }

  setSplitZoneStack(zoneKey) {
    // "Follow current stack": upper zone plays the active combi/single program
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.inst = null;
    zone.name = "Current Stack";
    delete zone.vaProg;
    this.notifySplitChange();
  }

  setSplitZoneFx(zoneKey, fxId) {
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.fx = fxId || "clean";
    this.init();
    if (
      this.pcmEngine &&
      this.pcmEngine.splitZoneInserts &&
      this.pcmEngine.splitZoneInserts[zoneKey]
    ) {
      this.pcmEngine.splitZoneInserts[zoneKey].setEffect(zone.fx);
    }
    this.notifySplitChange();
  }

  setSplitZoneGain(zoneKey, gain) {
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.gain = Math.max(0, Math.min(1.5, gain));
    this.notifySplitChange();
  }

  setSplitZoneOctave(zoneKey, oct) {
    const zone = this.splitZone(zoneKey);
    if (!zone) return;
    zone.oct = Math.max(-2, Math.min(2, oct));
    this.notifySplitChange();
  }

  syncSplitFx() {
    if (this.pcmEngine && this.pcmEngine.splitZoneInserts) {
      ["lower", "upper"].forEach((key) => {
        const zone = this.splitZones[key];
        if (zone && this.pcmEngine.splitZoneInserts[key]) {
          this.pcmEngine.splitZoneInserts[key].setEffect(zone.fx || "clean");
        }
      });
    }
  }

  noteOn(midiNote, velocity = 95, when = 0) {
    if (!rustBridge.enabled) {
      if (!this.pcmEngine) this.init();
      audioCore.ensureRunning();
    }

    try {
      midiOutManager.noteOn(midiOutManager.channel, midiNote, velocity);
    } catch (e) {}

    // 1:1 Instant Synchronous Visual Key Trigger (True 0.00ms touch-to-visual response)
    if (this.onNoteChangeCallback) {
      if (when === 0) {
        try {
          this.onNoteChangeCallback(midiNote, true, velocity);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => this.onNoteChangeCallback(midiNote, true, velocity),
          this._visualDelayMs(when),
        );
      }
    }
    if (
      synthEngine.onNoteChangeCallback &&
      synthEngine.onNoteChangeCallback !== this.onNoteChangeCallback
    ) {
      if (when === 0) {
        try {
          synthEngine.onNoteChangeCallback(midiNote, true, velocity);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => synthEngine.onNoteChangeCallback(midiNote, true, velocity),
          this._visualDelayMs(when),
        );
      }
    }

    // Interactive Note Hooks (Piano Tutor & learning monitors).
    // Hook contract: hook(note, pressed, velocity, when) — `when` lets consumers
    // distinguish LIVE user input (when === 0) from scheduled players (looper,
    // arpeggiator, demo) which pass a future time > 0. Backward compatible: older
    // hooks simply ignore the extra argument.
    if (this._noteHooks && this._noteHooks.size > 0) {
      if (when === 0) {
        for (const hook of this._noteHooks) {
          try {
            hook(midiNote, true, velocity, when);
          } catch (e) {}
        }
      } else {
        this._scheduleVisual(
          () => {
            if (!this._noteHooks) return;
            for (const hook of this._noteHooks) {
              try {
                hook(midiNote, true, velocity, when);
              } catch (e) {}
            }
          },
          this._visualDelayMs(when),
        );
      }
    }

    const now = when > 0 ? when : audioCore.ctx ? audioCore.ctx.currentTime : 0;

    // Live held-note tracking: a key held with no sustain pedal rings for
    // heldNoteSec, then fades. Scheduled (when > 0) notes arm the timer at
    // their scheduled play time.
    this.heldNotes.add(midiNote);
    this._armHeldNoteTimer(midiNote, now);

    // Native Rust DSP fast path: bypass ALL WebAudio PCM/VA/Synth synthesis
    if (rustBridge.enabled) {
      rustBridge.noteOn(
        midiNote,
        velocity,
        when,
        audioCore.now(),
      );
      return;
    }

    if (audioCore.fxRack?.talkbox && audioCore.fxRack.talkbox.enabled) {
      audioCore.fxRack.talkbox.triggerVocalAttack(velocity);
    }

    // Split zone: route through the dedicated zone bus (triggers assigned instrument
    // or the current stack, so each half gets its own insert FX like a combi strip)
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");

      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5).noteOn(
            transposedMidi,
            velocity,
            when,
          );
        } else if (this.pcmEngine) {
          const dest =
            this.pcmEngine.splitZoneInserts &&
            this.pcmEngine.splitZoneInserts[isLower ? "lower" : "upper"]
              ? this.pcmEngine.splitZoneInserts[isLower ? "lower" : "upper"]
                  .input
              : null;
          this.pcmEngine.playNote(
            zone.inst,
            transposedMidi,
            velocity,
            zone.gain,
            null,
            dest,
            when,
          );
        }
        return;
      }
      // current-stack zone: fall through to normal routing (combi/single/VA)
    }

    // Triton VA mode: real oscillator engine plays the program's own waveforms
    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOn(midiNote, velocity, when);
      return;
    }

    // ALL MODES use PCM samples — never raw oscillator voices
    if (this.isCombiMode) {
      // Ambient Pad dynamic ducking: when lead strikes, dip background pad layers (1-3) smoothly
      // so lead melody is clean and pronounced, independent of sustain pedal or held keys
      if (this.isPadDuckingEnabled && this.layers[0]?.enabled && velocity > 20) {
        if (this.pcmEngine && this.pcmEngine.layerInserts) {
          const ctx = audioCore.ctx;
          if (ctx) {
            const duckTime = now > 0 ? now : ctx.currentTime;
            for (let j = 1; j < 4; j++) {
              if (this.pcmEngine.layerInserts[j]) {
                const param = this.pcmEngine.layerInserts[j].input.gain;
                param.cancelScheduledValues(duckTime);
                param.setValueAtTime(param.value, duckTime);
                // Smooth musical breathing: dip down to 0.36 (-8.8 dB) over 18ms,
                // hold through the lead note attack, then breathe back smoothly over 380ms
                param.setTargetAtTime(0.36, duckTime, 0.018);
                param.setTargetAtTime(1.0, duckTime + 0.12, 0.38);
              }
            }
          }
        }
      }

      // Equal-Loudness RMS Preset Normalizer: compute per-layer RMS power using
      // calibrated trim gains. Boosts quiet presets and normalizes dense stacks
      // so all presets across the app maintain a consistent, solid volume level.
      const TARGET_RMS = 1.1;
      let sumPower = 0;
      for (let i = 0; i < this.layers.length; i++) {
        const layer = this.layers[i];
        if (!layer.enabled) continue;
        if (velocity < (layer.minVel || 1) || velocity > (layer.maxVel || 127))
          continue;
        const g = layer.gain ?? 1.0;
        const t = layer.vaProg ? 0.82 : getInstrumentTrimGain(layer.inst);
        sumPower += g * t * (g * t);
      }
      const rms = Math.sqrt(sumPower);
      // Directly scale combis to target RMS reference without dampening quiet presets
      const combiScale =
        rms > 0.05 ? Math.max(0.6, Math.min(1.65, TARGET_RMS / rms)) : 1.0;

      // Chord headroom: only attenuate dense 5+ note clusters; 1–4 note chords
      // retain full volume and power without choking.
      const polyHeadroom =
        this.heldNotes.size > 4
          ? Math.min(1.0, 2.0 / Math.sqrt(this.heldNotes.size))
          : 1.0;

      // COMBI MODE: Synchronous sample-0 trigger on all enabled PCM layers
      const hasSolo = this.layers.some((l) => l.solo);
      for (let i = 0; i < this.layers.length; i++) {
        const layer = this.layers[i];
        if (!layer.enabled) continue;
        if (hasSolo && !layer.solo) continue;
        if (velocity < (layer.minVel || 1) || velocity > (layer.maxVel || 127))
          continue;
        if (layer.minNote != null && midiNote < layer.minNote) continue;
        if (layer.maxNote != null && midiNote > layer.maxNote) continue;
        const isLeadLayer = i === 0;
        const isBassLayer =
          !isLeadLayer &&
          /(bass|sub)/i.test((layer.name || "") + " " + (layer.inst || ""));
        if (isBassLayer && midiNote > (layer.maxNote || 60)) continue;

        // Velocity decoupling: ambient pad layers are capped and compressed so emotional
        // fortissimo strikes on piano never cause harsh, overpowering pad blasts
        const isPadVoice = i > 0 && this.isPadSound(layer.inst || layer.name);
        const effectiveVelocity = isPadVoice
          ? Math.round(20 + Math.min(48, velocity * 0.48))
          : velocity;

        // Stage workstation standard: background pad/string layers sit at a balanced,
        // warm cushion level (-4.2 dB, 0.62x) behind the lead instrument so they
        // compliment without smothering the melody.
        const layerRoleTrim = isPadVoice ? 0.62 : 1.0;
        const effectiveGain =
          (layer.gain ?? 1.0) * combiScale * polyHeadroom * layerRoleTrim;
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + layer.oct * 12),
        );
        if (layer.vaProg && (!layer.inst || layer.inst.startsWith("va:"))) {
          this.getVaEngineFor(layer.vaProg, effectiveGain, i).noteOn(
            transposedMidi,
            effectiveVelocity,
            when,
          );
        } else if (layer.inst && layer.inst.startsWith("va:")) {
          // A VA layer whose program failed to resolve must NOT fall through to
          // playNote() - "va:A045" is not a PCM bank and would be dropped
          // silently, making the layer look like a broken preset.
          const prog = getTritonProgramById(layer.inst.slice(3));
          if (prog) {
            this.getVaEngineFor(prog, effectiveGain, i).noteOn(
              transposedMidi,
              effectiveVelocity,
              when,
            );
          }
        } else if (this.pcmEngine && layer.inst) {
          this.pcmEngine.playNote(
            this.resolveBankKey(layer.inst),
            transposedMidi,
            effectiveVelocity,
            effectiveGain,
            i,
            null,
            when,
          );
        }
        this._notifyLayerActivity(i, effectiveVelocity, effectiveGain);
      }
    } else {
      // SINGLE PROGRAM MODE: Normalized to match combi loudness reference
      const singleTrim = getInstrumentTrimGain(this.activeSingleInst);
      const singleGain =
        singleTrim > 0.05 ? Math.min(1.4, 1.1 / singleTrim) : 1.0;
      if (this.pcmEngine) {
        this.pcmEngine.playNote(
          this.activeSingleInst,
          midiNote,
          velocity,
          singleGain,
          null,
          null,
          when,
        );
      }
    }
  }

  noteOff(midiNote, when = 0) {
    audioCore.ensureRunning();

    try {
      midiOutManager.noteOff(midiOutManager.channel, midiNote);
    } catch (e) {}

    // 1:1 Instant Synchronous Visual Key Release
    if (this.onNoteChangeCallback) {
      if (when === 0) {
        try {
          this.onNoteChangeCallback(midiNote, false, 0);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => this.onNoteChangeCallback(midiNote, false, 0),
          this._visualDelayMs(when),
        );
      }
    }
    if (
      synthEngine.onNoteChangeCallback &&
      synthEngine.onNoteChangeCallback !== this.onNoteChangeCallback
    ) {
      if (when === 0) {
        try {
          synthEngine.onNoteChangeCallback(midiNote, false, 0);
        } catch (e) {}
      } else {
        this._scheduleVisual(
          () => synthEngine.onNoteChangeCallback(midiNote, false, 0),
          this._visualDelayMs(when),
        );
      }
    }

    // Interactive Note Hooks (Piano Tutor & learning monitors)
    if (this._noteHooks && this._noteHooks.size > 0) {
      if (when === 0) {
        for (const hook of this._noteHooks) {
          try {
            hook(midiNote, false, 0, when);
          } catch (e) {}
        }
      } else {
        this._scheduleVisual(
          () => {
            if (!this._noteHooks) return;
            for (const hook of this._noteHooks) {
              try {
                hook(midiNote, false, 0, when);
              } catch (e) {}
            }
          },
          this._visualDelayMs(when),
        );
      }
    }

    // Key lifted: stop the held-note timer; the note's tail is now governed by
    // the normal release / sustain-pedal path.
    this.heldNotes.delete(midiNote);
    this._clearHeldNoteTimer(midiNote);

    if (rustBridge.enabled) {
      rustBridge.noteOff(
        midiNote,
        when,
        audioCore.now(),
      );
      return;
    }



    // Split zone release mirrors the noteOn routing (zone bus + VA/PCM)
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");

      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5).noteOff(
            transposedMidi,
            when,
          );
        } else if (this.pcmEngine) {
          this.pcmEngine.stopNote(zone.inst, transposedMidi, when);
        }
        return;
      }
      // current-stack zone: fall through to normal routing (combi/single/VA)
    }

    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOff(midiNote, when);
      return;
    }
    if (this.isSynthMode) {
      synthEngine.noteOff(midiNote);
      if (synthEngine.isDualLayer) {
        synthEngine.releaseLayerVoice(midiNote);
      }
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (layer.minNote != null && midiNote < layer.minNote) continue;
          if (layer.maxNote != null && midiNote > layer.maxNote) continue;
          const isBassLayer =
            i > 0 &&
            /(bass|sub)/i.test((layer.name || "") + " " + (layer.inst || ""));
          if (isBassLayer && midiNote > (layer.maxNote || 60)) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          if (layer.vaProg) {
            this.getVaEngineFor(layer.vaProg, layer.gain, i).noteOff(
              transposedMidi,
              when,
            );
          } else {
            this.pcmEngine.stopNote(layer.inst, transposedMidi, when, i);
          }
        }
      } else {
        this.pcmEngine.stopNote(this.activeSingleInst, midiNote, when);
      }
    }
  }

  fastNoteOff(midiNote, when = 0) {
    audioCore.ensureRunning();

    if (this.onNoteChangeCallback) {
      try {
        this.onNoteChangeCallback(midiNote, false, 0);
      } catch (e) {}
    }
    if (
      synthEngine.onNoteChangeCallback &&
      synthEngine.onNoteChangeCallback !== this.onNoteChangeCallback
    ) {
      try {
        synthEngine.onNoteChangeCallback(midiNote, false, 0);
      } catch (e) {}
    }

    this.heldNotes.delete(midiNote);
    this._clearHeldNoteTimer(midiNote);



    // Split zone release
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");

      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5).noteOff(
            transposedMidi,
            when,
          );
        } else if (this.pcmEngine) {
          if (typeof this.pcmEngine.fastStopNote === "function") {
            this.pcmEngine.fastStopNote(zone.inst, transposedMidi, when);
          } else {
            this.pcmEngine.stopNote(zone.inst, transposedMidi, when);
          }
        }
        return;
      }
    }

    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOff(midiNote, when);
      return;
    }
    if (this.isSynthMode) {
      synthEngine.noteOff(midiNote);
      if (synthEngine.isDualLayer) {
        synthEngine.releaseLayerVoice(midiNote);
      }
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (layer.minNote != null && midiNote < layer.minNote) continue;
          if (layer.maxNote != null && midiNote > layer.maxNote) continue;
          const isBassLayer =
            i > 0 &&
            /(bass|sub)/i.test((layer.name || "") + " " + (layer.inst || ""));
          if (isBassLayer && midiNote > (layer.maxNote || 60)) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          if (layer.vaProg) {
            this.getVaEngineFor(layer.vaProg, layer.gain, i).noteOff(
              transposedMidi,
              when,
            );
          } else {
            if (typeof this.pcmEngine.fastStopNote === "function") {
              this.pcmEngine.fastStopNote(layer.inst, transposedMidi, when, i);
            } else {
              this.pcmEngine.stopNote(layer.inst, transposedMidi, when);
            }
          }
        }
      } else {
        if (typeof this.pcmEngine.fastStopNote === "function") {
          this.pcmEngine.fastStopNote(
            this.activeSingleInst,
            midiNote,
            when,
            null,
          );
        } else {
          this.pcmEngine.stopNote(this.activeSingleInst, midiNote, when);
        }
      }
    }
  }

  setNoteExpression(midiNote, relativeY) {
    if (rustBridge.enabled) return;
    if (!this.pcmEngine) this.init();

    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");
      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (this.pcmEngine)
          this.pcmEngine.setNoteExpression(transposedMidi, relativeY);
        return;
      }
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (!layer.enabled) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          this.pcmEngine.setNoteExpression(transposedMidi, relativeY);
        }
      } else {
        this.pcmEngine.setNoteExpression(midiNote, relativeY);
      }
    }
  }

  // Held-note auto-release (no pedal): after heldNoteSec, fade a note whose key
  // is still held down. startTime lets scheduled notes arm at play time.
  _armHeldNoteTimer(midiNote, startTime = null) {
    this._clearHeldNoteTimer(midiNote);
    if (this.sustainPedalActive) return;
    const sec = this.settings?.heldNoteSec;
    if (typeof sec !== "number" || !(sec > 0)) return;
    const ctxTime = audioCore.ctx ? audioCore.ctx.currentTime : 0;
    const scheduledDelay =
      startTime != null && startTime > ctxTime
        ? (startTime - ctxTime) * 1000
        : 0;
    this._heldNoteTimers.set(
      midiNote,
      setTimeout(
        () => {
          this._heldNoteTimers.delete(midiNote);
          if (this.sustainPedalActive) return;
          if (!this.heldNotes.has(midiNote)) return;
          if (
            !audioCore.ctx ||
            audioCore.ctx.state === "suspended" ||
            audioCore.ctx.state === "interrupted"
          )
            return;
          this._stopNoteSound(midiNote, 0);
        },
        sec * 1000 + scheduledDelay,
      ),
    );
  }

  _clearHeldNoteTimer(midiNote) {
    const t = this._heldNoteTimers.get(midiNote);
    if (t) {
      clearTimeout(t);
      this._heldNoteTimers.delete(midiNote);
    }
  }

  _clearAllHeldNoteTimers() {
    this._heldNoteTimers.forEach((t) => clearTimeout(t));
    this._heldNoteTimers.clear();
  }

  _clearHeldNoteState() {
    this._clearAllHeldNoteTimers();
    this.heldNotes.clear();
  }

  // Scheduled visual releases/presses share the scheduler clock. In native mode
  // audioCore.now() is the monotonic performance clock, not ctx.currentTime.
  _visualDelayMs(when) {
    const now = audioCore.now();
    return Math.max(0, (when - now) * 1000);
  }

  _scheduleVisual(callback, delayMs) {
    const generation = this._visualGeneration;
    const timerId = setTimeout(() => {
      this._scheduledVisualTimers.delete(timerId);
      if (generation !== this._visualGeneration) return;
      try {
        callback();
      } catch (e) {}
    }, Math.max(0, delayMs));
    this._scheduledVisualTimers.add(timerId);
    return timerId;
  }

  _clearScheduledVisuals() {
    this._visualGeneration += 1;
    this._scheduledVisualTimers.forEach((timerId) => clearTimeout(timerId));
    this._scheduledVisualTimers.clear();
  }

  // Audio-only note stop: mirrors noteOff() routing but never touches visuals or
  // pad-ducking bookkeeping - used for the held-note auto-fade so a still-pressed
  // key stays lit while its sound rings out.
  _stopNoteSound(midiNote, when = 0) {
    if (this.isSplitMode) {
      const isLower = midiNote < this.splitPointMidi;
      const zone = this.splitZone(isLower ? "lower" : "upper");
      if (
        zone &&
        zone.inst !== null &&
        zone.inst !== undefined &&
        zone.inst !== "current_stack"
      ) {
        const transposedMidi = Math.max(
          21,
          Math.min(108, midiNote + (zone.oct || 0) * 12),
        );
        if (zone.vaProg) {
          this.getVaEngineFor(zone.vaProg, zone.gain, isLower ? 4 : 5).noteOff(
            transposedMidi,
            when,
          );
        } else if (this.pcmEngine) {
          this.pcmEngine.stopNote(zone.inst, transposedMidi, when);
        }
        return;
      }
    }

    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.noteOff(midiNote, when);
      return;
    }

    if (this.pcmEngine) {
      if (this.isCombiMode) {
        for (let i = 0; i < this.layers.length; i++) {
          const layer = this.layers[i];
          if (!layer.enabled) continue;
          const transposedMidi = Math.max(
            21,
            Math.min(108, midiNote + layer.oct * 12),
          );
          if (layer.vaProg) {
            this.getVaEngineFor(layer.vaProg, layer.gain, i).noteOff(
              transposedMidi,
              when,
            );
          } else {
            this.pcmEngine.stopNote(layer.inst, transposedMidi, when, i);
          }
        }
      } else {
        this.pcmEngine.stopNote(this.activeSingleInst, midiNote, when);
      }
    }
  }

  setSustainPedal(isDown, when = 0) {
    if (!this.pcmEngine) this.init();
    audioCore.ensureRunning();
    this.sustainPedalActive = !!isDown;
    if (rustBridge.enabled) {
      rustBridge.sustain(this.sustainPedalActive);
    }
    // Pedal governs sustained notes: cancel held-note timers while down, re-arm
    // them for keys still physically held once the pedal lifts.
    if (isDown) {
      this._clearAllHeldNoteTimers();
    } else {
      this.heldNotes.forEach((n) => this._armHeldNoteTimer(n));
    }
    // Notify worklet for live VA sustain handling
    if (this._workletReady && this._workletNode) {
      this._workletNode.setSustainPedal(isDown);
    }
    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.setSustainPedal(isDown, when);
    }
    if (this.pcmEngine) {
      this.pcmEngine.setSustainPedal(isDown, when);
      if (this.isCombiMode || this.isSplitMode) {
        this._vaEngines.forEach((eng) => {
          try {
            eng.setSustainPedal(isDown, when);
          } catch (err) {}
        });
      }
    }
    // Notify UI when sustain is force-cleared (e.g. during preset switch)
    if (!isDown && this.onSustainForceOffCallback) {
      try {
        this.onSustainForceOffCallback();
      } catch (e) {}
    }
    if (this.onSustainChangeCallback) {
      try {
        this.onSustainChangeCallback(!!isDown);
      } catch (e) {}
    }
  }

  setSostenutoPedal(isDown) {
    if (!this.pcmEngine) this.init();
    this.sostenutoPedalActive = !!isDown;
    if (rustBridge.enabled) {
      rustBridge.sostenuto(this.sostenutoPedalActive);
      return;
    }
    if (this.pcmEngine && typeof this.pcmEngine.setSostenutoPedal === "function") {
      this.pcmEngine.setSostenutoPedal(isDown);
    }
  }

  setSoftPedal(isDown) {
    if (!this.pcmEngine) this.init();
    this.softPedalActive = !!isDown;
    if (rustBridge.enabled) {
      rustBridge.softPedal(this.softPedalActive);
      return;
    }
    if (this.pcmEngine && typeof this.pcmEngine.setSoftPedal === "function") {
      this.pcmEngine.setSoftPedal(isDown);
    }
  }

  setExpression(amount) {
    if (!this.pcmEngine) this.init();
    this.expressionAmount = Math.max(0, Math.min(1.0, Number.isFinite(amount) ? amount : 1.0));
    if (rustBridge.enabled) {
      rustBridge.expression(this.expressionAmount);
      return;
    }
    if (this.pcmEngine && typeof this.pcmEngine.setExpression === "function") {
      this.pcmEngine.setExpression(this.expressionAmount);
    }
  }

  setAftertouch(pressure) {
    if (!this.pcmEngine) this.init();
    const norm = Math.max(0, Math.min(1.0, (Number(pressure) || 0) / 127));
    this.aftertouchAmount = norm;
    // Route channel pressure to subtle filter brilliance / vibrato expression
    const effectiveMod = Math.max(this.pcmEngine?.modWheelAmount || 0, norm * 0.65);
    if (this.pcmEngine) this.pcmEngine.setModWheel(effectiveMod);
    tritonVaEngine.setModWheel(effectiveMod);
    this._vaEngines.forEach((eng) => {
      try {
        eng.setModWheel(effectiveMod);
      } catch (e) {}
    });
  }

  resetAllControllers() {
    this.setPitchBend(0);
    this.setModWheel(0);
    this.setExpression(1.0);
    this.setSustainPedal(false);
    this.setSostenutoPedal(false);
    this.setSoftPedal(false);
    this.aftertouchAmount = 0;
  }

  setPitchBend(semitones) {
    if (!this.pcmEngine) this.init();
    if (rustBridge.enabled) {
      rustBridge.pitchBend(semitones);
      return;
    }
    if (this.isTritonVaMode && this.activeTritonVaProg) {
      tritonVaEngine.setPitchBend(semitones);
    }
    synthEngine.setPitchBend(semitones);
    if (this.pcmEngine) {
      this.pcmEngine.setPitchBend(semitones);
      this._vaEngines.forEach((eng) => {
        try {
          eng.setPitchBend(semitones);
        } catch (err) {}
      });
    }
  }

  registerPanicHook(fn) {
    if (typeof fn === "function") {
      this._panicHooks.add(fn);
      return () => this._panicHooks.delete(fn);
    }
    return () => {};
  }

  unregisterPanicHook(fn) {
    this._panicHooks.delete(fn);
  }

  registerNoteHook(fn) {
    // Contract: fn(note, pressed, velocity, when).
    // when === 0 means LIVE input (qwerty / on-screen keyboard / MIDI hardware);
    // when > 0 means scheduled playback (looper / arpeggiator / demo). A returned
    // unsubscribe function is provided.
    if (typeof fn === "function") {
      if (!this._noteHooks) this._noteHooks = new Set();
      this._noteHooks.add(fn);
      return () => this._noteHooks.delete(fn);
    }
    return () => {};
  }

  unregisterNoteHook(fn) {
    if (this._noteHooks) {
      this._noteHooks.delete(fn);
    }
  }

  setModWheel(amount) {
    if (!this.pcmEngine) this.init();
    if (rustBridge.enabled) {
      rustBridge.modWheel(amount);
      return;
    }
    if (this.pcmEngine) this.pcmEngine.setModWheel(amount);
    synthEngine.setModWheel(amount);
    tritonVaEngine.setModWheel(amount);
    if (this.isCombiMode) {
      this._vaEngines.forEach((eng) => {
        try {
          eng.setModWheel(amount);
        } catch (err) {}
      });
    }
  }

  panic() {
    if (rustBridge.enabled) {
      rustBridge.panic();
    }
    // Cancel any not-yet-fired visual callbacks from the previous playback
    // generation before clearing the current key snapshot.
    this._clearScheduledVisuals();
    this.activeLeadNotes = 0;
    this.setSustainPedal(false);
    this.setPitchBend(0);
    this.setModWheel(0);

    // Hard-mute master output immediately so zero residue/tails can leak
    if (audioCore?.hardSilence) {
      try {
        audioCore.hardSilence();
      } catch (e) {}
    }

    // 1. Notify all registered panic hooks (demo player, looper, schedulers, groove, etc.)
    if (this._panicHooks) {
      this._panicHooks.forEach((hook) => {
        try {
          hook();
        } catch (e) {}
      });
    }
    if (this.onPanicCallback) {
      try {
        this.onPanicCallback();
      } catch (e) {}
    }
    if (typeof window !== "undefined") {
      try {
        window.dispatchEvent(new CustomEvent("soundgig:panic"));
      } catch (e) {}
    }

    // 2. Clear visual note styling for all active keys
    if (this.onNoteChangeCallback) {
      this.heldNotes.forEach((note) => {
        try {
          this.onNoteChangeCallback(note, false, 0);
        } catch (e) {}
      });
    }

    // 3. Silence all PCM engine voices & stop SFX generator
    if (this.pcmEngine) {
      this.pcmEngine.allNotesOff(false);
      if (
        this.pcmEngine.sfxGenerator &&
        typeof this.pcmEngine.sfxGenerator.stopAll === "function"
      ) {
        try {
          this.pcmEngine.sfxGenerator.stopAll();
        } catch (e) {}
      }
      this.pcmEngine.pitchBendSemitones = 0;
      this.pcmEngine.modWheelAmount = 0;
    }

    // 4. Silence all synth & VA voices
    synthEngine.panic();
    tritonVaEngine.allNotesOff();
    tritonVaEngine.sustainPedal = false;
    this.vaAllNotesOff();
    if (this._workletReady && this._workletNode)
      this._workletNode.allNotesOff();
    this._clearHeldNoteState();

    // 5. Instantly kill all FX Rack tails, delays, reverbs, and feedback loops
    if (audioCore.fxRack) {
      try {
        audioCore.fxRack.muteOutput();
        audioCore.fxRack.resetAllEffects();
        if (audioCore.fxRack._chainEffects) {
          audioCore.fxRack._chainEffects.forEach((fx) => {
            try {
              fx.setBypass(true);
            } catch (e) {}
          });
        }
        setTimeout(() => {
          try {
            audioCore.fxRack.unmuteOutput();
          } catch (e) {}
        }, 35);
      } catch (e) {}
    }

    // 6. Recover audio graph if context crashed
    if (audioCore.recoverAudioGraph) {
      try {
        audioCore.recoverAudioGraph();
      } catch (e) {}
    }
  }

  // ---- User presets + gig setlist (localStorage: sync, offline, zero deps) ----
  getUserPresets() {
    try {
      const raw =
        typeof localStorage !== "undefined"
          ? localStorage.getItem("soundgig_user_presets")
          : null;
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  saveUserPresets(list) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_user_presets", JSON.stringify(list));
      }
    } catch (e) {}
  }

  saveUserPreset(name) {
    const clean = (name || "My Stack").trim().slice(0, 40) || "My Stack";
    const list = this.getUserPresets();
    const entry = {
      id: "user_" + Date.now(),
      name: clean,
      layers: JSON.parse(JSON.stringify(this.layers)),
    };
    list.push(entry);
    this.saveUserPresets(list);
    this.notifyLayerChange();
    return entry;
  }

  applyUserPreset(id) {
    const found = this.getUserPresets().find((p) => p.id === id);
    if (!found || !Array.isArray(found.layers)) return false;
    this.activeCombi = { id: found.id, name: found.name, layers: found.layers };
    this.isCombiMode = true;
    this.isSynthMode = false;
    this.layers = JSON.parse(JSON.stringify(found.layers));
    this._resolveLayerVaProgs(this.layers);
    // Preserve custom user-saved fader balances; only default if gain is missing/invalid.
    this.layers.forEach((layer) => {
      if (typeof layer.gain !== "number" || Number.isNaN(layer.gain)) {
        layer.gain = 0.85;
      } else {
        layer.gain = Math.max(0, Math.min(1.5, layer.gain));
      }
    });
    this.init();
    this.syncLayerFx();
    this.notifyLayerChange();
    return true;
  }

  deleteUserPreset(id) {
    this.saveUserPresets(this.getUserPresets().filter((p) => p.id !== id));
    this.notifyLayerChange();
  }

  getSetlist() {
    try {
      const raw =
        typeof localStorage !== "undefined"
          ? localStorage.getItem("soundgig_setlist")
          : null;
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  saveSetlist(list) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("soundgig_setlist", JSON.stringify(list));
      }
    } catch (e) {}
    this.notifyLayerChange();
  }

  currentStackSnapshot() {
    const activeId = this.activeCombi?.id || "";
    const isUser =
      this.isCombiMode &&
      typeof activeId === "string" &&
      activeId.startsWith("user_");
    if (isUser) {
      return {
        kind: "user",
        id: activeId,
        name: this.activeCombi?.name || "User Mix",
      };
    }
    if (this.isCombiMode) {
      return {
        kind: "combi",
        id: activeId,
        name: this.activeCombi?.name || "Layer Mix",
      };
    }
    return {
      kind: "single",
      id: this.activeSingleInst,
      name: HD_SOUNDBANKS[this.activeSingleInst]?.name || this.activeSingleInst,
    };
  }

  applySetlistEntry(entry) {
    if (!entry) return false;
    if (entry.kind === "user") return this.applyUserPreset(entry.id);
    if (entry.kind === "single") {
      this.setSingleInstrument(entry.id);
      return true;
    }
    if (COMBI_PRESETS[entry.id]) {
      this.setCombiPreset(entry.id);
      return true;
    }
    return false;
  }

  moveSetlistEntry(fromIdx, delta) {
    const list = this.getSetlist();
    const toIdx = fromIdx + delta;
    if (
      fromIdx < 0 ||
      fromIdx >= list.length ||
      toIdx < 0 ||
      toIdx >= list.length
    )
      return;
    const [item] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, item);
    this.saveSetlist(list);
  }

  removeSetlistEntry(idx) {
    const list = this.getSetlist();
    if (idx < 0 || idx >= list.length) return;
    list.splice(idx, 1);
    this.saveSetlist(list);
  }
}

export const multiLayerEngine = new MultiLayerEngine();

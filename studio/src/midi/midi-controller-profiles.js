/**
 * Smart MIDI Controller Profiles & Learnable Gig Target Catalog
 *
 * Pure, dependency-free module that maps popular USB class-compliant MIDI
 * controllers (especially portable Android-gig controllers) to SoundGig Studio
 * live controls automatically on plug-in.
 */

import { DEFAULT_MIDI_MAPPINGS } from "./default-midi-mappings.js";

/**
 * All gig-ready parameters that can be bound via Tap-to-Learn or Smart Auto-Learn.
 * `type: "continuous"` maps 0..127 linearly/curved; `type: "trigger"` fires on val >= 64.
 */
export const MIDI_LEARN_TARGETS = [
  { id: "master_vol", label: "Master Volume", group: "Mixer", type: "continuous" },
  { id: "layer_1_vol", label: "Layer 1 Volume", group: "Mixer", type: "continuous" },
  { id: "layer_2_vol", label: "Layer 2 Volume", group: "Mixer", type: "continuous" },
  { id: "layer_3_vol", label: "Layer 3 Volume", group: "Mixer", type: "continuous" },
  { id: "layer_4_vol", label: "Layer 4 Volume", group: "Mixer", type: "continuous" },
  { id: "fx_reverb", label: "Reverb Mix", group: "FX", type: "continuous" },
  { id: "fx_delay", label: "Delay Mix", group: "FX", type: "continuous" },
  { id: "fx_chorus", label: "Chorus Mix", group: "FX", type: "continuous" },
  { id: "fx_shimmer", label: "Shimmer Mix", group: "FX", type: "continuous" },
  { id: "fx_cutoff", label: "Filter Cutoff", group: "FX", type: "continuous" },
  { id: "rig_next", label: "Next Stage Rig", group: "Stage", type: "trigger" },
  { id: "rig_prev", label: "Prev Stage Rig", group: "Stage", type: "trigger" },
  { id: "setlist_next", label: "Next Setlist Song", group: "Stage", type: "trigger" },
  { id: "setlist_prev", label: "Prev Setlist Song", group: "Stage", type: "trigger" },
  { id: "midi_panic", label: "Panic (All Notes Off)", group: "Stage", type: "trigger" },
];

/**
 * Curated sequence for the 1-tap "Smart Auto-Learn" guided wizard.
 * Covers the essential live controls in priority order so a 4-knob or 8-knob
 * controller can stop at any point.
 */
export const GUIDED_AUTO_LEARN_ORDER = [
  "master_vol",
  "layer_1_vol",
  "layer_2_vol",
  "fx_reverb",
  "fx_delay",
  "fx_chorus",
  "fx_cutoff",
  "rig_next",
];

function buildMappings(ccMap) {
  const out = {};
  for (const [paramId, cc] of Object.entries(ccMap)) {
    out[paramId] = { cc, channel: "all", min: 0, max: 100 };
  }
  return out;
}

export const MIDI_CONTROLLER_PROFILES = [
  {
    id: "generic",
    name: "Generic USB MIDI (GM Default)",
    patterns: [],
    mappings: {
      ...DEFAULT_MIDI_MAPPINGS,
      fx_reverb: { cc: 91, channel: "all", min: 0, max: 100 },
      fx_chorus: { cc: 93, channel: "all", min: 0, max: 100 },
      fx_delay: { cc: 94, channel: "all", min: 0, max: 100 },
    },
  },
  {
    id: "nektar_se",
    name: "Nektar SE / Impact Series",
    patterns: ["nektar", "se25", "se49", "se61", "impact lx", "impact gx"],
    mappings: buildMappings({
      master_vol: 7,
      layer_1_vol: 71,
      layer_2_vol: 72,
      layer_3_vol: 73,
      layer_4_vol: 74,
      fx_reverb: 91,
      fx_chorus: 93,
      fx_delay: 94,
      fx_cutoff: 18,
    }),
  },
  {
    id: "maudio_keystation",
    name: "M-Audio Keystation / Oxygen",
    patterns: ["keystation", "oxygen", "m-audio", "axiom", "code 49", "code 61"],
    mappings: buildMappings({
      master_vol: 7,
      layer_1_vol: 71,
      layer_2_vol: 72,
      layer_3_vol: 73,
      layer_4_vol: 74,
      fx_reverb: 91,
      fx_chorus: 93,
      fx_delay: 94,
      fx_cutoff: 18,
    }),
  },
  {
    id: "mvave_smk",
    name: "M-VAVE SMK-25 / SMC",
    patterns: ["smk-25", "smk25", "m-vave", "mvave", "cuvave", "smc-mixer", "sinco"],
    mappings: buildMappings({
      master_vol: 30,
      layer_1_vol: 31,
      layer_2_vol: 32,
      fx_reverb: 33,
      fx_delay: 34,
      fx_chorus: 35,
      fx_shimmer: 36,
      fx_cutoff: 37,
    }),
  },
  {
    id: "akai_mpk",
    name: "Akai MPK Mini / MPK Series",
    patterns: ["mpk mini", "mpk2", "akai", "lpk25"],
    mappings: buildMappings({
      master_vol: 70,
      layer_1_vol: 71,
      layer_2_vol: 72,
      fx_reverb: 73,
      fx_cutoff: 74,
      fx_delay: 75,
      fx_chorus: 76,
      fx_shimmer: 77,
    }),
  },
  {
    id: "arturia_minilab",
    name: "Arturia MiniLab / KeyLab",
    patterns: ["minilab", "keylab", "arturia", "microlab"],
    mappings: buildMappings({
      fx_cutoff: 74,
      layer_1_vol: 71,
      layer_2_vol: 76,
      master_vol: 77,
      fx_chorus: 93,
      fx_reverb: 18,
      fx_delay: 19,
      fx_shimmer: 16,
    }),
  },
  {
    id: "novation_launchkey",
    name: "Novation Launchkey / FLkey",
    patterns: ["launchkey", "novation", "flkey", "impulse"],
    mappings: buildMappings({
      master_vol: 21,
      layer_1_vol: 22,
      layer_2_vol: 23,
      fx_reverb: 24,
      fx_delay: 25,
      fx_chorus: 26,
      fx_shimmer: 27,
      fx_cutoff: 28,
    }),
  },
  {
    id: "korg_nano",
    name: "Korg nanoKONTROL / microKEY",
    patterns: ["nanokontrol", "microkey", "korg", "taktile"],
    mappings: buildMappings({
      master_vol: 7,
      layer_1_vol: 2,
      layer_2_vol: 3,
      layer_3_vol: 4,
      layer_4_vol: 5,
      fx_reverb: 16,
      fx_delay: 17,
      fx_chorus: 18,
      fx_cutoff: 19,
    }),
  },
];

/**
 * Detect the best matching smart controller profile from a USB MIDI device name.
 * Falls back to `generic` when no vendor/model pattern matches.
 *
 * @param {string | null | undefined} deviceName
 */
export function matchControllerProfile(deviceName) {
  const generic = MIDI_CONTROLLER_PROFILES[0];
  if (!deviceName || typeof deviceName !== "string") return generic;
  const lower = deviceName.toLowerCase().trim();
  if (!lower || lower === "no midi" || lower === "no midi device") return generic;
  for (const profile of MIDI_CONTROLLER_PROFILES) {
    if (profile.patterns.some((pat) => lower.includes(pat))) {
      return profile;
    }
  }
  return generic;
}

export function getControllerProfileById(profileId) {
  return (
    MIDI_CONTROLLER_PROFILES.find((p) => p.id === profileId) ||
    MIDI_CONTROLLER_PROFILES[0]
  );
}

export function getTargetMeta(paramId) {
  return MIDI_LEARN_TARGETS.find((t) => t.id === paramId) || null;
}

/**
 * SoundGig Studio — HUD Performance Preset & Layer Soundbank Catalog
 * Extracted from gig-hud.js (B5 / M-2) to separate static catalog data from HUD DOM wiring.
 */

import { HD_SOUNDBANKS, isPadSound } from "../../audio/multi-layer-engine.js";

/** @returns {number} The index of the last-selected preset group, or 0 if none saved. */
export function getHudLastPresetGroupIndex() {
  try {
    return Number(localStorage.getItem("soundgig_hud_preset_group_index")) || 0;
  } catch {
    return 0;
  }
}

/** Preset group index persists across sessions so the last‑used signature combo
  stays selected when the HUD is reopened. */
export function setHudLastPresetGroupIndex(index) {
  try {
    localStorage.setItem("soundgig_hud_preset_group_index", String(index));
  } catch {
    /* persist failure — not critical */
  }
}

export function getPerformancePresetGroups() {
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
          id: "combi:acid_jazz_afterhours",
          name: "Acid Jazz Groove (Rhodes + B3 Rotary + Slap Bass)",
          type: "combi",
          combiId: "acid_jazz_afterhours",
        },
        {
          id: "combi:bebop_quartet",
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
        {
          id: "combi:rule_the_world_80s",
          name: "Rule The World 80s (Juno Poly + 12-Str + Shimmer)",
          type: "combi",
          combiId: "rule_the_world_80s",
        },
        {
          id: "combi:prince_1999_brass",
          name: "1999 Purple Synth Brass (OB-Xa + DX7 + Poly)",
          type: "combi",
          combiId: "prince_1999_brass",
        },
        {
          id: "combi:mj_thriller_nights",
          name: "Thriller / Human Nature (DX7 EP + Juno + 80s Brass)",
          type: "combi",
          combiId: "mj_thriller_nights",
        },
        {
          id: "combi:bruno_24k_magic_funk",
          name: "24K Magic Retro Funk (Talkbox + DX7 + Synth Brass)",
          type: "combi",
          combiId: "bruno_24k_magic_funk",
        },
        {
          id: "combi:silk_sonic_velvet",
          name: "Silk Sonic Velvet Soul (Rhodes + Strings + Vibes)",
          type: "combi",
          combiId: "silk_sonic_velvet",
        },
        {
          id: "combi:espresso_disco_pop",
          name: "Espresso Disco Pop (Rhodes + Funk Clav + Juno Gloss)",
          type: "combi",
          combiId: "espresso_disco_pop",
        },
        {
          id: "combi:levitating_nu_disco",
          name: "Levitating Nu-Disco (Juno Brass + Disco Strings + Clav)",
          type: "combi",
          combiId: "levitating_nu_disco",
        },
      ],
    },
    {
      label: "STADIUM EDM & DANCE LEADS",
      items: [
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

export function getLayerSoundbanks() {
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

export function getLayerSoundbankGroups() {
  const warmPads = [
    { id: "roland_juno_strings", name: "True 83 Juno Velvet Pad" },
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

export const LAYER_PICKER_TABS = [
  { id: "warm_pads", label: "Warm Pads" },
  { id: "shimmer_air", label: "Shimmer & Air" },
  { id: "strings_choir", label: "Strings & Choir" },
  { id: "keys_organ", label: "Keys & Organ" },
  { id: "bells_synth", label: "Bells & Synth" },
  { id: "brass_winds", label: "Brass & Winds" },
  { id: "bass_other", label: "Bass & Other" },
  { id: "all", label: "All" },
];

function classifyLayerPickerTab(bank) {
  const id = String(bank?.id || "").toLowerCase();
  const cat = String(bank?.category || "").toLowerCase();
  const name = String(bank?.name || "").toLowerCase();

  if (
    cat.includes("shimmer") ||
    id.includes("shimmer") ||
    id.includes("moonstone") ||
    id.includes("ariana") ||
    id.includes("fantasia") ||
    id.includes("metal_pad")
  ) {
    return "shimmer_air";
  }

  if (
    cat.includes("pad") ||
    cat.includes("bloom") ||
    id.includes("pad") ||
    id.includes("swell") ||
    id.includes("universe") ||
    id.includes("solar_flare") ||
    id.includes("ancient_sun")
  ) {
    return "warm_pads";
  }

  if (
    cat.includes("string") ||
    cat.includes("choir") ||
    cat.includes("human voices") ||
    cat.includes("orchestral") ||
    name.includes("string") ||
    name.includes("choir") ||
    name.includes("violin") ||
    name.includes("cello")
  ) {
    return "strings_choir";
  }

  if (
    cat.includes("piano") ||
    cat.includes("keyboard") ||
    cat.includes("organ") ||
    id.startsWith("wurlitzer_") && id !== "wurlitzer_chrysoglott"
  ) {
    return "keys_organ";
  }

  if (
    cat.includes("brass") ||
    cat.includes("woodwind") ||
    cat.includes("sax") ||
    cat.includes("flute") ||
    name.includes("brass") ||
    name.includes("trumpet") ||
    name.includes("trombone") ||
    name.includes("sax") ||
    name.includes("flute") ||
    name.includes("clarinet")
  ) {
    return "brass_winds";
  }

  if (
    cat.includes("bell") ||
    cat.includes("mallet") ||
    cat.includes("synth") ||
    cat.includes("edm") ||
    cat.includes("va ") ||
    id === "wurlitzer_chrysoglott"
  ) {
    return "bells_synth";
  }

  return "bass_other";
}

/**
 * Deduplicated flat catalog of layer / pad sounds grouped into clean touch-picker tabs.
 * @returns {Array<{ id: string, name: string, tabId: string, tabLabel: string, category: string, isPad: boolean }>}
 */
export function getLayerPickerCatalog() {
  const tabLabelById = new Map(LAYER_PICKER_TABS.map((t) => [t.id, t.label]));
  const items = [];
  const seen = new Set();

  const curatedGroups = [
    {
      tabId: "warm_pads",
      items: [
        { id: "roland_juno_strings", name: "True 83 Juno Velvet Pad" },
        { id: "roland_sc55_warm_pad", name: "Roland SC-55 Warm Pad" },
        { id: "m1_universe", name: "Korg M1 Universe (Celestial Pad)" },
        { id: "x5d_solar_flare", name: "X5D Solar Flare (Warm Swell)" },
        { id: "x5d_ancient_sun", name: "X5D Ancient Sun (Ambient Pad)" },
        { id: "va:A051", name: "Deep Ambient Sine (VA Synth)" },
        { id: "va:A016", name: "Pop Synth Pad (VA Synth)" },
        { id: "sy_chorus_swell", name: "Juno Chorus Pad Swell" },
        { id: "bloom_paris_pad", name: "Bloom PAD - Paris" },
      ],
    },
    {
      tabId: "shimmer_air",
      items: [
        { id: "x5d_moonstone", name: "X5D Moonstone (Celestial Shimmer)" },
        { id: "x5d_ariana", name: "X5D Ariana (Vocal Air Pad)" },
        { id: "roland_d50_fantasia", name: "Roland D-50 Fantasia" },
        { id: "roland_metal_pad", name: "Roland Shimmer Metal Pad" },
        { id: "va:A018", name: "Icy Piano Pad (VA Synth)" },
      ],
    },
    {
      tabId: "strings_choir",
      items: [
        { id: "string_ensemble_1", name: "Triton Stereo Strings Swell" },
        { id: "choir_aahs", name: "Cathedral Choir Aahs" },
        { id: "angelic_choir", name: "Angelic Worship Choir" },
        { id: "x5d_full_strings", name: "X5D Full Symphonic Strings" },
        { id: "m1_symphonic", name: "Korg M1 Symphonic Strings" },
        { id: "m1_ooh_ahh", name: "Korg M1 03 Ooh-Ahh" },
        { id: "violin", name: "Solo Violin" },
        { id: "cello", name: "Warm Cello" },
      ],
    },
  ];

  for (const grp of curatedGroups) {
    const tabLabel = tabLabelById.get(grp.tabId) || "Warm Pads";
    for (const entry of grp.items) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      items.push({
        id: entry.id,
        name: entry.name,
        tabId: grp.tabId,
        tabLabel,
        category: HD_SOUNDBANKS[entry.id]?.category || tabLabel,
        isPad: grp.tabId === "warm_pads" || grp.tabId === "shimmer_air" || isPadSound(entry.id),
      });
    }
  }

  for (const bank of getLayerSoundbanks()) {
    if (!bank?.id || seen.has(bank.id)) continue;
    seen.add(bank.id);
    const tabId = classifyLayerPickerTab(bank);
    const tabLabel = tabLabelById.get(tabId) || "Bass & Other";
    items.push({
      id: bank.id,
      name: bank.name || bank.id,
      tabId,
      tabLabel,
      category: bank.category || tabLabel,
      isPad: tabId === "warm_pads" || tabId === "shimmer_air" || isPadSound(bank.id),
    });
  }

  return items;
}

const BANK_ACRONYMS = new Set([
  "eos",
  "jp",
  "jps",
  "dx7",
  "m1",
  "sc55",
  "x5d",
  "ep",
  "fm",
  "edm",
  "fx",
  "va",
  "b3",
  "ob",
  "mg",
]);

function formatReadableBankName(bankId) {
  return String(bankId || "")
    .replace(/[_-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const lower = word.toLowerCase();
      if (BANK_ACRONYMS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

/**
 * Resolves a human-readable label for a layer / pad sound ID.
 * @param {string | null | undefined} bankId
 * @returns {string}
 */
export function getLayerSoundbankName(bankId) {
  if (!bankId) return "Triton Stereo Strings Swell";
  for (const grp of getLayerSoundbankGroups()) {
    const match = grp.items.find((i) => i.id === bankId);
    if (match) return match.name;
  }
  return HD_SOUNDBANKS[bankId]?.name || formatReadableBankName(bankId);
}

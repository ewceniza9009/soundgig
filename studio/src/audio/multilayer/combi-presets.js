/**
 * Combi preset catalog and default master-chain FX mappings.
 * Extracted verbatim from multi-layer-engine.js and re-exported there.
 */

import { COMBI_PRESETS_SIGNATURE } from "./combi-presets-signature.js";
import { COMBI_PRESETS_JAZZ_RETRO } from "./combi-presets-jazz-retro.js";
import { COMBI_PRESETS_STAGE_ICONS } from "./combi-presets-stage-icons.js";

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
  ...COMBI_PRESETS_SIGNATURE,
  ...COMBI_PRESETS_JAZZ_RETRO,
  ...COMBI_PRESETS_STAGE_ICONS,
};

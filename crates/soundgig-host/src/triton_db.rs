//! Imports `studio` TRITON_BANKS (325+ programs) & COMBI_PRESETS (64 multi-layer stacks),
//! with complete studio FX preset routing, per-layer FX synthesis, clean ASCII title
//! normalization (no broken emoji tofu boxes), and upgraded Virtual Analog patch synthesis.

use serde::Deserialize;
use soundgig_core::{FxConfig, VaPatchConfig, VaWaveform};
use std::collections::HashMap;

#[derive(Debug, Clone, Deserialize)]
pub struct PresetLayerRaw {
    pub inst: String,
    #[serde(default = "default_preset_layer_gain")]
    pub gain: f32,
    #[serde(default)]
    pub oct: i8,
    #[serde(default)]
    pub fx: Option<String>,
}

fn default_preset_layer_gain() -> f32 {
    0.30
}

#[derive(Debug, Clone, Deserialize)]
pub struct TritonProgramRaw {
    pub id: String,
    #[serde(default)]
    pub num: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub osc1: Option<String>,
    #[serde(default)]
    pub osc2: Option<String>,
    #[serde(default)]
    pub r1: Option<f32>,
    #[serde(default)]
    pub r2: Option<f32>,
    #[serde(default)]
    pub gain1: Option<f32>,
    #[serde(default)]
    pub gain2: Option<f32>,
    #[serde(default)]
    pub gain3: Option<f32>,
    #[serde(rename = "osc3Type", default)]
    pub osc3_type: Option<String>,
    #[serde(rename = "osc3Ratio", default)]
    pub osc3_ratio: Option<f32>,
    #[serde(default)]
    pub cutoff: Option<f32>,
    #[serde(rename = "Q", default)]
    pub q: Option<f32>,
    #[serde(default)]
    pub attack: Option<f32>,
    #[serde(default)]
    pub decay: Option<f32>,
    #[serde(default)]
    pub sustain: Option<f32>,
    #[serde(default)]
    pub release: Option<f32>,
    #[serde(default)]
    pub glide: Option<f32>,
    #[serde(default)]
    pub glissando: Option<bool>,
    #[serde(default)]
    pub ifx: Option<String>,
    #[serde(default)]
    pub mfx: Option<String>,
    #[serde(rename = "m1Type", default)]
    pub m1_type: Option<String>,
    #[serde(rename = "eosType", default)]
    pub eos_type: Option<String>,
    #[serde(rename = "userType", default)]
    pub user_type: Option<String>,
    #[allow(dead_code)]
    #[serde(rename = "instId", default)]
    pub inst_id: Option<String>,
    #[serde(default)]
    pub level: Option<f32>,
    #[serde(rename = "resolvedInst", default)]
    pub resolved_inst: Option<String>,
    #[serde(rename = "resolvedVa", default)]
    pub resolved_va: bool,
    #[serde(default)]
    pub layer: Option<PresetLayerRaw>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TritonBankRaw {
    #[allow(dead_code)]
    pub id: String,
    #[allow(dead_code)]
    pub name: String,
    #[serde(default)]
    pub programs: Vec<TritonProgramRaw>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CombiLayerRaw {
    pub name: String,
    pub inst: String,
    #[serde(default)]
    pub fx: Option<String>,
    #[serde(default = "default_gain")]
    pub gain: f32,
    #[serde(default)]
    pub pan: f32,
    #[serde(default)]
    pub oct: i8,
    #[serde(rename = "minVel", default = "default_min_vel")]
    pub min_vel: u8,
    #[serde(rename = "maxVel", default = "default_max_vel")]
    pub max_vel: u8,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_gain() -> f32 {
    0.85
}
fn default_min_vel() -> u8 {
    1
}
fn default_max_vel() -> u8 {
    127
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct CombiPresetRaw {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub layers: Vec<CombiLayerRaw>,
}

#[derive(Debug, Deserialize)]
struct TritonJsonRoot {
    banks: HashMap<String, TritonBankRaw>,
    combis: HashMap<String, CombiPresetRaw>,
}

pub struct TritonDatabase {
    pub banks: HashMap<String, TritonBankRaw>,
    pub combis: Vec<CombiPresetRaw>,
}

/// Strip leading emoji / non-renderable Unicode symbols so egui never draws tofu boxes (`□`).
pub fn clean_display_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|&c| {
            let cp = c as u32;
            // Keep printable ASCII + common Latin/punctuation (en/em dash, curly quotes)
            (0x20..=0x7E).contains(&cp) || matches!(c, '–' | '—' | '’' | '‘' | 'é' | 'ü' | 'ñ')
        })
        .collect();
    let trimmed = cleaned.trim();
    // Collapse multiple spaces left behind by removed emojis
    let mut out = String::with_capacity(trimmed.len());
    let mut prev_space = false;
    for c in trimmed.chars() {
        if c == ' ' {
            if !prev_space {
                out.push(' ');
            }
            prev_space = true;
        } else {
            out.push(c);
            prev_space = false;
        }
    }
    if out.is_empty() {
        raw.trim().to_string()
    } else {
        out
    }
}

impl TritonDatabase {
    pub fn load_embedded() -> Self {
        let raw = include_str!("../../../assets/triton_programs.json");
        match serde_json::from_str::<TritonJsonRoot>(raw) {
            Ok(mut parsed) => {
                for bank in parsed.banks.values_mut() {
                    for p in &mut bank.programs {
                        p.name = clean_display_name(&p.name);
                        p.category = clean_display_name(&p.category);
                    }
                }
                const LEGACY_BANK_ALIASES: &[(&str, &str)] = &[
                    ("USER_B", "EDM_CLUB"),
                    ("USER_C", "EDM_CLUB"),
                    ("USER_D", "EDM_CLUB"),
                    ("USER_E", "Y_EOS"),
                    ("GENUINE_SAX", "KORG_M1"),
                    ("HUMAN_VOX", "CINEMATIC_FX"),
                    ("WEIRD_FX", "CINEMATIC_FX"),
                    ("DJ_CINEMATIC", "CINEMATIC_FX"),
                    ("NATURE", "CINEMATIC_FX"),
                ];
                for &(alias, canonical) in LEGACY_BANK_ALIASES {
                    if !parsed.banks.contains_key(alias) {
                        if let Some(bank) = parsed.banks.get(canonical).cloned() {
                            parsed.banks.insert(alias.to_string(), bank);
                        }
                    }
                }
                let mut combis: Vec<CombiPresetRaw> = parsed
                    .combis
                    .into_values()
                    .map(|mut c| {
                        c.name = clean_display_name(&c.name);
                        c.category = clean_display_name(&c.category);
                        for l in &mut c.layers {
                            l.name = clean_display_name(&l.name);
                        }
                        c
                    })
                    .collect();
                combis.sort_by_key(|a| a.name.to_lowercase());
                Self {
                    banks: parsed.banks,
                    combis,
                }
            }
            Err(_) => Self {
                banks: HashMap::new(),
                combis: Vec::new(),
            },
        }
    }
}

pub fn parse_osc_waveform(s: Option<&str>) -> VaWaveform {
    match s.unwrap_or("sawtooth").to_lowercase().as_str() {
        "square" => VaWaveform::Square,
        "triangle" => VaWaveform::Triangle,
        "sine" => VaWaveform::Sine,
        _ => VaWaveform::Saw,
    }
}

/// Upgraded port of `studio/src/audio\triton-va-engine.js` with studio SuperSaw unison,
/// punchy analog filter envelopes, and expressive LFO modulation so VA patches feel alive.
pub fn build_va_config(p: &TritonProgramRaw) -> VaPatchConfig {
    let osc1 = parse_osc_waveform(p.osc1.as_deref());
    let osc2 = parse_osc_waveform(p.osc2.as_deref().or(p.osc1.as_deref()));
    let r1 = p.r1.unwrap_or(1.0);
    let r2 = p.r2.unwrap_or(if osc1 == osc2 { 1.005 } else { 1.0 });

    let cat_name = format!("{} {}", p.category, p.name).to_lowercase();
    let is_sine = (osc1 == VaWaveform::Sine && osc2 == VaWaveform::Sine)
        || cat_name.contains("sine")
        || cat_name.contains("whistler");
    let is_lead = [
        "lead", "trance", "saw", "synth", "stab", "fast", "hit", "motion", "whistler", "solo",
        "talkbox",
    ]
    .iter()
    .any(|k| cat_name.contains(k));
    let is_pad = ["pad", "sweep", "atmos", "warm", "space", "dream", "string"]
        .iter()
        .any(|k| cat_name.contains(k));
    let is_bass = cat_name.contains("bass") || cat_name.contains("sub");
    let is_organ_or_ep = !is_sine
        && [
            "organ", "ep", "piano", "tine", "clav", "vibe", "bell", "wurly", "rhodes",
        ]
        .iter()
        .any(|k| cat_name.contains(k));
    let is_pure_sine_lead = p.id == "A010"
        || p.id == "A046"
        || cat_name.contains("smooth sine")
        || cat_name.contains("sine lead")
        || cat_name.contains("sine whistler")
        || (is_sine
            && (cat_name.contains("lead")
                || cat_name.contains("whistler")
                || cat_name.contains("solo")));
    let is_glissando = p.glissando.unwrap_or(false) || p.glide.is_some() || is_pure_sine_lead;
    let glide_s = if is_glissando {
        p.glide.unwrap_or(0.048).clamp(0.005, 0.5)
    } else {
        0.0
    };

    let mut osc3: Option<VaWaveform> = None;
    let mut r3 = 0.5_f32;
    let mut gain1 = 0.50_f32;
    let mut gain2 = 0.35_f32;
    let mut gain3 = 0.0_f32;

    if is_sine {
        gain1 = 0.85;
        gain2 = if (r2 - 1.0).abs() > 0.01 || osc2 != osc1 {
            0.30
        } else {
            0.0
        };
        gain3 = 0.0;
    } else if is_organ_or_ep {
        gain1 = 0.55;
        gain2 = 0.35;
        gain3 = 0.0;
    } else if is_bass {
        // Thick analog sub-oscillator beneath saw/square bass
        osc3 = Some(VaWaveform::Sine);
        r3 = 0.5;
        gain1 = 0.52;
        gain2 = 0.36;
        gain3 = 0.42;
    } else if is_lead || is_pad {
        osc3 = Some(osc1);
        r3 = r1 * 0.9945;
        gain1 = 0.40;
        gain2 = 0.34;
        gain3 = 0.28;
    }

    if let Some(g1) = p.gain1 {
        gain1 = g1;
    }
    if let Some(g2) = p.gain2 {
        gain2 = g2;
    }
    if let Some(g3) = p.gain3 {
        gain3 = g3;
        if g3 > 0.001 && osc3.is_none() {
            osc3 = Some(VaWaveform::Sine);
        }
    }
    if let Some(ref o3) = p.osc3_type {
        osc3 = Some(parse_osc_waveform(Some(o3)));
    }
    if let Some(or3) = p.osc3_ratio {
        r3 = or3;
    }

    if osc1 == VaWaveform::Square {
        gain1 *= 0.72;
    }
    if osc2 == VaWaveform::Square {
        gain2 *= 0.72;
    }
    if osc3 == Some(VaWaveform::Square) {
        gain3 *= 0.72;
    }

    let is_percussive = !cat_name.contains("piano pad")
        && !cat_name.contains("bell pad")
        && [
            "stab", "hit", "pluck", "slap", "tine", "wurly", "rhodes", "clav", "harp", "kalimba",
            "mallet", "vibe", "bell", "piano",
        ]
        .iter()
        .any(|k| cat_name.contains(k));
    let combined_sync = format!("{} {}", cat_name, p.ifx.as_deref().unwrap_or("")).to_lowercase();
    let sync_slave = combined_sync.contains("sync");

    // Studio Unison Detune (5-osc stereo richness on saw/synth/pad/lead/brass)
    let unison_detune = if is_sine || is_organ_or_ep {
        0.0
    } else if cat_name.contains("supersaw")
        || cat_name.contains("trance")
        || cat_name.contains("mega")
    {
        0.0115
    } else if is_pad || cat_name.contains("brass") {
        0.0075
    } else if is_lead {
        0.0055
    } else if is_bass {
        0.0030
    } else {
        0.0
    };

    // Punchy Analog Filter Envelope
    let (filter_env_amt, filter_env_decay_s) = if p.id == "A084" {
        (1600.0, 0.28)
    } else if is_sine {
        (0.0, 0.25)
    } else if is_percussive || cat_name.contains("pluck") || cat_name.contains("stab") {
        (4200.0, 0.22)
    } else if is_bass {
        (2600.0, 0.18)
    } else if cat_name.contains("brass") {
        (3200.0, 0.34)
    } else if is_lead {
        (1800.0, 0.26)
    } else if is_pad {
        (1100.0, 0.95)
    } else {
        (600.0, 0.35)
    };

    // Expressive Voice LFO (filter sweeps for LFO/Motion/Sweeper, warm vibrato for sine/whistler/solo)
    let (lfo_rate_hz, lfo_filter_depth, lfo_pitch_depth) = if p.id == "A084" {
        (5.2, 0.0, 0.0038)
    } else if cat_name.contains("lfo") || cat_name.contains("trance") {
        (4.2, 2200.0, 0.0)
    } else if cat_name.contains("sweep") || cat_name.contains("motion") {
        (0.45, 2400.0, 0.0)
    } else if is_pure_sine_lead || cat_name.contains("whistler") {
        (5.4, 0.0, 0.0055)
    } else if is_pad {
        (0.35, 450.0, 0.0012)
    } else {
        (0.0, 0.0, 0.0)
    };

    VaPatchConfig {
        osc1,
        osc2,
        osc3,
        r1,
        r2,
        r3,
        gain1,
        gain2,
        gain3,
        cutoff_hz: p.cutoff.unwrap_or(6500.0).clamp(250.0, 14500.0),
        q: p.q.unwrap_or(1.1).clamp(0.7, 5.0),
        attack_s: p.attack.unwrap_or(0.008).max(0.003),
        decay_s: p.decay.unwrap_or(2.0).max(0.08),
        sustain: p.sustain.unwrap_or(0.68).clamp(0.0, 1.0),
        release_s: p.release.unwrap_or(0.35).max(0.04),
        glide_s,
        sync_slave,
        is_percussive,
        unison_detune,
        filter_env_amt,
        filter_env_decay_s,
        lfo_rate_hz,
        lfo_filter_depth,
        lfo_pitch_depth,
    }
}

/// Apply a named `studio` FX rack preset (from `fx-rack-manager.js`) onto an `FxConfig`.
pub fn apply_fx_preset_name(fx: &mut FxConfig, preset: &str) {
    match preset {
        "worship_shimmer" | "shimmer_ethereal" => {
            fx.chorus_mix = fx.chorus_mix.max(0.24);
            fx.shimmer_mix = fx.shimmer_mix.max(0.46);
            fx.reverb_mix = fx.reverb_mix.max(0.36);
            fx.reverb_decay = fx.reverb_decay.max(0.88);
            fx.stereo_width = fx.stereo_width.max(1.22);
            fx.eq_high_db = fx.eq_high_db.max(1.8);
        }
        "dub_space_echo" | "reggae_dub" => {
            fx.delay_mix = fx.delay_mix.max(0.34);
            fx.delay_ms = 375.0;
            fx.delay_feedback = fx.delay_feedback.max(0.52);
            fx.reverb_mix = fx.reverb_mix.max(0.24);
            fx.reverb_decay = fx.reverb_decay.max(0.78);
            fx.tape_sat = fx.tape_sat.max(0.25);
            fx.eq_low_db = fx.eq_low_db.max(1.4);
        }
        "talkbox_vocal" => {
            fx.formant_mix = 0.85;
            fx.drive_amount = fx.drive_amount.max(0.35);
            fx.chorus_mix = fx.chorus_mix.max(0.22);
            fx.delay_mix = fx.delay_mix.max(0.22);
            fx.delay_ms = 280.0;
            fx.reverb_mix = fx.reverb_mix.max(0.22);
        }
        "lofi_vinyl_tape" | "lofi_vinyl" => {
            fx.lofi_amount = fx.lofi_amount.max(0.55);
            fx.tape_sat = fx.tape_sat.max(0.32);
            fx.reverb_mix = fx.reverb_mix.max(0.18);
            fx.reverb_decay = 0.68;
            fx.eq_high_db = -1.8;
            fx.eq_low_db = 1.2;
        }
        "synthesizer_you_surf" | "spring_surf" => {
            fx.reverb_mix = fx.reverb_mix.max(0.38);
            fx.reverb_decay = fx.reverb_decay.max(0.84);
            fx.tape_sat = fx.tape_sat.max(0.30);
            fx.eq_low_db = 1.0;
            fx.eq_high_db = 2.2;
        }
        "synthesizer_you_pad" | "juno_synth_pad" | "analog_juno_chorus" | "chorus_lush" => {
            fx.chorus_mix = fx.chorus_mix.max(0.48);
            fx.reverb_mix = fx.reverb_mix.max(0.28);
            fx.reverb_decay = fx.reverb_decay.max(0.84);
            fx.tape_sat = fx.tape_sat.max(0.22);
            fx.stereo_width = fx.stereo_width.max(1.25);
        }
        "chorus_vintage" | "stereo_chorus" => {
            fx.chorus_mix = fx.chorus_mix.max(0.35);
            fx.stereo_width = fx.stereo_width.max(1.15);
        }
        "slapback_vocal" => {
            fx.delay_mix = fx.delay_mix.max(0.32);
            fx.delay_ms = 98.0;
            fx.delay_feedback = 0.14;
            fx.tape_sat = fx.tape_sat.max(0.28);
            fx.reverb_mix = fx.reverb_mix.max(0.16);
        }
        "gated_snare_room" | "gated_cannon" => {
            fx.reverb_mix = fx.reverb_mix.max(0.34);
            fx.reverb_decay = 0.55;
            fx.comp_amount = fx.comp_amount.max(0.55);
            fx.tape_sat = fx.tape_sat.max(0.35);
        }
        "whitney_ballad" | "foster_ballad" => {
            fx.chorus_mix = fx.chorus_mix.max(0.26);
            fx.reverb_mix = fx.reverb_mix.max(0.26);
            fx.reverb_decay = fx.reverb_decay.max(0.83);
            fx.eq_low_db = 1.2;
            fx.eq_high_db = 2.4;
        }
        "rooftop_cathedral" | "dx7_ep1" => {
            fx.chorus_mix = fx.chorus_mix.max(0.55);
            fx.reverb_mix = fx.reverb_mix.max(0.34);
            fx.reverb_decay = fx.reverb_decay.max(0.86);
            fx.eq_low_db = 1.0;
            fx.eq_high_db = 2.0;
        }
        "triton_ep" | "rnb_ep" | "triton_dyno_ep" => {
            fx.chorus_mix = fx.chorus_mix.max(0.24);
            fx.autopan_depth = fx.autopan_depth.max(0.22);
            fx.autopan_hz = 1.6;
            fx.reverb_mix = fx.reverb_mix.max(0.18);
            fx.reverb_decay = 0.74;
            fx.eq_high_db = 1.6;
        }
        "funk_auto_wah" => {
            fx.phaser_mix = fx.phaser_mix.max(0.45);
            fx.comp_amount = fx.comp_amount.max(0.45);
            fx.eq_mid_db = 1.8;
            fx.reverb_mix = fx.reverb_mix.max(0.14);
        }
        "rotary_fast" => {
            fx.rotary_speed = 0.92;
            fx.drive_amount = fx.drive_amount.max(0.18);
            fx.reverb_mix = fx.reverb_mix.max(0.18);
        }
        "rotary_slow" | "m1_organ" => {
            fx.rotary_speed = fx.rotary_speed.max(0.28);
            fx.drive_amount = fx.drive_amount.max(0.12);
            fx.reverb_mix = fx.reverb_mix.max(0.20);
        }
        "autopan_wide" => {
            fx.autopan_depth = fx.autopan_depth.max(0.48);
            fx.autopan_hz = 1.5;
            fx.stereo_width = fx.stereo_width.max(1.22);
        }
        "autopan_fast" => {
            fx.autopan_depth = fx.autopan_depth.max(0.55);
            fx.autopan_hz = 4.2;
        }
        "opto_tremolo_16th" | "tremolo_pulse" => {
            fx.tremolo_depth = fx.tremolo_depth.max(0.42);
            fx.tremolo_hz = 6.2;
        }
        "tube_warm" => {
            fx.drive_amount = fx.drive_amount.max(0.20);
            fx.tape_sat = fx.tape_sat.max(0.20);
        }
        "tube_lead" | "rock_lead" | "shreddage_lead_guitar" | "shred_stack" => {
            fx.drive_amount = fx.drive_amount.max(0.55);
            fx.delay_mix = fx.delay_mix.max(0.22);
            fx.delay_ms = 340.0;
            fx.reverb_mix = fx.reverb_mix.max(0.22);
            fx.eq_mid_db = 2.0;
        }
        "distortion_metal" => {
            fx.drive_amount = fx.drive_amount.max(0.75);
            fx.comp_amount = fx.comp_amount.max(0.45);
            fx.eq_low_db = 1.8;
            fx.eq_high_db = 1.5;
            fx.reverb_mix = fx.reverb_mix.max(0.16);
        }
        "tape_sat_master" => {
            fx.tape_sat = fx.tape_sat.max(0.32);
            fx.comp_amount = fx.comp_amount.max(0.30);
        }
        "punch_comp" => {
            fx.comp_amount = fx.comp_amount.max(0.48);
            fx.eq_low_db = fx.eq_low_db.max(1.0);
        }
        "warm_eq" => {
            fx.eq_low_db = fx.eq_low_db.max(1.8);
            fx.eq_high_db = fx.eq_high_db.min(-0.6);
        }
        "air_eq" => {
            fx.eq_high_db = fx.eq_high_db.max(2.6);
            fx.stereo_width = fx.stereo_width.max(1.12);
        }
        "reverb_hall" | "warm_strings" | "m1_universe" => {
            fx.reverb_mix = fx.reverb_mix.max(0.32);
            fx.reverb_decay = fx.reverb_decay.max(0.86);
            fx.stereo_width = fx.stereo_width.max(1.18);
        }
        "reverb_plate" => {
            fx.reverb_mix = fx.reverb_mix.max(0.26);
            fx.reverb_decay = fx.reverb_decay.max(0.80);
            fx.eq_high_db = fx.eq_high_db.max(1.4);
        }
        "reverb_room" | "m1_fresh_air" => {
            fx.reverb_mix = fx.reverb_mix.max(0.18);
            fx.reverb_decay = fx.reverb_decay.max(0.66);
        }
        "delay_pingpong" | "delay_tape" => {
            fx.delay_mix = fx.delay_mix.max(0.28);
            fx.delay_ms = 360.0;
            fx.delay_feedback = fx.delay_feedback.max(0.40);
        }
        "synth_lead" => {
            fx.chorus_mix = fx.chorus_mix.max(0.25);
            fx.delay_mix = fx.delay_mix.max(0.20);
            fx.delay_ms = 320.0;
            fx.reverb_mix = fx.reverb_mix.max(0.22);
            fx.stereo_width = fx.stereo_width.max(1.20);
        }
        _ => {}
    }
}

/// Port of `DEFAULT_COMBI_FX_PRESETS` + per-layer `l.fx` routing from `studio/src/audio\multi-layer-engine.js`.
pub fn fx_from_combi(combi: &CombiPresetRaw) -> FxConfig {
    let mut fx = FxConfig::default();

    // 1. Apply combi-level default genre FX recipe
    let preset = match combi.id.as_str() {
        "synthesizer_you_surf" => Some("synthesizer_you_surf"),
        "synthesizer_you_pad" | "synthesizer_you" => Some("synthesizer_you_pad"),
        "animal_festival_stack" | "cyberpunk_arena" | "analog_synth_drum_space" => {
            Some("dub_space_echo")
        }
        "bloom_future_bass_stack" | "synthwave_80s_drive" => Some("juno_synth_pad"),
        "whitney_ballad" | "sweet_soprano_ballad" | "yacht_rock_79" => Some("whitney_ballad"),
        "ballad_master" | "power_ballad_1989" | "rnb_ballad_one_last_cry" => Some("foster_ballad"),
        "celestial_worship"
        | "ambient_space"
        | "neo_classical_ambient"
        | "europe_ambient"
        | "sunday_worship_shimmer_piano"
        | "sunday_worship_ambient_cloud" => Some("shimmer_ethereal"),
        "m1_90s_house" | "smooth_rnb" | "neo_soul_chill" | "smooth_latin_jazz"
        | "smooth_jazz_radio" => Some("rnb_ep"),
        "clean_electric_piano" | "tokyo_city_pop" | "roland_ballad_power_ep" => Some("dx7_ep1"),
        "sun_rai_street" => Some("triton_ep"),
        "korg_01w_dyno_dx" | "korg_audiolounge_affair" => Some("dx7_ep1"),
        "korg_01w_dyno_sbell" | "korg_crystal_affair" => Some("shimmer_ethereal"),
        "korg_01w_dyno_pad" => Some("warm_strings"),
        "korg_90s_piano_dream" => Some("foster_ballad"),
        "versace_dx7_ballad" | "versace_live_split" => Some("dx7_ep1"),
        "true_83_ballad_stack" => Some("warm_strings"),
        "lofi_vinyl_ep" | "acoustic_cafe_lounge" | "lofi_study_beats" => Some("lofi_vinyl_tape"),
        "gospel_praise" | "gospel_cathedral" | "gospel_shout" | "sunday_pipe_praise" => {
            Some("rooftop_cathedral")
        }
        "stadium_synth" | "final_countdown" | "sunday_worship_pulse_lead" => Some("synth_lead"),
        "hard_rock_shred" | "shreddage_arena" => Some("shreddage_lead_guitar"),
        "vintage_funk_fusion" | "jazz_funk_soul" | "funk_brothers" => Some("funk_auto_wah"),
        "cinematic_symphony" | "roland_d50_masterpiece" | "roland_enigma_chillout" => {
            Some("warm_strings")
        }
        "chicago_blues_rock" => Some("rock_lead"),
        "acid_jazz_groove" | "acid_jazz_afterhours" => Some("m1_organ"),
        "bossa_nova_sunset" => Some("m1_universe"),
        "soul_train_70s" => Some("slapback_vocal"),
        "yamaha_cfx_stage" => Some("triton_dyno_ep"),
        "unplugged_morning" => Some("m1_fresh_air"),
        "afro_cuban_congas" => Some("reggae_dub"),
        "studio_acoustic_kit" => Some("gated_snare_room"),
        _ => None,
    };
    if let Some(p) = preset {
        apply_fx_preset_name(&mut fx, p);
    }

    // 2. Fold in every enabled layer's per-layer `fx` tag from studio
    for l in &combi.layers {
        if !l.enabled {
            continue;
        }
        if let Some(ref tag) = l.fx {
            if tag != "clean" {
                apply_fx_preset_name(&mut fx, tag);
            }
        }
    }

    if combi.id == "wurlitzer_mighty_216_full" {
        fx.rotary_speed = 0.0;
        fx.reverb_mix = 0.38;
        fx.reverb_decay = 0.90;
        fx.chorus_mix = 0.24;
        fx.stereo_width = 1.34;
        fx.eq_low_db = 1.6;
        fx.eq_high_db = -0.8;
    } else if combi.id == "sun_rai_street" {
        fx.lofi_amount = 0.0;
        fx.autopan_depth = 0.28;
        fx.autopan_hz = 1.45;
        fx.chorus_mix = 0.22;
        fx.tape_sat = 0.14;
        fx.reverb_mix = 0.24;
        fx.reverb_decay = 0.80;
        fx.stereo_width = 1.24;
        fx.eq_low_db = 0.8;
        fx.eq_mid_db = 0.6;
        fx.eq_high_db = 1.6;
    } else if matches!(
        combi.id.as_str(),
        "korg_01w_dyno_dx"
            | "korg_01w_dyno_sbell"
            | "korg_01w_dyno_pad"
            | "korg_90s_piano_dream"
            | "korg_audiolounge_affair"
            | "korg_crystal_affair"
    ) {
        fx.lofi_amount = 0.0;
        fx.rotary_speed = 0.0;
        fx.chorus_mix = if combi.id == "korg_audiolounge_affair" {
            0.34
        } else {
            0.38
        };
        fx.reverb_mix = match combi.id.as_str() {
            "korg_crystal_affair" => 0.38,
            "korg_01w_dyno_sbell" | "korg_01w_dyno_pad" => 0.36,
            _ => 0.32,
        };
        fx.reverb_decay = 0.88;
        fx.stereo_width = 1.32;
        fx.eq_low_db = 0.6;
        fx.eq_mid_db = -0.3;
        fx.eq_high_db = 2.6;
        if combi.id == "korg_crystal_affair" {
            fx.shimmer_mix = 0.28;
            fx.reverb_decay = 0.90;
            fx.stereo_width = 1.36;
        } else if combi.id == "korg_01w_dyno_sbell" {
            fx.shimmer_mix = 0.22;
        }
    } else if matches!(
        combi.id.as_str(),
        "versace_dx7_ballad" | "versace_live_split"
    ) {
        fx.lofi_amount = 0.0;
        fx.rotary_speed = 0.0;
        fx.chorus_mix = 0.36;
        fx.reverb_mix = 0.34;
        fx.reverb_decay = 0.88;
        fx.stereo_width = 1.32;
        fx.eq_low_db = 0.6;
        fx.eq_mid_db = 0.4;
        fx.eq_high_db = 1.8;
    } else if combi.id == "true_83_ballad_stack" {
        fx.lofi_amount = 0.0;
        fx.rotary_speed = 0.0;
        fx.chorus_mix = 0.48;
        fx.reverb_mix = 0.40;
        fx.reverb_decay = 0.90;
        fx.stereo_width = 1.40;
        fx.eq_low_db = 0.8;
        fx.eq_mid_db = 0.6;
        fx.eq_high_db = -2.0;
    }

    fx
}

/// Exact port of `studio/src/components\triton-workstation-ui.js`:
/// dispatches `applyM1Program`, `applyYamahaEosProgram`, `applyUserBankProgram`, or `applyIfxMfx`
/// starting from a 100% clean baseline (NEVER slapping accidental tremolo or rotary on clean EPs/pianos!).
pub fn fx_from_triton(prog: &TritonProgramRaw) -> FxConfig {
    let mut fx = FxConfig::default(); // Clean flat baseline (12% warm hall, 0 EQ, 0 mod, 0 drive)

    // 1. Korg M1 Program FX (`applyM1Program`)
    if let Some(ref mtype) = prog.m1_type {
        match mtype.as_str() {
            "ooh_ahh" | "choir" => {
                fx.chorus_mix = 0.42;
                fx.reverb_mix = 0.34;
                fx.reverb_decay = 0.86;
                fx.eq_low_db = 1.0;
                fx.eq_mid_db = 1.5;
                fx.eq_high_db = 3.0;
            }
            "universe" => {
                fx.chorus_mix = 0.38;
                fx.reverb_mix = 0.36;
                fx.reverb_decay = 0.88;
                fx.shimmer_mix = 0.25;
            }
            "piano16" => {
                fx.chorus_mix = 0.32;
                fx.reverb_mix = 0.24;
                fx.reverb_decay = 0.78;
                fx.eq_low_db = -0.8;
                fx.eq_mid_db = 2.5;
                fx.eq_high_db = 3.0;
            }
            "brass1" => {
                fx.chorus_mix = 0.25;
                fx.reverb_mix = 0.20;
                fx.reverb_decay = 0.74;
                fx.eq_low_db = 1.8;
                fx.eq_mid_db = 1.2;
            }
            "guitar1" => {
                fx.reverb_mix = 0.18;
                fx.reverb_decay = 0.70;
                fx.eq_high_db = 1.8;
            }
            "bottle_bell" => {
                fx.delay_mix = 0.24;
                fx.delay_ms = 340.0;
                fx.delay_feedback = 0.32;
                fx.reverb_mix = 0.28;
                fx.reverb_decay = 0.84;
            }
            "fretless" => {
                fx.chorus_mix = 0.35;
                fx.reverb_mix = 0.16;
                fx.eq_low_db = 3.0;
                fx.eq_mid_db = 2.0;
            }
            "symphonic" | "strings" => {
                fx.chorus_mix = 0.32;
                fx.reverb_mix = 0.28;
                fx.reverb_decay = 0.84;
            }
            "pan_flute" => {
                fx.delay_mix = 0.26;
                fx.delay_ms = 360.0;
                fx.delay_feedback = 0.30;
                fx.reverb_mix = 0.26;
                fx.reverb_decay = 0.82;
                fx.eq_high_db = 2.0;
            }
            "drums1" => {
                fx.reverb_mix = 0.12;
                fx.reverb_decay = 0.55;
                fx.comp_amount = 0.35;
            }
            "epiano" => {
                fx.chorus_mix = 0.40;
                fx.reverb_mix = 0.22;
                fx.reverb_decay = 0.78;
            }
            "trumpet" => {
                fx.reverb_mix = 0.20;
                fx.eq_high_db = 2.0;
            }
            "nimbus" => {
                fx.phaser_mix = 0.30;
                fx.delay_mix = 0.22;
                fx.reverb_mix = 0.34;
                fx.reverb_decay = 0.88;
            }
            "dist_guitar" => {
                fx.drive_amount = 0.65;
                fx.reverb_mix = 0.18;
            }
            "vibes" => {
                fx.tremolo_depth = 0.45;
                fx.tremolo_hz = 4.5;
                fx.reverb_mix = 0.24;
                fx.reverb_decay = 0.80;
            }
            "pick_bass" => {
                fx.drive_amount = 0.18;
                fx.reverb_mix = 0.10;
                fx.eq_low_db = 2.2;
            }
            "flute" => {
                fx.reverb_mix = 0.22;
                fx.eq_high_db = 1.8;
            }
            "dream_pad" => {
                fx.phaser_mix = 0.35;
                fx.reverb_mix = 0.34;
                fx.reverb_decay = 0.88;
            }
            "magic_piano" => {
                fx.chorus_mix = 0.30;
                fx.reverb_mix = 0.28;
                fx.reverb_decay = 0.84;
            }
            "string12" => {
                fx.chorus_mix = 0.42;
                fx.reverb_mix = 0.20;
                fx.eq_high_db = 2.5;
            }
            "kalimba" => {
                fx.delay_mix = 0.16;
                fx.reverb_mix = 0.18;
            }
            "abass" => {
                fx.drive_amount = 0.12;
                fx.reverb_mix = 0.12;
                fx.eq_low_db = 2.5;
            }
            "koto" => {
                fx.tremolo_depth = 0.55;
                fx.tremolo_hz = 7.5;
                fx.reverb_mix = 0.22;
            }
            "bell_ring" => {
                fx.phaser_mix = 0.32;
                fx.reverb_mix = 0.32;
                fx.reverb_decay = 0.86;
            }
            "synth_bass1" | "slapbass" => {
                fx.reverb_mix = 0.10;
                fx.eq_low_db = 2.2;
                fx.eq_high_db = 1.0;
            }
            "solo_synth" => {
                fx.delay_mix = 0.25;
                fx.reverb_mix = 0.22;
            }
            "organ2" => {
                fx.drive_amount = 0.20;
                fx.chorus_mix = 0.38;
                fx.reverb_mix = 0.20;
            }
            "magician" => {
                fx.delay_mix = 0.26;
                fx.reverb_mix = 0.34;
                fx.reverb_decay = 0.88;
            }
            "lore" => {
                fx.reverb_mix = 0.18;
            }
            "freshair" => {
                fx.reverb_mix = 0.22;
                fx.reverb_decay = 0.80;
            }
            _ => {}
        }
        if let Some(ref extra) = prog.layer {
            if let Some(ref tag) = extra.fx {
                apply_fx_preset_name(&mut fx, tag);
            }
        }
        return fx;
    }

    // 2. Yamaha EOS Program FX (`applyYamahaEosProgram`)
    if let Some(ref etype) = prog.eos_type {
        fx.reverb_mix = 0.18;
        match etype.as_str() {
            "dreamn" => {
                fx.chorus_mix = 0.32;
                fx.reverb_mix = 0.26;
                fx.eq_low_db = 0.5;
                fx.eq_high_db = 1.0;
            }
            "deeproads" => {
                fx.chorus_mix = 0.28;
                fx.reverb_mix = 0.24;
                fx.reverb_decay = 0.82;
                fx.stereo_width = 1.22;
                fx.eq_low_db = 0.8;
                fx.eq_mid_db = 0.5;
                fx.eq_high_db = 1.5;
            }
            "oldroads" => {
                fx.autopan_depth = 0.28;
                fx.autopan_hz = 1.35;
                fx.tape_sat = 0.14;
                fx.chorus_mix = 0.22;
                fx.reverb_mix = 0.22;
                fx.reverb_decay = 0.78;
                fx.stereo_width = 1.18;
                fx.eq_low_db = 1.0;
                fx.eq_mid_db = 0.6;
                fx.eq_high_db = 1.3;
            }
            "wah_clavi" => {
                fx.delay_mix = 0.15;
                fx.eq_mid_db = 2.0;
                fx.eq_high_db = 2.2;
            }
            "lofi_piano" => {
                fx.chorus_mix = 0.16;
                fx.reverb_mix = 0.22;
                fx.eq_low_db = 1.0;
                fx.eq_high_db = -1.0;
            }
            "cp80" => {
                if prog.id == "YEOS53" {
                    fx.chorus_mix = 0.28;
                    fx.reverb_mix = 0.24;
                    fx.reverb_decay = 0.80;
                    fx.stereo_width = 1.20;
                    fx.eq_low_db = 0.8;
                    fx.eq_high_db = 1.4;
                } else {
                    fx.chorus_mix = 0.32;
                    fx.reverb_mix = 0.24;
                    fx.eq_high_db = 1.5;
                }
            }
            "tx816" => {
                fx.chorus_mix = 0.35;
                fx.reverb_mix = 0.24;
                fx.eq_high_db = 1.8;
            }
            "midi_grand" => {
                fx.chorus_mix = 0.14;
                fx.reverb_mix = 0.20;
                fx.eq_low_db = 0.5;
                fx.eq_high_db = 1.4;
            }
            "vibes" => {
                fx.tremolo_depth = 0.38;
                fx.tremolo_hz = 4.2;
                fx.reverb_mix = 0.26;
            }
            "eos_saw900" | "thicksaw" => {
                fx.chorus_mix = 0.32;
                fx.delay_mix = 0.22;
                fx.reverb_mix = 0.24;
                fx.eq_high_db = 1.5;
            }
            "eos_extacy" => {
                fx.chorus_mix = 0.30;
                fx.delay_mix = 0.20;
                fx.reverb_mix = 0.22;
                fx.eq_high_db = 1.5;
            }
            "square2" | "mg_square" => {
                fx.drive_amount = 0.28;
                fx.delay_mix = 0.20;
                fx.reverb_mix = 0.18;
                fx.eq_mid_db = 1.5;
            }
            "seq_ana" => {
                fx.delay_mix = 0.22;
                fx.reverb_mix = 0.20;
            }
            "sweeppad" => {
                fx.phaser_mix = 0.36;
                fx.reverb_mix = 0.32;
                fx.reverb_decay = 0.86;
            }
            "warmpad" | "silky_pad" | "jp_strings" | "ob_strings" | "slow_strings" => {
                fx.chorus_mix = 0.34;
                fx.reverb_mix = 0.32;
                fx.reverb_decay = 0.86;
            }
            "fantasia" => {
                fx.phaser_mix = 0.32;
                fx.chorus_mix = 0.26;
                fx.reverb_mix = 0.34;
                fx.reverb_decay = 0.88;
            }
            "space_voice" | "vocoder" | "eos_vocoder" => {
                fx.chorus_mix = 0.32;
                fx.delay_mix = 0.20;
                fx.reverb_mix = 0.30;
                fx.eq_mid_db = 1.5;
            }
            "organ_60s" | "rotary_organ" => {
                fx.rotary_speed = 0.85;
                fx.drive_amount = 0.18;
                fx.reverb_mix = 0.20;
            }
            "analog_brass" | "synth_brass" | "oct_brass" => {
                fx.comp_amount = 0.30;
                fx.chorus_mix = 0.22;
                fx.reverb_mix = 0.20;
                fx.eq_high_db = 1.5;
            }
            "rubber_bass" | "seq_bass" | "upright_bass" => {
                fx.comp_amount = 0.35;
                fx.reverb_mix = 0.10;
                fx.eq_low_db = 2.5;
            }
            "synbass101" | "acid_bass" => {
                fx.drive_amount = 0.35;
                fx.reverb_mix = 0.10;
                fx.eq_low_db = 3.0;
            }
            "jazz_guitar" => {
                fx.comp_amount = 0.25;
                fx.chorus_mix = 0.12;
                fx.reverb_mix = 0.18;
                fx.eq_low_db = 1.2;
                fx.eq_mid_db = 1.4;
            }
            "funk_gtr" => {
                fx.comp_amount = 0.30;
                fx.chorus_mix = 0.14;
                fx.reverb_mix = 0.16;
                fx.eq_mid_db = 1.8;
                fx.eq_high_db = 1.4;
            }
            "euro_hit" | "tekk_hit1" | "tekk_hit2" | "tekk_hit3" => {
                fx.comp_amount = 0.45;
                fx.reverb_mix = 0.24;
                fx.eq_low_db = 1.5;
                fx.eq_high_db = 1.5;
            }
            _ => {}
        }
        if let Some(ref extra) = prog.layer {
            if let Some(ref tag) = extra.fx {
                apply_fx_preset_name(&mut fx, tag);
            }
        }
        return fx;
    }

    // 3. User Bank / EDM / JNS Program FX (`applyUserBankProgram`)
    if let Some(ref utype) = prog.user_type {
        fx.reverb_mix = 0.18;
        match utype.as_str() {
            "house_piano" | "mika_piano" => {
                fx.comp_amount = 0.30;
                fx.chorus_mix = 0.10;
                fx.reverb_mix = 0.20;
                fx.eq_low_db = 0.5;
                fx.eq_high_db = 0.5;
            }
            "korg_organ" | "jns_hammond" => {
                fx.rotary_speed = 0.85;
                fx.drive_amount = 0.16;
                fx.reverb_mix = 0.18;
                fx.eq_mid_db = 0.8;
            }
            "river_bass1" | "hiq_bass" | "retro_synthbass1" | "berlin_sub"
            | "jns_fingered_bass" => {
                fx.comp_amount = 0.40;
                fx.reverb_mix = 0.06;
                fx.eq_low_db = 2.8;
            }
            "river_bass2" => {
                fx.drive_amount = 0.14;
                fx.comp_amount = 0.35;
                fx.reverb_mix = 0.08;
                fx.eq_low_db = 2.8;
            }
            "dx_funkbass" => {
                fx.comp_amount = 0.32;
                fx.chorus_mix = 0.12;
                fx.reverb_mix = 0.10;
                fx.eq_low_db = 2.0;
            }
            "club_saw1" | "iconic_lead1" | "supersaw_jp80" | "trance_oct" | "trance_oct2"
            | "jns_5th_saw" => {
                fx.chorus_mix = 0.28;
                fx.delay_mix = 0.20;
                fx.reverb_mix = 0.24;
                fx.eq_high_db = 0.6;
            }
            "club_brass" | "bigroom_saw" | "club_saw2" => {
                fx.comp_amount = 0.35;
                fx.chorus_mix = 0.20;
                fx.reverb_mix = 0.22;
                fx.eq_mid_db = 0.8;
            }
            "iconic_lead2" | "warehouse_saw" | "doctor_solo" | "jns_charang" => {
                fx.drive_amount = 0.20;
                fx.delay_mix = 0.20;
                fx.reverb_mix = 0.22;
                fx.eq_mid_db = 1.2;
            }
            "rave_brass_stab" | "animals_pluck" => {
                fx.drive_amount = 0.26;
                fx.comp_amount = 0.45;
                fx.reverb_mix = 0.14;
                fx.eq_mid_db = 1.6;
            }
            "acid_resonator" => {
                fx.drive_amount = 0.28;
                fx.delay_mix = 0.18;
                fx.reverb_mix = 0.10;
                fx.eq_low_db = 2.2;
                fx.eq_mid_db = 1.6;
            }
            "k2500_oohs" | "gus_voice" | "jns_halo_pad" => {
                fx.phaser_mix = 0.24;
                fx.chorus_mix = 0.28;
                fx.reverb_mix = 0.34;
                fx.reverb_decay = 0.86;
            }
            "trance_synth" | "jns_bowed_glass" => {
                fx.phaser_mix = 0.20;
                fx.delay_mix = 0.20;
                fx.reverb_mix = 0.28;
            }
            "saw_gs" => {
                fx.chorus_mix = 0.24;
                fx.reverb_mix = 0.20;
            }
            "jns_rhodes" => {
                fx.chorus_mix = 0.30;
                fx.reverb_mix = 0.22;
                fx.eq_low_db = 1.0;
                fx.eq_high_db = 0.5;
            }
            "jns_shakuhachi" => {
                fx.delay_mix = 0.22;
                fx.reverb_mix = 0.28;
                fx.eq_high_db = 0.5;
            }
            "jns_sitar" => {
                fx.comp_amount = 0.28;
                fx.delay_mix = 0.14;
                fx.reverb_mix = 0.20;
            }
            "marshmello_lead" => {
                fx.chorus_mix = 0.26;
                fx.delay_mix = 0.18;
                fx.reverb_mix = 0.28;
                fx.shimmer_mix = 0.22;
            }
            _ => {}
        }
        if let Some(ref extra) = prog.layer {
            if let Some(ref tag) = extra.fx {
                apply_fx_preset_name(&mut fx, tag);
            }
        }
        return fx;
    }

    // 4. General Triton / X5D / USER_A IFX/MFX Routing (exact `applyIfxMfx` parity!)
    let ifx_l = prog.ifx.as_deref().unwrap_or("").to_lowercase();
    let mfx_l = prog.mfx.as_deref().unwrap_or("").to_lowercase();
    let name_l = prog.name.to_lowercase();
    let cat_l = prog.category.to_lowercase();
    let has = |s: &str| ifx_l.contains(s) || mfx_l.contains(s) || name_l.contains(s);

    if has("talkbox") || has("throats") {
        apply_fx_preset_name(&mut fx, "talkbox_vocal");
        return fx;
    }
    if has("compressor")
        || has("limiter")
        || has("punch")
        || cat_l.contains("percussion")
        || cat_l.contains("drum")
    {
        fx.comp_amount = 0.35;
    }
    if has("rock piano") || has("compressed rock") {
        fx.comp_amount = 0.45;
        fx.eq_low_db = 1.8;
        fx.eq_mid_db = -1.0;
        fx.eq_high_db = 2.6;
        fx.stereo_width = 1.25;
        fx.reverb_mix = 0.16;
    }
    if has("dimension")
        || has("wide")
        || has("spatial")
        || has("universe")
        || has("nimbus")
        || cat_l.contains("choir")
    {
        fx.stereo_width = 1.25;
    }
    if has("overdrive") || has("distortion") || has(" tube") {
        if prog.id == "A037"
            || prog.id == "A042"
            || name_l.contains("feedback guitar")
            || name_l.contains("distortionguitar")
        {
            fx.drive_amount = 0.24;
        } else if has("distortion") {
            fx.drive_amount = 0.46;
        } else {
            fx.drive_amount = 0.30;
        }
    }
    if has("phaser") || has("flanger") {
        fx.phaser_mix = 0.32;
    }
    if has("chorus") || has("ensemble") {
        fx.chorus_mix = 0.34;
    }
    if has("rotary") {
        // Slow Chorale by default unless "fast" is requested
        fx.rotary_speed = if has("fast") { 0.88 } else { 0.18 };
    }
    if has("pan") {
        fx.autopan_depth = 0.48;
        fx.autopan_hz = 1.2;
    }
    // CRITICAL studio parity (triton-workstation-ui.js:1212):
    // NEVER enable Tremolo when "pan" is present (e.g. "Tremolo / Pan" on Studio Stage EP)!
    if has("tremolo") && !has("pan") {
        fx.tremolo_depth = 0.42;
        fx.tremolo_hz = 4.5;
    }
    if has("delay") || has("echo") || has("ping-pong") {
        let is_gtr = prog.id == "A037" || prog.id == "A042";
        fx.delay_mix = if is_gtr { 0.18 } else { 0.26 };
        fx.delay_ms = 340.0;
        fx.delay_feedback = if is_gtr { 0.18 } else { 0.32 };
    }
    if has("slapback") {
        fx.delay_mix = 0.30;
        fx.delay_ms = 98.0;
        fx.delay_feedback = 0.12;
    }
    if has("cathedral") || has("hall") {
        fx.reverb_mix = 0.22;
        fx.reverb_decay = 0.82;
    } else if has("plate") || has("room") {
        fx.reverb_mix = 0.15;
        fx.reverb_decay = 0.70;
    }
    if has("tape") && !has("tape delay") {
        fx.tape_sat = 0.28;
    }
    if has("vinyl")
        || has("lofi")
        || has("lo-fi")
        || has("crackle")
        || has("flutter")
        || has("wobble")
    {
        fx.lofi_amount = 0.48;
        fx.tape_sat = 0.24;
    }
    if has("paramet") || has("eq") {
        fx.eq_low_db = 0.8;
        fx.eq_mid_db = 0.5;
        fx.eq_high_db = 1.2;
    }
    if prog.id == "A023" {
        // Old VOX Legend
        fx.drive_amount = 0.16;
        fx.chorus_mix = 0.32;
        fx.reverb_mix = 0.14;
        fx.eq_mid_db = 1.2;
        fx.eq_high_db = -0.5;
    }

    // Dedicated Mighty Wurlitzer 216 Theatre Pipe Organ voicing (lush hall chamber, no rotary warble)
    match prog.resolved_inst.as_deref() {
        Some("wurlitzer_tibia_clausa") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.36;
            fx.reverb_decay = 0.88;
            fx.stereo_width = 1.28;
            fx.chorus_mix = 0.14;
            fx.eq_low_db = 1.6;
            fx.eq_mid_db = 0.4;
            fx.eq_high_db = -1.0;
        }
        Some("wurlitzer_tibia_straight") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.38;
            fx.reverb_decay = 0.90;
            fx.stereo_width = 1.28;
            fx.chorus_mix = 0.18;
            fx.eq_low_db = 1.5;
            fx.eq_high_db = -0.8;
        }
        Some("wurlitzer_vox_humana") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.36;
            fx.reverb_decay = 0.88;
            fx.stereo_width = 1.32;
            fx.chorus_mix = 0.24;
            fx.eq_low_db = 1.2;
            fx.eq_mid_db = 0.6;
            fx.eq_high_db = -1.0;
        }
        Some("wurlitzer_diapason") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.35;
            fx.reverb_decay = 0.88;
            fx.stereo_width = 1.30;
            fx.chorus_mix = 0.22;
            fx.eq_low_db = 1.8;
            fx.eq_mid_db = 0.5;
            fx.eq_high_db = -0.6;
        }
        Some("wurlitzer_viol_string") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.36;
            fx.reverb_decay = 0.88;
            fx.stereo_width = 1.36;
            fx.chorus_mix = 0.38;
            fx.eq_low_db = 0.8;
            fx.eq_high_db = -0.8;
        }
        Some("wurlitzer_concert_flute") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.34;
            fx.reverb_decay = 0.87;
            fx.stereo_width = 1.26;
            fx.chorus_mix = 0.18;
            fx.eq_low_db = 1.0;
            fx.eq_high_db = -0.8;
        }
        Some("wurlitzer_tuba_horn") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.30;
            fx.reverb_decay = 0.85;
            fx.stereo_width = 1.24;
            fx.chorus_mix = 0.14;
            fx.eq_low_db = 1.6;
            fx.eq_mid_db = 0.8;
            fx.eq_high_db = -1.2;
        }
        Some("wurlitzer_chrysoglott") => {
            fx.rotary_speed = 0.0;
            fx.reverb_mix = 0.34;
            fx.reverb_decay = 0.86;
            fx.stereo_width = 1.30;
            fx.chorus_mix = 0.18;
            fx.eq_high_db = 0.8;
        }
        _ => {}
    }

    // Curated Rhodes / Suitcase / Dyno / Lo-Fi EP voicing (balanced stereo bloom + N-1 safe low EQ)
    match prog.id.as_str() {
        "A015" => {
            fx.chorus_mix = 0.26;
            fx.reverb_mix = 0.22;
            fx.reverb_decay = 0.78;
            fx.stereo_width = 1.18;
            fx.eq_low_db = 0.8;
            fx.eq_mid_db = 0.5;
            fx.eq_high_db = 1.6;
        }
        "A020" | "KX_STUDIO_02" => {
            fx.autopan_depth = 0.30;
            fx.autopan_hz = 1.45;
            fx.tremolo_depth = 0.0;
            fx.chorus_mix = 0.20;
            fx.reverb_mix = 0.22;
            fx.reverb_decay = 0.78;
            fx.stereo_width = 1.20;
            fx.eq_low_db = 1.0;
            fx.eq_mid_db = 0.4;
            fx.eq_high_db = 1.5;
        }
        "A025" => {
            fx.chorus_mix = 0.34;
            fx.reverb_mix = 0.28;
            fx.reverb_decay = 0.84;
            fx.stereo_width = 1.24;
            fx.eq_low_db = 0.6;
            fx.eq_high_db = 1.8;
        }
        "A028" | "X5D_30" => {
            fx.autopan_depth = 0.32;
            fx.autopan_hz = 1.40;
            fx.tape_sat = 0.14;
            fx.chorus_mix = 0.18;
            fx.reverb_mix = 0.22;
            fx.reverb_decay = 0.78;
            fx.stereo_width = 1.20;
            fx.eq_low_db = 1.0;
            fx.eq_mid_db = 0.8;
            fx.eq_high_db = 1.4;
        }
        "A073" => {
            fx.chorus_mix = 0.24;
            fx.reverb_mix = 0.22;
            fx.reverb_decay = 0.78;
            fx.stereo_width = 1.18;
            fx.eq_low_db = 0.8;
            fx.eq_high_db = 1.4;
        }
        "A082" => {
            fx.lofi_amount = 0.0;
            fx.tremolo_depth = 0.0;
            fx.autopan_depth = 0.28;
            fx.autopan_hz = 1.45;
            fx.chorus_mix = 0.22;
            fx.tape_sat = 0.14;
            fx.reverb_mix = 0.22;
            fx.reverb_decay = 0.78;
            fx.stereo_width = 1.22;
            fx.eq_low_db = 0.8;
            fx.eq_mid_db = 0.6;
            fx.eq_high_db = 1.6;
        }
        "A083" => {
            fx.lofi_amount = 0.0;
            fx.rotary_speed = 0.0;
            fx.chorus_mix = 0.40;
            fx.reverb_mix = 0.34;
            fx.reverb_decay = 0.88;
            fx.stereo_width = 1.30;
            fx.eq_low_db = 0.6;
            fx.eq_mid_db = -0.5;
            fx.eq_high_db = 2.8;
        }
        "A084" => {
            fx.lofi_amount = 0.0;
            fx.rotary_speed = 0.0;
            fx.chorus_mix = 0.28;
            fx.tape_sat = 0.14;
            fx.reverb_mix = 0.34;
            fx.reverb_decay = 0.86;
            fx.stereo_width = 1.26;
            fx.eq_low_db = 0.8;
            fx.eq_mid_db = 0.8;
            fx.eq_high_db = 0.6;
        }
        "A085" => {
            fx.lofi_amount = 0.0;
            fx.rotary_speed = 0.0;
            fx.chorus_mix = 0.48;
            fx.reverb_mix = 0.40;
            fx.reverb_decay = 0.90;
            fx.stereo_width = 1.40;
            fx.eq_low_db = 0.8;
            fx.eq_mid_db = 0.6;
            fx.eq_high_db = -2.4;
        }
        "X5D_27" => {
            fx.chorus_mix = 0.36;
            fx.reverb_mix = 0.26;
            fx.reverb_decay = 0.82;
            fx.stereo_width = 1.26;
            fx.eq_low_db = 0.6;
            fx.eq_mid_db = -0.4;
            fx.eq_high_db = 2.4;
        }
        "X5D_28" => {
            fx.autopan_depth = 0.28;
            fx.autopan_hz = 1.35;
            fx.chorus_mix = 0.26;
            fx.reverb_mix = 0.26;
            fx.reverb_decay = 0.82;
            fx.stereo_width = 1.24;
            fx.eq_low_db = 0.8;
            fx.eq_high_db = 1.8;
        }
        "KX_SAMBA_03" => {
            fx.chorus_mix = 0.26;
            fx.reverb_mix = 0.20;
            fx.reverb_decay = 0.74;
            fx.stereo_width = 1.18;
            fx.eq_low_db = 0.6;
            fx.eq_mid_db = 0.8;
            fx.eq_high_db = 1.4;
        }
        "KX_LOFI_01" => {
            fx.lofi_amount = 0.26;
            fx.tape_sat = 0.22;
            fx.delay_mix = 0.16;
            fx.delay_ms = 340.0;
            fx.delay_feedback = 0.24;
            fx.reverb_mix = 0.26;
            fx.reverb_decay = 0.82;
            fx.stereo_width = 1.18;
            fx.eq_low_db = 1.0;
            fx.eq_high_db = -1.2;
        }
        _ => {}
    }

    if let Some(ref extra) = prog.layer {
        if let Some(ref tag) = extra.fx {
            apply_fx_preset_name(&mut fx, tag);
        }
    }

    fx
}

/// Instrument loudness trim matching `studio/src/audio\native-pcm-engine.js` `getInstrumentTrimGain`.
/// Measured RMS loudness trim table across 274 melodic `.sgig` banks (sorted for binary search).
const CALIBRATED_BANK_TRIMS: &[(&str, f32)] = &[
    ("abletunes_fm_piano", 0.65),
    ("abletunes_upright_piano", 0.78),
    ("animal_anthem_drone", 0.90),
    ("animal_anthem_lead_c4", 0.92),
    ("animal_attack_bass", 0.85),
    ("animal_bounce_lead", 0.71),
    ("animal_club_bass_pluck", 0.73),
    ("animal_club_sub_boom", 0.65),
    ("animal_deep_club_bass", 1.00),
    ("animal_dirty_dutch_bass", 0.91),
    ("animal_drop_pluck_1", 0.73),
    ("animal_dutch_pluck", 1.27),
    ("animal_electro_bass", 0.91),
    ("animal_festival_lead_1", 1.12),
    ("animal_festival_lead_2", 0.84),
    ("animal_garrix_pluck", 0.88),
    ("animal_groove_bass", 0.74),
    ("animal_heavy_sub_bass", 0.45),
    ("animal_high_whistle_lead", 1.29),
    ("animal_low_sub_pulse", 0.48),
    ("animal_mid_anthem_stab", 0.91),
    ("animal_monster_sub", 0.61),
    ("animal_power_saw", 0.51),
    ("animal_punch_bass_1", 0.46),
    ("animal_punch_bass_2", 0.75),
    ("animal_rave_stab", 0.84),
    ("animal_saw_bass", 0.93),
    ("animal_screamer_lead", 0.88),
    ("animal_sharp_pluck", 1.28),
    ("animal_staccato_pluck", 0.86),
    ("animal_stadium_saw", 1.28),
    ("animal_sub_boom_bass", 1.07),
    ("animal_sub_drop_bass_1", 0.48),
    ("animal_sub_drop_bass_2", 0.58),
    ("animal_sub_impact_bass", 0.53),
    ("bloom_all_we_know_pluck", 0.73),
    ("bloom_breakdown_bass", 0.84),
    ("bloom_closer_lead", 0.86),
    ("bloom_crushed_sub", 1.07),
    ("bloom_inside_out_lead", 0.84),
    ("bloom_knowledge_pad", 0.81),
    ("bloom_let_you_go_lead", 0.63),
    ("bloom_outside_in_pad", 1.13),
    ("bloom_paris_pad", 0.77),
    ("bloom_roses_lead", 1.04),
    ("bloom_so_far_pad", 1.14),
    ("bloom_wise_lead", 0.71),
    ("dx7_chime_voice", 0.52),
    ("dx7_epiano_1", 0.52),
    ("dx7_galaxy_ep1", 0.52),
    ("dx7_galaxy_ep3", 0.65),
    ("dx7_galaxy_ep4", 0.62),
    ("dx7_galaxy_ep5", 0.59),
    ("dx7_galaxy_ep7", 0.52),
    ("dx7_lyle_mays", 0.52),
    ("dx7_shimmer", 0.52),
    ("dx7_solid_bass", 0.52),
    ("dx7_synth_brass", 0.52),
    ("dx7_wurlitzer", 0.82),
    ("edm_berlin_sub", 0.92),
    ("edm_bigroom_saw", 0.50),
    ("edm_club_brass", 1.03),
    ("edm_club_saw1", 0.94),
    ("edm_club_saw2", 0.81),
    ("edm_dx_funkbass", 0.83),
    ("edm_gus_voice", 0.58),
    ("edm_hiq_bass", 1.15),
    ("edm_house_piano", 0.98),
    ("edm_iconic_lead1", 0.52),
    ("edm_iconic_lead2", 0.62),
    ("edm_k2500_oohs", 0.63),
    ("edm_mika_piano", 0.79),
    ("edm_retro_synthbass1", 0.57),
    ("edm_river_bass1", 0.46),
    ("edm_river_bass2", 0.45),
    ("edm_supersaw_jp80", 0.75),
    ("edm_trance_oct", 1.01),
    ("edm_trance_oct2", 1.01),
    ("edm_trance_synth", 1.01),
    ("edm_warehouse_saw", 0.77),
    ("eos_acid_bass", 0.50),
    ("eos_analog_brass", 0.54),
    ("eos_cp80", 1.29),
    ("eos_deeproads", 0.56),
    ("eos_dreamn", 0.70),
    ("eos_extacy", 0.41),
    ("eos_fantasia", 0.78),
    ("eos_funk_gtr", 0.58),
    ("eos_jazz_guitar", 0.82),
    ("eos_jp_strings", 0.56),
    ("eos_lofi_piano", 0.78),
    ("eos_mg_square", 0.32),
    ("eos_midi_grand", 1.29),
    ("eos_ob_strings", 0.73),
    ("eos_oct_brass", 0.87),
    ("eos_oldroads", 0.79),
    ("eos_organ_60s", 0.51),
    ("eos_rotary_organ", 0.69),
    ("eos_rubber_bass", 0.48),
    ("eos_saw900", 0.69),
    ("eos_seq_ana", 0.41),
    ("eos_seq_bass", 0.46),
    ("eos_silky_pad", 0.52),
    ("eos_slow_strings", 0.69),
    ("eos_space_voice", 0.77),
    ("eos_square2", 0.32),
    ("eos_sweeppad", 0.47),
    ("eos_synbass101", 0.46),
    ("eos_synth_brass", 0.49),
    ("eos_thicksaw", 0.47),
    ("eos_tx816", 0.59),
    ("eos_upright_bass", 0.98),
    ("eos_vibes", 0.80),
    ("eos_vocoder", 0.64),
    ("eos_wah_clavi", 0.42),
    ("eos_warmpad", 0.56),
    ("jns_5th_saw", 0.64),
    ("jns_bowed_glass", 0.71),
    ("jns_charang", 0.65),
    ("jns_fingered_bass", 1.04),
    ("jns_halo_pad", 0.67),
    ("jns_hammond", 0.54),
    ("jns_rhodes", 0.52),
    ("jns_shakuhachi", 0.62),
    ("jns_sitar", 0.85),
    ("juno_80s_pizz", 0.70),
    ("juno_80s_polysynth", 0.72),
    ("juno_80s_synthbass", 0.66),
    ("juno_90s_lead", 0.53),
    ("juno_brass_stab", 0.62),
    ("juno_clavinet", 0.84),
    ("juno_house_piano", 0.53),
    ("juno_jazz_bass", 0.99),
    ("juno_jazz_ep", 0.64),
    ("juno_jazz_flute", 0.39),
    ("juno_jazz_guitar", 1.09),
    ("juno_jazz_guitar_2", 0.68),
    ("juno_jazz_horn", 0.77),
    ("juno_jazz_strings", 0.84),
    ("juno_kalimba_lofi", 0.99),
    ("juno_lofi_clav", 0.75),
    ("juno_lofi_ep", 0.51),
    ("juno_midnight_ep", 0.68),
    ("juno_organ_80s", 0.54),
    ("juno_tape_pad", 0.57),
    ("juno_tx_ep", 0.65),
    ("juno_vibes_bell", 1.00),
    ("juno_vibes_dream", 1.03),
    ("juno_vibes_harp", 1.22),
    ("juno_vibes_vibraphone", 1.07),
    ("juno_whistle", 0.83),
    ("juno_x_brass", 0.80),
    ("korg_acoustic_grand_piano", 1.29),
    ("korg_alto_sax", 0.86),
    ("korg_brass_section", 0.95),
    ("korg_choir_aahs", 0.87),
    ("korg_drawbar_organ", 0.64),
    ("korg_electric_piano_1", 0.56),
    ("korg_string_ensemble_1", 1.07),
    ("korg_techno_organ", 1.21),
    ("omega_doctor_solo", 0.41),
    ("omega_saw_gs", 0.80),
    ("percussion_cowbell", 0.92),
    ("percussion_tambourine", 1.09),
    ("percussion_whistle", 0.54),
    ("roland_juno_strings", 0.52),
    ("sc55_acid_resonator", 0.86),
    ("sc55_angelic_choir", 0.67),
    ("sc55_breathy_sax", 0.71),
    ("sc55_bright_ep", 0.74),
    ("sc55_deep_world", 0.92),
    ("sc55_fretless_bass", 0.69),
    ("sc55_funk_stab", 0.69),
    ("sc55_lofi_rhodes", 0.65),
    ("sc55_marsh_lead", 0.79),
    ("sc55_midi_grand", 0.73),
    ("sc55_nylon_jazz", 0.75),
    ("sc55_phantom_ep", 0.56),
    ("sc55_rave_stab", 0.69),
    ("sc55_rnb_tine", 0.63),
    ("sc55_samba_ep", 0.82),
    ("sc55_sax_fall", 0.70),
    ("sc55_scoop_sax", 0.69),
    ("sc55_soft_vibes", 0.69),
    ("sc55_space_dream", 0.74),
    ("sc55_techno_organ", 0.59),
    ("sc55_tenor_sax", 0.68),
    ("sc55_trance_oct", 0.69),
    ("sc55_vintage_ep", 0.68),
    ("sf_acoustic_bass", 0.98),
    ("sf_acoustic_grand_piano", 1.29),
    ("sf_acoustic_guitar_nylon", 0.96),
    ("sf_acoustic_guitar_steel", 0.88),
    ("sf_acoustic_kalimba", 0.58),
    ("sf_alto_sax", 0.86),
    ("sf_brass_section", 0.95),
    ("sf_cello", 0.78),
    ("sf_choir_aahs", 0.87),
    ("sf_church_organ", 0.91),
    ("sf_clarinet", 0.69),
    ("sf_distortion_guitar", 0.69),
    ("sf_drawbar_organ", 0.64),
    ("sf_electric_guitar_clean", 0.82),
    ("sf_electric_piano_1", 0.56),
    ("sf_electric_piano_2", 0.79),
    ("sf_flute", 0.81),
    ("sf_harpsichord", 0.82),
    ("sf_muted_trumpet", 0.64),
    ("sf_overdriven_guitar", 0.68),
    ("sf_rock_organ", 0.66),
    ("sf_roland_bright_ep", 0.83),
    ("sf_roland_d50_fantasia", 0.76),
    ("sf_roland_metal_pad", 0.72),
    ("sf_roland_sc55_finger_bass", 0.74),
    ("sf_roland_sc55_warm_pad", 0.55),
    ("sf_roland_space_voice", 0.66),
    ("sf_roland_synth_brass", 0.52),
    ("sf_roland_u20_choir", 0.77),
    ("sf_roland_u20_shakuhachi", 0.69),
    ("sf_slap_bass_1", 1.35),
    ("sf_soprano_sax", 0.65),
    ("sf_string_ensemble_1", 1.07),
    ("sf_synth_bass_1", 0.68),
    ("sf_tenor_sax", 0.77),
    ("sf_trombone", 0.74),
    ("sf_trumpet", 1.01),
    ("sf_vibraphone", 0.80),
    ("sf_violin", 1.09),
    ("sf_voice_oohs", 0.65),
    ("sf_x5d_12_string", 0.91),
    ("sf_x5d_accordeon", 0.84),
    ("sf_x5d_analog_king", 0.78),
    ("sf_x5d_ancient_sun", 0.77),
    ("sf_x5d_ariana", 0.75),
    ("sf_x5d_bass_horn", 0.71),
    ("sf_x5d_big_band", 0.79),
    ("sf_x5d_bigswell", 0.94),
    ("sf_x5d_brass_swell", 0.93),
    ("sf_x5d_cafedral", 0.83),
    ("sf_x5d_chorus_guitar", 0.89),
    ("sf_x5d_chorusclavi", 0.71),
    ("sf_x5d_crank_it_up", 0.76),
    ("sf_x5d_crossfades", 0.85),
    ("sf_x5d_digipiano", 0.74),
    ("sf_x5d_east_africa", 0.81),
    ("sf_x5d_etnicorch", 0.88),
    ("sf_x5d_fanfare", 0.72),
    ("sf_x5d_fat_pianos", 0.82),
    ("sf_x5d_full_strings", 0.85),
    ("sf_x5d_guitarman", 0.85),
    ("sf_x5d_harpsicord", 0.87),
    ("sf_x5d_headhunter", 0.88),
    ("sf_x5d_ice_bells", 0.95),
    ("sf_x5d_java_bells", 1.02),
    ("sf_x5d_layersynth", 0.78),
    ("sf_x5d_lunar_bells", 0.70),
    ("sf_x5d_malguea", 0.80),
    ("sf_x5d_megatron", 0.88),
    ("sf_x5d_moonstone", 0.70),
    ("sf_x5d_multirez", 0.66),
    ("sf_x5d_muted_horns", 0.80),
    ("sf_x5d_neurofunk", 0.79),
    ("sf_x5d_newworlds", 0.84),
    ("sf_x5d_phantom_sax", 0.84),
    ("sf_x5d_pizzo", 0.82),
    ("sf_x5d_rezzofunky", 0.95),
    ("sf_x5d_rock_organ", 0.79),
    ("sf_x5d_rock_piano", 0.88),
    ("sf_x5d_solar_flare", 0.77),
    ("sf_x5d_stereo_keys", 0.91),
    ("sf_x5d_super_ep", 0.86),
    ("sf_x5d_superkeys", 0.82),
    ("sf_x5d_symphony", 0.89),
    ("sf_x5d_the_east", 0.65),
    ("sf_x5d_the_saxman", 0.79),
    ("sf_x5d_the_singers", 0.98),
    ("sf_x5d_the_west", 0.60),
    ("sf_x5d_torquemada", 0.76),
    ("sf_x5d_ultraperc", 0.77),
    ("sf_x5d_velo_roads", 0.73),
    ("sf_x5d_warm_koto", 1.23),
    ("sf_x5d_warriors", 0.80),
    ("sf_x5d_wave_guitar", 0.72),
    ("sf_x5d_wind_orch", 0.82),
    ("sf_x5d_x_brass", 0.76),
    ("sf_x5d_x_strings", 0.76),
    ("sf_x5d_zen_garden", 1.21),
    ("wurlitzer_chrysoglott", 0.84),
    ("wurlitzer_concert_flute", 0.84),
    ("wurlitzer_diapason", 0.75),
    ("wurlitzer_tibia_clausa", 0.84),
    ("wurlitzer_tibia_straight", 0.78),
    ("wurlitzer_tuba_horn", 0.60),
    ("wurlitzer_viol_string", 0.60),
    ("wurlitzer_vox_humana", 0.62),
];

pub fn instrument_trim_gain(bank_id: &str) -> f32 {
    let raw = bank_id.trim().to_lowercase();
    if let Ok(idx) = CALIBRATED_BANK_TRIMS.binary_search_by_key(&raw.as_str(), |&(k, _)| k) {
        return CALIBRATED_BANK_TRIMS[idx].1;
    }
    let sf_prefixed = format!("sf_{raw}");
    if let Ok(idx) = CALIBRATED_BANK_TRIMS.binary_search_by_key(&sf_prefixed.as_str(), |&(k, _)| k)
    {
        return CALIBRATED_BANK_TRIMS[idx].1;
    }
    let id = bank_id
        .strip_prefix("sf_")
        .unwrap_or(bank_id)
        .to_lowercase();
    if id.starts_with("juno_") || id.starts_with("sc55_") {
        if id.contains("piano")
            || id.contains("ep")
            || id.contains("tine")
            || id.contains("rhodes")
            || id.contains("grand")
        {
            return 0.95;
        }
        if id.contains("pad")
            || id.contains("string")
            || id.contains("choir")
            || id.contains("dream")
        {
            return 0.82;
        }
        if id.contains("lead")
            || id.contains("brass")
            || id.contains("synth")
            || id.contains("stab")
        {
            return 0.92;
        }
        if id.contains("bass") {
            return 0.94;
        }
        return 0.90;
    }
    if id.starts_with("bloom_")
        || id.starts_with("animal_")
        || id.starts_with("edm_")
        || id.starts_with("omega_")
    {
        if id.contains("pluck") || id.contains("arp") {
            return 0.68;
        }
        if id.contains("bass") || id.contains("sub") {
            return 0.66;
        }
        if id.contains("pad") || id.contains("chord") || id.contains("swell") {
            return 0.60;
        }
        if id.contains("fx")
            || id.contains("impact")
            || id.contains("riser")
            || id.contains("downlifter")
        {
            return 0.78;
        }
        return 0.64;
    }
    if id.starts_with("eos_") {
        return match id.as_str() {
            "eos_dreamn" | "eos_vocoder" | "eos_sweeppad" | "eos_warmpad" | "eos_fantasia"
            | "eos_jp_strings" | "eos_ob_strings" | "eos_slow_strings" => 0.66,
            "eos_silky_pad" | "eos_space_voice" => 0.60,
            "eos_organ_60s" | "eos_rotary_organ" => 0.68,
            _ => 0.88,
        };
    }
    if id.contains("string")
        || id.contains("pad")
        || id.contains("choir")
        || id.contains("voice")
        || id.contains("ooh")
    {
        return 0.62;
    }
    if id.contains("organ") {
        return 0.68;
    }
    if id.contains("brass") || id.contains("horn") {
        return 0.78;
    }
    if id.contains("piano") || id.contains("rhodes") || id.contains("roads") || id.contains("ep") {
        return 0.92;
    }
    0.88
}

/// Typed error returned when an instrument/bank hint cannot be resolved to any known bank.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BankResolutionError {
    pub requested: String,
}

impl std::fmt::Display for BankResolutionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "no matching bank for requested instrument '{}'",
            self.requested
        )
    }
}

impl std::error::Error for BankResolutionError {}

/// Strict resolver returning a typed `BankResolutionError` when an instrument name
/// matches no direct bank ID or curated alias. Never guesses or falls back to an unrelated bank.
pub fn resolve_bank_id_checked<'a>(
    inst: &str,
    available_ids: impl Iterator<Item = &'a str>,
) -> Result<String, BankResolutionError> {
    let all: Vec<&str> = available_ids.collect();
    resolve_bank_id_inner(inst, &all).ok_or_else(|| BankResolutionError {
        requested: inst.to_string(),
    })
}

/// Strict resolver (returns `None` on unknown IDs; never guesses or falls back to unrelated banks).
pub fn resolve_bank_id_strict<'a>(
    inst: &str,
    available_ids: impl Iterator<Item = &'a str>,
) -> Option<String> {
    let all: Vec<&str> = available_ids.collect();
    resolve_bank_id_inner(inst, &all)
}

/// Production bank resolver: strictly resolves exact bank IDs, known prefixes (`sf_`, `bank_`,
/// `abletunes_`, `korg_`), and explicitly curated aliases. Unknown names return `None` instead
/// of falling back to an unrelated bank.
pub fn resolve_bank_id<'a>(
    inst: &str,
    available_ids: impl Iterator<Item = &'a str>,
) -> Option<String> {
    resolve_bank_id_strict(inst, available_ids)
}

fn resolve_bank_id_inner(inst: &str, all: &[&str]) -> Option<String> {
    let lower = inst.trim().to_lowercase();
    if lower.is_empty() {
        return None;
    }

    // Priority quality overrides: bypass low-keycount / repeating-loop `juno_*` .sgig banks
    // whenever a clean full-range replacement bank is present on disk.
    let quality_overrides: &[(&str, &str)] = &[
        ("juno_80s_polysynth", "sf_x5d_layersynth"),
        ("juno_90s_lead", "sf_x5d_analog_king"),
        ("juno_tape_pad", "sf_roland_sc55_warm_pad"),
        ("juno_jazz_strings", "sf_string_ensemble_1"),
        ("juno_organ_80s", "sf_rock_organ"),
        ("juno_house_piano", "sf_x5d_fat_pianos"),
        ("juno_lofi_ep", "sc55_vintage_ep"),
        ("juno_jazz_ep", "sf_x5d_super_ep"),
        ("juno_lofi_clav", "sf_x5d_chorusclavi"),
        ("juno_80s_synthbass", "sf_synth_bass_1"),
        ("juno_vibes_vibraphone", "sf_vibraphone"),
        ("juno_vibes_bell", "sf_x5d_ice_bells"),
        ("juno_vibes_dream", "sf_x5d_java_bells"),
        ("juno_vibes_harp", "sf_x5d_warm_koto"),
        ("juno_jazz_guitar", "sf_electric_guitar_clean"),
        ("juno_kalimba_lofi", "sf_acoustic_kalimba"),
    ];
    for &(from, to) in quality_overrides {
        if lower == from {
            if let Some(&hit) = all.iter().find(|&&id| id == to) {
                return Some(hit.to_string());
            }
        }
    }

    let candidates = [
        lower.clone(),
        format!("sf_{lower}"),
        format!("bank_{lower}"),
        format!("abletunes_{lower}"),
        format!("korg_{lower}"),
    ];
    for c in &candidates {
        if let Some(&hit) = all.iter().find(|&&id| id == c) {
            return Some(hit.to_string());
        }
    }

    // Exact alias table for studio virtual/alias IDs -> distinct real packed .sgig banks
    let exact: &[(&str, &str)] = &[
        // Electric Pianos & Rhodes (match studio INST_ALIASES: full 80-sample stereo sf_electric_piano_1)
        ("eos_oldroads", "sf_x5d_velo_roads"),
        ("eos_deeproads", "sf_electric_piano_1"),
        ("rhodes_stage_mp3", "sf_electric_piano_1"),
        ("juno_lofi_ep", "sc55_lofi_rhodes"),
        ("juno_jazz_ep", "sf_x5d_super_ep"),
        ("eos_tx816", "abletunes_fm_piano"),
        ("eos_dreamn", "sf_electric_piano_2"),
        ("eos_wah_clavi", "sf_x5d_chorusclavi"),
        ("juno_lofi_clav", "sf_x5d_chorusclavi"),
        // Acoustic & House Pianos
        ("abletunes_upright", "abletunes_upright_piano"),
        ("stereo_grand_piano", "sf_acoustic_grand_piano"),
        ("eos_cp80", "sf_x5d_rock_piano"),
        ("eos_lofi_piano", "abletunes_upright_piano"),
        ("juno_house_piano", "sf_x5d_fat_pianos"),
        ("edm_house_piano", "sf_x5d_fat_pianos"),
        ("edm_mika_piano", "sf_x5d_rock_piano"),
        // Organs
        ("eos_organ_60s", "sf_drawbar_organ"),
        ("korg_techno_organ", "sf_x5d_rock_organ"),
        ("jns_hammond", "sf_drawbar_organ"),
        ("juno_organ_80s", "sf_rock_organ"),
        // Mallets / Bells / Vibes / Kalimba
        ("kalimba", "sf_acoustic_kalimba"),
        ("kalimba", "juno_kalimba_lofi"),
        ("juno_kalimba_lofi", "sf_x5d_lunar_bells"),
        ("eos_vibes", "sf_vibraphone"),
        ("juno_vibes_vibraphone", "sf_vibraphone"),
        ("juno_vibes_bell", "sf_x5d_ice_bells"),
        ("juno_vibes_dream", "sf_x5d_java_bells"),
        ("juno_vibes_harp", "sf_x5d_warm_koto"),
        ("wind_chimes", "sf_x5d_ice_bells"),
        // Saxes & Winds (always use smooth 88/76-key multisampled sf_* saxes, never choppy 7-sample sc55_* rips)
        ("sax_genuine_solo", "sf_alto_sax"),
        ("sax_sensual", "sf_tenor_sax"),
        ("sax_blues_growl", "sf_tenor_sax"),
        ("sax_funk_stab", "sf_alto_sax"),
        ("sax_fall", "sf_soprano_sax"),
        ("sax_scoop", "sf_alto_sax"),
        ("jns_shakuhachi", "sf_roland_u20_shakuhachi"),
        // Guitars & Basses
        ("eos_jazz_guitar", "sf_electric_guitar_clean"),
        ("juno_jazz_guitar", "sf_electric_guitar_clean"),
        ("eos_upright_bass", "sf_acoustic_bass"),
        ("m1_slap_bass", "sf_slap_bass_1"),
        ("eos_rubber_bass", "sf_roland_sc55_finger_bass"),
        ("eos_seq_bass", "sf_synth_bass_1"),
        ("eos_synbass101", "sf_synth_bass_1"),
        ("eos_acid_bass", "sf_synth_bass_1"),
        ("juno_80s_synthbass", "sf_synth_bass_1"),
        ("edm_river_bass1", "sf_synth_bass_1"),
        ("edm_river_bass2", "sf_synth_bass_1"),
        ("edm_dx_funkbass", "sf_slap_bass_1"),
        ("edm_hiq_bass", "sf_synth_bass_1"),
        ("edm_retro_synthbass1", "sf_synth_bass_1"),
        ("edm_berlin_sub", "sf_synth_bass_1"),
        // Strings, Brass & Choir
        ("eos_jp_strings", "sf_x5d_full_strings"),
        ("eos_ob_strings", "sf_x5d_x_strings"),
        ("eos_slow_strings", "sf_string_ensemble_1"),
        ("eos_analog_brass", "sf_roland_synth_brass"),
        ("eos_synth_brass", "sf_roland_synth_brass"),
        ("sc55_synth_brass", "sf_roland_synth_brass"),
        ("edm_club_brass", "sf_x5d_x_brass"),
        ("eos_oct_brass", "sf_brass_section"),
        ("angelic_choir", "sc55_angelic_choir"),
        ("sc55_angelic_choir", "sf_roland_u20_choir"),
        ("m1_choir", "sf_choir_aahs"),
        ("edm_k2500_oohs", "sf_voice_oohs"),
        ("edm_gus_voice", "sf_roland_space_voice"),
        ("vox_yeah", "sf_vox_yeah_r"),
        ("vox_whoa", "sf_vox_yeah_r"),
        ("vox_hey", "sf_vox_hey_r"),
        ("vox_crowd_cheer", "sf_dj_cheer_r"),
        ("vox_applause", "sf_applause"),
        ("vox_whisper", "sf_breath_noise"),
        ("vox_hum", "sf_voice_oohs"),
        ("vox_beatbox", "sf_drum_kick_r"),
        // Pads, Fantasia, Universe, Synths
        ("eos_fantasia", "sf_roland_d50_fantasia"),
        ("sc55_space_dream", "sf_roland_space_voice"),
        ("sc55_deep_world", "sf_x5d_newworlds"),
        ("m1_universe", "sf_roland_sc55_warm_pad"),
        ("m1_fresh_air", "abletunes_fm_piano"),
        ("synth_pad_1", "sf_roland_sc55_warm_pad"),
        ("eos_warmpad", "sf_roland_sc55_warm_pad"),
        ("eos_sweeppad", "sf_x5d_bigswell"),
        ("eos_silky_pad", "sf_roland_metal_pad"),
        ("jns_halo_pad", "sf_roland_space_voice"),
        ("juno_tape_pad", "sf_roland_sc55_warm_pad"),
        ("eos_vocoder", "sf_roland_space_voice"),
        ("eos_saw900", "sf_x5d_analog_king"),
        ("eos_extacy", "sf_x5d_layersynth"),
        ("eos_thicksaw", "sf_x5d_analog_king"),
        ("eos_square2", "sf_x5d_megatron"),
        ("eos_mg_square", "sf_x5d_megatron"),
        ("jns_charang", "sf_distortion_guitar"),
        ("jns_5th_saw", "sf_x5d_layersynth"),
        ("juno_80s_polysynth", "sf_x5d_layersynth"),
        ("juno_90s_lead", "sf_x5d_analog_king"),
        ("edm_club_saw1", "sf_x5d_layersynth"),
        ("edm_club_saw2", "sf_x5d_analog_king"),
        ("edm_iconic_lead1", "sf_x5d_analog_king"),
        ("edm_iconic_lead2", "sf_x5d_layersynth"),
        ("edm_supersaw_jp80", "sf_x5d_layersynth"),
        ("edm_bigroom_saw", "sf_x5d_analog_king"),
        ("edm_trance_oct", "sf_x5d_layersynth"),
        ("edm_warehouse_saw", "sf_x5d_megatron"),
        ("edm_trance_synth", "sf_x5d_layersynth"),
        ("omega_saw_gs", "sf_x5d_analog_king"),
        ("omega_doctor_solo", "sf_x5d_layersynth"),
        ("supersaw_lead", "edm_supersaw_jp80"),
        ("va:a045", "omega_saw_gs"),
        ("va:a084", "sf_x5d_analog_king"),
        ("va:a085", "sf_roland_sc55_warm_pad"),
        // Hits, Drums, Percussion, FX
        ("tekk_hit1", "sf_roland_orchestra_hit"),
        ("tekk_hit2", "sf_roland_orchestra_hit"),
        ("tekk_hit3", "sf_x5d_maxi_stab"),
        ("eos_euro_hit", "sf_roland_orchestra_hit"),
        ("tr808_kit", "bank_mth_electronic"),
        ("tr909_kit", "bank_mth_tr909"),
        ("real_drum_kit", "bank_mth_std1"),
        ("dsp", "bank_rx7_drums"),
        ("orchestra_timpani", "bank_rx7_timpani"),
        ("conga_low", "bank_mth_ethnic"),
        ("cowbell", "percussion_cowbell"),
        ("lightning_bolt", "sf_lightning_bolt"),
        ("thunder_clap", "sf_thunder_clap"),
        ("percussion_crash", "sf_drum_crash_r"),
        ("fx_tapestop", "animal_fx_downlifter_1"),
        ("fx_cinema_braam", "animal_fx_impact_1"),
        ("fx_downlifter", "animal_fx_downlifter_1"),
        ("fx_sub_drop", "animal_fx_impact_1"),
        ("noise_riser", "animal_fx_riser_1"),
        ("tubular_bells", "sf_x5d_lunar_bells"),
        ("m1_piano_16", "sf_acoustic_grand_piano"),
        ("m1_organ_2", "sf_drawbar_organ"),
        ("m1_guitar_1", "sf_acoustic_guitar_steel"),
        ("m1_bottle_bell", "sf_vibraphone"),
        // Complete HD_SOUNDBANKS / M1 / Nature / FX / Synthesizer You coverage (zero silent IDs)
        ("crystal_chimes", "sf_x5d_ice_bells"),
        ("dub_horn", "sf_dj_partyhorn_r"),
        ("dub_siren", "sf_dj_siren_r"),
        ("fx_alien", "sf_fx_ufo_r"),
        ("fx_bionic", "sf_fx_robot_r"),
        ("fx_laser", "sf_fx_laser_r"),
        ("laser_zap", "sf_fx_laser_r"),
        ("fx_scratch", "sf_dj_scratch_r"),
        ("fx_sub_resonator", "animal_fx_impact_1"),
        ("fx_subboom", "animal_fx_impact_1"),
        ("sub_boom", "animal_fx_impact_1"),
        ("fretless", "sc55_fretless_bass"),
        ("fretless", "sf_acoustic_bass"),
        ("m1_fretless", "sc55_fretless_bass"),
        ("m1_fretless", "sf_acoustic_bass"),
        ("pan_flute", "sf_roland_u20_shakuhachi"),
        ("pan_flute", "sf_flute"),
        ("m1_pan_flute", "sf_roland_u20_shakuhachi"),
        ("m1_pan_flute", "sf_flute"),
        ("drums1", "bank_mth_power"),
        ("drums1", "bank_mth_std1"),
        ("nimbus", "sf_roland_space_voice"),
        ("nimbus", "sf_string_ensemble_1"),
        ("dream_pad", "sf_roland_sc55_warm_pad"),
        ("dream_pad", "sf_string_ensemble_1"),
        ("string12", "sf_x5d_12_string"),
        ("string12", "sf_acoustic_guitar_steel"),
        ("m1_12string", "sf_x5d_12_string"),
        ("m1_12string", "sf_acoustic_guitar_steel"),
        ("koto", "sf_x5d_warm_koto"),
        ("koto", "sf_harpsichord"),
        ("m1_koto", "sf_x5d_warm_koto"),
        ("m1_koto", "sf_harpsichord"),
        ("slapbass", "sf_slap_bass_1"),
        ("magician", "sf_roland_d50_fantasia"),
        ("magician", "sf_string_ensemble_1"),
        ("m1_kalimba", "sf_acoustic_kalimba"),
        ("m1_kalimba", "juno_kalimba_lofi"),
        ("m1_ooh_ahh", "korg_choir_aahs"),
        ("m1_symphonic", "sf_string_ensemble_1"),
        ("nature_birds", "sf_bird_tweet"),
        ("nature_ocean", "sf_seashore"),
        ("nature_rain", "sf_thunder_storm"),
        ("nature_wind", "sf_seashore"),
        ("nature_thunder", "sf_thunder_clap"),
        ("spring_splash", "sf_drum_crash_r"),
        ("sy_surf_spring", "sf_electric_guitar_clean"),
        ("sy_surf_pluck_c4", "animal_drop_pluck_1"),
        ("sy_chorus_swell", "juno_tape_pad"),
        ("sy_gated_snare_1", "sf_drum_snare_r"),
        ("sy_kick_punch", "sf_drum_kick_r"),
        ("sy_tape_drop", "animal_fx_downlifter_1"),
        ("sy_bass_riff", "juno_80s_synthbass"),
        ("sy_vox_slap_1", "sf_vox_hey_r"),
        ("sy_vox_slap_3", "sf_vox_yeah_r"),
        ("sy_riser_sweep", "animal_fx_riser_1"),
    ];

    for &(from, to) in exact {
        if lower == from {
            if let Some(&hit) = all.iter().find(|&&id| id == to) {
                return Some(hit.to_string());
            }
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn clean_display_name_strips_symbols_and_collapses_spaces() {
        assert_eq!(clean_display_name("🎹  Grand   Piano"), "Grand Piano");
        assert_eq!(clean_display_name("  Warm – Pad  "), "Warm – Pad");
        // `ú` is outside the allowed set and is dropped; `é`/`ñ` are kept.
        assert_eq!(clean_display_name("Café ñandú"), "Café ñand");
        // Nothing renderable left: falls back to the trimmed raw input rather than "".
        assert_eq!(clean_display_name(" 🎹🎹 "), "🎹🎹");
        assert_eq!(clean_display_name(""), "");
    }

    #[test]
    fn calibrated_bank_trims_are_sorted_unique_and_resolve_exactly() {
        // `instrument_trim_gain` uses binary_search; an unsorted table silently misses entries.
        for w in CALIBRATED_BANK_TRIMS.windows(2) {
            assert!(
                w[0].0 < w[1].0,
                "table out of order at {} / {}",
                w[0].0,
                w[1].0
            );
        }
        for &(id, gain) in CALIBRATED_BANK_TRIMS {
            assert_eq!(instrument_trim_gain(id), gain, "{id}");
            assert!(
                gain > 0.0 && gain.is_finite(),
                "{id} trim must be positive and finite"
            );
        }
    }

    #[test]
    fn instrument_trim_gain_is_case_insensitive_and_has_safe_defaults() {
        let (id, gain) = CALIBRATED_BANK_TRIMS[0];
        assert_eq!(instrument_trim_gain(&id.to_uppercase()), gain);
        assert_eq!(instrument_trim_gain(&format!("  {id}  ")), gain);
        // Unknown ids fall back to the documented default and never produce 0/NaN.
        assert_eq!(instrument_trim_gain("zz_unknown_thing"), 0.88);
        assert_eq!(instrument_trim_gain(""), 0.88);
        assert_eq!(instrument_trim_gain("juno_zz_pad"), 0.82);
        assert_eq!(instrument_trim_gain("zz_string_section"), 0.62);
    }

    #[test]
    fn strict_bank_resolution_never_guesses() {
        let ids = [
            "sf_acoustic_grand_piano",
            "bank_mth_std1",
            "abletunes_fm_piano",
        ];
        let r = |q: &str| resolve_bank_id_strict(q, ids.iter().copied());
        assert_eq!(
            r("sf_acoustic_grand_piano").as_deref(),
            Some("sf_acoustic_grand_piano")
        );
        // Known prefixes are tried: sf_, bank_, abletunes_.
        assert_eq!(
            r("acoustic_grand_piano").as_deref(),
            Some("sf_acoustic_grand_piano")
        );
        assert_eq!(r("mth_std1").as_deref(), Some("bank_mth_std1"));
        assert_eq!(r("  FM_PIANO ").as_deref(), Some("abletunes_fm_piano"));
        // Empty / unknown input is unmatched, not mapped to an arbitrary bank.
        assert_eq!(r(""), None);
        assert_eq!(r("   "), None);
        assert_eq!(r("totally_unknown_instrument"), None);
        assert_eq!(
            resolve_bank_id("totally_unknown_instrument", ids.iter().copied()),
            None
        );
        assert_eq!(resolve_bank_id_strict("anything", std::iter::empty()), None);
    }

    #[test]
    fn checked_resolution_returns_typed_error_with_request() {
        let ids = ["sf_acoustic_grand_piano"];
        assert_eq!(
            resolve_bank_id_checked("grand", ids.iter().copied()),
            Err(BankResolutionError {
                requested: "grand".into()
            })
        );
        let err = resolve_bank_id_checked("nope", ids.iter().copied()).unwrap_err();
        assert!(err.to_string().contains("'nope'"));
        assert!(resolve_bank_id_checked("acoustic_grand_piano", ids.iter().copied()).is_ok());
    }

    #[test]
    fn juno_quality_override_only_applies_when_replacement_is_present() {
        let with = ["juno_tape_pad", "sf_roland_sc55_warm_pad"];
        let without = ["juno_tape_pad"];
        assert_eq!(
            resolve_bank_id_strict("juno_tape_pad", with.iter().copied()).as_deref(),
            Some("sf_roland_sc55_warm_pad")
        );
        assert_eq!(
            resolve_bank_id_strict("juno_tape_pad", without.iter().copied()).as_deref(),
            Some("juno_tape_pad")
        );
    }

    #[test]
    fn zero_unmatched_pcm_programs_and_combi_layers() {
        let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let banks_dir = manifest_dir.join("../../assets/banks");
        let real_available: Vec<String> = std::fs::read_dir(&banks_dir)
            .ok()
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| {
                        let p = e.path();
                        if p.extension().and_then(|s| s.to_str()) == Some("sgig") {
                            p.file_stem()
                                .and_then(|s| s.to_str())
                                .map(|s| s.to_string())
                        } else {
                            None
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

        let db = TritonDatabase::load_embedded();
        assert!(
            !db.banks.is_empty(),
            "Embedded Triton DB must contain banks"
        );
        assert!(
            db.combis.len() >= 50,
            "Embedded Triton DB must contain combis"
        );

        // When the local 343-bank .sgig pack is present, enforce zero unmatched PCM programs & combis strictly.
        // On clean git clones / CI runners where binary .sgig packs are gitignored, still validate
        // strict resolution against representative canonical bank IDs + all DB/FX invariants below.
        let available: Vec<String> = if real_available.len() >= 340 {
            let mut missing_progs = Vec::new();
            for bank in db.banks.values() {
                for p in &bank.programs {
                    if !p.resolved_va {
                        let hint = p
                            .resolved_inst
                            .as_deref()
                            .or(p.m1_type.as_deref())
                            .unwrap_or(p.category.as_str());
                        if resolve_bank_id_strict(hint, real_available.iter().map(|s| s.as_str()))
                            .is_none()
                        {
                            missing_progs.push(format!("{} ({}) -> {}", p.name, p.id, hint));
                        }
                    }
                }
            }

            let mut missing_combis = Vec::new();
            for c in &db.combis {
                for l in &c.layers {
                    if resolve_bank_id_strict(&l.inst, real_available.iter().map(|s| s.as_str()))
                        .is_none()
                    {
                        missing_combis.push(format!("{} -> {}", c.name, l.inst));
                    }
                }
            }

            assert!(
                missing_progs.is_empty(),
                "Unmatched PCM programs ({}): {:?}",
                missing_progs.len(),
                missing_progs
            );
            assert!(
                missing_combis.is_empty(),
                "Unmatched Combi layers ({}): {:?}",
                missing_combis.len(),
                missing_combis
            );
            real_available
        } else {
            vec![
                "eos_oldroads".into(),
                "animal_garrix_pluck".into(),
                "sf_slap_bass_1".into(),
                "sf_electric_piano_1".into(),
                "sf_drawbar_organ".into(),
                "sf_vibraphone".into(),
                "sf_acoustic_bass".into(),
                "sf_acoustic_grand_piano".into(),
                "sf_electric_piano_2".into(),
                "sf_violin".into(),
                "sf_cello".into(),
                "sf_clarinet".into(),
                "sf_trombone".into(),
                "sf_muted_trumpet".into(),
                "sf_church_organ".into(),
                "sf_steel_drums".into(),
                "sf_overdriven_guitar".into(),
                "sc55_fretless_bass".into(),
                "sf_x5d_12_string".into(),
                "sf_x5d_warm_koto".into(),
                "sf_roland_u20_shakuhachi".into(),
                "sf_roland_space_voice".into(),
                "sf_roland_sc55_warm_pad".into(),
                "bank_mth_power".into(),
                "bank_mth_jazz".into(),
                "bank_rx7_drums".into(),
                "sf_x5d_lunar_bells".into(),
                "sf_vox_yeah_r".into(),
                "sf_vox_hey_r".into(),
                "juno_80s_synthbass".into(),
                "animal_fx_riser_1".into(),
                "sf_acoustic_guitar_steel".into(),
                "sf_thunder_clap".into(),
                "juno_tape_pad".into(),
                "sf_electric_guitar_clean".into(),
                "animal_drop_pluck_1".into(),
                "sf_drum_snare_r".into(),
                "sf_drum_kick_r".into(),
                "animal_fx_downlifter_1".into(),
                "dx7_galaxy_ep5".into(),
                "dx7_galaxy_ep1".into(),
                "dx7_galaxy_ep3".into(),
                "dx7_galaxy_ep4".into(),
                "dx7_galaxy_ep7".into(),
                "dx7_epiano_1".into(),
                "dx7_chime_voice".into(),
                "dx7_shimmer".into(),
                "dx7_lyle_mays".into(),
                "dx7_wurlitzer".into(),
                "dx7_solid_bass".into(),
                "dx7_synth_brass".into(),
                "roland_juno_strings".into(),
                "korg_electric_piano_1".into(),
                "juno_brass_stab".into(),
                "wurlitzer_tibia_clausa".into(),
                "wurlitzer_tibia_straight".into(),
                "wurlitzer_vox_humana".into(),
                "wurlitzer_diapason".into(),
                "wurlitzer_viol_string".into(),
                "wurlitzer_concert_flute".into(),
                "wurlitzer_tuba_horn".into(),
                "wurlitzer_chrysoglott".into(),
                "sf_x5d_super_ep".into(),
                "sf_x5d_analog_king".into(),
                "sf_x5d_solar_flare".into(),
                "eos_ob_strings".into(),
                "abletunes_fm_piano".into(),
                "sf_x5d_ice_bells".into(),
            ]
        };

        assert_eq!(
            resolve_bank_id_strict("eos_oldroads", available.iter().map(|s| s.as_str())).as_deref(),
            Some("eos_oldroads")
        );
        assert_eq!(
            resolve_bank_id_strict("animal_garrix_pluck", available.iter().map(|s| s.as_str()))
                .as_deref(),
            Some("animal_garrix_pluck")
        );
        assert_eq!(
            resolve_bank_id_strict("m1_slap_bass", available.iter().map(|s| s.as_str())).as_deref(),
            Some("sf_slap_bass_1")
        );
        assert!(
            resolve_bank_id_strict("nonexistent_bank_xyz", available.iter().map(|s| s.as_str()))
                .is_none(),
            "Strict resolver must never fall back to piano on unknown hints"
        );
        // Verify cleaned names have no broken emoji tofu characters
        for c in &db.combis {
            assert!(
                c.name.chars().all(|ch| (ch as u32) < 0x10000 && ch != '★'),
                "Combi name still has emoji/symbol: {}",
                c.name
            );
        }
        // Verify Combis produce distinct FX configs (not identical defaults!)
        let worship = db
            .combis
            .iter()
            .find(|c| c.id == "sunday_worship_shimmer_piano")
            .expect("worship combi");
        let wfx = fx_from_combi(worship);
        assert!(
            wfx.shimmer_mix > 0.3,
            "Expected shimmer_mix > 0.3 on Worship Shimmer Grand, got {}",
            wfx.shimmer_mix
        );
        let lofi = db
            .combis
            .iter()
            .find(|c| c.id == "lofi_vinyl_ep")
            .expect("lofi combi");
        let lfx = fx_from_combi(lofi);
        assert!(
            lfx.lofi_amount > 0.3,
            "Expected lofi_amount > 0.3 on Lo-Fi Vinyl EP, got {}",
            lfx.lofi_amount
        );

        // Verify Studio Stage EP (A020) uses 80-sample stereo sf_electric_piano_1 & NEVER choppy tremolo
        let user_a = db.banks.get("USER_A").expect("USER_A");
        let a020 = user_a
            .programs
            .iter()
            .find(|p| p.id == "A020")
            .expect("A020");
        assert_eq!(
            resolve_bank_id(
                a020.resolved_inst.as_deref().unwrap(),
                available.iter().map(|s| s.as_str())
            )
            .as_deref(),
            Some("sf_electric_piano_1")
        );
        let a020_fx = fx_from_triton(a020);
        assert_eq!(
            a020_fx.tremolo_depth, 0.0,
            "A020 Tremolo/Pan must NOT enable choppy tremolo"
        );
        assert!(
            a020_fx.autopan_depth > 0.2,
            "A020 should enable gentle AutoPan"
        );

        // Verify Dark Jazz-Organ (A005) uses sf_drawbar_organ & gentle slow Chorale rotary
        let a005 = user_a
            .programs
            .iter()
            .find(|p| p.id == "A005")
            .expect("A005");
        assert_eq!(
            resolve_bank_id(
                a005.resolved_inst.as_deref().unwrap(),
                available.iter().map(|s| s.as_str())
            )
            .as_deref(),
            Some("sf_drawbar_organ")
        );
        let a005_fx = fx_from_triton(a005);
        assert!(a005_fx.rotary_speed > 0.05 && a005_fx.rotary_speed <= 0.25);

        // Verify KX_JAZZ_03 (Vibraphone) and KX_JAZZ_04 (Upright Jazz Bass) are NOT swapped
        let m1 = db.banks.get("KORG_M1").expect("KORG_M1");
        let vibes = m1
            .programs
            .iter()
            .find(|p| p.id == "KX_JAZZ_03")
            .expect("KX_JAZZ_03");
        let bass = m1
            .programs
            .iter()
            .find(|p| p.id == "KX_JAZZ_04")
            .expect("KX_JAZZ_04");
        assert_eq!(
            resolve_bank_id(
                vibes.resolved_inst.as_deref().unwrap(),
                available.iter().map(|s| s.as_str())
            )
            .as_deref(),
            Some("sf_vibraphone")
        );
        assert_eq!(
            resolve_bank_id(
                bass.resolved_inst.as_deref().unwrap(),
                available.iter().map(|s| s.as_str())
            )
            .as_deref(),
            Some("sf_acoustic_bass")
        );

        // Strict production resolver must NEVER guess via substrings or fall back to piano/first bank
        for bogus in [
            "",
            "   ",
            "totally_unknown_bank_xyz",
            "fake_grand_piano_never_existed",
            "my_custom_synth_lead_999",
            "unknown_drum_kit_404",
            "mystery_organ_b3_bogus",
        ] {
            assert!(
                resolve_bank_id(bogus, available.iter().map(|s| s.as_str())).is_none(),
                "Production resolver must not guess a bank for '{bogus}'"
            );
            let err = resolve_bank_id_checked(bogus, available.iter().map(|s| s.as_str()))
                .expect_err("Checked resolver must return BankResolutionError for unknown names");
            assert_eq!(err.requested, bogus);
            assert!(err.to_string().contains(bogus));
        }

        // Verify R&B E.Piano (A015) uses sf_electric_piano_2 (distinct from A020 sf_electric_piano_1)
        let a015 = user_a
            .programs
            .iter()
            .find(|p| p.id == "A015")
            .expect("A015");
        assert_eq!(
            resolve_bank_id(
                a015.resolved_inst.as_deref().unwrap(),
                available.iter().map(|s| s.as_str())
            )
            .as_deref(),
            Some("sf_electric_piano_2")
        );

        // Verify Solo Violin (A052) exists in USER_A and resolves to sf_violin
        let a052 = user_a
            .programs
            .iter()
            .find(|p| p.id == "A052")
            .expect("A052 Solo Violin");
        assert_eq!(a052.name, "Solo Violin");
        assert_eq!(
            resolve_bank_id(
                a052.resolved_inst.as_deref().unwrap(),
                available.iter().map(|s| s.as_str())
            )
            .as_deref(),
            Some("sf_violin")
        );

        // Verify priority quality overrides bypass broken low-keycount repeating juno_* banks
        let with_juno_and_clean = [
            "juno_80s_polysynth",
            "juno_tape_pad",
            "juno_90s_lead",
            "juno_jazz_guitar",
            "sf_x5d_layersynth",
            "sf_roland_sc55_warm_pad",
            "sf_x5d_analog_king",
            "sf_electric_guitar_clean",
        ];
        assert_eq!(
            resolve_bank_id("juno_80s_polysynth", with_juno_and_clean.into_iter()).as_deref(),
            Some("sf_x5d_layersynth")
        );
        assert_eq!(
            resolve_bank_id("juno_tape_pad", with_juno_and_clean.into_iter()).as_deref(),
            Some("sf_roland_sc55_warm_pad")
        );
        assert_eq!(
            resolve_bank_id("juno_90s_lead", with_juno_and_clean.into_iter()).as_deref(),
            Some("sf_x5d_analog_king")
        );
        assert_eq!(
            resolve_bank_id("juno_jazz_guitar", with_juno_and_clean.into_iter()).as_deref(),
            Some("sf_electric_guitar_clean")
        );

        // Verify Combi 009 & 010 no longer contain melodic-key drum kit or novelty vocal shout
        let surf = db
            .combis
            .iter()
            .find(|c| c.id == "synthesizer_you_surf")
            .expect("synthesizer_you_surf");
        assert!(
            surf.layers.iter().all(|l| l.inst != "tr808_kit"),
            "synthesizer_you_surf must not layer tr808_kit across melodic keys"
        );
        let pad = db
            .combis
            .iter()
            .find(|c| c.id == "synthesizer_you_pad")
            .expect("synthesizer_you_pad");
        assert!(
            pad.layers.iter().all(|l| l.inst != "vox_yeah"),
            "synthesizer_you_pad must not layer vox_yeah vocal shout across melodic keys"
        );

        // Verify CALIBRATED_BANK_TRIMS is strictly sorted for binary_search_by_key and levels extremes
        for pair in CALIBRATED_BANK_TRIMS.windows(2) {
            assert!(
                pair[0].0 < pair[1].0,
                "CALIBRATED_BANK_TRIMS out of sort order: {} >= {}",
                pair[0].0,
                pair[1].0
            );
        }
        assert!(instrument_trim_gain("sf_acoustic_grand_piano") > 1.15);
        assert!(instrument_trim_gain("acoustic_grand_piano") > 1.15);
        assert!(instrument_trim_gain("sf_slap_bass_1") > 1.15);
        assert!(instrument_trim_gain("eos_square2") < 0.45);
        assert!(instrument_trim_gain("eos_extacy") < 0.50);
        let upright_trim = instrument_trim_gain("abletunes_upright_piano");
        assert!(upright_trim <= 0.80 && (upright_trim - 0.78).abs() < 1e-5);

        assert_eq!(
            user_a
                .programs
                .iter()
                .find(|x| x.id == "A058")
                .expect("A058 program")
                .name,
            "Island Steelpan"
        );

        // Verify newly unlocked 88-key studio instruments + verified additive banks in USER_A resolve cleanly
        for (prog_id, expected_bank) in [
            ("A053", "sf_cello"),
            ("A054", "sf_clarinet"),
            ("A055", "sf_trombone"),
            ("A056", "sf_muted_trumpet"),
            ("A057", "sf_church_organ"),
            ("A058", "sf_steel_drums"),
            ("A059", "sf_overdriven_guitar"),
        ] {
            let p = user_a
                .programs
                .iter()
                .find(|x| x.id == prog_id)
                .unwrap_or_else(|| panic!("Missing {prog_id}"));
            assert_eq!(
                resolve_bank_id(
                    p.resolved_inst.as_deref().unwrap(),
                    available.iter().map(|s| s.as_str())
                )
                .as_deref(),
                Some(expected_bank)
            );
        }

        let korg_m1 = db.banks.get("KORG_M1").expect("KORG_M1 bank");
        let the_west = korg_m1
            .programs
            .iter()
            .find(|x| x.id == "X5D_37")
            .expect("X5D_37 program");
        assert_eq!(the_west.category, "Synth Pad");
        assert!(!the_west.name.contains("Slide Guitar"));

        for (prog_id, expected_bank) in [
            ("A060", "dx7_galaxy_ep5"),
            ("A061", "dx7_galaxy_ep1"),
            ("A062", "dx7_galaxy_ep3"),
            ("A063", "dx7_galaxy_ep4"),
            ("A064", "dx7_galaxy_ep7"),
            ("A065", "dx7_epiano_1"),
            ("A066", "dx7_chime_voice"),
            ("A067", "dx7_shimmer"),
            ("A068", "dx7_lyle_mays"),
            ("A069", "dx7_wurlitzer"),
            ("A070", "dx7_solid_bass"),
            ("A071", "dx7_synth_brass"),
            ("A072", "roland_juno_strings"),
            ("A073", "korg_electric_piano_1"),
            ("A074", "wurlitzer_tibia_clausa"),
            ("A075", "wurlitzer_tibia_straight"),
            ("A076", "wurlitzer_vox_humana"),
            ("A077", "wurlitzer_diapason"),
            ("A078", "wurlitzer_viol_string"),
            ("A079", "wurlitzer_concert_flute"),
            ("A080", "wurlitzer_tuba_horn"),
            ("A081", "wurlitzer_chrysoglott"),
            ("A082", "sf_electric_piano_1"),
            ("A083", "sf_x5d_super_ep"),
        ] {
            let p = user_a
                .programs
                .iter()
                .find(|x| x.id == prog_id)
                .unwrap_or_else(|| panic!("Missing {prog_id}"));
            assert_eq!(
                resolve_bank_id(
                    p.resolved_inst.as_deref().unwrap(),
                    available.iter().map(|s| s.as_str())
                )
                .as_deref(),
                Some(expected_bank)
            );
        }

        let y_eos = db.banks.get("Y_EOS").expect("Y_EOS bank");
        let user_e = db.banks.get("USER_E").expect("USER_E bank");
        assert_eq!(y_eos.programs.len(), user_e.programs.len());
        for eos_bank in [y_eos, user_e] {
            let p55 = eos_bank
                .programs
                .iter()
                .find(|x| x.id == "YEOS55")
                .expect("YEOS55 program");
            assert_eq!(
                resolve_bank_id(
                    p55.resolved_inst.as_deref().unwrap(),
                    available.iter().map(|s| s.as_str())
                )
                .as_deref(),
                Some("juno_brass_stab")
            );
        }

        let dx7_stack = db
            .combis
            .iter()
            .find(|c| c.id == "dx7_80s_ballad_stack")
            .expect("dx7_80s_ballad_stack combi");
        assert!(dx7_stack.layers.iter().filter(|l| l.enabled).count() >= 3);
        for l in &dx7_stack.layers {
            assert!(
                resolve_bank_id(&l.inst, available.iter().map(|s| s.as_str())).is_some(),
                "Expected combi layer {} to resolve",
                l.inst
            );
        }

        let wurlitzer_stack = db
            .combis
            .iter()
            .find(|c| c.id == "wurlitzer_mighty_216_full")
            .expect("wurlitzer_mighty_216_full combi");
        assert_eq!(
            wurlitzer_stack.layers.iter().filter(|l| l.enabled).count(),
            4
        );
        for l in &wurlitzer_stack.layers {
            assert!(
                resolve_bank_id(&l.inst, available.iter().map(|s| s.as_str())).is_some(),
                "Expected wurlitzer combi layer {} to resolve",
                l.inst
            );
        }
        let wurlitzer_combi_fx = fx_from_combi(wurlitzer_stack);
        assert!(wurlitzer_combi_fx.reverb_mix >= 0.36);

        let a074 = user_a
            .programs
            .iter()
            .find(|x| x.id == "A074")
            .expect("A074 Tibia Clausa");
        let a074_fx = fx_from_triton(a074);
        assert_eq!(a074_fx.rotary_speed, 0.0);
        assert!(a074_fx.reverb_mix >= 0.34);

        let a020 = user_a
            .programs
            .iter()
            .find(|x| x.id == "A020")
            .expect("A020");
        assert!(fx_from_triton(a020).autopan_depth <= 0.35);

        let korg_m1_bank = db.banks.get("KORG_M1").expect("KORG_M1");
        let lofi_rhodes = korg_m1_bank
            .programs
            .iter()
            .find(|x| x.id == "KX_LOFI_01")
            .expect("KX_LOFI_01");
        assert!(fx_from_triton(lofi_rhodes).lofi_amount <= 0.30);

        let deep_roads = y_eos
            .programs
            .iter()
            .find(|x| x.id == "YEOS01")
            .expect("YEOS01");
        assert!(fx_from_triton(deep_roads).stereo_width >= 1.20);

        let a082 = user_a
            .programs
            .iter()
            .find(|x| x.id == "A082")
            .expect("A082 San Francisco Street EP");
        let a082_fx = fx_from_triton(a082);
        assert_eq!(a082_fx.lofi_amount, 0.0);
        assert!(a082_fx.autopan_depth <= 0.30);
        assert!(a082_fx.stereo_width >= 1.20);

        let sun_rai = db
            .combis
            .iter()
            .find(|c| c.id == "sun_rai_street")
            .expect("sun_rai_street combi");
        let sun_rai_fx = fx_from_combi(sun_rai);
        assert_eq!(sun_rai_fx.lofi_amount, 0.0);
        assert!(sun_rai_fx.autopan_depth <= 0.30);
        assert!(sun_rai_fx.stereo_width >= 1.20);

        let a083 = user_a
            .programs
            .iter()
            .find(|x| x.id == "A083")
            .expect("A083 01W Dyno Piano");
        let a083_fx = fx_from_triton(a083);
        assert!(a083_fx.eq_high_db >= 2.5);
        assert!(a083_fx.reverb_mix >= 0.32);

        for cid in [
            "korg_01w_dyno_dx",
            "korg_01w_dyno_sbell",
            "korg_01w_dyno_pad",
            "korg_90s_piano_dream",
            "korg_audiolounge_affair",
            "korg_crystal_affair",
        ] {
            let combi = db
                .combis
                .iter()
                .find(|c| c.id == cid)
                .unwrap_or_else(|| panic!("Missing combi {cid}"));
            for l in &combi.layers {
                assert!(
                    resolve_bank_id(&l.inst, available.iter().map(|s| s.as_str())).is_some(),
                    "Expected {cid} layer {} to resolve",
                    l.inst
                );
            }
        }
        let crystal_combi = db
            .combis
            .iter()
            .find(|c| c.id == "korg_crystal_affair")
            .expect("korg_crystal_affair");
        let crystal_fx = fx_from_combi(crystal_combi);
        assert!(crystal_fx.shimmer_mix >= 0.25);
        assert!(crystal_fx.reverb_mix >= 0.36);

        let a084 = user_a
            .programs
            .iter()
            .find(|x| x.id == "A084")
            .expect("A084 Versace Silk Lead");
        assert!(a084.resolved_va);
        let a084_va = build_va_config(a084);
        assert!(a084_va.glide_s >= 0.045);
        let a084_fx = fx_from_triton(a084);
        assert!(a084_fx.reverb_mix >= 0.32);

        let a085 = user_a
            .programs
            .iter()
            .find(|x| x.id == "A085")
            .expect("A085 True 83 Velvet Pad");
        assert!(!a085.resolved_va);
        assert_eq!(
            resolve_bank_id(
                a085.resolved_inst.as_deref().unwrap(),
                available.iter().map(|s| s.as_str())
            )
            .as_deref(),
            Some("roland_juno_strings")
        );
        let a085_fx = fx_from_triton(a085);
        assert!(a085_fx.chorus_mix >= 0.44);
        assert!(a085_fx.eq_high_db <= -2.0);
        assert!(a085_fx.eq_low_db <= 1.0);

        for cid in [
            "versace_dx7_ballad",
            "versace_live_split",
            "true_83_ballad_stack",
        ] {
            let combi = db
                .combis
                .iter()
                .find(|c| c.id == cid)
                .unwrap_or_else(|| panic!("Missing combi {cid}"));
            for l in &combi.layers {
                assert!(
                    resolve_bank_id(&l.inst, available.iter().map(|s| s.as_str())).is_some(),
                    "Expected {cid} layer {} to resolve",
                    l.inst
                );
            }
            assert!(fx_from_combi(combi).eq_low_db <= 1.0);
        }

        // Verify previously silent HD_SOUNDBANKS, Split-Mode M1, and misrouted thunder/sy_* IDs resolve cleanly
        for (inst_id, expected_bank) in [
            ("tubular_bells", "sf_x5d_lunar_bells"),
            ("vox_whoa", "sf_vox_yeah_r"),
            ("vox_hey", "sf_vox_hey_r"),
            ("sy_bass_riff", "juno_80s_synthbass"),
            ("sy_vox_slap_1", "sf_vox_hey_r"),
            ("sy_vox_slap_3", "sf_vox_yeah_r"),
            ("sy_riser_sweep", "animal_fx_riser_1"),
            ("m1_piano_16", "sf_acoustic_grand_piano"),
            ("m1_organ_2", "sf_drawbar_organ"),
            ("m1_guitar_1", "sf_acoustic_guitar_steel"),
            ("m1_bottle_bell", "sf_vibraphone"),
            ("nature_thunder", "sf_thunder_clap"),
            ("thunder_clap", "sf_thunder_clap"),
            ("sy_chorus_swell", "juno_tape_pad"),
            ("sy_surf_spring", "sf_electric_guitar_clean"),
            ("sy_surf_pluck_c4", "animal_drop_pluck_1"),
            ("sy_gated_snare_1", "sf_drum_snare_r"),
            ("sy_kick_punch", "sf_drum_kick_r"),
            ("sy_tape_drop", "animal_fx_downlifter_1"),
        ] {
            assert_eq!(
                resolve_bank_id(inst_id, available.iter().map(|s| s.as_str())).as_deref(),
                Some(expected_bank),
                "Expected {inst_id} to resolve to {expected_bank}"
            );
        }
    }
}

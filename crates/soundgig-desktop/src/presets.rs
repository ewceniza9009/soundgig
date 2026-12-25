//! Bank discovery, default scenes/setlist, and groove preset patterns.

use super::*;

pub(super) fn find_banks_dir() -> PathBuf {
    let mut candidates = Vec::new();
    if let Ok(env_dir) = std::env::var("SOUNDGIG_BANKS_DIR") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("assets").join("banks"));
            candidates.push(dir.join("..").join("assets").join("banks"));
            candidates.push(dir.join("..").join("..").join("assets").join("banks"));
        }
    }
    candidates.push(PathBuf::from("assets/banks"));
    candidates.push(PathBuf::from("../assets/banks"));
    candidates.push(PathBuf::from("../../assets/banks"));
    if let Some(workspace_root) = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
    {
        candidates.push(workspace_root.join("assets").join("banks"));
    }
    candidates
        .into_iter()
        .find(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from("assets/banks"))
}

pub(super) fn default_scenes(n_layers: usize) -> Vec<SceneSnapshot> {
    (1..=8)
        .map(|i| SceneSnapshot {
            name: format!("S{i}"),
            layer_mutes: vec![false; n_layers],
            layer_vols: vec![0.85; n_layers],
        })
        .collect()
}

pub(super) fn bank_or_va(
    banks: &BankCache,
    id: &str,
    fallback_name: &str,
    wf: VaWaveform,
) -> UiLayerSource {
    if let Some(b) = banks.entries.iter().find(|e| e.id == id) {
        UiLayerSource::Bank {
            id: b.id.clone(),
            name: b.display_name.clone(),
        }
    } else {
        let _ = fallback_name;
        UiLayerSource::Va(VaPatchConfig::from_waveform(wf))
    }
}

pub(super) fn build_default_setlist(banks: &BankCache) -> Vec<UiPatch> {
    vec![
        UiPatch {
            name: "Concert Grand + SC-55 Warm Pad".into(),
            layers: vec![
                UiLayer {
                    name: "Concert Grand Piano".into(),
                    source: bank_or_va(
                        banks,
                        "sf_acoustic_grand_piano",
                        "Grand Piano",
                        VaWaveform::Triangle,
                    ),
                    volume: 0.96,
                    cutoff_hz: 19000.0,
                    attack_s: 0.002,
                    release_s: 0.45,
                    ..Default::default()
                },
                UiLayer {
                    name: "SC-55 Silky Warm Pad".into(),
                    source: bank_or_va(
                        banks,
                        "sf_roland_sc55_warm_pad",
                        "SC-55 Warm Pad",
                        VaWaveform::Saw,
                    ),
                    volume: 0.32,
                    cutoff_hz: 9500.0,
                    attack_s: 0.22,
                    release_s: 1.15,
                    ..Default::default()
                },
            ],
            fx: FxConfig {
                reverb_mix: 0.20,
                reverb_decay: 0.80,
                eq_low_db: 1.0,
                eq_high_db: 1.8,
                ..Default::default()
            },
            scenes: default_scenes(2),
            active_scene: 0,
        },
        UiPatch {
            name: "DX7 FM Piano + Strings".into(),
            layers: vec![
                UiLayer {
                    name: "FM Piano".into(),
                    source: bank_or_va(banks, "abletunes_fm_piano", "FM Piano", VaWaveform::Sine),
                    volume: 0.92,
                    cutoff_hz: 19000.0,
                    ..Default::default()
                },
                UiLayer {
                    name: "String Ensemble".into(),
                    source: bank_or_va(banks, "sf_string_ensemble_1", "Strings", VaWaveform::Saw),
                    volume: 0.44,
                    cutoff_hz: 8500.0,
                    attack_s: 0.14,
                    release_s: 0.85,
                    ..Default::default()
                },
            ],
            fx: FxConfig {
                chorus_mix: 0.38,
                reverb_mix: 0.28,
                reverb_decay: 0.84,
                eq_high_db: 1.8,
                ..Default::default()
            },
            scenes: default_scenes(2),
            active_scene: 0,
        },
        UiPatch {
            name: "Upright Felt Piano".into(),
            layers: vec![UiLayer {
                name: "Upright Piano".into(),
                source: bank_or_va(
                    banks,
                    "abletunes_upright_piano",
                    "Upright Piano",
                    VaWaveform::Triangle,
                ),
                volume: 0.95,
                cutoff_hz: 19000.0,
                ..Default::default()
            }],
            fx: FxConfig {
                tape_sat: 0.18,
                reverb_mix: 0.22,
                reverb_decay: 0.80,
                ..Default::default()
            },
            scenes: default_scenes(1),
            active_scene: 0,
        },
        UiPatch {
            name: "Split: Finger Bass / Rhodes".into(),
            layers: vec![
                UiLayer {
                    name: "SC-55 Finger Bass (LH)".into(),
                    source: bank_or_va(
                        banks,
                        "sf_roland_sc55_finger_bass",
                        "Finger Bass",
                        VaWaveform::Triangle,
                    ),
                    key_low: 0,
                    key_high: 59,
                    sustain_enabled: false,
                    fx_bypass: true,
                    volume: 0.94,
                    cutoff_hz: 19000.0,
                    ..Default::default()
                },
                UiLayer {
                    name: "Stage Rhodes EP (RH)".into(),
                    source: bank_or_va(banks, "sf_electric_piano_1", "Rhodes", VaWaveform::Sine),
                    key_low: 60,
                    key_high: 127,
                    volume: 0.92,
                    cutoff_hz: 19000.0,
                    ..Default::default()
                },
            ],
            fx: FxConfig {
                chorus_mix: 0.22,
                autopan_depth: 0.24,
                reverb_mix: 0.16,
                ..Default::default()
            },
            scenes: default_scenes(2),
            active_scene: 0,
        },
        UiPatch {
            name: "Worship Shimmer Stack".into(),
            layers: vec![
                UiLayer {
                    name: "Concert Grand Piano".into(),
                    source: bank_or_va(
                        banks,
                        "sf_acoustic_grand_piano",
                        "Grand Piano",
                        VaWaveform::Triangle,
                    ),
                    volume: 0.92,
                    cutoff_hz: 19000.0,
                    ..Default::default()
                },
                UiLayer {
                    name: "SC-55 Warm Pad".into(),
                    source: bank_or_va(
                        banks,
                        "sf_roland_sc55_warm_pad",
                        "Warm Pad",
                        VaWaveform::Saw,
                    ),
                    volume: 0.48,
                    cutoff_hz: 8500.0,
                    attack_s: 0.30,
                    release_s: 1.45,
                    ..Default::default()
                },
                UiLayer {
                    name: "Roland U-20 Choir".into(),
                    source: bank_or_va(banks, "sf_roland_u20_choir", "Choir", VaWaveform::Sine),
                    volume: 0.38,
                    cutoff_hz: 12000.0,
                    attack_s: 0.20,
                    release_s: 1.10,
                    ..Default::default()
                },
            ],
            fx: FxConfig {
                chorus_mix: 0.26,
                delay_mix: 0.20,
                delay_ms: 420.0,
                reverb_mix: 0.36,
                reverb_decay: 0.88,
                shimmer_mix: 0.46,
                stereo_width: 1.22,
                eq_high_db: 1.8,
                ..Default::default()
            },
            scenes: default_scenes(3),
            active_scene: 0,
        },
    ]
}

pub(super) fn groove_preset_pattern(idx: usize) -> [[bool; 16]; 4] {
    match idx {
        // 0: Pop / Rock 8-Beat
        0 => [
            [
                true, false, false, false, false, false, false, false, true, false, true, false,
                false, false, false, false,
            ], // Kick
            [
                false, false, false, false, true, false, false, false, false, false, false, false,
                true, false, false, false,
            ], // Snare
            [
                true, false, true, false, true, false, true, false, true, false, true, false, true,
                false, true, false,
            ], // Hat
            [
                false, false, false, false, false, false, false, false, false, false, false, false,
                false, false, true, false,
            ], // Open Hat
        ],
        // 1: Neo-Soul Pocket
        1 => [
            [
                true, false, false, false, false, false, true, false, false, true, false, false,
                false, false, false, true,
            ],
            [
                false, false, false, false, true, false, false, true, false, false, false, false,
                true, false, false, false,
            ],
            [
                true, true, true, false, true, true, true, false, true, true, true, false, true,
                true, true, false,
            ],
            [
                false, false, false, false, false, false, false, false, false, false, false, false,
                true, false, false, false,
            ],
        ],
        // 2: Gospel Shuffle
        2 => [
            [
                true, false, false, true, false, false, true, false, true, false, false, true,
                false, false, false, false,
            ],
            [
                false, false, false, false, true, false, false, false, false, false, false, false,
                true, false, false, true,
            ],
            [
                true, false, true, true, false, true, true, false, true, false, true, true, false,
                true, true, false,
            ],
            [
                false, false, false, false, true, false, false, false, false, false, false, false,
                true, false, false, false,
            ],
        ],
        // 3: Funk 16th
        3 => [
            [
                true, false, false, true, false, false, true, false, false, false, true, false,
                false, true, false, false,
            ],
            [
                false, false, false, false, true, false, false, true, false, true, false, false,
                true, false, false, false,
            ],
            [
                true, true, true, true, true, true, true, true, true, true, true, true, true, true,
                true, true,
            ],
            [
                false, false, false, false, false, false, false, false, false, false, false, false,
                false, false, true, false,
            ],
        ],
        // 4: EDM 4-on-Floor
        4 => [
            [
                true, false, false, false, true, false, false, false, true, false, false, false,
                true, false, false, false,
            ],
            [
                false, false, false, false, true, false, false, false, false, false, false, false,
                true, false, false, false,
            ],
            [
                false, false, true, false, false, false, true, false, false, false, true, false,
                false, false, true, false,
            ],
            [
                false, false, false, false, true, false, false, false, false, false, false, false,
                true, false, false, true,
            ],
        ],
        // 5: Bossa / Latin
        _ => [
            [
                true, false, false, true, true, false, false, true, true, false, false, true, true,
                false, false, false,
            ],
            [
                false, false, true, false, false, true, false, false, false, false, true, false,
                false, true, false, false,
            ],
            [
                true, true, true, true, true, true, true, true, true, true, true, true, true, true,
                true, true,
            ],
            [
                false, false, false, false, false, false, false, true, false, false, false, false,
                false, false, true, false,
            ],
        ],
    }
}

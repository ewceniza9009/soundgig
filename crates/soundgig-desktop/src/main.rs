//! SoundGig Desktop — Native MainStage-style Live Performance Workstation (Zero WebView).

mod chord_banks;
mod demo_db;
mod presets;
mod ui_fx;
mod ui_grooves_demo;
mod ui_media;
mod ui_performance;
mod ui_touchview;
mod ui_widgets;

use eframe::egui::{self, Color32, Key, RichText, Stroke, Vec2};
use presets::{build_default_setlist, default_scenes, find_banks_dir, groove_preset_pattern};
use soundgig_core::{
    recorder::WavRecordingSession, ArpConfig, ArpDivision, ArpPattern, EngineHandle, FxConfig,
    LayerConfig, LayerSource, PatchState, ScaleType, VaPatchConfig, VaWaveform, VelocityCurve,
    MAX_MASTER_GAIN,
};
use soundgig_host::audio_io::{list_output_devices, start_audio_output, AudioOutput};
use soundgig_host::bank_cache::{self, BankCache};
use soundgig_host::media_decode;
use soundgig_host::midi_io::MidiManager;
use soundgig_host::settings::{AppSettings, MidiLearnTarget};
use soundgig_host::triton_db;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use ui_widgets::{
    compact_knob, piano_keyboard, piano_tutor_canvas, pitch_mod_wheel, program_cell, rotary_knob,
    stereo_led_meter, triton_bank_card, vertical_fader, waveform_scrubber, StagePalette,
    ZoneOverlay,
};

const LAYER_COLORS: [Color32; 8] = [
    Color32::from_rgb(229, 160, 13),  // studio amber
    Color32::from_rgb(96, 165, 250),  // steel blue
    Color32::from_rgb(52, 211, 153),  // sage emerald
    Color32::from_rgb(192, 132, 252), // muted violet
    Color32::from_rgb(248, 113, 113), // coral red
    Color32::from_rgb(148, 163, 184), // cool slate
    Color32::from_rgb(251, 191, 36),  // warm gold
    Color32::from_rgb(45, 212, 191),  // muted teal
];

// Same ceiling and taper as the Studio Web Audio bus, Tauri/WASAPI host,
// and Android/Oboe host. Sliders stay in 0-100% and store the boosted gain.
const DEFAULT_MASTER_VOLUME_NORM: f32 = 0.8;

#[inline]
fn master_gain_from_norm(norm: f32) -> f32 {
    let x = if norm.is_finite() {
        norm.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let gain = (MAX_MASTER_GAIN * 0.5) * (2.0 * x + 2.4 * x * (1.0 - x).powi(2));
    gain.clamp(0.0, MAX_MASTER_GAIN)
}

fn master_norm_from_gain(gain: f32) -> f32 {
    let target = if gain.is_finite() {
        gain.clamp(0.0, MAX_MASTER_GAIN)
    } else {
        master_gain_from_norm(DEFAULT_MASTER_VOLUME_NORM)
    };
    let (mut lo, mut hi) = (0.0_f32, 1.0_f32);
    for _ in 0..24 {
        let mid = (lo + hi) * 0.5;
        if master_gain_from_norm(mid) < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    (lo + hi) * 0.5
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
enum UiLayerSource {
    Bank { id: String, name: String },
    Va(VaPatchConfig),
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct UiLayer {
    name: String,
    enabled: bool,
    mute: bool,
    solo: bool,
    source: UiLayerSource,
    key_low: u8,
    key_high: u8,
    vel_low: u8,
    vel_high: u8,
    transpose: i8,
    volume: f32,
    pan: f32,
    sustain_enabled: bool,
    #[serde(default)]
    fx_bypass: bool,
    cutoff_hz: f32,
    attack_s: f32,
    release_s: f32,
}

impl Default for UiLayer {
    fn default() -> Self {
        Self {
            name: "Layer".into(),
            enabled: true,
            mute: false,
            solo: false,
            source: UiLayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Saw)),
            key_low: 0,
            key_high: 127,
            vel_low: 1,
            vel_high: 127,
            transpose: 0,
            volume: 0.85,
            pan: 0.0,
            sustain_enabled: true,
            fx_bypass: false,
            cutoff_hz: 16000.0,
            attack_s: 0.004,
            release_s: 0.35,
        }
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct SceneSnapshot {
    name: String,
    layer_mutes: Vec<bool>,
    layer_vols: Vec<f32>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum WorkspaceMode {
    Main,
    Stage,
    Split,
    Fx,
    Chords,
    Grooves,
    Demo,
    Player,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TritonSubTab {
    Browse,
    EasyEdit,
    IfxMfx,
    Arp,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct UiPatch {
    name: String,
    layers: Vec<UiLayer>,
    fx: FxConfig,
    scenes: Vec<SceneSnapshot>,
    active_scene: usize,
}

struct SoundGigApp {
    audio: Option<AudioOutput>,
    engine: Option<EngineHandle>,
    midi: Option<MidiManager>,
    banks: BankCache,

    output_devices: Vec<String>,
    selected_output: Option<String>,
    buffer_frames: u32,
    midi_ports: Vec<String>,
    selected_midi: Option<String>,
    audio_error: Option<String>,
    last_bank_version: u64,

    setlist: Vec<UiPatch>,
    active_patch: usize,
    selected_layer: usize,
    mode: WorkspaceMode,
    bank_search: String,
    favorites: HashSet<String>,
    favorites_only: bool,
    midi_mappings: HashMap<u8, MidiLearnTarget>,
    midi_learn_waiting: Option<MidiLearnTarget>,
    import_root_note: u8,
    import_status: String,
    scene_store_mode: bool,
    sunlight_mode: bool,
    pending_sync: bool,

    active_notes: [bool; 128],
    gliss_note: Option<u8>,
    qwerty_octave: i8,
    qwerty_held: [bool; 128],
    sustain_down: bool,
    sustain_latched: bool,
    sustain_space_held: bool,

    // Phase 3 Live Performance State
    drone_enabled: bool,
    drone_root: u8,
    drone_volume: f32,
    drone_brightness: f32,
    scale_type: ScaleType,
    scale_root: u8,
    vel_curve: VelocityCurve,
    arp_cfg: ArpConfig,
    xy_pos: [f32; 2],
    active_chord_pad: Option<(usize, Vec<u8>)>,
    chord_latch: bool,
    chord_genre_idx: usize,
    chord_history: Vec<String>,
    last_detected_chord: String,
    stage_view_mode: u8, // 0 = STAGE, 1 = PERFORM, 2 = EDIT
    looper_vol: f32,
    split_search_lower: String,
    split_search_upper: String,
    wav_session: Option<WavRecordingSession>,
    last_wav_path: Option<String>,
    split_point: u8,
    triton: triton_db::TritonDatabase,
    active_triton_bank: String,
    active_prog_id: String,
    active_cat_filter: String,
    triton_subtab: TritonSubTab,

    // studio Gig-HUD Stage Cockpit & Global Pad Layer
    show_keyboard: bool,
    is_fullscreen: bool,
    startup_maximized_sent: bool,
    tools_expanded: bool,
    pad_layer_enabled: bool,
    pad_layer_bank: String,
    pad_layer_volume: f32,
    master_transpose: i8,
    tap_times: Vec<std::time::Instant>,

    // Phase 5 Grooves & Demo Player
    groove_playing: bool,
    groove_bpm: f32,
    groove_step: usize,
    groove_last_tick: std::time::Instant,
    groove_preset_idx: usize,
    groove_pattern: [[bool; 16]; 4],
    groove_kit_id: String,

    demo_playing: bool,
    demo_idx: usize,
    demo_held_notes: Vec<u8>,
    demo_db: demo_db::DemoDatabase,
    demo_subtab: usize,
    demo_search: String,
    demo_volume: f32,
    demo_start_time: Option<std::time::Instant>,
    demo_cursor: usize,
    demo_active_notes: Vec<(u8, u64)>,
    demo_practicing: bool,

    // Media Deck (PLAYER tab)
    playlist: Vec<media_decode::MediaTrack>,
    playlist_idx: Option<usize>,
    media_loop: bool,
    media_vol: f32,
    media_search: String,
    media_status: String,

    // Grooves & SFX Soundboard
    sfx_cat: usize,
    groove_editor_open: bool,

    // Bottom VirtualKeyboardUI Strip & Spring Wheels
    wheels_visible: bool,
    pitch_wheel: f32,
    mod_wheel: f32,
    default_vel: u8,
    key_zoom: u8,
    show_qwerty_labels: bool,
    smart_chord_mode: u8,
}

fn install_native_fonts(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    if let Ok(segoe) = std::fs::read(r"C:\Windows\Fonts\segoeui.ttf") {
        fonts
            .font_data
            .insert("segoe_ui".into(), egui::FontData::from_owned(segoe));
        if let Some(fam) = fonts.families.get_mut(&egui::FontFamily::Proportional) {
            fam.insert(0, "segoe_ui".into());
        }
    }
    if let Ok(consola) = std::fs::read(r"C:\Windows\Fonts\consola.ttf") {
        fonts
            .font_data
            .insert("consolas".into(), egui::FontData::from_owned(consola));
        if let Some(fam) = fonts.families.get_mut(&egui::FontFamily::Monospace) {
            fam.insert(0, "consolas".into());
        }
    }
    ctx.set_fonts(fonts);
}

impl SoundGigApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        let saved = AppSettings::load();
        let banks_dir = find_banks_dir();
        let banks = BankCache::scan(&banks_dir);

        // 0 = WASAPI Default period (clean glitch-free audio on USB/Bluetooth headsets like K12)
        let buffer_frames = saved.buffer_frames;
        let output_devices = list_output_devices();
        let selected_output = saved
            .selected_output
            .filter(|d| output_devices.iter().any(|x| x == d));
        let (audio, engine, audio_error) =
            match start_audio_output(selected_output.as_deref(), buffer_frames) {
                Ok((out, eng)) => (Some(out), Some(eng), None),
                Err(e) => (None, None, Some(e)),
            };

        let midi = engine
            .as_ref()
            .map(|eng| MidiManager::connect(saved.selected_midi.as_deref(), eng.clone()));
        let midi_ports = midi
            .as_ref()
            .map(|m| m.available_ports.clone())
            .unwrap_or_else(MidiManager::list_ports);
        let selected_midi = saved
            .selected_midi
            .filter(|p| midi_ports.iter().any(|x| x == p));

        let setlist = build_default_setlist(&banks);
        // Pin & preload all banks used in the setlist in background threads
        let mut pinned_ids = std::collections::HashSet::new();
        for p in &setlist {
            for l in &p.layers {
                if let UiLayerSource::Bank { id, .. } = &l.source {
                    pinned_ids.insert(id.clone());
                    banks.request_load(id);
                }
            }
        }
        banks.set_pinned(pinned_ids);
        let initial_bank_ver = banks.version();

        let mut app = Self {
            audio,
            engine,
            midi,
            banks,
            output_devices,
            selected_output,
            buffer_frames,
            midi_ports,
            selected_midi,
            audio_error,
            last_bank_version: initial_bank_ver,
            setlist,
            active_patch: 0,
            selected_layer: 0,
            mode: WorkspaceMode::Main,
            bank_search: String::new(),
            favorites: saved.favorites,
            favorites_only: false,
            midi_mappings: saved.midi_mappings,
            midi_learn_waiting: None,
            import_root_note: 60,
            import_status: String::new(),
            scene_store_mode: false,
            sunlight_mode: saved.sunlight_mode,
            pending_sync: true,
            active_notes: [false; 128],
            gliss_note: None,
            qwerty_octave: 4,
            qwerty_held: [false; 128],
            sustain_down: false,
            sustain_latched: false,
            sustain_space_held: false,
            drone_enabled: false,
            drone_root: 0,
            drone_volume: 0.35,
            drone_brightness: 950.0,
            scale_type: ScaleType::Chromatic,
            scale_root: 0,
            vel_curve: VelocityCurve::Linear,
            arp_cfg: ArpConfig::default(),
            xy_pos: [0.75, 0.25],
            active_chord_pad: None,
            chord_latch: false,
            chord_genre_idx: 2, // Neo-Soul default (or Basic Chords at 0)
            chord_history: Vec::new(),
            last_detected_chord: String::new(),
            stage_view_mode: 0,
            looper_vol: 0.75,
            split_search_lower: String::new(),
            split_search_upper: String::new(),
            wav_session: None,
            last_wav_path: None,
            split_point: 60,
            triton: triton_db::TritonDatabase::load_embedded(),
            active_triton_bank: saved.active_triton_bank,
            active_prog_id: String::new(),
            active_cat_filter: String::new(),
            triton_subtab: TritonSubTab::Browse,
            show_keyboard: saved.show_keyboard,
            is_fullscreen: false,
            startup_maximized_sent: false,
            tools_expanded: true,
            pad_layer_enabled: false,
            pad_layer_bank: saved.pad_layer_bank,
            pad_layer_volume: saved.pad_layer_volume,
            master_transpose: saved.master_transpose,
            tap_times: Vec::new(),
            groove_playing: false,
            groove_bpm: 108.0,
            groove_step: 0,
            groove_last_tick: std::time::Instant::now(),
            groove_preset_idx: 0,
            groove_pattern: groove_preset_pattern(0),
            groove_kit_id: "bank_mth_std1".into(),
            demo_playing: false,
            demo_idx: 0,
            demo_held_notes: Vec::new(),
            demo_db: demo_db::DemoDatabase::load_embedded(),
            demo_subtab: 0,
            demo_search: String::new(),
            demo_volume: 0.85,
            demo_start_time: None,
            demo_cursor: 0,
            demo_active_notes: Vec::new(),
            demo_practicing: false,
            playlist: Vec::new(),
            playlist_idx: None,
            media_loop: false,
            media_vol: 0.85,
            media_search: String::new(),
            media_status: String::new(),
            sfx_cat: 6, // Drum Kits default
            groove_editor_open: false,
            wheels_visible: false,
            pitch_wheel: 0.0,
            mod_wheel: 0.0,
            default_vel: saved.default_vel,
            key_zoom: saved.key_zoom,
            show_qwerty_labels: saved.show_qwerty_labels,
            smart_chord_mode: 0,
        };
        install_native_fonts(&cc.egui_ctx);
        app.apply_theme(&cc.egui_ctx);
        app.sync_patch_to_engine();
        app
    }

    fn save_settings(&self) {
        let cfg = AppSettings {
            selected_output: self.selected_output.clone(),
            buffer_frames: self.buffer_frames,
            selected_midi: self.selected_midi.clone(),
            sunlight_mode: self.sunlight_mode,
            show_keyboard: self.show_keyboard,
            show_qwerty_labels: self.show_qwerty_labels,
            key_zoom: self.key_zoom,
            default_vel: self.default_vel,
            master_transpose: self.master_transpose,
            pad_layer_bank: self.pad_layer_bank.clone(),
            pad_layer_volume: self.pad_layer_volume,
            active_triton_bank: self.active_triton_bank.clone(),
            favorites: self.favorites.clone(),
            midi_mappings: self.midi_mappings.clone(),
        };
        cfg.save();
    }

    fn apply_combi_preset(&mut self, c: triton_db::CombiPresetRaw) {
        self.active_prog_id = c.id.clone();
        let combi_fx = triton_db::fx_from_combi(&c);
        let combi_has_heavy_insert = combi_fx.rotary_speed > 0.05
            || combi_fx.drive_amount > 0.12
            || combi_fx.formant_mix > 0.05
            || combi_fx.lofi_amount > 0.08;
        let mut new_layers = Vec::new();
        for l in &c.layers {
            let resolved = triton_db::resolve_bank_id(
                &l.inst,
                self.banks.entries.iter().map(|e| e.id.as_str()),
            );
            let (src, trim) = if let Some(bid) = resolved {
                let t = triton_db::instrument_trim_gain(&bid);
                self.banks.request_load(&bid);
                (
                    UiLayerSource::Bank {
                        id: bid,
                        name: l.name.clone(),
                    },
                    t,
                )
            } else {
                (
                    UiLayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Saw)),
                    1.0,
                )
            };
            let inst_low = format!("{} {}", l.inst, l.name).to_lowercase();
            let is_pad = inst_low.contains("pad")
                || inst_low.contains("fantasia")
                || inst_low.contains("universe")
                || inst_low.contains("space");
            let is_str = inst_low.contains("string")
                || inst_low.contains("choir")
                || inst_low.contains("voice");
            let layer_fx_tag = l.fx.as_deref().unwrap_or("");
            let layer_wants_insert = matches!(
                layer_fx_tag,
                "rotary"
                    | "overdrive"
                    | "fuzz"
                    | "amp"
                    | "wah"
                    | "talkbox"
                    | "lofi_vinyl"
                    | "tape_sat"
                    | "phaser"
            ) || inst_low.contains("organ")
                || inst_low.contains("hammond")
                || inst_low.contains("dist")
                || inst_low.contains("guitar");
            let fx_bypass = combi_has_heavy_insert && !layer_wants_insert;
            let cutoff_hz = if layer_fx_tag == "warm_eq" || layer_fx_tag == "lofi_vinyl" {
                7200.0
            } else if is_pad {
                11500.0
            } else {
                19000.0
            };
            let attack_s = if is_pad {
                0.14
            } else if is_str {
                0.04
            } else {
                0.002
            };
            let release_s = if is_pad {
                1.25
            } else if is_str {
                0.72
            } else {
                0.42
            };
            new_layers.push(UiLayer {
                name: l.name.clone(),
                enabled: l.enabled,
                mute: !l.enabled,
                solo: false,
                source: src,
                key_low: 0,
                key_high: 127,
                vel_low: l.min_vel.max(1),
                vel_high: l.max_vel.max(1),
                transpose: l.oct.saturating_mul(12),
                volume: (l.gain * trim).clamp(0.0, 1.4),
                pan: l.pan.clamp(-1.0, 1.0),
                sustain_enabled: true,
                fx_bypass,
                cutoff_hz,
                attack_s,
                release_s,
            });
        }
        if new_layers.is_empty() {
            new_layers.push(UiLayer::default());
        }
        if let Some(patch) = self.setlist.get_mut(self.active_patch) {
            patch.name = c.name;
            patch.scenes = default_scenes(new_layers.len());
            patch.layers = new_layers;
            patch.fx = combi_fx;
        }
        self.selected_layer = 0;
        self.pending_sync = true;
    }

    fn import_custom_sample_dialog(&mut self) {
        if let Some(path) = rfd::FileDialog::new()
            .add_filter("Audio Sample", &["wav", "flac", "mp3", "ogg"])
            .pick_file()
        {
            match media_decode::decode_audio_file(&path) {
                Ok(track) => {
                    match self.banks.import_pcm_as_bank(
                        &track.name,
                        track.pcm,
                        track.channels,
                        track.sample_rate,
                        self.import_root_note,
                    ) {
                        Ok((bank_id, display_name)) => {
                            if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                                let idx = self
                                    .selected_layer
                                    .min(patch.layers.len().saturating_sub(1));
                                if let Some(layer) = patch.layers.get_mut(idx) {
                                    layer.name = display_name.clone();
                                    layer.source = UiLayerSource::Bank {
                                        id: bank_id.clone(),
                                        name: display_name.clone(),
                                    };
                                    layer.cutoff_hz = 19000.0;
                                }
                            }
                            self.active_prog_id = bank_id;
                            self.import_status = format!(
                                "Imported '{}' (Root {}) -> .sgig ready!",
                                display_name,
                                midi_note_name(self.import_root_note)
                            );
                            self.pending_sync = true;
                        }
                        Err(e) => {
                            self.import_status = format!("Import failed: {e}");
                        }
                    }
                }
                Err(e) => {
                    self.import_status = format!("Decode failed: {e}");
                }
            }
        }
    }

    fn apply_midi_learn_cc(&mut self, cc: u8, val: u8) {
        if let Some(target) = self.midi_learn_waiting.take() {
            // Remove any existing binding to this target before binding new CC
            self.midi_mappings.retain(|_, v| *v != target);
            self.midi_mappings.insert(cc, target);
            self.save_settings();
            return;
        }
        let Some(&target) = self.midi_mappings.get(&cc) else {
            return;
        };
        let norm = val as f32 / 127.0;
        match target {
            MidiLearnTarget::MasterVolume => {
                if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                    patch.fx.master_gain = master_gain_from_norm(norm);
                    if let Some(ref eng) = self.engine {
                        eng.set_fx(patch.fx);
                    }
                }
            }
            MidiLearnTarget::Layer1Volume
            | MidiLearnTarget::Layer2Volume
            | MidiLearnTarget::Layer3Volume
            | MidiLearnTarget::Layer4Volume => {
                let li = match target {
                    MidiLearnTarget::Layer1Volume => 0,
                    MidiLearnTarget::Layer2Volume => 1,
                    MidiLearnTarget::Layer3Volume => 2,
                    _ => 3,
                };
                if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                    if let Some(l) = patch.layers.get_mut(li) {
                        l.volume = (norm * 1.4).clamp(0.0, 1.4);
                        if let Some(ref eng) = self.engine {
                            eng.send(soundgig_core::EngineCommand::SetLayerVolume {
                                layer_idx: li,
                                volume: l.volume,
                            });
                        }
                    }
                }
            }
            MidiLearnTarget::ReverbMix
            | MidiLearnTarget::DelayMix
            | MidiLearnTarget::ChorusMix
            | MidiLearnTarget::ShimmerMix
            | MidiLearnTarget::RotarySpeed
            | MidiLearnTarget::TubeDrive => {
                if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                    match target {
                        MidiLearnTarget::ReverbMix => patch.fx.reverb_mix = norm,
                        MidiLearnTarget::DelayMix => patch.fx.delay_mix = norm,
                        MidiLearnTarget::ChorusMix => patch.fx.chorus_mix = norm,
                        MidiLearnTarget::ShimmerMix => patch.fx.shimmer_mix = norm,
                        MidiLearnTarget::RotarySpeed => patch.fx.rotary_speed = norm,
                        MidiLearnTarget::TubeDrive => patch.fx.drive_amount = norm,
                        _ => {}
                    }
                    if let Some(ref eng) = self.engine {
                        eng.set_fx(patch.fx);
                    }
                }
            }
            MidiLearnTarget::DroneToggle if val >= 64 => {
                self.drone_enabled = !self.drone_enabled;
                if let Some(ref eng) = self.engine {
                    eng.set_drone(
                        self.drone_enabled,
                        self.drone_root,
                        self.drone_volume,
                        self.drone_brightness,
                    );
                }
            }
            MidiLearnTarget::NextPatch if val >= 64 => {
                if self.active_patch + 1 < self.setlist.len() {
                    self.active_patch += 1;
                    self.selected_layer = 0;
                    self.pending_sync = true;
                }
            }
            MidiLearnTarget::PrevPatch if val >= 64 => {
                if self.active_patch > 0 {
                    self.active_patch -= 1;
                    self.selected_layer = 0;
                    self.pending_sync = true;
                }
            }
            MidiLearnTarget::LooperRecPlay if val >= 64 => {
                if let Some(ref eng) = self.engine {
                    eng.looper_rec_play();
                }
            }
            _ => {}
        }
    }

    fn apply_theme(&self, ctx: &egui::Context) {
        let pal = StagePalette::from_dark_mode(!self.sunlight_mode);
        let mut visuals = if self.sunlight_mode {
            egui::Visuals::light()
        } else {
            egui::Visuals::dark()
        };
        visuals.panel_fill = pal.bg_panel;
        visuals.window_fill = pal.bg_card;
        visuals.extreme_bg_color = pal.bg_well;
        visuals.override_text_color = Some(pal.text_primary);
        visuals.widgets.noninteractive.bg_fill = pal.bg_card;
        visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, pal.text_primary);
        visuals.widgets.inactive.bg_fill = pal.bg_control;
        visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, pal.text_primary);
        visuals.widgets.hovered.bg_fill = if pal.dark {
            Color32::from_rgb(52, 59, 74)
        } else {
            Color32::from_rgb(202, 210, 224)
        };
        visuals.widgets.hovered.fg_stroke = Stroke::new(1.2_f32, pal.text_primary);
        visuals.widgets.active.bg_fill = pal.accent;
        visuals.widgets.active.fg_stroke = Stroke::new(1.2_f32, pal.text_on_accent);
        visuals.selection.bg_fill = pal.accent;
        visuals.selection.stroke = Stroke::new(1.2_f32, pal.accent);
        ctx.set_visuals(visuals);
        let mut style = (*ctx.style()).clone();
        style.spacing.button_padding = Vec2::new(10.0, 6.0);
        style.spacing.item_spacing = Vec2::new(8.0, 8.0);
        ctx.set_style(style);
    }

    fn restart_audio(&mut self) {
        match start_audio_output(self.selected_output.as_deref(), self.buffer_frames) {
            Ok((out, eng)) => {
                if let Some(ref mut midi) = self.midi {
                    midi.reconnect_with_engine(self.selected_midi.as_deref(), eng.clone());
                } else {
                    self.midi = Some(MidiManager::connect(
                        self.selected_midi.as_deref(),
                        eng.clone(),
                    ));
                }
                self.audio = Some(out);
                self.engine = Some(eng);
                self.audio_error = None;
                self.pending_sync = true;
            }
            Err(e) => {
                self.audio_error = Some(e);
            }
        }
    }

    fn sync_patch_to_engine(&mut self) {
        let Some(ref engine) = self.engine else {
            return;
        };
        let Some(patch) = self.setlist.get(self.active_patch) else {
            return;
        };

        let mut still_loading = false;
        let mut core_layers = Vec::with_capacity(patch.layers.len() + 1);
        for l in &patch.layers {
            let source = match &l.source {
                UiLayerSource::Va(cfg) => LayerSource::Va(*cfg),
                UiLayerSource::Bank { id, .. } => {
                    if let Some(loaded) = self.banks.get_cached_or_request(id) {
                        LayerSource::Bank(loaded)
                    } else {
                        still_loading = true;
                        LayerSource::None
                    }
                }
            };
            core_layers.push(LayerConfig {
                name: l.name.clone(),
                enabled: l.enabled,
                mute: l.mute,
                solo: l.solo,
                source,
                key_low: l.key_low,
                key_high: l.key_high,
                vel_low: l.vel_low,
                vel_high: l.vel_high,
                transpose: l.transpose.saturating_add(self.master_transpose),
                volume: l.volume,
                pan: l.pan,
                sustain_enabled: l.sustain_enabled,
                expression_enabled: true,
                mod_wheel_enabled: true,
                fx_bypass: l.fx_bypass,
                fx_send: 1.0,
                cutoff_hz: l.cutoff_hz,
                hpf_hz: 0.0,
                eq_low_db: 0.0,
                eq_mid_db: 0.0,
                eq_high_db: 0.0,
                attack_s: l.attack_s,
                release_s: l.release_s,
            });
        }

        // Global 1-Click Background Ambient Pad Layer (studio Gig-HUD PAD toggle)
        if self.pad_layer_enabled && core_layers.len() < 8 {
            let pad_id = &self.pad_layer_bank;
            let pad_src = if let Some(loaded) = self.banks.get_cached_or_request(pad_id) {
                LayerSource::Bank(loaded)
            } else {
                still_loading = true;
                LayerSource::None
            };
            core_layers.push(LayerConfig {
                name: "Global Pad Layer".into(),
                enabled: true,
                mute: false,
                solo: false,
                source: pad_src,
                key_low: 0,
                key_high: 127,
                vel_low: 1,
                vel_high: 127,
                transpose: self.master_transpose,
                volume: self.pad_layer_volume.clamp(0.0, 1.2),
                pan: 0.0,
                sustain_enabled: true,
                expression_enabled: true,
                mod_wheel_enabled: true,
                fx_bypass: true,
                fx_send: 0.0,
                cutoff_hz: 6500.0,
                hpf_hz: 0.0,
                eq_low_db: 0.0,
                eq_mid_db: 0.0,
                eq_high_db: 0.0,
                attack_s: 0.28,
                release_s: 1.25,
            });
        }

        engine.swap_patch(PatchState {
            name: patch.name.clone(),
            layers: core_layers,
            fx: patch.fx,
        });
        self.pending_sync = still_loading;
    }

    fn handle_qwerty(&mut self, ctx: &egui::Context) {
        let wants_kb = ctx.wants_keyboard_input();
        if wants_kb {
            return;
        }
        let base = (self.qwerty_octave as i32 + 1) * 12;
        let key_map: &[(Key, i32)] = &[
            (Key::Z, 0),
            (Key::S, 1),
            (Key::X, 2),
            (Key::D, 3),
            (Key::C, 4),
            (Key::V, 5),
            (Key::G, 6),
            (Key::B, 7),
            (Key::H, 8),
            (Key::N, 9),
            (Key::J, 10),
            (Key::M, 11),
            (Key::Q, 12),
            (Key::Num2, 13),
            (Key::W, 14),
            (Key::Num3, 15),
            (Key::E, 16),
            (Key::R, 17),
            (Key::Num5, 18),
            (Key::T, 19),
            (Key::Num6, 20),
            (Key::Y, 21),
            (Key::Num7, 22),
            (Key::U, 23),
            (Key::I, 24),
        ];

        ctx.input(|i| {
            if i.key_pressed(Key::Minus) {
                self.qwerty_octave = (self.qwerty_octave - 1).max(1);
            }
            if i.key_pressed(Key::Equals) {
                self.qwerty_octave = (self.qwerty_octave + 1).min(7);
            }
            if i.key_pressed(Key::ArrowUp) && self.active_patch > 0 {
                self.active_patch -= 1;
                self.pending_sync = true;
            }
            if i.key_pressed(Key::ArrowDown) && self.active_patch + 1 < self.setlist.len() {
                self.active_patch += 1;
                self.pending_sync = true;
            }

            let space_down = i.key_down(Key::Space);
            if space_down != self.sustain_space_held {
                self.sustain_space_held = space_down;
                let eff = self.sustain_latched || self.sustain_space_held;
                if eff != self.sustain_down {
                    self.sustain_down = eff;
                    if let Some(ref eng) = self.engine {
                        eng.sustain(eff);
                    }
                }
            }

            for &(k, offset) in key_map {
                let note = (base + offset).clamp(0, 127) as usize;
                let down = i.key_down(k);
                if down && !self.qwerty_held[note] {
                    self.qwerty_held[note] = true;
                    trigger_note_smart_chord(
                        self.engine.as_ref(),
                        &mut self.active_notes,
                        note as u8,
                        self.default_vel,
                        self.smart_chord_mode,
                        true,
                    );
                } else if !down && self.qwerty_held[note] {
                    self.qwerty_held[note] = false;
                    trigger_note_smart_chord(
                        self.engine.as_ref(),
                        &mut self.active_notes,
                        note as u8,
                        0,
                        self.smart_chord_mode,
                        false,
                    );
                }
            }
        });
    }
}

fn smart_chord_intervals(mode: u8) -> &'static [i8] {
    match mode {
        1 => &[0, 4, 7, 11],     // MAJ7
        2 => &[0, 3, 7, 10],     // MIN7
        3 => &[0, 4, 7, 10, 14], // 9TH
        _ => &[0],               // OFF
    }
}

fn trigger_note_smart_chord(
    engine: Option<&EngineHandle>,
    active_notes: &mut [bool; 128],
    root: u8,
    vel: u8,
    chord_mode: u8,
    on: bool,
) {
    for &iv in smart_chord_intervals(chord_mode) {
        let n = (root as i16 + iv as i16).clamp(0, 127) as u8;
        active_notes[n as usize] = on;
        if let Some(eng) = engine {
            if on {
                eng.note_on(n, vel);
            } else {
                eng.note_off(n);
            }
        }
    }
}

impl eframe::App for SoundGigApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        let bank_ver = self.banks.version();
        if bank_ver != self.last_bank_version {
            self.last_bank_version = bank_ver;
            if self.pending_sync {
                self.sync_patch_to_engine();
            }
        } else if self.pending_sync {
            self.sync_patch_to_engine();
        }
        self.handle_qwerty(ctx);
        self.tick_grooves_and_demo();

        // Reliably maximize to full screen on first frame (avoids winit Windows DPI 1280x800 borderless bug)
        if !self.startup_maximized_sent {
            self.startup_maximized_sent = true;
            ctx.send_viewport_cmd(egui::ViewportCommand::Maximized(true));
        }

        // F11 toggles borderless fullscreen <-> maximized window
        if ctx.input(|i| i.key_pressed(Key::F11)) {
            self.is_fullscreen = !self.is_fullscreen;
            ctx.send_viewport_cmd(egui::ViewportCommand::Fullscreen(self.is_fullscreen));
        }

        let telem = self
            .engine
            .as_ref()
            .map(|e| e.telemetry.snapshot())
            .unwrap_or_default();

        // Poll lock-free hardware MIDI feedback (CC64 sustain, CC1 mod, Pitch Bend, Program Change, MIDI Learn)
        let mut drained_ccs: Vec<(u8, u8)> = Vec::new();
        if let Some(ref midi) = self.midi {
            let sus_ev = midi.feedback.sustain_event.swap(-1, Ordering::Relaxed);
            if sus_ev >= 0 {
                self.sustain_latched = sus_ev > 0;
                self.sustain_down = self.sustain_latched || self.sustain_space_held;
            }
            let mod_bits = midi
                .feedback
                .mod_wheel_bits
                .swap(u32::MAX, Ordering::Relaxed);
            if mod_bits != u32::MAX {
                self.mod_wheel = f32::from_bits(mod_bits).clamp(0.0, 1.0);
            }
            let pb_bits = midi
                .feedback
                .pitch_bend_bits
                .swap(u32::MAX, Ordering::Relaxed);
            if pb_bits != u32::MAX {
                self.pitch_wheel = f32::from_bits(pb_bits).clamp(-2.0, 2.0);
            }
            let pc = midi.feedback.program_change.swap(-1, Ordering::Relaxed);
            if pc >= 0 && !self.setlist.is_empty() {
                let target = (pc as usize) % self.setlist.len();
                if target != self.active_patch {
                    self.active_patch = target;
                    self.selected_layer = 0;
                    self.pending_sync = true;
                }
            }
            drained_ccs = midi.feedback.drain_ccs();
        }
        for (cc, val) in drained_ccs {
            self.apply_midi_learn_cc(cc, val);
        }

        // Live Chord Detection (from QWERTY, mouse, Chord Pads, and hardware USB MIDI)
        let mut live_notes: Vec<u8> = Vec::new();
        for n in 0..128u8 {
            if self.active_notes[n as usize] || telem.is_note_held(n) {
                live_notes.push(n);
            }
        }
        if let Some(ch_name) = chord_banks::identify_chord(&live_notes) {
            if live_notes.len() >= 2 && ch_name != self.last_detected_chord {
                self.last_detected_chord = ch_name.clone();
                if self.chord_history.last().map(|s| s.as_str()) != Some(ch_name.as_str()) {
                    self.chord_history.push(ch_name);
                    if self.chord_history.len() > 5 {
                        self.chord_history.remove(0);
                    }
                }
            }
        }

        // Adaptive repaint: 60 FPS during active playing/meters/loading, low-CPU 8 Hz when idle
        // (OS mouse/keyboard/MIDI input always triggers instant 0ms repaint).
        let is_active = telem.active_voices > 0
            || telem.peak_l > 0.002
            || telem.peak_r > 0.002
            || self.groove_playing
            || self.demo_playing
            || telem.media_playing
            || self.pending_sync;
        ctx.request_repaint_after(std::time::Duration::from_millis(if is_active {
            16
        } else {
            120
        }));

        // ---------------- TOP GIG-HUD (studio Compact Single-Bar Cockpit) ----------------
        let pal = StagePalette::from_dark_mode(!self.sunlight_mode);
        let hud_frame = egui::Frame::none()
            .fill(if pal.dark {
                Color32::from_rgb(14, 17, 25)
            } else {
                pal.bg_panel
            })
            .stroke(Stroke::new(1.0_f32, pal.border))
            .inner_margin(egui::Margin::symmetric(8.0, 4.0));
        egui::TopBottomPanel::top("gig_hud")
            .frame(hud_frame)
            .show(ctx, |ui| {
                // Row 1: Brand + Patch OLED + Navigation Tabs | Right: Theme, Keys, Tools, Full, Panic
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 5.0;
                    ui.label(
                        RichText::new("SOUNDGIG")
                            .size(14.5)
                            .strong()
                            .color(pal.accent),
                    );
                    ui.label(
                        RichText::new("PRO")
                            .size(11.0)
                            .strong()
                            .color(pal.text_muted),
                    );

                    // Integrated Master Sound Cockpit Dropdown (studio #hud-perf-select)
                    let patch_name = self
                        .setlist
                        .get(self.active_patch)
                        .map(|p| p.name.clone())
                        .unwrap_or_else(|| "Init Patch".into());
                    let short_patch: String = if patch_name.chars().count() > 24 {
                        format!("{}...", patch_name.chars().take(22).collect::<String>())
                    } else {
                        patch_name
                    };
                    let mut hud_pick_combi: Option<triton_db::CombiPresetRaw> = None;
                    let mut hud_pick_setlist: Option<usize> = None;
                    egui::ComboBox::from_id_salt("hud_perf_select")
                        .width(175.0)
                        .selected_text(
                            RichText::new(short_patch)
                                .size(11.0)
                                .strong()
                                .color(Color32::from_rgb(125, 211, 252)),
                        )
                        .show_ui(ui, |ui| {
                            ui.label(
                                RichText::new("SETLIST PATCHES")
                                    .size(10.0)
                                    .strong()
                                    .color(pal.accent),
                            );
                            for (si, sp) in self.setlist.iter().enumerate() {
                                if ui
                                    .selectable_label(
                                        si == self.active_patch,
                                        format!("{:02}  {}", si + 1, sp.name),
                                    )
                                    .clicked()
                                {
                                    hud_pick_setlist = Some(si);
                                }
                            }
                            ui.separator();
                            ui.label(
                                RichText::new("SIGNATURE 4-TIMBRE COMBIS (64)")
                                    .size(10.0)
                                    .strong()
                                    .color(pal.purple),
                            );
                            for c in &self.triton.combis {
                                if ui
                                    .selectable_label(self.active_prog_id == c.id, &c.name)
                                    .clicked()
                                {
                                    hud_pick_combi = Some(c.clone());
                                }
                            }
                        });
                    if let Some(si) = hud_pick_setlist {
                        self.active_patch = si;
                        self.selected_layer = 0;
                        self.pending_sync = true;
                    } else if let Some(c) = hud_pick_combi {
                        self.apply_combi_preset(c);
                    }

                    // Exact 8 studio Workspace Navigation Tabs
                    for (m, lbl) in [
                        (WorkspaceMode::Main, "MAIN"),
                        (WorkspaceMode::Stage, "STAGE"),
                        (WorkspaceMode::Split, "SPLIT"),
                        (WorkspaceMode::Fx, "FX"),
                        (WorkspaceMode::Chords, "CHORDS"),
                        (WorkspaceMode::Grooves, "GROOVES"),
                        (WorkspaceMode::Demo, "DEMO"),
                        (WorkspaceMode::Player, "PLAYER"),
                    ] {
                        let active = self.mode == m;
                        let btn = egui::Button::new(RichText::new(lbl).size(10.5).strong().color(
                            if active {
                                pal.text_on_accent
                            } else {
                                pal.text_primary
                            },
                        ))
                        .fill(if active { pal.accent } else { pal.bg_control })
                        .stroke(Stroke::new(
                            1.0_f32,
                            if active { pal.accent } else { pal.border },
                        ));
                        if ui.add_sized(Vec2::new(0.0, 25.0), btn).clicked() {
                            self.mode = m;
                        }
                    }

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let panic_btn = egui::Button::new(
                            RichText::new("PANIC")
                                .size(10.5)
                                .strong()
                                .color(Color32::WHITE),
                        )
                        .fill(pal.red);
                        if ui.add_sized(Vec2::new(50.0, 25.0), panic_btn).clicked() {
                            self.active_notes.fill(false);
                            self.sustain_latched = false;
                            self.sustain_space_held = false;
                            self.sustain_down = false;
                            if let Some(ref eng) = self.engine {
                                eng.panic();
                            }
                        }

                        let fs_btn = egui::Button::new(
                            RichText::new(if self.is_fullscreen { "WIN" } else { "FULL" })
                                .size(10.0)
                                .strong()
                                .color(pal.text_primary),
                        )
                        .fill(pal.bg_control)
                        .stroke(Stroke::new(1.0_f32, pal.border));
                        if ui
                            .add_sized(Vec2::new(40.0, 25.0), fs_btn)
                            .on_hover_text("Toggle Borderless Fullscreen (F11)")
                            .clicked()
                        {
                            self.is_fullscreen = !self.is_fullscreen;
                            ctx.send_viewport_cmd(egui::ViewportCommand::Fullscreen(
                                self.is_fullscreen,
                            ));
                        }

                        let tools_btn = egui::Button::new(
                            RichText::new(if self.tools_expanded {
                                "TOOLS ▲"
                            } else {
                                "TOOLS ▼"
                            })
                            .size(10.0)
                            .strong()
                            .color(if self.tools_expanded {
                                pal.text_on_accent
                            } else {
                                pal.text_primary
                            }),
                        )
                        .fill(if self.tools_expanded {
                            pal.blue
                        } else {
                            pal.bg_control
                        });
                        if ui.add_sized(Vec2::new(62.0, 25.0), tools_btn).clicked() {
                            self.tools_expanded = !self.tools_expanded;
                        }

                        let keys_btn =
                            egui::Button::new(RichText::new("KEYS").size(10.0).strong().color(
                                if self.show_keyboard {
                                    pal.text_on_accent
                                } else {
                                    pal.text_primary
                                },
                            ))
                            .fill(if self.show_keyboard {
                                pal.green
                            } else {
                                pal.bg_control
                            });
                        if ui.add_sized(Vec2::new(46.0, 25.0), keys_btn).clicked() {
                            self.show_keyboard = !self.show_keyboard;
                        }

                        let theme_lbl = if self.sunlight_mode { "DARK" } else { "LIGHT" };
                        let theme_btn = egui::Button::new(
                            RichText::new(theme_lbl)
                                .size(10.0)
                                .strong()
                                .color(pal.text_primary),
                        )
                        .fill(pal.bg_control)
                        .stroke(Stroke::new(1.0_f32, pal.border));
                        if ui.add_sized(Vec2::new(48.0, 25.0), theme_btn).clicked() {
                            self.sunlight_mode = !self.sunlight_mode;
                            self.apply_theme(ctx);
                            self.save_settings();
                        }
                    });
                });

                ui.add_space(3.0);

                // Row 2: Clean Audio/MIDI I/O, Buffer, Master Volume & Live Telemetry (zero collisions at any width)
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 6.0;

                    // Audio output device selector
                    ui.label(
                        RichText::new("OUT:")
                            .size(9.5)
                            .strong()
                            .color(pal.text_muted),
                    );
                    let raw_out = self
                        .audio
                        .as_ref()
                        .map(|a| a.device_name.as_str())
                        .unwrap_or("Audio");
                    let out_lbl: String = if raw_out.chars().count() > 26 {
                        format!("{}...", raw_out.chars().take(24).collect::<String>())
                    } else {
                        raw_out.to_string()
                    };
                    let mut picked_out: Option<String> = None;
                    let mut refresh_audio = false;
                    egui::ComboBox::from_id_salt("audio_dev")
                        .width(165.0)
                        .selected_text(out_lbl)
                        .show_ui(ui, |ui| {
                            if ui.button("↻ Refresh Audio Devices").clicked() {
                                refresh_audio = true;
                            }
                            ui.separator();
                            for d in &self.output_devices {
                                let is_sel = self.selected_output.as_deref() == Some(d.as_str());
                                if ui.selectable_label(is_sel, d).clicked() {
                                    picked_out = Some(d.clone());
                                }
                            }
                        });
                    if refresh_audio {
                        self.output_devices = list_output_devices();
                    }
                    if let Some(d) = picked_out {
                        self.selected_output = Some(d);
                        self.restart_audio();
                        self.save_settings();
                    }

                    // Buffer size selector
                    let buf_lbl = if self.buffer_frames == 0 {
                        "Auto".to_string()
                    } else {
                        format!("{}f", self.buffer_frames)
                    };
                    egui::ComboBox::from_id_salt("buf_size")
                        .width(64.0)
                        .selected_text(buf_lbl)
                        .show_ui(ui, |ui| {
                            for (f, lbl) in [
                                (0u32, "Auto (Clean WASAPI)"),
                                (128, "128 frames (2.7ms)"),
                                (256, "256 frames (5.3ms)"),
                                (512, "512 frames (10.7ms)"),
                                (1024, "1024 frames (21.3ms)"),
                            ] {
                                if ui
                                    .selectable_value(&mut self.buffer_frames, f, lbl)
                                    .clicked()
                                {
                                    self.restart_audio();
                                    self.save_settings();
                                }
                            }
                        });

                    ui.separator();

                    // MIDI selector + activity LED
                    let midi_active = self
                        .midi
                        .as_ref()
                        .map(|m| m.activity_pulse.swap(false, Ordering::Relaxed))
                        .unwrap_or(false);
                    let led_color = if midi_active {
                        Color32::from_rgb(52, 211, 153)
                    } else {
                        Color32::from_rgb(55, 62, 74)
                    };
                    let (led_rect, _) =
                        ui.allocate_exact_size(Vec2::splat(8.0), egui::Sense::hover());
                    ui.painter()
                        .circle_filled(led_rect.center(), 3.5, led_color);

                    ui.label(
                        RichText::new("MIDI:")
                            .size(9.5)
                            .strong()
                            .color(pal.text_muted),
                    );
                    let raw_midi = self
                        .midi
                        .as_ref()
                        .map(|m| m.connected_name.as_str())
                        .unwrap_or("No MIDI");
                    let midi_lbl: String = if raw_midi.chars().count() > 22 {
                        format!("{}...", raw_midi.chars().take(20).collect::<String>())
                    } else {
                        raw_midi.to_string()
                    };
                    let mut picked_midi: Option<String> = None;
                    let mut refresh_midi = false;
                    egui::ComboBox::from_id_salt("midi_dev")
                        .width(135.0)
                        .selected_text(midi_lbl)
                        .show_ui(ui, |ui| {
                            if ui.button("↻ Refresh MIDI Ports").clicked() {
                                refresh_midi = true;
                            }
                            ui.separator();
                            if self.midi_ports.is_empty() {
                                ui.label(
                                    RichText::new("No MIDI devices found")
                                        .size(10.0)
                                        .color(pal.text_muted),
                                );
                            }
                            for p in &self.midi_ports {
                                let is_sel = self.selected_midi.as_deref() == Some(p.as_str());
                                if ui.selectable_label(is_sel, p).clicked() {
                                    picked_midi = Some(p.clone());
                                }
                            }
                        });
                    if refresh_midi {
                        self.midi_ports = MidiManager::list_ports();
                    }
                    if let Some(p) = picked_midi {
                        self.selected_midi = Some(p);
                        if let Some(ref mut midi) = self.midi {
                            midi.reconnect(self.selected_midi.as_deref());
                        } else if let Some(ref eng) = self.engine {
                            self.midi = Some(MidiManager::connect(
                                self.selected_midi.as_deref(),
                                eng.clone(),
                            ));
                        }
                        self.save_settings();
                    }

                    ui.separator();

                    // Master Volume compact slider + Stereo LED meter
                    if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                        ui.label(
                            RichText::new("VOL:")
                                .size(9.5)
                                .strong()
                                .color(pal.text_muted),
                        );
                        let mut master_norm = master_norm_from_gain(patch.fx.master_gain);
                        ui.scope(|ui| {
                            ui.spacing_mut().slider_width = 74.0;
                            let r = ui.add(
                                egui::Slider::new(&mut master_norm, 0.0..=1.0).show_value(false),
                            );
                            if r.changed() {
                                patch.fx.master_gain = master_gain_from_norm(master_norm);
                                if let Some(ref eng) = self.engine {
                                    eng.set_fx(patch.fx);
                                }
                            }
                        });
                        ui.label(
                            RichText::new(format!("{:.0}%", master_norm * 100.0))
                                .monospace()
                                .size(10.0)
                                .color(pal.text_primary),
                        );
                    }
                    stereo_led_meter(ui, telem.peak_l, telem.peak_r, 14.0, 18.0);

                    // Right-aligned live engine telemetry
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if let Some(ref audio) = self.audio {
                            let render_us = audio.render_us.load(Ordering::Relaxed);
                            ui.label(
                                RichText::new(format!(
                                    "{:.1}ms  |  {}us DSP  |  {}/64 Voices  |  {:.0}MB RAM",
                                    audio.latency_ms,
                                    render_us,
                                    telem.active_voices,
                                    self.banks.total_ram_mb()
                                ))
                                .monospace()
                                .size(10.0)
                                .strong()
                                .color(pal.green),
                            );
                        } else if let Some(ref err) = self.audio_error {
                            ui.colored_label(pal.red, format!("Audio Error: {err}"));
                        }
                    });
                });

                // 2. Collapsible Secondary Stage Tools Shelf (RIG 1-8, 1-Click Pad Layer, REC, ARP, TAP Tempo, Transpose)
                if self.tools_expanded {
                    ui.add_space(4.0);
                    egui::Frame::none()
                        .fill(pal.bg_well)
                        .stroke(Stroke::new(1.0_f32, pal.border))
                        .rounding(6.0)
                        .inner_margin(egui::Margin::symmetric(8.0, 4.0))
                        .show(ui, |ui| {
                            ui.horizontal_wrapped(|ui| {
                                // Bay 1: Rig Slots 1-8 + STORE
                                ui.label(
                                    RichText::new("RIG:").size(11.0).strong().color(pal.accent),
                                );
                                let active_scene = self
                                    .setlist
                                    .get(self.active_patch)
                                    .map(|p| p.active_scene)
                                    .unwrap_or(0);
                                for s_idx in 0..8 {
                                    let is_act = active_scene == s_idx;
                                    let sbtn = egui::Button::new(
                                        RichText::new(format!("{}", s_idx + 1))
                                            .size(11.0)
                                            .strong()
                                            .color(if is_act {
                                                pal.text_on_accent
                                            } else {
                                                pal.text_primary
                                            }),
                                    )
                                    .fill(if is_act { pal.accent } else { pal.bg_control });
                                    if ui.add_sized(Vec2::new(24.0, 24.0), sbtn).clicked() {
                                        if let Some(patch) = self.setlist.get_mut(self.active_patch)
                                        {
                                            if self.scene_store_mode {
                                                if let Some(snap) = patch.scenes.get_mut(s_idx) {
                                                    snap.layer_mutes = patch
                                                        .layers
                                                        .iter()
                                                        .map(|l| l.mute)
                                                        .collect();
                                                    snap.layer_vols = patch
                                                        .layers
                                                        .iter()
                                                        .map(|l| l.volume)
                                                        .collect();
                                                }
                                                self.scene_store_mode = false;
                                            } else if let Some(snap) =
                                                patch.scenes.get(s_idx).cloned()
                                            {
                                                for (i, l) in patch.layers.iter_mut().enumerate() {
                                                    if let Some(&m) = snap.layer_mutes.get(i) {
                                                        l.mute = m;
                                                    }
                                                    if let Some(&v) = snap.layer_vols.get(i) {
                                                        l.volume = v;
                                                    }
                                                }
                                            }
                                            patch.active_scene = s_idx;
                                            self.pending_sync = true;
                                        }
                                    }
                                }
                                let store_btn = egui::Button::new(
                                    RichText::new("STORE").size(10.5).strong().color(
                                        if self.scene_store_mode {
                                            Color32::BLACK
                                        } else {
                                            pal.text_muted
                                        },
                                    ),
                                )
                                .fill(if self.scene_store_mode {
                                    pal.green
                                } else {
                                    pal.bg_control
                                });
                                if ui.add_sized(Vec2::new(50.0, 24.0), store_btn).clicked() {
                                    self.scene_store_mode = !self.scene_store_mode;
                                }

                                ui.separator();

                                // Bay 2: 1-Click Global Background Pad Layer
                                let pad_btn = egui::Button::new(
                                    RichText::new(if self.pad_layer_enabled {
                                        "PAD: ON"
                                    } else {
                                        "PAD"
                                    })
                                    .size(11.0)
                                    .strong()
                                    .color(
                                        if self.pad_layer_enabled {
                                            Color32::BLACK
                                        } else {
                                            pal.text_primary
                                        },
                                    ),
                                )
                                .fill(if self.pad_layer_enabled {
                                    pal.green
                                } else {
                                    pal.bg_control
                                });
                                if ui.add_sized(Vec2::new(62.0, 24.0), pad_btn).clicked() {
                                    self.pad_layer_enabled = !self.pad_layer_enabled;
                                    self.pending_sync = true;
                                }
                                const PAD_OPTIONS: [(&str, &str); 5] = [
                                    ("sf_roland_sc55_warm_pad", "SC-55 Warm Pad"),
                                    ("sf_roland_d50_fantasia", "Roland D-50 Fantasia"),
                                    ("sf_string_ensemble_1", "Triton Strings"),
                                    ("sf_choir_aahs", "Cathedral Choir"),
                                    ("sf_roland_space_voice", "Space Voice Pad"),
                                ];
                                let pad_label = PAD_OPTIONS
                                    .iter()
                                    .find(|&&(id, _)| id == self.pad_layer_bank)
                                    .map(|&(_, lbl)| lbl)
                                    .unwrap_or("SC-55 Warm Pad");
                                egui::ComboBox::from_id_salt("hud_pad_layer_sel")
                                    .width(136.0)
                                    .selected_text(pad_label)
                                    .show_ui(ui, |ui| {
                                        for (pid, lbl) in PAD_OPTIONS {
                                            if ui
                                                .selectable_label(self.pad_layer_bank == pid, lbl)
                                                .clicked()
                                            {
                                                self.pad_layer_bank = pid.to_string();
                                                self.pad_layer_enabled = true;
                                                self.pending_sync = true;
                                            }
                                        }
                                    });
                                if ui
                                    .add(
                                        egui::Slider::new(&mut self.pad_layer_volume, 0.0..=1.0)
                                            .show_value(false)
                                            .text(""),
                                    )
                                    .changed()
                                {
                                    self.pending_sync = true;
                                }

                                ui.separator();

                                // Bay 3: REC WAV, ARP, TAP TEMPO, TRANSPOSE
                                let is_rec = self.wav_session.is_some();
                                let rec_btn = egui::Button::new(
                                    RichText::new(if is_rec { "■ REC" } else { "● REC" })
                                        .size(11.0)
                                        .strong()
                                        .color(if is_rec {
                                            Color32::WHITE
                                        } else {
                                            pal.text_primary
                                        }),
                                )
                                .fill(if is_rec {
                                    pal.red
                                } else {
                                    pal.bg_control
                                });
                                if ui.add_sized(Vec2::new(56.0, 24.0), rec_btn).clicked() {
                                    self.toggle_wav_recording();
                                }

                                let arp_btn = egui::Button::new(
                                    RichText::new(if self.arp_cfg.enabled {
                                        "ARP ON"
                                    } else {
                                        "ARP"
                                    })
                                    .size(11.0)
                                    .strong()
                                    .color(
                                        if self.arp_cfg.enabled {
                                            Color32::BLACK
                                        } else {
                                            pal.text_primary
                                        },
                                    ),
                                )
                                .fill(if self.arp_cfg.enabled {
                                    pal.accent
                                } else {
                                    pal.bg_control
                                });
                                if ui.add_sized(Vec2::new(58.0, 24.0), arp_btn).clicked() {
                                    self.arp_cfg.enabled = !self.arp_cfg.enabled;
                                    if let Some(ref eng) = self.engine {
                                        eng.set_arp(self.arp_cfg);
                                    }
                                }

                                if ui
                                    .add_sized(Vec2::new(38.0, 24.0), egui::Button::new("TAP"))
                                    .clicked()
                                {
                                    let now = std::time::Instant::now();
                                    if let Some(prev) = self.tap_times.last() {
                                        if now.duration_since(*prev).as_secs_f32() > 2.5 {
                                            self.tap_times.clear();
                                        }
                                    }
                                    self.tap_times.push(now);
                                    if self.tap_times.len() > 4 {
                                        self.tap_times.remove(0);
                                    }
                                    if self.tap_times.len() >= 2 {
                                        let span =
                                            now.duration_since(self.tap_times[0]).as_secs_f32()
                                                / (self.tap_times.len() - 1) as f32;
                                        if span > 0.25 {
                                            let bpm = (60.0 / span).clamp(40.0, 220.0);
                                            self.groove_bpm = bpm;
                                            self.arp_cfg.bpm = bpm;
                                            if let Some(ref eng) = self.engine {
                                                eng.set_arp(self.arp_cfg);
                                            }
                                        }
                                    }
                                }
                                if ui
                                    .add(
                                        egui::DragValue::new(&mut self.groove_bpm)
                                            .range(40.0..=220.0)
                                            .suffix(" BPM"),
                                    )
                                    .changed()
                                {
                                    self.arp_cfg.bpm = self.groove_bpm;
                                    if let Some(ref eng) = self.engine {
                                        eng.set_arp(self.arp_cfg);
                                    }
                                }

                                ui.separator();
                                ui.label(
                                    RichText::new(format!("KEY {:+}", self.master_transpose))
                                        .monospace()
                                        .size(11.0)
                                        .strong()
                                        .color(if self.master_transpose != 0 {
                                            pal.accent
                                        } else {
                                            pal.text_primary
                                        }),
                                );
                                if ui
                                    .add_sized(Vec2::new(22.0, 24.0), egui::Button::new("-"))
                                    .clicked()
                                {
                                    self.master_transpose = (self.master_transpose - 1).max(-12);
                                    self.pending_sync = true;
                                }
                                if ui
                                    .add_sized(Vec2::new(22.0, 24.0), egui::Button::new("+"))
                                    .clicked()
                                {
                                    self.master_transpose = (self.master_transpose + 1).min(12);
                                    self.pending_sync = true;
                                }
                                if self.master_transpose != 0
                                    && ui
                                        .add_sized(Vec2::new(24.0, 24.0), egui::Button::new("0"))
                                        .clicked()
                                {
                                    self.master_transpose = 0;
                                    self.pending_sync = true;
                                }
                            });
                        });
                }
                ui.add_space(4.0);
            });

        // ---------------- BOTTOM 88-KEY VIRTUAL KEYBOARD (studio VirtualKeyboardUI) ----------------
        if self.show_keyboard {
            let kb_frame = egui::Frame::none()
                .fill(if pal.dark {
                    Color32::from_rgb(13, 16, 23)
                } else {
                    pal.bg_panel
                })
                .stroke(Stroke::new(1.0_f32, pal.border))
                .inner_margin(egui::Margin::symmetric(8.0, 5.0));
            egui::TopBottomPanel::bottom("keyboard_panel")
                .frame(kb_frame)
                .show(ctx, |ui| {
                    // Top Keyboard Control Strip (OCT | WHEELS | KEY/SCALE | CHORD | VEL | CURVE | SUSTAIN | ZOOM | KB | HIDE)
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 4.0;
                        // Octave +/- unit
                        if ui
                            .add_sized(
                                Vec2::new(34.0, 22.0),
                                egui::Button::new(RichText::new("-OCT").size(9.5)),
                            )
                            .clicked()
                        {
                            self.qwerty_octave = (self.qwerty_octave - 1).max(1);
                        }
                        ui.label(
                            RichText::new(format!("C{}", self.qwerty_octave))
                                .monospace()
                                .size(11.0)
                                .strong()
                                .color(pal.accent),
                        );
                        if ui
                            .add_sized(
                                Vec2::new(34.0, 22.0),
                                egui::Button::new(RichText::new("+OCT").size(9.5)),
                            )
                            .clicked()
                        {
                            self.qwerty_octave = (self.qwerty_octave + 1).min(7);
                        }

                        ui.separator();
                        let wheels_btn =
                            egui::Button::new(RichText::new("WHEELS").size(10.0).strong().color(
                                if self.wheels_visible {
                                    Color32::BLACK
                                } else {
                                    pal.text_primary
                                },
                            ))
                            .fill(if self.wheels_visible {
                                pal.accent
                            } else {
                                pal.bg_control
                            });
                        if ui.add_sized(Vec2::new(56.0, 22.0), wheels_btn).clicked() {
                            self.wheels_visible = !self.wheels_visible;
                        }

                        ui.separator();
                        ui.label(
                            RichText::new("KEY:")
                                .size(9.5)
                                .strong()
                                .color(pal.text_muted),
                        );
                        const NOTE_NAMES: [&str; 12] = [
                            "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
                        ];
                        let mut perf_changed = false;
                        egui::ComboBox::from_id_salt("kb_scale_root")
                            .width(40.0)
                            .selected_text(NOTE_NAMES[(self.scale_root as usize) % 12])
                            .show_ui(ui, |ui| {
                                for (i, n) in NOTE_NAMES.iter().enumerate() {
                                    if ui
                                        .selectable_label(self.scale_root as usize == i, *n)
                                        .clicked()
                                    {
                                        self.scale_root = i as u8;
                                        perf_changed = true;
                                    }
                                }
                            });
                        egui::ComboBox::from_id_salt("kb_scale_type")
                            .width(86.0)
                            .selected_text(self.scale_type.label())
                            .show_ui(ui, |ui| {
                                for s in ScaleType::ALL {
                                    if ui
                                        .selectable_label(self.scale_type == s, s.label())
                                        .clicked()
                                    {
                                        self.scale_type = s;
                                        perf_changed = true;
                                    }
                                }
                            });

                        let chord_lbl = match self.smart_chord_mode {
                            1 => "CHORD: MAJ7",
                            2 => "CHORD: MIN7",
                            3 => "CHORD: 9TH",
                            _ => "CHORD: OFF",
                        };
                        let chord_btn =
                            egui::Button::new(RichText::new(chord_lbl).size(9.5).strong().color(
                                if self.smart_chord_mode > 0 {
                                    Color32::BLACK
                                } else {
                                    pal.text_primary
                                },
                            ))
                            .fill(if self.smart_chord_mode > 0 {
                                pal.purple
                            } else {
                                pal.bg_control
                            });
                        if ui.add_sized(Vec2::new(76.0, 22.0), chord_btn).clicked() {
                            self.smart_chord_mode = (self.smart_chord_mode + 1) % 4;
                        }

                        ui.separator();
                        ui.label(
                            RichText::new("VEL:")
                                .size(9.5)
                                .strong()
                                .color(pal.text_muted),
                        );
                        for (lbl, v) in [
                            ("PP", 35u8),
                            ("MP", 60),
                            ("MF", 95),
                            ("FF", 120),
                            ("SFZ", 127),
                        ] {
                            let sel = self.default_vel == v;
                            let vb = egui::Button::new(
                                RichText::new(lbl).size(9.5).strong().color(if sel {
                                    Color32::BLACK
                                } else {
                                    pal.text_primary
                                }),
                            )
                            .fill(if sel {
                                pal.blue
                            } else {
                                pal.bg_control
                            });
                            if ui.add_sized(Vec2::new(30.0, 22.0), vb).clicked() {
                                self.default_vel = v;
                            }
                        }

                        ui.separator();
                        ui.label(
                            RichText::new("CURVE:")
                                .size(9.5)
                                .strong()
                                .color(pal.text_muted),
                        );
                        for (c, lbl) in [
                            (VelocityCurve::Linear, "LIN"),
                            (VelocityCurve::Hard, "PUNCH"),
                            (VelocityCurve::Soft, "SOFT"),
                        ] {
                            let sel = self.vel_curve == c;
                            let cb = egui::Button::new(
                                RichText::new(lbl).size(9.5).strong().color(if sel {
                                    Color32::BLACK
                                } else {
                                    pal.text_primary
                                }),
                            )
                            .fill(if sel {
                                pal.accent
                            } else {
                                pal.bg_control
                            });
                            if ui.add_sized(Vec2::new(42.0, 22.0), cb).clicked() {
                                self.vel_curve = c;
                                perf_changed = true;
                            }
                        }
                        if perf_changed {
                            if let Some(ref eng) = self.engine {
                                eng.set_performance(
                                    self.scale_type,
                                    self.scale_root,
                                    self.vel_curve,
                                );
                            }
                        }

                        ui.separator();
                        let sus_btn = egui::Button::new(
                            RichText::new(if self.sustain_down {
                                "SUSTAIN ON"
                            } else {
                                "SUSTAIN (SPACE)"
                            })
                            .size(9.5)
                            .strong()
                            .color(if self.sustain_down {
                                Color32::BLACK
                            } else {
                                pal.text_primary
                            }),
                        )
                        .fill(if self.sustain_down {
                            pal.green
                        } else {
                            pal.bg_control
                        });
                        if ui.add_sized(Vec2::new(104.0, 22.0), sus_btn).clicked() {
                            self.sustain_latched = !self.sustain_latched;
                            let eff = self.sustain_latched || self.sustain_space_held;
                            self.sustain_down = eff;
                            if let Some(ref eng) = self.engine {
                                eng.sustain(eff);
                            }
                        }

                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let hide_btn = egui::Button::new(
                                RichText::new("▼ HIDE KEYS")
                                    .size(9.5)
                                    .strong()
                                    .color(pal.text_muted),
                            )
                            .fill(pal.bg_control);
                            if ui.add_sized(Vec2::new(78.0, 22.0), hide_btn).clicked() {
                                self.show_keyboard = false;
                            }
                            let kb_btn = egui::Button::new(
                                RichText::new("KB").size(9.5).strong().color(
                                    if self.show_qwerty_labels {
                                        Color32::BLACK
                                    } else {
                                        pal.text_muted
                                    },
                                ),
                            )
                            .fill(if self.show_qwerty_labels {
                                pal.accent
                            } else {
                                pal.bg_control
                            });
                            if ui.add_sized(Vec2::new(28.0, 22.0), kb_btn).clicked() {
                                self.show_qwerty_labels = !self.show_qwerty_labels;
                            }
                            const ZOOM_LABELS: [&str; 4] =
                                ["88 FULL", "5 OCT", "3.5 OCT", "2.5 OCT"];
                            egui::ComboBox::from_id_salt("kb_zoom_mode")
                                .width(74.0)
                                .selected_text(ZOOM_LABELS[(self.key_zoom as usize) % 4])
                                .show_ui(ui, |ui| {
                                    for (zi, zlbl) in ZOOM_LABELS.iter().enumerate() {
                                        ui.selectable_value(&mut self.key_zoom, zi as u8, *zlbl);
                                    }
                                });
                        });
                    });

                    ui.add_space(4.0);

                    let zones: Vec<ZoneOverlay> = self
                        .setlist
                        .get(self.active_patch)
                        .map(|p| {
                            p.layers
                                .iter()
                                .enumerate()
                                .filter(|(_, l)| l.enabled && !l.mute)
                                .map(|(i, l)| ZoneOverlay {
                                    key_low: l.key_low,
                                    key_high: l.key_high,
                                    color: LAYER_COLORS[i % LAYER_COLORS.len()],
                                })
                                .collect()
                        })
                        .unwrap_or_default();

                    let key_range: (u8, u8) = match self.key_zoom {
                        1 => (36, 96),
                        2 => (41, 84),
                        3 => (48, 77),
                        _ => (21, 108),
                    };

                    ui.horizontal(|ui| {
                        if self.wheels_visible {
                            ui.allocate_ui(Vec2::new(92.0, 114.0), |ui| {
                                ui.horizontal(|ui| {
                                    let p_badge = format!("{:+.1}ST", self.pitch_wheel);
                                    if pitch_mod_wheel(
                                        ui,
                                        "PITCH",
                                        &p_badge,
                                        &mut self.pitch_wheel,
                                        -2.0..=2.0,
                                        true,
                                        0.0,
                                        pal.accent,
                                        &pal,
                                    ) {
                                        if let Some(ref eng) = self.engine {
                                            eng.pitch_bend(self.pitch_wheel);
                                        }
                                    }
                                    let m_badge = format!("{:.0}%", self.mod_wheel * 100.0);
                                    if pitch_mod_wheel(
                                        ui,
                                        "MOD",
                                        &m_badge,
                                        &mut self.mod_wheel,
                                        0.0..=1.0,
                                        false,
                                        0.0,
                                        pal.blue,
                                        &pal,
                                    ) {
                                        if let Some(ref eng) = self.engine {
                                            eng.mod_wheel(self.mod_wheel);
                                        }
                                    }
                                });
                            });
                        }

                        ui.vertical(|ui| {
                            if self.demo_practicing {
                                if let Some(song) = self.demo_db.songs.get(self.demo_idx) {
                                    let elapsed_ms = self
                                        .demo_start_time
                                        .filter(|_| self.demo_playing)
                                        .map(|t| t.elapsed().as_secs_f32() * 1000.0)
                                        .unwrap_or(0.0);
                                    let ev_tuples: Vec<(u32, u8, u32)> = song
                                        .events
                                        .iter()
                                        .map(|e| (e.time, e.note, e.dur))
                                        .collect();
                                    piano_tutor_canvas(ui, &ev_tuples, elapsed_ms, &pal);
                                }
                            }

                            let eng_opt = self.engine.clone();
                            let mut display_notes = self.active_notes;
                            for n in 0..128u8 {
                                if telem.is_note_held(n) {
                                    display_notes[n as usize] = true;
                                }
                            }
                            let gliss_note = &mut self.gliss_note;
                            let chord_mode = self.smart_chord_mode;
                            let mut kb_on: Vec<u8> = Vec::new();
                            let mut kb_off: Vec<u8> = Vec::new();

                            piano_keyboard(
                                ui,
                                &mut display_notes,
                                &zones,
                                gliss_note,
                                key_range,
                                self.show_qwerty_labels,
                                self.qwerty_octave,
                                self.default_vel,
                                &mut |note, vel| {
                                    for &iv in smart_chord_intervals(chord_mode) {
                                        let n = (note as i16 + iv as i16).clamp(0, 127) as u8;
                                        kb_on.push(n);
                                        if let Some(ref eng) = eng_opt {
                                            eng.note_on(n, vel);
                                        }
                                    }
                                },
                                &mut |note| {
                                    for &iv in smart_chord_intervals(chord_mode) {
                                        let n = (note as i16 + iv as i16).clamp(0, 127) as u8;
                                        kb_off.push(n);
                                        if let Some(ref eng) = eng_opt {
                                            eng.note_off(n);
                                        }
                                    }
                                },
                            );
                            for n in kb_off {
                                self.active_notes[n as usize] = false;
                            }
                            for n in kb_on {
                                self.active_notes[n as usize] = true;
                            }
                        });
                    });
                });
        }

        // ---------------- CENTER: FULL-WIDTH SoundGig Studio STAGE WORKSPACE ----------------
        egui::CentralPanel::default().show(ctx, |ui| {
            if self.mode == WorkspaceMode::Main {
                self.ui_main_touchview(ui);
                return;
            }
            if self.mode == WorkspaceMode::Split {
                self.ui_split_console(ui);
                return;
            }
            if self.mode == WorkspaceMode::Chords {
                self.ui_pads_and_xy(ui);
                return;
            }
            if self.mode == WorkspaceMode::Fx {
                self.ui_fx_rack(ui);
                return;
            }
            if self.mode == WorkspaceMode::Grooves {
                self.ui_grooves(ui);
                return;
            }
            if self.mode == WorkspaceMode::Demo {
                self.ui_demo_station(ui);
                return;
            }
            if self.mode == WorkspaceMode::Player {
                self.ui_media_player(ui);
                return;
            }

            // ---------------- STAGE: SoundGig Studio 4-TIMBRE STAGE CONSOLE ----------------
            let stage_card = egui::Frame::none()
                .fill(pal.bg_card)
                .stroke(Stroke::new(1.0_f32, pal.border))
                .rounding(8.0)
                .inner_margin(10.0);

            let mut stage_pick_combi: Option<triton_db::CombiPresetRaw> = None;
            stage_card.show(ui, |ui| {
                // Header Row: STAGE | PERFORM | EDIT Mode Toggle + Combi Preset Selector + Clear + Setlist Save/Load
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new("WORKSTATION COMBI").size(11.0).strong().color(pal.accent));
                    for (vm, lbl) in [(0u8, "STAGE"), (1, "PERFORM"), (2, "EDIT")] {
                        let sel = self.stage_view_mode == vm;
                        let vbtn = egui::Button::new(
                            RichText::new(lbl).size(10.5).strong().color(if sel { pal.text_on_accent } else { pal.text_primary }),
                        )
                        .fill(if sel { pal.blue } else { pal.bg_control });
                        if ui.add_sized(Vec2::new(64.0, 25.0), vbtn).clicked() {
                            self.stage_view_mode = vm;
                        }
                    }

                    ui.separator();

                    // Combi Preset Prev / Dropdown / Next (all 64 studio Combis!)
                    let cur_combi_idx = self.triton.combis.iter().position(|c| c.id == self.active_prog_id);
                    if ui.add_sized(Vec2::new(28.0, 25.0), egui::Button::new("◀")).clicked() && !self.triton.combis.is_empty() {
                        let prev = cur_combi_idx.map(|i| if i == 0 { self.triton.combis.len() - 1 } else { i - 1 }).unwrap_or(0);
                        stage_pick_combi = Some(self.triton.combis[prev].clone());
                    }
                    let cur_combi_name = self.setlist.get(self.active_patch).map(|p| p.name.clone()).unwrap_or_default();
                    egui::ComboBox::from_id_salt("stage_combi_preset_sel")
                        .width(240.0)
                        .selected_text(cur_combi_name)
                        .show_ui(ui, |ui| {
                            for c in &self.triton.combis {
                                if ui.selectable_label(self.active_prog_id == c.id, format!("{}  [{}]", c.name, c.category)).clicked() {
                                    stage_pick_combi = Some(c.clone());
                                }
                            }
                        });
                    if ui.add_sized(Vec2::new(28.0, 25.0), egui::Button::new("▶")).clicked() && !self.triton.combis.is_empty() {
                        let next = cur_combi_idx.map(|i| (i + 1) % self.triton.combis.len()).unwrap_or(0);
                        stage_pick_combi = Some(self.triton.combis[next].clone());
                    }
                    if ui.add_sized(Vec2::new(92.0, 25.0), egui::Button::new(RichText::new("CLEAR LAYERS").size(10.0).color(pal.red))).clicked() {
                        if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                            patch.layers = vec![UiLayer::default()];
                            patch.scenes = default_scenes(1);
                            self.selected_layer = 0;
                            self.pending_sync = true;
                        }
                    }

                    ui.separator();
                    ui.label(RichText::new("SETLIST:").size(11.0).strong().color(pal.accent));
                    for idx in 0..self.setlist.len() {
                        let sel = idx == self.active_patch;
                        let p_name = &self.setlist[idx].name;
                        let btn = egui::Button::new(
                            RichText::new(format!("{:02} {}", idx + 1, p_name))
                                .size(11.0)
                                .strong()
                                .color(if sel { pal.text_on_accent } else { pal.text_primary }),
                        )
                        .fill(if sel { pal.accent } else { pal.bg_control });
                        if ui.add_sized(Vec2::new(0.0, 25.0), btn).clicked() {
                            self.active_patch = idx;
                            self.selected_layer = 0;
                            self.pending_sync = true;
                        }
                    }
                    if ui.button("+ Patch").clicked() {
                        let n = self.setlist.len() + 1;
                        self.setlist.push(UiPatch {
                            name: format!("Custom Patch {n}"),
                            layers: vec![UiLayer::default()],
                            fx: FxConfig::default(),
                            scenes: default_scenes(1),
                            active_scene: 0,
                        });
                        self.active_patch = self.setlist.len() - 1;
                        self.selected_layer = 0;
                        self.pending_sync = true;
                    }
                    if ui.button("Save .sgigset").clicked() {
                        if let Some(path) = rfd::FileDialog::new()
                            .add_filter("SoundGig Setlist", &["sgigset"])
                            .set_file_name("concert.sgigset")
                            .save_file()
                        {
                            if let Ok(json) = serde_json::to_string_pretty(&self.setlist) {
                                let _ = std::fs::write(path, json);
                            }
                        }
                    }
                    if ui.button("Load .sgigset").clicked() {
                        if let Some(path) = rfd::FileDialog::new()
                            .add_filter("SoundGig Setlist", &["sgigset"])
                            .pick_file()
                        {
                            if let Ok(text) = std::fs::read_to_string(path) {
                                if let Ok(loaded) = serde_json::from_str::<Vec<UiPatch>>(&text) {
                                    if !loaded.is_empty() {
                                        self.setlist = loaded;
                                        self.active_patch = 0;
                                        self.selected_layer = 0;
                                        self.pending_sync = true;
                                    }
                                }
                            }
                        }
                    }
                });

                ui.add_space(5.0);

                // Performance Macro Strip (studio SWELL / SHIMMER / TONE / PAD + SCENES 1-8)
                ui.horizontal_wrapped(|ui| {
                    if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                        let mut fx_dirty = false;
                        ui.label(RichText::new("SWELL").size(10.5).strong().color(pal.purple));
                        ui.scope(|ui| {
                            ui.spacing_mut().slider_width = 76.0;
                            fx_dirty |= ui.add(egui::Slider::new(&mut patch.fx.reverb_mix, 0.0..=1.0).show_value(false)).changed();
                        });
                        ui.label(RichText::new(format!("{:.0}%", patch.fx.reverb_mix * 100.0)).monospace().size(10.0));

                        ui.separator();
                        ui.label(RichText::new("SHIMMER").size(10.5).strong().color(pal.blue));
                        ui.scope(|ui| {
                            ui.spacing_mut().slider_width = 76.0;
                            fx_dirty |= ui.add(egui::Slider::new(&mut patch.fx.shimmer_mix, 0.0..=1.0).show_value(false)).changed();
                        });
                        ui.label(RichText::new(format!("{:.0}%", patch.fx.shimmer_mix * 100.0)).monospace().size(10.0));

                        ui.separator();
                        ui.label(RichText::new("TONE").size(10.5).strong().color(pal.green));
                        ui.scope(|ui| {
                            ui.spacing_mut().slider_width = 76.0;
                            fx_dirty |= ui.add(egui::Slider::new(&mut patch.fx.eq_high_db, -8.0..=8.0).show_value(false)).changed();
                        });
                        ui.label(RichText::new(format!("{:+.1}dB", patch.fx.eq_high_db)).monospace().size(10.0));

                        if fx_dirty {
                            if let Some(ref eng) = self.engine {
                                eng.set_fx(patch.fx);
                            }
                        }
                    }

                    ui.separator();
                    ui.label(RichText::new("SCENES:").size(11.0).strong().color(pal.text_muted));
                    let store_btn = egui::Button::new(
                        RichText::new(if self.scene_store_mode { "STORE ON" } else { "STORE" })
                            .size(10.5)
                            .strong()
                            .color(if self.scene_store_mode { pal.text_on_accent } else { pal.text_primary }),
                    )
                    .fill(if self.scene_store_mode { pal.accent } else { pal.bg_control });
                    if ui.add_sized(Vec2::new(64.0, 24.0), store_btn).clicked() {
                        self.scene_store_mode = !self.scene_store_mode;
                    }
                    if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                        let mut recall_scene = None;
                        let mut store_scene = None;
                        for (s_idx, sc) in patch.scenes.iter().enumerate() {
                            let active = s_idx == patch.active_scene;
                            let btn = egui::Button::new(
                                RichText::new(&sc.name).size(11.0).strong().color(if active {
                                    pal.text_on_accent
                                } else {
                                    pal.text_primary
                                }),
                            )
                            .fill(if active { pal.accent } else { pal.bg_control });
                            let resp = ui.add_sized(Vec2::new(32.0, 24.0), btn);
                            if resp.secondary_clicked() {
                                store_scene = Some(s_idx);
                            } else if resp.clicked() {
                                if self.scene_store_mode {
                                    store_scene = Some(s_idx);
                                } else {
                                    recall_scene = Some(s_idx);
                                }
                            }
                        }
                        if let Some(s_idx) = store_scene {
                            patch.scenes[s_idx].layer_mutes = patch.layers.iter().map(|l| l.mute).collect();
                            patch.scenes[s_idx].layer_vols = patch.layers.iter().map(|l| l.volume).collect();
                            patch.active_scene = s_idx;
                            self.scene_store_mode = false;
                        } else if let Some(s_idx) = recall_scene {
                            patch.active_scene = s_idx;
                            let sc = patch.scenes[s_idx].clone();
                            for (li, l) in patch.layers.iter_mut().enumerate() {
                                if let Some(&m) = sc.layer_mutes.get(li) {
                                    l.mute = m;
                                }
                                if let Some(&v) = sc.layer_vols.get(li) {
                                    l.volume = v;
                                }
                            }
                            self.pending_sync = true;
                        }
                    }
                });
            });
            if let Some(c) = stage_pick_combi {
                self.apply_combi_preset(c);
            }
            ui.add_space(6.0);

            if self.mode == WorkspaceMode::Stage {
                // ---------------- PERFORM: LIVE STAGE DECK ----------------
                let stage_card = egui::Frame::none()
                    .fill(pal.bg_card)
                    .stroke(Stroke::new(1.0_f32, pal.border))
                    .rounding(8.0)
                    .inner_margin(10.0);

                // 1. Live Stage Transport: Patch Nav + Quick Tonic Drone + Looper + WAV Rec
                stage_card.show(ui, |ui| {
                    ui.horizontal_wrapped(|ui| {
                        // Patch Prev / Next
                        if ui.add_sized(Vec2::new(34.0, 30.0), egui::Button::new("◀")).clicked()
                            && self.active_patch > 0
                        {
                            self.active_patch -= 1;
                            self.selected_layer = 0;
                            self.pending_sync = true;
                        }
                        if ui.add_sized(Vec2::new(34.0, 30.0), egui::Button::new("▶")).clicked()
                            && self.active_patch + 1 < self.setlist.len()
                        {
                            self.active_patch += 1;
                            self.selected_layer = 0;
                            self.pending_sync = true;
                        }

                        ui.separator();

                        // Quick Tonic Drone Bar
                        let mut drone_changed = false;
                        let dr_btn = egui::Button::new(
                            RichText::new(if self.drone_enabled { "DRONE ON" } else { "DRONE" })
                                .size(11.5)
                                .strong()
                                .color(if self.drone_enabled {
                                    pal.text_on_accent
                                } else {
                                    pal.text_primary
                                }),
                        )
                        .fill(if self.drone_enabled { pal.green } else { pal.bg_control });
                        if ui.add_sized(Vec2::new(76.0, 30.0), dr_btn).clicked() {
                            self.drone_enabled = !self.drone_enabled;
                            drone_changed = true;
                        }
                        const KEYS: [&str; 12] =
                            ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
                        for (i, k) in KEYS.iter().enumerate() {
                            let active = self.drone_enabled && self.drone_root == i as u8;
                            let kbtn = egui::Button::new(
                                RichText::new(*k).size(11.5).strong().color(if active {
                                    pal.text_on_accent
                                } else {
                                    pal.text_primary
                                }),
                            )
                            .fill(if active { pal.accent } else { pal.bg_control });
                            if ui.add_sized(Vec2::new(28.0, 30.0), kbtn).clicked() {
                                self.drone_root = i as u8;
                                self.drone_enabled = true;
                                drone_changed = true;
                            }
                        }
                        if drone_changed {
                            if let Some(ref eng) = self.engine {
                                eng.set_drone(
                                    self.drone_enabled,
                                    self.drone_root,
                                    self.drone_volume,
                                    self.drone_brightness,
                                );
                            }
                        }

                        ui.separator();

                        // Live Looper Transport
                        let loop_lbl = match telem.looper_state {
                            1 => "LOOP: REC",
                            2 => "LOOP: PLAY",
                            3 => "LOOP: OVR",
                            _ => "LOOP: REC/PLAY",
                        };
                        let loop_fill = match telem.looper_state {
                            1 | 3 => pal.red,
                            2 => pal.green,
                            _ => pal.bg_control,
                        };
                        let loop_btn = egui::Button::new(
                            RichText::new(loop_lbl).size(11.5).strong().color(
                                if telem.looper_state == 0 {
                                    pal.text_primary
                                } else {
                                    Color32::WHITE
                                },
                            ),
                        )
                        .fill(loop_fill);
                        if ui.add_sized(Vec2::new(112.0, 30.0), loop_btn).clicked() {
                            if let Some(ref eng) = self.engine {
                                eng.looper_rec_play();
                            }
                        }
                        if ui.add_sized(Vec2::new(54.0, 30.0), egui::Button::new("STOP")).clicked()
                        {
                            if let Some(ref eng) = self.engine {
                                eng.looper_stop();
                            }
                        }
                        if ui.add_sized(Vec2::new(48.0, 30.0), egui::Button::new("CLR")).clicked()
                        {
                            if let Some(ref eng) = self.engine {
                                eng.looper_clear();
                            }
                        }

                        ui.separator();

                        // Master WAV Recorder
                        let is_rec = self.wav_session.is_some();
                        let rec_btn = egui::Button::new(
                            RichText::new(if is_rec { "■ STOP WAV" } else { "● REC WAV" })
                                .size(11.5)
                                .strong()
                                .color(if is_rec { Color32::WHITE } else { pal.text_primary }),
                        )
                        .fill(if is_rec { pal.red } else { pal.bg_control });
                        if ui.add_sized(Vec2::new(96.0, 30.0), rec_btn).clicked() {
                            self.toggle_wav_recording();
                        }
                    });
                });
                ui.add_space(8.0);
            }

            let mut add_layer = false;
            let mut import_clicked = false;
            ui.horizontal(|ui| {
                ui.heading(if self.mode == WorkspaceMode::Stage {
                    "Stage Console & Live Mixer"
                } else {
                    "Channel Strips & Zones"
                });
                if !self.import_status.is_empty() {
                    ui.label(
                        RichText::new(&self.import_status)
                            .size(11.0)
                            .color(pal.green),
                    );
                }
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui
                        .add_sized(Vec2::new(104.0, 28.0), egui::Button::new("+ Add Layer"))
                        .clicked()
                    {
                        add_layer = true;
                    }
                    let imp_btn = egui::Button::new(
                        RichText::new("+ Import WAV/FLAC")
                            .size(11.0)
                            .strong()
                            .color(pal.text_on_accent),
                    )
                    .fill(pal.blue);
                    if ui.add_sized(Vec2::new(134.0, 28.0), imp_btn).clicked() {
                        import_clicked = true;
                    }
                    ui.add(
                        egui::DragValue::new(&mut self.import_root_note)
                            .range(21..=108)
                            .prefix("Root "),
                    );
                    ui.label(
                        RichText::new(midi_note_name(self.import_root_note))
                            .monospace()
                            .size(11.0)
                            .color(pal.accent),
                    );
                });
            });
            if import_clicked {
                self.import_custom_sample_dialog();
            }
            ui.separator();

            if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                if add_layer && patch.layers.len() < 8 {
                    patch.layers.push(UiLayer {
                        name: format!("Layer {}", patch.layers.len() + 1),
                        ..Default::default()
                    });
                    self.selected_layer = patch.layers.len() - 1;
                    self.pending_sync = true;
                }

                let mut sync_needed = false;
                const QUICK_PADS: [(&str, &str); 6] = [
                    ("sf_roland_sc55_warm_pad", "SC-55 Warm Pad"),
                    ("sf_roland_d50_fantasia", "D-50 Fantasia"),
                    ("sf_string_ensemble_1", "Strings Swell"),
                    ("sf_choir_aahs", "Cathedral Choir"),
                    ("sf_roland_space_voice", "Space Voice Pad"),
                    ("sf_x5d_moonstone", "X5D Moonstone"),
                ];

                if self.stage_view_mode == 1 {
                    // studio PERFORM Mode: compact horizontal 4-timbre live rows
                    egui::ScrollArea::vertical().id_salt("perform_layer_rows").show(ui, |ui| {
                        for (idx, layer) in patch.layers.iter_mut().enumerate() {
                            let color = LAYER_COLORS[idx % LAYER_COLORS.len()];
                            let row_frame = egui::Frame::none()
                                .fill(pal.bg_card)
                                .stroke(Stroke::new(1.0_f32, if idx == self.selected_layer { color } else { pal.border }))
                                .rounding(6.0)
                                .inner_margin(egui::Margin::symmetric(8.0, 6.0));
                            row_frame.show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    ui.label(RichText::new(format!("L{}", idx + 1)).monospace().size(12.0).strong().color(color));

                                    let on_btn = egui::Button::new(
                                        RichText::new(if layer.mute { "MUTE" } else { "ON" })
                                            .size(10.5)
                                            .strong()
                                            .color(if layer.mute { Color32::WHITE } else { Color32::BLACK }),
                                    )
                                    .fill(if layer.mute { pal.red } else { pal.green });
                                    if ui.add_sized(Vec2::new(46.0, 26.0), on_btn).clicked() {
                                        layer.mute = !layer.mute;
                                        sync_needed = true;
                                    }

                                    let s_btn = egui::Button::new(
                                        RichText::new("S").size(10.5).strong().color(
                                            if layer.solo { pal.text_on_accent } else { pal.text_primary },
                                        ),
                                    )
                                    .fill(if layer.solo { pal.accent } else { pal.bg_control });
                                    if ui.add_sized(Vec2::new(26.0, 26.0), s_btn).clicked() {
                                        layer.solo = !layer.solo;
                                        sync_needed = true;
                                    }

                                    // Sound Picker ComboBox
                                    egui::ComboBox::from_id_salt(format!("perf_inst_{idx}"))
                                        .width(210.0)
                                        .selected_text(&layer.name)
                                        .show_ui(ui, |ui| {
                                            for entry in &self.banks.entries {
                                                if ui.selectable_label(false, &entry.display_name).clicked() {
                                                    self.banks.request_load(&entry.id);
                                                    layer.name = entry.display_name.clone();
                                                    layer.source = UiLayerSource::Bank {
                                                        id: entry.id.clone(),
                                                        name: entry.display_name.clone(),
                                                    };
                                                    layer.cutoff_hz = 19000.0;
                                                    sync_needed = true;
                                                }
                                            }
                                        });

                                    // Quick Pad Preset Picker
                                    egui::ComboBox::from_id_salt(format!("perf_pad_{idx}"))
                                        .width(116.0)
                                        .selected_text("Quick Pad...")
                                        .show_ui(ui, |ui| {
                                            for &(pid, plbl) in &QUICK_PADS {
                                                if ui.selectable_label(false, plbl).clicked() {
                                                    self.banks.request_load(pid);
                                                    layer.name = plbl.to_string();
                                                    layer.source = UiLayerSource::Bank {
                                                        id: pid.to_string(),
                                                        name: plbl.to_string(),
                                                    };
                                                    layer.cutoff_hz = 11500.0;
                                                    layer.attack_s = 0.16;
                                                    layer.release_s = 1.20;
                                                    sync_needed = true;
                                                }
                                            }
                                        });

                                    ui.label(RichText::new("VOL").size(10.0).color(pal.text_muted));
                                    ui.scope(|ui| {
                                        ui.spacing_mut().slider_width = 110.0;
                                        sync_needed |= ui
                                            .add(egui::Slider::new(&mut layer.volume, 0.0..=1.4).show_value(false))
                                            .changed();
                                    });
                                    ui.label(RichText::new(format!("{:.0}%", layer.volume * 100.0)).monospace().size(11.0));

                                    let fx_btn = egui::Button::new(
                                        RichText::new(if layer.fx_bypass { "DRY" } else { "FX" })
                                            .size(10.0)
                                            .strong()
                                            .color(if layer.fx_bypass { pal.text_muted } else { pal.text_on_accent }),
                                    )
                                    .fill(if layer.fx_bypass { pal.bg_well } else { pal.purple });
                                    if ui.add_sized(Vec2::new(40.0, 24.0), fx_btn).clicked() {
                                        layer.fx_bypass = !layer.fx_bypass;
                                        sync_needed = true;
                                    }

                                    if ui.add_sized(Vec2::new(32.0, 24.0), egui::Button::new("-12")).clicked() {
                                        layer.transpose = (layer.transpose - 12).max(-36);
                                        sync_needed = true;
                                    }
                                    ui.label(RichText::new(format!("{:+}", layer.transpose)).monospace().size(11.0).color(color));
                                    if ui.add_sized(Vec2::new(32.0, 24.0), egui::Button::new("+12")).clicked() {
                                        layer.transpose = (layer.transpose + 12).min(36);
                                        sync_needed = true;
                                    }
                                });
                            });
                            ui.add_space(4.0);
                        }
                    });
                } else {
                egui::ScrollArea::horizontal().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        for (idx, layer) in patch.layers.iter_mut().enumerate() {
                            let color = LAYER_COLORS[idx % LAYER_COLORS.len()];
                            let is_sel = idx == self.selected_layer;
                            let frame = egui::Frame::none()
                                .fill(pal.bg_card)
                                .stroke(Stroke::new(
                                    if is_sel { 2.0_f32 } else { 1.0_f32 },
                                    if is_sel { color } else { pal.border },
                                ))
                                .rounding(8.0)
                                .inner_margin(10.0);

                            frame.show(ui, |ui| {
                                ui.set_width(156.0);
                                ui.vertical_centered(|ui| {
                                    let hdr_btn = egui::Button::new(
                                        RichText::new(format!("Z{}: {}", idx + 1, layer.name))
                                            .size(12.0)
                                            .strong()
                                            .color(if is_sel {
                                                pal.text_on_accent
                                            } else {
                                                pal.text_primary
                                            }),
                                    )
                                    .fill(if is_sel { color } else { pal.bg_control })
                                    .stroke(Stroke::new(1.0_f32, if is_sel { color } else { pal.border }));
                                    if ui
                                        .add_sized(Vec2::new(146.0, 26.0), hdr_btn)
                                        .clicked()
                                    {
                                        self.selected_layer = idx;
                                    }

                                    let src_tag = match &layer.source {
                                        UiLayerSource::Bank { name, .. } => name.clone(),
                                        UiLayerSource::Va(cfg) => match cfg.osc1 {
                                            VaWaveform::Saw => "VA Saw".into(),
                                            VaWaveform::Square => "VA Square".into(),
                                            VaWaveform::Triangle => "VA Tri".into(),
                                            VaWaveform::Sine => "VA Sine".into(),
                                        },
                                    };
                                    let short_src: String = if src_tag.chars().count() > 17 {
                                        format!("{}..", src_tag.chars().take(15).collect::<String>())
                                    } else {
                                        src_tag
                                    };
                                    egui::ComboBox::from_id_salt(format!("strip_inst_{idx}"))
                                        .width(142.0)
                                        .selected_text(short_src)
                                        .show_ui(ui, |ui| {
                                            for entry in &self.banks.entries {
                                                if ui.selectable_label(false, &entry.display_name).clicked() {
                                                    self.banks.request_load(&entry.id);
                                                    layer.name = entry.display_name.clone();
                                                    layer.source = UiLayerSource::Bank {
                                                        id: entry.id.clone(),
                                                        name: entry.display_name.clone(),
                                                    };
                                                    layer.cutoff_hz = 19000.0;
                                                    sync_needed = true;
                                                }
                                            }
                                        });
                                    ui.add_space(4.0);

                                    sync_needed |= rotary_knob(
                                        ui,
                                        "Pan",
                                        &mut layer.pan,
                                        -1.0..=1.0,
                                        0.0,
                                        color,
                                        "",
                                    );

                                    sync_needed |= vertical_fader(
                                        ui,
                                        &mut layer.volume,
                                        0.0..=1.4,
                                        color,
                                        124.0,
                                    );

                                    ui.label(
                                        RichText::new(format!("{:.0}%", layer.volume * 100.0))
                                            .monospace()
                                            .size(12.0)
                                            .strong()
                                            .color(pal.text_primary),
                                    );

                                    ui.horizontal(|ui| {
                                        let m_btn = egui::Button::new(
                                            RichText::new("M").size(11.5).strong().color(
                                                if layer.mute { Color32::WHITE } else { pal.text_primary },
                                            ),
                                        )
                                        .fill(if layer.mute { pal.red } else { pal.bg_control });
                                        if ui.add_sized(Vec2::new(38.0, 28.0), m_btn).clicked() {
                                            layer.mute = !layer.mute;
                                            sync_needed = true;
                                        }

                                        let s_btn = egui::Button::new(
                                            RichText::new("S").size(11.5).strong().color(
                                                if layer.solo { pal.text_on_accent } else { pal.text_primary },
                                            ),
                                        )
                                        .fill(if layer.solo { pal.accent } else { pal.bg_control });
                                        if ui.add_sized(Vec2::new(38.0, 28.0), s_btn).clicked() {
                                            layer.solo = !layer.solo;
                                            sync_needed = true;
                                        }

                                        let sus_btn = egui::Button::new(
                                            RichText::new("SUS").size(11.0).strong().color(
                                                if layer.sustain_enabled {
                                                    pal.text_on_accent
                                                } else {
                                                    pal.text_muted
                                                },
                                            ),
                                        )
                                        .fill(if layer.sustain_enabled {
                                            pal.green
                                        } else {
                                            pal.bg_control
                                        });
                                        if ui.add_sized(Vec2::new(46.0, 28.0), sus_btn).clicked() {
                                            layer.sustain_enabled = !layer.sustain_enabled;
                                            sync_needed = true;
                                        }
                                    });
                                    ui.add_space(4.0);
                                    let fx_btn = egui::Button::new(
                                        RichText::new(if layer.fx_bypass { "INSERT: DRY" } else { "INSERT: FX" })
                                            .size(10.0)
                                            .strong()
                                            .color(if layer.fx_bypass {
                                                pal.text_muted
                                            } else {
                                                pal.text_on_accent
                                            }),
                                    )
                                    .fill(if layer.fx_bypass {
                                        pal.bg_well
                                    } else {
                                        pal.purple
                                    });
                                    if ui
                                        .add_sized(Vec2::new(130.0, 22.0), fx_btn)
                                        .on_hover_text("Toggle per-layer Insert FX (Rotary/Drive/Phaser/Lo-Fi/AutoPan)")
                                        .clicked()
                                    {
                                        layer.fx_bypass = !layer.fx_bypass;
                                        sync_needed = true;
                                    }
                                });
                            });
                            ui.add_space(6.0);
                        }

                        // Always-anchored MASTER OUTPUT strip so mixer never feels empty
                        let master_frame = egui::Frame::none()
                            .fill(pal.bg_card)
                            .stroke(Stroke::new(1.2_f32, pal.accent))
                            .rounding(8.0)
                            .inner_margin(10.0);
                        master_frame.show(ui, |ui| {
                            ui.set_width(126.0);
                            ui.vertical_centered(|ui| {
                                ui.label(
                                    RichText::new("MASTER OUT")
                                        .size(12.5)
                                        .strong()
                                        .color(pal.accent),
                                );
                                ui.label(
                                    RichText::new("Limiter Active")
                                        .size(11.0)
                                        .color(pal.text_muted),
                                );
                                ui.add_space(6.0);
                                let mut master_norm = master_norm_from_gain(patch.fx.master_gain);
                                ui.horizontal(|ui| {
                                    ui.add_space(16.0);
                                    if vertical_fader(
                                        ui,
                                        &mut master_norm,
                                        0.0..=1.0,
                                        pal.accent,
                                        154.0,
                                    ) {
                                        patch.fx.master_gain = master_gain_from_norm(master_norm);
                                        if let Some(ref eng) = self.engine {
                                            eng.set_fx(patch.fx);
                                        }
                                    }
                                    stereo_led_meter(ui, telem.peak_l, telem.peak_r, 20.0, 154.0);
                                });
                                ui.add_space(4.0);
                                ui.label(
                                    RichText::new(format!("{:.0}%", master_norm * 100.0))
                                        .monospace()
                                        .size(12.0)
                                        .strong()
                                        .color(pal.text_primary),
                                );
                            });
                        });
                    });
                });
                }

                ui.add_space(8.0);
                ui.separator();

                if self.mode == WorkspaceMode::Stage {
                    // Bottom Stage Dock: Quick Scale/Arp + 8 Live Chord Pads
                    let dock_card = egui::Frame::none()
                        .fill(pal.bg_card)
                        .stroke(Stroke::new(1.0_f32, pal.border))
                        .rounding(8.0)
                        .inner_margin(10.0);
                    dock_card.show(ui, |ui| {
                        ui.horizontal_wrapped(|ui| {
                            let mut perf_changed = false;
                            const KEYS: [&str; 12] =
                                ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
                            ui.label(RichText::new("SCALE:").size(11.5).strong());
                            egui::ComboBox::from_id_salt("perf_scale_root")
                                .width(52.0)
                                .selected_text(KEYS[self.scale_root as usize % 12])
                                .show_ui(ui, |ui| {
                                    for (i, k) in KEYS.iter().enumerate() {
                                        if ui.selectable_value(&mut self.scale_root, i as u8, *k).clicked() {
                                            perf_changed = true;
                                        }
                                    }
                                });
                            egui::ComboBox::from_id_salt("perf_scale_type")
                                .width(110.0)
                                .selected_text(self.scale_type.label())
                                .show_ui(ui, |ui| {
                                    for s in ScaleType::ALL {
                                        if ui.selectable_value(&mut self.scale_type, s, s.label()).clicked() {
                                            perf_changed = true;
                                        }
                                    }
                                });
                            if perf_changed {
                                if let Some(ref eng) = self.engine {
                                    eng.set_performance(self.scale_type, self.scale_root, self.vel_curve);
                                }
                            }

                            let arp_btn = egui::Button::new(
                                RichText::new(if self.arp_cfg.enabled { "ARP: ON" } else { "ARP: OFF" })
                                    .size(11.5)
                                    .strong()
                                    .color(if self.arp_cfg.enabled {
                                        pal.text_on_accent
                                    } else {
                                        pal.text_primary
                                    }),
                            )
                            .fill(if self.arp_cfg.enabled { pal.accent } else { pal.bg_control });
                            if ui.add_sized(Vec2::new(78.0, 28.0), arp_btn).clicked() {
                                self.arp_cfg.enabled = !self.arp_cfg.enabled;
                                if let Some(ref eng) = self.engine {
                                    eng.set_arp(self.arp_cfg);
                                }
                            }

                            ui.separator();

                            let root = 48 + self.drone_root;
                            let chords: [(&str, &[u8]); 8] = [
                                ("I Maj", &[0, 4, 7, 12]),
                                ("ii min", &[2, 5, 9, 14]),
                                ("iii min", &[4, 7, 11, 16]),
                                ("IV Maj", &[5, 9, 12, 17]),
                                ("V Maj", &[7, 11, 14, 19]),
                                ("vi min", &[9, 12, 16, 21]),
                                ("Isus4", &[0, 5, 7, 12]),
                                ("IVmaj7", &[5, 9, 12, 16]),
                            ];
                            let mut any_held = false;
                            for (idx, (label, ints)) in chords.iter().enumerate() {
                                let is_active =
                                    self.active_chord_pad.as_ref().map(|(i, _)| *i) == Some(idx);
                                let btn = egui::Button::new(
                                    RichText::new(*label).size(12.0).strong().color(if is_active {
                                        pal.text_on_accent
                                    } else {
                                        pal.text_primary
                                    }),
                                )
                                .fill(if is_active { pal.accent } else { pal.bg_control });
                                let resp = ui.add_sized(Vec2::new(76.0, 34.0), btn);
                                if resp.is_pointer_button_down_on() {
                                    any_held = true;
                                    if !is_active {
                                        if let Some((_, old_notes)) = self.active_chord_pad.take() {
                                            for n in old_notes {
                                                self.active_notes[n as usize] = false;
                                                if let Some(ref eng) = self.engine {
                                                    eng.note_off(n);
                                                }
                                            }
                                        }
                                        let notes: Vec<u8> = ints.iter().map(|&d| root + d).collect();
                                        for &n in &notes {
                                            self.active_notes[n as usize] = true;
                                            if let Some(ref eng) = self.engine {
                                                eng.note_on(n, 102);
                                            }
                                        }
                                        self.active_chord_pad = Some((idx, notes));
                                    }
                                }
                            }
                            if !any_held {
                                if let Some((_, old_notes)) = self.active_chord_pad.take() {
                                    for n in old_notes {
                                        self.active_notes[n as usize] = false;
                                        if let Some(ref eng) = self.engine {
                                            eng.note_off(n);
                                        }
                                    }
                                }
                            }
                        });
                    });
                }

                // Selected Layer Inspector (EDIT mode) — Structured 2-Card Layout
                if self.mode == WorkspaceMode::Stage {
                    if let Some(layer) = patch.layers.get_mut(self.selected_layer) {
                        let insp_card = || {
                            egui::Frame::none()
                                .fill(pal.bg_card)
                                .stroke(Stroke::new(1.0_f32, pal.border))
                                .rounding(8.0)
                                .inner_margin(12.0)
                        };
                        ui.label(
                            RichText::new(format!(
                                "Zone {} Inspector — {}",
                                self.selected_layer + 1,
                                layer.name
                            ))
                            .size(13.0)
                            .strong()
                            .color(pal.text_primary),
                        );
                        ui.add_space(4.0);
                        ui.horizontal_wrapped(|ui| {
                            insp_card().show(ui, |ui| {
                                ui.vertical(|ui| {
                                    ui.label(
                                        RichText::new("KEY & VELOCITY MAPPING")
                                            .size(11.5)
                                            .strong()
                                            .color(pal.accent),
                                    );
                                    ui.add_space(6.0);
                                    ui.horizontal(|ui| {
                                        ui.label("KEY LOW:");
                                        sync_needed |= ui
                                            .add(egui::DragValue::new(&mut layer.key_low).range(0..=127))
                                            .changed();
                                        ui.label(
                                            RichText::new(midi_note_name(layer.key_low))
                                                .monospace()
                                                .strong()
                                                .color(pal.accent),
                                        );
                                        ui.separator();
                                        ui.label("KEY HIGH:");
                                        sync_needed |= ui
                                            .add(egui::DragValue::new(&mut layer.key_high).range(0..=127))
                                            .changed();
                                        ui.label(
                                            RichText::new(midi_note_name(layer.key_high))
                                                .monospace()
                                                .strong()
                                                .color(pal.accent),
                                        );
                                        ui.separator();
                                        ui.label("TRANSPOSE:");
                                        sync_needed |= ui
                                            .add(egui::DragValue::new(&mut layer.transpose).range(-36..=36))
                                            .changed();
                                    });
                                    ui.add_space(6.0);
                                    ui.horizontal(|ui| {
                                        if ui.button("Full 88 (A0–C8)").clicked() {
                                            layer.key_low = 21;
                                            layer.key_high = 108;
                                            sync_needed = true;
                                        }
                                        if ui.button("Split Left (A0–B3)").clicked() {
                                            layer.key_low = 21;
                                            layer.key_high = 59;
                                            sync_needed = true;
                                        }
                                        if ui.button("Split Right (C4–C8)").clicked() {
                                            layer.key_low = 60;
                                            layer.key_high = 108;
                                            sync_needed = true;
                                        }
                                    });
                                });
                            });

                            insp_card().show(ui, |ui| {
                                ui.vertical(|ui| {
                                    ui.label(
                                        RichText::new("TONE & ENVELOPE")
                                            .size(11.5)
                                            .strong()
                                            .color(pal.blue),
                                    );
                                    ui.add_space(6.0);
                                    ui.horizontal(|ui| {
                                        sync_needed |= rotary_knob(
                                            ui,
                                            "Cutoff",
                                            &mut layer.cutoff_hz,
                                            120.0..=18000.0,
                                            16000.0,
                                            pal.blue,
                                            "Hz",
                                        );
                                        sync_needed |= rotary_knob(
                                            ui,
                                            "Attack",
                                            &mut layer.attack_s,
                                            0.001..=2.0,
                                            0.004,
                                            pal.green,
                                            "s",
                                        );
                                        sync_needed |= rotary_knob(
                                            ui,
                                            "Release",
                                            &mut layer.release_s,
                                            0.02..=4.0,
                                            0.35,
                                            pal.purple,
                                            "s",
                                        );
                                    });
                                });
                            });
                        });
                    }
                }

                if sync_needed {
                    self.pending_sync = true;
                }
            }
        });
    }

    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        self.save_settings();
    }
}

fn midi_note_name(note: u8) -> String {
    const NAMES: [&str; 12] = [
        "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
    ];
    let oct = (note as i32 / 12) - 1;
    format!("{}{}", NAMES[(note % 12) as usize], oct)
}

fn main() -> eframe::Result<()> {
    env_logger::init();
    let options = eframe::NativeOptions {
        persist_window: false,
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1280.0, 800.0])
            .with_min_inner_size([960.0, 620.0])
            .with_maximized(true)
            .with_title("SoundGig — Native Live Performance Workstation"),
        ..Default::default()
    };
    eframe::run_native(
        "SoundGig",
        options,
        Box::new(|cc| Ok(Box::new(SoundGigApp::new(cc)))),
    )
}

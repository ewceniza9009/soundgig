//! SoundGig Desktop — Native MainStage-style Live Performance Workstation (Zero WebView).

mod chord_banks;
mod demo_db;
mod ui_widgets;

use eframe::egui::{self, Color32, Key, RichText, Stroke, Vec2};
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

impl SoundGigApp {
    fn ui_drone_and_scale(&mut self, ui: &mut egui::Ui) {
        const KEYS: [&str; 12] = [
            "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
        ];
        let pal = StagePalette::from_ui(ui);
        let card = || {
            egui::Frame::none()
                .fill(pal.bg_card)
                .stroke(Stroke::new(1.0_f32, pal.border))
                .rounding(8.0)
                .inner_margin(14.0)
        };

        ui.heading("Tonic Drone, Scale Lock & Arpeggiator");
        ui.separator();

        egui::ScrollArea::vertical().show(ui, |ui| {
            let mut drone_changed = false;
            card().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("TONIC DRONE PAD (1.5s CROSSFADE)")
                            .size(12.0)
                            .strong()
                            .color(pal.text_primary),
                    );
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let btn = egui::Button::new(
                            RichText::new(if self.drone_enabled {
                                "DRONE: ON"
                            } else {
                                "DRONE: OFF"
                            })
                            .size(12.0)
                            .strong()
                            .color(if self.drone_enabled {
                                pal.text_on_accent
                            } else {
                                pal.text_primary
                            }),
                        )
                        .fill(if self.drone_enabled {
                            pal.green
                        } else {
                            pal.bg_control
                        })
                        .stroke(Stroke::new(1.0_f32, pal.border));
                        if ui.add_sized(Vec2::new(120.0, 32.0), btn).clicked() {
                            self.drone_enabled = !self.drone_enabled;
                            drone_changed = true;
                        }
                    });
                });
                ui.add_space(8.0);
                ui.horizontal_wrapped(|ui| {
                    egui::Grid::new("drone_keys")
                        .num_columns(6)
                        .spacing([8.0, 8.0])
                        .show(ui, |ui| {
                            for (i, k) in KEYS.iter().enumerate() {
                                let active = self.drone_root == i as u8;
                                let btn = egui::Button::new(
                                    RichText::new(*k).size(14.0).strong().color(if active {
                                        pal.text_on_accent
                                    } else {
                                        pal.text_primary
                                    }),
                                )
                                .fill(if active { pal.accent } else { pal.bg_control })
                                .stroke(Stroke::new(
                                    1.0_f32,
                                    if active { pal.accent } else { pal.border },
                                ));
                                if ui.add_sized(Vec2::new(66.0, 38.0), btn).clicked() {
                                    self.drone_root = i as u8;
                                    self.drone_enabled = true;
                                    drone_changed = true;
                                }
                                if i % 6 == 5 {
                                    ui.end_row();
                                }
                            }
                        });
                    ui.add_space(16.0);
                    drone_changed |= rotary_knob(
                        ui,
                        "Drone Vol",
                        &mut self.drone_volume,
                        0.0..=1.0,
                        0.35,
                        pal.green,
                        "",
                    );
                    drone_changed |= rotary_knob(
                        ui,
                        "Brightness",
                        &mut self.drone_brightness,
                        200.0..=4000.0,
                        950.0,
                        pal.accent,
                        "Hz",
                    );
                });
            });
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

            ui.add_space(10.0);

            card().show(ui, |ui| {
                ui.label(
                    RichText::new("SCALE LOCK & VELOCITY CURVE")
                        .size(12.0)
                        .strong()
                        .color(pal.text_primary),
                );
                ui.add_space(6.0);
                let mut perf_changed = false;
                ui.horizontal_wrapped(|ui| {
                    ui.label("Root:");
                    egui::ComboBox::from_id_salt("scale_root")
                        .selected_text(KEYS[self.scale_root as usize % 12])
                        .show_ui(ui, |ui| {
                            for (i, k) in KEYS.iter().enumerate() {
                                if ui
                                    .selectable_value(&mut self.scale_root, i as u8, *k)
                                    .clicked()
                                {
                                    perf_changed = true;
                                }
                            }
                        });
                    ui.label("Scale:");
                    egui::ComboBox::from_id_salt("scale_type")
                        .selected_text(self.scale_type.label())
                        .show_ui(ui, |ui| {
                            for s in ScaleType::ALL {
                                if ui
                                    .selectable_value(&mut self.scale_type, s, s.label())
                                    .clicked()
                                {
                                    perf_changed = true;
                                }
                            }
                        });
                    ui.label("Velocity:");
                    egui::ComboBox::from_id_salt("vel_curve")
                        .selected_text(self.vel_curve.label())
                        .show_ui(ui, |ui| {
                            for v in VelocityCurve::ALL {
                                if ui
                                    .selectable_value(&mut self.vel_curve, v, v.label())
                                    .clicked()
                                {
                                    perf_changed = true;
                                }
                            }
                        });
                });
                if perf_changed {
                    if let Some(ref eng) = self.engine {
                        eng.set_performance(self.scale_type, self.scale_root, self.vel_curve);
                    }
                }
            });

            ui.add_space(10.0);

            card().show(ui, |ui| {
                ui.label(
                    RichText::new("ARPEGGIATOR")
                        .size(12.0)
                        .strong()
                        .color(pal.text_primary),
                );
                ui.add_space(6.0);
                let mut arp_changed = false;
                ui.horizontal_wrapped(|ui| {
                    let on_btn = egui::Button::new(
                        RichText::new(if self.arp_cfg.enabled {
                            "ARP: ON"
                        } else {
                            "ARP: OFF"
                        })
                        .size(12.0)
                        .strong()
                        .color(if self.arp_cfg.enabled {
                            pal.text_on_accent
                        } else {
                            pal.text_primary
                        }),
                    )
                    .fill(if self.arp_cfg.enabled {
                        pal.accent
                    } else {
                        pal.bg_control
                    })
                    .stroke(Stroke::new(1.0_f32, pal.border));
                    if ui.add_sized(Vec2::new(96.0, 30.0), on_btn).clicked() {
                        self.arp_cfg.enabled = !self.arp_cfg.enabled;
                        arp_changed = true;
                    }

                    let latch_btn =
                        egui::Button::new(RichText::new("LATCH").size(12.0).strong().color(
                            if self.arp_cfg.latch {
                                pal.text_on_accent
                            } else {
                                pal.text_primary
                            },
                        ))
                        .fill(if self.arp_cfg.latch {
                            pal.green
                        } else {
                            pal.bg_control
                        })
                        .stroke(Stroke::new(1.0_f32, pal.border));
                    if ui.add_sized(Vec2::new(76.0, 30.0), latch_btn).clicked() {
                        self.arp_cfg.latch = !self.arp_cfg.latch;
                        arp_changed = true;
                    }

                    egui::ComboBox::from_id_salt("arp_pat")
                        .selected_text(self.arp_cfg.pattern.label())
                        .show_ui(ui, |ui| {
                            for p in ArpPattern::ALL {
                                if ui
                                    .selectable_value(&mut self.arp_cfg.pattern, p, p.label())
                                    .clicked()
                                {
                                    arp_changed = true;
                                }
                            }
                        });
                    egui::ComboBox::from_id_salt("arp_div")
                        .selected_text(self.arp_cfg.division.label())
                        .show_ui(ui, |ui| {
                            for d in ArpDivision::ALL {
                                if ui
                                    .selectable_value(&mut self.arp_cfg.division, d, d.label())
                                    .clicked()
                                {
                                    arp_changed = true;
                                }
                            }
                        });
                    ui.label("Oct:");
                    arp_changed |= ui
                        .add(egui::DragValue::new(&mut self.arp_cfg.octaves).range(1..=4))
                        .changed();
                });
                ui.add_space(6.0);
                ui.horizontal(|ui| {
                    arp_changed |= rotary_knob(
                        ui,
                        "BPM",
                        &mut self.arp_cfg.bpm,
                        40.0..=240.0,
                        120.0,
                        pal.accent,
                        "",
                    );
                    arp_changed |= rotary_knob(
                        ui,
                        "Gate",
                        &mut self.arp_cfg.gate,
                        0.15..=0.95,
                        0.72,
                        pal.green,
                        "",
                    );
                });
                if arp_changed {
                    if let Some(ref eng) = self.engine {
                        eng.set_arp(self.arp_cfg);
                    }
                }
            });
        });
    }

    fn ui_pads_and_xy(&mut self, ui: &mut egui::Ui) {
        let pal = StagePalette::from_ui(ui);
        let telem = self
            .engine
            .as_ref()
            .map(|e| e.telemetry.snapshot())
            .unwrap_or_default();
        let card = || {
            egui::Frame::none()
                .fill(pal.bg_card)
                .stroke(Stroke::new(1.0_f32, pal.border))
                .rounding(8.0)
                .inner_margin(12.0)
        };

        // Exact studio 2-Column Layout: Left = 11-Genre Chord Harmony Pads | Right = Live Chord Namer + Clip Looper + XY Pad
        ui.columns(2, |cols| {
            // LEFT COLUMN: 11 Genre Banks & Studio Voiced Chord Pads
            cols[0].vertical(|ui| {
                card().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("CHORD HARMONY PADS")
                                .size(13.0)
                                .strong()
                                .color(pal.accent),
                        );
                        let bank = &chord_banks::CHORD_GENRE_BANKS
                            [self.chord_genre_idx % chord_banks::CHORD_GENRE_BANKS.len()];
                        ui.label(
                            RichText::new(format!("— {}", bank.name))
                                .size(11.5)
                                .strong()
                                .color(pal.blue),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let latch_btn = egui::Button::new(
                                RichText::new(if self.chord_latch {
                                    "LATCH: ON"
                                } else {
                                    "LATCH: OFF"
                                })
                                .size(11.0)
                                .strong()
                                .color(if self.chord_latch {
                                    Color32::BLACK
                                } else {
                                    pal.text_primary
                                }),
                            )
                            .fill(if self.chord_latch {
                                pal.green
                            } else {
                                pal.bg_control
                            });
                            if ui.add_sized(Vec2::new(88.0, 24.0), latch_btn).clicked() {
                                self.chord_latch = !self.chord_latch;
                                if !self.chord_latch {
                                    if let Some((_, old_notes)) = self.active_chord_pad.take() {
                                        for n in old_notes {
                                            self.active_notes[n as usize] = false;
                                            if let Some(ref eng) = self.engine {
                                                eng.note_off(n);
                                            }
                                        }
                                    }
                                }
                            }
                        });
                    });

                    ui.add_space(6.0);
                    // All 11 studio Genre Bank Selector Pills
                    ui.horizontal_wrapped(|ui| {
                        for (gi, g) in chord_banks::CHORD_GENRE_BANKS.iter().enumerate() {
                            let active = self.chord_genre_idx == gi;
                            let gbtn = egui::Button::new(
                                RichText::new(g.name).size(10.0).strong().color(if active {
                                    pal.text_on_accent
                                } else {
                                    pal.text_primary
                                }),
                            )
                            .fill(if active {
                                pal.accent
                            } else {
                                pal.bg_well
                            });
                            if ui.add_sized(Vec2::new(0.0, 24.0), gbtn).clicked() {
                                self.chord_genre_idx = gi;
                            }
                        }
                    });

                    ui.add_space(8.0);
                    let bank = &chord_banks::CHORD_GENRE_BANKS
                        [self.chord_genre_idx % chord_banks::CHORD_GENRE_BANKS.len()];
                    let pad_cols = if bank.chords.len() > 12 { 4 } else { 3 };
                    let avail_w = ui.available_width().max(320.0);
                    let pad_w = ((avail_w - (pad_cols as f32 - 1.0) * 8.0 - 8.0) / pad_cols as f32)
                        .max(88.0);
                    let pad_h = if bank.chords.len() > 12 { 42.0 } else { 58.0 };

                    let mut any_held = false;
                    egui::ScrollArea::vertical()
                        .id_salt("chord_pads_bank_scroll")
                        .show(ui, |ui| {
                            egui::Grid::new("chord_pads_grid")
                                .num_columns(pad_cols)
                                .spacing([8.0, 8.0])
                                .show(ui, |ui| {
                                    for (idx, pad) in bank.chords.iter().enumerate() {
                                        let is_active =
                                            self.active_chord_pad.as_ref().map(|(i, _)| *i)
                                                == Some(idx);
                                        let lbl = format!("[{}]  {}", pad.key, pad.name);
                                        let btn = egui::Button::new(
                                            RichText::new(lbl).size(12.0).strong().color(
                                                if is_active {
                                                    pal.text_on_accent
                                                } else {
                                                    pal.text_primary
                                                },
                                            ),
                                        )
                                        .fill(if is_active {
                                            pal.accent
                                        } else {
                                            pal.bg_control
                                        })
                                        .stroke(
                                            Stroke::new(
                                                1.0_f32,
                                                if is_active { pal.accent } else { pal.border },
                                            ),
                                        );
                                        let resp = ui.add_sized(Vec2::new(pad_w, pad_h), btn);
                                        let trigger = if self.chord_latch {
                                            resp.clicked()
                                        } else {
                                            resp.is_pointer_button_down_on()
                                        };
                                        if resp.is_pointer_button_down_on() {
                                            any_held = true;
                                        }
                                        if trigger && (!is_active || self.chord_latch) {
                                            if self.chord_latch && is_active {
                                                if let Some((_, old_notes)) =
                                                    self.active_chord_pad.take()
                                                {
                                                    for n in old_notes {
                                                        self.active_notes[n as usize] = false;
                                                        if let Some(ref eng) = self.engine {
                                                            eng.note_off(n);
                                                        }
                                                    }
                                                }
                                            } else {
                                                if let Some((_, old_notes)) =
                                                    self.active_chord_pad.take()
                                                {
                                                    for n in old_notes {
                                                        self.active_notes[n as usize] = false;
                                                        if let Some(ref eng) = self.engine {
                                                            eng.note_off(n);
                                                        }
                                                    }
                                                }
                                                let notes: Vec<u8> = pad.notes.to_vec();
                                                for &n in &notes {
                                                    self.active_notes[n as usize] = true;
                                                    if let Some(ref eng) = self.engine {
                                                        eng.note_on(n, 102);
                                                    }
                                                }
                                                self.active_chord_pad = Some((idx, notes));
                                            }
                                        }
                                        if idx % pad_cols == pad_cols - 1 {
                                            ui.end_row();
                                        }
                                    }
                                });
                        });
                    if !self.chord_latch && !any_held {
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

            // RIGHT COLUMN: Live Chord Namer + Session Clip Looper + XY Expression Pad
            cols[1].vertical(|ui| {
                // 1. Live Chord Namer (exact studio looper.js chord-namer)
                card().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("▶ LIVE CHORD NAMER")
                                .size(11.5)
                                .strong()
                                .color(pal.blue),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let live_lbl = if self.last_detected_chord.is_empty() {
                                "Play any chord..."
                            } else {
                                self.last_detected_chord.as_str()
                            };
                            ui.label(
                                RichText::new(live_lbl)
                                    .monospace()
                                    .size(18.0)
                                    .strong()
                                    .color(pal.accent),
                            );
                        });
                    });
                    ui.add_space(4.0);
                    ui.horizontal_wrapped(|ui| {
                        ui.label(
                            RichText::new("LAST 5:")
                                .size(10.0)
                                .strong()
                                .color(pal.text_muted),
                        );
                        if self.chord_history.is_empty() {
                            ui.label(RichText::new("—").size(10.5).color(pal.text_muted));
                        } else {
                            for ch in &self.chord_history {
                                egui::Frame::none()
                                    .fill(pal.bg_well)
                                    .stroke(Stroke::new(1.0_f32, pal.border))
                                    .rounding(4.0)
                                    .inner_margin(egui::Margin::symmetric(6.0, 2.0))
                                    .show(ui, |ui| {
                                        ui.label(
                                            RichText::new(ch)
                                                .monospace()
                                                .size(11.0)
                                                .strong()
                                                .color(pal.text_primary),
                                        );
                                    });
                            }
                        }
                    });
                });

                ui.add_space(8.0);

                // 2. Session Clip Looper
                card().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("SESSION CLIP LOOPER")
                                .size(12.5)
                                .strong()
                                .color(pal.green),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let st_lbl = match telem.looper_state {
                                1 => "RECORDING",
                                2 => "PLAYING",
                                3 => "OVERDUB",
                                _ => "EMPTY / READY",
                            };
                            let st_col = match telem.looper_state {
                                1 | 3 => pal.red,
                                2 => pal.green,
                                _ => pal.text_muted,
                            };
                            ui.label(
                                RichText::new(st_lbl)
                                    .monospace()
                                    .size(11.0)
                                    .strong()
                                    .color(st_col),
                            );
                        });
                    });
                    ui.add_space(6.0);
                    ui.add(egui::ProgressBar::new(telem.looper_pos).show_percentage());
                    ui.add_space(6.0);
                    ui.horizontal_wrapped(|ui| {
                        let rec_lbl = match telem.looper_state {
                            1 => "▶ PLAY LOOP",
                            2 => "● OVERDUB",
                            3 => "▶ PLAY LOOP",
                            _ => "● REC LOOP",
                        };
                        let rbtn = egui::Button::new(
                            RichText::new(rec_lbl)
                                .size(11.5)
                                .strong()
                                .color(Color32::WHITE),
                        )
                        .fill(
                            if telem.looper_state == 1 || telem.looper_state == 3 {
                                pal.red
                            } else {
                                pal.green
                            },
                        );
                        if ui.add_sized(Vec2::new(108.0, 30.0), rbtn).clicked() {
                            if let Some(ref eng) = self.engine {
                                eng.looper_rec_play();
                            }
                        }
                        if ui
                            .add_sized(Vec2::new(72.0, 30.0), egui::Button::new("■ STOP"))
                            .clicked()
                        {
                            if let Some(ref eng) = self.engine {
                                eng.looper_stop();
                            }
                        }
                        if ui
                            .add_sized(Vec2::new(72.0, 30.0), egui::Button::new("✕ CLEAR"))
                            .clicked()
                        {
                            if let Some(ref eng) = self.engine {
                                eng.looper_clear();
                            }
                        }
                        ui.label(RichText::new("VOL").size(10.5).color(pal.text_muted));
                        if ui
                            .add(
                                egui::Slider::new(&mut self.looper_vol, 0.0..=1.2)
                                    .show_value(false),
                            )
                            .changed()
                        {
                            if let Some(ref eng) = self.engine {
                                eng.looper_volume(self.looper_vol);
                            }
                        }
                    });
                });

                ui.add_space(8.0);

                // 3. XY Expression Pad
                card().show(ui, |ui| {
                    ui.label(
                        RichText::new("XY MODULATION PAD (X: FILTER | Y: REVERB)")
                            .size(11.5)
                            .strong()
                            .color(pal.text_primary),
                    );
                    ui.add_space(6.0);
                    let w = ui.available_width().max(220.0);
                    let (rect, resp) =
                        ui.allocate_exact_size(Vec2::new(w, 128.0), egui::Sense::click_and_drag());
                    let painter = ui.painter_at(rect);
                    painter.rect_filled(rect, 6.0, pal.bg_well);
                    painter.rect_stroke(rect, 6.0, Stroke::new(1.0_f32, pal.border));
                    if resp.dragged() || resp.clicked() {
                        if let Some(pos) = resp.interact_pointer_pos() {
                            self.xy_pos[0] = ((pos.x - rect.left()) / rect.width()).clamp(0.0, 1.0);
                            self.xy_pos[1] =
                                1.0 - ((pos.y - rect.top()) / rect.height()).clamp(0.0, 1.0);
                            if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                                patch.fx.reverb_mix = self.xy_pos[1] * 0.85;
                                for l in &mut patch.layers {
                                    l.cutoff_hz = 400.0 + self.xy_pos[0] * 17600.0;
                                }
                                self.pending_sync = true;
                            }
                        }
                    }
                    let px = rect.left() + self.xy_pos[0] * rect.width();
                    let py = rect.bottom() - self.xy_pos[1] * rect.height();
                    painter.line_segment(
                        [egui::pos2(rect.left(), py), egui::pos2(rect.right(), py)],
                        Stroke::new(1.0_f32, pal.border),
                    );
                    painter.line_segment(
                        [egui::pos2(px, rect.top()), egui::pos2(px, rect.bottom())],
                        Stroke::new(1.0_f32, pal.border),
                    );
                    painter.circle_filled(egui::pos2(px, py), 9.0, pal.accent);
                });
            });
        });
    }

    fn ui_fx_rack(&mut self, ui: &mut egui::Ui) {
        let pal = StagePalette::from_ui(ui);
        ui.horizontal_wrapped(|ui| {
            ui.label(
                RichText::new("STUDIO MASTER & INSERT FX RACK")
                    .size(13.5)
                    .strong()
                    .color(pal.accent),
            );
            ui.separator();
            ui.label(
                RichText::new("PRESETS:")
                    .size(10.5)
                    .strong()
                    .color(pal.text_muted),
            );
            let mut apply_preset: Option<&str> = None;
            for (lbl, key) in [
                ("Clean Grand", "clean_grand"),
                ("Worship Shimmer", "worship_shimmer"),
                ("Juno Pad", "juno_synth_pad"),
                ("B3 Rotary", "rotary_fast"),
                ("Suitcase EP", "autopan_wide"),
                ("Lo-Fi Vinyl", "lofi_vinyl_tape"),
                ("Talkbox", "talkbox_vocal"),
                ("Rock Shred", "rock_lead"),
                ("Dub Echo", "dub_space_echo"),
            ] {
                let btn = egui::Button::new(
                    RichText::new(lbl)
                        .size(10.0)
                        .strong()
                        .color(pal.text_primary),
                )
                .fill(pal.bg_control);
                if ui.add_sized(Vec2::new(0.0, 22.0), btn).clicked() {
                    apply_preset = Some(key);
                }
            }
            if let Some(key) = apply_preset {
                if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                    patch.fx = FxConfig::default();
                    if key != "clean_grand" {
                        triton_db::apply_fx_preset_name(&mut patch.fx, key);
                    }
                    if let Some(ref eng) = self.engine {
                        eng.set_fx(patch.fx);
                    }
                }
            }
        });
        ui.separator();
        if let Some(mut fx) = self.setlist.get(self.active_patch).map(|p| p.fx) {
            let mut changed = false;
            let mut midi_save_needed = false;
            let rack_frame = || {
                egui::Frame::none()
                    .fill(pal.bg_card)
                    .stroke(Stroke::new(1.0_f32, pal.border))
                    .rounding(8.0)
                    .inner_margin(12.0)
            };

            egui::ScrollArea::vertical().show(ui, |ui| {
                // Ableton-style Device Boxes — each with its own ON/OFF power button (studio fx-rack-ui.js)
                let device_header = |ui: &mut egui::Ui,
                                     title: &str,
                                     is_on: bool,
                                     accent: Color32|
                 -> bool {
                    let mut toggled = false;
                    ui.horizontal(|ui| {
                        let pbtn = egui::Button::new(
                            RichText::new(if is_on { "ON" } else { "OFF" })
                                .size(9.5)
                                .strong()
                                .color(if is_on {
                                    Color32::BLACK
                                } else {
                                    pal.text_muted
                                }),
                        )
                        .fill(if is_on { pal.green } else { pal.bg_well });
                        if ui.add_sized(Vec2::new(34.0, 20.0), pbtn).clicked() {
                            toggled = true;
                        }
                        ui.label(RichText::new(title).size(11.0).strong().color(if is_on {
                            accent
                        } else {
                            pal.text_muted
                        }));
                    });
                    toggled
                };

                ui.horizontal_wrapped(|ui| {
                    // 1. 3-Band Master EQ
                    rack_frame().show(ui, |ui| {
                        ui.set_width(250.0);
                        ui.vertical(|ui| {
                            let eq_on = fx.eq_low_db.abs() > 0.05
                                || fx.eq_mid_db.abs() > 0.05
                                || fx.eq_high_db.abs() > 0.05;
                            if device_header(ui, "3-BAND MASTER EQ", eq_on, pal.green) {
                                if eq_on {
                                    fx.eq_low_db = 0.0;
                                    fx.eq_mid_db = 0.0;
                                    fx.eq_high_db = 0.0;
                                } else {
                                    fx.eq_low_db = 1.5;
                                    fx.eq_mid_db = 0.0;
                                    fx.eq_high_db = 2.0;
                                }
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "Low",
                                    &mut fx.eq_low_db,
                                    -12.0..=12.0,
                                    0.0,
                                    pal.green,
                                    "dB",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Mid",
                                    &mut fx.eq_mid_db,
                                    -12.0..=12.0,
                                    0.0,
                                    pal.green,
                                    "dB",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "High",
                                    &mut fx.eq_high_db,
                                    -12.0..=12.0,
                                    0.0,
                                    pal.green,
                                    "dB",
                                );
                            });
                        });
                    });

                    // 2. Studio Master Compressor
                    rack_frame().show(ui, |ui| {
                        ui.set_width(185.0);
                        ui.vertical(|ui| {
                            let on = fx.comp_amount > 0.01;
                            if device_header(ui, "MASTER COMP", on, pal.green) {
                                fx.comp_amount = if on { 0.0 } else { 0.35 };
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "Glue",
                                    &mut fx.comp_amount,
                                    0.0..=1.0,
                                    0.0,
                                    pal.green,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Width",
                                    &mut fx.stereo_width,
                                    0.0..=2.0,
                                    1.0,
                                    pal.blue,
                                    "",
                                );
                            });
                        });
                    });

                    // 3. Rhodes Stereo Auto-Pan & Tremolo
                    rack_frame().show(ui, |ui| {
                        ui.set_width(250.0);
                        ui.vertical(|ui| {
                            let on = fx.autopan_depth > 0.01 || fx.tremolo_depth > 0.01;
                            if device_header(ui, "RHODES AUTO-PAN / TREM", on, pal.accent) {
                                if on {
                                    fx.autopan_depth = 0.0;
                                    fx.tremolo_depth = 0.0;
                                } else {
                                    fx.autopan_depth = 0.38;
                                }
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "AutoPan",
                                    &mut fx.autopan_depth,
                                    0.0..=1.0,
                                    0.0,
                                    pal.blue,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Tremolo",
                                    &mut fx.tremolo_depth,
                                    0.0..=1.0,
                                    0.0,
                                    pal.accent,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Rate",
                                    &mut fx.tremolo_hz,
                                    0.5..=14.0,
                                    4.5,
                                    pal.accent,
                                    "Hz",
                                );
                            });
                        });
                    });

                    // 4. Korg Ensemble Chorus & 6-Stage Phaser
                    rack_frame().show(ui, |ui| {
                        ui.set_width(195.0);
                        ui.vertical(|ui| {
                            let on = fx.chorus_mix > 0.01 || fx.phaser_mix > 0.01;
                            if device_header(ui, "CHORUS & PHASER", on, pal.blue) {
                                if on {
                                    fx.chorus_mix = 0.0;
                                    fx.phaser_mix = 0.0;
                                } else {
                                    fx.chorus_mix = 0.35;
                                }
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "Chorus",
                                    &mut fx.chorus_mix,
                                    0.0..=1.0,
                                    0.0,
                                    pal.blue,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Phaser",
                                    &mut fx.phaser_mix,
                                    0.0..=1.0,
                                    0.0,
                                    pal.blue,
                                    "",
                                );
                            });
                        });
                    });

                    // 5. Leslie 122 Rotary Speaker (with SLOW / FAST toggle!)
                    rack_frame().show(ui, |ui| {
                        ui.set_width(205.0);
                        ui.vertical(|ui| {
                            let on = fx.rotary_speed > 0.01;
                            if device_header(ui, "LESLIE ROTARY", on, pal.accent) {
                                fx.rotary_speed = if on { 0.0 } else { 0.65 };
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "Speed",
                                    &mut fx.rotary_speed,
                                    0.0..=1.0,
                                    0.0,
                                    pal.accent,
                                    "",
                                );
                                ui.vertical(|ui| {
                                    ui.add_space(8.0);
                                    let is_fast = fx.rotary_speed >= 0.50;
                                    let sbtn = egui::Button::new(
                                        RichText::new(if !on {
                                            "BRAKE"
                                        } else if is_fast {
                                            "FAST"
                                        } else {
                                            "SLOW"
                                        })
                                        .size(10.5)
                                        .strong()
                                        .color(
                                            if is_fast {
                                                Color32::BLACK
                                            } else {
                                                pal.text_primary
                                            },
                                        ),
                                    )
                                    .fill(if is_fast { pal.accent } else { pal.bg_control });
                                    if ui.add_sized(Vec2::new(68.0, 28.0), sbtn).clicked() {
                                        fx.rotary_speed = if is_fast { 0.25 } else { 0.78 };
                                        changed = true;
                                    }
                                });
                            });
                        });
                    });

                    // 6. Tube Warmth / Tape Sat / Lo-Fi Vinyl / Talkbox
                    rack_frame().show(ui, |ui| {
                        ui.set_width(320.0);
                        ui.vertical(|ui| {
                            let on = fx.drive_amount > 0.01
                                || fx.tape_sat > 0.01
                                || fx.lofi_amount > 0.01
                                || fx.formant_mix > 0.01;
                            if device_header(ui, "TUBE / TAPE / LO-FI / TALKBOX", on, pal.red) {
                                if on {
                                    fx.drive_amount = 0.0;
                                    fx.tape_sat = 0.0;
                                    fx.lofi_amount = 0.0;
                                    fx.formant_mix = 0.0;
                                } else {
                                    fx.tape_sat = 0.28;
                                }
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "Drive",
                                    &mut fx.drive_amount,
                                    0.0..=1.0,
                                    0.0,
                                    pal.red,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Tape",
                                    &mut fx.tape_sat,
                                    0.0..=1.0,
                                    0.0,
                                    pal.accent,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Lo-Fi",
                                    &mut fx.lofi_amount,
                                    0.0..=1.0,
                                    0.0,
                                    pal.purple,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Talkbox",
                                    &mut fx.formant_mix,
                                    0.0..=1.0,
                                    0.0,
                                    pal.red,
                                    "",
                                );
                            });
                        });
                    });

                    // 7. Ping-Pong Tape Delay
                    rack_frame().show(ui, |ui| {
                        ui.set_width(250.0);
                        ui.vertical(|ui| {
                            let on = fx.delay_mix > 0.01;
                            if device_header(ui, "PING-PONG TAPE DELAY", on, pal.accent) {
                                fx.delay_mix = if on { 0.0 } else { 0.24 };
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "Mix",
                                    &mut fx.delay_mix,
                                    0.0..=1.0,
                                    0.0,
                                    pal.accent,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Time",
                                    &mut fx.delay_ms,
                                    40.0..=1000.0,
                                    340.0,
                                    pal.accent,
                                    "ms",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Fdbk",
                                    &mut fx.delay_feedback,
                                    0.0..=0.85,
                                    0.32,
                                    pal.accent,
                                    "",
                                );
                            });
                        });
                    });

                    // 8. Studio Convolution Hall & Octave Shimmer
                    rack_frame().show(ui, |ui| {
                        ui.set_width(320.0);
                        ui.vertical(|ui| {
                            let on = fx.reverb_mix > 0.01;
                            if device_header(ui, "STUDIO HALL & SHIMMER", on, pal.purple) {
                                fx.reverb_mix = if on { 0.0 } else { 0.22 };
                                changed = true;
                            }
                            ui.add_space(4.0);
                            ui.horizontal(|ui| {
                                changed |= rotary_knob(
                                    ui,
                                    "Reverb",
                                    &mut fx.reverb_mix,
                                    0.0..=1.0,
                                    0.16,
                                    pal.purple,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Decay",
                                    &mut fx.reverb_decay,
                                    0.2..=0.95,
                                    0.78,
                                    pal.purple,
                                    "",
                                );
                                changed |= rotary_knob(
                                    ui,
                                    "Shimmer",
                                    &mut fx.shimmer_mix,
                                    0.0..=1.0,
                                    0.0,
                                    pal.blue,
                                    "",
                                );
                                let mut master_norm = master_norm_from_gain(fx.master_gain);
                                let master_changed = rotary_knob(
                                    ui,
                                    "Master",
                                    &mut master_norm,
                                    0.0..=1.0,
                                    DEFAULT_MASTER_VOLUME_NORM,
                                    pal.green,
                                    "",
                                );
                                if master_changed {
                                    fx.master_gain = master_gain_from_norm(master_norm);
                                }
                                changed |= master_changed;
                            });
                        });
                    });
                });

                ui.add_space(10.0);

                // Hardware MIDI Learn Matrix (persisted in settings.json)
                rack_frame().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("MIDI LEARN — HARDWARE CC MAPPINGS")
                                .size(12.0)
                                .strong()
                                .color(pal.accent),
                        );
                        if let Some(waiting) = self.midi_learn_waiting {
                            ui.label(
                                RichText::new(format!(
                                    "● WAITING FOR MIDI CC -> {} (move any knob/pad)",
                                    waiting.label()
                                ))
                                .size(11.0)
                                .strong()
                                .color(pal.green),
                            );
                            if ui.button("Cancel").clicked() {
                                self.midi_learn_waiting = None;
                            }
                        } else {
                            ui.label(
                                RichText::new(
                                    "Click LEARN then move any hardware MIDI knob or button",
                                )
                                .size(10.5)
                                .color(pal.text_muted),
                            );
                        }
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if !self.midi_mappings.is_empty() && ui.button("Clear All").clicked() {
                                self.midi_mappings.clear();
                                self.midi_learn_waiting = None;
                                midi_save_needed = true;
                            }
                        });
                    });
                    ui.add_space(6.0);
                    egui::Grid::new("midi_learn_grid")
                        .num_columns(3)
                        .spacing([12.0, 5.0])
                        .show(ui, |ui| {
                            for (i, &target) in MidiLearnTarget::ALL.iter().enumerate() {
                                let bound_cc = self
                                    .midi_mappings
                                    .iter()
                                    .find(|(_, &v)| v == target)
                                    .map(|(&cc, _)| cc);
                                let is_wait = self.midi_learn_waiting == Some(target);
                                ui.horizontal(|ui| {
                                    ui.set_min_width(250.0);
                                    ui.label(
                                        RichText::new(target.label())
                                            .size(11.0)
                                            .color(pal.text_primary),
                                    );
                                    ui.with_layout(
                                        egui::Layout::right_to_left(egui::Align::Center),
                                        |ui| {
                                            if let Some(cc) = bound_cc {
                                                if ui.small_button("✕").clicked() {
                                                    self.midi_mappings.remove(&cc);
                                                    midi_save_needed = true;
                                                }
                                            }
                                            let lbl = if is_wait {
                                                "MOVE CC...".to_string()
                                            } else if let Some(cc) = bound_cc {
                                                format!("CC {cc}")
                                            } else {
                                                "LEARN".to_string()
                                            };
                                            let btn = egui::Button::new(
                                                RichText::new(lbl).size(10.0).strong().color(
                                                    if is_wait {
                                                        Color32::BLACK
                                                    } else if bound_cc.is_some() {
                                                        pal.text_on_accent
                                                    } else {
                                                        pal.text_primary
                                                    },
                                                ),
                                            )
                                            .fill(if is_wait {
                                                pal.green
                                            } else if bound_cc.is_some() {
                                                pal.blue
                                            } else {
                                                pal.bg_control
                                            });
                                            if ui.add_sized(Vec2::new(72.0, 22.0), btn).clicked() {
                                                self.midi_learn_waiting =
                                                    if is_wait { None } else { Some(target) };
                                            }
                                        },
                                    );
                                });
                                if i % 3 == 2 {
                                    ui.end_row();
                                }
                            }
                        });
                });
            });

            if changed {
                if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                    patch.fx = fx;
                }
                if let Some(ref eng) = self.engine {
                    eng.set_fx(fx);
                }
            }
            if midi_save_needed {
                self.save_settings();
            }
        }
    }

    fn ui_main_touchview(&mut self, ui: &mut egui::Ui) {
        let pal = StagePalette::from_ui(ui);

        // 1. Korg Triton Hardware Top Header (Brand + Realtime Controls 1-4 + Blue OLED Display + Workstation Badge)
        let header_frame = egui::Frame::none()
            .fill(if pal.dark {
                Color32::from_rgb(22, 27, 38)
            } else {
                pal.bg_card
            })
            .stroke(Stroke::new(
                1.0_f32,
                Color32::from_rgba_unmultiplied(255, 255, 255, 24),
            ))
            .rounding(8.0)
            .inner_margin(egui::Margin::symmetric(12.0, 6.0));

        let avail_hdr_w = ui.available_width().max(600.0);
        header_frame.show(ui, |ui| {
            ui.horizontal(|ui| {
                // Left: Hardware Logo + Realtime Controls 1-4
                ui.vertical(|ui| {
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new("SOUNDGIG")
                            .size(17.0)
                            .strong()
                            .color(pal.text_primary),
                    );
                    ui.label(
                        RichText::new("TRITON DSP")
                            .size(9.0)
                            .strong()
                            .color(pal.accent),
                    );
                });
                ui.add_space(8.0);
                ui.vertical(|ui| {
                    ui.label(
                        RichText::new("REALTIME CONTROLS")
                            .size(8.5)
                            .strong()
                            .color(pal.text_muted),
                    );
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 4.0;
                        if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                            let mut fx_changed = false;
                            let mut layer_changed = false;
                            if let Some(layer) = patch.layers.get_mut(self.selected_layer) {
                                layer_changed |= compact_knob(
                                    ui,
                                    "1",
                                    "CUTOFF",
                                    &mut layer.cutoff_hz,
                                    120.0..=19500.0,
                                    19000.0,
                                    pal.accent,
                                    "Hz",
                                );
                                layer_changed |= compact_knob(
                                    ui,
                                    "2",
                                    "ATTACK",
                                    &mut layer.attack_s,
                                    0.001..=1.5,
                                    0.003,
                                    pal.blue,
                                    "s",
                                );
                                layer_changed |= compact_knob(
                                    ui,
                                    "3",
                                    "RELEASE",
                                    &mut layer.release_s,
                                    0.02..=4.0,
                                    0.45,
                                    pal.green,
                                    "s",
                                );
                            }
                            fx_changed |= compact_knob(
                                ui,
                                "4",
                                "FX MIX",
                                &mut patch.fx.reverb_mix,
                                0.0..=1.0,
                                0.22,
                                pal.purple,
                                "",
                            );
                            if fx_changed {
                                if let Some(ref eng) = self.engine {
                                    eng.set_fx(patch.fx);
                                }
                            }
                            if layer_changed {
                                self.pending_sync = true;
                            }
                        }
                    });
                });
                ui.add_space(6.0);

                // Center: Authentic Triton Blue OLED LCD Display
                let lcd_w = (avail_hdr_w - 490.0).max(220.0);
                let oled_frame = egui::Frame::none()
                    .fill(if pal.dark {
                        Color32::from_rgb(4, 24, 41)
                    } else {
                        Color32::from_rgb(220, 236, 248)
                    })
                    .stroke(Stroke::new(1.2_f32, Color32::from_rgb(0, 210, 255)))
                    .rounding(6.0)
                    .inner_margin(egui::Margin::symmetric(12.0, 6.0));
                oled_frame.show(ui, |ui| {
                    ui.set_min_width(lcd_w);
                    ui.set_max_width(lcd_w);
                    let patch_name = self
                        .setlist
                        .get(self.active_patch)
                        .map(|p| p.name.as_str())
                        .unwrap_or("—");
                    let n_layers = self
                        .setlist
                        .get(self.active_patch)
                        .map(|p| p.layers.len())
                        .unwrap_or(0);
                    let mode_tag = if self.active_triton_bank == "COMBI" {
                        "COMBI"
                    } else {
                        "PROG"
                    };
                    ui.horizontal(|ui| {
                        egui::Frame::none()
                            .fill(Color32::from_rgb(56, 189, 248))
                            .rounding(2.0)
                            .inner_margin(egui::Margin::symmetric(5.0, 1.0))
                            .show(ui, |ui| {
                                ui.label(
                                    RichText::new(mode_tag)
                                        .size(9.5)
                                        .strong()
                                        .color(Color32::BLACK),
                                );
                            });
                        ui.label(
                            RichText::new(if self.arp_cfg.enabled {
                                "● ARP SYNC"
                            } else {
                                "● READY"
                            })
                            .size(10.0)
                            .strong()
                            .color(pal.green),
                        );
                        ui.label(
                            RichText::new(format!(
                                "BANK: {}",
                                self.active_triton_bank.replace('_', " ")
                            ))
                            .size(10.0)
                            .strong()
                            .color(Color32::from_rgb(125, 211, 252)),
                        );
                        if self.pending_sync {
                            ui.label(
                                RichText::new("⏳ LOADING...")
                                    .size(10.0)
                                    .strong()
                                    .color(pal.accent),
                            );
                        }
                    });
                    ui.label(
                        RichText::new(patch_name)
                            .monospace()
                            .size(18.5)
                            .strong()
                            .color(if pal.dark {
                                Color32::WHITE
                            } else {
                                Color32::from_rgb(10, 30, 55)
                            }),
                    );
                    let (layer_summary, fx_badges) = self
                        .setlist
                        .get(self.active_patch)
                        .map(|p| {
                            let ls = p
                                .layers
                                .iter()
                                .filter(|l| l.enabled && !l.mute)
                                .map(|l| match &l.source {
                                    UiLayerSource::Bank { id, .. } => bank_cache::prettify_id(id),
                                    UiLayerSource::Va(_) => format!("{} (VA)", l.name),
                                })
                                .collect::<Vec<_>>()
                                .join(" + ");
                            let mut tags = Vec::new();
                            if p.fx.shimmer_mix > 0.05 {
                                tags.push("SHIMMER");
                            }
                            if p.fx.rotary_speed > 0.05 {
                                tags.push("ROTARY");
                            }
                            if p.fx.formant_mix > 0.05 {
                                tags.push("TALKBOX");
                            }
                            if p.fx.lofi_amount > 0.05 {
                                tags.push("LO-FI");
                            }
                            if p.fx.drive_amount > 0.05 {
                                tags.push("DRIVE");
                            }
                            if p.fx.tape_sat > 0.05 {
                                tags.push("TAPE");
                            }
                            if p.fx.phaser_mix > 0.05 {
                                tags.push("PHASER");
                            }
                            if p.fx.chorus_mix > 0.05 {
                                tags.push("CHORUS");
                            }
                            if p.fx.autopan_depth > 0.05 {
                                tags.push("AUTOPAN");
                            }
                            if p.fx.tremolo_depth > 0.05 {
                                tags.push("TREM");
                            }
                            if p.fx.delay_mix > 0.05 {
                                tags.push("DELAY");
                            }
                            if p.fx.reverb_mix > 0.05 {
                                tags.push("HALL");
                            }
                            (ls, tags.join(" · "))
                        })
                        .unwrap_or_default();
                    let sub_line = if fx_badges.is_empty() {
                        format!("{n_layers}L: {layer_summary}")
                    } else {
                        format!("{n_layers}L: {layer_summary}  |  FX: {fx_badges}")
                    };
                    ui.add(
                        egui::Label::new(
                            RichText::new(sub_line)
                                .monospace()
                                .size(9.5)
                                .color(Color32::from_rgb(125, 211, 252)),
                        )
                        .truncate(),
                    );
                });

                // Right: Workstation Model Tag
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.vertical(|ui| {
                        ui.label(
                            RichText::new("MUSIC WORKSTATION")
                                .size(8.5)
                                .strong()
                                .color(pal.text_muted),
                        );
                        ui.label(
                            RichText::new("ELITE")
                                .size(21.0)
                                .strong()
                                .color(pal.text_primary),
                        );
                    });
                });
            });
        });

        ui.add_space(5.0);

        // 2. TouchView Sub-Tab Bar (Left: BROWSE / EASY EDIT / IFX / ARP  |  Right: Search Box)
        let subtab_frame = egui::Frame::none()
            .fill(if pal.dark {
                Color32::from_rgb(29, 34, 46)
            } else {
                pal.bg_card
            })
            .stroke(Stroke::new(1.0_f32, pal.border))
            .rounding(5.0)
            .inner_margin(egui::Margin::symmetric(8.0, 4.0));
        subtab_frame.show(ui, |ui| {
            ui.horizontal(|ui| {
                for (st, lbl) in [
                    (TritonSubTab::Browse, "BROWSE"),
                    (TritonSubTab::EasyEdit, "EASY EDIT"),
                    (TritonSubTab::IfxMfx, "IFX / MFX"),
                    (TritonSubTab::Arp, "ARP & SCALE"),
                ] {
                    let active = self.triton_subtab == st;
                    let btn = egui::Button::new(RichText::new(lbl).size(11.0).strong().color(
                        if active {
                            Color32::WHITE
                        } else {
                            pal.text_primary
                        },
                    ))
                    .fill(if active {
                        Color32::from_rgb(2, 132, 199)
                    } else {
                        pal.bg_control
                    })
                    .stroke(Stroke::new(
                        1.0_f32,
                        if active {
                            Color32::from_rgb(56, 189, 248)
                        } else {
                            pal.border
                        },
                    ));
                    if ui.add_sized(Vec2::new(0.0, 24.0), btn).clicked() {
                        self.triton_subtab = st;
                    }
                }

                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if !self.bank_search.is_empty() && ui.button("✕").clicked() {
                        self.bank_search.clear();
                    }
                    ui.add(
                        egui::TextEdit::singleline(&mut self.bank_search)
                            .desired_width(210.0)
                            .hint_text("Search 350+ patches, combis..."),
                    );
                });
            });
        });
        ui.add_space(5.0);

        if self.triton_subtab == TritonSubTab::IfxMfx {
            self.ui_fx_rack(ui);
            return;
        }
        if self.triton_subtab == TritonSubTab::Arp {
            self.ui_drone_and_scale(ui);
            return;
        }
        if self.triton_subtab == TritonSubTab::EasyEdit {
            let mut changed = false;
            let card = egui::Frame::none()
                .fill(pal.bg_card)
                .stroke(Stroke::new(1.0_f32, pal.border))
                .rounding(8.0)
                .inner_margin(14.0);
            card.show(ui, |ui| {
                ui.label(
                    RichText::new("TRITON EASY EDIT — ACTIVE LAYER CONSOLE")
                        .size(13.0)
                        .strong()
                        .color(pal.accent),
                );
                ui.add_space(8.0);
                if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                    if let Some(layer) = patch.layers.get_mut(self.selected_layer) {
                        ui.horizontal_wrapped(|ui| {
                            changed |= rotary_knob(
                                ui,
                                "Cutoff",
                                &mut layer.cutoff_hz,
                                120.0..=19500.0,
                                19000.0,
                                pal.blue,
                                "Hz",
                            );
                            changed |= rotary_knob(
                                ui,
                                "Attack",
                                &mut layer.attack_s,
                                0.001..=2.0,
                                0.004,
                                pal.green,
                                "s",
                            );
                            changed |= rotary_knob(
                                ui,
                                "Release",
                                &mut layer.release_s,
                                0.02..=4.0,
                                0.45,
                                pal.green,
                                "s",
                            );
                            changed |= rotary_knob(
                                ui,
                                "Volume",
                                &mut layer.volume,
                                0.0..=1.4,
                                0.85,
                                pal.accent,
                                "",
                            );
                            changed |= rotary_knob(
                                ui,
                                "Pan",
                                &mut layer.pan,
                                -1.0..=1.0,
                                0.0,
                                pal.blue,
                                "",
                            );
                        });
                    }
                }
            });
            if changed {
                self.pending_sync = true;
            }
            return;
        }

        // 3. Hardware Bank Card Grid (8 equal columns matching studio triton-banks-row)
        let raw_sub = format!("{} Raw Banks", self.banks.entries.len());
        let bank_cards: [(&str, &str, &str, &str, Color32); 8] = [
            (
                "USER_A",
                "UA",
                "USER BANK A",
                "Triton Main (43)",
                pal.accent,
            ),
            ("KORG_M1", "M1", "KORG M1 / X5D", "AI2 ROM (107)", pal.blue),
            (
                "Y_EOS",
                "EO",
                "YAMAHA EOS",
                "Vintage Synth (62)",
                Color32::from_rgb(234, 179, 8),
            ),
            (
                "EDM_CLUB",
                "ED",
                "EDM CLUB",
                "Festival / Saw (75)",
                Color32::from_rgb(255, 95, 31),
            ),
            ("COMBI", "CB", "COMBI", "4-Timbre Stacks (64)", pal.purple),
            (
                "PERCUSSION",
                "DR",
                "PERCUSSION",
                "Drums / Kits (12)",
                pal.green,
            ),
            (
                "CINEMATIC_FX",
                "FX",
                "CINEMATIC FX",
                "Vox & SFX (26)",
                Color32::from_rgb(236, 72, 153),
            ),
            (
                "RAW_SGIG",
                "SG",
                "ALL .SGIG",
                raw_sub.as_str(),
                Color32::from_rgb(96, 165, 250),
            ),
        ];
        ui.columns(8, |cols| {
            for (ci, &(bid, tag, title, desc, icon_c)) in bank_cards.iter().enumerate() {
                let cw = cols[ci].available_width().max(80.0);
                if triton_bank_card(
                    &mut cols[ci],
                    cw,
                    tag,
                    title,
                    desc,
                    icon_c,
                    self.active_triton_bank == bid,
                    &pal,
                )
                .clicked()
                {
                    self.active_triton_bank = bid.to_string();
                }
            }
        });

        ui.add_space(4.0);
        ui.horizontal_wrapped(|ui| {
            ui.label(
                RichText::new("FILTER:")
                    .size(10.0)
                    .strong()
                    .color(pal.text_muted),
            );
            for (key, lbl) in [
                ("", "ALL"),
                ("piano", "PIANO"),
                ("electric", "E.PIANO"),
                ("organ", "ORGAN"),
                ("string", "STRINGS"),
                ("brass", "BRASS"),
                ("synth", "SYNTH / LEAD"),
                ("bass", "BASS"),
                ("pad", "PAD / BELL"),
                ("drum", "DRUM / FX"),
            ] {
                let active = self.active_cat_filter == key;
                let btn =
                    egui::Button::new(RichText::new(lbl).size(10.0).strong().color(if active {
                        pal.text_on_accent
                    } else {
                        pal.text_muted
                    }))
                    .fill(if active { pal.blue } else { pal.bg_well });
                if ui.add_sized(Vec2::new(0.0, 20.0), btn).clicked() {
                    self.active_cat_filter = key.to_string();
                }
            }
            ui.separator();
            let fav_lbl = format!("★ FAV ({})", self.favorites.len());
            let fav_btn = egui::Button::new(RichText::new(fav_lbl).size(10.0).strong().color(
                if self.favorites_only {
                    Color32::BLACK
                } else {
                    Color32::from_rgb(250, 204, 21)
                },
            ))
            .fill(if self.favorites_only {
                Color32::from_rgb(250, 204, 21)
            } else {
                pal.bg_well
            });
            if ui.add_sized(Vec2::new(0.0, 20.0), fav_btn).clicked() {
                self.favorites_only = !self.favorites_only;
            }
        });

        ui.add_space(4.0);

        // 4. TouchView 4-Column Single-Row Program Grid
        let q = self.bank_search.to_lowercase();
        let cat_f = self.active_cat_filter.clone();
        let cat_matches = |text: &str| -> bool {
            if cat_f.is_empty() {
                return true;
            }
            let t = text.to_lowercase();
            match cat_f.as_str() {
                "electric" => {
                    t.contains("electric")
                        || t.contains("ep")
                        || t.contains("rhodes")
                        || t.contains("roads")
                        || t.contains("clav")
                }
                "piano" => {
                    (t.contains("piano") || t.contains("grand") || t.contains("upright"))
                        && !t.contains("electric")
                }
                "pad" => {
                    t.contains("pad")
                        || t.contains("bell")
                        || t.contains("choir")
                        || t.contains("vox")
                        || t.contains("dream")
                }
                "drum" => {
                    t.contains("drum")
                        || t.contains("kit")
                        || t.contains("perc")
                        || t.contains("fx")
                        || t.contains("hit")
                }
                "synth" => {
                    t.contains("synth")
                        || t.contains("lead")
                        || t.contains("edm")
                        || t.contains("arp")
                        || t.contains("pluck")
                }
                other => t.contains(other),
            }
        };
        let avail_w = ui.available_width().max(400.0);
        let cols = 4usize;
        let cell_w = ((avail_w - (cols as f32 - 1.0) * 6.0 - 12.0) / cols as f32).max(160.0);
        let bank_code = self.active_triton_bank.replace('_', " ");

        let mut selected_combi: Option<triton_db::CombiPresetRaw> = None;
        let mut selected_prog: Option<triton_db::TritonProgramRaw> = None;
        let mut selected_raw_bank: Option<(String, String)> = None;
        let mut toggle_fav_id: Option<String> = None;

        egui::Frame::none()
            .fill(if pal.dark {
                Color32::from_rgb(12, 15, 21)
            } else {
                pal.bg_panel
            })
            .stroke(Stroke::new(1.0_f32, pal.border))
            .rounding(6.0)
            .inner_margin(6.0)
            .show(ui, |ui| {
                egui::ScrollArea::vertical()
                    .id_salt("touchview_program_grid")
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        egui::Grid::new("touchview_4col_grid")
                            .num_columns(cols)
                            .spacing([6.0, 5.0])
                            .show(ui, |ui| {
                                if self.active_triton_bank == "COMBI" {
                                    let filtered: Vec<_> = self
                                        .triton
                                        .combis
                                        .iter()
                                        .filter(|c| {
                                            (!self.favorites_only || self.favorites.contains(&c.id))
                                                && (q.is_empty()
                                                    || c.name.to_lowercase().contains(&q)
                                                    || c.category.to_lowercase().contains(&q))
                                                && (cat_matches(&c.category)
                                                    || cat_matches(&c.name))
                                        })
                                        .collect();
                                    for (idx, c) in filtered.iter().enumerate() {
                                        let is_sel = self.active_prog_id == c.id;
                                        let is_fav = self.favorites.contains(&c.id);
                                        let num = format!("{:03}", idx + 1);
                                        let resp = program_cell(
                                            ui,
                                            cell_w,
                                            "COMBI",
                                            &num,
                                            &c.name,
                                            &c.category,
                                            is_sel,
                                            is_fav,
                                            &pal,
                                        );
                                        if resp.secondary_clicked() {
                                            toggle_fav_id = Some(c.id.clone());
                                        } else if resp.clicked() {
                                            selected_combi = Some((*c).clone());
                                        }
                                        if idx % cols == cols - 1 {
                                            ui.end_row();
                                        }
                                    }
                                } else if self.active_triton_bank == "RAW_SGIG" {
                                    let (loaded_set, loading_set) = self.banks.status_snapshot();
                                    let filtered: Vec<_> = self
                                        .banks
                                        .entries
                                        .iter()
                                        .filter(|e| {
                                            (!self.favorites_only || self.favorites.contains(&e.id))
                                                && (q.is_empty()
                                                    || e.display_name.to_lowercase().contains(&q)
                                                    || e.id.to_lowercase().contains(&q))
                                                && (cat_matches(&e.display_name)
                                                    || cat_matches(e.category.label()))
                                        })
                                        .collect();
                                    for (idx, e) in filtered.iter().enumerate() {
                                        let is_sel = self.active_prog_id == e.id;
                                        let is_fav = self.favorites.contains(&e.id);
                                        let tag = if loading_set.contains(&e.id) {
                                            "LOAD"
                                        } else if loaded_set.contains(&e.id) {
                                            "RAM"
                                        } else {
                                            "SGIG"
                                        };
                                        let num = format!("{:03}", idx + 1);
                                        let resp = program_cell(
                                            ui,
                                            cell_w,
                                            tag,
                                            &num,
                                            &e.display_name,
                                            e.category.label(),
                                            is_sel,
                                            is_fav,
                                            &pal,
                                        );
                                        if resp.secondary_clicked() {
                                            toggle_fav_id = Some(e.id.clone());
                                        } else if resp.clicked() {
                                            selected_raw_bank =
                                                Some((e.id.clone(), e.display_name.clone()));
                                        }
                                        if idx % cols == cols - 1 {
                                            ui.end_row();
                                        }
                                    }
                                } else if let Some(bank) =
                                    self.triton.banks.get(&self.active_triton_bank)
                                {
                                    let filtered: Vec<_> = bank
                                        .programs
                                        .iter()
                                        .filter(|p| {
                                            (!self.favorites_only || self.favorites.contains(&p.id))
                                                && (q.is_empty()
                                                    || p.name.to_lowercase().contains(&q)
                                                    || p.category.to_lowercase().contains(&q))
                                                && (cat_matches(&p.category)
                                                    || cat_matches(&p.name))
                                        })
                                        .collect();
                                    for (idx, p) in filtered.iter().enumerate() {
                                        let is_sel = self.active_prog_id == p.id;
                                        let is_fav = self.favorites.contains(&p.id);
                                        let resp = program_cell(
                                            ui,
                                            cell_w,
                                            &bank_code,
                                            &p.num,
                                            &p.name,
                                            &p.category,
                                            is_sel,
                                            is_fav,
                                            &pal,
                                        );
                                        if resp.secondary_clicked() {
                                            toggle_fav_id = Some(p.id.clone());
                                        } else if resp.clicked() {
                                            selected_prog = Some((*p).clone());
                                        }
                                        if idx % cols == cols - 1 {
                                            ui.end_row();
                                        }
                                    }
                                }
                            });
                    });
            });

        if let Some(fid) = toggle_fav_id {
            if !self.favorites.remove(&fid) {
                self.favorites.insert(fid);
            }
            self.save_settings();
        }

        // Apply selected patch cleanly (replaces patch layers + applies real studio FX recipes!)
        if let Some(c) = selected_combi {
            self.active_prog_id = c.id.clone();
            let combi_fx = triton_db::fx_from_combi(&c);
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
                let combi_has_heavy_insert = combi_fx.rotary_speed > 0.05
                    || combi_fx.drive_amount > 0.12
                    || combi_fx.formant_mix > 0.05
                    || combi_fx.lofi_amount > 0.08;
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
        } else if let Some(p) = selected_prog {
            self.active_prog_id = p.id.clone();

            // Multi-layer Korg M1 presets from studio applyM1Program
            type M1LayerTuple<'a> = (&'a str, f32, f32, i8, u8, f32, f32);
            let m1_stack: Option<&[M1LayerTuple<'_>]> = match p.m1_type.as_deref() {
                Some("universe") => Some(&[
                    ("choir_aahs", 0.75, -0.05, 0, 1, 0.18, 1.4),
                    ("string_ensemble_1", 0.65, 0.05, 0, 1, 0.22, 1.5),
                    ("electric_piano_1", 0.45, 0.10, 1, 30, 0.003, 0.65),
                    ("vibraphone", 0.35, -0.10, 1, 50, 0.003, 0.85),
                ]),
                Some("magic_piano") => Some(&[
                    ("acoustic_grand_piano", 0.95, 0.0, 0, 1, 0.002, 0.55),
                    ("electric_piano_1", 0.65, 0.08, 1, 30, 0.003, 0.65),
                    ("vibraphone", 0.40, -0.08, 1, 60, 0.003, 0.80),
                ]),
                Some("magician") => Some(&[
                    ("flute", 0.85, -0.05, 0, 1, 0.05, 0.55),
                    ("vibraphone", 0.70, 0.08, 1, 20, 0.003, 0.85),
                    ("choir_aahs", 0.65, -0.08, 0, 30, 0.15, 1.2),
                    ("string_ensemble_1", 0.50, 0.05, 0, 50, 0.20, 1.4),
                ]),
                _ => None,
            };

            let mut layers = Vec::new();
            if let Some(specs) = m1_stack {
                for &(inst_hint, gain, pan, oct, min_vel, att, rel) in specs {
                    if let Some(bid) = triton_db::resolve_bank_id(
                        inst_hint,
                        self.banks.entries.iter().map(|e| e.id.as_str()),
                    ) {
                        let t = triton_db::instrument_trim_gain(&bid);
                        self.banks.request_load(&bid);
                        layers.push(UiLayer {
                            name: format!("{} ({})", p.name, inst_hint),
                            enabled: true,
                            mute: false,
                            solo: false,
                            source: UiLayerSource::Bank {
                                id: bid,
                                name: inst_hint.to_string(),
                            },
                            key_low: 0,
                            key_high: 127,
                            vel_low: min_vel,
                            vel_high: 127,
                            transpose: oct.saturating_mul(12),
                            volume: (gain * t).clamp(0.10, 1.25),
                            pan,
                            sustain_enabled: true,
                            fx_bypass: false,
                            cutoff_hz: 19000.0,
                            attack_s: att,
                            release_s: rel,
                        });
                    }
                }
            }

            if layers.is_empty() {
                if !p.resolved_va {
                    let hint = p
                        .resolved_inst
                        .as_deref()
                        .or(p.m1_type.as_deref())
                        .unwrap_or(p.category.as_str());
                    if let Some(bid) = triton_db::resolve_bank_id(
                        hint,
                        self.banks.entries.iter().map(|e| e.id.as_str()),
                    ) {
                        let trim = triton_db::instrument_trim_gain(&bid);
                        self.banks.request_load(&bid);
                        let cat_l = p.category.to_lowercase();
                        let is_pad = cat_l.contains("pad");
                        let is_str_choir = cat_l.contains("string") || cat_l.contains("choir");
                        layers.push(UiLayer {
                            name: p.name.clone(),
                            enabled: true,
                            mute: false,
                            solo: false,
                            source: UiLayerSource::Bank {
                                id: bid,
                                name: p.name.clone(),
                            },
                            key_low: 0,
                            key_high: 127,
                            vel_low: 1,
                            vel_high: 127,
                            transpose: 0,
                            volume: (trim * 0.98 * p.level.unwrap_or(1.0).clamp(0.45, 1.35))
                                .clamp(0.25, 1.30),
                            pan: 0.0,
                            sustain_enabled: true,
                            fx_bypass: false,
                            cutoff_hz: 19000.0,
                            attack_s: if is_pad {
                                0.16
                            } else if is_str_choir {
                                0.03
                            } else {
                                0.002
                            },
                            release_s: if is_pad {
                                1.25
                            } else if is_str_choir {
                                0.65
                            } else {
                                0.45
                            },
                        });
                    }
                }

                if layers.is_empty() {
                    let va_cfg = triton_db::build_va_config(&p);
                    layers.push(UiLayer {
                        name: p.name.clone(),
                        enabled: true,
                        mute: false,
                        solo: false,
                        source: UiLayerSource::Va(va_cfg),
                        key_low: 0,
                        key_high: 127,
                        vel_low: 1,
                        vel_high: 127,
                        transpose: 0,
                        volume: (0.92 * p.level.unwrap_or(1.0).clamp(0.45, 1.35)).clamp(0.30, 1.25),
                        pan: 0.0,
                        sustain_enabled: true,
                        fx_bypass: false,
                        cutoff_hz: va_cfg.cutoff_hz,
                        attack_s: va_cfg.attack_s,
                        release_s: va_cfg.release_s,
                    });
                }

                // Apply optional preset second layer from studio (_applyPresetLayer)
                if let Some(ref extra) = p.layer {
                    if let Some(l2_bid) = triton_db::resolve_bank_id(
                        &extra.inst,
                        self.banks.entries.iter().map(|e| e.id.as_str()),
                    ) {
                        let t2 = triton_db::instrument_trim_gain(&l2_bid);
                        self.banks.request_load(&l2_bid);
                        layers.push(UiLayer {
                            name: format!("Layer: {}", l2_bid),
                            enabled: true,
                            mute: false,
                            solo: false,
                            source: UiLayerSource::Bank {
                                id: l2_bid,
                                name: extra.inst.clone(),
                            },
                            key_low: 0,
                            key_high: 127,
                            vel_low: 1,
                            vel_high: 127,
                            transpose: extra.oct.saturating_mul(12),
                            volume: (extra.gain * t2).clamp(0.05, 1.0),
                            pan: 0.0,
                            sustain_enabled: true,
                            fx_bypass: false,
                            cutoff_hz: 14000.0,
                            attack_s: 0.14,
                            release_s: 0.85,
                        });
                    }
                }
            }
            let prog_fx = triton_db::fx_from_triton(&p);
            if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                patch.name = p.name;
                patch.scenes = default_scenes(layers.len());
                patch.layers = layers;
                patch.fx = prog_fx;
            }
            self.selected_layer = 0;
            self.pending_sync = true;
        } else if let Some((id, name)) = selected_raw_bank {
            self.active_prog_id = id.clone();
            let t = triton_db::instrument_trim_gain(&id);
            self.banks.request_load(&id);
            let layer = UiLayer {
                name: name.clone(),
                enabled: true,
                mute: false,
                solo: false,
                source: UiLayerSource::Bank {
                    id,
                    name: name.clone(),
                },
                key_low: 0,
                key_high: 127,
                vel_low: 1,
                vel_high: 127,
                transpose: 0,
                volume: (t * 0.98).clamp(0.25, 1.25),
                pan: 0.0,
                sustain_enabled: true,
                fx_bypass: false,
                cutoff_hz: 19000.0,
                attack_s: 0.002,
                release_s: 0.42,
            };
            if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                patch.name = name;
                patch.layers = vec![layer];
                patch.scenes = default_scenes(1);
                patch.fx = FxConfig::default();
            }
            self.selected_layer = 0;
            self.pending_sync = true;
        }
    }

    fn ui_split_console(&mut self, ui: &mut egui::Ui) {
        let pal = StagePalette::from_ui(ui);
        let card = || {
            egui::Frame::none()
                .fill(pal.bg_card)
                .stroke(Stroke::new(1.0_f32, pal.border))
                .rounding(8.0)
                .inner_margin(14.0)
        };

        let mut changed = false;
        card().show(ui, |ui| {
            ui.horizontal_wrapped(|ui| {
                ui.label(
                    RichText::new("SPLIT KEYBOARD CONSOLE")
                        .size(14.0)
                        .strong()
                        .color(pal.accent),
                );
                egui::Frame::none()
                    .fill(pal.green)
                    .rounding(4.0)
                    .inner_margin(egui::Margin::symmetric(8.0, 2.0))
                    .show(ui, |ui| {
                        ui.label(
                            RichText::new("SPLIT IS ON")
                                .size(10.5)
                                .strong()
                                .color(Color32::BLACK),
                        );
                    });
                ui.separator();
                ui.label(
                    RichText::new("SPLIT POINT:")
                        .size(11.5)
                        .strong()
                        .color(pal.text_muted),
                );
                for (note, lbl) in [
                    (48u8, "C3"),
                    (53, "F3"),
                    (55, "G3"),
                    (59, "B3"),
                    (60, "C4 (Middle C)"),
                    (65, "F4"),
                    (67, "G4"),
                    (72, "C5"),
                ] {
                    let active = self.split_point == note;
                    let btn = egui::Button::new(RichText::new(lbl).size(11.0).strong().color(
                        if active {
                            pal.text_on_accent
                        } else {
                            pal.text_primary
                        },
                    ))
                    .fill(if active { pal.accent } else { pal.bg_control });
                    if ui.add_sized(Vec2::new(0.0, 26.0), btn).clicked() {
                        self.split_point = note;
                        changed = true;
                    }
                }
            });
        });
        ui.add_space(8.0);

        if let Some(patch) = self.setlist.get_mut(self.active_patch) {
            while patch.layers.len() < 2 {
                patch.layers.push(UiLayer {
                    name: format!("Layer {}", patch.layers.len() + 1),
                    ..Default::default()
                });
                changed = true;
            }
            if changed {
                patch.layers[0].key_low = 21;
                patch.layers[0].key_high = self.split_point.saturating_sub(1);
                patch.layers[1].key_low = self.split_point;
                patch.layers[1].key_high = 108;
                self.pending_sync = true;
            }

            let mut sync = false;
            ui.columns(2, |cols| {
                for (idx, tag, title, hint, color) in [
                    (
                        0usize,
                        "LEFT / LOW KEYS",
                        "LOWER ZONE",
                        "Plays any note BELOW the split point",
                        pal.blue,
                    ),
                    (
                        1usize,
                        "RIGHT / HIGH KEYS",
                        "UPPER ZONE",
                        "Plays any note AT or ABOVE the split point",
                        pal.accent,
                    ),
                ] {
                    let layer = &mut patch.layers[idx];
                    let search_ref = if idx == 0 {
                        &mut self.split_search_lower
                    } else {
                        &mut self.split_search_upper
                    };
                    cols[idx].vertical(|ui| {
                        card().show(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(tag).size(10.0).strong().color(color));
                                ui.with_layout(
                                    egui::Layout::right_to_left(egui::Align::Center),
                                    |ui| {
                                        ui.label(
                                            RichText::new(format!(
                                                "{} – {}",
                                                midi_note_name(layer.key_low),
                                                midi_note_name(layer.key_high)
                                            ))
                                            .monospace()
                                            .size(11.0)
                                            .strong()
                                            .color(color),
                                        );
                                    },
                                );
                            });
                            ui.label(
                                RichText::new(title)
                                    .size(16.0)
                                    .strong()
                                    .color(pal.text_primary),
                            );
                            ui.label(RichText::new(hint).size(11.0).color(pal.text_muted));
                            ui.add_space(8.0);

                            ui.label(
                                RichText::new("SOUND / INSTRUMENT")
                                    .size(10.5)
                                    .strong()
                                    .color(pal.text_muted),
                            );
                            ui.horizontal(|ui| {
                                ui.add(
                                    egui::TextEdit::singleline(search_ref)
                                        .desired_width(160.0)
                                        .hint_text("Filter sounds..."),
                                );
                                let q = search_ref.to_lowercase();
                                egui::ComboBox::from_id_salt(format!("split_bank_{idx}"))
                                    .width((ui.available_width() - 8.0).max(180.0))
                                    .selected_text(&layer.name)
                                    .show_ui(ui, |ui| {
                                        for entry in &self.banks.entries {
                                            if !q.is_empty()
                                                && !entry.display_name.to_lowercase().contains(&q)
                                                && !entry.id.to_lowercase().contains(&q)
                                            {
                                                continue;
                                            }
                                            if ui
                                                .selectable_label(false, &entry.display_name)
                                                .clicked()
                                            {
                                                self.banks.request_load(&entry.id);
                                                layer.name = entry.display_name.clone();
                                                layer.source = UiLayerSource::Bank {
                                                    id: entry.id.clone(),
                                                    name: entry.display_name.clone(),
                                                };
                                                layer.cutoff_hz = 19000.0;
                                                sync = true;
                                            }
                                        }
                                    });
                            });

                            ui.add_space(10.0);
                            ui.horizontal_wrapped(|ui| {
                                ui.label(
                                    RichText::new("OCTAVE:")
                                        .size(11.0)
                                        .strong()
                                        .color(pal.text_muted),
                                );
                                if ui
                                    .add_sized(Vec2::new(40.0, 26.0), egui::Button::new("-12"))
                                    .clicked()
                                {
                                    layer.transpose = (layer.transpose - 12).max(-36);
                                    sync = true;
                                }
                                ui.label(
                                    RichText::new(format!("{:+}", layer.transpose))
                                        .monospace()
                                        .size(12.0)
                                        .strong()
                                        .color(color),
                                );
                                if ui
                                    .add_sized(Vec2::new(40.0, 26.0), egui::Button::new("+12"))
                                    .clicked()
                                {
                                    layer.transpose = (layer.transpose + 12).min(36);
                                    sync = true;
                                }
                                ui.separator();
                                if ui
                                    .checkbox(&mut layer.sustain_enabled, "Sustain Pedal")
                                    .changed()
                                {
                                    sync = true;
                                }
                                let fx_btn = egui::Button::new(
                                    RichText::new(if layer.fx_bypass {
                                        "INSERT: DRY"
                                    } else {
                                        "INSERT: FX"
                                    })
                                    .size(10.5)
                                    .strong()
                                    .color(
                                        if layer.fx_bypass {
                                            pal.text_muted
                                        } else {
                                            pal.text_on_accent
                                        },
                                    ),
                                )
                                .fill(if layer.fx_bypass {
                                    pal.bg_well
                                } else {
                                    pal.purple
                                });
                                if ui.add_sized(Vec2::new(96.0, 26.0), fx_btn).clicked() {
                                    layer.fx_bypass = !layer.fx_bypass;
                                    sync = true;
                                }
                            });

                            ui.add_space(10.0);
                            ui.horizontal(|ui| {
                                sync |= rotary_knob(
                                    ui,
                                    "Volume",
                                    &mut layer.volume,
                                    0.0..=1.4,
                                    0.90,
                                    color,
                                    "",
                                );
                                sync |= rotary_knob(
                                    ui,
                                    "Cutoff",
                                    &mut layer.cutoff_hz,
                                    200.0..=19500.0,
                                    19000.0,
                                    pal.blue,
                                    "Hz",
                                );
                                sync |= rotary_knob(
                                    ui,
                                    "Pan",
                                    &mut layer.pan,
                                    -1.0..=1.0,
                                    0.0,
                                    pal.green,
                                    "",
                                );
                            });
                        });
                    });
                }
            });
            if sync {
                self.pending_sync = true;
            }
        }
    }
}

fn find_banks_dir() -> PathBuf {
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

fn default_scenes(n_layers: usize) -> Vec<SceneSnapshot> {
    (1..=8)
        .map(|i| SceneSnapshot {
            name: format!("S{i}"),
            layer_mutes: vec![false; n_layers],
            layer_vols: vec![0.85; n_layers],
        })
        .collect()
}

fn bank_or_va(banks: &BankCache, id: &str, fallback_name: &str, wf: VaWaveform) -> UiLayerSource {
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

fn build_default_setlist(banks: &BankCache) -> Vec<UiPatch> {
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

fn groove_preset_pattern(idx: usize) -> [[bool; 16]; 4] {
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

impl SoundGigApp {
    fn toggle_wav_recording(&mut self) {
        if let Some(sess) = self.wav_session.take() {
            if let Some(ref eng) = self.engine {
                eng.stop_recorder();
            }
            sess.stop();
        } else if let Some(ref eng) = self.engine {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let path = std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join(format!("soundgig_take_{ts}.wav"));
            if let Ok((sess, tx, active)) = WavRecordingSession::start(&path, 48000) {
                eng.start_recorder(tx, active);
                self.last_wav_path = Some(path.display().to_string());
                self.wav_session = Some(sess);
            }
        }
    }

    fn stop_demo(&mut self) {
        self.demo_playing = false;
        self.demo_start_time = None;
        self.demo_cursor = 0;
        if let Some(ref eng) = self.engine {
            for (n, _) in self.demo_active_notes.drain(..) {
                self.active_notes[n as usize] = false;
                eng.note_off(n);
            }
            for n in self.demo_held_notes.drain(..) {
                self.active_notes[n as usize] = false;
                eng.note_off(n);
            }
        }
    }

    fn start_demo_song(&mut self, idx: usize, practice: bool) {
        self.stop_demo();
        let Some(song) = self.demo_db.songs.get(idx).cloned() else {
            return;
        };
        // Load song's combi or primary embedded instrument into active patch
        let combi_hit = song
            .combi
            .as_deref()
            .and_then(|cid| self.triton.combis.iter().find(|c| c.id == cid).cloned());
        if let Some(c) = combi_hit {
            let mut new_layers = Vec::new();
            for l in &c.layers {
                let bid = triton_db::resolve_bank_id(
                    &l.inst,
                    self.banks.entries.iter().map(|e| e.id.as_str()),
                );
                let src = if let Some(b) = bid {
                    self.banks.request_load(&b);
                    UiLayerSource::Bank {
                        id: b,
                        name: l.name.clone(),
                    }
                } else {
                    UiLayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Saw))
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
                    volume: l.gain.clamp(0.0, 1.3),
                    pan: l.pan.clamp(-1.0, 1.0),
                    sustain_enabled: true,
                    fx_bypass: false,
                    cutoff_hz: 16000.0,
                    attack_s: 0.004,
                    release_s: 0.40,
                });
            }
            if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                patch.name = format!("Demo: {}", song.title);
                patch.layers = new_layers;
                patch.scenes = default_scenes(patch.layers.len());
                patch.fx = FxConfig::default();
            }
            self.active_prog_id = c.id;
            self.pending_sync = true;
            self.sync_patch_to_engine();
        } else if let Some(first_inst) = song.embedded_insts.first() {
            if let Some(bid) = triton_db::resolve_bank_id(
                first_inst,
                self.banks.entries.iter().map(|e| e.id.as_str()),
            ) {
                let t = triton_db::instrument_trim_gain(&bid);
                if let Some(patch) = self.setlist.get_mut(self.active_patch) {
                    patch.name = format!("Demo: {}", song.title);
                    patch.layers = vec![UiLayer {
                        name: song.title.clone(),
                        source: UiLayerSource::Bank {
                            id: bid.clone(),
                            name: song.title.clone(),
                        },
                        volume: t,
                        ..Default::default()
                    }];
                    patch.scenes = default_scenes(1);
                }
                self.active_prog_id = bid;
                self.pending_sync = true;
                self.sync_patch_to_engine();
            }
        }

        self.demo_idx = idx;
        self.demo_practicing = practice;
        self.demo_cursor = 0;
        self.demo_start_time = Some(std::time::Instant::now());
        self.demo_playing = true;
        if practice {
            self.show_keyboard = true;
        }
    }

    fn load_bank_and_trigger(&mut self, bank_id: &str, note: u8) {
        let resolved =
            triton_db::resolve_bank_id(bank_id, self.banks.entries.iter().map(|e| e.id.as_str()))
                .unwrap_or_else(|| bank_id.to_string());
        if let Some(patch) = self.setlist.get_mut(self.active_patch) {
            let needs_swap = patch.layers.first().and_then(|l| match &l.source {
                UiLayerSource::Bank { id, .. } => Some(id.as_str()),
                _ => None,
            }) != Some(resolved.as_str());
            if needs_swap {
                let t = triton_db::instrument_trim_gain(&resolved);
                patch.name = format!("FX/Kit: {resolved}");
                patch.layers = vec![UiLayer {
                    name: resolved.clone(),
                    source: UiLayerSource::Bank {
                        id: resolved.clone(),
                        name: resolved.clone(),
                    },
                    volume: t.clamp(0.4, 1.15),
                    ..Default::default()
                }];
                patch.scenes = default_scenes(1);
                self.pending_sync = true;
                self.sync_patch_to_engine();
            }
        }
        if let Some(ref eng) = self.engine {
            eng.note_off(note);
            eng.note_on(note, 112);
        }
    }

    fn tick_grooves_and_demo(&mut self) {
        let now = std::time::Instant::now();
        let step_ms = (60_000.0 / self.groove_bpm.max(40.0) / 4.0) as u64;

        if self.groove_playing
            && now.duration_since(self.groove_last_tick).as_millis() as u64 >= step_ms
        {
            self.groove_last_tick = now;
            let s = self.groove_step % 16;
            const DRUM_NOTES: [u8; 4] = [36, 38, 42, 46];
            const DRUM_VELS: [u8; 4] = [115, 108, 86, 95];
            if let Some(ref eng) = self.engine {
                for lane in 0..4 {
                    if self.groove_pattern[lane][s] {
                        let note = DRUM_NOTES[lane];
                        eng.note_off(note);
                        eng.note_on(note, DRUM_VELS[lane]);
                    }
                }
            }
            self.groove_step = (s + 1) % 16;
        }

        if self.demo_playing {
            let Some(start) = self.demo_start_time else {
                self.stop_demo();
                return;
            };
            let elapsed_ms = now.duration_since(start).as_millis() as u64;
            let Some(song) = self.demo_db.songs.get(self.demo_idx) else {
                self.stop_demo();
                return;
            };

            // Release notes whose duration expired
            if let Some(ref eng) = self.engine {
                let mut i = 0;
                while i < self.demo_active_notes.len() {
                    if elapsed_ms >= self.demo_active_notes[i].1 {
                        let (n, _) = self.demo_active_notes.remove(i);
                        self.active_notes[n as usize] = false;
                        eng.note_off(n);
                    } else {
                        i += 1;
                    }
                }

                // Trigger events up to elapsed_ms
                while self.demo_cursor < song.events.len()
                    && (song.events[self.demo_cursor].time as u64) <= elapsed_ms
                {
                    let ev = &song.events[self.demo_cursor];
                    let scaled_vel =
                        ((ev.vel as f32 * self.demo_volume).round() as u8).clamp(1, 127);
                    eng.note_on(ev.note, scaled_vel);
                    self.active_notes[ev.note as usize] = true;
                    let off_ms = ev.time as u64 + (ev.dur.max(60) as u64);
                    self.demo_active_notes.push((ev.note, off_ms));
                    self.demo_cursor += 1;
                }
            }

            if elapsed_ms >= song.duration_ms as u64 + 400
                || (self.demo_cursor >= song.events.len() && self.demo_active_notes.is_empty())
            {
                self.stop_demo();
            }
        }
    }

    fn ui_grooves(&mut self, ui: &mut egui::Ui) {
        let pal = StagePalette::from_dark_mode(!self.sunlight_mode);
        let card = || {
            egui::Frame::none()
                .fill(pal.bg_card)
                .stroke(Stroke::new(1.0_f32, pal.border))
                .rounding(8.0)
                .inner_margin(10.0)
        };

        // Top Header Banner + 16-Step Synchronized Beat Sequencer LED Bar
        card().show(ui, |ui| {
            ui.horizontal_wrapped(|ui| {
                ui.label(
                    RichText::new("SAMPLE GROOVES & SFX SOUNDBOARD")
                        .size(14.5)
                        .strong()
                        .color(pal.accent),
                );
                ui.separator();

                let play_lbl = if self.groove_playing {
                    "⏹ STOP GROOVE"
                } else {
                    "▶ START GROOVE"
                };
                let play_btn =
                    egui::Button::new(RichText::new(play_lbl).size(12.0).strong().color(
                        if self.groove_playing {
                            Color32::WHITE
                        } else {
                            pal.text_on_accent
                        },
                    ))
                    .fill(if self.groove_playing {
                        pal.red
                    } else {
                        pal.green
                    });
                if ui.add_sized(Vec2::new(136.0, 28.0), play_btn).clicked() {
                    self.groove_playing = !self.groove_playing;
                    self.groove_step = 0;
                    self.groove_last_tick = std::time::Instant::now();
                }

                if ui
                    .add_sized(Vec2::new(24.0, 26.0), egui::Button::new("-"))
                    .clicked()
                {
                    self.groove_bpm = (self.groove_bpm - 2.0).max(50.0);
                }
                ui.label(
                    RichText::new(format!("{:.0} BPM", self.groove_bpm))
                        .monospace()
                        .size(12.0)
                        .strong()
                        .color(pal.text_primary),
                );
                if ui
                    .add_sized(Vec2::new(24.0, 26.0), egui::Button::new("+"))
                    .clicked()
                {
                    self.groove_bpm = (self.groove_bpm + 2.0).min(200.0);
                }

                let ed_btn = egui::Button::new(
                    RichText::new(if self.groove_editor_open {
                        "HIDE STEP GRID ▲"
                    } else {
                        "STEP GRID ▼"
                    })
                    .size(11.0)
                    .strong()
                    .color(pal.text_primary),
                )
                .fill(pal.bg_control);
                if ui.add_sized(Vec2::new(118.0, 26.0), ed_btn).clicked() {
                    self.groove_editor_open = !self.groove_editor_open;
                }
            });

            ui.add_space(6.0);
            // 16-Step Synchronized LED Visualizer
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("4-BAR LOOP SYNC:")
                        .size(10.5)
                        .strong()
                        .color(pal.text_muted),
                );
                for step in 0..16usize {
                    let is_head = self.groove_playing && ((self.groove_step + 15) % 16 == step);
                    let fill = if is_head {
                        pal.green
                    } else if step % 4 == 0 {
                        pal.bg_control
                    } else {
                        pal.bg_well
                    };
                    let btn =
                        egui::Button::new(RichText::new(format!("{}", step + 1)).size(10.0).color(
                            if is_head {
                                Color32::BLACK
                            } else {
                                pal.text_muted
                            },
                        ))
                        .fill(fill);
                    let _ = ui.add_sized(Vec2::new(24.0, 20.0), btn);
                }
            });

            if self.groove_editor_open {
                ui.add_space(6.0);
                let lane_names = ["KICK (36)", "SNARE (38)", "HI-HAT (42)", "OPEN/CLAP"];
                let lane_colors = [pal.red, pal.accent, pal.green, pal.blue];
                egui::Grid::new("groove_step_grid")
                    .spacing(Vec2::new(4.0, 4.0))
                    .show(ui, |ui| {
                        for lane in 0..4 {
                            ui.label(
                                RichText::new(lane_names[lane])
                                    .size(11.0)
                                    .strong()
                                    .color(lane_colors[lane]),
                            );
                            for cell in &mut self.groove_pattern[lane] {
                                let on = *cell;
                                let fill = if on { lane_colors[lane] } else { pal.bg_well };
                                if ui
                                    .add_sized(
                                        Vec2::new(28.0, 24.0),
                                        egui::Button::new("").fill(fill),
                                    )
                                    .clicked()
                                {
                                    *cell = !on;
                                }
                            }
                            ui.end_row();
                        }
                    });
            }
        });

        ui.add_space(8.0);

        // Two-Column Body: Left = Backing Groove Track Cards | Right = SFX & Drum Kits Soundboard
        ui.columns(2, |cols| {
            // LEFT COLUMN: Synchronized Backing Groove Loops
            cols[0].vertical(|ui| {
                card().show(ui, |ui| {
                    ui.label(
                        RichText::new("SYNCHRONIZED BACKING GROOVE LOOPS")
                            .size(12.5)
                            .strong()
                            .color(pal.blue),
                    );
                    ui.add_space(6.0);

                    const GROOVES: [(&str, &str, &str, &str, f32, &str); 6] = [
                        (
                            "POP / ROCK",
                            "Pop & Worship 8-Beat",
                            "Crisp live acoustic kit pocket",
                            "bank_mth_std1",
                            92.0,
                            "Tight kick + warm snare",
                        ),
                        (
                            "NEO-SOUL",
                            "Neo-Soul Laid-Back Pocket",
                            "Swung 16th ghost-note groove",
                            "bank_mth_jazz",
                            84.0,
                            "Warm brush / vintage pocket",
                        ),
                        (
                            "GOSPEL",
                            "Gospel Shuffle Groove",
                            "Driving church triplet shuffle",
                            "bank_mth_power",
                            104.0,
                            "Punchy kick + open hats",
                        ),
                        (
                            "FUNK",
                            "70s Funk 16th Pocket",
                            "Tight dry snare & crisp hi-hats",
                            "bank_mth_room88",
                            106.0,
                            "Studio tight room kit",
                        ),
                        (
                            "CLUB / EDM",
                            "Festival Four-on-Floor",
                            "TR-909 punchy 128 BPM house groove",
                            "bank_mth_tr909",
                            128.0,
                            "Roland TR-909 drum machine",
                        ),
                        (
                            "LATIN / BOSSA",
                            "Rio Bossa & Percussion",
                            "Rim-click bossa pattern",
                            "bank_rx7_drums",
                            116.0,
                            "Yamaha RX7 1987 percussion",
                        ),
                    ];

                    egui::ScrollArea::vertical()
                        .id_salt("groove_tracks_scroll")
                        .show(ui, |ui| {
                            egui::Grid::new("groove_cards_grid")
                                .num_columns(2)
                                .spacing([8.0, 8.0])
                                .show(ui, |ui| {
                                    for (i, (genre, title, desc, kit_id, bpm, kit_lbl)) in
                                        GROOVES.iter().enumerate()
                                    {
                                        let is_act = self.groove_preset_idx == i;
                                        egui::Frame::none()
                                            .fill(if is_act { pal.bg_control } else { pal.bg_well })
                                            .stroke(Stroke::new(
                                                1.0_f32,
                                                if is_act { pal.accent } else { pal.border },
                                            ))
                                            .rounding(6.0)
                                            .inner_margin(8.0)
                                            .show(ui, |ui| {
                                                ui.set_width(
                                                    (ui.available_width() - 8.0).max(160.0),
                                                );
                                                ui.horizontal(|ui| {
                                                    ui.label(
                                                        RichText::new(*genre)
                                                            .size(10.0)
                                                            .strong()
                                                            .color(pal.accent),
                                                    );
                                                    ui.label(
                                                        RichText::new(format!("{bpm:.0} BPM"))
                                                            .monospace()
                                                            .size(10.0)
                                                            .color(pal.blue),
                                                    );
                                                });
                                                ui.label(
                                                    RichText::new(*title)
                                                        .size(12.5)
                                                        .strong()
                                                        .color(pal.text_primary),
                                                );
                                                ui.label(
                                                    RichText::new(format!("{desc} ({kit_lbl})"))
                                                        .size(10.5)
                                                        .color(pal.text_muted),
                                                );
                                                let btn_lbl = if is_act && self.groove_playing {
                                                    "⏹ PLAYING"
                                                } else {
                                                    "▶ LOAD & PLAY"
                                                };
                                                let btn = egui::Button::new(
                                                    RichText::new(btn_lbl)
                                                        .size(11.0)
                                                        .strong()
                                                        .color(if is_act && self.groove_playing {
                                                            Color32::WHITE
                                                        } else {
                                                            pal.text_on_accent
                                                        }),
                                                )
                                                .fill(if is_act && self.groove_playing {
                                                    pal.red
                                                } else {
                                                    pal.accent
                                                });
                                                if ui
                                                    .add_sized(
                                                        Vec2::new(ui.available_width(), 24.0),
                                                        btn,
                                                    )
                                                    .clicked()
                                                {
                                                    if is_act && self.groove_playing {
                                                        self.groove_playing = false;
                                                    } else {
                                                        self.groove_preset_idx = i;
                                                        self.groove_pattern =
                                                            groove_preset_pattern(i);
                                                        self.groove_bpm = *bpm;
                                                        self.groove_kit_id = (*kit_id).to_string();
                                                        self.load_bank_and_trigger(kit_id, 36);
                                                        self.groove_step = 0;
                                                        self.groove_last_tick =
                                                            std::time::Instant::now();
                                                        self.groove_playing = true;
                                                    }
                                                }
                                            });
                                        if i % 2 == 1 {
                                            ui.end_row();
                                        }
                                    }
                                });
                        });
                });
            });

            // RIGHT COLUMN: Live Sound Effects, 15 Drum Kits & Vox Soundboard
            cols[1].vertical(|ui| {
                card().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new("LIVE SOUND EFFECTS & DRUM SOUNDBOARD")
                                .size(12.5)
                                .strong()
                                .color(pal.accent),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ui.button("⏹ CANCEL FX").clicked() {
                                if let Some(ref eng) = self.engine {
                                    eng.panic();
                                }
                            }
                        });
                    });
                    ui.add_space(4.0);

                    const SFX_CATS: [&str; 9] = [
                        "GENUINE SAX",
                        "SYNTH YOU FX",
                        "CONCERT CROWD",
                        "HUMAN VOX",
                        "NATURE",
                        "PERCUSSIONS",
                        "DRUM KITS",
                        "DJ & CINEMA",
                        "WEIRD SCI-FI",
                    ];
                    ui.horizontal_wrapped(|ui| {
                        for (ci, lbl) in SFX_CATS.iter().enumerate() {
                            let active = self.sfx_cat == ci;
                            let btn = egui::Button::new(
                                RichText::new(*lbl).size(10.5).strong().color(if active {
                                    pal.text_on_accent
                                } else {
                                    pal.text_primary
                                }),
                            )
                            .fill(if active {
                                pal.blue
                            } else {
                                pal.bg_control
                            });
                            if ui.add_sized(Vec2::new(0.0, 24.0), btn).clicked() {
                                self.sfx_cat = ci;
                            }
                        }
                    });
                    ui.add_space(6.0);

                    // 15 Drum Kits Selector Bar (when DRUM KITS selected)
                    if self.sfx_cat == 6 {
                        const DRUM_KITS: [(&str, &str); 15] = [
                            ("bank_rx7_drums", "RX7 1987"),
                            ("bank_mth_std1", "STN 1"),
                            ("bank_mth_std2", "STN 2"),
                            ("bank_mth_room88", "ROOM 88"),
                            ("bank_mth_room55", "ROOM 55"),
                            ("bank_mth_power", "POWER"),
                            ("bank_mth_electronic", "ELEC"),
                            ("bank_mth_tr909", "TR-909"),
                            ("bank_mth_dance", "DANCE"),
                            ("bank_mth_jazz", "JAZZ"),
                            ("bank_mth_brush", "BRUSH"),
                            ("bank_mth_orchestra", "ORCH"),
                            ("bank_mth_kicksnare", "K&S"),
                            ("bank_mth_chaos", "CHAOS"),
                            ("bank_mth_cm64", "CM-64"),
                        ];
                        ui.horizontal_wrapped(|ui| {
                            for (kid, klbl) in DRUM_KITS {
                                let act = self.groove_kit_id == kid;
                                let btn = egui::Button::new(
                                    RichText::new(klbl).size(10.5).strong().color(if act {
                                        pal.text_on_accent
                                    } else {
                                        pal.text_primary
                                    }),
                                )
                                .fill(if act {
                                    pal.accent
                                } else {
                                    pal.bg_well
                                });
                                if ui.add_sized(Vec2::new(0.0, 22.0), btn).clicked() {
                                    self.groove_kit_id = kid.to_string();
                                }
                            }
                        });
                        ui.add_space(6.0);
                    }

                    // Trigger Pads Grid
                    let pads: Vec<(String, String, u8)> = match self.sfx_cat {
                        0 => vec![
                            ("Solo Alto Sax C4".into(), "sf_alto_sax".into(), 60),
                            ("Sensual Tenor Sax".into(), "sf_tenor_sax".into(), 62),
                            ("Blues Growl Sax".into(), "sf_x5d_the_saxman".into(), 58),
                            ("Phantom Sax Lead".into(), "sf_x5d_phantom_sax".into(), 64),
                            ("Soprano Sax High".into(), "sf_soprano_sax".into(), 67),
                        ],
                        1 => vec![
                            (
                                "Synthesizer You Sample C2".into(),
                                "sample_synthesizer_you".into(),
                                36,
                            ),
                            (
                                "80s Gated Snare Hit".into(),
                                "sample_synthesizer_you".into(),
                                38,
                            ),
                            ("Juno Chorus Swell".into(), "juno_tape_pad".into(), 60),
                            ("Analog Brass Hit".into(), "eos_analog_brass".into(), 60),
                        ],
                        2 => vec![
                            ("Stadium Applause".into(), "sf_applause".into(), 60),
                            ("Crowd Cheer".into(), "sf_dj_cheer_r".into(), 60),
                            ("Party Horn".into(), "sf_dj_partyhorn_r".into(), 60),
                        ],
                        3 => vec![
                            ("Vox: Yeah!".into(), "sf_vox_yeah_r".into(), 60),
                            ("Vox: Hey!".into(), "sf_vox_hey_r".into(), 60),
                            ("Vox: Sigh".into(), "sf_vox_sigh_r".into(), 60),
                            ("Cathedral Choir Aah".into(), "sf_choir_aahs".into(), 60),
                            ("Voice Oohs".into(), "sf_voice_oohs".into(), 60),
                        ],
                        4 => vec![
                            ("Ocean Seashore".into(), "sf_seashore".into(), 60),
                            ("Forest Birds".into(), "sf_bird_tweet".into(), 60),
                            ("Thunder Clap".into(), "sf_thunder_clap".into(), 60),
                            ("Rain & Storm".into(), "sf_thunder_storm".into(), 60),
                            ("Wind / Breath".into(), "sf_breath_noise".into(), 60),
                        ],
                        5 => vec![
                            ("Conga Open".into(), "bank_mth_ethnic".into(), 63),
                            ("Bongo Hi".into(), "bank_mth_ethnic".into(), 60),
                            ("Timbale Hi".into(), "bank_mth_ethnic".into(), 65),
                            ("Cowbell".into(), "bank_mth_ethnic".into(), 56),
                            ("Taiko Thunder".into(), "sf_taiko_drum".into(), 48),
                            ("Timpani RX7".into(), "bank_rx7_timpani".into(), 63),
                            ("Steel Drums".into(), "sf_steel_drums".into(), 64),
                        ],
                        6 => {
                            let kit = self.groove_kit_id.clone();
                            [
                                ("Kick", 36u8),
                                ("Rim Shot", 37),
                                ("Snare", 38),
                                ("Clap", 39),
                                ("Closed Hat", 42),
                                ("Pedal Hat", 44),
                                ("Open Hat", 46),
                                ("Low Tom", 45),
                                ("Mid Tom", 47),
                                ("Hi Tom", 50),
                                ("Crash", 49),
                                ("Ride", 51),
                                ("Cowbell", 56),
                            ]
                            .iter()
                            .map(|&(name, n)| (format!("{name} ({n})"), kit.clone(), n))
                            .collect()
                        }
                        7 => vec![
                            ("DJ Scratch".into(), "sf_dj_scratch_r".into(), 60),
                            ("Reggae Siren".into(), "sf_dj_siren_r".into(), 60),
                            ("Whistle".into(), "sf_dj_whistle_r".into(), 60),
                            ("Orchestra Hit".into(), "sf_roland_orchestra_hit".into(), 60),
                            ("Tekk Hit 1".into(), "tekk_hit1".into(), 60),
                            ("Cinema Boom".into(), "sf_fx_boom_r".into(), 48),
                        ],
                        _ => vec![
                            ("Laser Zap".into(), "sf_fx_laser_r".into(), 60),
                            ("Alien Ghost".into(), "sf_fx_ghost_r".into(), 60),
                            ("Robot Talk".into(), "sf_fx_robot_r".into(), 60),
                            ("Warp UFO".into(), "sf_fx_ufo_r".into(), 60),
                            ("Sonar Ping".into(), "sf_fx_sonar_r".into(), 60),
                            ("Heartbeat".into(), "sf_fx_heartbeat_r".into(), 48),
                        ],
                    };

                    egui::ScrollArea::vertical()
                        .id_salt("sfx_pads_scroll")
                        .show(ui, |ui| {
                            egui::Grid::new("sfx_pads_grid")
                                .num_columns(3)
                                .spacing([6.0, 6.0])
                                .show(ui, |ui| {
                                    for (idx, (label, bank_id, note)) in pads.iter().enumerate() {
                                        let btn = egui::Button::new(
                                            RichText::new(label)
                                                .size(11.5)
                                                .strong()
                                                .color(pal.text_primary),
                                        )
                                        .fill(pal.bg_well)
                                        .stroke(Stroke::new(1.0_f32, pal.border));
                                        if ui.add_sized(Vec2::new(155.0, 38.0), btn).clicked() {
                                            self.load_bank_and_trigger(bank_id, *note);
                                        }
                                        if idx % 3 == 2 {
                                            ui.end_row();
                                        }
                                    }
                                });
                        });
                });
            });
        });
    }

    fn ui_demo_station(&mut self, ui: &mut egui::Ui) {
        let pal = StagePalette::from_dark_mode(!self.sunlight_mode);
        let card = egui::Frame::none()
            .fill(pal.bg_card)
            .stroke(Stroke::new(1.0_f32, pal.border))
            .rounding(8.0)
            .inner_margin(12.0);

        card.show(ui, |ui| {
            // Sub-Navigation Tabs
            ui.horizontal(|ui| {
                for (st, lbl) in [
                    (0usize, "SONG CLIPS & PRACTICE (20)"),
                    (1usize, "THEORY & PRO CRASH COURSE"),
                ] {
                    let act = self.demo_subtab == st;
                    let btn = egui::Button::new(
                        RichText::new(lbl).size(12.0).strong().color(if act { pal.text_on_accent } else { pal.text_primary }),
                    )
                    .fill(if act { pal.accent } else { pal.bg_control });
                    if ui.add_sized(Vec2::new(0.0, 28.0), btn).clicked() {
                        self.demo_subtab = st;
                    }
                }

                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if self.demo_playing {
                        let sbtn = egui::Button::new(
                            RichText::new("■ STOP DEMO").size(12.0).strong().color(Color32::WHITE),
                        )
                        .fill(pal.red);
                        if ui.add_sized(Vec2::new(110.0, 28.0), sbtn).clicked() {
                            self.stop_demo();
                        }
                    }
                    ui.add(egui::Slider::new(&mut self.demo_volume, 0.15..=1.0).text("DEMO VOL"));
                });
            });
            ui.add_space(6.0);

            if self.demo_subtab == 1 {
                egui::ScrollArea::vertical()
                    .id_salt("theory_course_scroll")
                    .show(ui, |ui| {
                        ui.label(RichText::new("PIANO & LIVE STAGE PRO CRASH COURSE").size(15.0).strong().color(pal.accent));
                        ui.add_space(6.0);
                        for (title, body) in [
                            ("1. Neo-Soul & R&B Chords (Old Roads / DX7)", "Rootless 9th/13th voicings: Hold left hand 3rd & 7th, right hand plays 9th, 5th, and 13th. Open the CHORDS tab -> Key selector -> 'Neo-Soul 9th' + LATCH ON."),
                            ("2. Worship Piano + Warm Pad Ducking", "Load 'Grand Piano' on MAIN, then toggle PAD ON in the top Stage Tools Shelf and select 'SC-55 Warm Pad' at ~34% volume for instant church fill."),
                            ("3. Bass + Keys Split Comping", "Open SPLIT tab: set Lower Zone to 'Acoustic Bass' or 'Synth Bass 1', Split Point C4 (60), Upper Zone to 'Yamaha EOS Pf:Old Roads'."),
                            ("4. Practice with Falling Notes", "Switch back to 'SONG CLIPS & PRACTICE', make sure KEYS is ON, and click 'PRACTICE' on Let It Be, Isn't She Lovely, or Bohemian Rhapsody."),
                        ] {
                            egui::Frame::none()
                                .fill(pal.bg_well)
                                .stroke(Stroke::new(1.0_f32, pal.border))
                                .rounding(6.0)
                                .inner_margin(10.0)
                                .show(ui, |ui| {
                                    ui.label(RichText::new(title).size(13.0).strong().color(pal.blue));
                                    ui.label(RichText::new(body).size(12.0).color(pal.text_primary));
                                });
                            ui.add_space(6.0);
                        }
                    });
                return;
            }

            // Search bar
            ui.horizontal(|ui| {
                ui.add(
                    egui::TextEdit::singleline(&mut self.demo_search)
                        .desired_width(260.0)
                        .hint_text("Search 20 built-in demo songs..."),
                );
                if !self.demo_search.is_empty() && ui.button("Clear").clicked() {
                    self.demo_search.clear();
                }
                if self.demo_practicing && self.demo_playing {
                    ui.label(
                        RichText::new("PRACTICE CANVAS ACTIVE ABOVE PIANO KEYBOARD")
                            .size(11.5)
                            .strong()
                            .color(pal.green),
                    );
                }
            });
            ui.add_space(8.0);

            let q = self.demo_search.to_lowercase();
            let mut action: Option<(usize, bool, bool)> = None; // (idx, play, practice)
            let elapsed_ms = self
                .demo_start_time
                .filter(|_| self.demo_playing)
                .map(|t| t.elapsed().as_secs_f32() * 1000.0)
                .unwrap_or(0.0);

            egui::ScrollArea::vertical()
                .id_salt("demo_song_list_scroll")
                .show(ui, |ui| {
                    for (idx, song) in self.demo_db.songs.iter().enumerate() {
                        if !q.is_empty()
                            && !song.title.to_lowercase().contains(&q)
                            && !song.subtitle.to_lowercase().contains(&q)
                        {
                            continue;
                        }
                        let is_cur = self.demo_playing && self.demo_idx == idx;
                        let prog = if is_cur {
                            (elapsed_ms / song.duration_ms.max(1) as f32).clamp(0.0, 1.0)
                        } else {
                            0.0
                        };

                        egui::Frame::none()
                            .fill(if is_cur { pal.bg_control } else { pal.bg_well })
                            .stroke(Stroke::new(1.0_f32, if is_cur { pal.accent } else { pal.border }))
                            .rounding(6.0)
                            .inner_margin(8.0)
                            .show(ui, |ui| {
                                ui.horizontal(|ui| {
                                    ui.vertical(|ui| {
                                        ui.set_width((ui.available_width() - 320.0).max(200.0));
                                        ui.label(RichText::new(&song.title).size(13.5).strong().color(pal.text_primary));
                                        ui.label(RichText::new(&song.subtitle).size(11.0).color(pal.text_muted));
                                    });

                                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                        let play_lbl = if is_cur && !self.demo_practicing { "■ STOP" } else { "▶ PLAY" };
                                        let pbtn = egui::Button::new(
                                            RichText::new(play_lbl).size(11.5).strong().color(
                                                if is_cur && !self.demo_practicing { Color32::WHITE } else { pal.text_on_accent },
                                            ),
                                        )
                                        .fill(if is_cur && !self.demo_practicing { pal.red } else { pal.accent });
                                        if ui.add_sized(Vec2::new(82.0, 30.0), pbtn).clicked() {
                                            action = Some((idx, !(is_cur && !self.demo_practicing), false));
                                        }

                                        let prac_lbl = if is_cur && self.demo_practicing { "■ EXIT" } else { "🎓 PRACTICE" };
                                        let rbtn = egui::Button::new(
                                            RichText::new(prac_lbl).size(11.5).strong().color(Color32::BLACK),
                                        )
                                        .fill(pal.blue);
                                        if ui.add_sized(Vec2::new(98.0, 30.0), rbtn).clicked() {
                                            action = Some((idx, !(is_cur && self.demo_practicing), true));
                                        }

                                        ui.add(egui::ProgressBar::new(prog).desired_width(110.0));
                                    });
                                });
                            });
                        ui.add_space(4.0);
                    }
                });

            if let Some((idx, start, practice)) = action {
                if start {
                    self.start_demo_song(idx, practice);
                } else {
                    self.stop_demo();
                }
            }
        });
    }

    fn ui_media_player(&mut self, ui: &mut egui::Ui) {
        let pal = StagePalette::from_dark_mode(!self.sunlight_mode);
        let telem = self
            .engine
            .as_ref()
            .map(|e| e.telemetry.snapshot())
            .unwrap_or_default();

        let card = || {
            egui::Frame::none()
                .fill(pal.bg_card)
                .stroke(Stroke::new(1.0_f32, pal.border))
                .rounding(8.0)
                .inner_margin(12.0)
        };

        // Header Bar
        card().show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("LIVE STAGE PLAYER — MEDIA DECK")
                        .size(15.0)
                        .strong()
                        .color(pal.accent),
                );
                if !self.media_status.is_empty() {
                    ui.label(
                        RichText::new(&self.media_status)
                            .size(11.5)
                            .color(pal.green),
                    );
                }
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui
                        .add_sized(
                            Vec2::new(72.0, 28.0),
                            egui::Button::new("CLEAR").fill(pal.red),
                        )
                        .clicked()
                    {
                        if let Some(ref eng) = self.engine {
                            eng.media_stop();
                        }
                        self.playlist.clear();
                        self.playlist_idx = None;
                        self.media_status.clear();
                    }
                    if ui
                        .add_sized(Vec2::new(148.0, 28.0), egui::Button::new("SCAN RECORDINGS"))
                        .clicked()
                    {
                        if let Ok(rd) = std::fs::read_dir(".") {
                            let mut added = 0usize;
                            for e in rd.flatten() {
                                let p = e.path();
                                if let Some(ext) = p.extension().and_then(|s| s.to_str()) {
                                    if matches!(
                                        ext.to_lowercase().as_str(),
                                        "wav" | "mp3" | "flac" | "ogg"
                                    ) && !self.playlist.iter().any(|t| t.path == p)
                                    {
                                        if let Ok(tr) = media_decode::decode_audio_file(&p) {
                                            self.playlist.push(tr);
                                            added += 1;
                                        }
                                    }
                                }
                            }
                            self.media_status = format!("Loaded {added} audio file(s)");
                        }
                    }
                    let add_btn = egui::Button::new(
                        RichText::new("📂 ADD FILES")
                            .size(12.0)
                            .strong()
                            .color(pal.text_on_accent),
                    )
                    .fill(pal.accent);
                    if ui.add_sized(Vec2::new(112.0, 28.0), add_btn).clicked() {
                        if let Some(files) = rfd::FileDialog::new()
                            .add_filter("Audio", &["wav", "mp3", "flac", "ogg"])
                            .pick_files()
                        {
                            let mut added = 0usize;
                            for p in files {
                                match media_decode::decode_audio_file(&p) {
                                    Ok(tr) => {
                                        self.playlist.push(tr);
                                        added += 1;
                                    }
                                    Err(err) => {
                                        self.media_status = format!("Error: {err}");
                                    }
                                }
                            }
                            if added > 0 {
                                self.media_status = format!("Added {added} track(s)");
                                if self.playlist_idx.is_none() {
                                    let last = self.playlist.len() - added;
                                    self.playlist_idx = Some(last);
                                    if let (Some(ref eng), Some(tr)) =
                                        (&self.engine, self.playlist.get(last))
                                    {
                                        eng.media_load(
                                            std::sync::Arc::clone(&tr.pcm),
                                            tr.channels,
                                            tr.sample_rate,
                                        );
                                    }
                                }
                            }
                        }
                    }
                });
            });
        });

        ui.add_space(8.0);

        // Two-Column Deck Body: Left = Waveform + Transport | Right = Playlist
        let mut load_idx: Option<usize> = None;
        ui.columns(2, |cols| {
            cols[0].vertical(|ui| {
                card().show(ui, |ui| {
                    let cur_track = self.playlist_idx.and_then(|i| self.playlist.get(i));
                    let title = cur_track
                        .map(|t| t.name.as_str())
                        .unwrap_or("NO MEDIA LOADED");
                    let ext = cur_track.map(|t| t.ext.as_str()).unwrap_or("—");
                    let dur_sec = cur_track.map(|t| t.duration_sec).unwrap_or(0.0);
                    let total_f = telem.media_total_frames.max(1) as f32;
                    let progress = if cur_track.is_some() {
                        (telem.media_pos_frames as f32 / total_f).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    let cur_sec = progress * dur_sec;

                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new(ext)
                                .monospace()
                                .size(11.0)
                                .strong()
                                .color(pal.blue),
                        );
                        ui.label(
                            RichText::new(title)
                                .size(14.5)
                                .strong()
                                .color(pal.text_primary),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            let fmt =
                                |s: f32| format!("{}:{:02}", (s as u32) / 60, (s as u32) % 60);
                            ui.label(
                                RichText::new(format!("{} / {}", fmt(cur_sec), fmt(dur_sec)))
                                    .monospace()
                                    .size(12.0)
                                    .color(pal.green),
                            );
                        });
                    });
                    ui.add_space(8.0);

                    let peaks = cur_track.map(|t| t.peaks.as_slice()).unwrap_or(&[]);
                    if let Some(seek_frac) = waveform_scrubber(ui, peaks, progress, &pal) {
                        if let Some(ref eng) = self.engine {
                            eng.media_seek((seek_frac * total_f) as usize);
                        }
                    }

                    ui.add_space(10.0);
                    ui.horizontal(|ui| {
                        if ui
                            .add_sized(Vec2::new(48.0, 32.0), egui::Button::new("⏮"))
                            .clicked()
                            && !self.playlist.is_empty()
                        {
                            let cur = self.playlist_idx.unwrap_or(0);
                            load_idx = Some(if cur == 0 {
                                self.playlist.len() - 1
                            } else {
                                cur - 1
                            });
                        }
                        let pp_lbl = if telem.media_playing {
                            "⏸ PAUSE"
                        } else {
                            "▶ PLAY"
                        };
                        let pp_btn = egui::Button::new(
                            RichText::new(pp_lbl)
                                .size(12.5)
                                .strong()
                                .color(pal.text_on_accent),
                        )
                        .fill(if telem.media_playing {
                            pal.accent
                        } else {
                            pal.green
                        });
                        if ui.add_sized(Vec2::new(88.0, 32.0), pp_btn).clicked() {
                            if self.playlist_idx.is_none() && !self.playlist.is_empty() {
                                load_idx = Some(0);
                            } else if let Some(ref eng) = self.engine {
                                eng.media_play_pause(!telem.media_playing);
                            }
                        }
                        if ui
                            .add_sized(Vec2::new(62.0, 32.0), egui::Button::new("⏹ STOP"))
                            .clicked()
                        {
                            if let Some(ref eng) = self.engine {
                                eng.media_stop();
                            }
                        }
                        if ui
                            .add_sized(Vec2::new(48.0, 32.0), egui::Button::new("⏭"))
                            .clicked()
                            && !self.playlist.is_empty()
                        {
                            let cur = self.playlist_idx.unwrap_or(0);
                            load_idx = Some((cur + 1) % self.playlist.len());
                        }
                        let loop_btn =
                            egui::Button::new(RichText::new("🔁 LOOP").size(11.0).strong().color(
                                if self.media_loop {
                                    Color32::BLACK
                                } else {
                                    pal.text_primary
                                },
                            ))
                            .fill(if self.media_loop {
                                pal.blue
                            } else {
                                pal.bg_control
                            });
                        if ui.add_sized(Vec2::new(72.0, 32.0), loop_btn).clicked() {
                            self.media_loop = !self.media_loop;
                            if let Some(ref eng) = self.engine {
                                eng.media_set_loop(self.media_loop);
                            }
                        }
                        if ui
                            .add(egui::Slider::new(&mut self.media_vol, 0.0..=1.2).text("VOL"))
                            .changed()
                        {
                            if let Some(ref eng) = self.engine {
                                eng.media_set_volume(self.media_vol);
                            }
                        }
                    });
                });
            });

            cols[1].vertical(|ui| {
                card().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new(format!("PLAYLIST ({})", self.playlist.len()))
                                .size(13.0)
                                .strong()
                                .color(pal.blue),
                        );
                        ui.add(
                            egui::TextEdit::singleline(&mut self.media_search)
                                .desired_width(180.0)
                                .hint_text("Search tracks..."),
                        );
                    });
                    ui.add_space(6.0);
                    let q = self.media_search.to_lowercase();
                    egui::ScrollArea::vertical()
                        .id_salt("media_playlist_scroll")
                        .show(ui, |ui| {
                            for (i, tr) in self.playlist.iter().enumerate() {
                                if !q.is_empty() && !tr.name.to_lowercase().contains(&q) {
                                    continue;
                                }
                                let active = self.playlist_idx == Some(i);
                                let dur = format!(
                                    "{}:{:02}",
                                    (tr.duration_sec as u32) / 60,
                                    (tr.duration_sec as u32) % 60
                                );
                                let btn = egui::Button::new(
                                    RichText::new(format!("[{}]  {}  ({})", tr.ext, tr.name, dur))
                                        .size(12.0)
                                        .strong()
                                        .color(if active {
                                            pal.text_on_accent
                                        } else {
                                            pal.text_primary
                                        }),
                                )
                                .fill(if active {
                                    pal.accent
                                } else {
                                    pal.bg_well
                                });
                                if ui
                                    .add_sized(Vec2::new(ui.available_width(), 32.0), btn)
                                    .clicked()
                                {
                                    load_idx = Some(i);
                                }
                            }
                        });
                });
            });
        });

        if let Some(i) = load_idx {
            if let (Some(ref eng), Some(tr)) = (&self.engine, self.playlist.get(i)) {
                self.playlist_idx = Some(i);
                eng.media_load(std::sync::Arc::clone(&tr.pcm), tr.channels, tr.sample_rate);
                eng.media_set_loop(self.media_loop);
                eng.media_set_volume(self.media_vol);
            }
        }
    }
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

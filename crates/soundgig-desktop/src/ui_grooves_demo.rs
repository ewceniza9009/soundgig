//! WAV recorder toggle, groove sequencer, and demo station UI.

use super::*;

impl SoundGigApp {
    pub(super) fn toggle_wav_recording(&mut self) {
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

    pub(super) fn stop_demo(&mut self) {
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

    pub(super) fn start_demo_song(&mut self, idx: usize, practice: bool) {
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

    pub(super) fn load_bank_and_trigger(&mut self, bank_id: &str, note: u8) {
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

    pub(super) fn tick_grooves_and_demo(&mut self) {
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

    pub(super) fn ui_grooves(&mut self, ui: &mut egui::Ui) {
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

    pub(super) fn ui_demo_station(&mut self, ui: &mut egui::Ui) {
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
}

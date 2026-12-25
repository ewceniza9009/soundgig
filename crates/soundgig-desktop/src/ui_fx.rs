//! Studio master & insert FX rack UI.

use super::*;

impl SoundGigApp {
    pub(super) fn ui_fx_rack(&mut self, ui: &mut egui::Ui) {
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
}

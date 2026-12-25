//! Drone/scale controls, chord pads, and Kaoss X/Y panel.

use super::*;

impl SoundGigApp {
    pub(super) fn ui_drone_and_scale(&mut self, ui: &mut egui::Ui) {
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

    pub(super) fn ui_pads_and_xy(&mut self, ui: &mut egui::Ui) {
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
}

//! Triton TouchView main browser and Split Console UI.

use super::*;

impl SoundGigApp {
    pub(super) fn ui_main_touchview(&mut self, ui: &mut egui::Ui) {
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

    pub(super) fn ui_split_console(&mut self, ui: &mut egui::Ui) {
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

//! Media Deck (PLAYER tab) UI.

use super::*;

impl SoundGigApp {
    pub(super) fn ui_media_player(&mut self, ui: &mut egui::Ui) {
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

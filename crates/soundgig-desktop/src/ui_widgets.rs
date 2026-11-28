//! Hardware-inspired GPU-rendered pro-audio widgets for SoundGig (`egui`).

use egui::{Color32, Pos2, Rect, Sense, Stroke, Ui, Vec2};

#[derive(Debug, Clone, Copy)]
pub struct StagePalette {
    pub dark: bool,
    #[allow(dead_code)]
    pub bg_app: Color32,
    pub bg_panel: Color32,
    pub bg_card: Color32,
    pub bg_control: Color32,
    pub bg_well: Color32,
    pub border: Color32,
    pub text_primary: Color32,
    pub text_muted: Color32,
    pub accent: Color32,
    pub text_on_accent: Color32,
    pub green: Color32,
    pub red: Color32,
    pub blue: Color32,
    pub purple: Color32,
}

impl StagePalette {
    pub fn from_dark_mode(dark: bool) -> Self {
        if dark {
            Self {
                dark: true,
                bg_app: Color32::from_rgb(11, 13, 19), // #0b0d13
                bg_panel: Color32::from_rgb(20, 23, 34), // #141722
                bg_card: Color32::from_rgb(32, 38, 54), // #202636
                bg_control: Color32::from_rgb(41, 48, 68), // #293044
                bg_well: Color32::from_rgb(7, 9, 14),  // #07090e (OLED)
                border: Color32::from_rgb(56, 65, 88),
                text_primary: Color32::from_rgb(248, 250, 252), // #f8fafc
                text_muted: Color32::from_rgb(148, 163, 184),   // #94a3b8
                accent: Color32::from_rgb(255, 118, 77),        // #ff764d
                text_on_accent: Color32::from_rgb(11, 13, 19),
                green: Color32::from_rgb(0, 245, 155), // #00f59b
                red: Color32::from_rgb(255, 51, 75),   // #ff334b
                blue: Color32::from_rgb(56, 189, 248), // #38bdf8
                purple: Color32::from_rgb(157, 78, 221), // #9d4edd
            }
        } else {
            Self {
                dark: false,
                bg_app: Color32::from_rgb(241, 243, 247),
                bg_panel: Color32::from_rgb(252, 253, 255),
                bg_card: Color32::from_rgb(233, 236, 242),
                bg_control: Color32::from_rgb(220, 225, 234),
                bg_well: Color32::from_rgb(210, 216, 226),
                border: Color32::from_rgb(165, 174, 189),
                text_primary: Color32::from_rgb(15, 18, 24),
                text_muted: Color32::from_rgb(60, 68, 82),
                accent: Color32::from_rgb(196, 118, 0),
                text_on_accent: Color32::WHITE,
                green: Color32::from_rgb(5, 138, 92),
                red: Color32::from_rgb(200, 30, 60),
                blue: Color32::from_rgb(29, 98, 216),
                purple: Color32::from_rgb(126, 34, 206),
            }
        }
    }

    pub fn from_ui(ui: &Ui) -> Self {
        Self::from_dark_mode(ui.visuals().dark_mode)
    }
}

pub fn rotary_knob(
    ui: &mut Ui,
    label: &str,
    value: &mut f32,
    range: std::ops::RangeInclusive<f32>,
    default_val: f32,
    accent: Color32,
    unit: &str,
) -> bool {
    let mut changed = false;
    let min = *range.start();
    let max = *range.end();
    let pal = StagePalette::from_ui(ui);

    ui.allocate_ui_with_layout(
        Vec2::new(82.0, 92.0),
        egui::Layout::top_down(egui::Align::Center),
        |ui| {
            ui.set_width(82.0);
            let size = Vec2::splat(48.0);
            let (rect, response) = ui.allocate_exact_size(size, Sense::click_and_drag());

            if response.double_clicked() {
                *value = default_val;
                changed = true;
            } else if response.dragged() {
                let delta = -response.drag_delta().y;
                let span = max - min;
                *value = (*value + (delta / 130.0) * span).clamp(min, max);
                changed = true;
            }

            let painter = ui.painter_at(rect);
            let center = rect.center();
            let radius = rect.width() * 0.36;

            // Outer ring shadow + anodized cap
            painter.circle_filled(center, radius + 1.5, pal.bg_well);
            painter.circle_filled(center, radius, pal.bg_control);
            painter.circle_stroke(
                center,
                radius,
                Stroke::new(
                    1.2_f32,
                    if response.hovered() || response.dragged() {
                        accent
                    } else {
                        pal.border
                    },
                ),
            );

            // 270-degree sweep (135..405 deg)
            let norm = ((*value - min) / (max - min)).clamp(0.0, 1.0);
            let start_angle = 135.0_f32.to_radians();
            let sweep = 270.0_f32.to_radians();
            let cur_angle = start_angle + norm * sweep;

            // Track arc
            draw_arc(
                &painter,
                center,
                radius + 5.0,
                start_angle,
                start_angle + sweep,
                Stroke::new(2.5_f32, pal.border),
            );
            // Active arc
            if norm > 0.005 {
                draw_arc(
                    &painter,
                    center,
                    radius + 5.0,
                    start_angle,
                    cur_angle,
                    Stroke::new(2.8_f32, accent),
                );
            }

            // Pointer notch
            let p_in = center + Vec2::new(cur_angle.cos(), cur_angle.sin()) * (radius * 0.25);
            let p_out = center + Vec2::new(cur_angle.cos(), cur_angle.sin()) * (radius * 0.84);
            painter.line_segment([p_in, p_out], Stroke::new(2.4_f32, pal.text_primary));

            ui.label(
                egui::RichText::new(label.to_uppercase())
                    .size(10.5)
                    .strong()
                    .color(pal.text_muted),
            );
            let val_str = if max >= 1000.0 && *value >= 1000.0 {
                format!("{:.1}k{unit}", *value / 1000.0)
            } else if (max - min) <= 2.5 {
                format!("{:.2}{unit}", *value)
            } else {
                format!("{:.0}{unit}", *value)
            };
            ui.label(
                egui::RichText::new(val_str)
                    .size(11.5)
                    .monospace()
                    .strong()
                    .color(pal.text_primary),
            );
        },
    );

    changed
}

fn draw_arc(
    painter: &egui::Painter,
    center: Pos2,
    radius: f32,
    start: f32,
    end: f32,
    stroke: Stroke,
) {
    let steps = 24;
    let pts: Vec<Pos2> = (0..=steps)
        .map(|i| {
            let t = i as f32 / steps as f32;
            let a = start + (end - start) * t;
            center + Vec2::new(a.cos(), a.sin()) * radius
        })
        .collect();
    painter.add(egui::Shape::line(pts, stroke));
}

/// Compact 32px silver Triton Realtime Control knob for the top workstation header.
#[allow(clippy::too_many_arguments)]
pub fn compact_knob(
    ui: &mut Ui,
    num_badge: &str,
    label: &str,
    value: &mut f32,
    range: std::ops::RangeInclusive<f32>,
    default_val: f32,
    accent: Color32,
    unit: &str,
) -> bool {
    let mut changed = false;
    let min = *range.start();
    let max = *range.end();
    let pal = StagePalette::from_ui(ui);

    ui.allocate_ui_with_layout(
        Vec2::new(56.0, 62.0),
        egui::Layout::top_down(egui::Align::Center),
        |ui| {
            ui.set_width(56.0);
            ui.label(
                egui::RichText::new(num_badge)
                    .size(9.0)
                    .strong()
                    .color(accent),
            );
            let (rect, response) =
                ui.allocate_exact_size(Vec2::splat(30.0), Sense::click_and_drag());
            if response.double_clicked() {
                *value = default_val;
                changed = true;
            } else if response.dragged() {
                let delta = -response.drag_delta().y;
                *value = (*value + (delta / 120.0) * (max - min)).clamp(min, max);
                changed = true;
            }

            let painter = ui.painter_at(rect);
            let center = rect.center();
            let radius = rect.width() * 0.40;
            painter.circle_filled(center, radius + 1.5, Color32::from_rgb(10, 12, 18));
            painter.circle_filled(center, radius, Color32::from_rgb(38, 46, 64));
            painter.circle_stroke(
                center,
                radius,
                Stroke::new(
                    1.2_f32,
                    if response.hovered() || response.dragged() {
                        accent
                    } else {
                        Color32::from_rgb(70, 82, 108)
                    },
                ),
            );

            let norm = ((*value - min) / (max - min).max(1e-6)).clamp(0.0, 1.0);
            let start_angle = 135.0_f32.to_radians();
            let sweep = 270.0_f32.to_radians();
            let cur_angle = start_angle + norm * sweep;
            draw_arc(
                &painter,
                center,
                radius + 2.5,
                start_angle,
                start_angle + sweep,
                Stroke::new(2.0_f32, pal.border),
            );
            if norm > 0.005 {
                draw_arc(
                    &painter,
                    center,
                    radius + 2.5,
                    start_angle,
                    cur_angle,
                    Stroke::new(2.2_f32, accent),
                );
            }
            let p_in = center + Vec2::new(cur_angle.cos(), cur_angle.sin()) * (radius * 0.25);
            let p_out = center + Vec2::new(cur_angle.cos(), cur_angle.sin()) * (radius * 0.85);
            painter.line_segment([p_in, p_out], Stroke::new(2.0_f32, accent));

            let val_str = if max >= 1000.0 && *value >= 1000.0 {
                format!("{:.1}k", *value / 1000.0)
            } else if (max - min) <= 2.5 {
                format!("{:.2}{unit}", *value)
            } else {
                format!("{:.0}{unit}", *value)
            };
            ui.label(
                egui::RichText::new(label)
                    .size(8.5)
                    .strong()
                    .color(pal.text_muted),
            );
            let _ = response.on_hover_text(format!("{label}: {val_str}"));
        },
    );

    changed
}

/// Hardware-style Triton Bank Selector Card matching studio `.triton-bank-card`.
#[allow(clippy::too_many_arguments)]
pub fn triton_bank_card(
    ui: &mut Ui,
    width: f32,
    tag: &str,
    title: &str,
    subtitle: &str,
    icon_color: Color32,
    active: bool,
    pal: &StagePalette,
) -> egui::Response {
    let height = 38.0;
    let (rect, response) = ui.allocate_exact_size(Vec2::new(width, height), Sense::click());
    if !ui.is_rect_visible(rect) {
        return response;
    }

    let hovered = response.hovered();
    let fill = if active {
        if pal.dark {
            Color32::from_rgb(44, 28, 25)
        } else {
            Color32::from_rgb(255, 237, 224)
        }
    } else if hovered {
        pal.bg_control
    } else if pal.dark {
        Color32::from_rgb(18, 22, 32)
    } else {
        pal.bg_card
    };
    let border = if active {
        Stroke::new(1.3_f32, pal.accent)
    } else if hovered {
        Stroke::new(1.0_f32, pal.border)
    } else {
        Stroke::new(
            1.0_f32,
            if pal.dark {
                Color32::from_rgba_unmultiplied(255, 255, 255, 22)
            } else {
                pal.border
            },
        )
    };

    let painter = ui.painter_at(rect);
    painter.rect(rect, 6.0, fill, border);
    if active {
        let top_bar = Rect::from_min_max(
            Pos2::new(rect.left() + 6.0, rect.top() + 1.0),
            Pos2::new(rect.right() - 6.0, rect.top() + 3.0),
        );
        painter.rect_filled(top_bar, 1.0, pal.accent);
    }

    // Left thumb icon badge
    let thumb = Rect::from_min_size(
        Pos2::new(rect.left() + 6.0, rect.top() + 8.0),
        Vec2::splat(22.0),
    );
    painter.rect(
        thumb,
        4.0,
        if active {
            Color32::from_rgba_unmultiplied(icon_color.r(), icon_color.g(), icon_color.b(), 36)
        } else {
            pal.bg_well
        },
        Stroke::new(1.0_f32, if active { pal.accent } else { pal.border }),
    );
    painter.text(
        thumb.center(),
        egui::Align2::CENTER_CENTER,
        tag,
        egui::FontId::monospace(9.5),
        icon_color,
    );

    let text_x = thumb.right() + 7.0;
    let text_clip = Rect::from_min_max(
        Pos2::new(text_x, rect.top() + 2.0),
        Pos2::new((rect.right() - 5.0).max(text_x + 8.0), rect.bottom() - 2.0),
    );
    let tp = ui.painter_at(text_clip);
    tp.text(
        Pos2::new(text_x, rect.top() + 7.0),
        egui::Align2::LEFT_TOP,
        title,
        egui::FontId::proportional(10.5),
        pal.text_primary,
    );
    tp.text(
        Pos2::new(text_x, rect.top() + 21.0),
        egui::Align2::LEFT_TOP,
        subtitle,
        egui::FontId::proportional(9.0),
        if active { pal.accent } else { pal.text_muted },
    );

    response
}

pub fn stereo_led_meter(ui: &mut Ui, peak_l: f32, peak_r: f32, width: f32, height: f32) {
    let pal = StagePalette::from_ui(ui);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(width, height), Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect_filled(rect, 3.0, pal.bg_well);
    painter.rect_stroke(rect, 3.0, Stroke::new(1.0_f32, pal.border));

    let segs = 12;
    let col_w = (rect.width() - 6.0) * 0.5;
    for (ch, peak) in [(0, peak_l), (1, peak_r)] {
        let x0 = rect.left() + 2.5 + ch as f32 * (col_w + 1.0);
        let db = if peak > 1e-5 {
            20.0 * peak.log10()
        } else {
            -60.0
        };
        let norm = ((db + 48.0) / 48.0).clamp(0.0, 1.0);
        let lit = (norm * segs as f32).round() as usize;

        let seg_h = (rect.height() - 4.0) / segs as f32;
        for s in 0..segs {
            let y_bot = rect.bottom() - 2.0 - s as f32 * seg_h;
            let seg_rect = Rect::from_min_max(
                Pos2::new(x0, y_bot - seg_h + 1.2),
                Pos2::new(x0 + col_w, y_bot),
            );
            let color = if s < lit {
                if s >= segs - 2 {
                    Color32::from_rgb(239, 68, 68)
                } else if s >= segs - 4 {
                    Color32::from_rgb(229, 160, 13)
                } else {
                    Color32::from_rgb(34, 197, 94)
                }
            } else {
                pal.bg_card
            };
            painter.rect_filled(seg_rect, 1.0, color);
        }
    }
}

pub fn vertical_fader(
    ui: &mut Ui,
    value: &mut f32,
    range: std::ops::RangeInclusive<f32>,
    accent: Color32,
    height: f32,
) -> bool {
    let mut changed = false;
    let min = *range.start();
    let max = *range.end();
    let pal = StagePalette::from_ui(ui);
    let (rect, response) = ui.allocate_exact_size(Vec2::new(56.0, height), Sense::click_and_drag());

    if response.double_clicked() {
        *value = 0.85;
        changed = true;
    } else if response.dragged() || response.clicked() {
        if let Some(pos) = response.interact_pointer_pos() {
            let norm = 1.0 - ((pos.y - rect.top()) / rect.height()).clamp(0.0, 1.0);
            *value = min + norm * (max - min);
            changed = true;
        }
    }

    let painter = ui.painter_at(rect);
    let slot_x = rect.center().x + 6.0;
    let track = Rect::from_center_size(
        Pos2::new(slot_x, rect.center().y),
        Vec2::new(6.0, rect.height() - 14.0),
    );
    painter.rect_filled(track, 3.0, pal.bg_well);
    painter.rect_stroke(track, 3.0, Stroke::new(1.0_f32, pal.border));

    // Console dB tick marks on left of fader track
    for i in 0..=6 {
        let t = i as f32 / 6.0;
        let ty = track.top() + t * track.height();
        let tick_w = if i == 1 || i == 6 { 7.0 } else { 4.0 };
        painter.line_segment(
            [
                Pos2::new(track.left() - 4.0 - tick_w, ty),
                Pos2::new(track.left() - 4.0, ty),
            ],
            Stroke::new(1.0_f32, pal.text_muted),
        );
    }

    let norm = ((*value - min) / (max - min)).clamp(0.0, 1.0);
    let fill_top = track.bottom() - norm * track.height();
    let active_track = Rect::from_min_max(
        Pos2::new(track.left() + 1.0, fill_top),
        Pos2::new(track.right() - 1.0, track.bottom()),
    );
    painter.rect_filled(active_track, 2.0, accent);

    // Sculpted console fader cap
    let thumb = Rect::from_center_size(Pos2::new(slot_x, fill_top), Vec2::new(28.0, 16.0));
    painter.rect_filled(thumb, 3.0, pal.bg_control);
    painter.rect_stroke(thumb, 3.0, Stroke::new(1.2_f32, pal.border));
    painter.line_segment(
        [
            Pos2::new(thumb.left() + 4.0, thumb.center().y),
            Pos2::new(thumb.right() - 4.0, thumb.center().y),
        ],
        Stroke::new(2.0_f32, pal.text_primary),
    );

    changed
}

pub struct ZoneOverlay {
    pub key_low: u8,
    pub key_high: u8,
    pub color: Color32,
}

/// Interactive concert piano keyboard with zoom range, zone overlays, vertical velocity, and optional QWERTY labels.
#[allow(clippy::too_many_arguments)]
pub fn piano_keyboard(
    ui: &mut Ui,
    active_notes: &mut [bool; 128],
    zones: &[ZoneOverlay],
    gliss_note: &mut Option<u8>,
    key_range: (u8, u8),
    show_qwerty: bool,
    qwerty_octave: i8,
    default_vel: u8,
    on_note_on: &mut dyn FnMut(u8, u8),
    on_note_off: &mut dyn FnMut(u8),
) {
    let start_midi = key_range.0.clamp(21, 96);
    let end_midi = key_range.1.clamp(start_midi + 12, 108);
    let avail_w = ui.available_width().max(320.0);
    let zone_h = if zones.is_empty() { 0.0 } else { 12.0 };
    let felt_h = 3.0;
    let key_h = 104.0;
    let (full_rect, response) = ui.allocate_exact_size(
        Vec2::new(avail_w, zone_h + felt_h + key_h),
        Sense::click_and_drag(),
    );

    let painter = ui.painter_at(full_rect);

    let white_notes: Vec<u8> = (start_midi..=end_midi)
        .filter(|&n| !is_black_key(n))
        .collect();
    let white_w = full_rect.width() / white_notes.len().max(1) as f32;

    if !zones.is_empty() {
        let bar_area = Rect::from_min_max(
            full_rect.min,
            Pos2::new(full_rect.right(), full_rect.top() + zone_h - 1.0),
        );
        painter.rect_filled(bar_area, 2.0, Color32::from_rgb(12, 14, 19));
        for (idx, z) in zones.iter().enumerate() {
            let x0 = note_to_x(
                z.key_low.clamp(start_midi, end_midi),
                &white_notes,
                full_rect.left(),
                white_w,
            );
            let x1 = note_to_x(
                z.key_high.clamp(start_midi, end_midi),
                &white_notes,
                full_rect.left(),
                white_w,
            ) + white_w;
            let row_h = ((zone_h - 2.0) / zones.len().max(1) as f32).max(2.0);
            let r = Rect::from_min_max(
                Pos2::new(x0, bar_area.top() + idx as f32 * row_h + 0.5),
                Pos2::new(x1.max(x0 + 4.0), bar_area.top() + (idx + 1) as f32 * row_h),
            );
            painter.rect_filled(r, 1.5, z.color);
        }
    }

    // Crimson felt rail above the piano keybed (authentic concert grand strip)
    let felt_top = full_rect.top() + zone_h;
    painter.rect_filled(
        Rect::from_min_max(
            Pos2::new(full_rect.left(), felt_top),
            Pos2::new(full_rect.right(), felt_top + felt_h),
        ),
        0.0,
        Color32::from_rgb(153, 27, 27),
    );

    let keys_top = felt_top + felt_h;
    let keys_rect = Rect::from_min_max(Pos2::new(full_rect.left(), keys_top), full_rect.max);

    let qwerty_base = (qwerty_octave as i32 + 1) * 12;
    let qwerty_label_for = |note: u8| -> Option<&'static str> {
        if !show_qwerty {
            return None;
        }
        let off = note as i32 - qwerty_base;
        match off {
            0 => Some("Z"),
            1 => Some("S"),
            2 => Some("X"),
            3 => Some("D"),
            4 => Some("C"),
            5 => Some("V"),
            6 => Some("G"),
            7 => Some("B"),
            8 => Some("H"),
            9 => Some("N"),
            10 => Some("J"),
            11 => Some("M"),
            12 => Some("Q"),
            13 => Some("2"),
            14 => Some("W"),
            15 => Some("3"),
            16 => Some("E"),
            17 => Some("R"),
            18 => Some("5"),
            19 => Some("T"),
            20 => Some("6"),
            21 => Some("Y"),
            22 => Some("7"),
            23 => Some("U"),
            24 => Some("I"),
            _ => None,
        }
    };

    let mut white_rects = Vec::with_capacity(52);
    for (i, &note) in white_notes.iter().enumerate() {
        let x = keys_rect.left() + i as f32 * white_w;
        let r = Rect::from_min_max(
            Pos2::new(x, keys_rect.top()),
            Pos2::new(x + white_w - 1.0, keys_rect.bottom()),
        );
        let active = active_notes[note as usize];
        let fill = if active {
            Color32::from_rgb(255, 138, 76)
        } else {
            Color32::from_rgb(241, 245, 249)
        };
        painter.rect_filled(r, 2.0, fill);
        // Subtle 3D bottom ivory bevel lip
        let lip = Rect::from_min_max(Pos2::new(r.left(), r.bottom() - 4.0), r.max);
        painter.rect_filled(
            lip,
            1.5,
            if active {
                Color32::from_rgb(234, 88, 12)
            } else {
                Color32::from_rgb(203, 213, 225)
            },
        );

        if let Some(q_lbl) = qwerty_label_for(note) {
            if white_w >= 14.0 {
                painter.text(
                    Pos2::new(r.center().x, r.bottom() - 21.0),
                    egui::Align2::CENTER_CENTER,
                    q_lbl,
                    egui::FontId::monospace(9.5),
                    if active {
                        Color32::BLACK
                    } else {
                        Color32::from_rgb(234, 88, 12)
                    },
                );
            }
        }

        if note % 12 == 0 {
            painter.text(
                Pos2::new(r.center().x, r.bottom() - 10.0),
                egui::Align2::CENTER_CENTER,
                format!("C{}", (note as i32 / 12) - 1),
                egui::FontId::proportional(9.5),
                if active {
                    Color32::BLACK
                } else {
                    Color32::from_rgb(71, 85, 105)
                },
            );
        }
        white_rects.push((note, r));
    }

    let mut black_rects = Vec::with_capacity(36);
    for (i, &wnote) in white_notes.iter().enumerate() {
        let next_note = wnote + 1;
        if next_note <= end_midi && is_black_key(next_note) {
            let x = keys_rect.left() + (i as f32 + 0.66) * white_w;
            let bw = (white_w * 0.66).max(6.0);
            let r = Rect::from_min_max(
                Pos2::new(x, keys_rect.top()),
                Pos2::new(x + bw, keys_rect.top() + key_h * 0.60),
            );
            let active = active_notes[next_note as usize];
            let fill = if active {
                Color32::from_rgb(255, 118, 77)
            } else {
                Color32::from_rgb(18, 21, 29)
            };
            painter.rect_filled(r, 2.0, fill);
            painter.rect_stroke(
                r,
                2.0,
                Stroke::new(
                    1.0_f32,
                    if active {
                        Color32::from_rgb(251, 191, 36)
                    } else {
                        Color32::from_rgb(48, 56, 72)
                    },
                ),
            );
            if let Some(q_lbl) = qwerty_label_for(next_note) {
                if bw >= 11.0 {
                    painter.text(
                        Pos2::new(r.center().x, r.bottom() - 9.0),
                        egui::Align2::CENTER_CENTER,
                        q_lbl,
                        egui::FontId::monospace(8.5),
                        if active {
                            Color32::BLACK
                        } else {
                            Color32::from_rgb(245, 158, 11)
                        },
                    );
                }
            }
            black_rects.push((next_note, r));
        }
    }

    let pointer_down = ui.input(|i| i.pointer.primary_down());
    let hovered_hit = if pointer_down {
        response.interact_pointer_pos().and_then(|pos| {
            black_rects
                .iter()
                .find(|(_, r)| r.contains(pos))
                .or_else(|| white_rects.iter().find(|(_, r)| r.contains(pos)))
                .map(|(n, r)| {
                    // Vertical strike velocity (top = softer touch, bottom = punchier)
                    let y_norm = ((pos.y - r.top()) / r.height().max(1.0)).clamp(0.0, 1.0);
                    let vel_base = (default_vel as f32) * (0.72 + 0.35 * y_norm);
                    (*n, vel_base.clamp(30.0, 127.0) as u8)
                })
        })
    } else {
        None
    };

    match (*gliss_note, hovered_hit) {
        (Some(prev), Some((cur, vel))) if prev != cur => {
            active_notes[prev as usize] = false;
            on_note_off(prev);
            active_notes[cur as usize] = true;
            on_note_on(cur, vel);
            *gliss_note = Some(cur);
        }
        (None, Some((cur, vel))) => {
            active_notes[cur as usize] = true;
            on_note_on(cur, vel);
            *gliss_note = Some(cur);
        }
        (Some(prev), None) => {
            active_notes[prev as usize] = false;
            on_note_off(prev);
            *gliss_note = None;
        }
        _ => {}
    }

    let _ = response;
}

pub fn is_black_key(note: u8) -> bool {
    matches!(note % 12, 1 | 3 | 6 | 8 | 10)
}

fn note_to_x(note: u8, white_notes: &[u8], left: f32, white_w: f32) -> f32 {
    let target = if is_black_key(note) { note - 1 } else { note };
    let idx = white_notes
        .iter()
        .position(|&n| n >= target)
        .unwrap_or(white_notes.len().saturating_sub(1));
    left + idx as f32 * white_w
}

/// Hardware-style Triton TouchView single-row program cell matching studio `.triton-prog-cell`.
#[allow(clippy::too_many_arguments)]
pub fn program_cell(
    ui: &mut Ui,
    width: f32,
    bank_code: &str,
    num: &str,
    name: &str,
    category: &str,
    selected: bool,
    is_fav: bool,
    pal: &StagePalette,
) -> egui::Response {
    let height = 34.0;
    let (rect, response) = ui.allocate_exact_size(Vec2::new(width, height), Sense::click());
    if !ui.is_rect_visible(rect) {
        return response;
    }

    let hovered = response.hovered();
    let fill = if selected {
        if pal.dark {
            Color32::from_rgb(56, 33, 28)
        } else {
            Color32::from_rgb(255, 237, 224)
        }
    } else if hovered {
        Color32::from_rgb(30, 37, 52)
    } else if pal.dark {
        Color32::from_rgb(18, 22, 32)
    } else {
        pal.bg_card
    };

    let border = if selected {
        Stroke::new(1.3_f32, pal.accent)
    } else if hovered {
        Stroke::new(1.0_f32, pal.blue)
    } else {
        Stroke::new(1.0_f32, Color32::from_rgba_unmultiplied(255, 255, 255, 20))
    };

    let painter = ui.painter_at(rect);
    painter.rect(rect, 5.0, fill, border);

    if selected {
        let bar = Rect::from_min_max(rect.min, Pos2::new(rect.min.x + 3.0, rect.max.y));
        painter.rect_filled(bar, 1.5, pal.accent);
    }

    let cy = rect.center().y;
    let mut x = rect.min.x + 9.0;

    // Bank code tag (muted)
    painter.text(
        Pos2::new(x, cy),
        egui::Align2::LEFT_CENTER,
        bank_code,
        egui::FontId::proportional(9.5),
        if selected { pal.accent } else { pal.text_muted },
    );
    x += (bank_code.len() as f32 * 5.2).max(28.0) + 6.0;

    // Program number in amber monospace
    painter.text(
        Pos2::new(x, cy),
        egui::Align2::LEFT_CENTER,
        num,
        egui::FontId::monospace(10.5),
        if selected { Color32::WHITE } else { pal.accent },
    );
    x += (num.len() as f32 * 6.5).max(22.0) + 6.0;

    // Reserve right edge for favorite badge + active LED
    let right_pad = if is_fav { 30.0 } else { 20.0 };
    let name_rect = Rect::from_min_max(
        Pos2::new(x, rect.top() + 2.0),
        Pos2::new((rect.max.x - right_pad).max(x + 20.0), rect.bottom() - 2.0),
    );
    let name_painter = ui.painter_at(name_rect);
    name_painter.text(
        Pos2::new(x, cy),
        egui::Align2::LEFT_CENTER,
        name,
        egui::FontId::proportional(11.5),
        pal.text_primary,
    );

    if is_fav {
        painter.text(
            Pos2::new(rect.max.x - 21.0, cy),
            egui::Align2::CENTER_CENTER,
            "★",
            egui::FontId::proportional(11.0),
            Color32::from_rgb(250, 204, 21),
        );
    }

    // Clean hardware active LED indicator on right edge
    painter.circle_filled(
        Pos2::new(rect.max.x - 10.0, cy),
        if selected { 3.5 } else { 2.2 },
        if selected {
            pal.green
        } else if hovered {
            pal.blue
        } else {
            Color32::from_rgba_unmultiplied(148, 163, 184, 50)
        },
    );

    response.on_hover_text(format!(
        "{num} {name}\nCategory: {category}\nRight-click to {} Favorite",
        if is_fav { "remove" } else { "add" }
    ))
}

/// Hardware-style vertical PITCH / MOD roller wheel with fixed width so it never crowds the piano keybed.
#[allow(clippy::too_many_arguments)]
pub fn pitch_mod_wheel(
    ui: &mut Ui,
    label: &str,
    badge_text: &str,
    value: &mut f32,
    range: std::ops::RangeInclusive<f32>,
    spring_reset: bool,
    default_val: f32,
    accent: Color32,
    pal: &StagePalette,
) -> bool {
    let mut changed = false;
    let min = *range.start();
    let max = *range.end();
    ui.allocate_ui_with_layout(
        Vec2::new(42.0, 112.0),
        egui::Layout::top_down(egui::Align::Center),
        |ui| {
            ui.set_width(42.0);
            ui.label(
                egui::RichText::new(label)
                    .size(9.0)
                    .strong()
                    .color(pal.text_muted),
            );
            let (rect, resp) =
                ui.allocate_exact_size(Vec2::new(28.0, 74.0), Sense::click_and_drag());
            if resp.dragged() {
                let delta = -resp.drag_delta().y / rect.height().max(1.0);
                *value = (*value + delta * (max - min)).clamp(min, max);
                changed = true;
            }
            if resp.double_clicked() || (spring_reset && resp.drag_stopped()) {
                *value = default_val;
                changed = true;
            }
            let norm = ((*value - min) / (max - min).max(1e-6)).clamp(0.0, 1.0);
            let painter = ui.painter_at(rect);
            painter.rect(rect, 4.0, pal.bg_well, Stroke::new(1.0_f32, pal.border));
            if spring_reset {
                painter.line_segment(
                    [
                        Pos2::new(rect.left() + 2.0, rect.center().y),
                        Pos2::new(rect.right() - 2.0, rect.center().y),
                    ],
                    Stroke::new(1.0_f32, Color32::from_rgb(71, 85, 105)),
                );
            }
            let y = rect.bottom() - 10.0 - norm * (rect.height() - 20.0);
            let thumb =
                Rect::from_center_size(Pos2::new(rect.center().x, y), Vec2::new(22.0, 16.0));
            painter.rect(thumb, 2.0, pal.bg_card, Stroke::new(1.0_f32, accent));
            // Ribbed roller grip lines
            for dy in [-4.0_f32, 0.0, 4.0] {
                painter.line_segment(
                    [
                        Pos2::new(thumb.left() + 3.0, thumb.center().y + dy),
                        Pos2::new(thumb.right() - 3.0, thumb.center().y + dy),
                    ],
                    Stroke::new(if dy == 0.0 { 2.0_f32 } else { 1.0_f32 }, accent),
                );
            }
            ui.label(
                egui::RichText::new(badge_text)
                    .monospace()
                    .size(8.5)
                    .color(accent),
            );
        },
    );
    changed
}

/// GPU-rendered Synthesia falling-note piano tutor aligned to the 88-key bed.
pub fn piano_tutor_canvas(
    ui: &mut Ui,
    events: &[(u32, u8, u32)],
    elapsed_ms: f32,
    pal: &StagePalette,
) {
    let avail_w = ui.available_width().max(400.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(avail_w, 130.0), Sense::hover());
    if !ui.is_rect_visible(rect) {
        return;
    }
    let painter = ui.painter_at(rect);
    painter.rect(
        rect,
        6.0,
        Color32::from_rgb(7, 9, 14),
        Stroke::new(1.0_f32, pal.accent),
    );

    let white_notes: Vec<u8> = (21..=108).filter(|&n| !is_black_key(n)).collect();
    let white_w = rect.width() / white_notes.len() as f32;
    let lookahead_ms = 2600.0_f32;

    // Subtle octave grid lines (C notes)
    for (i, &n) in white_notes.iter().enumerate() {
        if n % 12 == 0 {
            let x = rect.left() + i as f32 * white_w;
            painter.line_segment(
                [Pos2::new(x, rect.top()), Pos2::new(x, rect.bottom())],
                Stroke::new(1.0_f32, Color32::from_rgb(26, 32, 46)),
            );
        }
    }

    for &(t_ms, note, dur_ms) in events {
        let start = t_ms as f32;
        let end = start + (dur_ms.max(80)) as f32;
        if end < elapsed_ms - 80.0 || start > elapsed_ms + lookahead_ms {
            continue;
        }
        let n = note.clamp(21, 108);
        let black = is_black_key(n);
        let x0 = if black {
            note_to_x(n, &white_notes, rect.left(), white_w) + white_w * 0.65
        } else {
            note_to_x(n, &white_notes, rect.left(), white_w) + 1.0
        };
        let w = if black {
            (white_w * 0.62).max(3.0)
        } else {
            (white_w - 2.0).max(4.0)
        };

        let y_bot = rect.bottom() - ((start - elapsed_ms) / lookahead_ms) * rect.height();
        let y_top = rect.bottom() - ((end - elapsed_ms) / lookahead_ms) * rect.height();
        let clamped_top = y_top.clamp(rect.top(), rect.bottom());
        let clamped_bot = y_bot.clamp(rect.top(), rect.bottom());
        if clamped_bot <= clamped_top + 1.0 {
            continue;
        }
        let is_now = elapsed_ms >= start && elapsed_ms <= end;
        let color = if is_now {
            pal.green
        } else if black {
            pal.blue
        } else {
            pal.accent
        };
        painter.rect_filled(
            Rect::from_min_max(Pos2::new(x0, clamped_top), Pos2::new(x0 + w, clamped_bot)),
            2.5,
            color,
        );
    }

    // Strike line near bottom
    painter.line_segment(
        [
            Pos2::new(rect.left(), rect.bottom() - 2.0),
            Pos2::new(rect.right(), rect.bottom() - 2.0),
        ],
        Stroke::new(2.0_f32, pal.green),
    );
}

/// GPU-rendered OLED waveform display with click/drag seek scrubbing (`0.0..=1.0`).
pub fn waveform_scrubber(
    ui: &mut Ui,
    peaks: &[f32],
    progress: f32,
    pal: &StagePalette,
) -> Option<f32> {
    let avail_w = ui.available_width().max(260.0);
    let (rect, resp) = ui.allocate_exact_size(Vec2::new(avail_w, 120.0), Sense::click_and_drag());
    let mut seek = None;
    if resp.clicked() || resp.dragged() {
        if let Some(pos) = resp.interact_pointer_pos() {
            seek = Some(((pos.x - rect.left()) / rect.width().max(1.0)).clamp(0.0, 1.0));
        }
    }
    if !ui.is_rect_visible(rect) {
        return seek;
    }

    let painter = ui.painter_at(rect);
    painter.rect(
        rect,
        6.0,
        Color32::from_rgb(7, 9, 14),
        Stroke::new(1.0_f32, pal.border),
    );

    let mid_y = rect.center().y;
    let max_half = rect.height() * 0.44;
    if peaks.is_empty() {
        painter.text(
            rect.center(),
            egui::Align2::CENTER_CENTER,
            "NO MEDIA LOADED — CLICK 'ADD FILES' OR 'SCAN RECORDINGS'",
            egui::FontId::monospace(11.5),
            pal.text_muted,
        );
        return seek;
    }

    let n = peaks.len();
    let step_x = rect.width() / n as f32;
    let bar_w = (step_x * 0.65).max(1.5);
    let prog_x = rect.left() + progress.clamp(0.0, 1.0) * rect.width();

    for (i, &pk) in peaks.iter().enumerate() {
        let x = rect.left() + (i as f32 + 0.15) * step_x;
        let h = (pk * max_half).max(2.0);
        let played = x <= prog_x;
        let color = if played { pal.accent } else { pal.blue };
        painter.rect_filled(
            Rect::from_min_max(Pos2::new(x, mid_y - h), Pos2::new(x + bar_w, mid_y + h)),
            1.0,
            color,
        );
    }

    painter.line_segment(
        [
            Pos2::new(prog_x, rect.top()),
            Pos2::new(prog_x, rect.bottom()),
        ],
        Stroke::new(2.0_f32, pal.green),
    );

    seek
}

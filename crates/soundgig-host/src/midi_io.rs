//! Native `midir` USB/Hardware MIDI input manager with Running Status, hotplug, & error surfacing.

use midir::{Ignore, MidiInput, MidiInputConnection};
use soundgig_core::EngineHandle;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

/// Lock-free MIDI-to-UI state notifications (updated on MIDI thread, polled on UI thread).
#[derive(Default)]
pub struct MidiUiFeedback {
    /// -1 = unchanged, 0 = sustain off, 1 = sustain on
    pub sustain_event: AtomicI32,
    /// -1 = unchanged, 0..127 = incoming MIDI Program Change
    pub program_change: AtomicI32,
    /// f32 bits of last hardware Mod Wheel (CC1), or u32::MAX if unchanged
    pub mod_wheel_bits: AtomicU32,
    /// f32 bits of last hardware Pitch Bend semitones, or u32::MAX if unchanged
    pub pitch_bend_bits: AtomicU32,
    /// Queued `(cc_number, cc_value)` events for MIDI Learn & custom CC bindings
    pub cc_events: Mutex<Vec<(u8, u8)>>,
}

impl MidiUiFeedback {
    pub fn new() -> Self {
        Self {
            sustain_event: AtomicI32::new(-1),
            program_change: AtomicI32::new(-1),
            mod_wheel_bits: AtomicU32::new(u32::MAX),
            pitch_bend_bits: AtomicU32::new(u32::MAX),
            cc_events: Mutex::new(Vec::with_capacity(32)),
        }
    }

    pub fn push_cc(&self, cc: u8, val: u8) {
        if let Ok(mut q) = self.cc_events.try_lock() {
            if q.len() < 128 {
                q.push((cc, val));
            }
        }
    }

    pub fn drain_ccs(&self) -> Vec<(u8, u8)> {
        if let Ok(mut q) = self.cc_events.try_lock() {
            if !q.is_empty() {
                return std::mem::take(&mut *q);
            }
        }
        Vec::new()
    }
}

pub struct MidiManager {
    _conn: Option<MidiInputConnection<()>>,
    pub connected_name: String,
    pub available_ports: Vec<String>,
    pub activity_pulse: Arc<AtomicBool>,
    pub feedback: Arc<MidiUiFeedback>,
    pub last_error: Option<String>,
}

impl MidiManager {
    pub fn list_ports() -> Vec<String> {
        let Ok(midi_in) = MidiInput::new("SoundGig-Probe") else {
            return Vec::new();
        };
        midi_in
            .ports()
            .iter()
            .filter_map(|p| midi_in.port_name(p).ok())
            .collect()
    }

    pub fn is_connected(&self) -> bool {
        self._conn.is_some()
    }

    /// Re-scans USB/hardware MIDI ports and automatically reconnects if devices were
    /// plugged in or unplugged since the last check. Returns `true` if connection state changed.
    pub fn check_hotplug(&mut self, preferred_port: Option<&str>, engine: EngineHandle) -> bool {
        let current_ports = Self::list_ports();
        if current_ports == self.available_ports {
            return false;
        }
        let still_present = self.is_connected() && current_ports.contains(&self.connected_name);
        if still_present {
            self.available_ports = current_ports;
            return false;
        }
        log::info!(
            "MIDI hotplug change detected ({} -> {} ports); reconnecting",
            self.available_ports.len(),
            current_ports.len()
        );
        *self = Self::connect(preferred_port, engine);
        true
    }

    pub fn connect(preferred_port: Option<&str>, engine: EngineHandle) -> Self {
        let activity_pulse = Arc::new(AtomicBool::new(false));
        let feedback = Arc::new(MidiUiFeedback::new());
        let mut midi_in = match MidiInput::new("SoundGig-MIDI") {
            Ok(m) => m,
            Err(e) => {
                let msg = format!("MIDI init failed: {e}");
                log::warn!("{msg}");
                return Self {
                    _conn: None,
                    connected_name: "MIDI Init Failed".into(),
                    available_ports: Vec::new(),
                    activity_pulse,
                    feedback,
                    last_error: Some(msg),
                };
            }
        };
        midi_in.ignore(Ignore::None);

        let ports = midi_in.ports();
        let available_ports: Vec<String> = ports
            .iter()
            .filter_map(|p| midi_in.port_name(p).ok())
            .collect();

        if ports.is_empty() {
            return Self {
                _conn: None,
                connected_name: "No MIDI Device".into(),
                available_ports,
                activity_pulse,
                feedback,
                last_error: None,
            };
        }

        let target_idx = preferred_port
            .and_then(|name| available_ports.iter().position(|p| p == name))
            .unwrap_or(0);
        let port = &ports[target_idx];
        let port_name = available_ports
            .get(target_idx)
            .cloned()
            .unwrap_or_else(|| "MIDI Input".into());

        let pulse_rt = Arc::clone(&activity_pulse);
        let fb_rt = Arc::clone(&feedback);
        let connect_res = midi_in.connect(
            port,
            "soundgig-in",
            move |_stamp, msg, _| {
                if msg.is_empty() {
                    return;
                }
                pulse_rt.store(true, Ordering::Relaxed);
                let status = msg[0] & 0xF0;
                match status {
                    0x90 if msg.len() >= 3 => {
                        let note = msg[1] & 0x7F;
                        let vel = msg[2] & 0x7F;
                        if vel == 0 {
                            engine.note_off(note);
                        } else {
                            engine.note_on(note, vel);
                        }
                    }
                    0x80 if msg.len() >= 3 => {
                        let note = msg[1] & 0x7F;
                        engine.note_off(note);
                    }
                    0xB0 if msg.len() >= 3 => {
                        let cc = msg[1] & 0x7F;
                        let val = msg[2] & 0x7F;
                        let norm = val as f32 / 127.0;
                        fb_rt.push_cc(cc, val);
                        match cc {
                            1 => {
                                engine.mod_wheel(norm);
                                fb_rt
                                    .mod_wheel_bits
                                    .store(norm.to_bits(), Ordering::Relaxed);
                            }
                            7 | 11 => {
                                engine.expression(norm);
                            }
                            64 => {
                                let down = val >= 64;
                                engine.sustain(down);
                                fb_rt
                                    .sustain_event
                                    .store(if down { 1 } else { 0 }, Ordering::Relaxed);
                            }
                            66 => {
                                engine.sostenuto(val >= 64);
                            }
                            67 => {
                                engine.soft_pedal(val >= 64);
                            }
                            74 => {
                                let scale = 0.25 + norm * 1.5;
                                engine.filter_cutoff_scale(scale);
                            }
                            120 | 123 => {
                                engine.panic();
                            }
                            _ => {}
                        }
                    }
                    0xC0 if msg.len() >= 2 => {
                        let prog = (msg[1] & 0x7F) as i32;
                        fb_rt.program_change.store(prog, Ordering::Relaxed);
                    }
                    0xE0 if msg.len() >= 3 => {
                        let lsb = (msg[1] & 0x7F) as i32;
                        let msb = (msg[2] & 0x7F) as i32;
                        let raw = ((msb << 7) | lsb) - 8192;
                        let semitones = (raw as f32 / 8192.0) * 2.0;
                        engine.pitch_bend(semitones);
                        fb_rt
                            .pitch_bend_bits
                            .store(semitones.to_bits(), Ordering::Relaxed);
                    }
                    _ => {}
                }
            },
            (),
        );

        match connect_res {
            Ok(conn) => Self {
                _conn: Some(conn),
                connected_name: port_name,
                available_ports,
                activity_pulse,
                feedback,
                last_error: None,
            },
            Err(e) => {
                let msg = format!("Failed to open MIDI port '{port_name}': {e}");
                log::warn!("{msg}");
                Self {
                    _conn: None,
                    connected_name: "No MIDI Device".into(),
                    available_ports,
                    activity_pulse,
                    feedback,
                    last_error: Some(msg),
                }
            }
        }
    }
}

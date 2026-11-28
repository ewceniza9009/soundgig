//! Native `midir` USB/Hardware MIDI input manager with MIDI 1.0 Running Status,
//! interleaved System Real-Time handling, lock-free RT dispatch, hotplug, & error surfacing.

use midir::{Ignore, MidiInput, MidiInputConnection};
use soundgig_core::{rtrb::Producer, EngineCommand, EngineHandle};
use std::sync::atomic::{
    AtomicBool, AtomicI32, AtomicU16, AtomicU32, AtomicU64, AtomicUsize, Ordering,
};
use std::sync::{Arc, Mutex, Weak};

const CC_RING_CAP: usize = 128;

/// Lock-free MIDI-to-UI state notifications (updated on MIDI thread with zero locks or allocations,
/// polled on UI thread).
pub struct MidiUiFeedback {
    /// -1 = unchanged, 0 = sustain off, 1 = sustain on
    pub sustain_event: AtomicI32,
    /// -1 = unchanged, 0..127 = incoming MIDI Program Change
    pub program_change: AtomicI32,
    /// f32 bits of last hardware Mod Wheel (CC1), or u32::MAX if unchanged
    pub mod_wheel_bits: AtomicU32,
    /// f32 bits of last hardware Pitch Bend semitones, or u32::MAX if unchanged
    pub pitch_bend_bits: AtomicU32,
    /// f32 bits of last Channel Pressure / Poly Aftertouch (0.0..=1.0), or u32::MAX if unchanged
    pub aftertouch_bits: AtomicU32,
    /// Count of System Real-Time bytes received (0xF8..=0xFF)
    pub realtime_count: AtomicU64,
    /// Lock-free SPSC ring buffer for `(cc_number, cc_value)` packed as `(cc << 8) | val`.
    cc_ring: [AtomicU16; CC_RING_CAP],
    cc_head: AtomicUsize,
    cc_tail: AtomicUsize,
}

impl Default for MidiUiFeedback {
    fn default() -> Self {
        Self::new()
    }
}

impl MidiUiFeedback {
    pub fn new() -> Self {
        Self {
            sustain_event: AtomicI32::new(-1),
            program_change: AtomicI32::new(-1),
            mod_wheel_bits: AtomicU32::new(u32::MAX),
            pitch_bend_bits: AtomicU32::new(u32::MAX),
            aftertouch_bits: AtomicU32::new(u32::MAX),
            realtime_count: AtomicU64::new(0),
            cc_ring: std::array::from_fn(|_| AtomicU16::new(0)),
            cc_head: AtomicUsize::new(0),
            cc_tail: AtomicUsize::new(0),
        }
    }

    /// Wait-free, allocation-free CC enqueue called from the MIDI callback thread.
    #[inline]
    pub fn push_cc(&self, cc: u8, val: u8) {
        let head = self.cc_head.load(Ordering::Relaxed);
        let tail = self.cc_tail.load(Ordering::Acquire);
        if head.wrapping_sub(tail) >= CC_RING_CAP {
            return;
        }
        let packed = (((cc & 0x7F) as u16) << 8) | ((val & 0x7F) as u16);
        self.cc_ring[head % CC_RING_CAP].store(packed, Ordering::Relaxed);
        self.cc_head.store(head.wrapping_add(1), Ordering::Release);
    }

    /// Drains all pending `(cc, val)` pairs on the UI/control thread.
    pub fn drain_ccs(&self) -> Vec<(u8, u8)> {
        let mut tail = self.cc_tail.load(Ordering::Relaxed);
        let head = self.cc_head.load(Ordering::Acquire);
        let count = head.wrapping_sub(tail).min(CC_RING_CAP);
        if count == 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            let packed = self.cc_ring[tail % CC_RING_CAP].load(Ordering::Relaxed);
            out.push(((packed >> 8) as u8, (packed & 0x7F) as u8));
            tail = tail.wrapping_add(1);
        }
        self.cc_tail.store(tail, Ordering::Release);
        out
    }
}

/// Decoded MIDI 1.0 message produced by `MidiStreamParser`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MidiMessage {
    NoteOff { channel: u8, note: u8, velocity: u8 },
    NoteOn { channel: u8, note: u8, velocity: u8 },
    PolyAftertouch { channel: u8, note: u8, pressure: u8 },
    ControlChange { channel: u8, cc: u8, value: u8 },
    ProgramChange { channel: u8, program: u8 },
    ChannelPressure { channel: u8, pressure: u8 },
    PitchBend { channel: u8, value: i16 },
    SystemRealtime(u8),
}

/// Spec-compliant MIDI 1.0 byte-stream parser with Running Status, SysEx reset,
/// System Common handling, and interleaved System Real-Time support.
///
/// Zero heap allocations, zero locks, safe on real-time MIDI callback threads.
#[derive(Debug, Default, Clone, Copy)]
pub struct MidiStreamParser {
    running_status: u8,
    data_buf: [u8; 2],
    data_len: u8,
    in_sysex: bool,
    sys_common_skip: u8,
}

impl MidiStreamParser {
    pub const fn new() -> Self {
        Self {
            running_status: 0,
            data_buf: [0; 2],
            data_len: 0,
            in_sysex: false,
            sys_common_skip: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    #[inline]
    pub const fn running_status(&self) -> u8 {
        self.running_status
    }

    #[inline]
    const fn expected_data_bytes(status: u8) -> u8 {
        match status & 0xF0 {
            0xC0 | 0xD0 => 1,
            0x80 | 0x90 | 0xA0 | 0xB0 | 0xE0 => 2,
            _ => 0,
        }
    }

    /// Feed a raw MIDI packet or byte slice into the parser, invoking `on_msg` for each
    /// complete decoded MIDI message.
    pub fn feed<F: FnMut(MidiMessage)>(&mut self, bytes: &[u8], mut on_msg: F) {
        for &b in bytes {
            if b >= 0xF8 {
                // System Real-Time (0xF8..=0xFF): single byte, may be interleaved anywhere
                // without altering Running Status, pending data bytes, or SysEx state.
                on_msg(MidiMessage::SystemRealtime(b));
                continue;
            }

            if b >= 0xF0 {
                // System Common (0xF0..=0xF7): always clears Running Status and pending data.
                self.running_status = 0;
                self.data_len = 0;
                match b {
                    0xF0 => {
                        self.in_sysex = true;
                        self.sys_common_skip = 0;
                    }
                    0xF7 => {
                        self.in_sysex = false;
                        self.sys_common_skip = 0;
                    }
                    0xF1 | 0xF3 => {
                        self.in_sysex = false;
                        self.sys_common_skip = 1;
                    }
                    0xF2 => {
                        self.in_sysex = false;
                        self.sys_common_skip = 2;
                    }
                    _ => {
                        // 0xF4, 0xF5 (undefined), 0xF6 (Tune Request, 0 data bytes)
                        self.in_sysex = false;
                        self.sys_common_skip = 0;
                    }
                }
                continue;
            }

            if b >= 0x80 {
                // Channel Voice status byte (0x80..=0xEF): cancels any unterminated SysEx
                // and establishes a new Running Status.
                self.in_sysex = false;
                self.sys_common_skip = 0;
                self.running_status = b;
                self.data_len = 0;
                continue;
            }

            // Data byte (0x00..=0x7F)
            if self.in_sysex {
                continue;
            }
            if self.sys_common_skip > 0 {
                self.sys_common_skip -= 1;
                continue;
            }
            let expected = Self::expected_data_bytes(self.running_status);
            if expected == 0 {
                // Orphaned / malformed data byte with no active Running Status: ignore safely.
                continue;
            }

            self.data_buf[self.data_len as usize] = b & 0x7F;
            self.data_len += 1;

            if self.data_len >= expected {
                let status = self.running_status;
                let channel = status & 0x0F;
                let d0 = self.data_buf[0];
                let d1 = self.data_buf[1];
                // Keep `self.running_status` intact for subsequent repeated data bytes!
                self.data_len = 0;

                let msg = match status & 0xF0 {
                    0x80 => MidiMessage::NoteOff {
                        channel,
                        note: d0,
                        velocity: d1,
                    },
                    0x90 => MidiMessage::NoteOn {
                        channel,
                        note: d0,
                        velocity: d1,
                    },
                    0xA0 => MidiMessage::PolyAftertouch {
                        channel,
                        note: d0,
                        pressure: d1,
                    },
                    0xB0 => MidiMessage::ControlChange {
                        channel,
                        cc: d0,
                        value: d1,
                    },
                    0xC0 => MidiMessage::ProgramChange {
                        channel,
                        program: d0,
                    },
                    0xD0 => MidiMessage::ChannelPressure {
                        channel,
                        pressure: d0,
                    },
                    0xE0 => {
                        let raw = (((d1 as i16) << 7) | (d0 as i16)) - 8192;
                        MidiMessage::PitchBend {
                            channel,
                            value: raw,
                        }
                    }
                    _ => continue,
                };
                on_msg(msg);
            }
        }
    }
}

/// Dispatch a parsed `MidiMessage` to the engine command sink and lock-free UI feedback.
pub fn dispatch_midi_message(
    msg: MidiMessage,
    fb: &MidiUiFeedback,
    pulse: &AtomicBool,
    send_cmd: &mut impl FnMut(EngineCommand),
) {
    match msg {
        MidiMessage::NoteOn { note, velocity, .. } => {
            pulse.store(true, Ordering::Relaxed);
            if velocity == 0 {
                send_cmd(EngineCommand::NoteOff { note });
            } else {
                send_cmd(EngineCommand::NoteOn { note, velocity });
            }
        }
        MidiMessage::NoteOff { note, .. } => {
            pulse.store(true, Ordering::Relaxed);
            send_cmd(EngineCommand::NoteOff { note });
        }
        MidiMessage::PolyAftertouch { note, pressure, .. } => {
            pulse.store(true, Ordering::Relaxed);
            let norm = pressure as f32 / 127.0;
            fb.aftertouch_bits.store(norm.to_bits(), Ordering::Relaxed);
            send_cmd(EngineCommand::PolyAftertouch { note, pressure });
        }
        MidiMessage::ControlChange { cc, value, .. } => {
            pulse.store(true, Ordering::Relaxed);
            let norm = value as f32 / 127.0;
            fb.push_cc(cc, value);
            match cc {
                1 => {
                    send_cmd(EngineCommand::ModWheel(norm));
                    fb.mod_wheel_bits.store(norm.to_bits(), Ordering::Relaxed);
                }
                7 | 11 => {
                    send_cmd(EngineCommand::Expression(norm));
                }
                64 => {
                    let down = value >= 64;
                    send_cmd(EngineCommand::SustainPedal { down });
                    fb.sustain_event
                        .store(if down { 1 } else { 0 }, Ordering::Relaxed);
                }
                66 => {
                    send_cmd(EngineCommand::SostenutoPedal { down: value >= 64 });
                }
                67 => {
                    send_cmd(EngineCommand::SoftPedal { down: value >= 64 });
                }
                74 => {
                    let scale = 0.25 + norm * 1.5;
                    send_cmd(EngineCommand::FilterCutoffScale(scale));
                }
                120 | 123 => {
                    send_cmd(EngineCommand::Panic);
                }
                _ => {}
            }
        }
        MidiMessage::ProgramChange { program, .. } => {
            pulse.store(true, Ordering::Relaxed);
            fb.program_change.store(program as i32, Ordering::Relaxed);
            send_cmd(EngineCommand::ProgramChange { program });
        }
        MidiMessage::ChannelPressure { pressure, .. } => {
            pulse.store(true, Ordering::Relaxed);
            let norm = pressure as f32 / 127.0;
            fb.aftertouch_bits.store(norm.to_bits(), Ordering::Relaxed);
            send_cmd(EngineCommand::ChannelPressure { pressure });
        }
        MidiMessage::PitchBend { value, .. } => {
            pulse.store(true, Ordering::Relaxed);
            let semitones = (value as f32 / 8192.0) * 2.0;
            send_cmd(EngineCommand::PitchBend { semitones });
            fb.pitch_bend_bits
                .store(semitones.to_bits(), Ordering::Relaxed);
        }
        MidiMessage::SystemRealtime(byte) => {
            fb.realtime_count.fetch_add(1, Ordering::Relaxed);
            if byte == 0xFF {
                pulse.store(true, Ordering::Relaxed);
                send_cmd(EngineCommand::Panic);
            }
        }
    }
}

/// Choose the MIDI port index from `available_ports`.
///
/// - When `preferred_port` is `Some(name)` (non-empty), an exact match is required;
///   a missing preferred port returns `Err` instead of silently falling back to port 0.
/// - When `preferred_port` is `None` (or empty), auto-selects port 0 if available.
pub fn select_port_index(
    preferred_port: Option<&str>,
    available_ports: &[String],
) -> Result<usize, String> {
    if available_ports.is_empty() {
        return Err("No MIDI input ports available".into());
    }
    match preferred_port.map(str::trim).filter(|s| !s.is_empty()) {
        Some(pref) => available_ports
            .iter()
            .position(|p| p == pref)
            .ok_or_else(|| format!("Preferred MIDI port '{pref}' not found")),
        None => Ok(0),
    }
}

enum MidiDispatch {
    /// Dedicated wait-free, lock-free SPSC ring directly into `Engine::midi_rx`.
    LockFree(Producer<EngineCommand>),
    /// Fallback only if a second `MidiManager` is constructed against the same `EngineHandle`.
    Fallback(EngineHandle),
    /// Disarmed after `disconnect()` returns the producer on the control thread.
    Empty,
}

impl MidiDispatch {
    #[inline]
    fn send(&mut self, cmd: EngineCommand, dropped_counter: &AtomicU64) {
        match self {
            MidiDispatch::LockFree(tx) => {
                if tx.push(cmd).is_err() {
                    dropped_counter.fetch_add(1, Ordering::Relaxed);
                }
            }
            MidiDispatch::Fallback(handle) => {
                handle.try_send_no_gc(cmd);
            }
            MidiDispatch::Empty => {}
        }
    }

    fn take_producer(&mut self) -> Option<Producer<EngineCommand>> {
        match std::mem::replace(self, MidiDispatch::Empty) {
            MidiDispatch::LockFree(tx) => Some(tx),
            MidiDispatch::Fallback(_) | MidiDispatch::Empty => None,
        }
    }
}

/// Callback-owned state passed into `midir::MidiInput::connect` as user data `T`.
/// Returned to the control thread via `MidiInputConnection::close()`, so no `Arc`
/// or `Producer` is dropped on the MIDI thread during reconnect/hotplug.
struct MidiCallbackState {
    parser: MidiStreamParser,
    dispatch: MidiDispatch,
    return_slot: Weak<Mutex<Option<Producer<EngineCommand>>>>,
    pulse: Arc<AtomicBool>,
    feedback: Arc<MidiUiFeedback>,
    dropped_commands: Arc<AtomicU64>,
}

impl Drop for MidiCallbackState {
    fn drop(&mut self) {
        // If `midi_in.connect()` failed on the control thread before returning a connection,
        // return the lock-free producer back to the engine slot automatically.
        if let Some(tx) = self.dispatch.take_producer() {
            if let Some(slot) = self.return_slot.upgrade() {
                if let Ok(mut guard) = slot.lock() {
                    *guard = Some(tx);
                }
            }
        }
    }
}

pub struct MidiManager {
    conn: Option<MidiInputConnection<MidiCallbackState>>,
    engine: EngineHandle,
    pub connected_name: String,
    pub available_ports: Vec<String>,
    pub activity_pulse: Arc<AtomicBool>,
    pub feedback: Arc<MidiUiFeedback>,
    pub last_error: Option<String>,
    dropped_commands: Arc<AtomicU64>,
}

impl Drop for MidiManager {
    fn drop(&mut self) {
        self.disconnect();
    }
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
        self.conn.is_some()
    }

    /// Cleanly closes any active MIDI input connection on the control thread and returns
    /// the lock-free `Producer<EngineCommand>` back to `self.engine`.
    pub fn disconnect(&mut self) {
        if let Some(conn) = self.conn.take() {
            let (_midi_in, mut state) = conn.close();
            if let Some(tx) = state.dispatch.take_producer() {
                self.engine.return_midi_tx(tx);
            }
        }
        self.connected_name = "No MIDI Device".into();
    }

    /// Re-scans USB/hardware MIDI ports and automatically reconnects if devices were
    /// plugged in or unplugged since the last check. Returns `true` if connection state changed.
    ///
    /// Uses the `EngineHandle` already owned by `MidiManager` — never clones/drops an
    /// `EngineHandle` per poll or inside the MIDI callback.
    pub fn check_hotplug(&mut self, preferred_port: Option<&str>) -> bool {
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
        self.reconnect(preferred_port);
        true
    }

    /// Reconnects to `preferred_port` (or auto-selects when `None`) in place, closing any
    /// previous connection on the control thread before opening the new port.
    pub fn reconnect(&mut self, preferred_port: Option<&str>) {
        self.disconnect();
        self.open_port(preferred_port);
    }

    /// Switches the target `EngineHandle` (e.g. after an audio device restart) and reconnects.
    pub fn reconnect_with_engine(&mut self, preferred_port: Option<&str>, engine: EngineHandle) {
        self.disconnect();
        self.engine = engine;
        self.open_port(preferred_port);
    }

    pub fn connect(preferred_port: Option<&str>, engine: EngineHandle) -> Self {
        let mut mgr = Self {
            conn: None,
            engine,
            connected_name: "No MIDI Device".into(),
            available_ports: Vec::new(),
            activity_pulse: Arc::new(AtomicBool::new(false)),
            feedback: Arc::new(MidiUiFeedback::new()),
            last_error: None,
            dropped_commands: Arc::new(AtomicU64::new(0)),
        };
        mgr.open_port(preferred_port);
        mgr
    }

    fn open_port(&mut self, preferred_port: Option<&str>) {
        let mut midi_in = match MidiInput::new("SoundGig-MIDI") {
            Ok(m) => m,
            Err(e) => {
                let msg = format!("MIDI init failed: {e}");
                log::warn!("{msg}");
                self.connected_name = "MIDI Init Failed".into();
                self.available_ports.clear();
                self.last_error = Some(msg);
                return;
            }
        };
        midi_in.ignore(Ignore::None);

        let ports = midi_in.ports();
        let available_ports: Vec<String> = ports
            .iter()
            .filter_map(|p| midi_in.port_name(p).ok())
            .collect();
        self.available_ports = available_ports;

        if ports.is_empty() {
            self.connected_name = "No MIDI Device".into();
            self.last_error = None;
            return;
        }

        let target_idx = match select_port_index(preferred_port, &self.available_ports) {
            Ok(idx) => idx,
            Err(msg) => {
                log::warn!("{msg}");
                self.connected_name = "No MIDI Device".into();
                self.last_error = Some(msg);
                return;
            }
        };
        let port = &ports[target_idx];
        let port_name = self
            .available_ports
            .get(target_idx)
            .cloned()
            .unwrap_or_else(|| "MIDI Input".into());

        let dispatch = match self.engine.try_take_midi_tx() {
            Some(tx) => MidiDispatch::LockFree(tx),
            None => MidiDispatch::Fallback(self.engine.clone()),
        };

        let state = MidiCallbackState {
            parser: MidiStreamParser::new(),
            dispatch,
            return_slot: self.engine.midi_tx_return_slot(),
            pulse: Arc::clone(&self.activity_pulse),
            feedback: Arc::clone(&self.feedback),
            dropped_commands: Arc::clone(&self.dropped_commands),
        };

        let connect_res = midi_in.connect(
            port,
            "soundgig-in",
            move |_stamp, msg, st: &mut MidiCallbackState| {
                if msg.is_empty() {
                    return;
                }
                let dispatch = &mut st.dispatch;
                let dropped = &st.dropped_commands;
                let fb = &st.feedback;
                let pulse = &st.pulse;
                st.parser.feed(msg, |parsed| {
                    dispatch_midi_message(parsed, fb, pulse, &mut |cmd| {
                        dispatch.send(cmd, dropped);
                    });
                });
            },
            state,
        );

        match connect_res {
            Ok(conn) => {
                self.conn = Some(conn);
                self.connected_name = port_name;
                self.last_error = None;
            }
            Err(e) => {
                // `MidiCallbackState::drop` automatically returns the lock-free producer
                // to `self.engine` on this control thread.
                let err_msg = format!("Failed to open MIDI port '{port_name}': {e}");
                log::warn!("{err_msg}");
                self.connected_name = "No MIDI Device".into();
                self.last_error = Some(err_msg);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soundgig_core::Engine;

    fn parse_chunks(chunks: &[&[u8]]) -> Vec<MidiMessage> {
        let mut parser = MidiStreamParser::new();
        let mut out = Vec::new();
        for chunk in chunks {
            parser.feed(chunk, |m| out.push(m));
        }
        out
    }

    #[test]
    fn running_status_repeated_data_bytes_and_split_packets() {
        // Note On ch 0 with 3 note pairs via Running Status, split across separate midir packets.
        let msgs = parse_chunks(&[
            &[0x90, 60, 100, 64, 90],
            &[67, 80, 60, 0], // continuation bytes without status byte!
        ]);
        assert_eq!(
            msgs,
            vec![
                MidiMessage::NoteOn {
                    channel: 0,
                    note: 60,
                    velocity: 100
                },
                MidiMessage::NoteOn {
                    channel: 0,
                    note: 64,
                    velocity: 90
                },
                MidiMessage::NoteOn {
                    channel: 0,
                    note: 67,
                    velocity: 80
                },
                MidiMessage::NoteOn {
                    channel: 0,
                    note: 60,
                    velocity: 0
                },
            ]
        );
    }

    #[test]
    fn interleaved_realtime_preserves_running_status_and_pending_data() {
        // Real-time 0xF8 (Clock) and 0xFE (Active Sensing) interleaved mid-message and between pairs
        let msgs = parse_chunks(&[&[0x91, 60, 0xF8, 110, 0xFE, 64, 0xFA, 95]]);
        assert_eq!(
            msgs,
            vec![
                MidiMessage::SystemRealtime(0xF8),
                MidiMessage::NoteOn {
                    channel: 1,
                    note: 60,
                    velocity: 110
                },
                MidiMessage::SystemRealtime(0xFE),
                MidiMessage::SystemRealtime(0xFA),
                MidiMessage::NoteOn {
                    channel: 1,
                    note: 64,
                    velocity: 95
                },
            ]
        );
    }

    #[test]
    fn sysex_and_system_common_reset_running_status() {
        // Establish Running Status 0x90, send SysEx with interleaved 0xF8, then orphaned data bytes
        let msgs = parse_chunks(&[
            &[0x90, 60, 100],
            &[0xF0, 0x7E, 0x7F, 0xF8, 0x06, 0x01, 0xF7],
            &[64, 100], // orphaned after SysEx reset -> MUST be dropped!
            &[0xB0, 64, 127],
            &[0xF2, 0x10, 0x20], // Song Position Pointer (2 data bytes) clears running status
            &[64, 0],            // orphaned after 0xF2 -> MUST be dropped!
            &[0xC2, 42, 43],     // Program Change Running Status (1 data byte each)
            &[0xD2, 88, 99],     // Channel Pressure Running Status (1 data byte each)
            &[0xA2, 60, 77, 64, 55], // Poly Aftertouch Running Status (2 data bytes each)
        ]);
        assert_eq!(
            msgs,
            vec![
                MidiMessage::NoteOn {
                    channel: 0,
                    note: 60,
                    velocity: 100
                },
                MidiMessage::SystemRealtime(0xF8),
                MidiMessage::ControlChange {
                    channel: 0,
                    cc: 64,
                    value: 127
                },
                MidiMessage::ProgramChange {
                    channel: 2,
                    program: 42
                },
                MidiMessage::ProgramChange {
                    channel: 2,
                    program: 43
                },
                MidiMessage::ChannelPressure {
                    channel: 2,
                    pressure: 88
                },
                MidiMessage::ChannelPressure {
                    channel: 2,
                    pressure: 99
                },
                MidiMessage::PolyAftertouch {
                    channel: 2,
                    note: 60,
                    pressure: 77
                },
                MidiMessage::PolyAftertouch {
                    channel: 2,
                    note: 64,
                    pressure: 55
                },
            ]
        );
    }

    #[test]
    fn malformed_and_seeded_fuzz_streams_never_panic() {
        // Leading data bytes, truncated status, undefined system bytes, random stream
        let msgs = parse_chunks(&[&[0x00, 0x40, 0x7F, 0xF4, 0xF5, 0xF7, 0x90, 0x90, 60, 100]]);
        assert_eq!(
            msgs,
            vec![MidiMessage::NoteOn {
                channel: 0,
                note: 60,
                velocity: 100
            }]
        );

        let mut parser = MidiStreamParser::new();
        let mut state: u64 = 0x5EED_C0DE_1234_5678;
        let mut count = 0usize;
        for _ in 0..1000 {
            let mut pkt = [0u8; 16];
            for slot in &mut pkt {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                *slot = (state >> 56) as u8;
            }
            let len = ((state >> 48) as usize % pkt.len()) + 1;
            parser.feed(&pkt[..len], |_| count += 1);
        }
        assert!(
            count > 0,
            "Fuzz stream should decode valid messages without panicking"
        );
    }

    #[test]
    fn program_change_and_aftertouch_route_to_engine_lock_free() {
        let (mut engine, handle) = Engine::new(48000.0);
        let mut midi_tx = handle
            .try_take_midi_tx()
            .expect("dedicated lock-free MIDI producer must be available");
        let fb = MidiUiFeedback::new();
        let pulse = AtomicBool::new(false);
        let mut parser = MidiStreamParser::new();

        // Feed NoteOn + PolyAftertouch + ChannelPressure + ProgramChange + CC74
        let stream = [
            0x90, 60, 110, 0xA0, 60, 90, 0xD0, 100, 0xC0, 17, 0xB0, 74, 127,
        ];
        parser.feed(&stream, |msg| {
            dispatch_midi_message(msg, &fb, &pulse, &mut |cmd| {
                midi_tx.push(cmd).expect("lock-free push");
            });
        });

        let mut buf = vec![0.0_f32; 256 * 2];
        engine.render(&mut buf);
        let snap = handle.telemetry.snapshot();
        assert_eq!(snap.active_voices, 1);
        assert_eq!(snap.midi_program, 17);
        assert!(
            (snap.channel_pressure - (100.0 / 127.0)).abs() < 1e-4,
            "expected channel_pressure ~ 100/127, got {}",
            snap.channel_pressure
        );
        assert_eq!(fb.program_change.load(Ordering::Relaxed), 17);
        assert_eq!(fb.drain_ccs(), vec![(74, 127)]);
        assert!(pulse.load(Ordering::Relaxed));

        // Return producer to EngineHandle (simulating MidiManager::disconnect on hotplug)
        handle.return_midi_tx(midi_tx);
        assert!(
            handle.try_take_midi_tx().is_some(),
            "Producer must be cleanly returned on disconnect for subsequent hotplug reconnect"
        );
    }

    #[test]
    fn select_port_index_never_falls_back_to_port_zero_for_missing_preferred_port() {
        let ports = vec!["Keystation 88".to_string(), "Roland FP-30X".to_string()];
        assert_eq!(select_port_index(Some("Roland FP-30X"), &ports), Ok(1));
        assert_eq!(select_port_index(None, &ports), Ok(0));
        assert_eq!(select_port_index(Some(""), &ports), Ok(0));
        assert!(
            select_port_index(Some("Missing Controller"), &ports).is_err(),
            "Missing preferred port MUST return Err, never fall back to port 0"
        );
        assert!(select_port_index(None, &[]).is_err());
    }

    #[test]
    fn hotplug_disconnect_reconnect_cycle_preserves_producer_and_feedback() {
        let (_engine, handle) = Engine::new(48000.0);
        let mut mgr = MidiManager::connect(Some("__nonexistent_midi_port_for_test__"), handle);
        assert!(!mgr.is_connected());
        // Repeat reconnect/disconnect cycles with missing preferred port: must stay clean & never connect to port 0
        for _ in 0..5 {
            mgr.reconnect(Some("__nonexistent_midi_port_for_test__"));
            assert!(!mgr.is_connected());
            mgr.disconnect();
        }
        assert!(
            mgr.engine.try_take_midi_tx().is_some(),
            "Lock-free MIDI producer must remain intact across reconnect/disconnect cycles"
        );
    }
}

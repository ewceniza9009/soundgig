//! Real-time allocation-freedom proof for MIDI callback parsing & hotplug cycles (C-5 / C-7).
#![cfg(feature = "desktop-io")]

use soundgig_core::Engine;
use soundgig_host::midi_io::{MidiStreamParser, MidiUiFeedback};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

thread_local! {
    static RT_GUARD_DEPTH: Cell<usize> = const { Cell::new(0) };
}

static RT_ALLOCS: AtomicUsize = AtomicUsize::new(0);
static RT_DEALLOCS: AtomicUsize = AtomicUsize::new(0);
static RT_REALLOCS: AtomicUsize = AtomicUsize::new(0);

struct RtAuditAllocator;

unsafe impl GlobalAlloc for RtAuditAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if RT_GUARD_DEPTH.try_with(|d| d.get() > 0).unwrap_or(false) {
            RT_ALLOCS.fetch_add(1, Ordering::Relaxed);
        }
        System.alloc(layout)
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if RT_GUARD_DEPTH.try_with(|d| d.get() > 0).unwrap_or(false) {
            RT_DEALLOCS.fetch_add(1, Ordering::Relaxed);
        }
        System.dealloc(ptr, layout)
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        if RT_GUARD_DEPTH.try_with(|d| d.get() > 0).unwrap_or(false) {
            RT_REALLOCS.fetch_add(1, Ordering::Relaxed);
        }
        System.realloc(ptr, layout, new_size)
    }
}

#[global_allocator]
static GLOBAL: RtAuditAllocator = RtAuditAllocator;

struct RtGuard;
impl RtGuard {
    fn enter() -> Self {
        RT_GUARD_DEPTH.with(|d| d.set(d.get() + 1));
        Self
    }
}
impl Drop for RtGuard {
    fn drop(&mut self) {
        RT_GUARD_DEPTH.with(|d| d.set(d.get().saturating_sub(1)));
    }
}

#[test]
fn rt_midi_callback_parser_and_hotplug_spsc_swap_zero_alloc() {
    let (mut engine, handle) = Engine::new(48_000.0);
    let feedback = Arc::new(MidiUiFeedback::default());
    let pulse = Arc::new(AtomicBool::new(false));
    let mut parser = MidiStreamParser::new();
    let mut out = vec![0.0_f32; 128 * 2];

    // Simulate 3 hotplug cycles (checkout SPSC producer on control thread, run RT MIDI callback + audio render, return producer on control thread)
    for cycle in 0..3 {
        let mut midi_tx = handle
            .try_take_midi_tx()
            .expect("checkout lock-free SPSC midi producer");

        RT_ALLOCS.store(0, Ordering::SeqCst);
        RT_DEALLOCS.store(0, Ordering::SeqCst);
        RT_REALLOCS.store(0, Ordering::SeqCst);

        {
            let _g = RtGuard::enter();
            // Running Status note-on burst with interleaved Clock (0xF8) + CC + Aftertouch + SysEx + Pitch Bend + Program Change
            let packets: &[&[u8]] = &[
                &[0x90, 60, 100, 0xF8, 64, 96, 67, 92],
                &[0xA0, 60, 88],
                &[0xD0, 72],
                &[0xB0, 1, 64, 64, 127, 74, 90],
                &[0xC0, (cycle * 5) as u8],
                &[0xE0, 0x00, 0x60],
                &[0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7],
                &[0x80, 60, 0, 64, 0, 67, 0],
            ];
            for pkt in packets {
                parser.feed(pkt, |ev| {
                    soundgig_host::midi_io::dispatch_midi_message(
                        ev,
                        &feedback,
                        &pulse,
                        &mut |cmd| {
                            let _ = midi_tx.push(cmd);
                        },
                    );
                });
            }
            engine.render(&mut out);
        }

        let allocs = RT_ALLOCS.load(Ordering::SeqCst);
        let deallocs = RT_DEALLOCS.load(Ordering::SeqCst);
        let reallocs = RT_REALLOCS.load(Ordering::SeqCst);
        assert_eq!(
            (allocs, deallocs, reallocs),
            (0, 0, 0),
            "Cycle {cycle}: RT MIDI callback + audio render performed heap activity: allocs={allocs}, deallocs={deallocs}, reallocs={reallocs}"
        );

        // Return producer on control thread (simulating hotplug disconnect/reconnect)
        handle.return_midi_tx(midi_tx);
        let _ = feedback.drain_ccs();
        handle.drain_garbage();
    }

    assert!(out.iter().all(|s| s.is_finite()));
    assert_eq!(handle.telemetry.snapshot().midi_program, 10);
}

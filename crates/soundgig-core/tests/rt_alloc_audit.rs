//! Real-time allocation-freedom proof (C-7).
//!
//! Installs a test-only `#[global_allocator]` that counts every `alloc`, `dealloc`, and
//! `realloc` executed while the current thread is marked as the real-time audio thread.
//! Exercises render, note-on/off, voice stealing, panic, patch swaps (Patch Remain),
//! arpeggiator, looper, media deck, one-shot banks, WAV recorder tap attach/reattach/stop,
//! and SPSC MIDI command delivery, asserting **zero** RT heap activity across all sequences.

use soundgig_core::recorder::WavRecordingSession;
use soundgig_core::{
    ArpConfig, ArpDivision, ArpPattern, BankMeta, DecodedSample, Engine, EngineCommand, FxConfig,
    LayerConfig, LayerSource, LoadedBank, PatchState, SampleCodec, SampleEntryMeta, ScaleType,
    VaPatchConfig, VaWaveform, VelocityCurve,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::sync::atomic::{AtomicUsize, Ordering};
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

fn measure_rt<F: FnOnce()>(f: F) -> (usize, usize, usize) {
    // Serialize RT counter readings across test functions if run in parallel
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _lk = LOCK.lock().unwrap();
    RT_ALLOCS.store(0, Ordering::SeqCst);
    RT_DEALLOCS.store(0, Ordering::SeqCst);
    RT_REALLOCS.store(0, Ordering::SeqCst);
    {
        let _g = RtGuard::enter();
        f();
    }
    (
        RT_ALLOCS.load(Ordering::SeqCst),
        RT_DEALLOCS.load(Ordering::SeqCst),
        RT_REALLOCS.load(Ordering::SeqCst),
    )
}

fn assert_zero_rt_heap<F: FnOnce()>(label: &str, f: F) {
    let (a, d, r) = measure_rt(f);
    assert_eq!(
        (a, d, r),
        (0, 0, 0),
        "RT heap violation in '{label}': allocs={a}, deallocs={d}, reallocs={r}"
    );
}

fn make_synthetic_bank(id: &str) -> Arc<LoadedBank> {
    let frames = 512usize;
    let pcm: Vec<i16> = (0..frames)
        .map(|i| ((i as f32 * 0.1).sin() * 14000.0) as i16)
        .collect();
    let entry = SampleEntryMeta {
        name: "c4".into(),
        root_note: 60,
        key_low: 0,
        key_high: 127,
        vel_low: 1,
        vel_high: 127,
        sample_rate: 48_000,
        channels: 1,
        frames: frames as u32,
        loop_start: Some(32),
        loop_end: Some(480),
        codec: SampleCodec::Pcm16,
        data_offset: 0,
        data_len: 0,
    };
    Arc::new(LoadedBank {
        meta: BankMeta {
            id: id.into(),
            name: id.into(),
            category: "Test".into(),
            samples: vec![entry.clone()],
        },
        samples: vec![DecodedSample {
            meta: entry,
            pcm: Arc::new(pcm),
        }],
    })
}

fn make_pcm_patch(name: &str, bank: Arc<LoadedBank>) -> PatchState {
    PatchState {
        name: name.into(),
        layers: vec![
            LayerConfig {
                name: "PCM".into(),
                enabled: true,
                source: LayerSource::Bank(bank),
                ..Default::default()
            },
            LayerConfig {
                name: "VA".into(),
                enabled: true,
                source: LayerSource::Va(VaPatchConfig::from_waveform(VaWaveform::Saw)),
                ..Default::default()
            },
        ],
        fx: FxConfig {
            drive_amount: 0.3,
            tape_sat: 0.25,
            lofi_amount: 0.15,
            phaser_mix: 0.3,
            rotary_speed: 0.4,
            autopan_depth: 0.2,
            tremolo_depth: 0.2,
            chorus_mix: 0.35,
            delay_mix: 0.25,
            reverb_mix: 0.35,
            shimmer_mix: 0.3,
            eq_low_db: 1.5,
            eq_mid_db: 1.0,
            eq_high_db: 2.0,
            comp_amount: 0.35,
            formant_mix: 0.25,
            ..Default::default()
        },
    }
}

#[test]
fn rt_allocator_self_test_detects_intentional_heap_activity() {
    let (allocs, deallocs, _) = measure_rt(|| {
        let boxed = Box::new([42u64; 16]);
        std::hint::black_box(&boxed);
        drop(boxed);
    });
    assert!(
        allocs >= 1 && deallocs >= 1,
        "RtAuditAllocator must detect allocations (got allocs={allocs}, deallocs={deallocs})"
    );
}

#[test]
fn rt_zero_alloc_across_render_notes_patch_swap_arp_looper_media_oneshot_recorder_and_device_switch(
) {
    let (mut engine, handle) = Engine::new(48_000.0);
    let mut out = vec![0.0_f32; 256 * 2];

    let bank_a = make_synthetic_bank("rt_bank_a");
    let bank_b = make_synthetic_bank("rt_bank_b");
    let one_shot_bank = make_synthetic_bank("rt_oneshot");
    let media_pcm_1 = Arc::new(vec![0.15_f32; 1024 * 2]);
    let media_pcm_2 = Arc::new(vec![-0.15_f32; 1024 * 2]);

    // 1. Multi-layer PCM + VA render with full FX rack, drone, Kaoss filter, pedals, expression
    handle.swap_patch(make_pcm_patch("PatchA", Arc::clone(&bank_a)));
    handle.set_drone(true, 48, 0.35, 1100.0);
    handle.set_performance(ScaleType::Major, 0, VelocityCurve::Linear);
    handle.filter_cutoff_scale(0.65);
    handle.mod_wheel(0.5);
    handle.pitch_bend(1.5);
    handle.expression(0.9);
    handle.sustain(true);
    handle.note_on(60, 110);
    handle.note_on(64, 105);
    handle.note_on(67, 100);
    assert_zero_rt_heap("render_full_fx_and_notes", || {
        for _ in 0..8 {
            engine.render(&mut out);
        }
    });
    assert!(out.iter().all(|s| s.is_finite()));
    handle.drain_garbage();

    // 2. Patch Remain swap + voice stealing (> 64 voices) + Panic (deferred Arc<Vec<i16>> / Box<PatchState>)
    handle.swap_patch(make_pcm_patch("PatchB", Arc::clone(&bank_b)));
    for n in 24..104u8 {
        handle.note_on(n, 100);
    }
    assert_zero_rt_heap("patch_swap_and_voice_stealing", || {
        engine.render(&mut out);
    });
    handle.sustain(false);
    handle.panic();
    assert_zero_rt_heap("panic_defers_voice_pcm_drops", || {
        engine.render(&mut out);
    });
    handle.drain_garbage();

    // 3. Arpeggiator with latch + 48 held notes (verifies sort_unstable_by_key & preallocated capacity)
    handle.set_arp(ArpConfig {
        enabled: true,
        latch: true,
        pattern: ArpPattern::UpDown,
        division: ArpDivision::Sixteenth,
        bpm: 180.0,
        octaves: 3,
        gate: 0.7,
        swing: 0.25,
    });
    for n in 36..84u8 {
        handle.note_on(n, 95);
    }
    assert_zero_rt_heap("arpeggiator_48_notes_and_step_advance", || {
        for _ in 0..16 {
            engine.render(&mut out);
        }
    });
    handle.set_arp(ArpConfig {
        enabled: true,
        latch: true,
        pattern: ArpPattern::GospelRoll,
        division: ArpDivision::GospelSwing,
        bpm: 140.0,
        octaves: 2,
        gate: 0.75,
        swing: 0.35,
    });
    assert_zero_rt_heap("arpeggiator_gospel_roll_swing_zero_alloc", || {
        for _ in 0..16 {
            engine.render(&mut out);
        }
    });
    handle.set_arp(ArpConfig::default());
    handle.panic();
    assert_zero_rt_heap("arpeggiator_disable_and_panic", || {
        engine.render(&mut out);
    });
    handle.drain_garbage();

    // 4. Live Looper Rec -> Play -> Overdub -> Stop -> Clear
    handle.looper_rec_play();
    handle.note_on(60, 100);
    assert_zero_rt_heap("looper_record", || {
        for _ in 0..4 {
            engine.render(&mut out);
        }
    });
    handle.looper_rec_play();
    handle.note_off(60);
    assert_zero_rt_heap("looper_play", || {
        engine.render(&mut out);
    });
    handle.looper_rec_play();
    assert_zero_rt_heap("looper_overdub", || {
        engine.render(&mut out);
    });
    handle.looper_stop();
    handle.looper_clear();
    assert_zero_rt_heap("looper_stop_clear", || {
        engine.render(&mut out);
    });

    // 5. Media deck load, play, swap PCM, seek, stop (old Arc<Vec<f32>> must be deferred)
    handle.media_load(media_pcm_1, 2, 48_000);
    handle.media_set_loop(true);
    handle.media_set_volume(0.8);
    assert_zero_rt_heap("media_load_and_play", || {
        engine.render(&mut out);
    });
    handle.media_load(media_pcm_2, 2, 48_000);
    handle.media_seek(64);
    assert_zero_rt_heap("media_swap_defers_old_pcm", || {
        engine.render(&mut out);
    });
    handle.media_stop();
    assert_zero_rt_heap("media_stop", || {
        engine.render(&mut out);
    });
    handle.drain_garbage();

    // 6. One-shot bank triggers + release + stop all
    handle.trigger_one_shot(Arc::clone(&one_shot_bank), 60, 110, 1.0);
    assert_zero_rt_heap("oneshot_trigger_defers_bank", || {
        engine.render(&mut out);
    });
    handle.release_one_shot(60);
    handle.stop_all_one_shots();
    assert_zero_rt_heap("oneshot_release_and_stop_all", || {
        engine.render(&mut out);
    });
    handle.drain_garbage();

    // 7. WAV Recorder tap start, render, reattach (device switch), and stop (zero RT drop!)
    let wav_path =
        std::env::temp_dir().join(format!("soundgig_rt_audit_rec_{}.wav", std::process::id()));
    let _ = std::fs::remove_file(&wav_path);
    let (session, tx1, active1) = WavRecordingSession::start(&wav_path, 48_000).expect("start wav");
    handle.start_recorder(tx1, active1);
    handle.note_on(60, 100);
    assert_zero_rt_heap("recorder_start_and_push", || {
        for _ in 0..4 {
            engine.render(&mut out);
        }
    });

    // Simulate device switch to fresh engine + reattach tap
    let (mut engine2, handle2) = Engine::new(48_000.0);
    let (tx2, active2) = session.reattach_tap();
    handle2.start_recorder(tx2, active2);
    session.wait_for_reattach().expect("reattach ack");
    handle2.swap_patch(make_pcm_patch("PostSwitch", Arc::clone(&bank_a)));
    handle2.note_on(64, 105);
    assert_zero_rt_heap("device_switch_new_engine_render_and_record", || {
        for _ in 0..4 {
            engine2.render(&mut out);
        }
    });

    // Stop recorder on both engines — displaced Producer & Arc<AtomicBool> must defer off-RT!
    handle.stop_recorder();
    assert_zero_rt_heap("recorder_stop_engine1_defers_producer", || {
        engine.render(&mut out);
    });
    handle2.stop_recorder();
    assert_zero_rt_heap("recorder_stop_engine2_defers_producer", || {
        engine2.render(&mut out);
    });
    handle.drain_garbage();
    handle2.drain_garbage();
    session.stop();
    let _ = std::fs::remove_file(&wav_path);

    // 8. Dedicated lock-free SPSC MIDI ring push + RT drain
    let mut midi_tx = handle2.try_take_midi_tx().expect("take SPSC midi tx");
    assert_zero_rt_heap("spsc_midi_push_and_rt_drain", || {
        let _ = midi_tx.push(EngineCommand::NoteOn {
            note: 60,
            velocity: 100,
        });
        let _ = midi_tx.push(EngineCommand::PolyAftertouch {
            note: 60,
            pressure: 90,
        });
        let _ = midi_tx.push(EngineCommand::ChannelPressure { pressure: 80 });
        let _ = midi_tx.push(EngineCommand::ProgramChange { program: 12 });
        let _ = midi_tx.push(EngineCommand::NoteOff { note: 60 });
        engine2.render(&mut out);
    });
    handle2.return_midi_tx(midi_tx);

    // 9. Arpeggiator worst-case event burst (4 kHz, 300 BPM, 16_384 frames -> >64 events)
    let (mut arp_engine, arp_handle) = Engine::new(4_000.0);
    arp_handle.swap_patch(make_pcm_patch("ArpBurst", Arc::clone(&bank_a)));
    arp_handle.set_arp(ArpConfig {
        enabled: true,
        pattern: ArpPattern::Up,
        division: ArpDivision::Sixteenth,
        bpm: 300.0,
        gate: 0.5,
        octaves: 2,
        latch: false,
        swing: 0.25,
    });
    arp_handle.note_on(60, 100);
    arp_handle.note_on(64, 100);
    arp_handle.note_on(67, 100);
    let mut big_out = vec![0.0_f32; 16_384 * 2];
    assert_zero_rt_heap("arp_worst_case_4khz_300bpm_16384_frames", || {
        arp_engine.render(&mut big_out);
    });
    arp_handle.drain_garbage();

    assert_eq!(
        handle.telemetry.snapshot().rt_gc_drops,
        0,
        "Engine 1 must never trigger RT GC overflow fallback"
    );
    assert_eq!(
        handle2.telemetry.snapshot().rt_gc_drops,
        0,
        "Engine 2 must never trigger RT GC overflow fallback"
    );
}

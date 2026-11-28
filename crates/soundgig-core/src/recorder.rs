//! Lock-free Master Stereo WAV Recorder (zero blocking on audio thread).

use rtrb::{Consumer, Producer, RingBuffer};
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{JoinHandle, Thread};
use std::time::Duration;

const DEFAULT_REATTACH_TIMEOUT: Duration = Duration::from_secs(5);

pub struct WavRecorderTap {
    tx: Option<Producer<f32>>,
    active: Arc<AtomicBool>,
}

impl WavRecorderTap {
    pub fn inactive() -> Self {
        Self {
            tx: None,
            active: Arc::new(AtomicBool::new(false)),
        }
    }

    #[inline(always)]
    pub fn push_stereo(&mut self, l: f32, r: f32) {
        if let Some(ref mut tx) = self.tx {
            // Push stereo pair atomically so L/R channels can never desynchronize on ring overflow
            if let Ok(mut chunk) = tx.write_chunk_uninit(2) {
                let (s1, s2) = chunk.as_mut_slices();
                if s1.len() == 2 {
                    s1[0].write(l);
                    s1[1].write(r);
                } else {
                    s1[0].write(l);
                    s2[0].write(r);
                }
                unsafe {
                    chunk.commit_all();
                }
            }
        }
    }

    /// Installs a new tap and returns any displaced `(Producer, Arc<AtomicBool>)` so the
    /// audio thread can defer dropping them off-thread (zero RT deallocation).
    pub fn set_tap(
        &mut self,
        tx: Producer<f32>,
        active: Arc<AtomicBool>,
    ) -> (Option<Producer<f32>>, Arc<AtomicBool>) {
        let old_tx = self.tx.replace(tx);
        let old_active = std::mem::replace(&mut self.active, active);
        (old_tx, old_active)
    }

    /// Stops recording on the audio thread and returns the displaced `Producer` for deferred drop.
    pub fn stop(&mut self) -> Option<Producer<f32>> {
        self.active.store(false, Ordering::Release);
        self.tx.take()
    }
}

struct RecorderSwap {
    new_rx: Consumer<f32>,
    ack_tx: mpsc::SyncSender<()>,
}

pub struct WavRecordingSession {
    active: Arc<AtomicBool>,
    rx_swap_tx: mpsc::Sender<RecorderSwap>,
    pending_acks: Mutex<Vec<mpsc::Receiver<()>>>,
    worker_thread: Thread,
    join: Option<JoinHandle<()>>,
}

impl WavRecordingSession {
    pub fn start(
        path: &Path,
        sample_rate: u32,
    ) -> Result<(Self, Producer<f32>, Arc<AtomicBool>), String> {
        let (tx, mut rx): (Producer<f32>, Consumer<f32>) = RingBuffer::new(131072);
        let (rx_swap_tx, rx_swap_rx) = mpsc::channel::<RecorderSwap>();
        let file = File::create(path).map_err(|e| format!("create wav: {e}"))?;
        let mut writer = BufWriter::new(file);
        write_wav_header(&mut writer, sample_rate, 0).map_err(|e| e.to_string())?;

        let active = Arc::new(AtomicBool::new(true));
        let active_bg = Arc::clone(&active);

        let join = std::thread::Builder::new()
            .name("soundgig-wav-writer".into())
            .spawn(move || {
                let mut data_bytes: u32 = 0;
                let drain_ring = |consumer: &mut Consumer<f32>,
                                  w: &mut BufWriter<File>,
                                  bytes: &mut u32|
                 -> bool {
                    let mut wrote = false;
                    while let Ok(sample) = consumer.pop() {
                        let s16 = (sample.clamp(-1.0, 1.0) * 32767.0) as i16;
                        let _ = w.write_all(&s16.to_le_bytes());
                        *bytes = bytes.saturating_add(2);
                        wrote = true;
                    }
                    wrote
                };

                loop {
                    let wrote_any = drain_ring(&mut rx, &mut writer, &mut data_bytes);

                    // Seamlessly switch to a replacement audio-engine tap (e.g. after device switch):
                    // drain the old ring completely, swap to new_rx, and send deterministic ack.
                    if let Ok(swap) = rx_swap_rx.try_recv() {
                        let _ = drain_ring(&mut rx, &mut writer, &mut data_bytes);
                        rx = swap.new_rx;
                        let _ = swap.ack_tx.send(());
                        continue;
                    }

                    if !active_bg.load(Ordering::Acquire) && rx.slots() == 0 {
                        // Drain any swap queued right before stop() so no post-switch samples are lost.
                        if let Ok(swap) = rx_swap_rx.try_recv() {
                            rx = swap.new_rx;
                            let _ = swap.ack_tx.send(());
                            continue;
                        }
                        break;
                    }

                    if !wrote_any {
                        // Wake immediately on reattach_tap() / finish() via thread::unpark()
                        std::thread::park_timeout(Duration::from_millis(5));
                    }
                }
                let _ = writer.flush();
                if let Ok(mut f) = writer.into_inner() {
                    let _ = f.seek(SeekFrom::Start(0));
                    let _ = write_wav_header(&mut f, sample_rate, data_bytes);
                    let _ = f.flush();
                }
            })
            .map_err(|e| format!("spawn wav writer: {e}"))?;

        let worker_thread = join.thread().clone();
        Ok((
            Self {
                active: Arc::clone(&active),
                rx_swap_tx,
                pending_acks: Mutex::new(Vec::new()),
                worker_thread,
                join: Some(join),
            },
            tx,
            active,
        ))
    }

    /// Re-attaches this active WAV session to a newly created `EngineHandle` (e.g. across
    /// audio output device restarts) without dropping or truncating the in-progress recording.
    ///
    /// Call `wait_for_reattach()` to wait deterministically until the writer thread has
    /// drained the prior ring buffer and installed the new consumer.
    pub fn reattach_tap(&self) -> (Producer<f32>, Arc<AtomicBool>) {
        let (tx, rx): (Producer<f32>, Consumer<f32>) = RingBuffer::new(131072);
        let (ack_tx, ack_rx) = mpsc::sync_channel::<()>(1);
        if let Ok(mut pending) = self.pending_acks.lock() {
            pending.push(ack_rx);
        }
        let _ = self.rx_swap_tx.send(RecorderSwap { new_rx: rx, ack_tx });
        self.worker_thread.unpark();
        (tx, Arc::clone(&self.active))
    }

    /// Blocks deterministically until all queued `reattach_tap()` swaps have been drained
    /// and acknowledged by the WAV writer thread.
    pub fn wait_for_reattach(&self) -> Result<(), String> {
        self.wait_for_reattach_timeout(DEFAULT_REATTACH_TIMEOUT)
    }

    /// Blocks deterministically up to `timeout` for each pending `reattach_tap()` acknowledgement.
    pub fn wait_for_reattach_timeout(&self, timeout: Duration) -> Result<(), String> {
        let acks = {
            let mut guard = self
                .pending_acks
                .lock()
                .map_err(|_| "recorder pending_acks lock poisoned".to_string())?;
            std::mem::take(&mut *guard)
        };
        for ack_rx in acks {
            ack_rx
                .recv_timeout(timeout)
                .map_err(|e| format!("recorder reattach ack failed: {e}"))?;
        }
        Ok(())
    }

    pub fn stop(mut self) {
        self.finish();
    }

    fn finish(&mut self) {
        self.active.store(false, Ordering::Release);
        self.worker_thread.unpark();
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

impl Drop for WavRecordingSession {
    fn drop(&mut self) {
        self.finish();
    }
}

fn write_wav_header<W: Write>(w: &mut W, sample_rate: u32, data_bytes: u32) -> std::io::Result<()> {
    let channels: u16 = 2;
    let bits: u16 = 16;
    let byte_rate = sample_rate * channels as u32 * (bits as u32 / 8);
    let block_align = channels * (bits / 8);

    w.write_all(b"RIFF")?;
    w.write_all(&(36u32.saturating_add(data_bytes)).to_le_bytes())?;
    w.write_all(b"WAVE")?;
    w.write_all(b"fmt ")?;
    w.write_all(&16u32.to_le_bytes())?; // PCM chunk size
    w.write_all(&1u16.to_le_bytes())?; // PCM format
    w.write_all(&channels.to_le_bytes())?;
    w.write_all(&sample_rate.to_le_bytes())?;
    w.write_all(&byte_rate.to_le_bytes())?;
    w.write_all(&block_align.to_le_bytes())?;
    w.write_all(&bits.to_le_bytes())?;
    w.write_all(b"data")?;
    w.write_all(&data_bytes.to_le_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_rapid_switch_stress(switches: usize) {
        let wav_path = std::env::temp_dir().join(format!(
            "soundgig_rec_reattach_stress_{}_{switches}.wav",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&wav_path);

        let frames_per_segment: usize = 64;
        let (session, tx0, active0) =
            WavRecordingSession::start(&wav_path, 48_000).expect("start wav session");
        let mut tap = WavRecorderTap::inactive();
        let _ = tap.set_tap(tx0, active0);

        let mut expected_frames = 0usize;
        // Initial segment before any switch
        for i in 0..frames_per_segment {
            let v = ((i as f32) / frames_per_segment as f32) * 0.5;
            tap.push_stereo(v, -v);
            expected_frames += 1;
        }

        // Perform `switches` rapid reattachments with deterministic acknowledgement (zero sleep!)
        for s in 0..switches {
            let (tx_next, active_next) = session.reattach_tap();
            let _ = tap.set_tap(tx_next, active_next);
            session
                .wait_for_reattach()
                .expect("deterministic reattach acknowledgement must succeed");
            for i in 0..frames_per_segment {
                let v = (((s + i) % 32) as f32 / 32.0) * 0.5;
                tap.push_stereo(v, -v);
                expected_frames += 1;
            }
        }

        let _ = tap.stop();
        session.stop();

        let bytes = std::fs::read(&wav_path).expect("read stress wav");
        let _ = std::fs::remove_file(&wav_path);
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let data_bytes = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]) as usize;
        let expected_bytes = expected_frames * 4; // 2 channels * 2 bytes/sample
        assert_eq!(
            data_bytes, expected_bytes,
            "Sample loss detected across {switches} rapid switches: expected {expected_bytes} bytes, got {data_bytes}"
        );
        assert_eq!(bytes.len(), 44 + expected_bytes);
    }

    #[test]
    fn deterministic_reattach_zero_sample_loss_across_1_10_100_switches() {
        run_rapid_switch_stress(1);
        run_rapid_switch_stress(10);
        run_rapid_switch_stress(100);
    }
}

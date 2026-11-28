//! Lock-free Master Stereo WAV Recorder (zero blocking on audio thread).

use rtrb::{Consumer, Producer, RingBuffer};
use std::fs::File;
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread::JoinHandle;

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
                unsafe { chunk.commit_all(); }
            }
        }
    }

    pub fn set_tap(&mut self, tx: Producer<f32>, active: Arc<AtomicBool>) {
        self.tx = Some(tx);
        self.active = active;
    }

    pub fn stop(&mut self) {
        self.active.store(false, Ordering::Release);
        self.tx = None;
    }
}

pub struct WavRecordingSession {
    active: Arc<AtomicBool>,
    rx_swap_tx: mpsc::Sender<Consumer<f32>>,
    join: Option<JoinHandle<()>>,
}

impl WavRecordingSession {
    pub fn start(path: &Path, sample_rate: u32) -> Result<(Self, Producer<f32>, Arc<AtomicBool>), String> {
        let (tx, mut rx): (Producer<f32>, Consumer<f32>) = RingBuffer::new(131072);
        let (rx_swap_tx, rx_swap_rx) = mpsc::channel::<Consumer<f32>>();
        let file = File::create(path).map_err(|e| format!("create wav: {e}"))?;
        let mut writer = BufWriter::new(file);
        write_wav_header(&mut writer, sample_rate, 0).map_err(|e| e.to_string())?;

        let active = Arc::new(AtomicBool::new(true));
        let active_bg = Arc::clone(&active);

        let join = std::thread::spawn(move || {
            let mut data_bytes: u32 = 0;
            loop {
                let mut wrote_any = false;
                while let Ok(sample) = rx.pop() {
                    let s16 = (sample.clamp(-1.0, 1.0) * 32767.0) as i16;
                    let _ = writer.write_all(&s16.to_le_bytes());
                    data_bytes = data_bytes.saturating_add(2);
                    wrote_any = true;
                }
                // Seamlessly switch to a replacement audio-engine tap (e.g. after audio device switch)
                if let Ok(new_rx) = rx_swap_rx.try_recv() {
                    rx = new_rx;
                    continue;
                }
                if !active_bg.load(Ordering::Acquire) && rx.slots() == 0 {
                    break;
                }
                if !wrote_any {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
            let _ = writer.flush();
            if let Ok(mut f) = writer.into_inner() {
                let _ = f.seek(SeekFrom::Start(0));
                let _ = write_wav_header(&mut f, sample_rate, data_bytes);
                let _ = f.flush();
            }
        });

        Ok((
            Self {
                active: Arc::clone(&active),
                rx_swap_tx,
                join: Some(join),
            },
            tx,
            active,
        ))
    }

    /// Re-attaches this active WAV session to a newly created `EngineHandle` (e.g. across
    /// audio output device restarts) without dropping or truncating the in-progress recording.
    pub fn reattach_tap(&self) -> (Producer<f32>, Arc<AtomicBool>) {
        let (tx, rx): (Producer<f32>, Consumer<f32>) = RingBuffer::new(131072);
        let _ = self.rx_swap_tx.send(rx);
        (tx, Arc::clone(&self.active))
    }

    pub fn stop(mut self) {
        self.finish();
    }

    fn finish(&mut self) {
        self.active.store(false, Ordering::Release);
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

//! Zero-allocation real-time Stereo Live Looper (up to 30 seconds @ 48kHz).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum LooperState {
    Empty = 0,
    Recording = 1,
    Playing = 2,
    Overdubbing = 3,
    Stopped = 4,
}

pub struct LiveLooper {
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    max_frames: usize,
    loop_frames: usize,
    pos: usize,
    pub state: LooperState,
    pub volume: f32,
}

impl LiveLooper {
    pub fn new(sample_rate: f32) -> Self {
        let max_frames = (sample_rate * 30.0) as usize;
        Self {
            buf_l: vec![0.0; max_frames],
            buf_r: vec![0.0; max_frames],
            max_frames,
            loop_frames: 0,
            pos: 0,
            state: LooperState::Empty,
            volume: 0.9,
        }
    }

    /// Standard 1-button pedal workflow: Empty -> Rec -> Play -> Overdub -> Play.
    pub fn trigger_rec_play(&mut self) {
        match self.state {
            LooperState::Empty => {
                self.loop_frames = 0;
                self.pos = 0;
                self.state = LooperState::Recording;
            }
            LooperState::Recording => {
                if self.pos > 64 {
                    self.loop_frames = self.pos;
                    self.pos = 0;
                    self.state = LooperState::Playing;
                } else {
                    self.clear();
                }
            }
            LooperState::Playing => {
                self.state = LooperState::Overdubbing;
            }
            LooperState::Overdubbing => {
                self.state = LooperState::Playing;
            }
            LooperState::Stopped => {
                if self.loop_frames > 0 {
                    self.pos = 0;
                    self.state = LooperState::Playing;
                }
            }
        }
    }

    pub fn stop(&mut self) {
        if self.state != LooperState::Empty {
            if self.state == LooperState::Recording && self.pos > 64 {
                self.loop_frames = self.pos;
            }
            self.pos = 0;
            self.state = if self.loop_frames > 0 {
                LooperState::Stopped
            } else {
                LooperState::Empty
            };
        }
    }

    pub fn clear(&mut self) {
        if self.loop_frames > 0 {
            let n = self.loop_frames.min(self.max_frames);
            self.buf_l[..n].fill(0.0);
            self.buf_r[..n].fill(0.0);
        }
        self.loop_frames = 0;
        self.pos = 0;
        self.state = LooperState::Empty;
    }

    #[inline(always)]
    pub fn process_sample(&mut self, in_l: f32, in_r: f32) -> (f32, f32) {
        match self.state {
            LooperState::Empty | LooperState::Stopped => (0.0, 0.0),
            LooperState::Recording => {
                if self.pos < self.max_frames {
                    self.buf_l[self.pos] = in_l;
                    self.buf_r[self.pos] = in_r;
                    self.pos += 1;
                } else {
                    self.loop_frames = self.max_frames;
                    self.pos = 0;
                    self.state = LooperState::Playing;
                }
                (0.0, 0.0)
            }
            LooperState::Playing => {
                if self.loop_frames == 0 {
                    return (0.0, 0.0);
                }
                let out_l = self.buf_l[self.pos] * self.volume;
                let out_r = self.buf_r[self.pos] * self.volume;
                self.pos = (self.pos + 1) % self.loop_frames;
                (out_l, out_r)
            }
            LooperState::Overdubbing => {
                if self.loop_frames == 0 {
                    return (0.0, 0.0);
                }
                let out_l = self.buf_l[self.pos] * self.volume;
                let out_r = self.buf_r[self.pos] * self.volume;
                self.buf_l[self.pos] = (self.buf_l[self.pos] + in_l).clamp(-1.5, 1.5);
                self.buf_r[self.pos] = (self.buf_r[self.pos] + in_r).clamp(-1.5, 1.5);
                self.pos = (self.pos + 1) % self.loop_frames;
                (out_l, out_r)
            }
        }
    }

    pub fn pos_norm(&self) -> f32 {
        if self.loop_frames == 0 {
            0.0
        } else {
            self.pos as f32 / self.loop_frames as f32
        }
    }
}

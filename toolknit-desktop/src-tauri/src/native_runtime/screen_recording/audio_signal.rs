//! Bounded queues on the shared 48 kHz recording clock. No device calls or I/O.
use super::{MAX_QUEUED_FRAMES, SAMPLE_RATE};
use std::collections::VecDeque;

pub(super) type Frame = [i16; 2];
const FADE: usize = SAMPLE_RATE as usize / 200;

#[derive(Default)]
pub(super) struct Timeline {
    frames: VecDeque<Frame>,
    consumed: u64,
    next: Option<u64>,
    fade_in: usize,
    pub(super) overruns: u64,
}

fn scale(frame: Frame, gain: f32) -> Frame {
    frame.map(|sample| (sample as f32 * gain).round() as i16)
}

impl Timeline {
    pub(super) fn boundary(&mut self) {
        for (i, frame) in self.frames.iter_mut().rev().take(FADE).enumerate() {
            *frame = scale(*frame, i as f32 / FADE as f32);
        }
        self.next = None;
        self.fade_in = FADE;
    }

    pub(super) fn push(&mut self, at: u64, bytes: &[u8], discontinuity: bool) {
        let len = bytes.len() / 4;
        if len == 0 {
            return;
        }
        if at >= self.consumed + MAX_QUEUED_FRAMES as u64 {
            self.overruns += 1;
            return;
        }
        let decode = |i: usize| {
            let b = &bytes[i * 4..];
            [
                i16::from_le_bytes([b[0], b[1]]),
                i16::from_le_bytes([b[2], b[3]]),
            ]
        };
        let end = self.consumed + self.frames.len() as u64;
        let delta = at as i64 - end as i64;
        let continuous = self.next == Some(end) && !discontinuity;
        // Ignore clock quantization. Correct sustained drift by at most one
        // interpolated sample per packet instead of adding holes or duplicates.
        let mut count = len;
        let mut skip = 0;
        if continuous && delta.abs() <= 48 && len >= 8 {
            if delta.abs() > 2 {
                count = (len as i64 + delta.signum()) as usize;
            }
        } else {
            if delta < 0 {
                skip = (-delta) as usize;
                if skip >= len {
                    return;
                }
                count -= skip;
            }
            if continuous && (1..=96).contains(&delta) {
                let left = *self.frames.back().unwrap_or(&[0; 2]);
                let right = decode(0);
                for i in 1..=delta {
                    let t = i as f32 / (delta + 1) as f32;
                    self.frames.push_back(std::array::from_fn(|c| {
                        (left[c] as f32 * (1.0 - t) + right[c] as f32 * t).round() as i16
                    }));
                }
            } else {
                if self.next.is_some() {
                    self.boundary();
                }
                if delta > 0 {
                    self.frames
                        .resize(self.frames.len() + delta as usize, [0; 2]);
                }
            }
        }
        let accepted = count.min(MAX_QUEUED_FRAMES.saturating_sub(self.frames.len()));
        if accepted != count {
            self.overruns += 1;
        }
        for i in 0..accepted {
            let mut frame = if count == len - skip {
                decode(i + skip)
            } else {
                let n = i * (len - 1);
                let k = n / (count - 1);
                let t = (n % (count - 1)) as f32 / (count - 1) as f32;
                let a = decode(k);
                let b = decode((k + 1).min(len - 1));
                std::array::from_fn(|c| (a[c] as f32 * (1.0 - t) + b[c] as f32 * t).round() as i16)
            };
            if self.fade_in > 0 {
                frame = scale(frame, 1.0 - self.fade_in as f32 / FADE as f32);
                self.fade_in -= 1;
            }
            self.frames.push_back(frame);
        }
        self.next = Some(self.consumed + self.frames.len() as u64);
    }

    pub(super) fn drain(&mut self, out: &mut [Frame]) {
        let available = out.len().min(self.frames.len());
        if available < out.len() && self.next.is_some() {
            self.boundary();
        }
        for (slot, frame) in out.iter_mut().zip(self.frames.drain(..available)) {
            *slot = frame;
        }
        out[available..].fill([0; 2]);
        self.consumed += out.len() as u64;
    }
}

pub(super) struct Mixer {
    mic_gain: f32,
    limiter: f32,
    energy: f32,
}

impl Default for Mixer {
    fn default() -> Self {
        Self {
            mic_gain: 1.0,
            limiter: 1.0,
            energy: 0.0,
        }
    }
}

impl Mixer {
    pub(super) fn mix(&mut self, system: Frame, mic: Frame) -> Frame {
        let level = mic[0].unsigned_abs().max(mic[1].unsigned_abs()) as f32 / 32768.0;
        self.energy += (level * level - self.energy) / 2400.0;
        let rms = self.energy.sqrt();
        // Only lift quiet speech, not silence or a sustained low noise floor.
        let target = if rms > 0.008 {
            (0.10 / rms).clamp(1.0, 1.995)
        } else {
            1.0
        };
        self.mic_gain += (target - self.mic_gain)
            / if target > self.mic_gain {
                24000.0
            } else {
                2400.0
            };
        let sum: [f32; 2] =
            std::array::from_fn(|c| system[c] as f32 + mic[c] as f32 * self.mic_gain);
        let peak = sum[0].abs().max(sum[1].abs()).max(1.0);
        let safe = (29203.0 / peak).min(1.0);
        self.limiter = safe.min(self.limiter + (1.0 - self.limiter) / 4800.0);
        sum.map(|v| (v * self.limiter).round() as i16)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn block(x: i16) -> Vec<u8> {
        x.to_le_bytes().repeat(960)
    }

    #[test]
    fn jitter_stalls_and_drift_do_not_make_holes() {
        let mut q = Timeline::default();
        let packet = block(9000);
        let mut frames = [[0; 2]; 480];
        for i in 0..180_000u64 {
            // 30 minutes of 10ms packets, ±1 sample jitter, +50ppm device drift.
            let at = i * 480 + i * 24 / 1000 + i % 2;
            q.push(at, &packet, false);
            if i >= 50 {
                q.drain(&mut frames);
                assert!(frames.iter().all(|f| *f == [9000; 2]));
            }
        }
        assert_eq!(q.overruns, 0);
        assert!(q.next.unwrap().abs_diff(180_000 * 480 + 4320) <= 3);
    }

    #[test]
    fn gaps_are_bounded_and_boundaries_fade() {
        let mut q = Timeline::default();
        let packet = block(10000);
        q.push(0, &packet, false);
        q.push(540, &packet, false);
        assert!(q.frames.iter().all(|f| *f == [10000; 2]));
        q.push(1500, &packet, true);
        assert_eq!(q.frames[1019], [0; 2]);
        assert_eq!(q.frames[1500], [0; 2]);
        assert_eq!(q.frames[1740], [10000; 2]);
        q.push(0, &packet, false);
        q.push(96000, &packet, false);
        assert_eq!(q.overruns, 1);
        assert_eq!(q.frames.len(), 1980);
    }

    #[test]
    fn quiet_speech_boost_is_bounded_and_silence_stays_silent() {
        let mut mixer = Mixer::default();
        for _ in 0..48000 {
            assert_eq!(mixer.mix([0; 2], [60; 2]), [60; 2]);
        }
        for _ in 0..96000 {
            mixer.mix([0; 2], [1200; 2]);
        }
        assert!((2000..=2395).contains(&mixer.mix([0; 2], [1200; 2])[0]));
        assert_eq!(mixer.mix([0; 2], [0; 2]), [0; 2]);
    }
}

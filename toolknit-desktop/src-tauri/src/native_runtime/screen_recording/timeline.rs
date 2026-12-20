use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
pub(super) struct Segment {
    pub(super) start: Instant,
    pub(super) end: Option<Instant>,
    pub(super) offset: Duration,
}

#[derive(Default)]
pub(super) struct Timeline {
    segments: Vec<Segment>,
    stopped: bool,
}

impl Timeline {
    pub(super) fn start(&mut self, now: Instant) -> bool {
        if self.stopped || !self.segments.is_empty() {
            return false;
        }
        self.segments.push(Segment {
            start: now,
            end: None,
            offset: Duration::ZERO,
        });
        true
    }

    pub(super) fn pause(&mut self, now: Instant) {
        if let Some(segment) = self.segments.last_mut() {
            segment.end.get_or_insert(now);
        }
    }

    pub(super) fn resume(&mut self, now: Instant) {
        if !self.stopped
            && self
                .segments
                .last()
                .is_some_and(|segment| segment.end.is_some())
        {
            self.segments.push(Segment {
                start: now,
                end: None,
                offset: self.elapsed(now),
            });
        }
    }

    pub(super) fn stop(&mut self, now: Instant) {
        self.pause(now);
        self.stopped = true;
    }

    pub(super) fn elapsed(&self, now: Instant) -> Duration {
        self.segments.last().map_or(Duration::ZERO, |segment| {
            segment.offset
                + segment
                    .end
                    .unwrap_or(now)
                    .saturating_duration_since(segment.start)
        })
    }

    pub(super) fn active_at(&self, now: Instant) -> bool {
        self.segments
            .last()
            .is_some_and(|segment| segment.end.is_none() && now >= segment.start)
    }

    pub(super) fn segments(&self) -> &[Segment] {
        &self.segments
    }

    pub(super) fn is_stopped(&self) -> bool {
        self.stopped
    }
}

#[derive(Default)]
pub(super) struct RecordingTimeline {
    timeline: Mutex<Timeline>,
    last_sample_ms: AtomicU64,
    stalled: AtomicBool,
}

impl RecordingTimeline {
    pub(super) fn lock(&self) -> MutexGuard<'_, Timeline> {
        self.timeline
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    pub(super) fn video_sample(&self, position: Duration) {
        self.last_sample_ms
            .fetch_max(position.as_millis() as u64, Ordering::Relaxed);
    }

    pub(super) fn video_stalled(&self, elapsed_ms: u64, active: bool) -> bool {
        let last = self.last_sample_ms.load(Ordering::Relaxed);
        active && elapsed_ms.saturating_sub(last) >= 5000
    }

    pub(super) fn update_video_health(&self, elapsed_ms: u64) {
        let stalled = self.video_stalled(elapsed_ms, true);
        if self.stalled.swap(stalled, Ordering::Relaxed) == stalled {
            return;
        }
        if stalled {
            super::trace::warning("TK-REC-001", "video-progress", "videoSamplesStalled");
        } else {
            super::trace::stage("recording", "video-progress", "ok");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pauses_freeze_time_and_stopping_paused_keeps_the_last_active_duration() {
        let mut timeline = Timeline::default();
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);

        assert!(timeline.start(at(0)));
        timeline.pause(at(2));
        assert!(!timeline.active_at(at(5)));
        assert_eq!(timeline.elapsed(at(5)), Duration::from_secs(2));
        timeline.resume(at(5));
        assert!(!timeline.active_at(at(4)));
        assert_eq!(timeline.elapsed(at(6)), Duration::from_secs(3));
        timeline.pause(at(6));
        timeline.stop(at(10));
        timeline.resume(at(11));
        assert!(!timeline.active_at(at(11)));
        assert_eq!(timeline.elapsed(at(11)), Duration::from_secs(3));
    }

    #[test]
    fn stall_detection_uses_written_samples_and_active_recording_time() {
        let recording = RecordingTimeline::default();
        recording.video_sample(Duration::from_secs(4));
        assert!(!recording.video_stalled(8999, true));
        assert!(recording.video_stalled(9000, true));
        assert!(!recording.video_stalled(9000, false));
        recording.video_sample(Duration::from_secs(9));
        recording.video_sample(Duration::from_secs(6));
        assert!(!recording.video_stalled(10_000, true));
    }
}

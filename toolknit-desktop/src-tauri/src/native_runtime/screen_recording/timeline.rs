use std::{
    sync::{Mutex, MutexGuard},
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
pub(super) struct RecordingTimeline(Mutex<Timeline>);

impl RecordingTimeline {
    pub(super) fn lock(&self) -> MutexGuard<'_, Timeline> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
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
}

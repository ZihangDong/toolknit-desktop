//! Source-time camera track. Only normalized coordinates inside the capture are retained.
use std::{
    fs::{self, OpenOptions},
    io::{BufWriter, Write},
    path::PathBuf,
    process::Command,
};

#[derive(Default)]
pub(super) struct Trail {
    points: Vec<[u32; 3]>,
    spacing: u32,
}

impl Trail {
    pub(super) fn sample(&mut self, ms: u64, (x, y): (i32, i32), (w, h): (u32, u32)) {
        let ms = ms.min(u32::MAX as u64) as u32;
        let x = x as u32 * 10000 / w;
        let y = y as u32 * 10000 / h;
        if let Some(&[time, px, py]) = self.points.last() {
            if (px, py) == (x, y) || ms.saturating_sub(time) < self.spacing.max(1) {
                return;
            }
        }
        // Bound even an all-day session with continuous movement.
        if self.points.len() >= 200_000 {
            self.spacing = self.spacing.max(50).saturating_mul(2);
            let mut keep = false;
            self.points.retain(|_| {
                keep = !keep;
                keep
            });
        }
        self.points.push([ms, x, y]);
    }

    pub(super) fn volume(&mut self, from: u64, to: u64) -> Vec<[u32; 3]> {
        let left = self
            .points
            .partition_point(|p| (p[0] as u64) <= from)
            .saturating_sub(1);
        let right = self.points.partition_point(|p| (p[0] as u64) < to);
        let points = self.points[left..right]
            .iter()
            .map(|&[ms, x, y]| [ms.saturating_sub(from as u32), x, y])
            .collect();
        self.points.drain(..right.saturating_sub(1));
        points
    }
}

// Match zoom-track.js. Short neighbors share at most half their length with each transition.
fn factor(track: &[(u64, f64)], ms: u64, duration: u64) -> f64 {
    let i = track.partition_point(|s| s.0 <= ms).saturating_sub(1);
    for j in [i, i + 1] {
        if j == 0 || j >= track.len() {
            continue;
        }
        let boundary = track[j].0;
        let next = track.get(j + 1).map_or(duration, |s| s.0);
        let radius = 200
            .min((boundary - track[j - 1].0) / 2)
            .min(next.saturating_sub(boundary) / 2);
        if radius > 0 && ms.abs_diff(boundary) <= radius {
            let t = (ms + radius - boundary) as f64 / (2 * radius) as f64;
            return track[j - 1].1 + (track[j].1 - track[j - 1].1) * t * t * (3.0 - 2.0 * t);
        }
    }
    track[i].1
}

fn center(trail: &[[u32; 3]], ms: u64) -> (f64, f64) {
    let i = trail.partition_point(|p| (p[0] as u64) <= ms);
    let Some(a) = trail.get(i.saturating_sub(1)) else {
        return (0.5, 0.5);
    };
    let b = trail.get(i).unwrap_or(a);
    let span = (b[0] - a[0]).min(100).max(1) as f64;
    let t = (1.0 - (b[0] as f64 - ms as f64) / span).clamp(0.0, 1.0);
    let axis = |k: usize| (a[k] as f64 * (1.0 - t) + b[k] as f64 * t) / 10000.0;
    (axis(1), axis(2))
}

pub(super) struct ZoomFilter(PathBuf);
impl Drop for ZoomFilter {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn export_rate(video: &str, requested: u32) -> Result<u64, &'static str> {
    if requested != 0 {
        return match requested {
            60..=240 => Ok(u64::from(requested)),
            _ => Err("invalidTrim"),
        };
    }
    let fps = video
        .split_once(" fps")
        .and_then(|(prefix, _)| prefix.split_whitespace().last())
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .unwrap_or(60.0);
    Ok(fps.round().clamp(60.0, 240.0) as u64)
}

pub(super) fn prepare(
    command: &mut Command,
    info: &str,
    track: &[(u64, f64)],
    trail: &[[u32; 3]],
    start: u64,
    end: u64,
    duration: u64,
    requested_rate: u32,
) -> Result<(Option<ZoomFilter>, String), &'static str> {
    if track.is_empty() {
        return Ok((None, String::new()));
    }
    if track[0].0 != 0
        || track.len() > 10000
        || track
            .iter()
            .any(|&(ms, z)| ms >= duration || !(1.0..=6.0).contains(&z))
        || track.windows(2).any(|p| p[0].0 >= p[1].0)
        || end > 86_401_000
    {
        return Err("invalidTrim");
    }
    if track.iter().all(|s| s.1 == 1.0) {
        return Ok((None, String::new()));
    }
    let video = info
        .lines()
        .find(|line| line.trim_start().starts_with("Stream #0:") && line.contains(": Video:"))
        .ok_or("trimFailed")?;
    let fps = export_rate(video, requested_rate)?;
    let (w, h) = video
        .split_whitespace()
        .find_map(|s| {
            let (w, h) = s.trim_end_matches(',').split_once('x')?;
            let size = (w.parse::<u32>().ok()?, h.parse::<u32>().ok()?);
            (size.0 >= 2 && size.1 >= 2 && size.0 <= 16384 && size.1 <= 16384).then_some(size)
        })
        .ok_or("trimFailed")?;
    let mut nonce = [0u8; 12];
    getrandom::getrandom(&mut nonce).map_err(|_| "trimFailed")?;
    let name = format!("tk-zoom-{}.txt", hex::encode(nonce));
    let dir = std::env::temp_dir();
    let path = dir.join(&name);
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|_| "trimFailed")?;
    let guard = ZoomFilter(path);
    let mut writer = BufWriter::new(file);
    let mut previous = None;
    // Sample the camera at the output cadence, emitting only changes.
    for frame in 0..((end - start) * fps).div_ceil(1000) {
        let ms = start + (frame * 1000 + fps / 2) / fps;
        let z = factor(track, ms, duration);
        let (cx, cy) = center(trail, ms);
        let axis = |n: u32, c: f64| {
            let length = ((n as f64 / z / 2.0).round() as u32 * 2).clamp(2, n);
            let origin = (c * n as f64 - length as f64 / 2.0)
                .round()
                .clamp(0.0, (n - length) as f64) as u32;
            (length, origin & !1)
        };
        let (cw, x) = axis(w, cx);
        let (ch, y) = axis(h, cy);
        if previous == Some((cw, ch, x, y)) {
            continue;
        }
        let at = (frame as f64 / fps as f64 - 0.0005).max(0.0);
        if previous.is_some_and(|(pw, ph, _, _)| (pw, ph) == (cw, ch)) {
            writeln!(writer, "{at:.6} crop x {x}, crop y {y};")
        } else {
            writeln!(
                writer,
                "{at:.6} crop w {cw}, crop h {ch}, crop x {x}, crop y {y};"
            )
        }
        .map_err(|_| "trimFailed")?;
        previous = Some((cw, ch, x, y));
    }
    writer.flush().map_err(|_| "trimFailed")?;
    command.current_dir(dir);
    Ok((
        Some(guard),
        format!("fps={fps},sendcmd=f={name},crop=iw:ih:0:0,scale={w}:{h}:eval=frame,setsar=1,"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zoom_rate_respects_source_and_manual_override() {
        assert_eq!(export_rate("30 fps,", 0), Ok(60));
        assert_eq!(export_rate("video 179.82 fps,", 0), Ok(180));
        assert_eq!(export_rate("unknown", 0), Ok(60));
        assert_eq!(export_rate("30 fps,", 180), Ok(180));
        assert!(export_rate("30 fps,", 241).is_err());
    }

    #[test]
    fn zoom_transitions_are_centered_and_bounded() {
        let track = [(0, 1.0), (1000, 1.5), (2000, 2.0), (3000, 1.0)];
        for (ms, expected) in [
            (0, 1.0),
            (800, 1.0),
            (1000, 1.25),
            (1200, 1.5),
            (2000, 1.75),
            (3000, 1.5),
            (3200, 1.0),
        ] {
            assert_eq!(factor(&track, ms, 4000), expected);
        }
        assert_eq!(factor(&[(0, 1.0), (100, 2.0), (200, 1.0)], 150, 300), 2.0);
    }

    #[test]
    fn cursor_track_holds_still_and_rebases_per_volume() {
        let mut trail = Trail::default();
        for (ms, x) in [(0, 20), (400, 20), (500, 80), (1100, 40)] {
            trail.sample(ms, (x, 50), (100, 100));
        }
        let first = trail.volume(0, 1000);
        assert_eq!(first.len(), 2);
        assert_eq!(center(&first, 300), (0.2, 0.5));
        assert_eq!(center(&first, 450), (0.5, 0.5));
        assert_eq!(
            trail.volume(1000, 2000),
            vec![[0, 8000, 5000], [100, 4000, 5000]]
        );
        assert_eq!(center(&[], 200), (0.5, 0.5));
    }
}

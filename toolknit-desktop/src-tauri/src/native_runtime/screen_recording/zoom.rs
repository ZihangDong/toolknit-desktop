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

// Match zoom-track.js. Logarithmic zoom steps overlap on short clips;
// adjacent radii cannot diverge faster than the distance between cuts.
fn factor(track: &[(u64, f64)], ms: u64) -> f64 {
    let i = track.partition_point(|s| s.0 + 550 <= ms).saturating_sub(1);
    let mut log = track[i].1.ln();
    for j in i + 1..track.len() {
        let (at, z) = track[j];
        if at > ms + 550 {
            break;
        }
        let (start, prev) = track[j - 1];
        if z == prev {
            continue;
        }
        let delta = (z / prev).ln();
        let room = (at - start).min(track.get(j + 1).map_or(u64::MAX, |p| p.0 - at)) as f64 / 2.0;
        let (base, extra) = if delta > 0.0 {
            (425.0, 125.0)
        } else {
            (375.0, 100.0)
        };
        let radius = (base + (delta.abs() / 3.0f64.ln()).min(1.0) * extra)
            .clamp(450.0 - room, 450.0 + room)
            .floor();
        let t = ((ms as f64 - at as f64 + radius) / (2.0 * radius)).clamp(0.0, 1.0);
        log += delta * ease(t);
    }
    ((log.exp() * 1e10).round() / 1e10).max(1.0)
}

fn ease(t: f64) -> f64 {
    t * t * t * (10.0 + t * (6.0 * t - 15.0))
}

// Use the same 50 ms clock, three-sample dwell filter and dead zone as zoom-track.js.
// The jumps skip long holds without expanding an all-day recording into a frame buffer.
fn plan_camera(track: &[(u64, f64)], points: &[[u32; 3]]) -> Vec<(u64, f64, f64)> {
    let Some(first) = points.first() else {
        return vec![(0, 0.5, 0.5)];
    };
    let mut anchors = vec![(0, first[1] as f64 / 10000.0, first[2] as f64 / 10000.0)];
    let (mut ms, mut i, mut j) = (0_u64, 0, 0);
    loop {
        while i + 1 < points.len() && points[i + 1][0] as u64 <= ms {
            i += 1;
        }
        while j + 1 < track.len() && track[j + 1].0 <= ms {
            j += 1;
        }
        let sample = |time| {
            points[points
                .partition_point(|p| p[0] as u64 <= time)
                .saturating_sub(1)]
        };
        let (a, b, c) = (points[i], sample(ms + 100), sample(ms + 250));
        let z = track[j].1;
        let &(_, x, y) = anchors.last().unwrap();
        let axis = |n: usize, last: f64| {
            let destination = c[n] as f64 / 10000.0;
            if z == 1.0 {
                return destination;
            }
            let focus = last.clamp(0.5 / z, 1.0 - 0.5 / z);
            let delta = |p: [u32; 3]| (p[n] as f64 / 10000.0 - focus) * z;
            let d = delta(a);
            if d.abs() <= 0.35 + 1e-9
                || d.signum() * delta(b) < 0.22
                || d.signum() * delta(c) < 0.22
            {
                last
            } else if d.abs() >= 0.46 {
                destination
            } else {
                destination - d.signum() * 0.12 / z
            }
        };
        let target = (axis(1, x), axis(2, y));
        if target != (x, y) {
            anchors.push((ms, target.0, target.1));
        }
        let next = points
            .get(i + 1)
            .map_or(u64::MAX, |p| p[0] as u64)
            .min(track.get(j + 1).map_or(u64::MAX, |s| s.0));
        if next == u64::MAX {
            break;
        }
        ms = (ms + 50).max((next.div_ceil(50) * 50).saturating_sub(250));
    }
    anchors
}

fn center(anchors: &[(u64, f64, f64)], ms: u64) -> (f64, f64) {
    let k = anchors
        .partition_point(|p| p.0 + 500 <= ms)
        .saturating_sub(1);
    let (_, mut x, mut y) = anchors[k];
    for pair in anchors[k..].windows(2) {
        let (left, right) = (pair[0], pair[1]);
        if right.0 >= ms + 300 {
            break;
        }
        let mix = ease((ms + 300 - right.0) as f64 / 800.0);
        x += (right.1 - left.1) * mix;
        y += (right.2 - left.2) * mix;
    }
    (x, y)
}

// Use a small even source guard band. Round the residual translation in OUTPUT
// pixels, not at source resolution where a single chroma step can become 12 px.
fn framing(n: u32, c: f64, z: f64) -> (u32, u32, u32, u32) {
    let length = (((n as f64 / z / 2.0).ceil() as u32) * 2 + 8).min(n);
    let origin = ((c * n as f64 - length as f64 * 0.5)
        .round()
        .clamp(0.0, (n - length) as f64) as u32)
        & !1;
    let scaled = ((length as f64 * z).round() as u32).max(n);
    let offset = ((c * n as f64 - origin as f64) * (scaled as f64 / length as f64) - n as f64 * 0.5)
        .round()
        .clamp(0.0, (scaled - n) as f64) as u32;
    (length, origin, scaled, offset)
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
    let mut shots = track.to_vec();
    shots.dedup_by(|a, b| a.1 == b.1);
    let track = shots.as_slice();
    let anchors = plan_camera(track, trail);
    let mut previous = None;
    // Sample the camera at the output cadence, emitting only changes.
    for frame in 0..((end - start) * fps).div_ceil(1000) {
        let ms = start + (frame * 1000 + fps / 2) / fps;
        let z = factor(track, ms);
        let (cx, cy) = center(&anchors, ms);
        let (cw, x, sw, dx) = framing(w, cx, z);
        let (ch, y, sh, dy) = framing(h, cy, z);
        let state = [cw, ch, x, y, sw, sh, dx, dy];
        if previous == Some(state) {
            continue;
        }
        let at = (frame as f64 / fps as f64 - 0.0005).max(0.0);
        let mut separator = " ";
        write!(writer, "{at:.6}").map_err(|_| "trimFailed")?;
        for (i, name) in [
            "crop@base w",
            "crop@base h",
            "crop@base x",
            "crop@base y",
            "scale@lens w",
            "scale@lens h",
            "crop@view x",
            "crop@view y",
        ]
        .iter()
        .enumerate()
        {
            if previous.is_some_and(|old| old[i] == state[i]) {
                continue;
            }
            write!(writer, "{separator}{name} {}", state[i]).map_err(|_| "trimFailed")?;
            separator = ", ";
        }
        writeln!(writer, ";").map_err(|_| "trimFailed")?;
        previous = Some(state);
    }
    writer.flush().map_err(|_| "trimFailed")?;
    command.current_dir(dir);
    Ok((
        Some(guard),
        format!("fps={fps},sendcmd=f={name},crop@base=iw:ih:0:0,scale@lens={w}:{h}:eval=frame,crop@view={w}:{h}:0:0:exact=1,setsar=1,"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn steady_reading_zone_and_precise_edges() {
        for z in [2.0, 3.0, 4.0, 6.0] {
            let path = plan_camera(
                &[(0, z)],
                &[
                    [0, 5000, 5000],
                    [100, 5460, 4520],
                    [250, 9000, 5000],
                    [280, 4999, 4999],
                    [1000, 9000, 1000],
                    [5000, 9000, 1000],
                ],
            );
            assert_eq!(center(&path, 700), (0.5, 0.5));
            let (x, y) = center(&path, 1100);
            assert!((x - 0.7).abs() < 1e-8 && (y - 0.3).abs() < 1e-8);
            let (x, y) = center(&path, 1500);
            assert!((x - 0.9).abs() < 1e-8 && (y - 0.1).abs() < 1e-8);
            for fps in [30, 60, 120, 180] {
                let mut last = 0.5;
                for frame in 0..(fps * 2) {
                    let (x, _) = center(&path, (frame * 1000 + fps / 2) / fps);
                    assert!(x >= last && x <= 0.9);
                    last = x;
                }
            }
            for width in [320, 1080, 1920, 3840] {
                for step in 0..=1000 {
                    let focus = step as f64 / 1000.0;
                    let (length, origin, scaled, offset) = framing(width, focus, z);
                    assert!(length + origin <= width && offset + width <= scaled);
                    let expected = (focus * z - 0.5).clamp(0.0, z - 1.0) * width as f64;
                    let actual = origin as f64 * z + offset as f64;
                    assert!((expected - actual).abs() <= 1.0);
                }
            }
        }
    }

    #[test]
    #[ignore = "requires the FFmpeg runtime"]
    fn moving_camera_matches_preview_to_two_output_pixels() {
        let mut cmd =
            Command::new(crate::native_runtime::dependencies_runtime::get_ffmpeg_path().unwrap());
        let track = [(0, 1.0), (500, 6.0), (1900, 1.0)];
        let trail = [[0, 5000, 5000], [800, 5320, 5000], [1200, 5800, 5000]];
        let (_guard, filter) = prepare(
            &mut cmd,
            "Stream #0:0: Video: rawvideo, 640x360, 60 fps,",
            &track,
            &trail,
            0,
            2200,
            2200,
            120,
        )
        .unwrap();
        let output = cmd
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=black:s=640x360:r=60:d=2.2,drawbox=x=340:y=160:w=12:h=40:c=white:t=fill",
                "-vf",
                &format!("{filter}crop=640:2:0:180,format=gray"),
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(output.stdout.len(), 264 * 1280);
        let mut worst = 0.0_f64;
        for (i, frame) in output.stdout.chunks_exact(1280).enumerate() {
            let ms = ((i * 1000 + 60) / 120) as u64;
            let cx = 0.5 + 0.08 * ease(((ms as f64 - 900.0) / 800.0).clamp(0.0, 1.0));
            let z = factor(&track, ms);
            let expected = 346.0 * z - 640.0 * (cx * z - 0.5).clamp(0.0, z - 1.0);
            let (sum, mass) = frame[..640]
                .iter()
                .enumerate()
                .fold((0.0, 0.0), |(s, m), (x, &v)| {
                    (s + (x as f64 + 0.5) * v as f64, m + v as f64)
                });
            assert!(mass > 0.0);
            worst = worst.max((sum / mass - expected).abs());
        }
        println!("264 decoded frames: worst centroid error {worst:.3} px");
        assert!(worst <= 2.0);
    }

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
            (500, 1.0),
            (1000, 1.5f64.sqrt()),
            (1500, 1.5),
            (2000, 3.0f64.sqrt()),
            (3000, 2.0f64.sqrt()),
            (3500, 1.0),
        ] {
            assert!((factor(&track, ms) - expected).abs() < 1e-8);
        }
        let short = [(0, 1.0), (100, 2.0), (200, 1.0)];
        assert!((1.0..1.25).contains(&factor(&short, 150)));
        for ms in 0..4000 {
            assert!((1.0..=2.0).contains(&factor(&track, ms)));
        }
    }

    #[test]
    fn cursor_track_holds_still_and_rebases_per_volume() {
        let mut trail = Trail::default();
        for (ms, x) in [(0, 20), (400, 20), (500, 80), (1100, 40)] {
            trail.sample(ms, (x, 50), (100, 100));
        }
        let first = trail.volume(0, 1000);
        assert_eq!(first.len(), 2);
        let plan = plan_camera(&[(0, 3.0)], &first);
        assert_eq!(center(&plan, 200), (0.2, 0.5));
        assert_eq!(center(&plan, 600), (0.5, 0.5));
        assert_eq!(
            trail.volume(1000, 2000),
            vec![[0, 8000, 5000], [100, 4000, 5000]]
        );
        assert_eq!(center(&plan_camera(&[(0, 3.0)], &[]), 200), (0.5, 0.5));
    }
}

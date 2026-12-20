use super::{Annotation, NormalizedRect};

pub(super) type Point = (i32, i32);

pub(super) struct Stroke {
    pub(super) kind: Annotation,
    pub(super) from: Point,
    pub(super) to: Point,
}

impl Stroke {
    pub(super) fn hits(&self, point: Point, radius: f64) -> bool {
        self.hits_path(point, point, radius)
    }

    pub(super) fn hits_path(&self, start: Point, end: Point, radius: f64) -> bool {
        let radius_squared = radius * radius;
        let mut hit = false;
        shape_segments(self.kind, self.from, self.to, |from, to| {
            if hit {
                return;
            }
            hit = segment_distance_squared(start, from, to) <= radius_squared
                || (start != end
                    && (segments_cross(start, end, from, to)
                        || segment_distance_squared(end, from, to) <= radius_squared
                        || segment_distance_squared(from, start, end) <= radius_squared
                        || segment_distance_squared(to, start, end) <= radius_squared));
        });
        hit
    }
}

fn segment_distance_squared(point: Point, from: Point, to: Point) -> f64 {
    let dx = f64::from(to.0 - from.0);
    let dy = f64::from(to.1 - from.1);
    let x = f64::from(point.0 - from.0);
    let y = f64::from(point.1 - from.1);
    let fraction = ((x * dx + y * dy) / (dx * dx + dy * dy).max(1.0)).clamp(0.0, 1.0);
    (x - fraction * dx).powi(2) + (y - fraction * dy).powi(2)
}

fn segments_cross(start: Point, end: Point, from: Point, to: Point) -> bool {
    let side = |a: Point, b: Point, p: Point| {
        f64::from(b.0 - a.0) * f64::from(p.1 - a.1) - f64::from(b.1 - a.1) * f64::from(p.0 - a.0)
    };
    let opposite = |a: f64, b: f64| (a < 0.0 && b > 0.0) || (a > 0.0 && b < 0.0);
    opposite(side(start, end, from), side(start, end, to))
        && opposite(side(from, to, start), side(from, to, end))
}

// Coordinates are top-down even though the encoder's BGRA buffer is bottom-up.
pub(super) struct Surface<'a> {
    bytes: &'a mut [u8],
    width: u32,
    height: u32,
    clip: (u32, u32, u32, u32),
}

fn extent(rect: NormalizedRect, (width, height): (u32, u32)) -> (u32, u32, u32, u32) {
    let x = u32::from(rect.x) * width / 10000;
    let y = u32::from(rect.y) * height / 10000;
    let right = ((u32::from(rect.x) + u32::from(rect.width)) * width).div_ceil(10000);
    let bottom = ((u32::from(rect.y) + u32::from(rect.height)) * height).div_ceil(10000);
    (x, y, right, bottom)
}

pub(super) fn mask_preview(image: &mut image::RgbImage, masks: &[NormalizedRect]) {
    for &rect in masks {
        let (x, y, right, bottom) = extent(rect, image.dimensions());
        for row in y..bottom {
            for col in x..right {
                image.put_pixel(col, row, image::Rgb([0, 0, 0]));
            }
        }
    }
}

impl<'a> Surface<'a> {
    pub(super) fn new(bytes: &'a mut [u8], (width, height): (u32, u32)) -> Self {
        Self {
            bytes,
            width,
            height,
            clip: (0, 0, width, height),
        }
    }

    pub(super) fn clip_to(&mut self, rect: NormalizedRect) {
        self.clip = extent(rect, (self.width, self.height));
    }

    fn pixel(&mut self, (x, y): Point, color: [u8; 4]) {
        let (left, top, right, bottom) = self.clip;
        if x < left as i32 || y < top as i32 || x >= right as i32 || y >= bottom as i32 {
            return;
        }
        let offset = ((self.height - 1 - y as u32) * self.width + x as u32) as usize * 4;
        self.bytes[offset..offset + 4].copy_from_slice(&color);
    }

    pub(super) fn mask(&mut self, rect: NormalizedRect, content: (u32, u32)) {
        let (x, y, right, bottom) = extent(rect, content);
        let shift_x = (self.width - content.0) / 2;
        let shift_y = (self.height - content.1) / 2;
        for row in y + shift_y..bottom + shift_y {
            let start = ((self.height - 1 - row) * self.width + x + shift_x) as usize * 4;
            let end = start + ((right - x) * 4) as usize;
            self.bytes[start..end].fill(0);
        }
    }

    pub(super) fn camera(&mut self, rect: NormalizedRect, frame: &super::webcam::Frame) {
        let (x, y, right, bottom) = extent(rect, (self.width, self.height));
        let target_w = right - x;
        let target_h = bottom - y;
        let mut w = frame.width;
        let mut h = frame.height;
        if w * target_h > h * target_w {
            w = (h * target_w / target_h).max(1);
        } else {
            h = (w * target_h / target_w).max(1);
        }
        let crop_x = (frame.width - w) / 2;
        let crop_y = (frame.height - h) / 2;
        for row in y..bottom {
            let source_y = crop_y + (row - y) * h / target_h;
            for col in x..right {
                let source_x = crop_x + (col - x) * w / target_w;
                let offset = ((source_y * frame.width + source_x) * 4) as usize;
                let color = [
                    frame.bytes[offset],
                    frame.bytes[offset + 1],
                    frame.bytes[offset + 2],
                    255,
                ];
                self.pixel((col as i32, row as i32), color);
            }
        }
    }

    pub(super) fn click(&mut self, point: Point) {
        for dy in -15..=15 {
            for dx in -15..=15 {
                if (121..=225).contains(&(dx * dx + dy * dy)) {
                    self.pixel((point.0 + dx, point.1 + dy), [16, 210, 255, 255]);
                }
            }
        }
    }

    fn line(&mut self, from: Point, to: Point) {
        let (dx, dy) = (to.0 - from.0, to.1 - from.1);
        let length = dx.abs().max(dy.abs()).max(1);
        for i in 0..=length {
            let (x, y) = (from.0 + dx * i / length, from.1 + dy * i / length);
            for offset in -2..=2 {
                self.pixel((x + offset, y), [32, 202, 255, 255]);
                self.pixel((x, y + offset), [32, 202, 255, 255]);
            }
        }
    }

    pub(super) fn stroke(&mut self, kind: Annotation, from: Point, to: Point) {
        if kind == Annotation::Pointer {
            for dy in -10..=10 {
                for dx in -10..=10 {
                    let color = match dx * dx + dy * dy {
                        0..=49 => [40, 47, 240, 255],
                        50..=100 => [255, 255, 255, 255],
                        _ => continue,
                    };
                    self.pixel((to.0 + dx, to.1 + dy), color);
                }
            }
        } else {
            shape_segments(kind, from, to, |start, end| self.line(start, end));
        }
    }
}

fn shape_segments(kind: Annotation, from: Point, to: Point, mut line: impl FnMut(Point, Point)) {
    if from == to {
        return;
    }
    match kind {
        Annotation::Rectangle => {
            let top_right = (to.0, from.1);
            let bottom_left = (from.0, to.1);
            line(from, top_right);
            line(top_right, to);
            line(to, bottom_left);
            line(bottom_left, from);
        }
        Annotation::Arrow => {
            line(from, to);
            let (dx, dy) = (to.0 - from.0, to.1 - from.1);
            let length = f64::from(dx).hypot(f64::from(dy));
            let size = length.clamp(8., 24.);
            let (ux, uy) = (f64::from(dx) / length * size, f64::from(dy) / length * size);
            for sign in [-0.55, 0.55] {
                line(
                    to,
                    (
                        to.0 - (ux + uy * sign).round() as i32,
                        to.1 - (uy - ux * sign).round() as i32,
                    ),
                );
            }
        }
        Annotation::Ellipse => {
            let center = ((from.0 + to.0) as f64 / 2., (from.1 + to.1) as f64 / 2.);
            let radius = (
                (from.0 - to.0).abs() as f64 / 2.,
                (from.1 - to.1).abs() as f64 / 2.,
            );
            let point = |index| {
                let angle = f64::from(index) * std::f64::consts::TAU / 72.;
                (
                    (center.0 + radius.0 * angle.cos()).round() as i32,
                    (center.1 + radius.1 * angle.sin()).round() as i32,
                )
            };
            for index in 0..72 {
                line(point(index), point(index + 1));
            }
        }
        Annotation::Off | Annotation::Pointer | Annotation::Eraser | Annotation::Move => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rectangle_keeps_the_interior_clear_and_pointer_draws_at_a_single_point() {
        let mut bytes = vec![0; 40 * 40 * 4];
        let mut frame = Surface::new(&mut bytes, (40, 40));
        frame.stroke(Annotation::Rectangle, (25, 25), (5, 5));
        frame.stroke(Annotation::Pointer, (34, 34), (34, 34));
        let pixel = |x: usize, y: usize| {
            let offset = ((39 - y) * 40 + x) * 4;
            &bytes[offset..offset + 4]
        };
        assert_eq!(pixel(5, 15), [32, 202, 255, 255]);
        assert_eq!(pixel(15, 5), [32, 202, 255, 255]);
        assert_eq!(pixel(15, 15), [0, 0, 0, 0]);
        assert_eq!(pixel(34, 34), [40, 47, 240, 255]);
        assert_eq!(pixel(25, 34), [255, 255, 255, 255]);
    }

    #[test]
    fn mask_rounds_outward_on_letterboxed_bottom_up_samples() {
        let mut bytes = vec![255; 8 * 8 * 4];
        let mut frame = Surface::new(&mut bytes, (8, 8));
        frame.mask(
            NormalizedRect {
                x: 2501,
                y: 2501,
                width: 2498,
                height: 2498,
            },
            (4, 4),
        );
        let concealed = (4 * 8 + 3) * 4;
        assert_eq!(&bytes[concealed..concealed + 4], &[0; 4]);
        assert_eq!(bytes.iter().filter(|&&pixel| pixel == 0).count(), 4);
    }

    #[test]
    fn camera_and_annotations_share_bottom_up_output_and_are_covered_by_privacy_mask() {
        let mut bytes = vec![0; 16 * 16 * 4];
        let mut frame = Surface::new(&mut bytes, (16, 16));
        let overlay = NormalizedRect {
            x: 5000,
            y: 0,
            width: 5000,
            height: 5000,
        };
        let camera = super::super::webcam::Frame {
            bytes: vec![111; 4 * 4],
            width: 2,
            height: 2,
        };
        frame.camera(overlay, &camera);
        frame.stroke(Annotation::Arrow, (0, 13), (7, 13));
        frame.stroke(Annotation::Ellipse, (9, 9), (15, 15));
        let pixel = |x: usize, y: usize| ((15 - y) * 16 + x) * 4;
        assert_eq!(
            &frame.bytes[pixel(10, 1)..pixel(10, 1) + 4],
            &[111, 111, 111, 255]
        );
        assert_eq!(frame.bytes[pixel(2, 13) + 2], 255);
        assert_eq!(frame.bytes[pixel(12, 9) + 2], 255);
        frame.mask(overlay, (16, 16));
        assert_eq!(&frame.bytes[pixel(10, 1)..pixel(10, 1) + 4], &[0; 4]);
    }
}

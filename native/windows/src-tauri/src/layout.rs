use serde::{Deserialize, Serialize};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

const PHONE: (f64, f64) = (418., 846.);
const PET: (f64, f64) = (174., 194.);
const ASPECT: f64 = PHONE.0 / PHONE.1;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

#[derive(Clone, Copy)]
struct Area {
    bounds: Rect,
    dpi: f64,
}

#[derive(Serialize)]
pub struct Size {
    percent: f64,
    min: f64,
    max: f64,
    position: (i32, i32),
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Edge { N, Ne, E, Se, S, Sw, W, Nw }

impl Edge {
    fn direction(self) -> (i32, i32) {
        match self {
            Self::N => (0, -1), Self::Ne => (1, -1), Self::E => (1, 0), Self::Se => (1, 1),
            Self::S => (0, 1), Self::Sw => (-1, 1), Self::W => (-1, 0), Self::Nw => (-1, -1),
        }
    }
}

impl Area {
    fn read(win: &WebviewWindow, center: bool, saved: Option<(i32, i32)>) -> tauri::Result<Self> {
        let monitor = if center {
            win.primary_monitor()?
        } else if let Some((x, y)) = saved {
            win.monitor_from_point(x as f64, y as f64)?
        } else {
            win.current_monitor()?
        };
        let monitor = monitor.or(win.primary_monitor()?).ok_or_else(|| std::io::Error::other("no monitor"))?;
        let work = monitor.work_area();
        Ok(Self {
            bounds: Rect {
                x: work.position.x, y: work.position.y,
                w: work.size.width as i32, h: work.size.height as i32,
            },
            dpi: monitor.scale_factor(),
        })
    }

    fn limits(self, pet: bool) -> (i32, i32) {
        let (w, h) = if pet { PET } else { PHONE };
        let max = ((h * self.dpi * 1.6).floor() as i32)
            .min(self.bounds.h - 8)
            .min(((self.bounds.w - 8) as f64 * h / w).floor() as i32).max(1);
        // 高 DPI 的工作区可能连 65% 都放不下，仍留出至少约两成的缩小行程。
        let min = ((h * self.dpi * 0.65).round() as i32).min(max * 4 / 5).max(1);
        (min, max)
    }

    fn size(self, frame: Rect, pet: bool) -> Size {
        let (min, max) = self.limits(pet);
        let unit = self.dpi * (if pet { PET.1 } else { PHONE.1 });
        let percent = |h| h as f64 * 100. / unit;
        Size { percent: percent(frame.h), min: percent(min), max: percent(max), position: (frame.x, frame.y) }
    }

    fn place(self, percent: f64, pet: bool, position: Option<(i32, i32)>) -> Rect {
        let area = self.bounds;
        let (width, height) = if pet { PET } else { PHONE };
        let (min, max) = self.limits(pet);
        let h = ((height * self.dpi * percent / 100.).round() as i32).clamp(min, max);
        let w = (h as f64 * width / height).round() as i32;
        let right = area.x + area.w - w;
        let bottom = area.y + area.h - h;
        let (x, y) = position.unwrap_or_else(|| if pet {
            (right - 18, bottom - 22)
        } else {
            (area.x + (area.w - w) / 2, area.y + (area.h - h) / 2)
        });
        Rect { x: x.clamp(area.x, right), y: y.clamp(area.y, bottom), w, h }
    }
}

fn actual(win: &WebviewWindow) -> tauri::Result<Rect> {
    let p = win.outer_position()?;
    let s = win.outer_size()?;
    Ok(Rect { x: p.x, y: p.y, w: s.width as i32, h: s.height as i32 })
}

fn apply(win: &WebviewWindow, frame: Rect, area: Area, pet: bool) -> tauri::Result<Size> {
    let old = actual(win)?;
    if old == frame {
        return Ok(area.size(old, pet));
    }
    if (old.x, old.y) != (frame.x, frame.y) {
        win.set_position(PhysicalPosition::new(frame.x, frame.y))?;
    }
    let size = win.outer_size()?;
    if (size.width as i32, size.height as i32) != (frame.w, frame.h) {
        win.set_size(PhysicalSize::new(frame.w as u32, frame.h as u32))?;
    }
    Ok(area.size(actual(win)?, pet))
}

pub fn arrange(win: &WebviewWindow, percent: f64, pet: bool, center: bool, saved: Option<(i32, i32)>) -> tauri::Result<Size> {
    let area = Area::read(win, center, saved)?;
    let position = if center { None } else if saved.is_some() { saved } else {
        let p = win.outer_position()?;
        Some((p.x, p.y))
    };
    apply(win, area.place(percent, pet, position), area, pet)
}

pub struct Drag {
    area: Area,
    frame: Rect,
    cursor: PhysicalPosition<f64>,
    edge: Edge,
}

// 固定对侧的角或边中点。中点用两倍坐标计算，奇数像素只在最后取整。
fn axis(start: i32, length: i32, direction: i32, low: i32, span: i32) -> (i32, i32) {
    let anchor = 2 * (start - low) + (1 - direction) * length;
    let room = match direction {
        -1 => anchor / 2,
        1 => span - anchor / 2,
        _ => anchor.min(2 * span - anchor),
    };
    (anchor + low * 2, room)
}

impl Drag {
    pub fn begin(win: &WebviewWindow, edge: Edge) -> tauri::Result<Self> {
        Ok(Self {
            cursor: win.cursor_position()?,
            area: Area::read(win, false, None)?,
            frame: actual(win)?,
            edge,
        })
    }

    fn at(&self, cursor: PhysicalPosition<f64>) -> Rect {
        let f = self.frame;
        let a = self.area.bounds;
        let (sx, sy) = self.edge.direction();
        let dx = (cursor.x - self.cursor.x) * sx as f64 / ASPECT;
        let dy = (cursor.y - self.cursor.y) * sy as f64;
        let delta = if dx.abs() > dy.abs() { dx } else { dy };
        let (ax, width) = axis(f.x, f.w, sx, a.x, a.w);
        let (ay, height) = axis(f.y, f.h, sy, a.y, a.h);
        let (min, max) = self.area.limits(false);
        let room = height.min(((width as f64 + 0.5) / ASPECT).ceil() as i32 - 1);
        let h = (f.h + delta.round() as i32).clamp(min, max.min(room).max(min));
        let w = (h as f64 * ASPECT).round() as i32;
        Rect {
            x: ((ax - (1 - sx) * w).div_euclid(2)).clamp(a.x, a.x + a.w - w),
            y: ((ay - (1 - sy) * h).div_euclid(2)).clamp(a.y, a.y + a.h - h),
            w, h,
        }
    }

    pub fn resize(&self, win: &WebviewWindow) -> tauri::Result<Size> {
        apply(win, self.at(win.cursor_position()?), self.area, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inside(area: Area, frame: Rect) {
        let a = area.bounds;
        assert!(frame.x >= a.x && frame.x + frame.w <= a.x + a.w);
        assert!(frame.y >= a.y && frame.y + frame.h <= a.y + a.h);
        assert!((frame.w as f64 - frame.h as f64 * ASPECT).abs() <= 0.5);
    }

    #[test]
    fn real_scale_survives_restart_and_steps_down_from_a_low_dpi_adjusted_ceiling() {
        for dpi in [1., 1.25, 1.5, 1.75, 2., 2.5] {
            for bounds in [
                Rect { x: -1366, y: 20, w: 1366, h: 726 },
                Rect { x: 0, y: -1600, w: 460, h: 1560 },
                Rect { x: 840, y: 80, w: 3840, h: 2160 },
            ] {
                let area = Area { bounds, dpi };
                let frame = area.place(160., false, Some((3000, -500)));
                inside(area, frame);
                let size = area.size(frame, false);
                assert_eq!(size.percent, size.max);
                assert!(size.max <= 160. && size.min < size.max);
                assert_eq!(area.place(size.percent, false, Some(size.position)), frame);
                let smaller = area.place(size.percent - 5., false, Some(size.position));
                assert!(smaller.h < frame.h && smaller.w < frame.w);
                let min = area.place(0., false, None);
                assert_eq!(area.size(min, false).percent, size.min);
                assert_eq!(area.place(size.min, false, None), min);
                inside(area, min);
            }
        }
    }

    #[test]
    fn all_edges_use_the_initial_physical_anchor_and_respect_both_limits() {
        let edges = [Edge::N, Edge::Ne, Edge::E, Edge::Se, Edge::S, Edge::Sw, Edge::W, Edge::Nw];
        for dpi in [1., 1.25, 1.5, 2.] {
            let area = Area { bounds: Rect { x: -2560, y: -1400, w: 2560, h: 1360 }, dpi };
            let (min, max) = area.limits(false);
            let frame = area.place(area.size(area.place(160., false, None), false).max - 8., false, None);
            for edge in edges {
                let (sx, sy) = edge.direction();
                let cursor = PhysicalPosition::new(-890., -600.);
                let drag = Drag { area, frame, cursor, edge };
                let offset = |delta: f64| drag.at(PhysicalPosition::new(
                    cursor.x + sx as f64 * ASPECT * delta, cursor.y + sy as f64 * delta,
                ));
                assert_eq!(offset(0.), frame);
                assert_eq!(offset(-9000.).h, min);
                let available = match sy {
                    -1 => frame.y + frame.h - area.bounds.y,
                    1 => area.bounds.y + area.bounds.h - frame.y,
                    _ => area.bounds.h,
                };
                assert_eq!(offset(9000.).h, max.min(available));
                assert_eq!(offset(21.).h, frame.h + 21);
                assert_eq!(offset(-12.).h, frame.h - 12);
                for delta in [-9000., -31., 1., 47., 9000.] {
                    let next = offset(delta);
                    inside(area, next);
                    assert!((2 * (next.x - frame.x) + (1 - sx) * (next.w - frame.w)).abs() <= 1);
                    assert!((2 * (next.y - frame.y) + (1 - sy) * (next.h - frame.h)).abs() <= 1);
                }
            }
        }
    }

    #[test]
    fn a_corner_near_the_taskbar_stops_before_moving_its_opposite_corner() {
        let area = Area { bounds: Rect { x: 70, y: 40, w: 1600, h: 1040 }, dpi: 1. };
        let frame = area.place(85., false, Some((800, 320)));
        let drag = Drag { area, frame, cursor: PhysicalPosition::new(0., 0.), edge: Edge::Se };
        let next = drag.at(PhysicalPosition::new(0., 2000.));
        assert_eq!((next.x, next.y), (frame.x, frame.y));
        assert_eq!(next.y + next.h, 1080);
        inside(area, next);
    }

    #[test]
    fn pet_has_its_own_shape_and_limits() {
        let area = Area { bounds: Rect { x: 0, y: 0, w: 1366, h: 728 }, dpi: 1.25 };
        let pet = area.place(100., true, None);
        assert!(pet.x > 1000 && pet.y > 400);
        assert!((pet.w as f64 - pet.h as f64 * PET.0 / PET.1).abs() <= 0.5);
        assert!(area.size(pet, true).max > area.size(pet, false).max);
    }
}

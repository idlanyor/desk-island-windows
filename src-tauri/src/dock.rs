use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};
use windows::Win32::{
    Foundation::{HWND, POINT},
    UI::WindowsAndMessaging::{
        GetCursorPos, GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
    },
};

fn cursor_style(current: u32, interactive: bool) -> u32 {
    // Keep the compositor surface alive as the pointer crosses the Dock.
    let layered = current | WS_EX_LAYERED.0;
    if interactive {
        layered & !WS_EX_TRANSPARENT.0
    } else {
        layered | WS_EX_TRANSPARENT.0
    }
}

fn set_interactive(win: &tauri::WebviewWindow, interactive: bool) -> tauri::Result<()> {
    let handle = win.hwnd()?.0 as isize;
    // Tauri's generic set_ignore_cursor_events changes WS_EX_LAYERED too
    // and requests SWP_FRAMECHANGED. Only the hit-test bit needs to change.
    win.run_on_main_thread(move || unsafe {
        let hwnd = HWND(handle as _);
        let current = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let next = cursor_style(current, interactive);
        if current != next {
            SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32);
        }
    })
}

pub fn spawn(app: AppHandle, fullscreen: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut watcher = Watcher::default();
        let mut corners = crate::hotcorner::Watcher::default();
        let mut point = POINT::default();
        loop {
            let hidden = fullscreen.load(Ordering::Relaxed);
            if unsafe { GetCursorPos(&mut point) }.is_ok() {
                corners.update(&app, point, hidden);
                watcher.update(
                    &app,
                    PhysicalPosition::new(point.x as f64, point.y as f64),
                    hidden,
                );
            }
            let distance = watcher.bottom - point.y as f64;
            let delay = if hidden || watcher.last.is_none() {
                80
            } else if watcher.interactive || (0.0..=180.0 * watcher.scale).contains(&distance) {
                7
            } else {
                24
            };
            std::thread::sleep(Duration::from_millis(delay));
        }
    });
}

#[derive(Default, Clone, Copy, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    width: f64,
    height: f64,
    offset: f64,
    hide_taskbar: bool,
    auto_hide: bool,
    #[serde(default = "default_hide_delay")]
    hide_delay: u64,
    center: f64,
    clock_width: f64,
    #[serde(default)]
    controls_width: f64,
    #[serde(default)]
    blur: bool,
    #[serde(default)]
    hide_fullscreen: bool,
    // Extra width on each side while icons are magnified: the bar grows
    // around the pointer like the macOS Dock.
    #[serde(default)]
    spread: f64,
    // Height a fully magnified icon reaches above the bar's bottom edge.
    #[serde(default)]
    magnified: f64,
}

fn default_hide_delay() -> u64 {
    500
}

impl Bounds {
    fn reserve(self, scale: f64) -> i32 {
        if self.auto_hide || self.width <= 0.0 {
            return 0;
        }
        ((self.height + self.offset + 4.0) * scale).ceil() as i32
    }

    // A small tolerance keeps the Dock open across the shadow and bottom
    // margin. Only the actual buttons and preview receive clicks.
    fn hit(self, dx: f64, dy: f64, preview: bool, visible: bool, engaged: bool) -> (bool, bool) {
        // Only widen after the pointer entered the resting bar, so the
        // margin beside an idle Dock keeps clicking through to the desktop.
        let half = self.width / 2. + if engaged { self.spread } else { 0. };
        let edge = dx <= half + 16. && (0.0..=6.).contains(&dy);
        let near = dx <= half + 10. && (0.0..=self.offset + self.height + 10.).contains(&dy);
        let top = self.offset
            + if engaged {
                self.height.max(self.magnified)
            } else {
                self.height
            };
        let inside = dx <= half && (self.offset..=top).contains(&dy);
        (
            !self.auto_hide || edge || (visible && (near || preview)),
            inside || preview,
        )
    }
}

#[derive(Default)]
pub struct Layout(Mutex<Bounds>);

impl Layout {
    pub fn hide_fullscreen(&self) -> bool {
        self.0.lock().unwrap().hide_fullscreen
    }
    pub fn backdrop_height(&self, scale: f64) -> i32 {
        let bounds = *self.0.lock().unwrap();
        if bounds.blur {
            bounds.reserve(scale)
        } else {
            0
        }
    }
}

/// What the Dock WebView shows beyond the bar: a popup (the Downloads stack)
/// that must take clicks, and a hold while an icon is dragged out of the bar.
#[derive(Default)]
pub struct Overlay {
    hold: AtomicBool,
    popup: Mutex<Option<[f64; 4]>>,
}

impl Overlay {
    fn popup_hit(&self, x: f64, y: f64) -> Option<bool> {
        let rect = (*self.popup.lock().unwrap())?;
        let [left, top, w, h] = rect;
        Some((left..=left + w).contains(&x) && (top..=top + h).contains(&y))
    }
}

/// Keeps the whole Dock window clickable and shown while an icon is dragged.
#[tauri::command]
pub fn dock_hold(overlay: tauri::State<'_, Overlay>, hold: bool) {
    overlay.hold.store(hold, Ordering::Relaxed);
}

/// Registers (or clears) the open popup, in window logical pixels.
#[tauri::command]
pub fn dock_popup(overlay: tauri::State<'_, Overlay>, rect: Option<[f64; 4]>) {
    *overlay.popup.lock().unwrap() = rect;
}

#[tauri::command]
pub fn dock_layout(layout: tauri::State<'_, Layout>, bounds: Bounds) {
    *layout.0.lock().unwrap() = bounds;
}

#[tauri::command]
pub async fn dock_search(app: AppHandle) {
    crate::search::toggle(&app);
}

#[derive(Default)]
pub struct Watcher {
    last: Option<Instant>,
    bounds: Bounds,
    center: f64,
    left: f64,
    top: f64,
    bottom: f64,
    right: f64,
    scale: f64,
    interactive: bool,
    guard: crate::taskbar::Guard,
    reservation: crate::appbar::Reservation,
    revealed: Option<Instant>,
    fullscreen: bool,
}

impl Watcher {
    pub fn update(&mut self, app: &AppHandle, cursor: PhysicalPosition<f64>, fullscreen: bool) {
        let b = *app.state::<Layout>().0.lock().unwrap();
        if b.width <= 0.0 && self.last.is_none() {
            return;
        }
        let Some(win) = app.get_webview_window("dock") else {
            self.reservation.clear();
            self.guard.update(false);
            return;
        };
        if b.width <= 0.0 {
            self.reservation.clear();
            self.guard.update(false);
            let _ = win.hide();
            *self = Self::default();
            return;
        }
        let layout_changed =
            b != self.bounds || self.last.is_none() || self.fullscreen != fullscreen;
        if layout_changed
            || self
                .last
                .is_none_or(|t| t.elapsed() >= Duration::from_millis(650))
        {
            let Ok(Some(m)) = win.primary_monitor() else {
                return;
            };
            self.scale = m.scale_factor();
            let area = m.work_area();
            let w = area.size.width;
            let h = ((580.0 * self.scale).round() as u32).min(m.size().height);
            let x = area.position.x;
            let hidden = self.guard.update(
                b.hide_taskbar
                    && !crate::config::is_demo()
                    && !app.state::<crate::controls::Controls>().tray_visible(),
            );
            let reserve = if crate::config::is_demo() {
                0
            } else {
                b.reserve(self.scale)
            };
            let bottom = self.reservation.bottom(&win, &m, reserve, hidden);
            let size = PhysicalSize::new(w, h);
            let pos = PhysicalPosition::new(x, bottom - h as i32);
            self.left = pos.x as f64;
            self.right = self.left + w as f64;
            self.top = pos.y as f64;
            if win.outer_size().ok() != Some(size) {
                let _ = win.set_size(size);
            }
            if win.outer_position().ok() != Some(pos) {
                let _ = win.set_position(pos);
            }
            // Restore our extended styles after shell or DPI changes, too.
            let _ = set_interactive(&win, self.interactive);
            crate::display::visible(&win, !fullscreen);
            self.fullscreen = fullscreen;
            self.center = self.left + b.center * self.scale;
            self.bottom = bottom as f64;
            self.last = Some(Instant::now());
            self.bounds = b;
        }
        let dx = (cursor.x - self.center).abs() / self.scale;
        let dy = (self.bottom - cursor.y) / self.scale;
        let preview = app.state::<crate::preview::Previews>().contains(
            (cursor.x - self.left) / self.scale,
            (cursor.y - self.top) / self.scale,
        );
        let was_visible = self.revealed.is_some();
        let (reveal, hit) = b.hit(dx, dy, preview, was_visible, self.interactive);
        // The surrounding margin reveals the Dock, but only the clock is clickable.
        let clock_hover = b.clock_width > 0.
            && (12.0..=12.0 + b.clock_width).contains(&((cursor.x - self.left) / self.scale))
            && (0.0..=if was_visible { b.offset + b.height } else { 6. }).contains(&dy);
        let controls_hover = b.controls_width > 0.
            && (12.0..=12.0 + b.controls_width).contains(&((self.right - cursor.x) / self.scale))
            && (0.0..=if was_visible { b.offset + b.height } else { 6. }).contains(&dy);
        let overlay = app.state::<Overlay>();
        let hold = overlay.hold.load(Ordering::Relaxed);
        let popup = overlay.popup_hit(
            (cursor.x - self.left) / self.scale,
            (cursor.y - self.top) / self.scale,
        );
        if fullscreen {
            self.revealed = None;
        } else if reveal || clock_hover || controls_hover || hold || popup.is_some() {
            self.revealed = Some(Instant::now());
        } else if self
            .revealed
            .is_some_and(|t| t.elapsed() > Duration::from_millis(b.hide_delay.clamp(200, 2000)))
        {
            self.revealed = None;
        }
        let visible = self.revealed.is_some();
        if layout_changed || visible != was_visible {
            let _ = win.emit("dock-visible", visible);
        }
        let clock_center = b.offset + b.height / 2.;
        let inside = visible
            && (hit
                || hold
                || popup == Some(true)
                || ((clock_hover || controls_hover) && (dy - clock_center).abs() <= b.height / 2.));
        if inside != self.interactive && set_interactive(&win, inside).is_ok() {
            self.interactive = inside;
            if inside {
                // Switching off click-through doesn't necessarily generate
                // WM_MOUSEMOVE when the cursor has already stopped.
                let point = (
                    (cursor.x - self.left) / self.scale,
                    (cursor.y - self.top) / self.scale,
                );
                let _ = win.emit("dock-pointer-in", point);
            } else {
                let _ = win.emit("dock-pointer-out", ());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pointer_transitions_preserve_layer_and_unrelated_styles() {
        let other = 0x08000008;
        let outside = cursor_style(other, false);
        let inside = cursor_style(outside, true);
        assert_eq!(inside, other | WS_EX_LAYERED.0);
        assert_eq!(outside ^ inside, WS_EX_TRANSPARENT.0);
        assert_eq!(cursor_style(inside, false), outside);
    }
    #[test]
    fn reserves_only_the_visible_strip_at_display_scale() {
        let mut b = Bounds {
            width: 300.,
            height: 56.,
            offset: 5.,
            ..Bounds::default()
        };
        assert_eq!(b.reserve(1.), 65);
        assert_eq!(b.reserve(1.5), 98);
        b.auto_hide = true;
        assert_eq!(b.reserve(1.5), 0);
    }
    #[test]
    fn edge_reveals_without_stealing_clicks() {
        let b = Bounds {
            width: 300.,
            height: 72.,
            offset: 10.,
            auto_hide: true,
            ..Bounds::default()
        };
        assert_eq!(b.hit(0., 3., false, false, false), (true, false));
        assert_eq!(b.hit(180., 3., false, false, false), (false, false));
        assert_eq!(b.hit(152., 30., false, true, false), (true, false));
        assert_eq!(b.hit(0., 30., false, true, false), (true, true));
        assert_eq!(b.hit(260., 150., true, true, false), (true, true));
        assert_eq!(b.hit(260., 150., false, true, false), (false, false));
    }
    #[test]
    fn magnified_bar_stays_clickable_only_once_engaged() {
        let b = Bounds {
            width: 300.,
            height: 62.,
            offset: 4.,
            spread: 60.,
            magnified: 90.,
            ..Bounds::default()
        };
        assert_eq!(b.hit(190., 30., false, true, false), (true, false));
        assert_eq!(b.hit(190., 30., false, true, true), (true, true));
        assert_eq!(b.hit(230., 30., false, true, true), (true, false));
        assert_eq!(b.hit(0., 85., false, true, false), (true, false));
        assert_eq!(b.hit(0., 85., false, true, true), (true, true));
    }
}

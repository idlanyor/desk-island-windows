//! Hot corners, as on macOS: rest the pointer in a corner of the main
//! display to run an action. Set per corner in Settings, all off by default.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use windows::Win32::{
    Foundation::POINT,
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VIRTUAL_KEY, VK_LBUTTON, VK_LWIN, VK_RBUTTON, VK_TAB},
        WindowsAndMessaging::{
            GetSystemMetrics, SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN, SM_CYVIRTUALSCREEN,
            SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        },
    },
};

/// Actions for [top left, top right, bottom left, bottom right].
#[derive(Default)]
pub struct Actions(Mutex<[String; 4]>);

#[tauri::command]
pub fn hot_corners(state: tauri::State<'_, Actions>, actions: [String; 4]) {
    *state.0.lock().unwrap() = actions;
}

const DWELL: Duration = Duration::from_millis(120);
const REARM_DISTANCE: i32 = 40;

#[derive(Clone, Copy)]
struct Screen {
    w: i32,
    h: i32,
    // The virtual desktop across all displays.
    vx: i32,
    vy: i32,
    vw: i32,
    vh: i32,
}

impl Screen {
    fn now() -> Self {
        unsafe {
            Self {
                w: GetSystemMetrics(SM_CXSCREEN),
                h: GetSystemMetrics(SM_CYSCREEN),
                vx: GetSystemMetrics(SM_XVIRTUALSCREEN),
                vy: GetSystemMetrics(SM_YVIRTUALSCREEN),
                vw: GetSystemMetrics(SM_CXVIRTUALSCREEN),
                vh: GetSystemMetrics(SM_CYVIRTUALSCREEN),
            }
        }
    }

    fn point(self, corner: usize) -> (i32, i32) {
        let x = if corner % 2 == 0 { 0 } else { self.w - 1 };
        let y = if corner < 2 { 0 } else { self.h - 1 };
        (x, y)
    }

    /// Which corner of the main display the pointer is in. Only corners
    /// where the pointer stops (no display beyond them) count, so moving
    /// to a second monitor never fires one.
    fn corner(self, x: i32, y: i32) -> Option<usize> {
        let left = x <= 1 && x <= self.vx + 1;
        let right = x >= self.w - 2 && x >= self.vx + self.vw - 2;
        let top = y <= 1 && y <= self.vy + 1;
        let bottom = y >= self.h - 2 && y >= self.vy + self.vh - 2;
        match (left, right, top, bottom) {
            (true, _, true, _) => Some(0),
            (_, true, true, _) => Some(1),
            (true, _, _, true) => Some(2),
            (_, true, _, true) => Some(3),
            _ => None,
        }
    }
}

#[derive(Default)]
pub struct Watcher {
    entered: Option<(usize, Instant)>,
    fired: Option<usize>,
}

impl Watcher {
    /// `blocked`: a fullscreen app (a game, a video) is in front.
    pub fn update(&mut self, app: &AppHandle, p: POINT, blocked: bool) {
        let screen = Screen::now();
        // Fire once per visit: leave the corner before it can fire again.
        if let Some(c) = self.fired {
            let (x, y) = screen.point(c);
            if (p.x - x).abs() > REARM_DISTANCE || (p.y - y).abs() > REARM_DISTANCE {
                self.fired = None;
            }
        }
        let held = unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) < 0 || GetAsyncKeyState(VK_RBUTTON.0 as i32) < 0 };
        let Some(corner) = screen.corner(p.x, p.y).filter(|_| !blocked && !held && self.fired.is_none()) else {
            self.entered = None;
            return;
        };
        match self.entered {
            Some((c, since)) if c == corner => {
                if since.elapsed() >= DWELL {
                    self.entered = None;
                    self.fired = Some(corner);
                    let action = app.state::<Actions>().0.lock().unwrap()[corner].clone();
                    run(app, &action);
                }
            }
            _ => self.entered = Some((corner, Instant::now())),
        }
    }
}

fn run(app: &AppHandle, action: &str) {
    let key = |c: u8| VIRTUAL_KEY(c as u16);
    match action {
        "taskview" => _ = crate::controls::press(&[VK_LWIN, VK_TAB]),
        "desktop" => _ = crate::controls::press(&[VK_LWIN, key(b'D')]),
        "quick" => _ = crate::controls::press(&[VK_LWIN, key(b'A')]),
        "notifications" => _ = crate::controls::press(&[VK_LWIN, key(b'N')]),
        "search" => crate::search::toggle(app),
        "lock" => unsafe {
            let _ = windows::Win32::System::Shutdown::LockWorkStation();
        },
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::Screen;

    const ONE: Screen = Screen { w: 1920, h: 1080, vx: 0, vy: 0, vw: 1920, vh: 1080 };

    #[test]
    fn finds_the_four_corners() {
        assert_eq!(ONE.corner(0, 0), Some(0));
        assert_eq!(ONE.corner(1919, 0), Some(1));
        assert_eq!(ONE.corner(0, 1079), Some(2));
        assert_eq!(ONE.corner(1919, 1079), Some(3));
        assert_eq!(ONE.corner(960, 0), None);
        assert_eq!(ONE.corner(0, 500), None);
    }

    #[test]
    fn a_corner_leading_to_another_display_does_not_count() {
        // Second 1920x1080 display to the right of the main one.
        let two = Screen { vw: 3840, ..ONE };
        assert_eq!(two.corner(1919, 0), None);
        assert_eq!(two.corner(1919, 1079), None);
        assert_eq!(two.corner(0, 0), Some(0));
    }
}

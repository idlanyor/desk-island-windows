//! Reserve just the Dock strip, not the transparent WebView area used for previews.
use tauri::{Monitor, WebviewWindow};
use windows::core::w;
use windows::Win32::{
    Foundation::{HWND, RECT},
    UI::{
        Shell::{
            SHAppBarMessage, ABE_BOTTOM, ABM_NEW, ABM_QUERYPOS, ABM_REMOVE, ABM_SETPOS, APPBARDATA,
        },
        WindowsAndMessaging::RegisterWindowMessageW,
    },
};

fn data(hwnd: isize) -> APPBARDATA {
    APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: HWND(hwnd as _),
        uEdge: ABE_BOTTOM,
        ..Default::default()
    }
}

pub fn remove(hwnd: isize) {
    unsafe {
        SHAppBarMessage(ABM_REMOVE, &mut data(hwnd));
    }
}

#[derive(Default)]
pub struct Reservation {
    hwnd: Option<isize>,
    requested: Option<RECT>,
    granted: RECT,
}

impl Reservation {
    pub fn clear(&mut self) {
        if let Some(hwnd) = self.hwnd.take() {
            remove(hwnd);
        }
        self.requested = None;
    }

    pub fn bottom(
        &mut self,
        win: &WebviewWindow,
        monitor: &Monitor,
        height: i32,
        hidden: bool,
    ) -> i32 {
        let area = monitor.work_area();
        let work_bottom = area.position.y + area.size.height as i32;
        let edge = monitor.position().y + monitor.size().height as i32;
        let fallback = if hidden { edge } else { work_bottom };
        if height == 0 {
            let previous_bottom = self.hwnd.map(|_| self.granted.bottom);
            self.clear();
            return if hidden {
                edge
            } else {
                previous_bottom.unwrap_or(work_bottom)
            };
        }
        let requested = RECT {
            left: monitor.position().x,
            right: monitor.position().x + monitor.size().width as i32,
            top: edge - height,
            bottom: edge,
        };
        // The monitor work area includes our own reservation. Reusing its
        // bottom as the Dock position would move it higher on every poll.
        if self.requested == Some(requested) && work_bottom == self.granted.top {
            return self.granted.bottom;
        }
        let Ok(handle) = win.hwnd() else {
            return fallback;
        };
        let hwnd = handle.0 as isize;
        let mut bar = data(hwnd);
        unsafe {
            if self.hwnd.is_none() || self.granted.top != work_bottom {
                bar.uCallbackMessage = RegisterWindowMessageW(w!("DeskIsland.Dock.AppBar"));
                // Explorer may have restarted and lost the registration.
                if SHAppBarMessage(ABM_NEW, &mut bar) == 0 && self.hwnd.is_none() {
                    return fallback;
                }
                self.hwnd = Some(hwnd);
            }
            bar.rc = requested;
            if SHAppBarMessage(ABM_QUERYPOS, &mut bar) == 0 {
                return fallback;
            }
            bar.rc.top = bar.rc.bottom - height;
            if SHAppBarMessage(ABM_SETPOS, &mut bar) == 0 {
                return fallback;
            }
        }
        self.requested = Some(requested);
        self.granted = bar.rc;
        bar.rc.bottom
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        self.clear();
    }
}

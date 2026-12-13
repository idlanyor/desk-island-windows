//! Keep overlays out of fullscreen content on the display that hosts them.
use tauri::{Monitor, WebviewWindow};
use windows::Win32::{
    Foundation::RECT,
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
    UI::WindowsAndMessaging::*,
};

fn covers(frame: RECT, display: RECT) -> bool {
    frame.left <= display.left + 1
        && frame.top <= display.top + 1
        && frame.right >= display.right - 1
        && frame.bottom >= display.bottom - 1
}

pub fn fullscreen(m: &Monitor) -> bool {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() || !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return false;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == std::process::id() {
            return false;
        }
        let mut class = [0; 128];
        let n = GetClassNameW(hwnd, &mut class);
        if matches!(
            String::from_utf16_lossy(&class[..n as usize]).as_str(),
            "Progman"
                | "WorkerW"
                | "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "Windows.UI.Core.CoreWindow"
        ) {
            return false;
        }
        // Maximized framed windows can cover the entire display in auto-hide mode.
        if IsZoomed(hwnd).as_bool() && GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_CAPTION.0 != 0 {
            return false;
        }
        let mut frame = RECT::default();
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut frame as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32,
        )
        .is_err()
            && GetWindowRect(hwnd, &mut frame).is_err()
        {
            return false;
        }
        let p = m.position();
        let size = m.size();
        covers(
            frame,
            RECT {
                left: p.x,
                top: p.y,
                right: p.x + size.width as i32,
                bottom: p.y + size.height as i32,
            },
        )
    }
}

pub fn visible(win: &WebviewWindow, show: bool) {
    if let Ok(handle) = win.hwnd() {
        unsafe {
            let hwnd = windows::Win32::Foundation::HWND(handle.0);
            let current = IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool();
            if show != current {
                let _ = ShowWindowAsync(hwnd, if show { SW_SHOWNOACTIVATE } else { SW_HIDE });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fullscreen_is_display_specific() {
        let display = RECT {
            left: 0,
            top: 0,
            right: 1366,
            bottom: 768,
        };
        assert!(covers(display, display));
        assert!(!covers(
            RECT {
                bottom: 703,
                ..display
            },
            display
        ));
        assert!(!covers(
            RECT {
                left: 1366,
                right: 2732,
                ..display
            },
            display
        ));
    }
}

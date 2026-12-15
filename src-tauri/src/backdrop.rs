use std::{path::PathBuf, time::UNIX_EPOCH};
use tauri::WebviewWindow;
use windows::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
    UI::WindowsAndMessaging::IsIconic,
};

// Use the wallpaper cache rather than capturing desktop or application pixels.
fn wallpaper() -> Option<PathBuf> {
    Some(
        PathBuf::from(std::env::var_os("APPDATA")?)
            .join(r"Microsoft\Windows\Themes\TranscodedWallpaper"),
    )
}

#[tauri::command]
pub async fn dock_wallpaper(window: WebviewWindow) -> Result<tauri::ipc::Response, ()> {
    if window.label() != "dock" {
        return Err(());
    }
    tauri::async_runtime::spawn_blocking(|| {
        let path = wallpaper().ok_or(())?;
        if path.metadata().map_err(|_| ())?.len() > 32 * 1024 * 1024 {
            return Err(());
        }
        std::fs::read(path)
            .map(tauri::ipc::Response::new)
            .map_err(|_| ())
    })
    .await
    .map_err(|_| ())?
}

fn wallpaper_stamp() -> Option<u64> {
    let modified = wallpaper()?.metadata().ok()?.modified().ok()?;
    Some(modified.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// Lets the Dock notice a wallpaper change without reading the image.
#[tauri::command]
pub fn dock_wallpaper_stamp() -> Option<u64> {
    wallpaper_stamp()
}

#[derive(serde::Serialize)]
pub struct Strip {
    height: i32,
    bottom: i32,
    screen_height: u32,
    stamp: Option<u64>,
}

fn touches(frame: RECT, band: RECT) -> bool {
    let overlap = frame.right.min(band.right) - frame.left.max(band.left);
    overlap >= (band.right - band.left) / 5
        && frame.top < band.top - 80
        && (frame.bottom - band.top).abs() <= 10
}

pub fn strip(
    window: &WebviewWindow,
    height: i32,
    mut windows: impl Iterator<Item = HWND>,
) -> Option<Strip> {
    if height == 0 {
        return None;
    }
    let monitor = window.primary_monitor().ok()??;
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let bottom = pos.y + size.height as i32;
    let band = RECT {
        left: pos.x,
        right: pos.x + size.width as i32,
        top: bottom - height,
        bottom,
    };
    let occupied = windows.any(|hwnd| unsafe {
        let mut frame = RECT::default();
        !IsIconic(hwnd).as_bool()
            && DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                (&mut frame as *mut RECT).cast(),
                std::mem::size_of::<RECT>() as u32,
            )
            .is_ok()
            && touches(frame, band)
    });
    if !occupied {
        return None;
    }
    let stamp = wallpaper_stamp();
    Some(Strip {
        height,
        bottom: bottom - monitor.position().y,
        screen_height: monitor.size().height,
        stamp,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blur_for_maximized_and_snapped_windows_only_at_the_dock_edge() {
        let band = RECT {
            left: 0,
            right: 1366,
            top: 703,
            bottom: 768,
        };
        let app = RECT {
            left: 0,
            right: 1366,
            top: 0,
            bottom: 703,
        };
        assert!(touches(app, band));
        assert!(touches(RECT { left: 683, ..app }, band));
        assert!(!touches(RECT { bottom: 600, ..app }, band));
        assert!(!touches(RECT { bottom: 768, ..app }, band));
        assert!(!touches(
            RECT {
                left: 1366,
                right: 2732,
                ..app
            },
            band
        ));
    }
}

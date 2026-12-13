use std::{
    os::windows::process::CommandExt,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{State, WebviewWindow};
use windows::{
    core::w,
    Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState},
    Win32::{
        Devices::Display::*,
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM},
        Graphics::Gdi::{
            GetStockObject, MonitorFromPoint, BLACK_BRUSH, HBRUSH, MONITOR_DEFAULTTOPRIMARY,
        },
        System::{
            Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
            LibraryLoader::GetModuleHandleW,
            Power::SetSuspendState,
        },
        UI::WindowsAndMessaging::*,
    },
};

#[derive(Default)]
pub struct Controls {
    pub panel: Mutex<Option<[f64; 4]>>,
    tray_until: Mutex<Option<Instant>>,
    dimmer: Mutex<Option<isize>>,
}

impl Controls {
    pub fn tray_visible(&self) -> bool {
        self.tray_until
            .lock()
            .unwrap()
            .is_some_and(|until| Instant::now() < until)
    }
}

#[tauri::command]
pub fn controls_panel(state: State<'_, Controls>, rect: Option<[f64; 4]>) {
    *state.panel.lock().unwrap() = rect;
}

#[tauri::command]
pub fn reveal_tray(state: State<'_, Controls>) {
    *state.tray_until.lock().unwrap() = Some(Instant::now() + Duration::from_secs(15));
}

struct RadioApartment;

impl RadioApartment {
    fn enter() -> Option<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()? };
        Some(Self)
    }
}

impl Drop for RadioApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn radio(kind: RadioKind) -> Option<Radio> {
    let radios = Radio::GetRadiosAsync().ok()?.join().ok()?;
    (0..radios.Size().ok()?)
        .filter_map(|i| radios.GetAt(i).ok())
        .find(|r| r.Kind().ok() == Some(kind))
}

#[tauri::command]
pub async fn radio_status() -> [Option<bool>; 2] {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(_apartment) = RadioApartment::enter() else {
            return [None; 2];
        };
        [RadioKind::WiFi, RadioKind::Bluetooth].map(|kind| match radio(kind)?.State().ok()? {
            RadioState::On => Some(true),
            RadioState::Off => Some(false),
            _ => None,
        })
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn radio_switch(window: WebviewWindow, bluetooth: bool, enabled: bool) -> Result<(), ()> {
    if window.label() != "dock" {
        return Err(());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(Radio::RequestAccessAsync());
        })
        .map_err(|_| ())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _apartment = RadioApartment::enter()?;
        let access = rx.recv().ok()?.ok()?.join().ok()?;
        if access != RadioAccessStatus::Allowed {
            return None;
        }
        let device = radio(if bluetooth {
            RadioKind::Bluetooth
        } else {
            RadioKind::WiFi
        })?;
        let result = device
            .SetStateAsync(if enabled {
                RadioState::On
            } else {
                RadioState::Off
            })
            .ok()?
            .join()
            .ok()?;
        (result == RadioAccessStatus::Allowed).then_some(())
    })
    .await
    .map_err(|_| ())?
    .ok_or(())
}

// DDC/CI may block, so query and write on a worker, never the WebView thread.
fn monitor_level(set: Option<u8>) -> Option<u8> {
    unsafe {
        let display = MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY);
        let mut count = 0;
        GetNumberOfPhysicalMonitorsFromHMONITOR(display, &mut count).ok()?;
        if count != 1 {
            return None;
        }
        let mut monitors = [PHYSICAL_MONITOR::default()];
        GetPhysicalMonitorsFromHMONITOR(display, &mut monitors).ok()?;
        let handle = monitors[0].hPhysicalMonitor;
        let (mut min, mut level, mut max) = (0, 0, 0);
        let mut result = None;
        if GetMonitorBrightness(handle, &mut min, &mut level, &mut max) != 0 && max > min {
            if let Some(percent) = set {
                let value = min + ((max - min) as f64 * f64::from(percent) / 100.).round() as u32;
                if SetMonitorBrightness(handle, value) != 0 {
                    result = Some(percent);
                }
            } else {
                result = Some(
                    ((level.clamp(min, max) - min) as f64 * 100. / (max - min) as f64).round()
                        as u8,
                );
            }
        }
        let _ = DestroyPhysicalMonitors(&monitors);
        result
    }
}

#[tauri::command]
pub async fn screen_level(window: WebviewWindow, level: Option<u8>) -> Option<u8> {
    if window.label() != "dock" || level.is_some_and(|n| n > 100) {
        return None;
    }
    tauri::async_runtime::spawn_blocking(move || monitor_level(level))
        .await
        .ok()
        .flatten()
}

unsafe extern "system" fn dimmer_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(hwnd, msg, w, l) }
}

// Session-only fallback for displays without a hardware brightness interface.
// No gamma or persistent display settings are changed.
#[tauri::command]
pub fn dim_screen(window: WebviewWindow, state: State<'_, Controls>, level: u8) -> Result<(), ()> {
    if window.label() != "dock" || !(35..=100).contains(&level) {
        return Err(());
    }
    let mut current = state.dimmer.lock().unwrap();
    unsafe {
        if level == 100 {
            if let Some(handle) = *current {
                let _ = ShowWindow(HWND(handle as _), SW_HIDE);
            }
            return Ok(());
        }
        let monitor = window.primary_monitor().map_err(|_| ())?.ok_or(())?;
        let hwnd = match *current {
            Some(h) => HWND(h as _),
            None => {
                let class = w!("DeskIslandDimmer");
                let instance = HINSTANCE(GetModuleHandleW(None).map_err(|_| ())?.0);
                RegisterClassW(&WNDCLASSW {
                    lpfnWndProc: Some(dimmer_proc),
                    hInstance: instance,
                    hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
                    lpszClassName: class,
                    ..Default::default()
                });
                let h = CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    class,
                    None,
                    WS_POPUP,
                    0,
                    0,
                    0,
                    0,
                    None,
                    None,
                    Some(instance),
                    None,
                )
                .map_err(|_| ())?;
                *current = Some(h.0 as isize);
                h
            }
        };
        SetLayeredWindowAttributes(
            hwnd,
            COLORREF(0),
            ((100 - level) as f32 * 2.55) as u8,
            LWA_ALPHA,
        )
        .map_err(|_| ())?;
        SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            monitor.position().x,
            monitor.position().y,
            monitor.size().width as i32,
            monitor.size().height as i32,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        .map_err(|_| ())
    }
}

#[tauri::command]
pub async fn power_action(window: WebviewWindow, action: String) -> Result<(), ()> {
    if window.label() != "dock" || !window.is_focused().unwrap_or(false) {
        return Err(());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mode = match action.as_str() {
            "sleep" => {
                return unsafe { SetSuspendState(false, false, false) }
                    .then_some(())
                    .ok_or(())
            }
            "restart" => "/r",
            "shutdown" => "/s",
            _ => return Err(()),
        };
        let root = std::env::var_os("SystemRoot").ok_or(())?;
        let status = std::process::Command::new(
            std::path::PathBuf::from(root)
                .join("System32")
                .join("shutdown.exe"),
        )
        .args([mode, "/t", "0"])
        .creation_flags(0x08000000)
        .status()
        .map_err(|_| ())?;
        status.success().then_some(()).ok_or(())
    })
    .await
    .map_err(|_| ())?
}

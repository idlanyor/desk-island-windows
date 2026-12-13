use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};

use tauri::AppHandle;
use windows::core::w;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, IsWindowVisible, ShowWindowAsync, SW_HIDE, SW_SHOWNA,
};

const GUARD: &str = "--desk-island-taskbar-guard";

fn taskbar() -> Option<HWND> {
    unsafe { FindWindowW(w!("Shell_TrayWnd"), None).ok() }
}

// A pipe closes even on an unexpected parent exit. Only restore a window
// this process actually hid, and never change Explorer's auto-hide settings.
pub fn run_guard() -> bool {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(GUARD)) {
        return false;
    }
    let mut owned = None;
    let mut input = std::io::stdin().lock();
    while input.read_exact(&mut [0]).is_ok() {
        if let Some(hwnd) = taskbar() {
            unsafe {
                if IsWindowVisible(hwnd).as_bool() && ShowWindowAsync(hwnd, SW_HIDE).as_bool() {
                    owned = Some(hwnd);
                }
            }
        }
    }
    if let Some(hwnd) = owned.filter(|h| Some(*h) == taskbar()) {
        unsafe {
            let _ = ShowWindowAsync(hwnd, SW_SHOWNA);
        }
    }
    true
}

#[derive(Default)]
pub struct Guard(Option<Child>);

impl Guard {
    pub fn update(&mut self, hide: bool) -> bool {
        if !hide {
            if let Some(mut child) = self.0.take() {
                // wait() closes the child's stdin before waiting.
                let _ = child.wait();
            }
            return false;
        }
        if self.0.is_none() {
            self.0 = std::env::current_exe()
                .and_then(|exe| {
                    Command::new(exe)
                        .arg(GUARD)
                        .stdin(Stdio::piped())
                        .creation_flags(0x08000000) // CREATE_NO_WINDOW
                        .spawn()
                })
                .map_err(|e| eprintln!("[dock] taskbar guard: {e}"))
                .ok();
        }
        if let Some(child) = self.0.as_mut() {
            if child.stdin.as_mut().unwrap().write_all(&[1]).is_err() {
                self.0 = None;
            }
        }
        self.0.is_some() && taskbar().is_some_and(|h| unsafe { !IsWindowVisible(h).as_bool() })
    }
}

#[tauri::command]
pub fn hide_taskbar(app: AppHandle, hide: bool) -> Result<(), String> {
    let mut settings = crate::config::get_settings(app.clone());
    settings["dock"]["hideTaskbar"] = hide.into();
    crate::config::save_settings(app, settings)
}

//! The status pill at the bottom right of the Dock: it opens Windows' own
//! flyouts and can briefly bring back the hidden taskbar for its tray.
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::State;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
    VIRTUAL_KEY, VK_LWIN,
};

#[derive(Default)]
pub struct Controls {
    tray_until: Mutex<Option<Instant>>,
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
pub fn reveal_tray(state: State<'_, Controls>) {
    *state.tray_until.lock().unwrap() = Some(Instant::now() + Duration::from_secs(15));
}

/// Opens a Windows shell flyout the way its keyboard shortcut does:
/// quick settings (Win + A) or notifications and calendar (Win + N).
#[tauri::command]
pub fn shell_flyout(which: String) -> bool {
    let letter = match which.as_str() {
        "quick" => VIRTUAL_KEY(b'A' as u16),
        "notifications" => VIRTUAL_KEY(b'N' as u16),
        _ => return false,
    };
    let key = |vk: VIRTUAL_KEY, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) },
                ..Default::default()
            },
        },
    };
    let inputs = [
        key(VK_LWIN, false),
        key(letter, false),
        key(letter, true),
        key(VK_LWIN, true),
    ];
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) == inputs.len() as u32 }
}

//! Per-user personalization only. The UI cannot specify a registry key or value name.
use serde::{Deserialize, Serialize};
use std::{fs, path::Path, sync::Mutex};
use tauri::{AppHandle, Emitter, WebviewWindow};
use windows::core::{w, BOOL};
use windows::Win32::{
    Foundation::{LPARAM, WPARAM},
    Graphics::Dwm::DwmGetColorizationColor,
    UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    },
};
use windows_registry::{Key, Transaction, Type, CURRENT_USER};

const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
const NAMES: [&str; 3] = [
    "AppsUseLightTheme",
    "SystemUsesLightTheme",
    "EnableTransparency",
];
type Values = [Option<bool>; 3];
static LOCK: Mutex<()> = Mutex::new(());

fn read(key: &Key) -> Result<Values, String> {
    let mut values = [None; 3];
    for (i, name) in NAMES.iter().enumerate() {
        match key.get_value(name) {
            Ok(v)
                if v.ty() == Type::U32
                    && (v.as_ref() == [0, 0, 0, 0] || v.as_ref() == [1, 0, 0, 0]) =>
            {
                values[i] = Some(v[0] == 1);
            }
            Ok(_) => return Err(format!("Nilai {name} tidak dikenali.")),
            Err(e) if e.code().0 as u32 == 0x80070002 => (),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(values)
}

#[derive(Clone, Serialize, PartialEq)]
pub struct Style {
    light: bool,
    system_light: bool,
    accent: String,
}

#[tauri::command]
pub fn windows_style() -> Style {
    let key = CURRENT_USER.open(KEY).ok();
    let light = |name: &str| key.as_ref().and_then(|k| k.get_u32(name).ok()) == Some(1);
    let mut color = 0x0078d4;
    unsafe {
        let _ = DwmGetColorizationColor(&mut color, &mut BOOL(0));
    }
    Style {
        light: light(NAMES[0]),
        system_light: light(NAMES[1]),
        accent: format!("#{:06x}", color & 0xffffff),
    }
}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last = windows_style();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let current = windows_style();
            if current != last {
                let _ = app.emit("windows-style", &current);
                last = current;
            }
        }
    });
}

#[derive(Default, Debug, Serialize, Deserialize, PartialEq)]
struct Backup {
    original: Values,
    changed: [bool; 3],
}

impl Backup {
    fn record(&mut self, before: Values, after: Values) {
        for i in 0..3 {
            if before[i] != after[i] && !self.changed[i] {
                self.original[i] = before[i];
                self.changed[i] = true;
            }
        }
    }
    fn restored(&self, mut current: Values) -> Values {
        for (i, value) in current.iter_mut().enumerate() {
            if self.changed[i] {
                *value = self.original[i];
            }
        }
        current
    }
}

fn load(path: &Path) -> Result<Option<Backup>, String> {
    match fs::read(path) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| "Cadangan Windows tidak valid.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn windows_tweaks(app: AppHandle, window: WebviewWindow) -> Result<(Values, bool), String> {
    if window.label() != "settings" {
        return Err("Buka Pengaturan.".into());
    }
    let key = CURRENT_USER.open(KEY).map_err(|e| e.to_string())?;
    let file = crate::config::config_dir(&app).join("windows-backup.json");
    Ok((read(&key)?, load(&file)?.is_some()))
}

fn apply(path: &Path, expected: Values, changes: Values, restore: bool) -> Result<(), String> {
    let _lock = LOCK.lock().map_err(|_| "Pengaturan sedang digunakan.")?;
    let tx = Transaction::new().map_err(|e| e.to_string())?;
    let key = CURRENT_USER
        .options()
        .transaction(&tx)
        .read()
        .write()
        .open(KEY)
        .map_err(|e| e.to_string())?;
    let before = read(&key)?;
    if before != expected {
        return Err("Preferensi Windows berubah. Muat ulang sebelum menerapkan.".into());
    }
    let previous = load(path)?;
    let after = if restore {
        previous
            .ok_or("Cadangan tidak ditemukan.")?
            .restored(before)
    } else {
        let after = std::array::from_fn(|i| changes[i].or(before[i]));
        if after == before {
            return Ok(());
        }
        let mut backup = previous.unwrap_or_default();
        backup.record(before, after);
        let temp = path.with_extension("tmp");
        let data = serde_json::to_vec_pretty(&backup).map_err(|e| e.to_string())?;
        fs::write(&temp, data)
            .and_then(|_| fs::rename(temp, path))
            .map_err(|e| e.to_string())?;
        after
    };
    for (i, name) in NAMES.iter().enumerate() {
        if before[i] == after[i] {
            continue;
        }
        match after[i] {
            Some(v) => key.set_u32(name, u32::from(v)),
            None => key.remove_value(name),
        }
        .map_err(|e| e.to_string())?;
    }
    drop(key);
    tx.commit().map_err(|e| e.to_string())?;
    if restore {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn apply_windows_tweaks(
    app: AppHandle,
    window: WebviewWindow,
    expected: Values,
    changes: Values,
    restore: bool,
) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("Buka Pengaturan.".into());
    }
    let path = crate::config::config_dir(&app).join("windows-backup.json");
    tauri::async_runtime::spawn_blocking(move || {
        apply(&path, expected, changes, restore)?;
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                WPARAM(0),
                LPARAM(w!("ImmersiveColorSet").as_ptr() as isize),
                SMTO_ABORTIFHUNG,
                150,
                None,
            );
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_first_value_and_leaves_untouched_preferences_alone() {
        let mut b = Backup::default();
        b.record(
            [Some(false), None, Some(false)],
            [Some(true), None, Some(false)],
        );
        b.record(
            [Some(true), None, Some(true)],
            [Some(false), Some(true), Some(true)],
        );
        let data = serde_json::to_vec(&b).unwrap();
        let saved: Backup = serde_json::from_slice(&data).unwrap();
        assert_eq!(
            saved.restored([Some(true); 3]),
            [Some(false), None, Some(true)]
        );
    }
}

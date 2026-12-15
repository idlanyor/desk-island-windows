//! User-editable settings in the app config folder
//! (`%APPDATA%\app.deskisland.desktop\`): shortcuts.json and an optional adzan.mp3.

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::shell;

#[derive(Clone, Serialize, Deserialize)]
pub struct Shortcut {
    pub name: String,
    /// Anything Explorer can open: an .exe, a .lnk, a folder, a URL, `ms-settings:` ...
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<String>,
}

#[derive(Serialize)]
pub struct ShortcutView {
    target: Option<String>,
    name: String,
    path: String,
    args: Option<String>,
    icon: Option<String>,
    /// Folders open as a stack in the Dock.
    folder: bool,
}

pub fn config_dir(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_config_dir().expect("no config dir");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn default_shortcuts() -> Vec<Shortcut> {
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let roaming = std::env::var("APPDATA").unwrap_or_default();
    let s = |name: &str, path: String| Shortcut { name: name.into(), path, args: None };
    vec![
        s("Chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe".into()),
        s("File Explorer", r"C:\Windows\explorer.exe".into()),
        s("VS Code", format!(r"{local}\Programs\Microsoft VS Code\Code.exe")),
        s(
            "WhatsApp",
            format!(r"{roaming}\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\WhatsApp Web.lnk"),
        ),
        s("Task Manager", r"C:\Windows\System32\Taskmgr.exe".into()),
        s("Pengaturan", "ms-settings:".into()),
    ]
}

fn load_shortcuts(app: &AppHandle) -> Vec<Shortcut> {
    let file = config_dir(app).join("shortcuts.json");
    if let Ok(text) = fs::read_to_string(&file) {
        match serde_json::from_str(&text) {
            Ok(list) => return list,
            Err(e) => eprintln!("[config] shortcuts.json is invalid, using defaults: {e}"),
        }
        return default_shortcuts();
    }
    let list = default_shortcuts();
    let _ = fs::write(&file, serde_json::to_string_pretty(&list).unwrap());
    list
}

#[tauri::command]
pub fn get_shortcuts(app: AppHandle, window: tauri::WebviewWindow) -> Vec<ShortcutView> {
    let size = if window.label() == "dock" { 96 } else { 32 };
    let list = load_shortcuts(&app);
    shell::with_com(move || {
        list.into_iter()
            .map(|s| ShortcutView {
                target: if size == 96 && s.path.to_ascii_lowercase().ends_with(".lnk") {
                    crate::preview::resolve_link(&s.path)
                } else { None },
                icon: shell::icon_data_url(&s.path, size),
                folder: std::path::Path::new(&s.path).is_dir(),
                name: s.name,
                path: s.path,
                args: s.args,
            })
            .collect()
    })
}

#[tauri::command]
pub fn launch(path: String, args: Option<String>) -> bool {
    shell::launch(&path, args.as_deref())
}

#[tauri::command]
pub fn open_app(app_id: String) -> bool {
    shell::launch(&shell::app_folder_path(&app_id), None)
}

#[tauri::command]
pub fn open_config_dir(app: AppHandle) -> bool {
    let dir = config_dir(&app);
    shell::launch(&dir.to_string_lossy(), None)
}

/// Pinned copies of dropped shortcuts, like Windows keeps its own copies in
/// `User Pinned\TaskBar`: the Dock keeps working if the original is deleted.
fn pinned_dir(app: &AppHandle) -> PathBuf {
    config_dir(app).join("pinned")
}

/// A file name in `dir` for `stem.ext` that is not taken yet.
fn free_name(dir: &std::path::Path, stem: &str, ext: &str) -> PathBuf {
    let clean: String = stem
        .chars()
        .map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let stem = if clean.trim().is_empty() { "Shortcut".into() } else { clean };
    (1..)
        .map(|n| match n {
            1 => dir.join(format!("{stem}.{ext}")),
            n => dir.join(format!("{stem} ({n}).{ext}")),
        })
        .find(|p| !p.exists())
        .unwrap()
}

#[derive(Serialize)]
pub struct PinnedLink {
    path: String,
    target: Option<String>,
}

/// Copies a dropped .lnk or .url into the pinned folder and returns the copy,
/// with the program it points at (to avoid pinning the same app twice).
#[tauri::command]
pub fn dock_pin_link(app: AppHandle, window: tauri::WebviewWindow, path: String) -> Result<PinnedLink, String> {
    if window.label() != "dock" {
        return Err("dock only".into());
    }
    let source = PathBuf::from(&path);
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|e| e == "lnk" || e == "url")
        .ok_or("not a shortcut")?;
    let dir = pinned_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = source.file_stem().and_then(|s| s.to_str()).unwrap_or("Shortcut");
    let copy = free_name(&dir, stem, &ext);
    fs::copy(&source, &copy).map_err(|e| e.to_string())?;
    let copy = copy.to_string_lossy().into_owned();
    let target = if ext == "lnk" {
        let link = copy.clone();
        shell::with_com(move || crate::preview::resolve_link(&link))
    } else {
        None
    };
    Ok(PinnedLink { path: copy, target })
}

/// Deletes a pinned copy once it leaves the Dock. Anything outside the
/// pinned folder (the user's own files) is never touched.
#[tauri::command]
pub fn dock_unpin_link(app: AppHandle, path: String) {
    let dir = pinned_dir(&app);
    let file = PathBuf::from(&path);
    let inside = file
        .parent()
        .and_then(|p| p.canonicalize().ok())
        .zip(dir.canonicalize().ok())
        .is_some_and(|(parent, dir)| parent == dir);
    if inside {
        let _ = fs::remove_file(file);
    }
}

/// Pinned copies no shortcut uses any more, e.g. after a shortcut was
/// removed in Settings rather than from the Dock.
fn unused_pins(files: Vec<PathBuf>, list: &[Shortcut]) -> Vec<PathBuf> {
    let norm = |p: &str| p.replace('/', "\\").to_lowercase();
    let used: std::collections::HashSet<String> = list.iter().map(|s| norm(&s.path)).collect();
    files
        .into_iter()
        .filter(|f| !used.contains(&norm(&f.to_string_lossy())))
        .collect()
}

fn prune_pins(app: &AppHandle, list: &[Shortcut]) {
    let Ok(entries) = fs::read_dir(pinned_dir(app)) else {
        return;
    };
    let files = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .collect();
    for file in unused_pins(files, list) {
        let _ = fs::remove_file(file);
    }
}

#[cfg(test)]
mod pin_tests {
    use super::{free_name, unused_pins, Shortcut};
    use std::path::PathBuf;

    #[test]
    fn only_copies_no_shortcut_uses_are_unused() {
        let dir = PathBuf::from(r"C:\Cfg\pinned");
        let files = vec![dir.join("CorelDRAW.lnk"), dir.join("Old.lnk")];
        let list = vec![Shortcut { name: "Corel".into(), path: r"c:/cfg/PINNED/coreldraw.lnk".into(), args: None }];
        assert_eq!(unused_pins(files, &list), vec![dir.join("Old.lnk")]);
    }

    #[test]
    fn picks_a_free_sanitised_name() {
        let dir = std::env::temp_dir().join(format!("desk-island-pin-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = free_name(&dir, "Corel: DRAW?", "lnk");
        assert_eq!(first.file_name().unwrap(), "Corel_ DRAW_.lnk");
        std::fs::write(&first, b"").unwrap();
        assert_eq!(free_name(&dir, "Corel: DRAW?", "lnk").file_name().unwrap(), "Corel_ DRAW_ (2).lnk");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[tauri::command]
pub fn save_shortcuts(app: AppHandle, list: Vec<Shortcut>) -> Result<(), String> {
    let file = config_dir(&app).join("shortcuts.json");
    let text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    fs::write(&file, text).map_err(|e| e.to_string())?;
    prune_pins(&app, &list);
    let _ = app.emit("shortcuts-changed", ());
    Ok(())
}

/// App settings as stored JSON. Defaults live in the frontend (settings-defaults.js),
/// so the backend only persists and broadcasts them.
#[tauri::command]
pub fn get_settings(app: AppHandle) -> serde_json::Value {
    let file = config_dir(&app).join("settings.json");
    fs::read_to_string(file)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

#[tauri::command]
pub fn save_settings(app: AppHandle, settings: serde_json::Value) -> Result<(), String> {
    let file = config_dir(&app).join("settings.json");
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&file, text).map_err(|e| e.to_string())?;
    let _ = app.emit("settings-changed", settings);
    Ok(())
}

/// Must match the main window's args: all webviews share one WebView2 environment.
pub const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

pub fn show_settings_window(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("settings") {
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Pengaturan · Desk Island")
        .inner_size(820.0, 640.0)
        .min_inner_size(680.0, 480.0)
        .center()
        .additional_browser_args(BROWSER_ARGS)
        .build()?;
    Ok(())
}

/// Async on purpose: creating a window from a sync command deadlocks on Windows.
#[tauri::command]
pub async fn open_settings(app: AppHandle) -> Result<(), String> {
    show_settings_window(&app).map_err(|e| e.to_string())
}

/// Demo mode (env `DESK_ISLAND_DEMO=1`): the island shows sample data instead of the user's
/// notifications, clipboard, media and network — used for README screenshots.
#[tauri::command]
pub fn is_demo() -> bool {
    std::env::var("DESK_ISLAND_DEMO").is_ok_and(|v| v == "1")
}

/// Demo mode only: records the island's current size (logical px) to
/// `%TEMP%\desk-island-demo.json`, so screenshot tooling can crop exactly to it.
#[tauri::command]
pub fn demo_island_size(w: f64, h: f64) {
    if is_demo() {
        let path = std::env::temp_dir().join("desk-island-demo.json");
        let _ = fs::write(path, format!("{{\"w\":{w},\"h\":{h}}}"));
    }
}

/// Full path of adzan.mp3 in the config folder, if the user put one there.
#[tauri::command]
pub fn adzan_path(app: AppHandle) -> Option<String> {
    let f = config_dir(&app).join("adzan.mp3");
    f.exists().then(|| f.to_string_lossy().into_owned())
}

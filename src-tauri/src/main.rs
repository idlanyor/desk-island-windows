// Hide the console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod clip;
mod config;
mod media;
mod notif;
mod search;
mod shell;
mod stats;
mod web;

use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow};

/// Area of the window (logical px, relative to the window) where hover is tracked.
/// When `interactive` is true the area also catches clicks; otherwise the whole window
/// stays click-through (used for the hidden state's trigger zone at the top edge).
#[derive(Clone, Copy, Default)]
struct HitRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    interactive: bool,
}

#[derive(Default)]
struct IslandState {
    hit: Mutex<HitRect>,
}

/// Called by the frontend whenever the island changes size.
#[tauri::command]
fn set_hit_rect(
    state: tauri::State<'_, Arc<IslandState>>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    interactive: bool,
) {
    *state.hit.lock().unwrap() = HitRect { x, y, w, h, interactive };
}

/// Put the window at the top-centre of the primary monitor.
fn place_window(win: &WebviewWindow) -> tauri::Result<()> {
    if let Some(m) = win.primary_monitor()? {
        let size = win.outer_size()?;
        let x = m.position().x + (m.size().width as i32 - size.width as i32) / 2;
        let y = m.position().y;
        win.set_position(PhysicalPosition::new(x, y))?;
    }
    Ok(())
}

/// While the window ignores the mouse, the webview cannot see hover events,
/// so the cursor position is polled here and hover is reported to the frontend.
fn spawn_hover_watcher(app: AppHandle, state: Arc<IslandState>) {
    thread::spawn(move || {
        let mut was_inside: Option<bool> = None;
        let mut was_ignoring: Option<bool> = None;
        loop {
            thread::sleep(Duration::from_millis(40));
            let Some(win) = app.get_webview_window("main") else { continue };
            let (Ok(cur), Ok(pos), Ok(scale)) =
                (app.cursor_position(), win.outer_position(), win.scale_factor())
            else {
                continue;
            };
            let r = *state.hit.lock().unwrap();
            let lx = (cur.x - pos.x as f64) / scale;
            let ly = (cur.y - pos.y as f64) / scale;
            let inside = lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h;

            let ignore = !(inside && r.interactive);
            if was_ignoring != Some(ignore) {
                let _ = win.set_ignore_cursor_events(ignore);
                was_ignoring = Some(ignore);
            }
            if was_inside != Some(inside) {
                let _ = win.emit("island-hover", inside);
                was_inside = Some(inside);
            }
        }
    });
}

fn main() {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

    let state = Arc::new(IslandState::default());
    let search_state: search::Shared = Arc::new(search::SearchState::default());
    let launcher_key = Shortcut::new(Some(Modifiers::ALT), Code::Space);

    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed && shortcut == &launcher_key {
                        search::toggle(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(state.clone())
        .manage(search_state.clone())
        // The launcher hides as soon as it loses focus (click elsewhere, Alt+Tab).
        .on_window_event(|window, event| {
            if window.label() == "search" {
                if let tauri::WindowEvent::Focused(false) = event {
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_hit_rect,
            config::get_shortcuts,
            config::launch,
            config::open_app,
            config::open_config_dir,
            config::adzan_path,
            config::save_shortcuts,
            config::get_settings,
            config::save_settings,
            config::open_settings,
            config::is_demo,
            config::demo_island_size,
            media::media_control,
            media::set_volume,
            media::toggle_mute,
            clip::set_clipboard,
            web::fetch_text,
            search::search_query,
            search::search_icons,
            search::search_open,
            search::hide_search,
        ])
        .setup(move |app| {
            let win = app.get_webview_window("main").expect("main window missing");
            place_window(&win)?;
            win.set_ignore_cursor_events(true)?;

            let settings = MenuItem::with_id(app, "settings", "Pengaturan…", true, None::<&str>)?;
            let folder = MenuItem::with_id(app, "folder", "Buka folder pengaturan", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Keluar", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&settings, &folder, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Desk Island")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "settings" => {
                        if let Err(e) = config::show_settings_window(app) {
                            eprintln!("[settings] cannot open window: {e}");
                        }
                    }
                    "folder" => {
                        config::open_config_dir(app.clone());
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // Launcher: Alt+Space
            search::load_usage(app.handle(), &search_state);
            search::spawn_indexer(search_state.clone());
            if let Err(e) = app.global_shortcut().register(launcher_key) {
                eprintln!("[search] cannot register Alt+Space: {e}");
            }

            stats::spawn(app.handle().clone());
            clip::spawn_watcher(app.handle().clone());
            notif::spawn_watcher(app.handle().clone());
            media::spawn_watcher(app.handle().clone());
            spawn_hover_watcher(app.handle().clone(), state.clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Desk Island");
}

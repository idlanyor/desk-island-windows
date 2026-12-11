//! Spotlight-style launcher backend: indexes installed apps (shell:AppsFolder, incl. Store apps)
//! and files in the user's folders, ranks matches for a query, opens results, and remembers
//! which results get opened so frequent ones rank higher.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use windows::core::HSTRING;
use windows::Win32::UI::Shell::{
    BHID_EnumItems, IEnumShellItems, IShellItem, SHCreateItemFromParsingName, SIGDN_NORMALDISPLAY,
    SIGDN_PARENTRELATIVEPARSING,
};
use windows::Win32::System::Com::CoTaskMemFree;

use crate::{config, shell};

#[derive(Clone)]
struct Entry {
    /// "app" | "file" | "folder"
    kind: &'static str,
    title: String,
    title_lc: String,
    /// What gets opened: `shell:AppsFolder\<id>` for apps, a full path otherwise.
    target: String,
    /// Shown under the title.
    subtitle: String,
    /// Folder depth below its root (files only): deeper = slightly lower rank.
    depth: u8,
}

#[derive(Serialize, Clone)]
pub struct Hit {
    kind: &'static str,
    title: String,
    subtitle: String,
    target: String,
}

#[derive(Default)]
pub struct SearchState {
    apps: RwLock<Vec<Entry>>,
    files: RwLock<Vec<Entry>>,
    usage: Mutex<HashMap<String, u32>>,
    icons: Mutex<HashMap<String, Option<String>>>,
}

pub type Shared = Arc<SearchState>;

// ---------- indexing: apps ----------

fn shell_string(item: &IShellItem, kind: windows::Win32::UI::Shell::SIGDN) -> Option<String> {
    unsafe {
        let p = item.GetDisplayName(kind).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as _));
        s
    }
}

/// Everything in the Start menu's "All apps" list (Win32 + Store apps).
fn index_apps() -> Vec<Entry> {
    shell::with_com(|| unsafe {
        let mut out = Vec::new();
        let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from("shell:AppsFolder"), None) else {
            return out;
        };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None, &BHID_EnumItems) else { return out };
        loop {
            let mut batch: [Option<IShellItem>; 32] = Default::default();
            let mut fetched = 0u32;
            if items.Next(&mut batch, Some(&mut fetched as *mut u32)).is_err() || fetched == 0 {
                break;
            }
            for item in batch.iter().take(fetched as usize).flatten() {
                let (Some(name), Some(id)) =
                    (shell_string(item, SIGDN_NORMALDISPLAY), shell_string(item, SIGDN_PARENTRELATIVEPARSING))
                else {
                    continue;
                };
                let lc = name.to_lowercase();
                let id_lc = id.to_lowercase();
                // Skip noise that the Start menu also lists: uninstallers, and links to
                // websites / manuals / readmes rather than programs.
                const DOC_EXT: &[&str] = &[".url", ".chm", ".txt", ".html", ".htm", ".pdf", ".rtf", ".md"];
                if lc.contains("uninstall")
                    || lc.contains("hapus instalan")
                    || lc.ends_with(" readme")
                    || id_lc.starts_with("http://")
                    || id_lc.starts_with("https://")
                    || DOC_EXT.iter().any(|ext| id_lc.ends_with(ext))
                {
                    continue;
                }
                let target = shell::app_folder_path(&id);
                out.push(Entry { kind: "app", title_lc: lc, title: name, target, subtitle: "Aplikasi".into(), depth: 0 });
            }
        }
        out.sort_by(|a, b| a.title_lc.cmp(&b.title_lc));
        out.dedup_by(|a, b| a.title_lc == b.title_lc);
        out
    })
}

// ---------- indexing: files ----------

const MAX_FILES: usize = 120_000;
const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", "appdata", "vendor", "__pycache__", "venv", ".venv", "dist-newstyle",
    "$recycle.bin", "bower_components", "site-packages", "obj",
];

fn walk(root: &Path, dir: &Path, depth: u8, max_depth: u8, label: &str, out: &mut Vec<Entry>) {
    if out.len() >= MAX_FILES {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        if out.len() >= MAX_FILES {
            return;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let lc = name.to_lowercase();
        if name.starts_with('.') || name.starts_with('~') || lc == "desktop.ini" || lc == "thumbs.db" {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue; // junctions like "My Music" loop back
        }
        let path = entry.path();
        let rel_parent = path
            .parent()
            .and_then(|p| p.strip_prefix(root).ok())
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let subtitle = if rel_parent.is_empty() { label.to_string() } else { format!("{label}\\{rel_parent}") };
        if ft.is_dir() {
            if SKIP_DIRS.contains(&lc.as_str()) {
                continue;
            }
            out.push(Entry { kind: "folder", title_lc: lc, title: name, target: path.to_string_lossy().into(), subtitle, depth });
            if depth < max_depth {
                walk(root, &path, depth + 1, max_depth, label, out);
            }
        } else {
            out.push(Entry { kind: "file", title_lc: lc, title: name, target: path.to_string_lossy().into(), subtitle, depth });
        }
    }
}

fn known_folder(name: &str) -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("USERPROFILE")?);
    let p = home.join(name);
    p.is_dir().then_some(p)
}

fn index_files() -> Vec<Entry> {
    let mut out = Vec::new();
    let mut done: Vec<PathBuf> = Vec::new();
    for (folder, depth) in [("Desktop", 4), ("Documents", 5), ("Downloads", 3), ("Pictures", 3), ("Videos", 3), ("Music", 3)] {
        if let Some(root) = known_folder(folder) {
            walk(&root, &root, 0, depth, folder, &mut out);
            done.push(root);
        }
    }
    // Project folders etc. directly in the user's home.
    if let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
        if let Ok(rd) = fs::read_dir(&home) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                let lc = name.to_lowercase();
                let path = e.path();
                if name.starts_with('.') || done.contains(&path) || !e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                    continue;
                }
                if SKIP_DIRS.contains(&lc.as_str())
                    || ["onedrive", "saved games", "searches", "links", "contacts", "favorites", "3d objects"].contains(&lc.as_str())
                {
                    continue;
                }
                out.push(Entry {
                    kind: "folder",
                    title_lc: lc,
                    title: name.clone(),
                    target: path.to_string_lossy().into(),
                    subtitle: "Folder user".into(),
                    depth: 0,
                });
                walk(&path, &path, 1, 3, &name, &mut out);
            }
        }
    }
    out
}

/// Builds both indexes in the background and refreshes them every 15 minutes.
pub fn spawn_indexer(state: Shared) {
    thread::spawn(move || loop {
        let apps = index_apps();
        *state.apps.write().unwrap() = apps;
        let files = index_files();
        *state.files.write().unwrap() = files;
        thread::sleep(Duration::from_secs(15 * 60));
    });
}

// ---------- ranking ----------

/// Score of one query word against a lower-cased name; None when it doesn't match.
fn word_score(name: &str, w: &str) -> Option<i32> {
    if name == w {
        return Some(1000);
    }
    if name.starts_with(w) {
        return Some(800);
    }
    // Start of a word inside the name ("google chrome", "my-file_name.txt")
    let bytes = name.as_bytes();
    if let Some(pos) = name
        .match_indices(w)
        .map(|(i, _)| i)
        .find(|&i| i > 0 && matches!(bytes[i - 1], b' ' | b'-' | b'_' | b'.' | b'(' | b'['))
    {
        return Some(650 - pos.min(50) as i32);
    }
    if let Some(pos) = name.find(w) {
        return Some(450 - pos.min(50) as i32);
    }
    if w.chars().count() < 2 {
        return None;
    }
    // Initials ("vsc" → "visual studio code", "gc" → "google chrome")
    let initials: String = name
        .split(|c: char| c == ' ' || c == '-' || c == '_' || c == '.')
        .filter_map(|part| part.chars().next())
        .collect();
    if initials.starts_with(w) {
        return Some(380);
    }
    if initials.contains(w) {
        return Some(300);
    }
    // Letters in order, but close together (typos/abbreviations like "chrm", "notpad").
    // Loose matches ("wifi" in "WIndows deFender fIrewall") would only add noise.
    let mut it = name.chars();
    let mut gaps = 0;
    for c in w.chars() {
        let mut found = false;
        for n in it.by_ref() {
            if n == c {
                found = true;
                break;
            }
            gaps += 1;
        }
        if !found {
            return None;
        }
    }
    let first = name.find(w.chars().next()?).unwrap_or(0) as i32;
    let spread = gaps - first; // gaps between matched letters, not before the first one
    (spread <= (w.chars().count() as i32 / 2).max(1)).then(|| 200 - spread * 20)
}

fn score(e: &Entry, words: &[String], usage: &HashMap<String, u32>) -> Option<i32> {
    let mut total = 0;
    for w in words {
        let s = word_score(&e.title_lc, w)?;
        // Typo-tolerant letter matching only for apps: across tens of thousands of
        // files it mostly surfaces noise.
        if e.kind != "app" && s < 300 {
            return None;
        }
        total += s;
    }
    total -= (e.title_lc.len() as i32 - words.iter().map(|w| w.len() as i32).sum::<i32>()).clamp(0, 60);
    if e.kind == "app" {
        total += 150;
    } else {
        total -= e.depth as i32 * 15;
    }
    total += (usage.get(&e.target).copied().unwrap_or(0) as i32 * 40).min(400);
    Some(total)
}

fn rank(entries: &[Entry], words: &[String], usage: &HashMap<String, u32>, limit: usize) -> Vec<Hit> {
    let mut scored: Vec<(i32, &Entry)> = entries.iter().filter_map(|e| score(e, words, usage).map(|s| (s, e))).collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.title_lc.len().cmp(&b.1.title_lc.len())));
    scored
        .into_iter()
        .take(limit)
        .map(|(_, e)| Hit { kind: e.kind, title: e.title.clone(), subtitle: e.subtitle.clone(), target: e.target.clone() })
        .collect()
}

// ---------- usage (persisted) ----------

fn usage_file(app: &AppHandle) -> PathBuf {
    config::config_dir(app).join("search-usage.json")
}

pub fn load_usage(app: &AppHandle, state: &Shared) {
    if let Ok(text) = fs::read_to_string(usage_file(app)) {
        if let Ok(map) = serde_json::from_str::<HashMap<String, u32>>(&text) {
            *state.usage.lock().unwrap() = map;
        }
    }
}

// ---------- commands ----------

#[derive(Serialize)]
pub struct Results {
    apps: Vec<Hit>,
    files: Vec<Hit>,
    /// False while the file index is still being built (first seconds after start).
    files_ready: bool,
}

#[tauri::command]
pub fn search_query(state: tauri::State<'_, Shared>, query: String) -> Results {
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(String::from).collect();
    let usage = state.usage.lock().unwrap().clone();
    let files = state.files.read().unwrap();
    let files_ready = !files.is_empty();
    if words.is_empty() {
        // Empty query: the most-used apps.
        let apps = state.apps.read().unwrap();
        let mut used: Vec<&Entry> = apps.iter().filter(|e| usage.contains_key(&e.target)).collect();
        used.sort_by(|a, b| usage[&b.target].cmp(&usage[&a.target]));
        let apps = used
            .into_iter()
            .take(6)
            .map(|e| Hit { kind: e.kind, title: e.title.clone(), subtitle: e.subtitle.clone(), target: e.target.clone() })
            .collect();
        return Results { apps, files: vec![], files_ready };
    }
    let apps = rank(&state.apps.read().unwrap(), &words, &usage, 6);
    let files = rank(&files, &words, &usage, 6);
    Results { apps, files, files_ready }
}

/// Icons (PNG data URLs) for result targets, cached.
#[tauri::command]
pub fn search_icons(state: tauri::State<'_, Shared>, targets: Vec<String>) -> Vec<Option<String>> {
    let missing: Vec<String> = {
        let cache = state.icons.lock().unwrap();
        targets.iter().filter(|t| !cache.contains_key(*t)).cloned().collect()
    };
    if !missing.is_empty() {
        let found = shell::with_com(move || {
            missing.into_iter().map(|t| { let i = shell::icon_data_url(&t, 32); (t, i) }).collect::<Vec<_>>()
        });
        let mut cache = state.icons.lock().unwrap();
        if cache.len() > 2000 {
            cache.clear();
        }
        cache.extend(found);
    }
    let cache = state.icons.lock().unwrap();
    targets.iter().map(|t| cache.get(t).cloned().flatten()).collect()
}

/// Opens a result (or reveals a file in Explorer) and counts it for ranking.
#[tauri::command]
pub fn search_open(app: AppHandle, state: tauri::State<'_, Shared>, target: String, reveal: bool) -> bool {
    let ok = if reveal {
        shell::launch("explorer.exe", Some(&format!("/select,\"{target}\"")))
    } else {
        shell::launch(&target, None)
    };
    if ok {
        let snapshot = {
            let mut usage = state.usage.lock().unwrap();
            *usage.entry(target).or_insert(0) += 1;
            usage.clone()
        };
        let _ = fs::write(usage_file(&app), serde_json::to_string(&snapshot).unwrap_or_default());
        hide(&app);
    }
    ok
}

// ---------- window ----------

pub fn hide(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("search") {
        let _ = w.hide();
    }
}

#[tauri::command]
pub fn hide_search(app: AppHandle) {
    hide(&app);
}

/// Shows the launcher centred in the upper part of the monitor under the cursor, or hides it.
pub fn toggle(app: &AppHandle) {
    let Some(w) = app.get_webview_window("search") else { return };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| w.primary_monitor().ok().flatten());
    if let (Some(m), Ok(size)) = (monitor, w.outer_size()) {
        let x = m.position().x + (m.size().width as i32 - size.width as i32) / 2;
        let y = m.position().y + (m.size().height as f64 * 0.18) as i32;
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit("search-open", ());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(title: &str, kind: &'static str) -> Entry {
        Entry { kind, title: title.into(), title_lc: title.to_lowercase(), target: title.into(), subtitle: String::new(), depth: 0 }
    }

    #[test]
    fn ranks_prefix_and_word_starts_first() {
        // Apps and files are ranked separately (own sections), so compare within one kind.
        let entries = vec![e("old chrome notes.txt", "file"), e("chrome-notes.txt", "file"), e("edge.txt", "file")];
        let hits = rank(&entries, &["chro".into()], &HashMap::new(), 5);
        assert_eq!(hits[0].title, "chrome-notes.txt"); // prefix beats word start
        assert_eq!(hits.len(), 2);
        let entries = vec![e("Google Chrome", "app"), e("Microsoft Edge", "app")];
        assert_eq!(rank(&entries, &["chro".into()], &HashMap::new(), 5)[0].title, "Google Chrome");
        let hits = rank(&entries, &["vsc".into()], &HashMap::new(), 5);
        assert!(hits.is_empty());
        let entries = vec![e("Visual Studio Code", "app")];
        assert_eq!(rank(&entries, &["vsc".into()], &HashMap::new(), 5).len(), 1);
    }

    #[test]
    fn loose_letter_matches_are_rejected() {
        let entries = vec![
            e("Windows Software Development Kit", "app"),
            e("Windows Defender Firewall with Advanced Security", "app"),
        ];
        assert!(rank(&entries, &["wifi".into()], &HashMap::new(), 5).is_empty());
        // Small typos still work
        let entries = vec![e("Notepad", "app"), e("Google Chrome", "app")];
        assert_eq!(rank(&entries, &["notpad".into()], &HashMap::new(), 5)[0].title, "Notepad");
        assert_eq!(rank(&entries, &["gc".into()], &HashMap::new(), 5)[0].title, "Google Chrome");
        // Files only match clearly
        let files = vec![e("Banner kepala desa Karangreja.png", "file"), e("desktop-mode.svg", "file")];
        let hits = rank(&files, &["desk".into()], &HashMap::new(), 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "desktop-mode.svg");
    }

    #[test]
    fn usage_boosts_ranking() {
        let entries = vec![e("Notepad", "app"), e("Notion", "app")];
        let mut usage = HashMap::new();
        usage.insert("Notion".to_string(), 5);
        assert_eq!(rank(&entries, &["no".into()], &usage, 5)[0].title, "Notion");
    }
}

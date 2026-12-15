//! Stacks in the Dock: Downloads beside the Recycle Bin, and any pinned
//! folder. The newest files first.
use std::{path::PathBuf, time::SystemTime};

use serde::Serialize;
use tauri::WebviewWindow;
use windows::Win32::{
    System::Com::CoTaskMemFree,
    UI::Shell::{FOLDERID_Downloads, SHGetKnownFolderPath, KF_FLAG_DEFAULT},
};

use crate::shell;

#[derive(Serialize)]
pub struct Download {
    path: String,
    name: String,
    icon: Option<String>,
}

#[derive(Serialize)]
pub struct Stack {
    folder: String,
    files: Vec<Download>,
}

/// The user's Downloads folder, also when it was moved to another drive.
fn downloads() -> Option<PathBuf> {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Downloads, KF_FLAG_DEFAULT, None).ok()?;
        let path = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0 as _));
        path.map(PathBuf::from)
    }
    .or_else(|| Some(PathBuf::from(std::env::var_os("USERPROFILE")?).join("Downloads")))
}

/// Unfinished browser downloads and hidden files don't belong in the stack.
fn listed(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !(lower.starts_with('.')
        || lower == "desktop.ini"
        || [".crdownload", ".part", ".partial", ".tmp", ".download"]
            .iter()
            .any(|ext| lower.ends_with(ext)))
}

/// Newest first, at most `limit`.
fn newest(entries: Vec<(SystemTime, PathBuf)>, limit: usize) -> Vec<PathBuf> {
    let mut entries = entries;
    entries.sort_by(|a, b| b.0.cmp(&a.0));
    entries.into_iter().take(limit).map(|(_, p)| p).collect()
}

/// The newest entries of `folder`, or of Downloads when it is None.
#[tauri::command]
pub async fn dock_stack(window: WebviewWindow, folder: Option<String>, limit: usize) -> Option<Stack> {
    if window.label() != "dock" {
        return None;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let folder = match folder {
            Some(path) => Some(PathBuf::from(path)).filter(|p| p.is_dir())?,
            None => downloads()?,
        };
        let entries = std::fs::read_dir(&folder)
            .ok()?
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_str().is_some_and(listed))
            .filter_map(|e| {
                // Created time: a re-downloaded old file still counts as new.
                let meta = e.metadata().ok()?;
                let time = meta.created().or_else(|_| meta.modified()).ok()?;
                Some((time, e.path()))
            })
            .collect();
        let paths = newest(entries, limit.clamp(1, 40));
        let files = shell::with_com(move || {
            paths
                .into_iter()
                .map(|p| {
                    let path = p.to_string_lossy().into_owned();
                    Download {
                        name: p
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_default(),
                        icon: shell::icon_data_url(&path, 64),
                        path,
                    }
                })
                .collect()
        });
        Some(Stack {
            folder: folder.to_string_lossy().into_owned(),
            files,
        })
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn skips_partial_and_hidden_files() {
        assert!(listed("laporan.pdf"));
        assert!(!listed("setup.exe.crdownload"));
        assert!(!listed("video.mp4.part"));
        assert!(!listed("desktop.ini"));
        assert!(!listed(".DS_Store"));
    }

    #[test]
    fn orders_newest_first_and_limits() {
        let t = |s| SystemTime::UNIX_EPOCH + Duration::from_secs(s);
        let list = vec![(t(1), "a".into()), (t(3), "c".into()), (t(2), "b".into())];
        assert_eq!(newest(list, 2), vec![PathBuf::from("c"), PathBuf::from("b")]);
    }
}

#[cfg(test)]
mod live {
    // Read-only: `cargo test live_ -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_downloads_folder() {
        let folder = super::downloads().unwrap();
        let count = std::fs::read_dir(&folder).map(|d| d.count()).unwrap_or(0);
        println!("downloads folder found: {}, entries: {count}", folder.exists());
    }
}

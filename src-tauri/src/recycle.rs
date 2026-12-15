//! The Recycle Bin in the Dock: full or empty, drop files on it, empty it.
use tauri::WebviewWindow;
use windows::core::PCWSTR;
use windows::Win32::{
    Foundation::HWND,
    UI::Shell::{
        SHEmptyRecycleBinW, SHFileOperationW, SHQueryRecycleBinW, FOF_ALLOWUNDO, FO_DELETE,
        SHFILEOPSTRUCTW, SHQUERYRBINFO,
    },
};

/// Items in the Recycle Bin of every drive.
#[tauri::command]
pub fn recycle_bin_count() -> i64 {
    let mut info = SHQUERYRBINFO {
        cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    unsafe { SHQueryRecycleBinW(PCWSTR::null(), &mut info) }
        .map(|_| info.i64NumItems)
        .unwrap_or(0)
}

/// Paths SHFileOperation takes: each NUL-terminated, the list ends with
/// another NUL. Drive roots are refused, so a stray drop can't target one.
fn path_list(paths: &[String]) -> Option<Vec<u16>> {
    let mut list = Vec::new();
    for path in paths {
        let trimmed = path.trim_end_matches(['\\', '/']);
        if trimmed.len() <= 2 || !std::path::Path::new(path).exists() {
            return None;
        }
        list.extend(path.encode_utf16());
        list.push(0);
    }
    (!list.is_empty()).then(|| {
        list.push(0);
        list
    })
}

/// Moves files to the Recycle Bin the way Explorer's Delete key does:
/// undoable, and Windows itself asks first if something is too big for
/// the bin and would be deleted for good.
#[tauri::command]
pub async fn recycle(window: WebviewWindow, paths: Vec<String>) -> bool {
    if window.label() != "dock" {
        return false;
    }
    let Ok(hwnd) = window.hwnd().map(|h| h.0 as isize) else {
        return false;
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Some(list) = path_list(&paths) else {
            return false;
        };
        let mut op = SHFILEOPSTRUCTW {
            hwnd: HWND(hwnd as _),
            wFunc: FO_DELETE,
            pFrom: PCWSTR(list.as_ptr()),
            fFlags: FOF_ALLOWUNDO.0 as u16,
            ..Default::default()
        };
        unsafe { SHFileOperationW(&mut op) == 0 && !op.fAnyOperationsAborted.as_bool() }
    })
    .await
    .unwrap_or(false)
}

/// Empties the Recycle Bin; Windows asks for confirmation itself.
#[tauri::command]
pub fn empty_recycle_bin(window: WebviewWindow) -> bool {
    if window.label() != "dock" {
        return false;
    }
    let hwnd = window.hwnd().ok().map(|h| HWND(h.0));
    unsafe { SHEmptyRecycleBinW(hwnd, PCWSTR::null(), 0).is_ok() }
}

#[cfg(test)]
mod tests {
    use super::path_list;

    #[test]
    fn refuses_drive_roots_and_missing_files() {
        assert!(path_list(&[r"C:\".into()]).is_none());
        assert!(path_list(&["C:".into()]).is_none());
        assert!(path_list(&[r"C:\definitely\not\here.txt".into()]).is_none());
        assert!(path_list(&[]).is_none());
    }

    #[test]
    fn double_nul_terminates_the_list() {
        let file = std::env::temp_dir().join(format!("desk-island-recycle-{}.txt", std::process::id()));
        std::fs::write(&file, b"").unwrap();
        let path = file.to_string_lossy().into_owned();
        let list = path_list(&[path.clone()]).unwrap();
        assert_eq!(list.len(), path.encode_utf16().count() + 2);
        assert_eq!(&list[list.len() - 2..], &[0, 0]);
        std::fs::remove_file(file).unwrap();
    }
}

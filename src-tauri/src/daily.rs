use serde::Serialize;
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            CopyFileExW, COPYPROGRESSROUTINE_PROGRESS, COPY_FILE_FAIL_IF_EXISTS,
            LPPROGRESS_ROUTINE_CALLBACK_REASON, PROGRESS_CONTINUE,
        },
        System::{Com::IDataObject, Ole::DROPEFFECT_COPY},
        UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON},
        UI::Shell::{BHID_DataObject, IShellItem, SHCreateItemFromParsingName, SHDoDragDrop},
    },
};

// Run on the window's OLE thread while the mouse button is still down.
#[tauri::command]
pub fn drag_item(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None)
            .map_err(|_| "File tidak ditemukan")?;
        let data: IDataObject = item
            .BindToHandler(None, &BHID_DataObject)
            .map_err(|_| "File tidak bisa diseret")?;
        // The initiating button may already be up by the time IPC resolves.
        if GetAsyncKeyState(VK_LBUTTON.0 as i32) >= 0 {
            return Ok(());
        }
        SHDoDragDrop(Some(hwnd), &data, None, DROPEFFECT_COPY)
            .map_err(|_| "Gagal menyeret file")?;
    }
    Ok(())
}

struct CopyProgress {
    channel: tauri::ipc::Channel<(u64, u64)>,
    last: Instant,
}

unsafe extern "system" fn report_copy(
    total: i64,
    done: i64,
    _: i64,
    _: i64,
    _: u32,
    _: LPPROGRESS_ROUTINE_CALLBACK_REASON,
    _: HANDLE,
    _: HANDLE,
    context: *const std::ffi::c_void,
) -> COPYPROGRESSROUTINE_PROGRESS {
    // CopyFileExW calls this synchronously while the per-copy context is alive.
    let progress = unsafe { &mut *context.cast_mut().cast::<CopyProgress>() };
    if done == total || progress.last.elapsed() >= Duration::from_millis(150) {
        let _ = progress.channel.send((done as u64, total as u64));
        progress.last = Instant::now();
    }
    PROGRESS_CONTINUE
}

#[tauri::command]
pub async fn copy_item(
    source: PathBuf,
    folder: PathBuf,
    progress: tauri::ipc::Channel<(u64, u64)>,
) -> Result<PathBuf, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = folder.join(source.file_name().ok_or("Nama file tidak valid")?);
        if !source.is_file() {
            return Err("Pilih satu file untuk disalin".to_string());
        }
        let mut context = CopyProgress {
            channel: progress,
            last: Instant::now(),
        };
        unsafe {
            CopyFileExW(
                &HSTRING::from(source.as_os_str()),
                &HSTRING::from(target.as_os_str()),
                Some(report_copy),
                Some(std::ptr::from_mut(&mut context).cast()),
                None,
                COPY_FILE_FAIL_IF_EXISTS,
            )
        }
        .map_err(|error| error.to_string())?;
        Ok(target)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Download {
    path: PathBuf,
    bytes: u64,
    finished: bool,
}

#[tauri::command]
pub async fn download_status(
    app: AppHandle,
    previous: Vec<PathBuf>,
) -> Result<Vec<Download>, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut downloads = Vec::new();
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
            let path = entry.path();
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or_default();
            if !matches!(
                ext.to_ascii_lowercase().as_str(),
                "crdownload" | "part" | "download"
            ) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_file()
                && meta
                    .modified()
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age.as_secs() < 120)
            {
                downloads.push(Download {
                    path,
                    bytes: meta.len(),
                    finished: false,
                });
            }
        }
        for path in previous {
            if path.parent() != Some(dir.as_path()) || path.exists() {
                continue;
            }
            let target = path.with_extension("");
            if let Ok(meta) = target.metadata() {
                if meta.is_file()
                    && meta
                        .modified()
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .is_some_and(|age| age.as_secs() < 30)
                {
                    downloads.push(Download {
                        path: target,
                        bytes: meta.len(),
                        finished: true,
                    });
                }
            }
        }
        Ok(downloads)
    })
    .await
    .map_err(|e| e.to_string())?
}

//! Visible application windows, Dock activation and live DWM thumbnails.
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::WebviewWindow;
use windows::core::{Interface, BOOL, HSTRING, PWSTR};
use windows::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM, RECT, WPARAM},
    Graphics::Dwm::*,
    System::{
        Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ},
        Threading::*,
    },
    UI::{
        Shell::{IShellLinkW, ShellLink},
        WindowsAndMessaging::*,
    },
};

#[derive(Clone, Copy, Default, Deserialize)]
pub struct Area {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Area {
    fn contains(self, x: f64, y: f64) -> bool {
        x >= self.x && x <= self.x + self.w && y >= self.y && y <= self.y + self.h
    }
}

#[derive(Clone, Serialize)]
pub struct Entry {
    id: isize,
    title: String,
    #[serde(skip)]
    pid: u32,
    #[serde(skip)]
    path: String,
}

impl Entry {
    fn valid(&self) -> Option<HWND> {
        let hwnd = HWND(self.id as _);
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
        }
        (pid == self.pid && pid != 0).then_some(hwnd)
    }
}

/// Resolve once while the shortcut icons are loaded on the shell COM thread.
pub fn resolve_link(path: &str) -> Option<String> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = link.cast().ok()?;
        file.Load(&HSTRING::from(path), STGM_READ).ok()?;
        let mut buf = [0u16; 2048];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        Some(String::from_utf16_lossy(
            &buf[..buf.iter().position(|c| *c == 0)?],
        ))
    }
}

fn image_path(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 2048];
        let mut len = buf.len() as u32;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        let _ = CloseHandle(process);
        result.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

struct Query {
    target: String,
    entries: Vec<Entry>,
}

impl Query {
    unsafe fn consider(&mut self, hwnd: HWND) {
        if !IsWindowVisible(hwnd).as_bool()
            || GetWindow(hwnd, GW_OWNER).is_ok()
            || GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0
        {
            return;
        }
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), 4);
        if cloaked != 0 {
            return;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == std::process::id() {
            return;
        }
        let Some(path) = image_path(pid) else { return };
        if !self.target.is_empty() && !matches_target(&self.target, &path) {
            return;
        }
        if path.to_ascii_lowercase().ends_with(r"\explorer.exe") {
            let mut class = [0; 64];
            let n = GetClassNameW(hwnd, &mut class);
            if !matches!(
                String::from_utf16_lossy(&class[..n as usize]).as_str(),
                "CabinetWClass" | "ExploreWClass"
            ) {
                return;
            }
        }
        let mut title = [0; 512];
        let n = GetWindowTextW(hwnd, &mut title);
        if n > 0 {
            self.entries.push(Entry {
                id: hwnd.0 as isize,
                pid,
                path,
                title: String::from_utf16_lossy(&title[..n as usize]),
            });
        }
    }
}

fn matches_target(target: &str, path: &str) -> bool {
    if target.contains(['\\', '/', ':']) {
        target.replace('/', "\\").eq_ignore_ascii_case(path)
    } else {
        path.rsplit('\\')
            .next()
            .is_some_and(|name| name.eq_ignore_ascii_case(target))
    }
}

unsafe extern "system" fn enumerate(hwnd: HWND, data: LPARAM) -> BOOL {
    // EnumWindows invokes this synchronously while Query is borrowed.
    (*(data.0 as *mut Query)).consider(hwnd);
    BOOL(1)
}

fn windows_for(target: String) -> Vec<Entry> {
    let mut q = Query {
        target,
        entries: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(enumerate), LPARAM(&mut q as *mut Query as isize));
    }
    q.entries
}

#[derive(Serialize)]
pub struct RunningApp {
    path: String,
    count: usize,
    focused: bool,
}

fn group_windows(entries: Vec<Entry>, foreground: isize) -> Vec<RunningApp> {
    let mut groups = std::collections::BTreeMap::new();
    for entry in entries {
        let group = groups
            .entry(entry.path.to_lowercase())
            .or_insert_with(|| RunningApp {
                path: entry.path,
                count: 0,
                focused: false,
            });
        group.count += 1;
        group.focused |= foreground == entry.id;
    }
    groups.into_values().collect()
}

#[tauri::command]
pub async fn dock_running(
    window: WebviewWindow,
    layout: tauri::State<'_, crate::dock::Layout>,
) -> Result<(Vec<RunningApp>, Option<crate::backdrop::Strip>), ()> {
    if window.label() != "dock" {
        return Err(());
    }
    let height = layout.backdrop_height(window.scale_factor().map_err(|_| ())?);
    tauri::async_runtime::spawn_blocking(move || {
        let foreground = unsafe { GetForegroundWindow().0 as isize };
        let entries = windows_for(String::new());
        let strip =
            crate::backdrop::strip(&window, height, entries.iter().filter_map(Entry::valid));
        (group_windows(entries, foreground), strip)
    })
    .await
    .map_err(|_| ())
}

fn focus(hwnd: HWND) -> bool {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindowAsync(hwnd, SW_RESTORE);
        }
        SetForegroundWindow(hwnd).as_bool()
    }
}

#[tauri::command]
pub async fn dock_activate(window: WebviewWindow, target: String) -> Result<&'static str, ()> {
    if window.label() != "dock" || !target.to_ascii_lowercase().ends_with(".exe") {
        return Err(());
    }
    let entries = tauri::async_runtime::spawn_blocking(move || windows_for(target))
        .await
        .map_err(|_| ())?;
    match entries.as_slice() {
        [] => Ok("launch"),
        [one] => Ok(if one.valid().is_some_and(focus) {
            "focused"
        } else {
            "unavailable"
        }),
        _ => Ok("choose"),
    }
}

struct Thumbnail(isize);
impl Drop for Thumbnail {
    fn drop(&mut self) {
        unsafe {
            let _ = DwmUnregisterThumbnail(self.0);
        }
    }
}

fn fit(area: Area, scale: f64, width: i32, height: i32) -> RECT {
    let ratio = (area.w / width as f64).min(area.h / height as f64) * scale;
    let w = (ratio * width as f64).round() as i32;
    let h = (ratio * height as f64).round() as i32;
    let left = ((area.x + area.w / 2.) * scale - w as f64 / 2.).round() as i32;
    let top = ((area.y + area.h / 2.) * scale - h as f64 / 2.).round() as i32;
    RECT {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

fn register(dest: HWND, source: HWND, area: Area, scale: f64) -> windows::core::Result<Thumbnail> {
    unsafe {
        let thumb = Thumbnail(DwmRegisterThumbnail(dest, source)?);
        let size = DwmQueryThumbnailSourceSize(thumb.0)?;
        let props = DWM_THUMBNAIL_PROPERTIES {
            dwFlags: DWM_TNP_VISIBLE | DWM_TNP_RECTDESTINATION | DWM_TNP_OPACITY,
            rcDestination: fit(area, scale, size.cx.max(1), size.cy.max(1)),
            opacity: 255,
            fVisible: BOOL(1),
            ..Default::default()
        };
        DwmUpdateThumbnailProperties(thumb.0, &props)?;
        Ok(thumb)
    }
}

#[derive(Default)]
struct Session {
    generation: u64,
    entries: Vec<Entry>,
    visible: Vec<(isize, Option<Thumbnail>)>,
    area: Option<Area>,
}

#[derive(Default)]
pub struct Previews(Mutex<Session>);

impl Previews {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        self.0
            .lock()
            .unwrap()
            .area
            .is_some_and(|r| r.contains(x, y))
    }
}

#[tauri::command]
pub async fn preview_list(
    window: WebviewWindow,
    state: tauri::State<'_, Previews>,
    path: String,
    generation: u64,
) -> Result<Vec<Entry>, ()> {
    if window.label() != "dock" {
        return Err(());
    }
    if !path.to_ascii_lowercase().ends_with(".exe") {
        return Ok(vec![]);
    }
    let entries = tauri::async_runtime::spawn_blocking(move || windows_for(path))
        .await
        .map_err(|_| ())?;
    let mut s = state.0.lock().unwrap();
    if generation != s.generation {
        return Err(());
    }
    s.entries = entries.clone();
    Ok(entries)
}

#[tauri::command]
pub fn preview_clear(window: WebviewWindow, state: tauri::State<'_, Previews>, generation: u64) {
    if window.label() == "dock" {
        *state.0.lock().unwrap() = Session {
            generation,
            ..Default::default()
        };
    }
}

#[derive(Deserialize)]
pub struct Slot {
    id: isize,
    area: Area,
}

#[tauri::command]
pub fn preview_show(
    window: WebviewWindow,
    state: tauri::State<'_, Previews>,
    generation: u64,
    area: Area,
    slots: Vec<Slot>,
) -> Result<Vec<isize>, ()> {
    if window.label() != "dock" {
        return Err(());
    }
    let dest = HWND(window.hwnd().map_err(|_| ())?.0);
    let scale = window.scale_factor().map_err(|_| ())?;
    let mut s = state.0.lock().unwrap();
    if generation != s.generation {
        return Err(());
    }
    s.visible.clear();
    s.area = Some(area);
    let mut failed = vec![];
    for slot in slots {
        if let Some(source) = s
            .entries
            .iter()
            .find(|e| e.id == slot.id)
            .and_then(Entry::valid)
        {
            let thumbnail = register(dest, source, slot.area, scale).ok();
            if thumbnail.is_none() {
                failed.push(slot.id);
            }
            s.visible.push((slot.id, thumbnail));
        }
    }
    Ok(failed)
}

#[tauri::command]
pub fn preview_action(
    window: WebviewWindow,
    state: tauri::State<'_, Previews>,
    generation: u64,
    id: isize,
    close: bool,
) -> bool {
    if window.label() != "dock" {
        return false;
    }
    let s = state.0.lock().unwrap();
    if s.generation != generation || !s.visible.iter().any(|(h, _)| *h == id) {
        return false;
    }
    let Some(hwnd) = s.entries.iter().find(|e| e.id == id).and_then(Entry::valid) else {
        return false;
    };
    unsafe {
        if close {
            return PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok();
        }
        focus(hwnd)
    }
}

/// The windows of one app, for its right-click menu in the Dock.
#[tauri::command]
pub async fn dock_windows(window: WebviewWindow, target: String) -> Vec<Entry> {
    if window.label() != "dock" || !target.to_ascii_lowercase().ends_with(".exe") {
        return vec![];
    }
    tauri::async_runtime::spawn_blocking(move || windows_for(target))
        .await
        .unwrap_or_default()
}

/// Focus one window of `target`, or ask every window of it to close: the
/// macOS "Quit". Windows are looked up again, so an id from a stale menu
/// can never reach a window of another app.
#[tauri::command]
pub async fn dock_window(window: WebviewWindow, target: String, id: Option<isize>) -> usize {
    if window.label() != "dock" || !target.to_ascii_lowercase().ends_with(".exe") {
        return 0;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let entries = windows_for(target);
        if let Some(id) = id {
            let hwnd = entries.iter().find(|e| e.id == id).and_then(Entry::valid);
            return usize::from(hwnd.is_some_and(focus));
        }
        entries
            .iter()
            .filter_map(Entry::valid)
            .filter(|hwnd| unsafe { PostMessageW(Some(*hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok() })
            .count()
    })
    .await
    .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_windows_and_tracks_the_foreground_app() {
        let entry = |id, path: &str| Entry {
            id,
            path: path.into(),
            title: String::new(),
            pid: 1,
        };
        let groups = group_windows(
            vec![entry(1, "A.exe"), entry(2, "b.exe"), entry(3, "a.exe")],
            3,
        );
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].count, 2);
        assert!(groups[0].focused);
        assert!(!groups[1].focused);
    }

    #[test]
    fn matches_executable_without_confusing_installations() {
        let path = r"C:\Apps\Editor.exe";
        assert!(matches_target("editor.exe", path));
        assert!(matches_target("c:/apps/editor.exe", path));
        assert!(!matches_target(r"D:\Apps\Editor.exe", path));
        assert!(!matches_target("tor.exe", path));
    }

    #[test]
    fn fits_and_centers_on_scaled_display() {
        let area = Area {
            x: 10.,
            y: 20.,
            w: 200.,
            h: 120.,
        };
        let landscape = fit(area, 1.5, 1600, 800);
        assert_eq!(
            (
                landscape.left,
                landscape.top,
                landscape.right,
                landscape.bottom
            ),
            (15, 45, 315, 195)
        );
        let portrait = fit(area, 1., 600, 1200);
        assert_eq!(
            (portrait.left, portrait.top, portrait.right, portrait.bottom),
            (80, 20, 140, 140)
        );
        assert!(area.contains(50., 90.));
        assert!(!area.contains(9., 90.));
    }
}

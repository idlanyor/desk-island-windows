//! "Now playing" + media keys (WinRT Global System Media Transport Controls)
//! and the master volume of the default output device (Core Audio).

use std::collections::HashMap;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Storage::Streams::DataReader;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};

use crate::shell;

#[derive(Clone, Serialize, PartialEq, Default)]
pub struct MediaState {
    has_session: bool,
    app_id: String,
    app_name: String,
    title: String,
    artist: String,
    playing: bool,
    /// seconds
    position: f64,
    duration: f64,
    can_prev: bool,
    can_next: bool,
    /// 0..=100
    volume: u32,
    muted: bool,
    /// Changes whenever the track changes (used to fetch artwork once per track).
    track_key: String,
}

#[derive(Clone, Serialize)]
struct MediaEvent {
    #[serde(flatten)]
    state: MediaState,
    /// Artwork as a data URL; only sent when it was (re)loaded.
    thumb: Option<String>,
    /// True when a different track started (not on the first report).
    track_changed: bool,
}

fn init_mta() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

// ---------- volume ----------

fn endpoint() -> windows::core::Result<IAudioEndpointVolume> {
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = devices.GetDefaultAudioEndpoint(eRender, eConsole)?;
        device.Activate(CLSCTX_ALL, None)
    }
}

fn read_volume(ep: &IAudioEndpointVolume) -> Option<(u32, bool)> {
    unsafe {
        let level = ep.GetMasterVolumeLevelScalar().ok()?;
        let muted = ep.GetMute().ok()?.as_bool();
        Some(((level * 100.0).round() as u32, muted))
    }
}

// ---------- media session ----------

/// FILETIME-style "now" (100 ns ticks since 1601), the clock WinRT DateTime uses.
fn now_ticks() -> i64 {
    let unix = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    (unix.as_nanos() / 100) as i64 + 116_444_736_000_000_000
}

fn fill_session(st: &mut MediaState, s: &Session) -> Option<()> {
    let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
    st.title = props.Title().map(|h| h.to_string()).unwrap_or_default();
    st.artist = props.Artist().map(|h| h.to_string()).unwrap_or_default();
    st.app_id = s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default();

    if let Ok(info) = s.GetPlaybackInfo() {
        st.playing = info.PlaybackStatus().ok() == Some(Status::Playing);
        if let Ok(c) = info.Controls() {
            st.can_prev = c.IsPreviousEnabled().unwrap_or(false);
            st.can_next = c.IsNextEnabled().unwrap_or(false);
        }
    }

    if let Ok(tl) = s.GetTimelineProperties() {
        let ticks = |t: windows::core::Result<windows::Foundation::TimeSpan>| t.map(|t| t.Duration).unwrap_or(0);
        let start = ticks(tl.StartTime());
        let end = ticks(tl.EndTime());
        let mut pos = ticks(tl.Position()) - start;
        // Apps report the position only now and then; extrapolate while playing.
        let updated = tl.LastUpdatedTime().map(|d| d.UniversalTime).unwrap_or(0);
        if st.playing && updated > 0 {
            pos += (now_ticks() - updated).max(0);
        }
        let dur = (end - start).max(0);
        st.duration = dur as f64 / 1e7;
        st.position = if dur > 0 { pos.clamp(0, dur) as f64 / 1e7 } else { 0.0 };
        st.position = (st.position * 10.0).round() / 10.0;
    }

    st.has_session = true;
    st.track_key = format!("{}\u{1}{}\u{1}{}", st.app_id, st.title, st.artist);
    Some(())
}

fn read_thumb(s: &Session) -> Option<String> {
    let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
    let stream = props.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
    let size = stream.Size().ok()? as u32;
    if size == 0 || size > 8_000_000 {
        return None;
    }
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).ok()?).ok()?;
    reader.LoadAsync(size).ok()?.join().ok()?;
    let mut buf = vec![0u8; size as usize];
    reader.ReadBytes(&mut buf).ok()?;
    let ct = stream.ContentType().map(|h| h.to_string()).unwrap_or_default();
    let ct = if ct.is_empty() { "image/png".to_string() } else { ct };
    Some(format!("data:{ct};base64,{}", base64::engine::general_purpose::STANDARD.encode(buf)))
}

/// "Spotify.exe" -> "Spotify", "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" -> "SpotifyMusic"
fn fallback_name(app_id: &str) -> String {
    let s = app_id.split('!').next().unwrap_or(app_id);
    let s = s.split('_').next().unwrap_or(s);
    let s = s.trim_end_matches(".exe");
    s.rsplit(['.', '\\']).next().unwrap_or(s).to_string()
}

fn resolve_app_name(app_id: &str) -> String {
    let path = shell::app_folder_path(app_id);
    shell::with_com(move || shell::display_name(&path))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| fallback_name(app_id))
}

/// Polls media + volume and emits `media` whenever something changes.
pub fn spawn_watcher(app: AppHandle) {
    thread::spawn(move || {
        init_mta();
        let mut mgr: Option<Manager> = None;
        let mut ep: Option<IAudioEndpointVolume> = None;
        let mut ep_checked = Instant::now();
        let mut names: HashMap<String, String> = HashMap::new();
        let mut last: Option<MediaState> = None;
        let mut thumb_tries = 0u8;
        let mut since_emit = 0u32;

        loop {
            thread::sleep(Duration::from_millis(500));
            since_emit += 1;

            if mgr.is_none() {
                mgr = Manager::RequestAsync().and_then(|op| op.join()).ok();
            }
            // The default output device can change (headphones), so re-resolve it now and then.
            if ep.is_none() || ep_checked.elapsed() > Duration::from_secs(3) {
                ep = endpoint().ok();
                ep_checked = Instant::now();
            }

            let mut st = MediaState::default();
            match ep.as_ref().and_then(read_volume) {
                Some((v, m)) => {
                    st.volume = v;
                    st.muted = m;
                }
                None => ep = None,
            }

            let session = mgr.as_ref().and_then(|m| m.GetCurrentSession().ok());
            if let Some(s) = &session {
                if fill_session(&mut st, s).is_some() && !st.app_id.is_empty() {
                    st.app_name = names
                        .entry(st.app_id.clone())
                        .or_insert_with(|| resolve_app_name(&st.app_id))
                        .clone();
                }
            }

            let track_changed = last.as_ref().map_or(true, |l| l.track_key != st.track_key);
            if track_changed {
                thumb_tries = 6; // artwork often arrives a moment after the title
            }
            let mut thumb = None;
            if thumb_tries > 0 {
                thumb_tries -= 1;
                if let Some(s) = &session {
                    thumb = read_thumb(s);
                    if thumb.is_some() {
                        thumb_tries = 0;
                    }
                }
            }

            // Re-send every ~5 s even without changes, so a reloaded webview catches up
            // (artwork included, since it is only sent on track changes otherwise).
            let refresh = since_emit >= 10;
            if refresh && thumb.is_none() && st.has_session {
                if let Some(s) = &session {
                    thumb = read_thumb(s);
                }
            }
            if last.as_ref() != Some(&st) || thumb.is_some() || refresh {
                since_emit = 0;
                let _ = app.emit(
                    "media",
                    MediaEvent { state: st.clone(), thumb, track_changed: track_changed && last.is_some() },
                );
                last = Some(st);
            }
        }
    });
}

// ---------- commands ----------

/// Runs `f` on a worker thread (MTA) with the current media session.
fn with_session<T: Send + 'static>(f: impl FnOnce(&Session) -> Option<T> + Send + 'static) -> Option<T> {
    thread::spawn(move || {
        init_mta();
        let mgr = Manager::RequestAsync().ok()?.join().ok()?;
        let s = mgr.GetCurrentSession().ok()?;
        f(&s)
    })
    .join()
    .ok()
    .flatten()
}

#[tauri::command]
pub fn media_control(action: String) -> bool {
    with_session(move |s| {
        let op = match action.as_str() {
            "toggle" => s.TryTogglePlayPauseAsync(),
            "next" => s.TrySkipNextAsync(),
            "prev" => s.TrySkipPreviousAsync(),
            _ => return None,
        };
        op.ok()?.join().ok()
    })
    .unwrap_or(false)
}

fn with_endpoint<T: Send + 'static>(f: impl FnOnce(&IAudioEndpointVolume) -> Option<T> + Send + 'static) -> Option<T> {
    thread::spawn(move || {
        init_mta();
        f(&endpoint().ok()?)
    })
    .join()
    .ok()
    .flatten()
}

/// level: 0..=100. Raising the volume also unmutes.
#[tauri::command]
pub fn set_volume(level: f64) -> bool {
    with_endpoint(move |ep| unsafe {
        ep.SetMasterVolumeLevelScalar((level / 100.0).clamp(0.0, 1.0) as f32, std::ptr::null()).ok()?;
        if level > 0.0 {
            let _ = ep.SetMute(false, std::ptr::null());
        }
        Some(true)
    })
    .unwrap_or(false)
}

#[tauri::command]
pub fn toggle_mute() -> bool {
    with_endpoint(|ep| unsafe {
        let muted = ep.GetMute().ok()?.as_bool();
        ep.SetMute(!muted, std::ptr::null()).ok()?;
        Some(!muted)
    })
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_names() {
        assert_eq!(fallback_name("Spotify.exe"), "Spotify");
        assert_eq!(fallback_name("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "SpotifyMusic");
        assert_eq!(fallback_name("Chrome"), "Chrome");
    }
}

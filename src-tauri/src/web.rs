//! Small HTTP GET for calendar feeds (.ics), done in Rust because calendar servers
//! do not allow cross-origin requests from the webview. Uses the built-in WinRT HttpClient.

use windows::core::HSTRING;
use windows::Foundation::Uri;
use windows::Web::Http::HttpClient;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

fn get(url: &str) -> windows::core::Result<String> {
    let client = HttpClient::new()?;
    let uri = Uri::CreateUri(&HSTRING::from(url))?;
    let res = client.GetAsync(&uri)?.join()?;
    res.EnsureSuccessStatusCode()?;
    Ok(res.Content()?.ReadAsStringAsync()?.join()?.to_string())
}

/// Fetches a text resource (http/https/webcal). Runs off the main thread.
#[tauri::command]
pub async fn fetch_text(url: String) -> Result<String, String> {
    let url = url.trim().to_string();
    let url = match url.strip_prefix("webcal://") {
        Some(rest) => format!("https://{rest}"),
        None => url,
    };
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("URL harus diawali https://".into());
    }
    std::thread::spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        get(&url).map_err(|e| e.message().to_string())
    })
    .join()
    .map_err(|_| "worker crashed".to_string())?
}

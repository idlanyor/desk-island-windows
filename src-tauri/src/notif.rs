//! Mirrors Windows toast notifications by watching the user's local notification database
//! (`%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db`), read-only.

use std::collections::HashMap;
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::shell;

#[derive(Clone, Serialize)]
pub struct Notice {
    id: i64,
    app_id: String,
    app_name: String,
    icon: Option<String>,
    title: String,
    body: String,
    attribution: Option<String>,
}

fn db_path() -> Option<PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(base).join(r"Microsoft\Windows\Notifications\wpndatabase.db"))
}

fn open() -> rusqlite::Result<Connection> {
    let path = db_path().ok_or(rusqlite::Error::InvalidPath("LOCALAPPDATA not set".into()))?;
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
}

/// Decodes the handful of XML entities that appear in toast payloads.
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';') else { break };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if ent.starts_with("#x") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Pulls the `<text>` elements out of a toast XML payload: (texts, attribution).
fn parse_payload(xml: &str) -> (Vec<String>, Option<String>) {
    let mut texts = Vec::new();
    let mut attribution = None;
    let mut rest = xml;
    while let Some(start) = rest.find("<text") {
        rest = &rest[start..];
        let Some(open_end) = rest.find('>') else { break };
        let tag = &rest[..open_end];
        if tag.ends_with('/') {
            rest = &rest[open_end + 1..];
            continue;
        }
        let Some(close) = rest.find("</text>") else { break };
        let value = unescape(rest[open_end + 1..close].trim());
        if !value.is_empty() {
            if tag.contains("placement=\"attribution\"") {
                attribution = Some(value);
            } else {
                texts.push(value);
            }
        }
        rest = &rest[close + 7..];
    }
    (texts, attribution)
}

/// Polls for new toasts and emits a `notification` event for each one.
pub fn spawn_watcher(app: AppHandle) {
    thread::spawn(move || {
        // app id -> (display name, icon)
        let mut apps: HashMap<String, (String, Option<String>)> = HashMap::new();
        let mut last_id: Option<i64> = None;
        let mut conn: Option<Connection> = None;

        loop {
            thread::sleep(Duration::from_millis(1500));

            if conn.is_none() {
                match open() {
                    Ok(c) => conn = Some(c),
                    Err(e) => {
                        eprintln!("[notif] cannot open database: {e}");
                        thread::sleep(Duration::from_secs(30));
                        continue;
                    }
                }
            }
            let db = conn.as_ref().unwrap();

            // First successful read: start after whatever is already there (no flood of old toasts).
            if last_id.is_none() {
                match db.query_row("SELECT IFNULL(MAX(Id), 0) FROM Notification", [], |r| r.get::<_, i64>(0)) {
                    Ok(id) => last_id = Some(id),
                    Err(e) => {
                        eprintln!("[notif] read failed: {e}");
                        conn = None;
                    }
                }
                continue;
            }

            let rows: rusqlite::Result<Vec<(i64, Vec<u8>, String)>> = (|| {
                let mut stmt = db.prepare_cached(
                    "SELECT n.Id, n.Payload, h.PrimaryId FROM Notification n \
                     JOIN NotificationHandler h ON h.RecordId = n.HandlerId \
                     WHERE n.Type = 'toast' AND n.Id > ?1 ORDER BY n.Id",
                )?;
                let it = stmt.query_map([last_id.unwrap()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
                it.collect()
            })();

            let rows = match rows {
                Ok(r) => r,
                Err(e) => {
                    eprintln!("[notif] query failed: {e}");
                    conn = None; // reopen next round
                    continue;
                }
            };

            for (id, payload, app_id) in rows {
                last_id = Some(id);
                let xml = String::from_utf8_lossy(&payload);
                let (texts, attribution) = parse_payload(&xml);
                if texts.is_empty() {
                    continue;
                }

                let (app_name, icon) = apps
                    .entry(app_id.clone())
                    .or_insert_with(|| {
                        let path = shell::app_folder_path(&app_id);
                        let (name, icon) = shell::with_com(move || {
                            (shell::display_name(&path), shell::icon_data_url(&path, 32))
                        });
                        (name.unwrap_or_else(|| fallback_name(&app_id)), icon)
                    })
                    .clone();

                let mut texts = texts.into_iter();
                let notice = Notice {
                    id,
                    app_id: app_id.clone(),
                    app_name,
                    icon,
                    title: texts.next().unwrap_or_default(),
                    body: texts.collect::<Vec<_>>().join(" "),
                    attribution,
                };
                let _ = app.emit("notification", notice);
            }
        }
    });
}

/// "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App" -> "WhatsAppDesktop"
fn fallback_name(app_id: &str) -> String {
    let s = app_id.split('!').next().unwrap_or(app_id);
    let s = s.split('_').next().unwrap_or(s);
    s.rsplit('.').next().unwrap_or(s).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_toast_texts() {
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text>Budi</text><text hint-maxLines="2">Halo &amp; apa kabar?</text><text placement="attribution">web.whatsapp.com</text></binding></visual></toast>"#;
        let (texts, attr) = parse_payload(xml);
        assert_eq!(texts, vec!["Budi", "Halo & apa kabar?"]);
        assert_eq!(attr.as_deref(), Some("web.whatsapp.com"));
    }

    #[test]
    fn fallback_names() {
        assert_eq!(fallback_name("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App"), "WhatsAppDesktop");
        assert_eq!(fallback_name("Chrome"), "Chrome");
    }
}

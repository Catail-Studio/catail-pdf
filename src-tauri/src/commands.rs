//! What the window can ask for.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;

use crate::bridge;

/// Files handed over by a second launch ("Open with" while the app is open).
pub const EVENT_OPEN: &str = "pdf://open";

pub struct Startup(pub Mutex<Vec<String>>);

const OPENABLE: [&str; 4] = ["pdf", "png", "jpg", "jpeg"];

pub fn is_openable(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| OPENABLE.iter().any(|o| o.eq_ignore_ascii_case(e)))
}

/// The files the app was started with; given out once.
#[tauri::command]
pub fn take_startup_files(state: State<'_, Startup>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap_or_else(|p| p.into_inner()))
}

/// A PDF or picture the user chose, as raw bytes (no JSON number arrays for big files).
#[tauri::command]
pub fn read_file(path: String) -> Result<Response, String> {
    let path = PathBuf::from(path);
    if !is_openable(&path) {
        return Err("UNSUPPORTED".into());
    }
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| e.to_string())
}

/// Writes the edited PDF. The body is the file; the `x-path` header (URI-encoded) says where.
/// Written next to the target first and then moved over it, so a failure never leaves half a file.
#[tauri::command]
pub fn write_file(request: Request<'_>) -> Result<(), String> {
    let encoded = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing x-path")?;
    let path = PathBuf::from(percent_decode(encoded)?);
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
    {
        return Err("only .pdf files are written".into());
    }
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let tmp = path.with_extension("pdf.part");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

fn percent_decode(text: &str) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3).ok_or("bad escape")?;
            let hex = std::str::from_utf8(hex).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

/// The TrueType files tried, in order, for a kind of font.
fn font_files(kind: Option<&str>) -> &'static [&'static str] {
    match kind {
        Some("serif") => &["times.ttf", "georgia.ttf", "segoeui.ttf"],
        Some("mono") => &["cour.ttf", "consola.ttf", "segoeui.ttf"],
        _ => &["segoeui.ttf", "arial.ttf", "tahoma.ttf"],
    }
}

/// One of Windows' own fonts, so text written on a page can use any letter (ğ, ş, ı…): the UI
/// font, or a serif or monospaced one for edited text set in those. Embedded into the PDF as a
/// subset.
#[tauri::command]
pub fn system_font(kind: Option<String>) -> Result<Response, String> {
    let fonts = std::env::var_os("WINDIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("Fonts");
    font_files(kind.as_deref())
        .iter()
        .map(|name| fonts.join(name))
        .find_map(|p| std::fs::read(p).ok())
        .map(Response::new)
        .ok_or_else(|| "no system font".to_string())
}

#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    std::process::Command::new("explorer")
        .arg(format!("/select,{path}"))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[derive(Serialize, Default)]
pub struct Look {
    pub cat: Option<String>,
    pub language: Option<String>,
}

/// The cat and language of the studio's other apps (Catail-SS first), to dress alike.
#[tauri::command]
pub fn studio_look() -> Look {
    [bridge::CATAIL, bridge::LAUNCHER, bridge::CONVERT]
        .iter()
        .filter_map(|app| bridge::read(app))
        .find(|p| !p.cat.is_empty())
        .map(|p| Look {
            cat: Some(p.cat),
            language: Some(p.language).filter(|l| !l.is_empty()),
        })
        .unwrap_or_default()
}

#[tauri::command]
pub fn announce(cat: String, language: String) {
    let exe = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    bridge::announce(&bridge::Presence {
        app: bridge::PDF.into(),
        version: env!("CARGO_PKG_VERSION").into(),
        exe,
        cat,
        language,
        queue: None,
    });
}

#[tauri::command]
pub fn catail_installed() -> bool {
    bridge::find_exe(bridge::CATAIL).is_some()
}

/// "Catail-SS kuyruğuna ekle": hands saved files to Catail-SS's queue.
#[tauri::command]
pub fn send_to_catail(paths: Vec<String>) -> Result<(), String> {
    let exe = bridge::find_exe(bridge::CATAIL).ok_or("CATAIL_MISSING")?;
    let mut args = vec![bridge::ARG_ENQUEUE.to_string()];
    args.extend(paths);
    bridge::launch(&exe, &args).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_paths() {
        assert_eq!(
            percent_decode("C%3A%5CBelgeler%5C%C3%B6zet%20son.pdf").unwrap(),
            r"C:\Belgeler\özet son.pdf"
        );
        assert_eq!(percent_decode("plain.pdf").unwrap(), "plain.pdf");
        assert!(percent_decode("%ZZ").is_err());
        assert!(percent_decode("ends%2").is_err());
    }

    #[test]
    fn picks_font_files_by_kind() {
        assert_eq!(font_files(None)[0], "segoeui.ttf");
        assert_eq!(font_files(Some("serif"))[0], "times.ttf");
        assert_eq!(font_files(Some("mono"))[0], "cour.ttf");
        assert_eq!(font_files(Some("other"))[0], "segoeui.ttf");
    }
}

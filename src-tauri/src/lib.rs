//! Catail PDF: edits PDFs on this computer. The window does the PDF work (pdf.js draws the pages,
//! pdf-lib writes the result); this side reads and writes files and talks to the studio's other
//! apps through the local bridge.

mod bridge;
mod commands;
mod windows;

use tauri::{Emitter, Manager, WindowEvent};

/// Files to open among the command-line arguments ("Open with", files dropped on the exe).
pub fn file_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-') && commands::is_openable(std::path::Path::new(a)))
        .cloned()
        .collect()
}

pub fn run() {
    let args: Vec<String> = std::env::args_os()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let startup = file_args(&args);
    // Held while the app runs: the launcher and the other apps read it as "Catail PDF is open".
    let _lock = bridge::hold_lock(bridge::PDF);

    tauri::Builder::default()
        // A second launch hands its files to the window used last, as new tabs, and exits.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let files = file_args(&args);
            if let Some(window) = windows::target(app) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                if !files.is_empty() {
                    let _ = window.emit_to(window.label(), commands::EVENT_OPEN, files);
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::Startup(std::sync::Mutex::new(startup)))
        .manage(windows::Windows::default())
        .on_window_event(|window, event| {
            let state = window.state::<windows::Windows>();
            match event {
                WindowEvent::Focused(true) => state.focused(window.label()),
                WindowEvent::Destroyed => state.closed(window.label()),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::take_startup_files,
            commands::read_file,
            commands::write_file,
            commands::system_font,
            commands::reveal_in_folder,
            commands::studio_look,
            commands::announce,
            commands::catail_installed,
            commands::send_to_catail,
            windows::tear_off,
            windows::take_transfer,
            windows::open_website,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Catail PDF");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_pdfs_and_pictures_from_arguments() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("a.PDF");
        let png = dir.path().join("b.png");
        let txt = dir.path().join("c.txt");
        for p in [&pdf, &png, &txt] {
            std::fs::write(p, b"x").unwrap();
        }
        let s = |p: &std::path::Path| p.display().to_string();
        let args = vec![
            "catail-pdf.exe".into(),
            "--flag".into(),
            s(&pdf),
            s(&png),
            s(&txt),
            "C:/missing.pdf".into(),
        ];
        assert_eq!(file_args(&args), vec![s(&pdf), s(&png)]);
    }
}

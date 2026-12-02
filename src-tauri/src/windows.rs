//! More than one window: a tab dragged out of its window opens in a new one, or joins the
//! window it was dropped on. The tab travels as bytes (see `src/lib/transfer.ts`), held here
//! until the window it is meant for takes it. Nothing goes over the network.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// A packed tab is waiting for the window it was sent to.
pub const EVENT_RECEIVE: &str = "pdf://receive";

/// The main window's label; torn-off windows are `doc-1`, `doc-2`…
pub const MAIN: &str = "main";

#[derive(Default)]
pub struct Windows {
    /// The window used last, where files from a second launch open.
    focused: Mutex<Option<String>>,
    /// Packed tabs waiting, by the label of the window they go to.
    inbox: Mutex<HashMap<String, Vec<Vec<u8>>>>,
    next: AtomicU32,
}

impl Windows {
    pub fn focused(&self, label: &str) {
        *self.focused.lock().unwrap_or_else(|p| p.into_inner()) = Some(label.to_string());
    }

    pub fn closed(&self, label: &str) {
        let mut f = self.focused.lock().unwrap_or_else(|p| p.into_inner());
        if f.as_deref() == Some(label) {
            *f = None;
        }
        self.inbox
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(label);
    }

    fn post(&self, label: &str, bytes: Vec<u8>) {
        self.inbox
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .entry(label.to_string())
            .or_default()
            .push(bytes);
    }
}

/// The window files from a second launch go to: the one used last, else the main one, else any.
pub fn target(app: &AppHandle) -> Option<WebviewWindow> {
    let state = app.state::<Windows>();
    let last = state
        .focused
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone();
    last.and_then(|l| app.get_webview_window(&l))
        .or_else(|| app.get_webview_window(MAIN))
        .or_else(|| app.webview_windows().into_values().next())
}

/// A window's place on the screen, in physical pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub label: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// The window under a point of the screen, if any. The first one listed wins where windows
/// overlap, so list the one in front first.
pub fn window_at(x: f64, y: f64, places: &[Place]) -> Option<String> {
    places
        .iter()
        .find(|p| {
            x >= p.x as f64
                && y >= p.y as f64
                && x < p.x as f64 + p.width as f64
                && y < p.y as f64 + p.height as f64
        })
        .map(|p| p.label.clone())
}

fn places(app: &AppHandle, except: &str) -> Vec<Place> {
    let mut out: Vec<(bool, Place)> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, w)| {
            label != except && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
        })
        .filter_map(|(label, w)| {
            let pos = w.outer_position().ok()?;
            let size = w.outer_size().ok()?;
            Some((
                w.is_focused().unwrap_or(false),
                Place {
                    label,
                    x: pos.x,
                    y: pos.y,
                    width: size.width,
                    height: size.height,
                },
            ))
        })
        .collect();
    // The focused one is in front.
    out.sort_by_key(|(focused, _)| !*focused);
    out.into_iter().map(|(_, p)| p).collect()
}

/// A tab was dragged out of `window` and let go. The body is the packed tab. Dropped on another
/// Catail PDF window, it joins that one ("joined"); anywhere else it opens in a new window, where
/// the pointer is ("window"). A window's only tab (header `x-alone`) gets no new window of its
/// own ("stay"): it would only be the same window again.
#[tauri::command]
pub async fn tear_off(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, Windows>,
    request: Request<'_>,
) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let cursor = app.cursor_position().map_err(|e| e.to_string())?;

    if let Some(label) = window_at(cursor.x, cursor.y, &places(&app, window.label())) {
        state.post(&label, bytes.clone());
        let other = app.get_webview_window(&label).ok_or("window gone")?;
        let _ = other.unminimize();
        let _ = other.set_focus();
        other
            .emit_to(label.as_str(), EVENT_RECEIVE, ())
            .map_err(|e| e.to_string())?;
        return Ok("joined".into());
    }
    if request.headers().contains_key("x-alone") {
        return Ok("stay".into());
    }

    let label = format!("doc-{}", state.next.fetch_add(1, Ordering::Relaxed) + 1);
    state.post(&label, bytes.clone());
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window
        .inner_size()
        .map(|s| s.to_logical::<f64>(scale))
        .map(|s| (s.width, s.height))
        .unwrap_or((1180.0, 780.0));
    // The new window's tab row lands under the pointer.
    let x = cursor.x / scale - 160.0;
    let y = cursor.y / scale - 50.0;
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title("Catail PDF")
        .inner_size(size.0, size.1)
        .min_inner_size(760.0, 520.0)
        .position(x.max(0.0), y.max(0.0))
        .background_color(Color(0xff, 0xf6, 0xfa, 0xff))
        // Shown by the page once it has drawn, like the main window.
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    Ok("window".into())
}

/// The next packed tab waiting for this window; empty when there is none.
#[tauri::command]
pub fn take_transfer(window: WebviewWindow, state: State<'_, Windows>) -> Response {
    let mut inbox = state.inbox.lock().unwrap_or_else(|p| p.into_inner());
    let next = inbox
        .get_mut(window.label())
        .filter(|list| !list.is_empty())
        .map(|list| list.remove(0));
    Response::new(next.unwrap_or_default())
}

/// Catail PDF's page on the studio's web site, in the user's browser. Only ever on a click.
#[tauri::command]
pub fn open_website(english: bool) -> Result<(), String> {
    let url = if english {
        "https://catailstudio.com/en/pdf/"
    } else {
        "https://catailstudio.com/pdf/"
    };
    std::process::Command::new("explorer")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(label: &str, x: i32, y: i32, width: u32, height: u32) -> Place {
        Place {
            label: label.into(),
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn finds_the_window_under_a_point() {
        let places = [
            place("main", 0, 0, 800, 600),
            place("doc-1", 700, 500, 400, 300),
        ];
        assert_eq!(window_at(10.0, 10.0, &places).as_deref(), Some("main"));
        // Overlap: the first listed (the one in front) wins.
        assert_eq!(window_at(750.0, 550.0, &places).as_deref(), Some("main"));
        assert_eq!(window_at(1000.0, 700.0, &places).as_deref(), Some("doc-1"));
        assert_eq!(window_at(1100.0, 700.0, &places), None);
        assert_eq!(window_at(-5.0, 10.0, &places), None);
        // Windows on a monitor left of the main one sit at negative positions.
        assert_eq!(
            window_at(-500.0, 100.0, &[place("doc-2", -1920, 0, 1920, 1080)]).as_deref(),
            Some("doc-2")
        );
    }

    #[test]
    fn keeps_tabs_for_their_window_in_order() {
        let w = Windows::default();
        w.post("doc-1", vec![1]);
        w.post("doc-1", vec![2]);
        w.post("main", vec![3]);
        let mut inbox = w.inbox.lock().unwrap();
        assert_eq!(inbox.get("doc-1").unwrap(), &vec![vec![1], vec![2]]);
        assert_eq!(inbox.remove("main").unwrap(), vec![vec![3]]);
        drop(inbox);
        w.focused("doc-1");
        w.closed("doc-1");
        assert!(w.focused.lock().unwrap().is_none());
        assert!(w.inbox.lock().unwrap().get("doc-1").is_none());
    }
}

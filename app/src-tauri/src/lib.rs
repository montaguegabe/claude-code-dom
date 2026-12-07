//! A desktop window for claude-code-restyle.
//!
//! Each window starts on the app's own page, where a folder is chosen. The app
//! then runs the same launcher the npm package installs, in a terminal nobody
//! sees, and points the window at the page Claude Code serves on 127.0.0.1.
//! When the session ends the window goes back to the start page.

mod recent;
mod session;
mod shell_env;

use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::path::BaseDirectory;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use session::{Session, Update};

const NAME: &str = "Claude Code Restyle";
const NEW_WINDOW: &str = "new-window";
/// How long the page may take to answer after the launcher has named its port.
const PAGE_PATIENCE: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Open {
    session: Option<Session>,
    /// The port of the session's page, the only one the window may show besides the start page.
    port: Option<u16>,
    /// Said once on the start page: how the last session in this window ended.
    notice: Option<String>,
    /// A folder to start in without asking: one given on the command line.
    start: Option<String>,
}

#[derive(Default)]
struct Windows(Mutex<HashMap<String, Open>>);

impl Windows {
    fn with<T>(&self, label: &str, change: impl FnOnce(&mut Open) -> T) -> T {
        change(self.0.lock().expect("the windows lock").entry(label.to_string()).or_default())
    }
}

#[derive(Serialize)]
struct StartPage {
    recent: Vec<String>,
    home: String,
    notice: Option<String>,
    start: Option<String>,
}

// ------------------------------------------------------------- commands
// Only the app's own start page may call these. The session page is Claude
// Code's output drawn as HTML, and has no business starting sessions.

fn from_start_page(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|error| error.to_string())?;
    if is_start_page(&url) { Ok(()) } else { Err("Only the start page may do this.".into()) }
}

fn is_start_page(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

#[tauri::command]
async fn start_page(app: AppHandle, window: WebviewWindow, windows: State<'_, Windows>) -> Result<StartPage, String> {
    from_start_page(&window)?;
    let (notice, start) = windows.with(window.label(), |open| (open.notice.take(), open.start.take()));
    Ok(StartPage {
        recent: recent::list(&app).map_err(|error| error.to_string())?,
        home: shell_env::get().get("HOME").cloned().unwrap_or_default(),
        notice,
        start,
    })
}

#[tauri::command]
async fn choose_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    from_start_page(&window)?;
    let Some(chosen) = window.dialog().file().set_parent(&window).set_title("Run Claude Code in").blocking_pick_folder() else {
        return Ok(None);
    };
    let folder = chosen.into_path().map_err(|error| error.to_string())?;
    Ok(Some(folder.to_string_lossy().into_owned()))
}

#[tauri::command]
async fn start_session(app: AppHandle, window: WebviewWindow, windows: State<'_, Windows>, folder: String, resume: bool) -> Result<(), String> {
    from_start_page(&window)?;
    if !Path::new(&folder).is_dir() {
        return Err(format!("{folder} is not a folder."));
    }
    let node = shell_env::find("node").ok_or("Node.js was not found. The app needs Node.js 18 or later: https://nodejs.org")?;
    let launcher = app.path().resolve("restyle/bin/claude-restyle.js", BaseDirectory::Resource).map_err(|error| error.to_string())?;

    let label = window.label().to_string();
    let home = window.url().map_err(|error| error.to_string())?;
    let name = Path::new(&folder).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| folder.clone());
    let (told, shown) = (app.clone(), folder.clone());
    let session = session::start(&node, &launcher, Path::new(&folder), resume, move |update| {
        let Some(window) = told.get_webview_window(&label) else { return };
        let windows = told.state::<Windows>();
        match update {
            Update::Page(port) => {
                windows.with(&label, |open| open.port = Some(port));
                // On a thread of its own: this one has to keep reading the terminal.
                let (app, label) = (told.clone(), label.clone());
                std::thread::spawn(move || {
                    if answers(port, &app, &label) {
                        // ?app tells the page that this window is the only view of the session.
                        show(&window, &format!("http://127.0.0.1:{port}/?app"));
                    }
                });
            }
            Update::Failed(why) => {
                drop(windows.with(&label, |open| open.session.take()));
                let _ = window.emit_to(window.label(), "session-failed", why);
            }
            Update::Ended => {
                drop(windows.with(&label, |open| {
                    open.port = None;
                    open.notice = Some(format!("The session in {shown} has ended."));
                    open.session.take()
                }));
                let _ = window.set_title(NAME);
                show(&window, home.as_str());
            }
        }
    })?;
    windows.with(window.label(), |open| open.session = Some(session));
    let _ = window.set_title(&name);
    recent::remember(&app, &folder).map_err(|error| error.to_string())
}

/// Waits until the page answers. False when the window or its session went away first.
fn answers(port: u16, app: &AppHandle, label: &str) -> bool {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let deadline = Instant::now() + PAGE_PATIENCE;
    while Instant::now() < deadline {
        let running = app.state::<Windows>().0.lock().expect("the windows lock").get(label).is_some_and(|open| open.port == Some(port));
        if !running {
            return false;
        }
        if TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

fn show(window: &WebviewWindow, url: &str) {
    let url: Url = url.parse().expect("a page address");
    // An error means the window was closed in the meantime.
    let _ = window.navigate(url);
}

// -------------------------------------------------------------- windows

fn open_window(app: &AppHandle, start: Option<String>) -> tauri::Result<()> {
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    let label = format!("window-{}", COUNT.fetch_add(1, Ordering::Relaxed));
    app.state::<Windows>().with(&label, |open| open.start = start);
    let (handle, own, opener) = (app.clone(), label.clone(), app.clone());
    WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(NAME)
        .inner_size(1040.0, 780.0)
        .min_inner_size(520.0, 400.0)
        // The window shows the start page and its own session. Any other link opens in the browser.
        .on_navigation(move |url| {
            let port = handle.state::<Windows>().with(&own, |open| open.port);
            let session_page = url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some() && url.port() == port;
            if is_start_page(url) || session_page || url.scheme() == "about" {
                return true;
            }
            open_outside(&handle, url);
            false
        })
        // Links in what Claude Code writes ask for a new window.
        .on_new_window(move |url, _| {
            open_outside(&opener, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        // An error means there is no browser to hand the link to.
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let new_window = MenuItem::with_id(app, NEW_WINDOW, "New Window", true, Some("CmdOrCtrl+N"))?;
    for item in menu.items()? {
        if let Some(submenu) = item.as_submenu() {
            if submenu.text()? == "File" {
                submenu.prepend(&new_window)?;
            }
        }
    }
    Ok(menu)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Windows::default())
        .invoke_handler(tauri::generate_handler![start_page, choose_folder, start_session])
        .menu(menu)
        .on_menu_event(|app, event| {
            if event.id() == NEW_WINDOW {
                open_window(app, None).expect("a new window");
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                // Dropping the entry drops its session, which stops Claude Code.
                drop(window.state::<Windows>().0.lock().expect("the windows lock").remove(window.label()));
            }
        })
        .setup(|app| {
            // Asking the login shell takes a moment: do it before the first folder is chosen.
            std::thread::spawn(shell_env::get);
            // `open -a "Claude Code Restyle" --args <folder>` starts there without asking.
            let start = std::env::args().nth(1).filter(|folder| Path::new(folder).is_dir());
            open_window(app.handle(), start)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the app to run");
}

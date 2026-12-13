//! AInbox on your computer. One window: the setup page the first time (chooser/index.html), then the
//! inbox itself, from the owner's server or from this computer. "Run it here" starts everything in
//! the background (local.rs); the app has to stay running for messages to arrive, so closing the
//! window keeps it in the tray, and it starts at login (both can be changed in the tray menu, and on
//! macOS in the menu bar's "AInbox" menu).
//!
//! For the automated test (test/e2e.ts): AINBOX_DESKTOP_CONFIG_DIR and AINBOX_DESKTOP_DATA_DIR move
//! the app's folders, AINBOX_DESKTOP_CHOICE ("local" or "server=<url>") answers the first launch,
//! AINBOX_DESKTOP_NO_AUTOSTART leaves the login items alone, AINBOX_DESKTOP_RUNTIME points at a runtime.
//! Updates: update.rs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod local;
mod update;

use config::{clean_url, config_path, Config, Mode};
use local::{Health, Local};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_opener::OpenerExt;

const SETUP_PAGE: &str = "tauri://localhost/index.html";

struct Inner {
    cfg_path: PathBuf,
    data_dir: PathBuf,
    runtime: PathBuf,
    cfg: Mutex<Config>,
    local: Mutex<Option<Local>>,
    status: Mutex<String>,
    /// The window waits on the setup page for the local inbox to answer, then opens it.
    open_when_up: AtomicBool,
    restarts: AtomicU32,
    status_item: Mutex<Option<MenuItem<Wry>>>,
    /// The tray's and the menu bar's checkmarks, kept the same.
    test_items: Mutex<Vec<CheckMenuItem<Wry>>>,
    login_items: Mutex<Vec<CheckMenuItem<Wry>>>,
    update: Mutex<update::Pending>,
    update_item: Mutex<Option<MenuItem<Wry>>>,
}
type Shared = Arc<Inner>;

fn set_status(s: &Shared, text: impl Into<String>) {
    let text = text.into();
    if let Some(item) = s.status_item.lock().unwrap().as_ref() {
        let _ = item.set_text(&text);
    }
    *s.status.lock().unwrap() = text;
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn show(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn navigate(app: &AppHandle, url: &str) {
    if let (Some(w), Ok(u)) = (window(app), Url::parse(url)) {
        let _ = w.navigate(u);
    }
}

/// The window shows what the setup says: the server, the local inbox (once it answers), or the setup page.
fn open_inbox(app: &AppHandle, s: &Shared) {
    let cfg = s.cfg.lock().unwrap().clone();
    match cfg.mode {
        Some(Mode::Server) => navigate(app, cfg.server_url.as_deref().unwrap_or(SETUP_PAGE)),
        Some(Mode::Local) => {
            let url = s.local.lock().unwrap().as_ref().filter(|l| matches!(l.health(), Health::Up { .. })).map(|l| l.open_url());
            match url {
                Some(u) => {
                    s.open_when_up.store(false, Ordering::SeqCst);
                    navigate(app, &u);
                }
                None => {
                    s.open_when_up.store(true, Ordering::SeqCst);
                    navigate(app, &format!("{SETUP_PAGE}#starting"));
                }
            }
        }
        None => navigate(app, SETUP_PAGE),
    }
}

fn start_local(s: &Shared) {
    let mut guard = s.local.lock().unwrap();
    if guard.is_some() {
        return;
    }
    set_status(s, "Starting your inbox…");
    let test_mode = s.cfg.lock().unwrap().test_mode;
    match Local::start(&s.runtime, &s.data_dir, test_mode) {
        Ok(l) => *guard = Some(l),
        Err(e) => set_status(s, e),
    }
}

/// Holds the lock until everything has stopped: the watcher would otherwise see no inbox and start a new
/// one on the same data while the old one is still shutting down (the Matrix server's database lock).
fn stop_local(s: &Shared) {
    let mut guard = s.local.lock().unwrap();
    if let Some(l) = guard.take() {
        l.stop();
    }
}

fn offer_autostart(app: &AppHandle, s: &Shared) {
    let mut cfg = s.cfg.lock().unwrap();
    if cfg.autostart_offered || std::env::var_os("AINBOX_DESKTOP_NO_AUTOSTART").is_some() {
        return;
    }
    let _ = app.autolaunch().enable();
    cfg.autostart_offered = true;
    let _ = cfg.save(&s.cfg_path);
}

// ---- the app's settings: the tray, the menu bar, and the inbox's Memory → Account (web/src/lib/desktop.ts)

/// The setup page again, to switch between this computer and a server.
fn change_setup(app: &AppHandle) {
    navigate(app, SETUP_PAGE);
    show(app);
}

/// The local inbox reads test mode at start: it starts again (a few seconds) with a new launch token, so
/// the window waits on "Starting…" and reopens the inbox.
fn set_test_mode(app: &AppHandle, s: &Shared, on: bool) {
    {
        let mut cfg = s.cfg.lock().unwrap();
        if cfg.test_mode == on {
            return;
        }
        cfg.test_mode = on;
        let _ = cfg.save(&s.cfg_path);
    }
    for t in s.test_items.lock().unwrap().iter() {
        let _ = t.set_checked(on);
    }
    if s.cfg.lock().unwrap().mode == Some(Mode::Local) {
        s.open_when_up.store(true, Ordering::SeqCst);
        navigate(app, &format!("{SETUP_PAGE}#starting"));
        let s2 = s.clone();
        std::thread::spawn(move || {
            stop_local(&s2);
            start_local(&s2);
        });
    }
}

fn set_start_at_login(app: &AppHandle, s: &Shared, on: bool) -> Result<(), String> {
    let a = app.autolaunch();
    if on { a.enable() } else { a.disable() }.map_err(|e| e.to_string())?;
    for l in s.login_items.lock().unwrap().iter() {
        let _ = l.set_checked(on);
    }
    Ok(())
}

/// What the inbox page may call (its permissions, build.rs): the settings, never the setup itself.
const INBOX_PERMISSIONS: [&str; 5] = ["allow-app-settings", "allow-app-change-setup", "allow-app-set-test-mode", "allow-app-set-start-at-login", "allow-app-check-updates"];

/// The inbox's pages may use INBOX_PERMISSIONS: the inbox on this computer, or the owner's server (the
/// address they chose). Any other page the window shows gets nothing.
fn allow_inbox(app: &AppHandle, origin: &str) {
    let mut c = CapabilityBuilder::new(format!("inbox-{}", origin.replace(|c: char| !c.is_ascii_alphanumeric(), "-"))).remote(inbox_pattern(origin)).local(false).window("main");
    for p in INBOX_PERMISSIONS {
        c = c.permission(p);
    }
    if let Err(e) = app.add_capability(c) {
        eprintln!("[app] settings for {origin}: {e}");
    }
}

/// Every page under that address (the inbox's own pages), on that host only.
fn inbox_pattern(origin: &str) -> String {
    format!("{}/*", origin.trim_end_matches('/'))
}

#[tauri::command]
fn app_settings(app: AppHandle, s: State<'_, Shared>) -> serde_json::Value {
    let cfg = s.cfg.lock().unwrap().clone();
    let update = s.update_item.lock().unwrap().as_ref().and_then(|i| i.text().ok());
    serde_json::json!({
        "mode": cfg.mode,
        "serverUrl": cfg.server_url,
        "testMode": cfg.test_mode,
        "startAtLogin": app.autolaunch().is_enabled().unwrap_or(false),
        "version": app.package_info().version.to_string(),
        "update": update,
    })
}

#[tauri::command]
fn app_change_setup(app: AppHandle) {
    change_setup(&app);
}

#[tauri::command]
fn app_set_test_mode(app: AppHandle, s: State<'_, Shared>, on: bool) {
    set_test_mode(&app, s.inner(), on);
}

#[tauri::command]
fn app_set_start_at_login(app: AppHandle, s: State<'_, Shared>, on: bool) -> Result<(), String> {
    set_start_at_login(&app, s.inner(), on)
}

#[tauri::command]
fn app_check_updates(app: AppHandle, s: State<'_, Shared>) {
    update::on_click(&app, s.inner());
}

// ---- the setup page's commands

#[tauri::command]
fn setup_state(s: State<'_, Shared>) -> serde_json::Value {
    let cfg = s.cfg.lock().unwrap().clone();
    serde_json::json!({ "mode": cfg.mode, "serverUrl": cfg.server_url, "status": *s.status.lock().unwrap(), "testMode": cfg.test_mode })
}

/// Changed nothing: back to the inbox as it was set up.
#[tauri::command]
fn back_to_inbox(app: AppHandle, s: State<'_, Shared>) {
    open_inbox(&app, s.inner());
}

/// Check the address answers like an AInbox inbox, save it, open it.
#[tauri::command]
async fn use_server(app: AppHandle, s: State<'_, Shared>, url: String) -> Result<(), String> {
    let url = clean_url(&url)?;
    let probe = url.clone();
    tauri::async_runtime::spawn_blocking(move || check_server(&probe)).await.map_err(|e| e.to_string())??;
    let shared = s.inner().clone();
    // The choice first, so the watcher doesn't start the local inbox again while it stops.
    {
        let mut cfg = shared.cfg.lock().unwrap();
        cfg.mode = Some(Mode::Server);
        cfg.server_url = Some(url.clone());
        cfg.save(&shared.cfg_path)?;
    }
    stop_local(&shared);
    set_status(&shared, format!("Connected to {}", host_of(&url)));
    allow_inbox(&app, &url);
    offer_autostart(&app, &shared);
    open_inbox(&app, &shared);
    Ok(())
}

fn check_server(url: &str) -> Result<(), String> {
    let r = ureq::get(&format!("{url}/health")).timeout(Duration::from_secs(10)).call();
    let body: serde_json::Value = match r {
        Ok(resp) => resp.into_json().unwrap_or_default(),
        // 503: the inbox is there, WhatsApp/LinkedIn not syncing; still the right address.
        Err(ureq::Error::Status(503, resp)) => resp.into_json().unwrap_or_default(),
        Err(ureq::Error::Status(code, _)) => return Err(format!("{url} answered {code}: is it an AInbox inbox?")),
        Err(e) => return Err(format!("Couldn't reach {url} ({e})")),
    };
    if body.get("ok").is_some() && body.get("matrix").is_some() {
        Ok(())
    } else {
        Err(format!("{url} doesn't look like an AInbox inbox"))
    }
}

fn host_of(url: &str) -> String {
    Url::parse(url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_else(|| url.to_string())
}

/// Everything on this computer: saved, started in the background; the window opens the inbox once it answers.
#[tauri::command]
fn run_here(app: AppHandle, s: State<'_, Shared>) -> Result<(), String> {
    let shared = s.inner().clone();
    {
        let mut cfg = shared.cfg.lock().unwrap();
        cfg.mode = Some(Mode::Local);
        cfg.server_url = None;
        cfg.save(&shared.cfg_path)?;
    }
    offer_autostart(&app, &shared);
    let bg = shared.clone();
    std::thread::spawn(move || start_local(&bg));
    shared.open_when_up.store(true, Ordering::SeqCst);
    Ok(())
}

// ---- status, and keeping the local inbox running

fn watch(app: AppHandle, s: Shared) {
    std::thread::spawn(move || loop {
        let mode = s.cfg.lock().unwrap().mode;
        let quick = match mode {
            Some(Mode::Local) => watch_local(&app, &s),
            Some(Mode::Server) => {
                let url = s.cfg.lock().unwrap().server_url.clone().unwrap_or_default();
                match check_server(&url) {
                    Ok(()) => set_status(&s, format!("Connected to {}", host_of(&url))),
                    Err(e) => set_status(&s, e),
                }
                false
            }
            None => {
                set_status(&s, "Not set up yet");
                false
            }
        };
        std::thread::sleep(Duration::from_millis(if quick { 700 } else { 5000 }));
    });
}

/// One look at the local inbox; true while it is starting (look again soon).
fn watch_local(app: &AppHandle, s: &Shared) -> bool {
    let mut guard = s.local.lock().unwrap();
    let Some(l) = guard.as_mut() else {
        drop(guard);
        start_local(s);
        return true;
    };
    if !l.alive() {
        // boot restarts its own programs; boot itself stopping is a crash: stop what it left behind, then
        // start it again, waiting longer each time.
        let dead = guard.take();
        drop(guard);
        if let Some(d) = dead {
            d.clean_up_after_crash();
        }
        let n = s.restarts.fetch_add(1, Ordering::SeqCst);
        set_status(s, "Your inbox stopped, starting it again… (see logs/runtime.log)");
        std::thread::sleep(Duration::from_secs((2u64 << n.min(5)).min(60)));
        start_local(s);
        return true;
    }
    match l.health() {
        Health::Up { chats } => {
            drop(guard);
            s.restarts.store(0, Ordering::SeqCst);
            set_status(s, if chats > 0 { format!("Running · {chats} chats") } else { "Running".to_string() });
            if s.open_when_up.swap(false, Ordering::SeqCst) {
                let (app, s2) = (app.clone(), s.clone());
                let _ = app.clone().run_on_main_thread(move || open_inbox(&app, &s2));
            }
            false
        }
        Health::Starting => {
            let slow = l.started_at.elapsed() > Duration::from_secs(120);
            drop(guard);
            set_status(s, if slow { "Still starting… (see logs/runtime.log)" } else { "Starting your inbox…" });
            true
        }
        Health::Down(why) => {
            drop(guard);
            set_status(s, format!("Running · {why}"));
            false
        }
    }
}

// ---- tray, and the app's own menu

/// macOS: the same choices in the menu bar's "AInbox" menu, which a crowded menu bar (or the notch) can't
/// hide the way it hides tray icons; with Edit and Window menus for the usual shortcuts. Same ids as the
/// tray's items: the tray's handler gets every menu event.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle, test_on: bool, login_on: bool) -> tauri::Result<(CheckMenuItem<Wry>, CheckMenuItem<Wry>)> {
    let test = CheckMenuItem::with_id(app, "test", "Test mode: nothing is sent", true, test_on, None::<&str>)?;
    let login = CheckMenuItem::with_id(app, "login", "Start at login", true, login_on, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let ainbox = Submenu::with_items(
        app,
        "AInbox",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &sep()?,
            &MenuItem::with_id(app, "setup", "Change setup…", true, None::<&str>)?,
            &test,
            &login,
            &MenuItem::with_id(app, "update", "Check for updates", true, None::<&str>)?,
            &sep()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &sep()?,
            &MenuItem::with_id(app, "quit", "Quit AInbox", true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(app, "Window", true, &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::close_window(app, None)?])?;
    app.set_menu(Menu::with_items(app, &[&ainbox, &edit, &window])?)?;
    Ok((test, login))
}

fn tray(app: &AppHandle, s: &Shared) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "Starting…", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open AInbox", true, None::<&str>)?;
    let setup = MenuItem::with_id(app, "setup", "Change setup…", true, None::<&str>)?;
    let test = CheckMenuItem::with_id(app, "test", "Test mode: nothing is sent", true, s.cfg.lock().unwrap().test_mode, None::<&str>)?;
    let login = CheckMenuItem::with_id(app, "login", "Start at login", true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
    let updates = MenuItem::with_id(app, "update", "Check for updates", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit AInbox", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&status, &sep()?, &open, &setup, &sep()?, &test, &login, &updates, &sep()?, &quit])?;
    *s.status_item.lock().unwrap() = Some(status);
    *s.update_item.lock().unwrap() = Some(updates);
    // Both menus' checkmarks follow every change.
    #[cfg(target_os = "macos")]
    let (tests, logins) = {
        let (t, l) = app_menu(app, test.is_checked()?, login.is_checked()?)?;
        (vec![test, t], vec![login, l])
    };
    #[cfg(not(target_os = "macos"))]
    let (tests, logins) = (vec![test], vec![login]);
    *s.test_items.lock().unwrap() = tests;
    *s.login_items.lock().unwrap() = logins;
    let s2 = s.clone();
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("an app icon"))
        .tooltip("AInbox")
        .menu(&menu)
        .on_menu_event(move |app, e| match e.id().as_ref() {
            "open" => show(app),
            "setup" => change_setup(app),
            "test" => {
                let on = !s2.cfg.lock().unwrap().test_mode;
                set_test_mode(app, &s2, on);
            }
            "login" => {
                let on = !app.autolaunch().is_enabled().unwrap_or(false);
                let _ = set_start_at_login(app, &s2, on);
            }
            "update" => update::on_click(app, &s2),
            "quit" => {
                stop_local(&s2);
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}

// ---- the window

fn main_window(app: &AppHandle, visible: bool) -> tauri::Result<WebviewWindow> {
    let opener = app.clone();
    let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("AInbox")
        .inner_size(1200.0, 820.0)
        .min_inner_size(380.0, 520.0)
        .visible(visible)
        // A server's sign-in page gets a "Change setup…" button, whatever the server's version.
        .initialization_script(include_str!("inject/change-setup.js"))
        // Links that open a new tab (Gmail's app password page...) go to the owner's browser.
        .on_new_window(move |url, _features| {
            let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            NewWindowResponse::Deny
        })
        .build()?;
    let hide = w.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            // Messages only arrive while the app runs: closing the window keeps it in the tray.
            api.prevent_close();
            let _ = hide.hide();
        }
    });
    Ok(w)
}

fn main() {
    let hidden = std::env::args().any(|a| a == "--hidden");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            setup_state,
            use_server,
            run_here,
            back_to_inbox,
            app_settings,
            app_change_setup,
            app_set_test_mode,
            app_set_start_at_login,
            app_check_updates
        ])
        .setup(move |app| {
            let h = app.handle().clone();
            let dir = |env: &str, default: PathBuf| std::env::var(env).map(PathBuf::from).unwrap_or(default);
            let cfg_path = config_path(dir("AINBOX_DESKTOP_CONFIG_DIR", app.path().app_config_dir()?));
            let data_dir = dir("AINBOX_DESKTOP_DATA_DIR", app.path().app_data_dir()?.join("inbox"));
            let runtime = local::runtime_dir(app.path().resource_dir()?);
            let mut cfg = Config::load(&cfg_path);
            // The automated test answers the first launch.
            if cfg.mode.is_none() {
                match std::env::var("AINBOX_DESKTOP_CHOICE").as_deref() {
                    Ok("local") => cfg.mode = Some(Mode::Local),
                    Ok(c) if c.starts_with("server=") => {
                        cfg.mode = Some(Mode::Server);
                        cfg.server_url = clean_url(&c["server=".len()..]).ok();
                    }
                    _ => {}
                }
                if cfg.mode.is_some() {
                    cfg.save(&cfg_path).map_err(std::io::Error::other)?;
                }
            }
            let s: Shared = Arc::new(Inner {
                cfg_path,
                data_dir,
                runtime,
                cfg: Mutex::new(cfg.clone()),
                local: Mutex::new(None),
                status: Mutex::new("Starting…".into()),
                open_when_up: AtomicBool::new(false),
                restarts: AtomicU32::new(0),
                status_item: Mutex::new(None),
                test_items: Mutex::new(Vec::new()),
                login_items: Mutex::new(Vec::new()),
                update: Mutex::new(update::Pending::None),
                update_item: Mutex::new(None),
            });
            app.manage(s.clone());
            // The local inbox's port changes at every start.
            allow_inbox(&h, "http://127.0.0.1:*");
            if let Some(url) = cfg.server_url.as_deref().filter(|_| cfg.mode == Some(Mode::Server)) {
                allow_inbox(&h, url);
            }
            // Launched at login: only the tray; otherwise the window (the setup page the first time).
            main_window(&h, !(hidden && cfg.mode.is_some()))?;
            tray(&h, &s)?;
            if cfg.mode == Some(Mode::Local) {
                start_local(&s);
            }
            open_inbox(&h, &s);
            update::watch(h.clone(), s.clone());
            watch(h, s);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("AInbox couldn't start");
    app.run(|app, e| match e {
        // Whatever ends the app ends the local inbox with it, in order.
        RunEvent::Exit => {
            if let Some(s) = app.try_state::<Shared>() {
                stop_local(&s);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show(app),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::inbox_pattern;
    use tauri::utils::acl::RemoteUrlPattern;

    fn allowed(origin: &str, url: &str) -> bool {
        inbox_pattern(origin).parse::<RemoteUrlPattern>().unwrap().test(&url.parse().unwrap())
    }

    #[test]
    fn the_settings_are_for_the_inbox_pages_only() {
        // The local inbox, whatever its port.
        assert!(allowed("http://127.0.0.1:*", "http://127.0.0.1:50100/"));
        assert!(allowed("http://127.0.0.1:*", "http://127.0.0.1:50100/auth/app?token=x"));
        assert!(!allowed("http://127.0.0.1:*", "http://localhost:50100/"));
        assert!(!allowed("http://127.0.0.1:*", "https://example.org/"));
        // The owner's server, and nothing that only looks like it.
        assert!(allowed("https://inbox.example.org", "https://inbox.example.org/"));
        assert!(allowed("https://inbox.example.org/", "https://inbox.example.org/memory"));
        assert!(!allowed("https://inbox.example.org", "https://inbox.example.org.evil.com/"));
        assert!(!allowed("https://inbox.example.org", "http://inbox.example.org/"));
        assert!(!allowed("https://inbox.example.org", "https://evil.com/?https://inbox.example.org/"));
    }
}

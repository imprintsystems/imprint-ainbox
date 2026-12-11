//! Updates, from the repository's GitHub Releases (latest.json, made by `tauri build` with the updater
//! key; the app only installs what that key signed: its public half is in tauri.conf.json).
//! Checked a minute after start, then every 6 hours, or from the tray ("Check for updates").
//! - Mac and AppImage: downloaded and installed in the background; the app restarts into the new
//!   version the next time its window is closed (the local inbox is away a few seconds), or at once
//!   from the tray ("Restart to update").
//! - .deb / .rpm: installing asks for the computer's password, so only when the owner picks
//!   "Update to …" in the tray.
//!
//! IMPRINT_DESKTOP_UPDATE_URL replaces the address (the update test), IMPRINT_DESKTOP_UPDATE_DELAY the
//! first wait in seconds, IMPRINT_DESKTOP_NO_UPDATES turns updates off. Debug builds check only with
//! IMPRINT_DESKTOP_UPDATE_URL.

use crate::{window, Shared};
use std::time::{Duration, Instant};
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Url};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

const EVERY: Duration = Duration::from_secs(6 * 3600);
const CHECK_ITEM: &str = "Check for updates";

#[derive(Clone, Default)]
pub enum Pending {
    #[default]
    None,
    /// Found, not installed yet (.deb / .rpm: waits for the owner).
    Found,
    /// Installed on disk: the next start runs it.
    Installed,
}

fn set_item(s: &Shared, text: &str, enabled: bool) {
    if let Some(item) = s.update_item.lock().unwrap().as_ref() {
        let _ = item.set_text(text);
        let _ = item.set_enabled(enabled);
    }
}

fn updater(app: &AppHandle) -> Result<Updater, String> {
    let mut b = app.updater_builder();
    if let Ok(u) = std::env::var("IMPRINT_DESKTOP_UPDATE_URL") {
        b = b.endpoints(vec![Url::parse(&u).map_err(|e| e.to_string())?]).map_err(|e| e.to_string())?;
    }
    b.build().map_err(|e| e.to_string())
}

/// Installing a .deb or .rpm asks for the computer's password: never without the owner.
fn asks_password() -> bool {
    matches!(tauri::utils::platform::bundle_type(), Some(BundleType::Deb | BundleType::Rpm))
}

fn install(s: &Shared, update: &Update) -> Result<(), String> {
    set_item(s, "Downloading the update…", false);
    let mut got = 0usize;
    let mut shown = 0u64;
    let done = tauri::async_runtime::block_on(update.download_and_install(
        |n, total| {
            got += n;
            if let Some(t) = total.filter(|t| *t > 0) {
                let pct = got as u64 * 100 / t;
                if pct != shown {
                    shown = pct;
                    set_item(s, &format!("Downloading the update… {pct}%"), false);
                }
            }
        },
        || {},
    ));
    if let Err(e) = done {
        set_item(s, CHECK_ITEM, true);
        *s.update.lock().unwrap() = Pending::None;
        return Err(format!("Update to {} failed: {e}", update.version));
    }
    *s.update.lock().unwrap() = Pending::Installed;
    set_item(s, &format!("Restart to update to {}", update.version), true);
    Ok(())
}

/// One check; installs at once unless that would ask for a password. Ok(false): nothing new.
fn check(app: &AppHandle, s: &Shared) -> Result<bool, String> {
    if matches!(*s.update.lock().unwrap(), Pending::Installed) {
        return Ok(true);
    }
    let found = tauri::async_runtime::block_on(updater(app)?.check()).map_err(|e| format!("Couldn't check for updates: {e}"))?;
    let Some(update) = found else {
        return Ok(false);
    };
    if asks_password() {
        *s.update.lock().unwrap() = Pending::Found;
        set_item(s, &format!("Update to {}…", update.version), true);
    } else {
        install(s, &update)?;
    }
    Ok(true)
}

/// The background stops (RunEvent::Exit), the app starts again: on the new version once it is installed.
fn restart(app: &AppHandle) {
    eprintln!("[update] restarting into the new version");
    app.request_restart();
}

/// The tray item: check, install, or restart into what is installed.
pub fn on_click(app: &AppHandle, s: &Shared) {
    let pending = s.update.lock().unwrap().clone();
    let (app, s) = (app.clone(), s.clone());
    std::thread::spawn(move || match pending {
        Pending::Installed => restart(&app),
        Pending::Found => match tauri::async_runtime::block_on(async { updater(&app)?.check().await.map_err(|e| e.to_string()) }) {
            Ok(Some(update)) => match install(&s, &update) {
                Ok(()) => restart(&app),
                Err(e) => eprintln!("[update] {e}"),
            },
            Ok(None) => set_item(&s, CHECK_ITEM, true),
            Err(e) => eprintln!("[update] {e}"),
        },
        Pending::None => {
            set_item(&s, "Checking for updates…", false);
            match check(&app, &s) {
                Ok(true) => {}
                Ok(false) => set_item(&s, &format!("Up to date ({}) · check again", app.package_info().version), true),
                Err(e) => {
                    eprintln!("[update] {e}");
                    set_item(&s, "Couldn't check · try again", true);
                }
            }
        }
    });
}

fn window_open(app: &AppHandle) -> bool {
    window(app).and_then(|w| w.is_visible().ok()).unwrap_or(false)
}

/// The background check: a minute after start, then every 6 hours; an installed update restarts the
/// app the first time its window is closed.
pub fn watch(app: AppHandle, s: Shared) {
    if std::env::var_os("IMPRINT_DESKTOP_NO_UPDATES").is_some() || (cfg!(debug_assertions) && std::env::var_os("IMPRINT_DESKTOP_UPDATE_URL").is_none()) {
        return;
    }
    let first = std::env::var("IMPRINT_DESKTOP_UPDATE_DELAY").ok().and_then(|v| v.parse().ok()).unwrap_or(60);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(first));
        loop {
            if let Err(e) = check(&app, &s) {
                eprintln!("[update] {e}");
            }
            let next = Instant::now() + EVERY;
            while Instant::now() < next {
                if matches!(*s.update.lock().unwrap(), Pending::Installed) && !window_open(&app) {
                    restart(&app);
                    return;
                }
                std::thread::sleep(Duration::from_secs(5));
            }
        }
    });
}

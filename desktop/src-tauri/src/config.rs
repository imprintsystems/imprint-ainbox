//! What the owner chose at the first launch, kept in the app's config folder.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// The owner's own server: the window shows it.
    Server,
    /// Everything on this computer.
    Local,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub mode: Option<Mode>,
    pub server_url: Option<String>,
    /// Local inbox: nothing is sent while on (the server image's DRY_RUN). Off at first: Send sends.
    pub test_mode: bool,
    /// Start at login was turned on once already (afterwards the owner's choice in the tray stands).
    pub autostart_offered: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config { mode: None, server_url: None, test_mode: false, autostart_offered: false }
    }
}

impl Config {
    pub fn load(path: &Path) -> Config {
        std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(path, serde_json::to_string_pretty(self).unwrap()).map_err(|e| e.to_string())
    }
}

/// https:// in front when missing, no trailing slash, and only http(s).
pub fn clean_url(raw: &str) -> Result<String, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err("Type your server's address".into());
    }
    let (scheme, rest) = match t.split_once("://") {
        Some((s @ ("http" | "https"), r)) => (s, r),
        Some(_) => return Err("Use an http:// or https:// address".into()),
        None => ("https", t),
    };
    let rest = rest.trim_end_matches('/');
    if rest.is_empty() || rest.contains(char::is_whitespace) {
        return Err("That doesn't look like an address".into());
    }
    Ok(format!("{scheme}://{rest}"))
}

pub fn config_path(dir: PathBuf) -> PathBuf {
    dir.join("config.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_get_https_and_lose_the_slash() {
        assert_eq!(clean_url("inbox.example.org/").unwrap(), "https://inbox.example.org");
        assert_eq!(clean_url(" http://192.168.1.4:8080 ").unwrap(), "http://192.168.1.4:8080");
        assert!(clean_url("").is_err());
        assert!(clean_url("https://").is_err());
        assert!(clean_url("ftp://x").is_err());
    }

    #[test]
    fn a_missing_or_broken_file_is_a_first_launch() {
        let dir = std::env::temp_dir().join(format!("imprint-cfg-{}", std::process::id()));
        let p = config_path(dir.clone());
        assert_eq!(Config::load(&p).mode, None);
        assert!(!Config::load(&p).test_mode);
        let c = Config { mode: Some(Mode::Server), server_url: Some("https://x".into()), test_mode: true, autostart_offered: true };
        c.save(&p).unwrap();
        assert_eq!(Config::load(&p).mode, Some(Mode::Server));
        std::fs::write(&p, "{not json").unwrap();
        assert_eq!(Config::load(&p).mode, None);
        let _ = std::fs::remove_dir_all(dir);
    }
}

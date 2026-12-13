//! "Run it here": the inbox on this computer. The bundled runtime (scripts/runtime.ts) holds Node, the
//! Matrix server, the two bridges and the inbox (boot.mjs, server.js, web/). We start boot with the
//! paths and four free ports, and it starts and watches the rest, exactly as in the server image.
//! Only this app knows the launch token, which the inbox turns into its window's cookie: no login,
//! and nothing else on the computer can use the inbox. When the app goes away, boot's stdin closes
//! and it stops everything, backend first.
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

/** Imprint's Slack app (public client id: PKCE, no secret), used by the desktop app's own inbox. */
const SLACK_CLIENT_ID: &str = "11350477838870.12849981227107";
const RELAY_URL: &str = "https://relay.imprintsystems.ai";

pub struct Local {
    child: Child,
    stdin: Option<ChildStdin>,
    /// Windows has no process groups: boot and everything it starts share a job, killed as one.
    #[cfg(windows)]
    job: Option<job::Job>,
    pub port: u16,
    token: String,
    pub started_at: Instant,
}

/// What the inbox said on /health.
pub enum Health {
    Up { chats: u64 },
    Starting,
    Down(String),
}

fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}

fn new_token() -> String {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).expect("the system's random source");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The log of everything the background programs print, started afresh when it grows past 20 MB.
fn log_file(data: &Path) -> std::io::Result<File> {
    let dir = data.join("logs");
    fs::create_dir_all(&dir)?;
    let path = dir.join("runtime.log");
    if fs::metadata(&path).map(|m| m.len() > 20 * 1024 * 1024).unwrap_or(false) {
        let _ = fs::rename(&path, dir.join("runtime.old.log"));
    }
    OpenOptions::new().create(true).append(true).open(path)
}

impl Local {
    /// Start boot. `runtime`: the bundled runtime folder; `data`: where the inbox keeps everything.
    pub fn start(runtime: &Path, data: &Path, test_mode: bool) -> Result<Local, String> {
        let bin = runtime.join("bin");
        let app = runtime.join("app");
        let exe = |name: &str| bin.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        let node = exe("node");
        if !node.exists() || !app.join("boot.mjs").exists() {
            return Err(format!("The app's runtime is missing ({}): reinstall Ainbox", runtime.display()));
        }
        #[cfg(unix)]
        for name in ["node", "tuwunel", "mautrix-whatsapp", "mautrix-linkedin"] {
            use std::os::unix::fs::PermissionsExt;
            // Some package formats drop the executable bit; a read-only bundle simply refuses (and keeps it).
            let _ = fs::set_permissions(bin.join(name), fs::Permissions::from_mode(0o755));
        }
        fs::create_dir_all(data).map_err(|e| format!("Can't create {}: {e}", data.display()))?;
        let ports: Vec<u16> = (0..4).map(|_| free_port()).collect::<Result<_, _>>().map_err(|e| format!("No free port: {e}"))?;
        let token = new_token();
        let mut log = log_file(data).map_err(|e| format!("Can't write the log: {e}"))?;
        let _ = writeln!(log, "---- {} starting (ports {:?})", now_text(), ports);
        let mut cmd = Command::new(&node);
        // Its own process group: if boot itself dies, the programs it started are stopped with the group.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        // No console window for boot, nor for the programs it starts (they share its hidden console).
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .arg(app.join("boot.mjs"))
            .current_dir(data)
            .env("AINBOX_DATA", data)
            .env("PORT", ports[0].to_string())
            .env("AINBOX_MATRIX_PORT", ports[1].to_string())
            .env("AINBOX_WHATSAPP_PORT", ports[2].to_string())
            .env("AINBOX_LINKEDIN_PORT", ports[3].to_string())
            .env("AINBOX_NODE_BIN", &node)
            .env("AINBOX_TUWUNEL_BIN", exe("tuwunel"))
            .env("AINBOX_WHATSAPP_BIN", exe("mautrix-whatsapp"))
            .env("AINBOX_LINKEDIN_BIN", exe("mautrix-linkedin"))
            .env("AINBOX_BACKEND_ENTRY", app.join("server.js"))
            .env("AINBOX_WEB_DIST", app.join("web"))
            .env("AINBOX_APP_TOKEN", &token)
            .env("AINBOX_PARENT_WATCH", "stdin")
            // What the phone lists under WhatsApp's linked devices.
            .env("AINBOX_DEVICE_NAME", "Ainbox")
            .env("HOST", "127.0.0.1")
            .env("NODE_ENV", "production")
            .env("DRY_RUN", if test_mode { "true" } else { "false" })
            // Slack: Imprint's own app, back through Imprint's relay to this computer (backend integrations/slack.ts).
            .env("SLACK_CLIENT_ID", std::env::var("SLACK_CLIENT_ID").unwrap_or_else(|_| SLACK_CLIENT_ID.into()))
            .env("SLACK_REDIRECT_URI", format!("{}/slack/callback", std::env::var("AINBOX_RELAY_URL").unwrap_or_else(|_| RELAY_URL.into()).trim_end_matches('/')))
            .stdin(Stdio::piped())
            .stdout(log.try_clone().map_err(|e| e.to_string())?)
            .stderr(log)
            .spawn()
            .map_err(|e| format!("Couldn't start the inbox: {e}"))?;
        let stdin = child.stdin.take();
        // Before boot starts anything (it first prepares its folders), so its programs join the job too.
        #[cfg(windows)]
        let job = job::Job::for_process(&child);
        // For debugging and the tests: where it runs (never the token).
        let _ = fs::write(data.join("runtime.json"), format!("{{\"port\":{},\"pid\":{},\"appPid\":{}}}\n", ports[0], child.id(), std::process::id()));
        Ok(Local {
            child,
            stdin,
            #[cfg(windows)]
            job,
            port: ports[0],
            token,
            started_at: Instant::now(),
        })
    }

    /// Everything boot started, boot included: SIGTERM (`gentle`) or SIGKILL to the group on Unix;
    /// on Windows the whole job is terminated (there is no gentle signal to send).
    fn kill_all(&self, gentle: bool) {
        #[cfg(unix)]
        kill_group(self.child.id(), gentle);
        #[cfg(windows)]
        if !gentle {
            if let Some(j) = &self.job {
                j.kill();
            }
        }
        #[cfg(not(any(unix, windows)))]
        let _ = gentle;
    }

    /// The address the window opens: the launch token becomes its cookie, then the inbox.
    pub fn open_url(&self) -> String {
        format!("http://127.0.0.1:{}/auth/app?token={}", self.port, self.token)
    }

    /// Still running? (boot restarts its own programs; this is boot itself.)
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// boot died: what it started is orphaned and still holds the databases. Stop the whole group.
    pub fn clean_up_after_crash(mut self) {
        self.kill_all(true);
        let _ = self.child.wait();
        // Programs that ignore SIGTERM get SIGKILL after a few seconds.
        #[cfg(unix)]
        std::thread::sleep(Duration::from_secs(3));
        self.kill_all(false);
    }

    pub fn health(&self) -> Health {
        match ureq::get(&format!("http://127.0.0.1:{}/health", self.port)).timeout(Duration::from_secs(3)).call() {
            Ok(r) => {
                let v: serde_json::Value = r.into_json().unwrap_or_default();
                Health::Up { chats: v["matrix"]["chats"].as_u64().unwrap_or(0) }
            }
            Err(ureq::Error::Status(503, _)) => Health::Down("WhatsApp and LinkedIn aren't syncing".into()),
            Err(ureq::Error::Status(code, _)) => Health::Down(format!("The inbox answered {code}")),
            Err(_) => Health::Starting,
        }
    }

    /// Close boot's stdin (it stops everything in order), wait up to 20 s, then kill it.
    pub fn stop(mut self) {
        drop(self.stdin.take());
        let end = Instant::now() + Duration::from_secs(20);
        while Instant::now() < end {
            if !matches!(self.child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        self.kill_all(false);
        let _ = self.child.wait();
    }
}

#[cfg(unix)]
fn kill_group(pgid: u32, gentle: bool) {
    // SAFETY: killpg only sends a signal; a group that is already gone answers ESRCH.
    unsafe {
        libc::killpg(pgid as libc::pid_t, if gentle { libc::SIGTERM } else { libc::SIGKILL });
    }
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// A job holding boot and, through inheritance, every program it starts. Closing the last handle
    /// (this app quitting or crashing) kills them all: nothing is left holding the databases.
    pub struct Job(HANDLE);
    // SAFETY: a job handle is a kernel object handle, usable from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn for_process(child: &std::process::Child) -> Option<Job> {
            // SAFETY: plain Win32 calls on a handle we own and a zeroed, correctly sized struct.
            unsafe {
                let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if h.is_null() {
                    return None;
                }
                let job = Job(h);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
                if SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const _, size) == 0 {
                    return None;
                }
                if AssignProcessToJobObject(h, child.as_raw_handle() as HANDLE) == 0 {
                    return None;
                }
                Some(job)
            }
        }

        pub fn kill(&self) {
            // SAFETY: our own job handle; a job with nothing left in it is fine.
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: closed once, here.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

pub fn runtime_dir(resources: PathBuf) -> PathBuf {
    if let Ok(p) = std::env::var("IMPRINT_DESKTOP_RUNTIME") {
        return PathBuf::from(p);
    }
    resources.join("runtime")
}

fn now_text() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("unix {secs}")
}

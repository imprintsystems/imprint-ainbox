// The environment the owner's own programs (Claude Code, Codex) run with: what their terminal gives them.
// Two differences from ours:
// - an app opened from the desktop menu doesn't get what the terminal's startup files add to PATH (nvm,
//   volta, asdf, Homebrew's shellenv...): the owner's shell is asked once for its PATH, like editors do;
// - inside the AppImage, our environment points into the AppImage (its libraries, Python, GTK): those
//   go, as do our own settings (AINBOX_*: the app's launch token, the inbox's addresses).
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter } from "node:path";

/** The inbox's own settings: never handed to another program. */
const OURS = /^(AINBOX_|DATA_DIR$|INBOX_DIR$|LOCKS_DIR$|MATRIX_URL$|WHATSAPP_BRIDGE_URL$|LINKEDIN_BRIDGE_URL$|WEB_DIST$|PORT$|DRY_RUN$|NODE_ENV$|SLACK_)/;
/** Set by the AppImage's launcher for us. */
const APPIMAGE = new Set(["APPDIR", "APPIMAGE", "ARGV0", "OWD"]);

export function cleanEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const appdir = env.APPDIR;
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || OURS.test(k) || APPIMAGE.has(k)) continue;
    if (appdir && v.includes(appdir)) {
      // Lists (PATH, XDG_DATA_DIRS...) keep their entries outside the AppImage; a value inside it goes.
      const kept = v.split(delimiter).filter((p) => p && !p.startsWith(appdir));
      if (kept.length) out[k] = kept.join(delimiter);
      continue;
    }
    out[k] = v;
  }
  return out;
}

const MARK = "__AINBOX_PATH__";

/** The PATH of the owner's interactive login shell, or null (Windows, no shell, too slow, no answer). */
function askShell(env: NodeJS.ProcessEnv): Promise<string | null> {
  const shell = env.SHELL;
  if (process.platform === "win32" || !shell || !/\/(bash|zsh|fish|sh|dash|ksh|mksh)$/.test(shell)) return Promise.resolve(null);
  // fish keeps PATH as a list.
  const print = shell.endsWith("/fish") ? `printf '${MARK}%s${MARK}' (string join : $PATH)` : `printf '${MARK}%s${MARK}' "$PATH"`;
  return new Promise((resolve) => {
    execFile(shell, ["-ilc", print], { env, cwd: homedir(), timeout: 8000, maxBuffer: 1 << 20 }, (_err, stdout) => {
      const m = String(stdout ?? "").match(new RegExp(`${MARK}([^\\n]*?)${MARK}`));
      resolve(m?.[1] || null);
    });
  });
}

let cached: Promise<NodeJS.ProcessEnv> | null = null;

/** Our environment, cleaned, with the shell's PATH first. Asked once, then kept. */
export function userEnv(): Promise<NodeJS.ProcessEnv> {
  cached ??= (async () => {
    const env = cleanEnv();
    const fromShell = await askShell(env);
    const parts = [...(fromShell?.split(delimiter) ?? []), ...(env.PATH?.split(delimiter) ?? [])].filter(Boolean);
    if (parts.length) env.PATH = [...new Set(parts)].join(delimiter);
    return env;
  })();
  return cached;
}

/** Tests: ask again. */
export const resetUserEnv = () => {
  cached = null;
};

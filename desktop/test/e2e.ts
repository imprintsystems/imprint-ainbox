// The real desktop app, on Linux under a virtual display (xvfb-run), on macOS as it is:
//   run it here: the first launch starts everything in the background, the window opens the inbox
//   (with its launch token, no login), nothing else gets in, a crashed background is started again,
//   the app going away stops everything, and the next launch goes straight to the inbox.
//   my server: the window shows the server (the Docker image, AINBOX_IMAGE, default imprint-ainbox:e2e).
// Needs: `pnpm runtime`, `cargo build` in src-tauri, xvfb-run (Linux), Docker for the server part.
// AINBOX_DESKTOP_BIN tests a built app instead (on macOS AInbox.app/Contents/MacOS/ainbox, with its own runtime).
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";

const here = join(import.meta.dirname, "..");
const bin = process.env.AINBOX_DESKTOP_BIN ?? join(here, "src-tauri", "target", process.env.AINBOX_DESKTOP_PROFILE ?? "debug", "ainbox");
// A built app carries its runtime; the development binary uses scripts/runtime.ts's.
const runtime = process.env.AINBOX_DESKTOP_BIN ? undefined : join(here, "src-tauri", "runtime");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(what: string, ok: boolean, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures++;
}
async function until<T>(what: string, get: () => T | undefined | false | Promise<T | undefined | false>, ms = 90_000): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await get();
    if (v) return v;
    await sleep(500);
  }
  console.log(`     (gave up waiting for ${what})`);
  return undefined;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function launch(dirs: { config: string; data: string }, env: Record<string, string> = {}): ChildProcess {
  const [cmd, args] = platform() === "linux" ? ["xvfb-run", ["-a", bin]] : [bin, []];
  return spawn(cmd, args, {
    env: { ...process.env, AINBOX_DESKTOP_CONFIG_DIR: dirs.config, AINBOX_DESKTOP_DATA_DIR: dirs.data, ...(runtime ? { AINBOX_DESKTOP_RUNTIME: runtime } : {}), AINBOX_DESKTOP_NO_AUTOSTART: "1", ...env },
    stdio: "ignore",
    detached: true,
  });
}
/** The app (and xvfb-run): SIGTERM to the whole group, as when the session ends. */
const stopApp = (p: ChildProcess) => {
  try {
    process.kill(-p.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
};

const runtimeInfo = (data: string) => (existsSync(join(data, "runtime.json")) ? (JSON.parse(readFileSync(join(data, "runtime.json"), "utf8")) as { port: number; pid: number; appPid: number }) : undefined);
/** The status of a GET; node:http, because fetch won't send a made-up Host header. 0: nothing answers. */
function get(port: number, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, path, headers, timeout: 5000 }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", () => resolve(0));
    req.on("timeout", () => (req.destroy(), resolve(0)));
    req.end();
  });
}
/** The window, with its cookie, read the inbox's state (the backend logs each request). */
const windowReadTheInbox = (data: string, since: number) => {
  const log = existsSync(join(data, "logs", "runtime.log")) ? readFileSync(join(data, "logs", "runtime.log"), "utf8").slice(since) : "";
  return /"url":"\/api\/state"[^\n]*\n[^\n]*"statusCode":200/.test(log);
};
const logSize = (data: string) => (existsSync(join(data, "logs", "runtime.log")) ? readFileSync(join(data, "logs", "runtime.log"), "utf8").length : 0);

async function runItHere() {
  const root = mkdtempSync(join(tmpdir(), "imprint-desktop-e2e-"));
  const dirs = { config: join(root, "config"), data: join(root, "data") };
  let app: ChildProcess | undefined;
  try {
    app = launch(dirs, { AINBOX_DESKTOP_CHOICE: "local" });
    const info = await until("the inbox to start", async () => {
      const i = runtimeInfo(dirs.data);
      return i && (await get(i.port, "/health")) === 200 ? i : undefined;
    });
    check("run it here: everything starts in the background", !!info, info ? `port ${info.port}` : "");
    if (!info) return;
    check("the window opens the inbox with its launch token (no login)", !!(await until("the window to read /api/state", () => windowReadTheInbox(dirs.data, 0), 60_000)));
    check("without the window's cookie the inbox refuses", (await get(info.port, "/api/state")) === 401);
    check("addressed to another name it refuses (DNS rebinding)", (await get(info.port, "/api/state", { host: `evil.example:${info.port}` })) === 403);
    check("the choice is saved", JSON.parse(readFileSync(join(dirs.config, "config.json"), "utf8")).mode === "local");

    // The background crashing: the app starts it again.
    process.kill(info.pid, "SIGKILL");
    const again = await until("a new background", async () => {
      const i = runtimeInfo(dirs.data);
      return i && i.pid !== info.pid && (await get(i.port, "/health")) === 200 ? i : undefined;
    });
    check("a crashed background is started again", !!again);

    // The app going away (session ending, crash): everything stops with it.
    const before = runtimeInfo(dirs.data)!;
    stopApp(app);
    check("the app going away stops everything in order", !!(await until("the background to stop", () => !alive(before.pid), 30_000)));
    check("nothing left listening", (await get(before.port, "/health")) === 0);

    // Second launch: no question, straight to the inbox.
    const mark = logSize(dirs.data);
    app = launch(dirs);
    const second = await until("the second start", async () => {
      const i = runtimeInfo(dirs.data);
      return i && i.pid !== before.pid && (await get(i.port, "/health")) === 200 ? i : undefined;
    });
    check("next launch: straight to the inbox", !!second && !!(await until("the window again", () => windowReadTheInbox(dirs.data, mark), 60_000)));
    stopApp(app);
    if (second) await until("the second stop", () => !alive(second.pid), 30_000);
  } finally {
    // Whatever happened above, the app and its background stop before the folder goes.
    if (app) stopApp(app);
    const i = runtimeInfo(dirs.data);
    if (i) await until("the background to stop", () => !alive(i.pid), 30_000);
    rmSync(root, { recursive: true, force: true });
  }
}

async function myServer() {
  const image = process.env.AINBOX_IMAGE ?? "imprint-ainbox:e2e";
  try {
    execFileSync("docker", ["image", "inspect", image], { stdio: "ignore" });
  } catch {
    console.log(`skip my server: no image ${image} (pnpm e2e at the root builds it)`);
    return;
  }
  const name = `imprint-desktop-e2e-${process.pid}`;
  const port = 18_700 + (process.pid % 200);
  const root = mkdtempSync(join(tmpdir(), "imprint-desktop-srv-"));
  execFileSync("docker", ["run", "-d", "--name", name, "-p", `127.0.0.1:${port}:8080`, image], { stdio: "ignore" });
  try {
    await until("the server", async () => (await get(port, "/health")) === 200);
    const app = launch({ config: join(root, "config"), data: join(root, "data") }, { AINBOX_DESKTOP_CHOICE: `server=http://127.0.0.1:${port}` });
    try {
      const seen = await until("the window to load the server's app", () => execFileSync("docker", ["logs", name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).includes('"url":"/me"'), 60_000);
      check("my server: the window shows the server's inbox (its sign-in)", !!seen);
    } finally {
      stopApp(app);
    }
  } finally {
    execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    rmSync(root, { recursive: true, force: true });
  }
}

if (!existsSync(bin)) throw new Error(`No app at ${bin}: cargo build in src-tauri first`);
if (runtime && !existsSync(join(runtime, "app", "boot.mjs"))) throw new Error("No runtime: pnpm runtime first");
await runItHere();
await myServer();
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);

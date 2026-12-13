// A real update, Linux AppImage, under a virtual display (Xvfb):
//   the old version runs the inbox in the background, finds the new version (signed, served here like
//   GitHub Releases serves it), installs it over its own file, restarts into it, and the new version
//   runs the inbox again on the same data. Then the new version updates once more (to the old file,
//   signed here as version 999.0.0, so TAURI_SIGNING_PRIVATE_KEY is needed for that part): its own
//   updater works, so the next release can reach it.
//   node desktop/test/update.ts <old.AppImage> <new.AppImage> <new version>
// The app accepts only https: the test serves https with a throwaway authority, trusted by the test's app
// alone (SSL_CERT_FILE). Each AppImage's signature is next to it (<file>.sig) (tauri build with TAURI_SIGNING_PRIVATE_KEY). Needs
// Xvfb, openssl and FUSE 2 (libfuse2). The release job runs it against the previous release before publishing.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [oldApp, newApp, version] = process.argv.slice(2);
if (!oldApp || !newApp || !version) throw new Error("usage: update.ts <old.AppImage> <new.AppImage> <new version>");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(what: string, ok: boolean, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures++;
}
async function until<T>(what: string, get: () => T | undefined | false | Promise<T | undefined | false>, ms: number): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await get();
    if (v) return v;
    await sleep(1000);
  }
  console.log(`     (gave up waiting for ${what})`);
  return undefined;
}
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
function health(port: number): Promise<number> {
  return new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, path: "/health", timeout: 3000 }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", () => resolve(0));
    req.on("timeout", () => (req.destroy(), resolve(0)));
    req.end();
  });
}

const work = mkdtempSync(join(tmpdir(), "ainbox-update-"));
const app = join(work, "AInbox.AppImage");
const dirs = { config: join(work, "config"), data: join(work, "data") };
copyFileSync(oldApp, app);
const newSha = sha(newApp);
check("the old and new AppImages differ", sha(app) !== newSha);

// A throwaway authority and a certificate for 127.0.0.1 signed by it.
const tls = join(work, "tls");
const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: tls, stdio: "ignore" });
execFileSync("mkdir", ["-p", tls]);
ssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "1", "-subj", "/CN=AInbox update test CA");
ssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", "/CN=127.0.0.1");
writeFileSync(join(tls, "ext.cnf"), "basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n");
ssl("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "leaf.pem", "-days", "1", "-extfile", "ext.cnf");

const oldSha = sha(oldApp);
// What the server offers: first the new version, then (second step) the old file as a higher version.
let offer = { file: newApp, version };

// GitHub Releases, as the app sees it: latest.json and the AppImage it names.
const server = createServer({ key: readFileSync(join(tls, "leaf.key")), cert: readFileSync(join(tls, "leaf.pem")) }, (req, res) => {
  if (req.url === "/latest.json") {
    const entry = { signature: readFileSync(`${offer.file}.sig`, "utf8").trim(), url: `https://127.0.0.1:${(server.address() as AddressInfo).port}/AInbox_${offer.version}_amd64.AppImage` };
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ version: offer.version, notes: "update test", pub_date: new Date().toISOString(), platforms: { "linux-x86_64-appimage": entry, "linux-x86_64": entry } }));
  }
  if (req.url?.endsWith(".AppImage")) {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": statSync(offer.file).size });
    return createReadStream(offer.file).pipe(res);
  }
  res.writeHead(404).end();
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const updateUrl = `https://127.0.0.1:${(server.address() as AddressInfo).port}/latest.json`;

// Both spellings of the test settings: releases before the rename read IMPRINT_DESKTOP_*.
const env: Record<string, string> = {};
for (const p of ["AINBOX", "IMPRINT"])
  Object.assign(env, {
    [`${p}_DESKTOP_CONFIG_DIR`]: dirs.config,
    [`${p}_DESKTOP_DATA_DIR`]: dirs.data,
    [`${p}_DESKTOP_CHOICE`]: "local",
    [`${p}_DESKTOP_NO_AUTOSTART`]: "1",
    [`${p}_DESKTOP_UPDATE_URL`]: updateUrl,
    // Time for the inbox to start (and write its data) before the first check.
    [`${p}_DESKTOP_UPDATE_DELAY`]: "45",
  });
// A virtual display for the whole test (not xvfb-run: it closes the display when the app it started
// exits, and the update restart is exactly that).
let display = 0;
for (let n = 90; n < 140 && !display; n++) if (!existsSync(`/tmp/.X${n}-lock`)) display = n;
const xvfb = spawn("Xvfb", [`:${display}`, "-screen", "0", "1280x800x24", "-nolisten", "tcp"], { stdio: "ignore", detached: true });
await sleep(1500);
// --hidden: no window, as when started at login, so an installed update restarts at once.
const proc: ChildProcess = spawn(app, ["--hidden"], { env: { ...process.env, ...env, DISPLAY: `:${display}`, SSL_CERT_FILE: join(tls, "ca.pem") }, stdio: ["ignore", "inherit", "inherit"], detached: true });

const runtime = () => {
  const f = join(dirs.data, "runtime.json");
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { port: number; pid: number; appPid: number }) : undefined;
};
/** The inbox's own files (SQLite and the rest), with their sizes. */
const files = (dir: string, out: Record<string, number> = {}, base = dir): Record<string, number> => {
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files(p, out, base);
    else if (/\.(db|sqlite|sqlite3)$/.test(e.name)) out[p.slice(base.length + 1)] = statSync(p).size;
  }
  return out;
};

try {
  const before = await until("the old version's inbox", async () => {
    const r = runtime();
    return r && (await health(r.port)) === 200 ? r : undefined;
  }, 180_000);
  check("the old version runs the inbox", !!before, before ? `port ${before.port}` : "");
  const dataBefore = files(dirs.data);
  check("the inbox wrote its data", Object.keys(dataBefore).length > 0, Object.keys(dataBefore).join(", "));

  const replaced = await until("the new version installed", () => sha(app) === newSha, 240_000);
  check("the update replaced the AppImage with the new one", !!replaced);

  const after = await until("the new version's inbox", async () => {
    const r = runtime();
    return r && before && r.appPid !== before.appPid && alive(r.appPid) && (await health(r.port)) === 200 ? r : undefined;
  }, 240_000);
  check("the app restarted by itself and runs the inbox again", !!after, after ? `app ${before?.appPid} → ${after.appPid}, port ${after.port}` : "");
  check("the old app is gone", !!before && !alive(before.appPid));
  const dataAfter = files(dirs.data);
  const lost = Object.keys(dataBefore).filter((f) => !(f in dataAfter));
  check("the new version kept the data", lost.length === 0, lost.length ? `missing: ${lost.join(", ")}` : `${Object.keys(dataAfter).length} files`);

  // The new version's own updater: offer it one more update (first check 45 s after its start).
  // Signatures name their version, so the old file is signed again here, for 999.0.0, with the key.
  if (!after) console.log("skip the new version's own update: the first one didn't happen");
  else if (!process.env.TAURI_SIGNING_PRIVATE_KEY) console.log("skip the new version's own update: TAURI_SIGNING_PRIVATE_KEY isn't set");
  else {
    const next = join(work, "next.AppImage");
    copyFileSync(oldApp, next);
    execFileSync("pnpm", ["exec", "tauri", "signer", "sign", "--app-version", "999.0.0", next], { cwd: join(import.meta.dirname, ".."), stdio: "ignore" });
    offer = { file: next, version: "999.0.0" };
    const again = await until("the new version updating again", () => sha(app) === oldSha, 240_000);
    check("the new version can update too (the next release reaches it)", !!again);
    const third = await until("the restart after that", async () => {
      const r = runtime();
      return r && after && r.appPid !== after.appPid && alive(r.appPid) && (await health(r.port)) === 200 ? r : undefined;
    }, 240_000);
    check("and restarts into it", !!third);
  }
} finally {
  try {
    process.kill(-proc.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  // The restarted app isn't in that group any more.
  const r = runtime();
  if (r && alive(r.appPid)) process.kill(r.appPid, "SIGTERM");
  await sleep(3000);
  xvfb.kill();
  server.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed` : "\nthe update works");
process.exit(failures ? 1 : 0);

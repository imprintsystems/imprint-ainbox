// The real image on a fresh data folder: first start, sign-in with admin/admin, the forced change,
// the API, an access key used on /mcp, the WhatsApp QR code from the real bridge, a restart that keeps
// everything, and a clean stop. Needs Docker. `pnpm e2e` at the root (builds the image first unless
// AINBOX_IMAGE names one).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const image = process.env.AINBOX_IMAGE ?? "imprint-ainbox:e2e";
const port = Number(process.env.AINBOX_E2E_PORT ?? 18181);
const name = `ainbox-e2e-${process.pid}`;
const base = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), "ainbox-e2e-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let failures = 0;
function check(what: string, ok: boolean, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures++;
}

async function waitHealthy(timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await fetch(`${base}/health`).then((r) => r.ok).catch(() => false);
    if (ok) return true;
    await sleep(1000);
  }
  return false;
}

let cookie = "";
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
}

async function main() {
  if (!process.env.AINBOX_IMAGE) {
    console.log(`building ${image}…`);
    execFileSync("docker", ["build", "-q", "-t", image, join(import.meta.dirname, "..", "..")], { stdio: "inherit" });
  }
  docker("run", "-d", "--name", name, "-v", `${data}:/data`, "-p", `127.0.0.1:${port}:8080`, image);

  const started = Date.now();
  check("first start is healthy", await waitHealthy(), `${((Date.now() - started) / 1000).toFixed(1)} s`);
  const logs = docker("logs", name);
  check("both bridges started", (logs.match(/Bridge started/g) ?? []).length === 2);

  check("the API is closed without signing in", (await call("GET", "/api/state")).status === 401);
  check("the web app is served", (await call("GET", "/")).text.includes("<title>"));
  check("a wrong password is refused", (await call("POST", "/auth/login", { login: "admin", password: "nope" })).status === 401);
  const first = await call("POST", "/auth/login", { login: "admin", password: "admin" });
  check("admin/admin signs in, change required", first.status === 200 && first.json.mustChange === true);
  check("nothing else while admin/admin", (await call("GET", "/api/state")).status === 403);
  const changed = await call("POST", "/auth/password", { current: "admin", login: "owner", password: "correct horse battery" });
  check("login and password changed", changed.status === 200 && changed.json.login === "owner", changed.text.slice(0, 120));
  const state = await call("GET", "/api/state");
  check("the inbox answers, Matrix configured", state.status === 200 && (state.json.bridges as { configured?: boolean })?.configured === true);
  check("admin/admin no longer works", (await call("POST", "/auth/login", { login: "admin", password: "admin" }, { cookie: "" })).status === 401);

  const key = await call("POST", "/me/keys", { name: "e2e" });
  const k = String(key.json.key ?? "");
  const tools = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${k}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  const listed = (await tools.json().catch(() => ({}))) as { result?: { tools?: { name: string }[] } };
  check("an access key reads the inbox over /mcp", tools.ok && !!listed.result?.tools?.some((t) => t.name === "draft_reply"));

  const providers = await call("POST", "/api/settings/providers", { task: "drafts", choice: { kind: "openai", url: "http://192.0.2.1:11434", model: "qwen3:27b" } });
  check("a drafts provider is saved", providers.status === 200 && (providers.json.providers as { drafts?: { kind?: string } })?.drafts?.kind === "openai");

  await call("POST", "/api/connect/whatsapp/start", {});
  let qr = "";
  for (let i = 0; i < 30 && !qr; i++) {
    await sleep(1000);
    const s = await call("GET", "/api/connect/whatsapp/status");
    if (s.json.state === "qr") qr = String(s.json.qr ?? "");
  }
  check("the WhatsApp bridge shows a QR code", qr.startsWith("https://wa.me/") || qr.length > 20);
  await call("POST", "/api/connect/whatsapp/cancel", {});

  docker("restart", name);
  check("healthy again after a restart", await waitHealthy());
  check("still signed in after a restart", (await call("GET", "/api/state")).status === 200);
  const again = await call("GET", "/api/settings/providers");
  check("settings kept", (again.json.providers as { drafts?: { kind?: string } })?.drafts?.kind === "openai");
  check("no program restarted by itself", !docker("logs", name).includes("starting it again"));

  const t = Date.now();
  docker("stop", name);
  const code = docker("inspect", "-f", "{{.State.ExitCode}}", name).trim();
  check("stops cleanly", code === "0" && Date.now() - t < 15_000, `exit ${code} in ${Date.now() - t} ms`);
}

main()
  .catch((e: Error) => {
    console.error(e.message);
    failures++;
  })
  .finally(() => {
    try {
      if (failures) console.log(docker("logs", "--tail", "40", name));
    } catch {
      /* no container */
    }
    try {
      docker("rm", "-f", name);
    } catch {
      /* already gone */
    }
    // The container wrote as uid 1000; the folder is ours when we are that user.
    rmSync(data, { recursive: true, force: true });
    console.log(failures ? `\n${failures} failed` : "\nall passed");
    process.exit(failures ? 1 : 0);
  });

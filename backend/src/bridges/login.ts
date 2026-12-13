// Connect WhatsApp (QR code) and LinkedIn (cookies from a pasted cURL) through the bridges' login API
// (mautrix bridgev2 provisioning v3), so the QR code shows in our own UI. Checked against the bridges
// on 2026-12-09: start returns display_and_wait/qr or cookies with a field list; waiting returns the
// next QR (~60 s) or a "complete" step.
import { assertBridgeRequest } from "@/db/guards";
import { saveStoreNow } from "@/db/persist";
import { goLive, log } from "@/db/store";
import type { Store } from "@/engine/types";
import { inboxConfig, type BridgeName } from "@/config";
import { tryLock, unlock, STALE_MS } from "./lock";

export interface Step {
  login_id?: string;
  type: "display_and_wait" | "cookies" | "user_input" | "complete";
  step_id: string;
  instructions?: string;
  display_and_wait?: { type: "qr" | "emoji" | "code" | "nothing"; data?: string };
  cookies?: { url: string; fields: { id: string; required: boolean; sources: { type: string; name: string }[]; pattern?: string }[] };
  complete?: { user_login_id?: string };
}

interface Whoami {
  logins: { id: string; name: string; state?: { state_event?: string; error?: string } }[];
}

export type LoginView =
  | { state: "idle" }
  | { state: "queued"; reason: string }
  | { state: "starting" }
  | { state: "qr"; qr: string; instructions?: string }
  | { state: "cookies"; instructions?: string }
  | { state: "connected"; name: string }
  | { state: "failed"; error: string };

const sessions: Partial<Record<BridgeName, { view: LoginView; step?: Step; loginId?: string; cancel?: boolean; connectedAt?: number }>> = {};

export async function prov<T>(store: Store, bridge: BridgeName, method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  assertBridgeRequest(store, method, path);
  const cfg = inboxConfig();
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${cfg.bridges[bridge].url}${path}${sep}user_id=${encodeURIComponent(cfg.ownerUserId)}`, {
    method,
    headers: { Authorization: `Bearer ${cfg.bridges[bridge].secret}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) throw new Error(String(json.error ?? `${bridge} ${path.split("?")[0]}: ${res.status}`));
  return json as T;
}

// ---- who is connected --------------------------------------------------------------------------

const whoCache: { at: number; logins: Partial<Record<BridgeName, Whoami["logins"]>> } = { at: 0, logins: {} };

export async function connectedLogins(store: Store, maxAgeMs = 60_000) {
  if (Date.now() - whoCache.at < maxAgeMs) return whoCache.logins;
  const logins: typeof whoCache.logins = {};
  for (const b of ["whatsapp", "linkedin"] as const) {
    try {
      logins[b] = (await prov<Whoami>(store, b, "GET", "/_matrix/provision/v3/whoami")).logins;
    } catch {
      logins[b] = whoCache.logins[b];
    }
  }
  whoCache.at = Date.now();
  whoCache.logins = logins;
  return logins;
}

/** Our own remote id per network, so own messages are recognised (see matrix/rooms.ts). */
export async function ownRemoteIds(store: Store): Promise<Partial<Record<BridgeName, string>>> {
  const logins = await connectedLogins(store);
  return { whatsapp: logins.whatsapp?.[0]?.id, linkedin: logins.linkedin?.[0]?.id };
}

export function loginView(bridge: BridgeName): LoginView {
  const known = whoCache.logins[bridge]?.[0];
  const s = sessions[bridge];
  if (s && s.view.state !== "connected") return s.view;
  return known ? { state: "connected", name: known.name } : (s?.view ?? { state: "idle" });
}

/** Chats still arriving after a login made in this run: no new chat for 3 minutes ends it (as watchImport). */
export function importing(bridge: BridgeName, lastNewRoomAt: number): boolean {
  const at = sessions[bridge]?.connectedAt;
  return !!at && loginView(bridge).state === "connected" && Date.now() - Math.max(lastNewRoomAt, at) < 3 * 60_000 && Date.now() - at < STALE_MS;
}

// ---- WhatsApp ---------------------------------------------------------------------------------

const QR_TIMEOUT_MS = 5 * 60_000;

export function startWhatsApp(store: Store): LoginView {
  const cur = sessions.whatsapp;
  if (cur && ["queued", "starting", "qr"].includes(cur.view.state)) return cur.view;
  const s = (sessions.whatsapp = { view: { state: "starting" } as LoginView });
  void runWhatsApp(store, s).catch((e: Error) => {
    s.view = { state: "failed", error: e.message };
    unlock(inboxConfig().locksDir, inboxConfig().inboxId);
  });
  return s.view;
}

async function runWhatsApp(store: Store, s: NonNullable<(typeof sessions)["whatsapp"]>) {
  const { locksDir, inboxId } = inboxConfig();
  for (;;) {
    const lock = tryLock(locksDir, inboxId);
    if (lock.held) break;
    s.view = { state: "queued", reason: "Another WhatsApp account is being set up on this server. Yours starts in a few minutes." };
    if (s.cancel) return;
    await new Promise((r) => setTimeout(r, 15_000));
  }
  s.view = { state: "starting" };
  let step = await prov<Step>(store, "whatsapp", "POST", "/_matrix/provision/v3/login/start/qr", {});
  s.loginId = step.login_id;
  const end = Date.now() + QR_TIMEOUT_MS;
  while (step.type === "display_and_wait") {
    if (s.cancel || Date.now() > end) {
      unlock(locksDir, inboxId);
      s.view = { state: "failed", error: "The QR code expired. Press Connect WhatsApp again." };
      return;
    }
    s.view = { state: "qr", qr: step.display_and_wait?.data ?? "", instructions: step.instructions };
    step = await prov<Step>(store, "whatsapp", "POST", `/_matrix/provision/v3/login/step/${s.loginId}/${step.step_id}/display_and_wait`, {}, 120_000);
  }
  if (step.type !== "complete") throw new Error(`Unexpected WhatsApp login step ${step.type}`);
  whoCache.at = 0;
  const name = (await connectedLogins(store, 0)).whatsapp?.[0]?.name ?? "WhatsApp";
  s.view = { state: "connected", name };
  s.connectedAt = Date.now();
  // Live at once, like Gmail and Slack: the inbox opens while the chats are still importing.
  const live = goLive();
  saveStoreNow(live);
  log(live, "ingest", `Connected WhatsApp (${name}); importing chats`);
  watchImport(s.connectedAt);
}

/** Release the import lock once no new chat rooms appeared for 3 minutes (or after 45). */
function watchImport(since: number) {
  const { locksDir, inboxId } = inboxConfig();
  if (!locksDir) return;
  const t = setInterval(async () => {
    const { matrixStatus } = await import("@/matrix/client");
    const quiet = Date.now() - Math.max(matrixStatus().lastNewRoomAt, since) > 3 * 60_000;
    if (quiet || Date.now() - since > STALE_MS) {
      clearInterval(t);
      unlock(locksDir, inboxId);
    }
  }, 30_000);
  t.unref();
}

export function cancelLogin(bridge: BridgeName) {
  const s = sessions[bridge];
  if (!s) return;
  s.cancel = true;
  if (s.view.state !== "connected") s.view = { state: "idle" };
  // Free the machine-wide import slot at once; an import that already started keeps it (watchImport).
  if (bridge === "whatsapp" && !s.connectedAt) unlock(inboxConfig().locksDir, inboxConfig().inboxId);
}

// ---- LinkedIn ---------------------------------------------------------------------------------

/** Headers and cookies of a "Copy as cURL" command, names lower-cased. */
export function parseCurl(curl: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /(?:-H|--header|-b|--cookie)\s+(?:'((?:[^'\\]|\\.|'\\'')*)'|"((?:[^"\\]|\\.)*)"|\$'((?:[^'\\]|\\.)*)')/g;
  for (let m = re.exec(curl); m; m = re.exec(curl)) {
    const flag = m[0].trimStart().split(/\s/)[0];
    const value = (m[1] ?? m[2] ?? m[3] ?? "").replace(/'\\''/g, "'");
    if (flag === "-b" || flag === "--cookie") out.cookie = out.cookie ? `${out.cookie}; ${value}` : value;
    else {
      const i = value.indexOf(":");
      if (i > 0) out[value.slice(0, i).trim().toLowerCase()] = value.slice(i + 1).trim();
    }
  }
  return out;
}

/** Fill the bridge's cookie step from pasted cURL headers; throws a readable error when something is missing. */
export function cookieFields(step: NonNullable<Step["cookies"]>, headers: Record<string, string>): Record<string, string> {
  const fields: Record<string, string> = {};
  const missing: string[] = [];
  for (const f of step.fields) {
    const src = f.sources.find((x) => x.type === "request_header" && headers[x.name.toLowerCase()] !== undefined);
    const value = src ? headers[src.name.toLowerCase()] : undefined;
    if (value !== undefined && (!f.pattern || new RegExp(f.pattern).test(value))) fields[f.id] = value;
    else if (f.required) missing.push(f.sources[0]?.name ?? f.id);
  }
  if (missing.length) throw new Error(`That copy is missing ${missing.join(", ")}. Copy a request to www.linkedin.com while signed in (Copy as cURL) and paste all of it.`);
  return fields;
}

export async function connectLinkedIn(store: Store, curl: string): Promise<LoginView> {
  const s: NonNullable<(typeof sessions)["linkedin"]> = (sessions.linkedin = { view: { state: "starting" } as LoginView });
  try {
    const step = await prov<Step>(store, "linkedin", "POST", "/_matrix/provision/v3/login/start/cookies", {});
    if (step.type !== "cookies" || !step.cookies) throw new Error(`Unexpected LinkedIn login step ${step.type}`);
    const fields = cookieFields(step.cookies, parseCurl(curl));
    const done = await prov<Step>(store, "linkedin", "POST", `/_matrix/provision/v3/login/step/${step.login_id}/${step.step_id}/cookies`, fields, 60_000);
    if (done.type !== "complete") throw new Error("LinkedIn did not accept that sign-in. Sign in again in the browser and copy a fresh request.");
    whoCache.at = 0;
    const name = (await connectedLogins(store, 0)).linkedin?.[0]?.name ?? "LinkedIn";
    s.view = { state: "connected", name };
    s.connectedAt = Date.now();
    const live = goLive();
    saveStoreNow(live);
    log(live, "ingest", `Connected LinkedIn (${name}); importing chats`);
  } catch (e) {
    s.view = { state: "failed", error: (e as Error).message };
  }
  return s.view;
}

// ---- disconnect -------------------------------------------------------------------------------

export async function disconnect(store: Store, bridge: BridgeName) {
  cancelLogin(bridge);
  const logins = (await connectedLogins(store, 0))[bridge] ?? [];
  for (const l of logins) await prov(store, bridge, "POST", `/_matrix/provision/v3/logout/${encodeURIComponent(l.id)}`, {});
  delete sessions[bridge];
  whoCache.at = 0;
  log(store, "ingest", `Disconnected ${bridge === "whatsapp" ? "WhatsApp" : "LinkedIn"}`);
}

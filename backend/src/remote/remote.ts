// Reaching the inbox from the owner's phone (desktop app, "run it here" only).
//   1. Link: the app gets a link from our relay service; the owner opens it, signs in with Google and
//      approves; we collect this computer's token (one computer per account).
//   2. Inbox password: we make the inbox key, lock it with the password (Argon2id) and send only the
//      locked key to the service. The key and the password key stay here, in backend.db.
//   3. Relay: one outgoing WebSocket. A phone's hello is checked against the inbox key; each session's
//      frames are its HTTP calls to this inbox (/api/... and /me only), answered like the app's window.
// Encryption: @ainbox/remote. The relay sees ciphertext only.
import { hostname } from "node:os";
import { fromB64, keyIdOf, laptopWelcome, newInboxKey, passwordKey, passwordProblem, toB64, wrapWith, DEFAULT_KDF, type Hello, type KdfParams, type Session, type TunnelRequest, type TunnelResponse } from "@ainbox/remote";
import { randomBytes } from "node:crypto";
import { kvGet, kvSet } from "@/db/persist";

export interface RemoteState {
  relayUrl: string;
  token?: string;
  email?: string;
  link?: { code: string; pollSecret: string; url: string; at: number };
  /** The inbox key, and the key from the password (to lock a new inbox key without asking again). */
  key?: string;
  pk?: string;
  salt?: string;
  kdf?: KdfParams;
  phones: { label: string; at: number }[];
  error?: string;
}

export type Inject = (method: string, path: string, headers: Record<string, string>, body?: string) => Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;

const KV = "remote";
const POLL_MS = 2000;
const LINK_MS = 15 * 60_000;
const defaultRelay = () => (process.env.AINBOX_RELAY_URL ?? "https://relay.imprintsystems.ai").replace(/\/+$/, "");

interface Live {
  state: RemoteState;
  ws: WebSocket | null;
  online: boolean;
  retry: number;
  timer?: ReturnType<typeof setTimeout>;
  sessions: Map<string, Session>;
  inject: Inject | null;
  stopped: boolean;
}
const g = globalThis as unknown as { __remote?: Live };
const R = (): Live => (g.__remote ??= { state: kvGet<RemoteState>(KV) ?? { relayUrl: defaultRelay(), phones: [] }, ws: null, online: false, retry: 0, sessions: new Map(), inject: null, stopped: false });

function save() {
  kvSet(KV, R().state);
}

/** Phone access exists only in the desktop app's own inbox (no login there; the phone gets in with the inbox key). */
export const remoteAvailable = () => !!process.env.AINBOX_APP_TOKEN;

export function remoteView() {
  const r = R();
  const s = r.state;
  return {
    available: remoteAvailable(),
    relayUrl: s.relayUrl,
    linked: !!s.token,
    email: s.email ?? null,
    linking: s.link && Date.now() - s.link.at < LINK_MS ? { url: s.link.url } : null,
    hasPassword: !!s.key,
    connected: r.online,
    phones: s.phones.slice(0, 10),
    error: s.error ?? null,
    website: s.relayUrl.replace("://relay.", "://inbox."),
  };
}

async function service<T>(method: string, path: string, body?: unknown): Promise<T> {
  const s = R().state;
  const res = await fetch(`${s.relayUrl}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(s.token ? { Authorization: `Bearer ${s.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  }).catch((e: Error) => {
    throw new Error(`Couldn't reach ${s.relayUrl} (${e.message})`);
  });
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(out.error ?? `${s.relayUrl} answered ${res.status}`), { status: res.status });
  return out;
}

// ---- 1. linking this computer to the account

export async function startLink(): Promise<{ url: string }> {
  const r = R();
  const out = await service<{ code: string; pollSecret: string; url: string }>("POST", "/api/link/start", { name: hostname() || "Computer" });
  r.state.link = { ...out, at: Date.now() };
  r.state.error = undefined;
  save();
  void pollLink();
  return { url: out.url };
}

async function pollLink() {
  const r = R();
  while (r.state.link && Date.now() - r.state.link.at < LINK_MS && !r.state.token) {
    await new Promise((res) => setTimeout(res, POLL_MS));
    const l = r.state.link;
    if (!l) return;
    try {
      const p = await service<{ state: string; token?: string; email?: string; why?: string }>("POST", "/api/link/poll", { code: l.code, pollSecret: l.pollSecret });
      if (p.state === "linked" && p.token) {
        r.state.token = p.token;
        r.state.email = p.email;
        r.state.link = undefined;
        save();
        if (r.state.key) await uploadKey().then(connect);
        return;
      }
      if (p.state === "refused") {
        r.state.link = undefined;
        r.state.error = "Your account already has another computer. Imprint isn't supported on multiple computers yet.";
        save();
        return;
      }
    } catch (e) {
      if ((e as { status?: number }).status === 404) {
        r.state.link = undefined;
        save();
        return;
      }
    }
  }
}

// ---- 2. the inbox password and key

async function uploadKey() {
  const s = R().state;
  if (!s.token || !s.key || !s.pk || !s.salt) return;
  const wrapped = wrapWith(fromB64(s.pk), fromB64(s.salt), s.kdf ?? DEFAULT_KDF, fromB64(s.key));
  await service("PUT", "/api/laptop/key", { wrapped });
}

/** Set (or change) the inbox password. The key stays the same: phones already set up keep working. */
export async function setPassword(password: string) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const r = R();
  const salt = new Uint8Array(randomBytes(16));
  const kdf = DEFAULT_KDF;
  const pk = await passwordKey(password, salt, kdf);
  r.state.key ??= toB64(newInboxKey());
  r.state.pk = toB64(pk);
  r.state.salt = toB64(salt);
  r.state.kdf = kdf;
  save();
  await uploadKey();
  connect();
}

/** A new inbox key: every phone (a lost one too) has to type the password again. */
export async function newKey() {
  const r = R();
  if (!r.state.pk) throw new Error("Set the inbox password first");
  r.state.key = toB64(newInboxKey());
  r.state.phones = [];
  save();
  for (const s of r.sessions.keys()) r.ws?.send(JSON.stringify({ t: "refuse", conn: s, why: "new key" }));
  r.sessions.clear();
  await uploadKey();
}

/** Turn phone access off: the account forgets this computer, and we forget the account and key. */
export async function turnOff() {
  const r = R();
  if (r.state.token) await service("DELETE", "/api/laptop").catch(() => undefined);
  disconnect();
  r.state = { relayUrl: r.state.relayUrl, phones: [] };
  save();
}

// ---- 3. the relay

function disconnect() {
  const r = R();
  if (r.timer) clearTimeout(r.timer);
  r.ws?.close();
  r.ws = null;
  r.online = false;
  r.sessions.clear();
}

/** Connect when linked and the key is set; reconnect after drops, waiting longer each time. */
export function connect() {
  const r = R();
  const s = r.state;
  if (r.stopped || !remoteAvailable() || !s.token || !s.key || (r.ws && r.ws.readyState <= 1)) return;
  const ws = new WebSocket(`${s.relayUrl.replace(/^http/, "ws")}/ws/laptop`);
  r.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token: s.token }));
  ws.onmessage = (ev) => void onRelay(ws, String(ev.data));
  ws.onclose = (ev) => {
    if (r.ws !== ws) return;
    r.ws = null;
    r.online = false;
    r.sessions.clear();
    if (ev.code === 4401) {
      // The account no longer knows this computer (removed on the website).
      r.state.token = undefined;
      r.state.email = undefined;
      r.state.error = "This computer was removed from your account. Turn phone access on again to link it.";
      save();
      return;
    }
    r.retry = Math.min(r.retry + 1, 6);
    r.timer = setTimeout(connect, 1000 * 2 ** r.retry);
  };
  ws.onerror = () => undefined;
}

const ALLOWED = (path: string) => (path.startsWith("/api/") && !path.startsWith("/api/remote") && !path.startsWith("/api/mcp")) || path === "/me";

async function onRelay(ws: WebSocket, raw: string) {
  const r = R();
  let m: { t: string; conn?: string; hello?: Hello; data?: string; email?: string };
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  if (m.t === "ready") {
    r.online = true;
    r.retry = 0;
    r.state.error = undefined;
    if (m.email) r.state.email = m.email;
    save();
    return;
  }
  if (!m.conn) return;
  if (m.t === "closed") return void r.sessions.delete(m.conn);
  if (m.t === "hello" && m.hello) {
    try {
      const { welcome, session } = laptopWelcome(fromB64(r.state.key!), m.hello);
      r.sessions.set(m.conn, session);
      ws.send(JSON.stringify({ t: "welcome", conn: m.conn, welcome }));
      const label = m.hello.label || "Phone";
      r.state.phones = [{ label, at: Date.now() }, ...r.state.phones.filter((p) => p.label !== label)].slice(0, 10);
      save();
    } catch {
      ws.send(JSON.stringify({ t: "refuse", conn: m.conn, why: "The inbox password changed: type it again" }));
    }
    return;
  }
  if (m.t === "frame" && typeof m.data === "string") {
    const session = r.sessions.get(m.conn);
    if (!session) return;
    let req: TunnelRequest;
    try {
      req = session.open<TunnelRequest>(m.data);
    } catch {
      r.sessions.delete(m.conn);
      return void ws.send(JSON.stringify({ t: "refuse", conn: m.conn, why: "broken session" }));
    }
    const res = await answer(req);
    // Answers go out in the order they're sealed (the counters), whatever order they finish in.
    ws.send(JSON.stringify({ t: "frame", conn: m.conn, data: session.seal(res) }));
  }
}

async function answer(req: TunnelRequest): Promise<TunnelResponse> {
  const r = R();
  const path = String(req.path ?? "");
  if (!ALLOWED(path.split("?")[0]) || !r.inject) return { t: "res", id: req.id, status: 404, headers: { "content-type": "application/json" }, body: toB64(new TextEncoder().encode('{"error":"Not available from the phone"}')) };
  const body = req.body ? new TextDecoder().decode(fromB64(req.body)) : undefined;
  const out = await r.inject(req.method, path, { "content-type": req.headers["content-type"] ?? "application/json" }, body);
  return { t: "res", id: req.id, status: out.status, headers: { "content-type": out.headers["content-type"] ?? "application/json" }, body: toB64(new Uint8Array(out.body)) };
}

/** At start (server.ts): how to answer the phone's calls, and connect if phone access is on. */
export function startRemote(inject: Inject) {
  const r = R();
  r.inject = inject;
  r.stopped = false;
  if (r.state.link) void pollLink();
  connect();
}

/** For tests. */
export function resetRemote() {
  disconnect();
  g.__remote = undefined;
}

export { keyIdOf };

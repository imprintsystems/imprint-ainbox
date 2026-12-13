// The desktop app's account, and reaching the inbox from the owner's phone ("run it here" only).
//   0. First launch: create an account (Google, on the website; the computer isn't linked) or skip it,
//      then optionally give an email for our news. The account's token links the computer later,
//      when the owner chooses the code for phone access, without signing in again.
//   1. Link: the app gets a link from our relay service; the owner opens it, signs in with Google and
//      approves; we collect this computer's token (one computer per account).
//   2. The code: the owner chooses 6 digits here. We make the inbox key; both stay here, in backend.db.
//      The service only learns the key's id (to tell phones a new key needs pairing again).
//   3. Pairing a phone (CPace, @ainbox/remote): the phone types the code; we accept one attempt every
//      30 s, whatever phone or session it comes from (kept across restarts), hand the inbox key over
//      only after a right proof, and warn the owner of every wrong code (here, in the inbox, and by
//      mail through the service; the warning here is the one a dishonest relay can't hold back).
//   4. Relay: one outgoing WebSocket. A phone's hello is checked against the inbox key; each session's
//      frames are its HTTP calls to this inbox (/api/... and /me only), answered like the app's window.
// Encryption: @ainbox/remote. The relay sees ciphertext only.
import { hostname } from "node:os";
import { codeProblem, fromB64, keyIdOf, laptopPair, laptopWelcome, newInboxKey, toB64, type Hello, type PairMsg, type Session, type TunnelRequest, type TunnelResponse } from "@ainbox/remote";
import { kvGet, kvSet } from "@/db/persist";

export interface RemoteState {
  relayUrl: string;
  /** The website the phone opens, as the relay names it in its links (its PUBLIC_URL). */
  website?: string;
  token?: string;
  email?: string;
  link?: { code: string; pollSecret: string; url: string; at: number };
  /** The inbox key, and the owner's 6-digit code for pairing phones. */
  key?: string;
  code?: string;
  /** The last pairing attempt (one every PAIR_EVERY_MS, from anyone). */
  lastPairAt?: number;
  /** Wrong codes typed on a phone, newest first; `seen`: the owner dismissed the warning. */
  alerts?: { at: number; label: string; seen?: boolean }[];
  phones: { label: string; at: number }[];
  error?: string;
  /** The account made at first launch: its email, and the token that links this computer later. */
  account?: { email: string; token: string };
  signup?: { code: string; pollSecret: string; url: string; at: number };
  /** First launch: the account screen was skipped; the email screen was answered (or passed). */
  accountSkipped?: boolean;
  emailDone?: boolean;
  /** An email given for our news that couldn't reach the service yet: sent again later. */
  pendingEmail?: string;
}

export const PAIR_EVERY_MS = 30_000;
/** A pairing that doesn't finish within this counts as a wrong code (a guess can't be checked without finishing). */
const PAIR_FINISH_MS = 60_000;

export type Inject = (method: string, path: string, headers: Record<string, string>, body?: string) => Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;

const KV = "remote";
const POLL_MS = 2000;
const LINK_MS = 15 * 60_000;
const defaultRelay = () => (process.env.AINBOX_RELAY_URL ?? "https://relay.imprintsystems.ai").replace(/\/+$/, "");
/** Before the relay has named its website: AINBOX_WEBSITE_URL, or our relay's (relay. → ainbox.). */
const defaultWebsite = (relayUrl: string) => (process.env.AINBOX_WEBSITE_URL ?? relayUrl.replace("://relay.", "://ainbox.")).replace(/\/+$/, "");
/** The relay's links (/link, /signup) are on its website: remember where. */
const websiteOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

interface Live {
  state: RemoteState;
  ws: WebSocket | null;
  online: boolean;
  retry: number;
  timer?: ReturnType<typeof setTimeout>;
  sessions: Map<string, Session>;
  pairing: Map<string, { pair: ReturnType<typeof laptopPair>; timer: ReturnType<typeof setTimeout> }>;
  inject: Inject | null;
  stopped: boolean;
}
const g = globalThis as unknown as { __remote?: Live };
const R = (): Live => (g.__remote ??= { state: kvGet<RemoteState>(KV) ?? { relayUrl: defaultRelay(), phones: [] }, ws: null, online: false, retry: 0, sessions: new Map(), pairing: new Map(), inject: null, stopped: false });

function save() {
  kvSet(KV, R().state);
}

/** Phone access exists only in the desktop app's own inbox (no login there; the phone gets in with the inbox key). */
export const remoteAvailable = () => !!process.env.AINBOX_APP_TOKEN;

/** Which first-launch screen to show: the account, the email for our news, or none. */
export function accountStep(): "account" | "email" | null {
  if (!remoteAvailable()) return null;
  const s = R().state;
  if (s.account) return null;
  if (!s.accountSkipped) return "account";
  return s.emailDone ? null : "email";
}

export function remoteView() {
  const r = R();
  const s = r.state;
  return {
    account: s.account ? { email: s.account.email } : null,
    signingUp: s.signup && Date.now() - s.signup.at < LINK_MS ? { url: s.signup.url } : null,
    accountStep: accountStep(),
    available: remoteAvailable(),
    relayUrl: s.relayUrl,
    linked: !!s.token,
    email: s.email ?? null,
    linking: s.link && Date.now() - s.link.at < LINK_MS ? { url: s.link.url } : null,
    hasCode: !!s.code,
    alerts: (s.alerts ?? []).filter((a) => !a.seen).slice(0, 10),
    connected: r.online,
    phones: s.phones.slice(0, 10),
    error: s.error ?? null,
    website: s.website ?? defaultWebsite(s.relayUrl),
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
  r.state.website = websiteOf(out.url) ?? r.state.website;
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
        if (r.state.code) await uploadKeyId().then(connect);
        return;
      }
      if (p.state === "refused") {
        r.state.link = undefined;
        r.state.error = "Your account already has another computer. AInbox isn't supported on multiple computers yet.";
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

// ---- 0. the account (first launch)

export async function startSignup(): Promise<{ url: string }> {
  const r = R();
  const out = await service<{ code: string; pollSecret: string; url: string }>("POST", "/api/signup/start", { name: hostname() || "Computer" }).catch((e: Error & { status?: number }) => {
    throw e.status ? e : new Error("Couldn't reach Imprint's service. Check your connection, or skip for now.");
  });
  r.state.signup = { ...out, at: Date.now() };
  r.state.website = websiteOf(out.url) ?? r.state.website;
  r.state.error = undefined;
  save();
  void pollSignup();
  return { url: out.url };
}

async function pollSignup() {
  const r = R();
  while (r.state.signup && Date.now() - r.state.signup.at < LINK_MS && !r.state.account) {
    await new Promise((res) => setTimeout(res, POLL_MS));
    const su = r.state.signup;
    if (!su) return;
    try {
      const p = await service<{ state: string; token?: string; email?: string }>("POST", "/api/signup/poll", { code: su.code, pollSecret: su.pollSecret });
      if (p.state === "done" && p.token) {
        r.state.account = { email: p.email ?? "", token: p.token };
        r.state.email ??= p.email;
        r.state.signup = undefined;
        save();
        return;
      }
    } catch (e) {
      if ((e as { status?: number }).status === 404) {
        r.state.signup = undefined;
        save();
        return;
      }
    }
  }
}

/** "I don't want to connect nor receive emails": the email screen comes next. */
export function skipAccount() {
  const r = R();
  r.state.accountSkipped = true;
  r.state.signup = undefined;
  save();
}

/** The email screen: an email for our news, or none (empty). Kept here and sent later if the service can't be reached. */
export async function giveEmail(email: string) {
  const r = R();
  const e = email.trim();
  if (e && (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw new Error("That doesn't look like an email address");
  r.state.emailDone = true;
  if (e) r.state.pendingEmail = e;
  save();
  await sendPendingEmail();
}

async function sendPendingEmail() {
  const r = R();
  const e = r.state.pendingEmail;
  if (!e) return;
  try {
    await service("POST", "/api/subscribe", { email: e });
    r.state.pendingEmail = undefined;
    save();
  } catch (err) {
    // Refused (not an email): drop it. Unreachable: try again later.
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500 && status !== 429) {
      r.state.pendingEmail = undefined;
      save();
    }
  }
}

/** Phone access with the account made at first launch: link this computer with its token (no second sign-in). */
async function linkWithAccount() {
  const r = R();
  const a = r.state.account;
  if (r.state.token || !a) return;
  const out = await service<{ token: string; email: string }>("POST", "/api/link/account", { accountToken: a.token, name: hostname() || "Computer" });
  r.state.token = out.token;
  r.state.email = out.email;
  r.state.error = undefined;
  save();
}

// ---- 2. the code and the inbox key

/** Tell the service which key phones must hold (only its id: the key never leaves this computer). */
async function uploadKeyId() {
  const s = R().state;
  if (!s.token || !s.key || !s.code) return;
  await service("PUT", "/api/laptop/key", { keyId: keyIdOf(fromB64(s.key)) });
}

/** Set (or change) the code. The key stays the same: phones already paired keep working. */
export async function setCode(code: string) {
  const problem = codeProblem(code);
  if (problem) throw new Error(problem);
  const r = R();
  // Signed up at first launch: choosing the code is what turns phone access on.
  await linkWithAccount();
  r.state.key ??= toB64(newInboxKey());
  r.state.code = code;
  save();
  await uploadKeyId();
  connect();
}

/** A new inbox key: every phone (a lost one too) has to pair again with the code. */
export async function newKey() {
  const r = R();
  if (!r.state.code) throw new Error("Choose the code first");
  r.state.key = toB64(newInboxKey());
  r.state.phones = [];
  save();
  for (const s of r.sessions.keys()) r.ws?.send(JSON.stringify({ t: "refuse", conn: s, why: "new key" }));
  r.sessions.clear();
  await uploadKeyId();
}

/** The owner saw the wrong-code warnings. */
export function seenAlerts() {
  const s = R().state;
  s.alerts = (s.alerts ?? []).map((a) => ({ ...a, seen: true }));
  save();
}

/** Someone typed a wrong code (or didn't finish an attempt): warn here, and by mail through the service. */
function wrongCode(label: string) {
  const s = R().state;
  s.alerts = [{ at: Date.now(), label }, ...(s.alerts ?? [])].slice(0, 50);
  save();
  void service("POST", "/api/laptop/alert", { label }).catch(() => undefined);
}

/** Turn phone access off: the account forgets this computer, and we forget the account and key. */
export async function turnOff() {
  const r = R();
  if (r.state.token) await service("DELETE", "/api/laptop").catch(() => undefined);
  disconnect();
  // The account and the first-launch answers stay: only phone access is turned off.
  const { account, accountSkipped, emailDone, pendingEmail } = r.state;
  r.state = { relayUrl: r.state.relayUrl, phones: [], account, accountSkipped, emailDone, pendingEmail };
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
  for (const p of r.pairing.values()) clearTimeout(p.timer);
  r.pairing.clear();
}

/** Connect when linked and the key is set; reconnect after drops, waiting longer each time. */
export function connect() {
  const r = R();
  const s = r.state;
  if (r.stopped || !remoteAvailable() || !s.token || !s.key || !s.code || (r.ws && r.ws.readyState <= 1)) return;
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

/** One message from the relay (exported for tests). */
export async function onRelay(ws: WebSocket, raw: string) {
  const r = R();
  let m: { t: string; conn?: string; hello?: Hello; msg?: PairMsg; data?: string; email?: string };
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
  if (m.t === "closed") {
    r.sessions.delete(m.conn);
    return;
  }
  if (m.t === "pair" && m.msg) return onPair(ws, m.conn, m.msg);
  if (m.t === "hello" && m.hello) {
    try {
      const { welcome, session } = laptopWelcome(fromB64(r.state.key!), m.hello);
      r.sessions.set(m.conn, session);
      ws.send(JSON.stringify({ t: "welcome", conn: m.conn, welcome }));
      const label = m.hello.label || "Phone";
      r.state.phones = [{ label, at: Date.now() }, ...r.state.phones.filter((p) => p.label !== label)].slice(0, 10);
      save();
    } catch {
      ws.send(JSON.stringify({ t: "refuse", conn: m.conn, why: "This phone isn't paired anymore: type the code again" }));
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

/**
 * A phone pairing with the code. hello: one attempt every PAIR_EVERY_MS, from anyone; proof: a wrong
 * one (or none in time) is a wrong code and warns the owner; a right one gets the inbox key.
 */
function onPair(ws: WebSocket, conn: string, msg: PairMsg) {
  const r = R();
  const s = r.state;
  const refuse = (why: string) => ws.send(JSON.stringify({ t: "refuse", conn, why }));
  if (msg.step === "hello") {
    if (!s.code || !s.key) return refuse("Choose the code on your computer first");
    const wait = (s.lastPairAt ?? 0) + PAIR_EVERY_MS - Date.now();
    if (wait > 0) return refuse(`Wait ${Math.ceil(wait / 1000)} s before trying again`);
    s.lastPairAt = Date.now();
    save();
    let pair: ReturnType<typeof laptopPair>;
    try {
      pair = laptopPair(s.code, msg);
    } catch {
      return refuse("Pairing failed");
    }
    const timer = setTimeout(() => {
      if (!r.pairing.delete(conn)) return;
      wrongCode(pair.label || "A phone");
    }, PAIR_FINISH_MS);
    const before = r.pairing.get(conn);
    if (before) clearTimeout(before.timer);
    r.pairing.set(conn, { pair, timer });
    ws.send(JSON.stringify({ t: "pair", conn, msg: pair.reply }));
    return;
  }
  if (msg.step === "proof") {
    const p = r.pairing.get(conn);
    if (!p) return refuse("Start again");
    r.pairing.delete(conn);
    clearTimeout(p.timer);
    if (!p.pair.check(msg)) {
      wrongCode(p.pair.label || "A phone");
      return refuse("That's not the code");
    }
    const label = p.pair.label || "Phone";
    ws.send(JSON.stringify({ t: "pair", conn, msg: p.pair.done(fromB64(s.key!)) }));
    s.phones = [{ label, at: Date.now() }, ...s.phones.filter((x) => x.label !== label)].slice(0, 10);
    save();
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

let emailRetry: ReturnType<typeof setInterval> | undefined;

/** At start (server.ts): how to answer the phone's calls, and connect if phone access is on. */
export function startRemote(inject: Inject) {
  const r = R();
  r.inject = inject;
  r.stopped = false;
  if (r.state.link) void pollLink();
  if (r.state.signup) void pollSignup();
  void sendPendingEmail();
  if (!emailRetry) emailRetry = setInterval(() => void sendPendingEmail(), 10 * 60_000).unref();
  connect();
}

/** For tests: a first launch with nothing answered, or with an account. */
export function forgetAccountForTests() {
  const s = R().state;
  for (const k of ["account", "signup", "accountSkipped", "emailDone", "pendingEmail", "token", "email", "code", "key"] as const) delete s[k];
  save();
}
export function setAccountForTests(account: { email: string; token: string }) {
  R().state.account = account;
  save();
}

/** For tests. */
export function resetRemote() {
  disconnect();
  for (const p of R().pairing.values()) clearTimeout(p.timer);
  if (emailRetry) clearInterval(emailRetry);
  emailRetry = undefined;
  g.__remote = undefined;
}

export { keyIdOf };

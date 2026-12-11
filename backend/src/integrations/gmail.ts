import { createHash, randomBytes } from "node:crypto";
import { assertGmailRequest } from "@/db/guards";
import { getAccount, listAccounts, removeAccount, updateSync, upsertAccount, type StoredMessage } from "@/db/gmail-db";
import { log, now } from "@/db/store";
import { plainText } from "@/engine/text";
import type { GmailThread, MessagePayload, RawSignal, Store } from "@/engine/types";

export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"];
/** Optional: put labels on mail in Gmail (Imprint's and the owner's corrections). Without it, labels stay in the app. */
export const GMAIL_LABEL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";

/** This account let Imprint put labels on its mail. */
export const canLabel = (scopes?: string) => !!scopes && scopes.split(" ").includes(GMAIL_LABEL_SCOPE);

function google() {
  const mock = process.env.IMPRINT_GOOGLE_MOCK;
  return {
    auth: mock ? `${mock}/o/oauth2/v2/auth` : "https://accounts.google.com/o/oauth2/v2/auth",
    token: mock ? `${mock}/token` : "https://oauth2.googleapis.com/token",
    revoke: mock ? `${mock}/revoke` : "https://oauth2.googleapis.com/revoke",
    api: mock ? `${mock}/gmail/v1/` : "https://gmail.googleapis.com/gmail/v1/",
  };
}

export function gmailConfigured() {
  return !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;
}

/** The owner's connected Gmail addresses, oldest first (the first one is the default for new mail). */
export function gmailAccounts(): string[] {
  return gmailConfigured() ? listAccounts().map((a) => a.email) : [];
}

export function gmailConnected() {
  return gmailAccounts().length > 0;
}

type Glob = {
  __gmailAuth?: Map<string, { verifier: string; redirectUri: string; at: number }>;
  __gmailAccess?: Map<string, { token: string; exp: number }>;
};
const g = globalThis as unknown as Glob;
const access = () => (g.__gmailAccess ??= new Map());

export interface GmailAccountStatus {
  email: string;
  expired: boolean;
  error?: string;
  lastSyncAt?: number;
  import: { done: boolean; imported: number; total?: number };
  /** Labels go to Gmail too (the account granted gmail.modify). */
  canLabel: boolean;
}

/** For /api/state. The top-level fields summarize every account (the screens read them as before). */
export function gmailStatus() {
  const accounts: GmailAccountStatus[] = gmailConfigured()
    ? listAccounts().map((a) => ({ email: a.email, expired: a.expired, error: a.error, lastSyncAt: a.lastSyncAt, import: { done: a.importDone, imported: a.imported, total: a.total }, canLabel: canLabel(a.scopes) }))
    : [];
  const syncs = accounts.map((a) => a.lastSyncAt ?? 0).filter(Boolean);
  return {
    configured: gmailConfigured(),
    connected: accounts.length > 0,
    email: accounts[0]?.email ?? null,
    lastSyncAt: syncs.length ? Math.min(...syncs) : undefined,
    error: accounts.find((a) => a.error)?.error,
    expired: accounts.some((a) => a.expired),
    accounts,
  };
}

/** Disconnect one account: Google forgets the grant, its mail and sync position are deleted here. */
export async function disconnectGmail(store: Store, email: string) {
  const acc = getAccount(email);
  if (!acc) return;
  await fetch(google().revoke, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: acc.refreshToken }), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  removeAccount(email);
  access().delete(email);
  for (const [k, t] of Object.entries(store.gmailThreads ?? {})) if (t.account === email) delete store.gmailThreads![k];
  log(store, "ingest", `Gmail disconnected: ${email}`);
}

export function gmailAuthUrl(redirectUri: string, loginHint?: string): string {
  if (!gmailConfigured()) throw new Error("Google sign-in isn't set up for this inbox yet");
  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const pending = (g.__gmailAuth ??= new Map());
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
  pending.set(state, { verifier, redirectUri, at: Date.now() });
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: [...GMAIL_SCOPES, GMAIL_LABEL_SCOPE].join(" "),
    access_type: "offline",
    // select_account: adding a second account must not silently reuse the one already signed in.
    prompt: "consent select_account",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return `${google().auth}?${q}`;
}

interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenReply> {
  const res = await fetch(google().token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? "", client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "", ...params }),
  });
  const body = (await res.json().catch(() => ({}))) as TokenReply;
  if (!res.ok || !body.access_token) return { error: body.error ?? `status ${res.status}` };
  return body;
}

/** Adds (or reconnects) the account Google signed in; returns its address. */
export async function finishGmailAuth(store: Store, code: string, state: string): Promise<string> {
  const p = g.__gmailAuth?.get(state);
  if (!p || Date.now() - p.at > 15 * 60_000) throw new Error("This Google sign-in expired. Press Connect Gmail again.");
  g.__gmailAuth!.delete(state);
  const t = await tokenRequest({ code, redirect_uri: p.redirectUri, grant_type: "authorization_code", code_verifier: p.verifier });
  if (t.error || !t.access_token) throw new Error(`Google sign-in failed (${t.error})`);
  const granted = (t.scope ?? "").split(" ");
  if (!GMAIL_SCOPES.every((s) => granted.includes(s))) throw new Error("Imprint needs both boxes on Google's screen: read your mail and manage drafts. Connect again and tick both.");
  if (!t.refresh_token) throw new Error("Google didn't keep the sign-in. Remove Imprint under myaccount.google.com/connections and connect again.");
  const profile = await rawApi<{ emailAddress: string }>(store, t.access_token, "GET", "users/me/profile");
  const email = profile.emailAddress.toLowerCase();
  upsertAccount(email, t.refresh_token, Date.now(), granted.join(" "));
  access().set(email, { token: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 });
  log(store, "ingest", `Gmail connected: ${email}`);
  return email;
}

export class GmailError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Google's reason, e.g. "rateLimitExceeded" (403/429 mean: slow down). */
    readonly reason?: string,
  ) {
    super(message);
    this.name = "GmailError";
  }
  get rateLimited() {
    return this.status === 429 || (this.status === 403 && /rate|quota/i.test(this.reason ?? ""));
  }
}

async function accessToken(account: string): Promise<string> {
  const cached = access().get(account);
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const saved = getAccount(account);
  if (!saved) throw new GmailError(401, `Gmail ${account} is not connected`);
  const t = await tokenRequest({ refresh_token: saved.refreshToken, grant_type: "refresh_token" });
  if (t.error === "invalid_grant") {
    updateSync(account, { expired: true, error: `Gmail sign-in for ${account} expired. Connect it again.` });
    throw new GmailError(401, `Gmail sign-in for ${account} expired. Connect it again.`);
  }
  if (t.error || !t.access_token) throw new GmailError(401, `Gmail sign-in failed (${t.error})`);
  if (saved.expired) updateSync(account, { expired: false });
  access().set(account, { token: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 });
  return t.access_token;
}

async function rawApi<T>(store: Store, token: string, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  assertGmailRequest(store, method, path.split("?")[0], body);
  const res = await fetch(google().api + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { errors?: { reason?: string }[]; status?: string } };
    throw new GmailError(res.status, `Gmail ${method} ${path.split("?")[0]} failed: ${res.status}`, err.error?.errors?.[0]?.reason ?? err.error?.status);
  }
  return (await res.json()) as T;
}

/** One call to one account's mailbox. Every call passes the guard (reads and drafts only). */
export async function gmailApi<T>(store: Store, account: string, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
  return rawApi<T>(store, await accessToken(account), method, path, body);
}

interface GmailHeader {
  name: string;
  value: string;
}

interface GmailPart {
  mimeType?: string;
  headers?: GmailHeader[];
  body?: { data?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  snippet?: string;
  payload?: GmailPart;
}

export interface GmailThreadData {
  id: string;
  messages?: GmailMessage[];
}

export function header(m: GmailMessage, name: string): string | undefined {
  const n = name.toLowerCase();
  return m.payload?.headers?.find((h) => h.name.toLowerCase() === n)?.value;
}

export function parseAddress(value: string | undefined): { name?: string; email: string } | null {
  if (!value) return null;
  const angle = value.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  if (angle) return { name: angle[1].trim() || undefined, email: angle[2].trim().toLowerCase() };
  const bare = value.match(/[^\s<>,"]+@[^\s<>,"]+/);
  return bare ? { email: bare[0].toLowerCase() } : null;
}

function addressList(value: string | undefined) {
  return (value ?? "")
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map(parseAddress)
    .filter((a): a is { name?: string; email: string } => !!a);
}

const BULK_LABELS: Record<string, string> = {
  CATEGORY_PROMOTIONS: "Promotions",
  CATEGORY_SOCIAL: "Social updates",
  CATEGORY_UPDATES: "Updates",
  CATEGORY_FORUMS: "Forum mail",
  SPAM: "Spam",
  TRASH: "Deleted",
};
export const NO_REPLY = /^(no-?reply|do-?not-?reply|notifications?|notify|alerts?|mailer-daemon|postmaster|bounces?|news|newsletters?|digest|updates|marketing|billing|receipts?|invoices?)([+._-][^@]*)?@/i;

export function bulkReason(m: GmailMessage): string | null {
  const label = (m.labelIds ?? []).find((l) => BULK_LABELS[l]);
  if (label) return BULK_LABELS[label];
  if (header(m, "List-Unsubscribe") || header(m, "List-Id")) return "Mailing list";
  if (/bulk|list|junk/i.test(header(m, "Precedence") ?? "")) return "Bulk mail";
  const auto = header(m, "Auto-Submitted")?.trim().toLowerCase();
  if (auto && auto !== "no") return "Sent automatically";
  const from = parseAddress(header(m, "From"));
  if (from && NO_REPLY.test(from.email)) return "No-reply sender";
  return null;
}

function decode(data: string) {
  return Buffer.from(data, "base64url").toString("utf8");
}

function findPart(p: GmailPart | undefined, type: string): string | undefined {
  if (!p) return undefined;
  if (p.mimeType === type && p.body?.data) return decode(p.body.data);
  for (const part of p.parts ?? []) {
    const hit = findPart(part, type);
    if (hit) return hit;
  }
  return undefined;
}

export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^>/.test(l)) continue;
    if (/^(-{2,}\s*(Original Message|Ursprüngliche Nachricht)|_{5,}|From: .+|Von: .+)/i.test(l)) break;
    if (/^(On|Am|Le) .+/.test(l) && (/(wrote|schrieb|écrit)\s?:$/.test(l) || /(wrote|schrieb|écrit)\s?:$/.test(lines[i + 1]?.trim() ?? ""))) break;
    out.push(lines[i]);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}

export function bodyOf(m: GmailMessage): string {
  const plain = findPart(m.payload, "text/plain");
  const html = plain ? undefined : findPart(m.payload, "text/html");
  const text = plain ?? (html ? plainText(html.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, "")) : "");
  return stripQuoted(text) || (m.snippet ?? "");
}

export type ThreadRead = { signals: RawSignal[]; ref: GmailThread; counterpart: string } | { skip: string };

/** `me`: the account the thread is in, or all of the owner's addresses (mail between them is "only you"). */
export function signalsFromThread(t: GmailThreadData, me: string | string[]): ThreadRead {
  const own = new Set((Array.isArray(me) ? me : [me]).map((e) => e.toLowerCase()));
  const msgs = (t.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT")).sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
  if (!msgs.length) return { skip: "Empty" };
  const mine = (m: GmailMessage) => !!m.labelIds?.includes("SENT") || own.has(parseAddress(header(m, "From"))?.email ?? "");
  const inbound = msgs.filter((m) => !mine(m));
  for (const m of inbound) {
    const reason = bulkReason(m);
    if (reason) return { skip: reason };
  }
  const lastIn = inbound[inbound.length - 1];
  const other = lastIn ? parseAddress(header(lastIn, "From")) : addressList(header(msgs[msgs.length - 1], "To")).find((a) => !own.has(a.email));
  if (!other || own.has(other.email)) return { skip: "Only you" };
  if (NO_REPLY.test(other.email)) return { skip: "No-reply sender" };
  const signals = msgs
    .map<RawSignal>((m) => ({
      channel: "gmail",
      direction: mine(m) ? "outbound" : "inbound",
      externalId: `gmail-${m.id}`,
      occurredAt: Number(m.internalDate ?? 0),
      subject: header(m, "Subject") ?? "",
      text: bodyOf(m),
      from: { name: other.name, email: other.email },
    }))
    .filter((s) => s.text.trim());
  const last = msgs[msgs.length - 1];
  const messageId = header(last, "Message-ID");
  const references = [header(last, "References"), messageId].filter(Boolean).join(" ") || undefined;
  return { signals, counterpart: other.email, ref: { threadId: t.id, messageId, references, subject: header(msgs[0], "Subject") ?? "", lastAt: Number(last.internalDate ?? 0) } };
}

export async function listThreads(store: Store, account: string, days: number, max: number): Promise<string[]> {
  const q = encodeURIComponent(`newer_than:${days}d -in:chats -category:promotions -category:social -category:forums`);
  const page = await gmailApi<{ threads?: { id: string }[] }>(store, account, "GET", `users/me/threads?maxResults=${max}&q=${q}`);
  return (page.threads ?? []).map((t) => t.id);
}

export function getThread(store: Store, account: string, id: string) {
  return gmailApi<GmailThreadData>(store, account, "GET", `users/me/threads/${encodeURIComponent(id)}?format=full`);
}

/** A Gmail message as kept in gmail_messages: addresses, labels, why it is bulk, and stripped text. */
export function toStored(account: string, m: GmailMessage): StoredMessage {
  const from = parseAddress(header(m, "From"));
  return {
    account,
    id: m.id,
    threadId: m.threadId,
    at: Number(m.internalDate ?? 0),
    from: from?.email ?? "",
    fromName: from?.name,
    to: addressList(header(m, "To")).map((a) => a.email),
    cc: addressList(header(m, "Cc")).map((a) => a.email),
    subject: header(m, "Subject") ?? "",
    labels: m.labelIds ?? [],
    snippet: m.snippet ?? "",
    text: m.labelIds?.includes("DRAFT") ? "" : bodyOf(m),
    messageId: header(m, "Message-ID"),
    bulk: bulkReason(m),
  };
}

export const threadKey = (account: string, counterpart: string) => `${account} ${counterpart.toLowerCase()}`;

/**
 * The thread a reply to this address goes on: in `account` when the person has one (Gmail people are
 * one per account), else the most recent one across the owner's accounts.
 */
export function gmailThreadFor(store: Store, address: string, account?: string): (GmailThread & { key: string }) | undefined {
  const to = address.toLowerCase();
  const first = gmailAccounts()[0];
  let best: (GmailThread & { key: string }) | undefined;
  for (const [key, t] of Object.entries(store.gmailThreads ?? {})) {
    // Keys from before several accounts are just the address; they belong to the first account.
    const [acc, them] = key.includes(" ") ? key.split(" ") : [first, key];
    if (them !== to || (account && (t.account ?? acc) !== account)) continue;
    const hit = { ...t, account: t.account ?? acc, key };
    if (!best || (hit.lastAt ?? 0) > (best.lastAt ?? 0)) best = hit;
  }
  return best;
}

function encodeHeader(v: string) {
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v).toString("base64")}?=`;
}

export function replySubject(subject: string | undefined) {
  if (!subject) return "";
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

export function draftMime(p: MessagePayload, from: string, ref?: GmailThread): string {
  const subject = p.subject ?? replySubject(ref?.subject);
  return [
    from ? `From: ${from}` : "",
    `To: ${p.to}`,
    `Subject: ${encodeHeader(subject)}`,
    ref?.messageId ? `In-Reply-To: ${ref.messageId}` : "",
    ref?.references ? `References: ${ref.references}` : "",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
  ]
    .filter(Boolean)
    .concat("", p.body.replace(/\r?\n/g, "\r\n"))
    .join("\r\n");
}

/**
 * Saved in the person's own account (`account`), or else the one their latest thread is in, from that
 * address; mail to someone new goes in the first account.
 */
export async function saveGmailDraft(store: Store, p: MessagePayload, personAccount?: string): Promise<{ draftId: string; account: string }> {
  const to = p.to.toLowerCase();
  const own = personAccount && gmailAccounts().includes(personAccount) ? personAccount : undefined;
  const ref = gmailThreadFor(store, to, own);
  const account = own ?? ref?.account ?? gmailAccounts()[0];
  if (!account) throw new GmailError(401, "Gmail is not connected");
  const key = ref?.key ?? threadKey(account, to);
  const message = { raw: Buffer.from(draftMime(p, account, ref)).toString("base64url"), threadId: ref?.threadId };
  if (ref?.draftId) {
    try {
      await gmailApi(store, account, "PUT", `users/me/drafts/${ref.draftId}`, { id: ref.draftId, message });
      log(store, "execute", `Updated the Gmail draft to ${to} (${account})`);
      return { draftId: ref.draftId, account };
    } catch (err) {
      if (!(err instanceof GmailError && err.status === 404)) throw err;
    }
  }
  const d = await gmailApi<{ id: string; message?: { threadId?: string } }>(store, account, "POST", "users/me/drafts", { message });
  const { key: _k, ...kept } = ref ?? { key, threadId: d.message?.threadId ?? "", subject: p.subject ?? "" };
  store.gmailThreads = { ...store.gmailThreads, [key]: { ...kept, account, draftId: d.id } };
  log(store, "execute", `Saved a draft in Gmail to ${to} (${account})`);
  return { draftId: d.id, account };
}

export function simulateEmail(store: Store, p: MessagePayload) {
  store.outbox.unshift({ channel: "gmail", to: p.to, summary: p.subject ?? p.body.slice(0, 60), at: now(store), dryRun: true });
}

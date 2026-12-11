// Optional "Sign in with Google" for Gmail, instead of an app password: only when the self-hoster made
// their own OAuth client in Google Cloud (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, redirect
// <PUBLIC_URL>/api/gmail/callback). The sign-in is then used over IMAP and SMTP (XOAUTH2), with
// Google's https://mail.google.com/ permission (what Thunderbird asks for too).
import { createHash, randomBytes } from "node:crypto";
import { upsertAccount, updateSync, type MailAccount } from "@/db/gmail-db";
import { log } from "@/db/store";
import type { Store } from "@/engine/types";

export const GOOGLE_MAIL_SCOPE = "https://mail.google.com/";
const SCOPES = ["openid", "email", GOOGLE_MAIL_SCOPE];

function google() {
  const mock = process.env.IMPRINT_GOOGLE_MOCK;
  return {
    auth: mock ? `${mock}/o/oauth2/v2/auth` : "https://accounts.google.com/o/oauth2/v2/auth",
    token: mock ? `${mock}/token` : "https://oauth2.googleapis.com/token",
    revoke: mock ? `${mock}/revoke` : "https://oauth2.googleapis.com/revoke",
  };
}

export function googleSignInConfigured() {
  return !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;
}

type Glob = { __googleAuth?: Map<string, { verifier: string; redirectUri: string; at: number }>; __googleAccess?: Map<string, { token: string; exp: number }> };
const g = globalThis as unknown as Glob;
const access = () => (g.__googleAccess ??= new Map());

export function googleAuthUrl(redirectUri: string, loginHint?: string): string {
  if (!googleSignInConfigured()) throw new Error("Google sign-in isn't set up on this inbox: use an app password instead");
  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const pending = (g.__googleAuth ??= new Map());
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
  pending.set(state, { verifier, redirectUri, at: Date.now() });
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPES.join(" "),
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
  id_token?: string;
  error?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenReply> {
  const res = await fetch(google().token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? "", client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "", ...params }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as TokenReply;
  if (!res.ok || !body.access_token) return { error: body.error ?? `status ${res.status}` };
  return body;
}

/** The address in the ID token Google just handed us over TLS (no signature check needed for that). */
function emailOf(idToken: string | undefined): string | null {
  try {
    const payload = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url").toString()) as { email?: string; email_verified?: boolean };
    return payload.email && payload.email_verified !== false ? payload.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Adds (or reconnects) the Gmail account Google signed in; returns its address. */
export async function finishGoogleSignIn(store: Store, code: string, state: string): Promise<string> {
  const p = g.__googleAuth?.get(state);
  if (!p || Date.now() - p.at > 15 * 60_000) throw new Error("This Google sign-in expired. Try again.");
  g.__googleAuth!.delete(state);
  const t = await tokenRequest({ code, redirect_uri: p.redirectUri, grant_type: "authorization_code", code_verifier: p.verifier });
  if (t.error || !t.access_token) throw new Error(`Google sign-in failed (${t.error})`);
  if (!(t.scope ?? "").split(" ").includes(GOOGLE_MAIL_SCOPE)) throw new Error("Imprint needs the box that lets it read, send and delete your Gmail. Try again and tick it.");
  if (!t.refresh_token) throw new Error("Google didn't keep the sign-in. Remove Imprint under myaccount.google.com/connections and try again.");
  const email = emailOf(t.id_token);
  if (!email) throw new Error("Google didn't say which address signed in");
  upsertAccount({
    email,
    name: store.owner.name || email,
    provider: "gmail",
    auth: "google",
    username: email,
    secret: t.refresh_token,
    imap: { host: "imap.gmail.com", port: 993, tls: "ssl" },
    smtp: { host: "smtp.gmail.com", port: 465, tls: "ssl" },
    scopes: t.scope,
  });
  access().set(email, { token: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 });
  store.owner.email ||= email;
  log(store, "ingest", `Gmail connected with Google sign-in: ${email}`);
  return email;
}

/** A fresh access token for IMAP/SMTP; an expired sign-in marks the account so the owner signs in again. */
export async function googleAccessToken(a: MailAccount): Promise<string> {
  const cached = access().get(a.email);
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const t = await tokenRequest({ refresh_token: a.secret, grant_type: "refresh_token" });
  if (t.error === "invalid_grant") {
    const { LoginRefused } = await import("./imap");
    updateSync(a.email, { expired: true, error: `The Google sign-in for ${a.email} expired. Sign in again.` });
    throw new LoginRefused(`The Google sign-in for ${a.email} expired. Sign in again.`);
  }
  if (t.error || !t.access_token) throw new Error(`Google sign-in failed (${t.error})`);
  access().set(a.email, { token: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 });
  return t.access_token;
}

/** Disconnecting: Google forgets the grant. */
export async function revokeGoogle(a: MailAccount) {
  access().delete(a.email);
  await fetch(google().revoke, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: a.secret }), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
}

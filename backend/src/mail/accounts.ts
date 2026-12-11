// The owner's mailboxes: connecting one (the settings found from the address, or typed in, are tried
// with a real IMAP and SMTP login before anything is saved), its status for the app, disconnecting,
// and which thread and account a reply to someone goes on.
import { getAccount, listAccounts, removeAccount, upsertAccount, updateSync, type MailAccount } from "@/db/gmail-db";
import { log, now } from "@/db/store";
import type { GmailThread, MessagePayload, Store } from "@/engine/types";
import { findSettings, isGmailHost, type MailSettings } from "./autoconfig";
import { googleAccessToken, googleSignInConfigured, revokeGoogle } from "./google";
import { connect, LoginRefused, type Credentials } from "./imap";
import { verifySmtp } from "./smtp";

/** The owner's connected addresses, oldest first (the first one is the default for new mail). */
export function gmailAccounts(): string[] {
  return listAccounts().map((a) => a.email);
}

export function gmailConnected() {
  return gmailAccounts().length > 0;
}

export async function credentialsFor(a: MailAccount): Promise<Credentials> {
  if (a.auth === "google") return { username: a.username, accessToken: await googleAccessToken(a) };
  return { username: a.username, password: a.secret };
}

export interface MailAccountStatus {
  email: string;
  name: string;
  provider: "gmail" | "imap";
  server: string;
  auth: "password" | "google";
  expired: boolean;
  error?: string;
  lastSyncAt?: number;
  import: { done: boolean; imported: number; total?: number };
  /** Labels go to the mailbox too (Gmail). */
  canLabel: boolean;
}

/** For /api/state. The top-level fields summarize every account (the screens read them as before). */
export function gmailStatus() {
  const accounts: MailAccountStatus[] = listAccounts().map((a) => ({
    email: a.email,
    name: a.name,
    provider: a.provider,
    server: a.imap.host,
    auth: a.auth,
    expired: a.expired,
    error: a.error,
    lastSyncAt: a.lastSyncAt,
    import: { done: a.importDone, imported: a.imported, total: a.total },
    canLabel: a.provider === "gmail",
  }));
  const syncs = accounts.map((a) => a.lastSyncAt ?? 0).filter(Boolean);
  return {
    /** Mail can always be connected (IMAP); kept for the screens that asked whether Google was set up. */
    configured: true,
    /** "Sign in with Google" is offered (the self-hoster set up their own Google client). */
    googleSignIn: googleSignInConfigured(),
    connected: accounts.length > 0,
    email: accounts[0]?.email ?? null,
    lastSyncAt: syncs.length ? Math.min(...syncs) : undefined,
    error: accounts.find((a) => a.error)?.error,
    expired: accounts.some((a) => a.expired),
    accounts,
  };
}

export interface ConnectInput {
  email: string;
  password: string;
  name?: string;
  /** Typed in by the owner; otherwise found from the address. */
  settings?: Pick<MailSettings, "imap" | "smtp" | "username">;
}

/** What the app shows before connecting: the settings that will be tried first, and where they came from. */
export async function discover(email: string): Promise<MailSettings> {
  return (await findSettings(email))[0];
}

/**
 * Try the settings (found or typed) with a real login over IMAP and SMTP; save the first that works.
 * The password is never saved when the login fails.
 */
export async function connectAccount(store: Store, input: ConnectInput, tries?: MailSettings[]): Promise<{ email: string; settings: MailSettings }> {
  const email = input.email.trim().toLowerCase();
  if (!input.password) throw new Error("Enter the password (an app password for Gmail)");
  const candidates: MailSettings[] = input.settings ? [{ ...input.settings, source: "manual", provider: isGmailHost(input.settings.imap.host) ? "gmail" : "imap" }] : (tries ?? (await findSettings(email)));
  let lastError: Error | null = null;
  for (const s of candidates) {
    const cred = { username: s.username || email, password: input.password };
    const gmail = s.provider === "gmail";
    try {
      const c = await connect(s.imap, cred, gmail, `connect-${email}`);
      const provider = c.capabilities.has("X-GM-EXT-1") ? "gmail" : s.provider;
      await c.logout().catch(() => c.close());
      await verifySmtp(s.smtp, cred, gmail);
      upsertAccount({ email, name: input.name?.trim() || store.owner.name || email, provider, auth: "password", username: cred.username, secret: input.password, imap: s.imap, smtp: s.smtp });
      store.owner.email ||= email;
      log(store, "ingest", `Mail connected: ${email} (${s.imap.host}, settings from ${s.source})`);
      return { email, settings: { ...s, provider } };
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      // A refused password won't work with the next guess either.
      if (e instanceof LoginRefused) break;
    }
  }
  throw lastError ?? new Error("No settings to try");
}

/** Disconnect one mailbox: its mail, folders, labels and password are deleted here. */
export async function disconnectAccount(store: Store, email: string) {
  const { stopAccount } = await import("./sync");
  await stopAccount(email);
  const acc = getAccount(email);
  if (!acc) return;
  if (acc.auth === "google") await revokeGoogle(acc);
  removeAccount(email);
  for (const [k, t] of Object.entries(store.gmailThreads ?? {})) if (t.account === email) delete store.gmailThreads![k];
  log(store, "ingest", `Mail disconnected: ${email}`);
}

/** A login that failed for a reason other than the password: shown on the account, retried later. */
export function markError(email: string, error: string) {
  updateSync(email, { error });
}

export const threadKey = (account: string, counterpart: string) => `${account} ${counterpart.toLowerCase()}`;

/**
 * The thread a reply to this address goes on: in `account` when the person has one (people are one
 * per account), else the most recent one across the owner's accounts.
 */
export function gmailThreadFor(store: Store, address: string, account?: string): (GmailThread & { key: string }) | undefined {
  const to = address.toLowerCase();
  let best: (GmailThread & { key: string }) | undefined;
  for (const [key, t] of Object.entries(store.gmailThreads ?? {})) {
    const [acc, them] = key.split(" ");
    if (them !== to || (account && (t.account ?? acc) !== account)) continue;
    const hit = { ...t, account: t.account ?? acc, key };
    if (!best || (hit.lastAt ?? 0) > (best.lastAt ?? 0)) best = hit;
  }
  return best;
}

export function replySubject(subject: string | undefined) {
  if (!subject) return "";
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

export function simulateEmail(store: Store, p: MessagePayload) {
  store.outbox.unshift({ channel: "gmail", to: p.to, summary: p.subject ?? p.body.slice(0, 60), at: now(store), dryRun: true });
}

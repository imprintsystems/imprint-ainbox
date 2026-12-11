import { saveStoreNow } from "@/db/persist";
import { earlierMail, newsletterSenders, senderMail } from "@/db/gmail-db";
import { db, goLive } from "@/db/store";
import { connectAccount, disconnectAccount, discover, gmailAccounts } from "@/mail/accounts";
import { finishGoogleSignIn, googleAuthUrl } from "@/mail/google";
import { syncGmail } from "@/mail/sync";
import { undoSend } from "@/engine/sending";
import { labelNames, messagesById, shownLabels } from "@/db/labels-db";
import { correctInApp } from "@/labels/labeller";
import type { Tls } from "@/mail/autoconfig";

// Mailboxes (every provider over IMAP/SMTP; the "gmail" in the path is the channel's internal name).
//   POST discover { email }                    the server settings that will be tried, and where they came from
//   POST connect { email, password, name?, settings? }   log in over IMAP and SMTP, then save and start reading
//   GET  google?hint=   GET callback           optional Google sign-in for Gmail (the self-hoster's own client)
//   POST disconnect { email }                  remove the mailbox and its mail from Imprint
//   GET  newsletters / newsletter / earlier / labels      reading the imported mail
//   POST label, undo, refresh

export const dynamic = "force-dynamic";

function redirectUri(req: Request) {
  // PUBLIC_URL: the inbox's public address (register its callback with your OAuth client). Else loopback.
  const pub = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  if (pub) return `${pub}/api/gmail/callback`;
  const port = new URL(req.url).port || process.env.PORT || "3100";
  return `http://127.0.0.1:${port}/api/gmail/callback`;
}

function back(query: string) {
  return new Response(null, { status: 303, headers: { Location: `/?${query}` } });
}

export async function GET(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const url = new URL(req.url);
  if (action === "google") {
    try {
      return Response.redirect(googleAuthUrl(redirectUri(req), url.searchParams.get("hint") ?? undefined), 303);
    } catch (err) {
      return back(`gmail_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
  }
  if (action === "callback") {
    const code = url.searchParams.get("code");
    if (!code) return back(`gmail_error=${encodeURIComponent(url.searchParams.get("error") === "access_denied" ? "Google sign-in was cancelled" : "Google didn't finish the sign-in")}`);
    try {
      const store = goLive();
      await finishGoogleSignIn(store, code, url.searchParams.get("state") ?? "");
      saveStoreNow(store);
      void syncGmail(store, true);
      return back("gmail=connected");
    } catch (err) {
      return back(`gmail_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
  }
  // Reading the imported mail: the Newsletters box and earlier mail in a conversation (not in /api/state).
  const before = Number(url.searchParams.get("before")) || undefined;
  if (action === "newsletters") return Response.json({ senders: newsletterSenders(gmailAccounts(), before) });
  if (action === "newsletter") {
    const account = url.searchParams.get("account") ?? "";
    if (!gmailAccounts().includes(account)) return Response.json({ error: "Unknown account" }, { status: 404 });
    return Response.json({ messages: senderMail(account, (url.searchParams.get("from") ?? "").toLowerCase(), before) });
  }
  if (action === "earlier") {
    const person = db().people.find((p) => p.id === url.searchParams.get("personId"));
    if (!person) return Response.json({ error: "Person not found" }, { status: 404 });
    if (!person.account || !gmailAccounts().includes(person.account)) return Response.json({ messages: [] });
    return Response.json({ messages: earlierMail(person.account, person.identifiers.emails, gmailAccounts(), before ?? Date.now()) });
  }
  // Labels of these messages (the owner's, Imprint's, corrections applied) and the account's label list.
  if (action === "labels") {
    const account = url.searchParams.get("account") ?? "";
    if (!gmailAccounts().includes(account)) return Response.json({ error: "Unknown account" }, { status: 404 });
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).slice(0, 200);
    return Response.json({ labels: shownLabels(account, messagesById(account, ids)), all: labelNames(account) });
  }
  return new Response("Not found", { status: 404 });
}

type Server = { host?: unknown; port?: unknown; tls?: unknown };

/** Settings typed by the owner: hosts, ports 1-65535, TLS always. */
function typedSettings(raw: unknown, email: string) {
  if (!raw) return undefined;
  const r = raw as { imap?: Server; smtp?: Server; username?: unknown };
  const server = (s: Server | undefined, what: string) => {
    const host = String(s?.host ?? "").trim().toLowerCase();
    const port = Number(s?.port);
    const tls = s?.tls === "starttls" ? "starttls" : s?.tls === "ssl" ? "ssl" : null;
    if (!/^[a-z0-9.-]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !tls) throw new Error(`Check the ${what} server, port and security`);
    return { host, port, tls: tls as Tls };
  };
  return { imap: server(r.imap, "incoming (IMAP)"), smtp: server(r.smtp, "outgoing (SMTP)"), username: String(r.username ?? "").trim() || email };
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    if (action === "discover") {
      const email = String(body.email ?? "").trim().toLowerCase();
      return Response.json({ settings: await discover(email) });
    }
    if (action === "connect") {
      const email = String(body.email ?? "").trim().toLowerCase();
      const store = goLive();
      const r = await connectAccount(store, { email, password: String(body.password ?? ""), name: body.name ? String(body.name) : undefined, settings: typedSettings(body.settings, email) });
      saveStoreNow(store);
      void syncGmail(store, true);
      return Response.json({ email: r.email, settings: r.settings });
    }
    // { email }: that account; { all: true }: every account (before wiping the inbox).
    if (action === "disconnect") {
      const accounts = gmailAccounts();
      const email = String(body.email ?? "").toLowerCase();
      const which = body.all ? accounts : accounts.filter((a) => a === email);
      if (!which.length) throw new Error(email ? `${email} is not connected` : "Say which mailbox to disconnect");
      const store = db();
      for (const a of which) await disconnectAccount(store, a);
      saveStoreNow(store);
      return Response.json({ ok: true, disconnected: which });
    }
    // A label added or removed in the app: shown at once, and a training example.
    if (action === "label") {
      const account = String(body.account ?? "");
      if (!gmailAccounts().includes(account)) throw new Error("Unknown account");
      correctInApp(account, String(body.messageId ?? ""), String(body.labelId ?? ""), !!body.present);
      return Response.json({ ok: true, labels: shownLabels(account, messagesById(account, [String(body.messageId)])) });
    }
    // Undo a Send within its 5 s window (engine/sending.ts).
    if (action === "undo") {
      const s = undoSend(db(), String(body.sendId ?? ""));
      return Response.json({ ok: true, state: s.state });
    }
    // The page's refresh: check every mailbox now instead of within 10 s.
    if (action === "refresh") {
      await syncGmail(db(), true);
      return Response.json({ ok: true });
    }
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}

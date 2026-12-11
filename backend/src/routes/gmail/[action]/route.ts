import { saveStoreNow } from "@/db/persist";
import { earlierMail, newsletterSenders, senderMail } from "@/db/gmail-db";
import { db, goLive } from "@/db/store";
import { disconnectGmail, finishGmailAuth, gmailAccounts, gmailAuthUrl } from "@/integrations/gmail";
import { syncGmail } from "@/integrations/gmail-sync";
import { undoSend } from "@/engine/sending";
import { labelNames, messagesById, shownLabels } from "@/db/labels-db";
import { correctInApp } from "@/labels/labeller";

export const dynamic = "force-dynamic";

function redirectUri(req: Request) {
  // PUBLIC_URL: the inbox's public address (register its callback with your OAuth client). Else loopback.
  const pub = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  if (pub) return `${pub}/api/gmail/callback`;
  const port = new URL(req.url).port || process.env.PORT || "3100";
  return `http://127.0.0.1:${port}/api/gmail/callback`;
}

async function finish(code: string, state: string) {
  const store = goLive();
  const email = await finishGmailAuth(store, code, state);
  // The first account is the owner's address; a second one does not replace it.
  store.owner.email ||= email;
  saveStoreNow(store);
  void syncGmail(store, true);
  return email;
}

function back(req: Request, query: string) {
  return new Response(null, { status: 303, headers: { Location: `/?${query}` } });
}

export async function GET(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const url = new URL(req.url);
  if (action === "connect") {
    try {
      return Response.redirect(gmailAuthUrl(redirectUri(req), url.searchParams.get("hint") ?? undefined), 303);
    } catch (err) {
      return back(req, `gmail_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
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
  if (action === "callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state") ?? "";
    if (!code) return back(req, `gmail_error=${encodeURIComponent(url.searchParams.get("error") === "access_denied" ? "Google sign-in was cancelled" : "Google didn't finish the sign-in")}`);
    try {
      await finish(code, state);
      return back(req, "gmail=connected");
    } catch (err) {
      return back(req, `gmail_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
  }
  return new Response("Not found", { status: 404 });
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { url?: string; email?: string; all?: boolean; sendId?: string; account?: string; messageId?: string; labelId?: string; present?: boolean };
  try {
    if (action === "callback") {
      const pasted = new URL(String(body.url ?? "").trim());
      const code = pasted.searchParams.get("code");
      if (!code) throw new Error("That address has no sign-in code. Copy the whole address from the page Google opened.");
      return Response.json({ email: await finish(code, pasted.searchParams.get("state") ?? "") });
    }
    // { email }: that account; { all: true }: every account (before wiping the inbox);
    // nothing: the only account, as before several accounts.
    if (action === "disconnect") {
      const accounts = gmailAccounts();
      const which = body.all ? accounts : body.email ? accounts.filter((a) => a === body.email!.toLowerCase()) : accounts.length === 1 ? accounts : [];
      if (!which.length) throw new Error(body.email ? `${body.email} is not connected` : "Say which Gmail account to disconnect");
      const store = db();
      for (const a of which) await disconnectGmail(store, a);
      saveStoreNow(store);
      return Response.json({ ok: true, disconnected: which });
    }
    // A label added or removed in the app: shown at once, and a training example.
    if (action === "label") {
      const b = body as { account?: string; messageId?: string; labelId?: string; present?: boolean };
      if (!b.account || !gmailAccounts().includes(b.account)) throw new Error("Unknown account");
      correctInApp(b.account, String(b.messageId ?? ""), String(b.labelId ?? ""), !!b.present);
      return Response.json({ ok: true, labels: shownLabels(b.account, messagesById(b.account, [String(b.messageId)])) });
    }
    // Undo a Send within its 5 s window (engine/sending.ts).
    if (action === "undo") {
      const store = db();
      const s = undoSend(store, String((body as { sendId?: string }).sendId ?? ""));
      return Response.json({ ok: true, state: s.state });
    }
    // The page's refresh: check every account now instead of within 10 s.
    if (action === "refresh") {
      await syncGmail(db(), true);
      return Response.json({ ok: true });
    }
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}

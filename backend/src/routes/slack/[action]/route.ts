import { saveStoreNow } from "@/db/persist";
import { db, goLive } from "@/db/store";
import { finishSlackAuth, revokeSlack, slackAuthUrl, syncSlack } from "@/integrations/slack";

export const dynamic = "force-dynamic";

function redirectUri(req: Request) {
  // PUBLIC_URL: the inbox's public address (register its callback with your OAuth client). Else loopback.
  const pub = process.env.PUBLIC_URL?.replace(/\/+$/, "");
  if (pub) return `${pub}/api/slack/callback`;
  const port = new URL(req.url).port || process.env.PORT || "3100";
  return `http://localhost:${port}/api/slack/callback`;
}

async function finish(code: string, state: string) {
  const store = goLive();
  const team = await finishSlackAuth(code, state);
  saveStoreNow(store);
  void syncSlack(store, true);
  return team;
}

function back(req: Request, query: string) {
  return new Response(null, { status: 303, headers: { Location: `/?${query}` } });
}

export async function GET(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const url = new URL(req.url);
  if (action === "connect") {
    try {
      return Response.redirect(slackAuthUrl(redirectUri(req)), 303);
    } catch (err) {
      return back(req, `slack_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
  }
  if (action === "callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state") ?? "";
    if (!code) return back(req, `slack_error=${encodeURIComponent(url.searchParams.get("error") === "access_denied" ? "Slack sign-in was cancelled" : "Slack didn't finish the sign-in")}`);
    try {
      await finish(code, state);
      return back(req, "slack=connected");
    } catch (err) {
      return back(req, `slack_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
  }
  return new Response("Not found", { status: 404 });
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { url?: string };
  try {
    if (action === "callback") {
      const pasted = new URL(String(body.url ?? "").trim());
      const code = pasted.searchParams.get("code");
      if (!code) throw new Error("That address has no sign-in code. Copy the whole address from the page Slack opened.");
      return Response.json({ team: await finish(code, pasted.searchParams.get("state") ?? "") });
    }
    if (action === "disconnect") {
      await revokeSlack(db());
      return Response.json({ ok: true });
    }
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  return Response.json({ error: "Not found" }, { status: 404 });
}

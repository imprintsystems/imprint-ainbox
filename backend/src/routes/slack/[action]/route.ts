import { saveStoreNow } from "@/db/persist";
import { db, goLive } from "@/db/store";
import { finishSlackAuth, revokeSlack, slackAuthUrl, slackViaRelay, syncSlack } from "@/integrations/slack";

export const dynamic = "force-dynamic";

function redirectUri(req: Request) {
  // The desktop app: Imprint's Slack app, back through Imprint's relay (integrations/slack.ts).
  if (process.env.SLACK_REDIRECT_URI) return process.env.SLACK_REDIRECT_URI;
  // PUBLIC_URL: the inbox's public address (register its callback with your own Slack app). Else loopback.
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

/** Through the relay the sign-in ended in the owner's browser, not in the app: say so there. */
function page(ok: boolean, text: string) {
  const esc = text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Imprint</title><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0b;color:#f2f2f0;font:16px/1.5 -apple-system,system-ui,sans-serif;text-align:center"><div style="max-width:360px;padding:24px"><h1 style="font-size:20px;margin:0 0 8px">${ok ? "Slack is connected" : "Slack isn't connected"}</h1><p style="color:#a3a3ab;margin:0">${esc}</p></div></body>`,
    { status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export async function GET(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const url = new URL(req.url);
  if (action === "connect") {
    try {
      // Through the relay: the page opens Slack in the owner's browser itself (?json=1 gives the address).
      const target = slackAuthUrl(redirectUri(req), slackViaRelay() ? `l${new URL(req.url).port || process.env.PORT || ""}-` : "");
      if (url.searchParams.get("json") === "1") return Response.json({ url: target });
      return Response.redirect(target, 303);
    } catch (err) {
      return back(req, `slack_error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
  }
  if (action === "callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state") ?? "";
    const relay = slackViaRelay();
    if (!code) {
      const why = url.searchParams.get("error") === "access_denied" ? "Slack sign-in was cancelled" : "Slack didn't finish the sign-in";
      return relay ? page(false, `${why}. Try again from Imprint.`) : back(req, `slack_error=${encodeURIComponent(why)}`);
    }
    try {
      const team = await finish(code, state);
      return relay ? page(true, `${team} is connected. You can close this tab and go back to Imprint.`) : back(req, "slack=connected");
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      return relay ? page(false, why) : back(req, `slack_error=${encodeURIComponent(why)}`);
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

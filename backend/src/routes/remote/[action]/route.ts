import { giveEmail, newKey, remoteAvailable, remoteView, seenAlerts, setCode, skipAccount, startLink, startSignup, turnOff } from "@/remote/remote";

// Memory → Account → Your phone (desktop app's own inbox only; never reachable from the phone itself).
//   GET  /api/remote/state
//   POST /api/remote/signup      first launch: create the account (returns the link to open; the computer isn't linked)
//   POST /api/remote/skip        first launch: no account
//   POST /api/remote/email       { email }  first launch, after skipping: an email for our news, or "" for none
//   POST /api/remote/link        start linking this computer to the account (returns the link to open)
//   POST /api/remote/code        { code }  set or change the 6-digit pairing code
//   POST /api/remote/seen        the owner saw the wrong-code warnings
//   POST /api/remote/new-key     sign every phone out (they pair again with the code)
//   POST /api/remote/off         turn phone access off
export async function GET(_req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (action !== "state") return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(remoteView());
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!remoteAvailable()) return Response.json({ error: "Phone access is for the desktop app's inbox" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { code?: unknown; email?: unknown };
  try {
    if (action === "link") return Response.json(await startLink());
    if (action === "signup") return Response.json(await startSignup());
    if (action === "skip") skipAccount();
    else if (action === "email") await giveEmail(String(body.email ?? ""));
    else if (action === "code") await setCode(String(body.code ?? ""));
    else if (action === "seen") seenAlerts();
    else if (action === "new-key") await newKey();
    else if (action === "off") await turnOff();
    else return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(remoteView());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}

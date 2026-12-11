import { newKey, remoteAvailable, remoteView, setPassword, startLink, turnOff } from "@/remote/remote";

// Memory → Account → Your phone (desktop app's own inbox only; never reachable from the phone itself).
//   GET  /api/remote/state
//   POST /api/remote/link        start linking this computer to the account (returns the link to open)
//   POST /api/remote/password    { password }  set or change the inbox password
//   POST /api/remote/new-key     sign every phone out (they type the password again)
//   POST /api/remote/off         turn phone access off
export async function GET(_req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (action !== "state") return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(remoteView());
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!remoteAvailable()) return Response.json({ error: "Phone access is for the desktop app's inbox" }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { password?: unknown };
  try {
    if (action === "link") return Response.json(await startLink());
    if (action === "password") await setPassword(String(body.password ?? ""));
    else if (action === "new-key") await newKey();
    else if (action === "off") await turnOff();
    else return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(remoteView());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}

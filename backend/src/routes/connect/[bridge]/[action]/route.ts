import { db } from "@/db/store";
import { cancelLogin, connectLinkedIn, disconnect, loginView, startWhatsApp } from "@/bridges/login";
import { respond } from "../../../http";

// POST /api/connect/whatsapp/start   -> QR code in state.bridges.whatsapp (poll /api/state or GET status)
// POST /api/connect/linkedin/start   { curl }  -> cookies from a pasted "Copy as cURL"
// POST /api/connect/<bridge>/cancel | disconnect
// GET  /api/connect/<bridge>/status  -> { state, qr?, name?, error? } (light, for polling the QR)
type Ctx = { params: Promise<{ bridge: string; action: string }> };

function bridgeOf(v: string) {
  if (v === "whatsapp" || v === "linkedin") return v;
  throw new Error(`Unknown app ${v}`);
}

export async function GET(_req: Request, ctx: Ctx) {
  const { bridge, action } = await ctx.params;
  if (action !== "status") return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(loginView(bridgeOf(bridge)));
}

export async function POST(req: Request, ctx: Ctx) {
  const { bridge: raw, action } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { curl?: string };
  return respond(async () => {
    const store = db();
    const bridge = bridgeOf(raw);
    switch (action) {
      case "start":
        if (bridge === "whatsapp") return { login: startWhatsApp(store) };
        if (!body.curl?.trim()) throw new Error("Paste the copied request from linkedin.com");
        return { login: await connectLinkedIn(store, body.curl) };
      case "cancel":
        cancelLogin(bridge);
        return { login: loginView(bridge) };
      case "disconnect":
        await disconnect(store, bridge);
        return;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  });
}

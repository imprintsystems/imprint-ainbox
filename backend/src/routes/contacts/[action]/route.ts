import { db } from "@/db/store";
import { searchContacts, startChat } from "@/bridges/contacts";
import { respond } from "../../http";

// GET  /api/contacts/search?q=ana        -> { contacts: [{ network, id, name, detail?, personId? }] }
// POST /api/contacts/start { network, id, name } -> { personId } (+ state); opens the chat, sends nothing
type Ctx = { params: Promise<{ action: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { action } = await ctx.params;
  if (action !== "search") return Response.json({ error: "Not found" }, { status: 404 });
  const q = new URL(req.url).searchParams.get("q") ?? "";
  try {
    return Response.json({ contacts: await searchContacts(db(), q) });
  } catch (e) {
    return Response.json({ contacts: [], error: (e as Error).message });
  }
}

export async function POST(req: Request, ctx: Ctx) {
  const { action } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { network?: string; id?: string; name?: string };
  return respond(async () => {
    if (action !== "start") throw new Error(`Unknown action ${action}`);
    if (body.network !== "whatsapp" && body.network !== "linkedin") throw new Error("Pick WhatsApp or LinkedIn");
    if (!body.id) throw new Error("Which contact?");
    const person = await startChat(db(), body.network, body.id, body.name ?? "");
    return { personId: person.id };
  });
}

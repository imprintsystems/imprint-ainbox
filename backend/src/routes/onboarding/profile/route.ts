import { saveStore } from "@/db/persist";
import { db, log } from "@/db/store";
import type { Role } from "@/engine/types";
import { snapshot } from "@/engine/view";
import { resortOpen } from "@/integrations/pipeline";

export const dynamic = "force-dynamic";

const ROLES: Role[] = ["investor", "founder", "gtm"];

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { name?: unknown; role?: unknown; plain?: unknown; done?: unknown; company?: unknown; about?: unknown };
  const store = db();
  if (typeof body.name === "string" && body.name.trim()) store.owner.name = body.name.trim().slice(0, 60);
  if (ROLES.includes(body.role as Role)) store.owner.role = body.role as Role;
  // The company the owner writes for (empty: "just me"). Drafts read both; facts not in them become a [gap].
  if (typeof body.company === "string") store.owner.company = body.company.trim().slice(0, 80);
  if (typeof body.about === "string") store.owner.profileMd = body.about.trim().slice(0, 1500);
  const wasPlain = !!store.owner.plain;
  if (typeof body.plain === "boolean") store.owner.plain = body.plain;
  if (wasPlain && !store.owner.plain) void resortOpen(store).catch((e: Error) => log(store, "guard_block", `Sorting failed: ${e.message}`));
  if (body.done === true) {
    if (!store.chatRoutes) return Response.json({ error: "Connect at least one account first" }, { status: 400 });
    store.onboarded = true;
  }
  saveStore(store);
  return Response.json({ state: snapshot(store) });
}

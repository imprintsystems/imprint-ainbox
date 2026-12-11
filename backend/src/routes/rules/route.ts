import { db, id, now } from "@/db/store";
import type { Channel, Lens } from "@/engine/types";
import { refreshOpenDrafts } from "@/engine/precedents";
import { respond } from "../http";

export async function POST(req: Request) {
  const body = await req.json();
  return respond(() => {
    const store = db();
    // A rule written by hand (the demo inbox seeds Sam's): how the owner writes, for one side of life.
    if (body.kind === "lens" && body.op === "create") {
      const title = String(body.title ?? "").trim().slice(0, 60);
      const instruction = String(body.instruction ?? "").trim().slice(0, 300);
      if (!title || !instruction) throw new Error("A rule needs a title and what to do");
      const scope = body.scope === "personal" ? "personal" : "work";
      const t = now(store);
      const o = body.origin as { person?: string; channel?: string; before?: string; after?: string } | undefined;
      const lens: Lens = {
        id: id("lens"),
        scope,
        domain: "tone",
        ruleKey: `own_${title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_")}`,
        title,
        instruction,
        sourceLabel: o?.person ? `per your edit for ${o.person.split(" ")[0]}` : "written by you",
        confidence: 0.8,
        shareableWithTeam: false,
        active: true,
        updatedAt: t,
        ...(o?.before && o.after ? { origin: { person: String(o.person ?? ""), channel: o.channel as Channel | undefined, before: o.before.slice(0, 600), after: o.after.slice(0, 600), at: t } } : {}),
      };
      store.lenses.unshift(lens);
      refreshOpenDrafts(store, scope);
      return { lens: { id: lens.id } };
    }
    if (body.kind === "lens") {
      const lens = store.lenses.find((l) => l.id === body.id);
      if (!lens) throw new Error("Lens not found");
      if (body.op === "delete") store.lenses = store.lenses.filter((l) => l.id !== lens.id);
      if (body.op === "toggle") lens.active = !lens.active;
      if (body.op === "edit") {
        lens.title = String(body.title ?? lens.title);
        lens.instruction = String(body.instruction ?? lens.instruction);
        lens.updatedAt = now(store);
      }
      refreshOpenDrafts(store, lens.scope);
    }
    if (body.kind === "never" && body.op === "delete") store.neverRules = store.neverRules.filter((r) => r.id !== body.id);
  });
}

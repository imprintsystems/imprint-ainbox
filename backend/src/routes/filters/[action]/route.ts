import { db } from "@/db/store";
import { deleteFilter, saveFilter, updateFilter } from "@/engine/filters";
import { respond } from "../../http";

// Saved filters (the sidebar's boxes): save { name, filter }, update { id, name?, filter? }, delete { id }.
export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  return respond(() => {
    const store = db();
    switch (action) {
      case "save":
        return { savedFilter: saveFilter(store, body.name, body.filter) };
      case "update":
        return { savedFilter: updateFilter(store, body.id, { name: body.name, filter: body.filter }) };
      case "delete":
        deleteFilter(store, body.id);
        return;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  });
}

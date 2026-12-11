import { db } from "@/db/store";
import { createLabel, deleteLabel, renameLabel } from "@/engine/labels";
import { respond } from "../../http";

// The owner's own labels: create { name }, rename { id, name }, delete { id }.
export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  return respond(() => {
    const store = db();
    switch (action) {
      case "create":
        return { label: createLabel(store, body.name) };
      case "rename":
        return { label: renameLabel(store, body.id, body.name) };
      case "delete":
        deleteLabel(store, body.id);
        return;
      default:
        throw new Error(`Unknown action ${action}`);
    }
  });
}

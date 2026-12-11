import { db } from "@/db/store";
import { closeFollowup } from "@/engine/followups";
import { respond } from "../../../http";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  return respond(() => {
    if (action !== "done") throw new Error(`Unknown action ${action}`);
    closeFollowup(db(), id);
  });
}

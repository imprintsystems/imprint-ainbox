import { db } from "@/db/store";
import { undoReceipt } from "@/engine/executor";
import { askAgain } from "@/engine/shadow";
import { respond } from "../../../http";

export async function POST(_req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  return respond(() => {
    const store = db();
    const r = store.receipts.find((x) => x.id === id);
    if (!r) throw new Error("Receipt not found");
    const person = store.people.find((p) => p.id === r.personId);
    if (action === "undo") undoReceipt(store, id);
    else if (action === "ask-again" && person) askAgain(store, r.patternKey, person.scope);
    else throw new Error(`Unknown action ${action}`);
  });
}

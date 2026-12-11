import { FirewallError, Gate2Error } from "@/db/guards";
import { saveStore } from "@/db/persist";
import { db } from "@/db/store";
import { settle } from "@/engine/executor";
import { snapshot } from "@/engine/view";

export async function respond(work: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void) {
  try {
    const extra = (await work()) ?? {};
    await settle();
    saveStore(db());
    return Response.json({ ...extra, state: snapshot(db()) });
  } catch (err) {
    const status = err instanceof FirewallError || err instanceof Gate2Error ? 403 : 400;
    return Response.json({ error: err instanceof Error ? err.message : String(err), state: snapshot(db()) }, { status });
  }
}

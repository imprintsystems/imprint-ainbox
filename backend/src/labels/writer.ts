// Puts labels on mail in Gmail: Imprint's labels and the owner's corrections in the app (label_writes).
// Gmail accounts only (labels over IMAP, mail/labels.ts); only the owner's own labels (the guard checks
// every write). Runs after each mail check, a few at a time.
import { log } from "@/db/store";
import { pendingWrites, writeDone } from "@/db/labels-db";
import type { Store } from "@/engine/types";
import { labelWriter } from "@/mail/labels";

const PER_RUN = 20;
const MAX_ATTEMPTS = 5;
const running = new Set<string>();

export async function flushLabelWrites(store: Store, account: string): Promise<number> {
  if (running.has(account)) return 0;
  const todo = pendingWrites(account, PER_RUN);
  if (!todo.length) return 0;
  running.add(account);
  let written = 0;
  let w: Awaited<ReturnType<typeof labelWriter>> = null;
  try {
    w = await labelWriter(store, account);
    if (!w) return 0;
    for (const x of todo) {
      try {
        const r = await w.write(x.id, x.labelId, x.present);
        writeDone(account, x, r);
        if (r === "written") written++;
      } catch (e) {
        log(store, "guard_block", `Labels (${account}): ${e instanceof Error ? e.message : String(e)}`);
        writeDone(account, x, x.attempts + 1 >= MAX_ATTEMPTS ? "failed" : "pending");
      }
    }
  } finally {
    await w?.close().catch(() => undefined);
    running.delete(account);
  }
  if (written) log(store, "ingest", `Labels (${account}): ${written} label change${written === 1 ? "" : "s"} written to Gmail`);
  return written;
}

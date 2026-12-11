// Puts labels on mail in Gmail: Imprint's labels and the owner's corrections in the app (label_writes).
// Only for accounts that granted gmail.modify; only the owner's own labels (the guard checks every call).
// Runs after each 10 s change check, a few at a time (messages.modify costs 5 quota units).
import { getAccount } from "@/db/gmail-db";
import { log } from "@/db/store";
import { pendingWrites, writeDone } from "@/db/labels-db";
import type { Store } from "@/engine/types";
import { canLabel, gmailApi, GmailError } from "@/integrations/gmail";

const PER_RUN = 20;
const MAX_ATTEMPTS = 5;
const running = new Set<string>();

export async function flushLabelWrites(store: Store, account: string): Promise<number> {
  const acc = getAccount(account);
  if (!acc || acc.expired || !canLabel(acc.scopes) || running.has(account)) return 0;
  running.add(account);
  let written = 0;
  try {
    for (const w of pendingWrites(account, PER_RUN)) {
      const body = w.present ? { addLabelIds: [w.labelId] } : { removeLabelIds: [w.labelId] };
      try {
        await gmailApi(store, account, "POST", `users/me/messages/${encodeURIComponent(w.id)}/modify`, body);
        writeDone(account, w, "written");
        written++;
      } catch (e) {
        if (e instanceof GmailError && (e.status === 404 || e.status === 400)) {
          // The mail or the label is gone in Gmail: nothing left to label.
          writeDone(account, w, "gone");
          continue;
        }
        const slowDown = e instanceof GmailError && (e.status === 429 || (e.status === 403 && /rate|quota|limit/i.test(e.reason ?? "")));
        if (slowDown) break; // try again after the next change check
        if (e instanceof GmailError && e.status === 403) {
          log(store, "guard_block", `Labels (${account}): Gmail refused to label mail (${e.reason ?? e.message}); connect the account again to allow labels`);
          break;
        }
        writeDone(account, w, w.attempts + 1 >= MAX_ATTEMPTS ? "failed" : "pending");
      }
    }
  } finally {
    running.delete(account);
  }
  if (written) log(store, "ingest", `Labels (${account}): ${written} label change${written === 1 ? "" : "s"} written to Gmail`);
  return written;
}

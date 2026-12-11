// Gmail's labels over IMAP: each of the owner's labels is a folder in IMAP's list, and on a message
// they are X-GM-LABELS (read in mail/sync.ts, written here). Only for Gmail; other providers have no
// learned labels for now.
import type { ImapFlow } from "imapflow";
import { getAccount, locationsOf, type MailAccount } from "@/db/gmail-db";
import { assertMailAction } from "@/db/guards";
import type { Store } from "@/engine/types";
import { credentialsFor } from "./accounts";
import { connect } from "./imap";

export const labelName = (labelId: string) => labelId.replace(/^Label_/, "");

/** The owner's own labels: folders that are neither Gmail's system ones nor INBOX. */
export async function gmailLabelNames(acc: MailAccount): Promise<{ id: string; name: string }[]> {
  const c = await connect(acc.imap, await credentialsFor(acc), true, `labels-${acc.email}`);
  try {
    const list = await c.list();
    const system = list.find((f) => f.specialUse === "\\All")?.path.split(f0(list))[0];
    return list
      .filter((f) => !f.specialUse && f.path.toUpperCase() !== "INBOX" && !(system && f.path.startsWith(`${system}${f.delimiter}`)) && f.path !== system && !f.flags.has("\\Noselect"))
      .map((f) => ({ id: `Label_${f.path}`, name: f.path }));
  } finally {
    await c.logout().catch(() => c.close());
  }
}

/** The delimiter of the first folder that has one ("/" on Gmail). */
const f0 = (list: { delimiter: string }[]) => list.find((f) => f.delimiter)?.delimiter ?? "/";

export interface LabelWriter {
  write(id: string, labelId: string, present: boolean): Promise<"written" | "gone">;
  close(): Promise<void>;
}

/** One connection for a batch of label changes on one Gmail account, in All Mail. */
export async function labelWriter(store: Store, account: string): Promise<LabelWriter | null> {
  const acc = getAccount(account);
  if (!acc || acc.provider !== "gmail") return null;
  const c: ImapFlow = await connect(acc.imap, await credentialsFor(acc), true, `label-writes-${account}`);
  const all = (await c.list()).find((f) => f.specialUse === "\\All");
  if (!all) {
    await c.logout().catch(() => c.close());
    return null;
  }
  const lock = await c.getMailboxLock(all.path);
  return {
    async write(id, labelId, present) {
      assertMailAction(store, { kind: "label", account, labels: [labelId] });
      const where = locationsOf(account, id).find((l) => l.path === all.path);
      if (!where) return "gone";
      const ok = present ? await c.messageFlagsAdd(String(where.uid), [labelName(labelId)], { uid: true, useLabels: true }) : await c.messageFlagsRemove(String(where.uid), [labelName(labelId)], { uid: true, useLabels: true });
      return ok ? "written" : "gone";
    },
    async close() {
      lock.release();
      await c.logout().catch(() => c.close());
    },
  };
}

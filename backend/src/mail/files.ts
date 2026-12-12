// An email's attachment, read from the mailbox when the owner opens it (the import keeps text only).
import { attachmentOf, getAccount, locationsOf } from "@/db/gmail-db";
import { credentialsFor } from "./accounts";
import { connect } from "./imap";

/** Attachments bigger than this are not read (Gmail's own limit is 25 MB). */
const MAX_BYTES = 50 * 1024 * 1024;

export async function mailFile(account: string, id: string, part: string): Promise<{ bytes: Buffer; mime: string; name?: string }> {
  const acc = getAccount(account);
  const file = attachmentOf(account, id, part);
  if (!acc || !file) throw new Error("File not found");
  const where = locationsOf(account, id);
  if (!where.length) throw new Error("This email isn't in the mailbox any more");
  const c = await connect(acc.imap, await credentialsFor(acc), acc.provider === "gmail", `file-${account}`);
  try {
    for (const loc of where) {
      const lock = await c.getMailboxLock(loc.path, { readOnly: true }).catch(() => null);
      if (!lock) continue;
      try {
        const d = await c.download(String(loc.uid), part, { uid: true, maxBytes: MAX_BYTES, decodeText: false });
        if (!d.content) continue;
        const chunks: Buffer[] = [];
        for await (const chunk of d.content) chunks.push(chunk as Buffer);
        return { bytes: Buffer.concat(chunks), mime: file.mime, name: file.name };
      } finally {
        lock.release();
      }
    }
  } finally {
    await c.logout().catch(() => c.close());
  }
  throw new Error("This email isn't in the mailbox any more");
}

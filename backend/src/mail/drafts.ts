// Drafts in the mailbox and sending them.
// A draft is saved in the account's Drafts folder (so it shows in the owner's other mail apps too),
// replacing Imprint's previous draft for that conversation. Its id is the Message-ID Imprint gave it,
// so it is found again even if the server renumbered it.
// Sending (engine/sending.ts, after the Undo window): the draft as saved is read back, sent over
// SMTP from its account, a copy goes to Sent (Gmail makes its own), and the draft is deleted.
// Every write passes assertMailAction (db/guards.ts).
import { randomBytes } from "node:crypto";
import type { ImapFlow, ListResponse } from "imapflow";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { getAccount, type MailAccount } from "@/db/gmail-db";
import { assertMailAction } from "@/db/guards";
import { log } from "@/db/store";
import type { GmailThread, MessagePayload, Store } from "@/engine/types";
import { credentialsFor, gmailAccounts, gmailThreadFor, replySubject, threadKey } from "./accounts";
import { connect } from "./imap";
import { smtpTransport, explainSmtpError } from "./smtp";

export class MailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailError";
  }
}

async function open(acc: MailAccount): Promise<ImapFlow> {
  return connect(acc.imap, await credentialsFor(acc), acc.provider === "gmail", `drafts-${acc.email}`);
}

async function special(c: ImapFlow, use: "\\Drafts" | "\\Sent"): Promise<ListResponse | undefined> {
  const list = await c.list();
  return list.find((f) => f.specialUse === use) ?? list.find((f) => f.path.toLowerCase() === (use === "\\Drafts" ? "drafts" : "sent"));
}

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1);

/** The message as it is saved and sent: plain text, threaded on the conversation it answers. */
export async function composeMime(p: MessagePayload, from: { name: string; email: string }, ref: GmailThread | undefined, messageId: string): Promise<Buffer> {
  const mail = new MailComposer({
    from: { name: from.name, address: from.email },
    to: p.to,
    subject: p.subject ?? replySubject(ref?.subject),
    text: p.body,
    messageId,
    date: new Date(),
    ...(ref?.messageId ? { inReplyTo: ref.messageId } : {}),
    ...(ref?.references ? { references: ref.references } : {}),
  });
  return mail.compile().build();
}

/** The UID of Imprint's draft with this Message-ID in the open Drafts folder. */
async function findDraft(c: ImapFlow, messageId: string): Promise<number | undefined> {
  const hits = (await c.search({ header: { "message-id": messageId } }, { uid: true })) || [];
  return hits[hits.length - 1];
}

/**
 * Saved in the person's own account (`personAccount`), or else the one their latest thread is in, from
 * that address; mail to someone new goes in the first account.
 */
export async function saveGmailDraft(store: Store, p: MessagePayload, personAccount?: string): Promise<{ draftId: string; account: string }> {
  const to = p.to.toLowerCase();
  const own = personAccount && gmailAccounts().includes(personAccount) ? personAccount : undefined;
  const ref = gmailThreadFor(store, to, own);
  const account = own ?? ref?.account ?? gmailAccounts()[0];
  const acc = account ? getAccount(account) : null;
  if (!acc) throw new MailError("No mailbox is connected");
  const draftId = `<${randomBytes(12).toString("hex")}@${domainOf(acc.email)}>`;
  const raw = await composeMime(p, { name: acc.name, email: acc.email }, ref, draftId);
  const c = await open(acc);
  try {
    const drafts = await special(c, "\\Drafts");
    if (!drafts) throw new MailError(`${acc.email} has no Drafts folder`);
    assertMailAction(store, { kind: "save-draft", account: acc.email });
    await c.append(drafts.path, raw, ["\\Draft", "\\Seen"]);
    if (ref?.draftId) await deleteDraftIn(c, store, drafts.path, acc.email, ref.draftId).catch(() => undefined);
  } finally {
    await c.logout().catch(() => c.close());
  }
  const key = ref?.key ?? threadKey(account, to);
  const { key: _k, ...kept } = ref ?? { key, threadId: "", subject: p.subject ?? "" };
  store.gmailThreads = { ...store.gmailThreads, [key]: { ...kept, account, draftId } };
  log(store, "execute", `${ref?.draftId ? "Updated" : "Saved"} a draft to ${to} in ${account}'s Drafts`);
  return { draftId, account };
}

async function deleteDraftIn(c: ImapFlow, store: Store, path: string, account: string, draftId: string) {
  assertMailAction(store, { kind: "delete-draft", account, draftId });
  const lock = await c.getMailboxLock(path);
  try {
    const uid = await findDraft(c, draftId);
    if (uid) await c.messageDelete(String(uid), { uid: true });
  } finally {
    lock.release();
  }
}

/**
 * Send Imprint's draft `draftId` from `account`: only once the owner's Send is due (the guard checks).
 * Read back as saved, sent over SMTP, copied to Sent (not on Gmail: it keeps its own), draft deleted.
 */
export async function sendDraft(store: Store, account: string, draftId: string, to: string): Promise<void> {
  const acc = getAccount(account);
  if (!acc) throw new MailError(`${account} is not connected`);
  const c = await open(acc);
  try {
    const drafts = await special(c, "\\Drafts");
    if (!drafts) throw new MailError(`${acc.email} has no Drafts folder`);
    let raw: Buffer | undefined;
    const lock = await c.getMailboxLock(drafts.path);
    try {
      const uid = await findDraft(c, draftId);
      if (!uid) throw new MailError("The draft is no longer in Drafts (deleted in another mail app?)");
      const m = await c.fetchOne(String(uid), { source: true }, { uid: true });
      raw = m ? m.source : undefined;
    } finally {
      lock.release();
    }
    if (!raw) throw new MailError("The draft couldn't be read back");
    assertMailAction(store, { kind: "send", account, draftId });
    const t = smtpTransport(acc.smtp, await credentialsFor(acc));
    try {
      await t.sendMail({ envelope: { from: acc.email, to: to.split(",").map((x) => x.trim()).filter(Boolean) }, raw });
    } catch (e) {
      throw explainSmtpError(e, acc.smtp.host, acc.provider === "gmail");
    } finally {
      t.close();
    }
    // It went out: from here on, nothing may throw as if it hadn't.
    try {
      if (acc.provider !== "gmail") {
        const sent = await special(c, "\\Sent");
        if (sent) {
          assertMailAction(store, { kind: "copy-to-sent", account, draftId });
          await c.append(sent.path, raw, ["\\Seen"]);
        }
      }
      await deleteDraftIn(c, store, drafts.path, account, draftId);
    } catch (e) {
      log(store, "guard_block", `Sent to ${to}, but tidying up the mailbox failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  } finally {
    await c.logout().catch(() => c.close());
  }
}

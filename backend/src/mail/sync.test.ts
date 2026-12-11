// The parts of reading a mailbox that differ for Gmail, without a Gmail server: which folders are read,
// and how a fetched Gmail message (X-GM-MSGID, X-GM-THRID, X-GM-LABELS, its tab) is kept.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchMessageObject, ListResponse } from "imapflow";
import { afterAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "imprint-sync-unit-"));
process.env.DATA_DIR = dir;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const { readable, toStored } = await import("./sync");
const gdb = await import("@/db/gmail-db");

const folder = (path: string, specialUse?: string, flags: string[] = []) => ({ path, specialUse, flags: new Set(flags), delimiter: "/", name: path, pathAsListed: path, parentPath: "", parent: [], listed: true, subscribed: true }) as unknown as ListResponse;
const LIST = [folder("INBOX", "\\Inbox"), folder("[Gmail]", undefined, ["\\Noselect"]), folder("[Gmail]/All Mail", "\\All"), folder("[Gmail]/Sent Mail", "\\Sent"), folder("[Gmail]/Drafts", "\\Drafts"), folder("[Gmail]/Spam", "\\Junk"), folder("[Gmail]/Trash", "\\Trash"), folder("Clients"), folder("Archive", "\\Archive")];

describe("which folders are read", () => {
  it("Gmail: All Mail only (every message once, whatever its labels)", () => {
    expect(readable(LIST, true).map((f) => f.path)).toEqual(["[Gmail]/All Mail"]);
  });

  it("other providers: Inbox first, then Sent, then the rest; never Trash, Spam, Drafts or a virtual All", () => {
    expect(readable(LIST, false).map((f) => f.path)).toEqual(["INBOX", "[Gmail]/Sent Mail", "Archive", "Clients"]);
  });
});

describe("a fetched Gmail message", () => {
  const acc = { email: "ana@gmail.com", name: "Ana", provider: "gmail", auth: "password", username: "ana@gmail.com", secret: "x", imap: { host: "imap.gmail.com", port: 993, tls: "ssl" }, smtp: { host: "smtp.gmail.com", port: 465, tls: "ssl" }, connectedAt: 0, expired: false, importDone: false, imported: 0 } as const;
  const msg = (over: Partial<FetchMessageObject>) =>
    ({
      seq: 1,
      uid: 42,
      emailId: "1789001",
      threadId: "1789000",
      labels: new Set(["\\Inbox", "Clients/2026"]),
      flags: new Set(["\\Seen"]),
      envelope: { date: new Date("2026-12-10T10:00:00Z"), subject: "Pilot", messageId: "<p1@x.io>", from: [{ name: "Bob", address: "Bob@X.io" }], to: [{ address: "ana@gmail.com" }], cc: [] },
      headers: Buffer.from("References: <p0@x.io>\r\n\r\n"),
      ...over,
    }) as FetchMessageObject;

  it("keeps Gmail's own ids, its labels and the thread a reply goes on", () => {
    const m = toStored(acc as never, folder("[Gmail]/All Mail", "\\All"), "1", msg({}), "Can we meet?", [], true);
    expect(m).toMatchObject({ id: "1789001", threadId: "1789000", from: "bob@x.io", fromName: "Bob", subject: "Pilot", text: "Can we meet?", refs: "<p0@x.io>", bulk: null });
    expect(m.labels.sort()).toEqual(["INBOX", "Label_Clients/2026"]);
  });

  it("a message in Gmail's Promotions tab is bulk; a Gmail draft keeps no text", () => {
    expect(toStored(acc as never, folder("[Gmail]/All Mail", "\\All"), "1", msg({}), "50% off", ["CATEGORY_PROMOTIONS"], true).bulk).toBe("Promotions");
    const d = toStored(acc as never, folder("[Gmail]/All Mail", "\\All"), "1", msg({ labels: new Set(["\\Draft"]) }), "half written", [], true);
    expect(d.labels).toContain("DRAFT");
    expect(d.text).toBe("");
  });

  it("other providers: no Gmail ids even if the server sent some, the id comes from Message-ID", () => {
    const m = toStored({ ...acc, provider: "imap" } as never, folder("INBOX", "\\Inbox"), "7", msg({}), "hi", [], false);
    expect(m.id).toMatch(/^m-/);
    expect(m.threadId).toMatch(/^t-/);
    expect(m.labels).toEqual(["INBOX"]);
    expect(gdb.gmailDbAvailable()).toBe(true);
  });
});

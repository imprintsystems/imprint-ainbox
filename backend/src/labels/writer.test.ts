import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "imprint-label-writes-"));
process.env.DATA_DIR = dir;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Fake IMAP label writer (mail/labels.ts): records each write; `answer` says what the server did.
const calls: { path: string; body: unknown }[] = [];
let answer: (id: string) => "written" | "gone" | "error" = () => "written";
vi.mock("@/mail/labels", () => ({
  labelName: (l: string) => l.replace(/^Label_/, ""),
  gmailLabelNames: async () => [],
  labelWriter: async (_store: unknown, account: string) => {
    const gdb = await import("@/db/gmail-db");
    if (gdb.getAccount(account)?.provider !== "gmail") return null;
    return {
      async write(id: string, labelId: string, present: boolean) {
        const r = answer(id);
        if (r === "error") throw new Error("NO [THROTTLED]");
        calls.push({ path: id, body: present ? { addLabelIds: [labelId] } : { removeLabelIds: [labelId] } });
        return r;
      },
      async close() {},
    };
  },
}));

const gdb = await import("@/db/gmail-db");
const ldb = await import("@/db/labels-db");
const L = await import("./labeller");
const { flushLabelWrites } = await import("./writer");
const { assertMailAction } = await import("@/db/guards");
const { gmailStatus } = await import("@/mail/accounts");
const { liveStore } = await import("@/db/store");

const ACC = "erik@lund.example";
const NOPE = "perso@gmail.com";
const server = (host: string) => ({ host, port: 993, tls: "ssl" as const });
const account = (email: string, provider: "gmail" | "imap") => gdb.upsertAccount({ email, name: "Erik", provider, auth: "password", username: email, secret: "pw", imap: server("imap.x"), smtp: server("smtp.x") });
const store = liveStore();
const msg = (account: string, id: string, labels: string[]) => ({ account, id, threadId: `t${id}`, at: Date.now(), from: "a@x.io", to: [account], cc: [], subject: id, labels, snippet: "", text: id, bulk: null });

beforeEach(() => {
  gdb.resetSyncForTests();
  for (const a of gdb.listAccounts()) gdb.removeAccount(a.email);
  account(ACC, "gmail");
  account(NOPE, "imap");
  for (const a of [ACC, NOPE]) ldb.setLabelNames(a, [{ id: "Label_inv", name: "Invoices" }, { id: "Label_trip", name: "Trips" }]);
  gdb.saveMessages([msg(ACC, "m1", ["INBOX"]), msg(ACC, "m2", ["INBOX", "Label_trip"]), msg(ACC, "gone", ["INBOX"]), msg(NOPE, "p1", ["INBOX"])]);
  calls.length = 0;
  answer = () => "written";
});

describe("the guard: only the owner's own labels", () => {
  const ok = (labels: string[]) => () => assertMailAction(store, { kind: "label", account: ACC, labels });
  it("allows the owner's labels (Label_…)", () => {
    expect(ok(["Label_inv"])).not.toThrow();
    expect(ok(["Label_Clients/2026 deals"])).not.toThrow();
  });
  it.each([
    ["Inbox (archiving)", ["INBOX"]],
    ["Gmail's system labels", ["\\Inbox"]],
    ["unread", ["UNREAD"]],
    ["trash", ["TRASH"]],
    ["nothing to change", []],
    ["a mix", ["Label_inv", "SPAM"]],
  ])("blocks %s", (_n, labels) => {
    expect(ok(labels)).toThrow(/approval/);
  });
});

describe("writing labels to Gmail", () => {
  it("Imprint's labels and the owner's in-app corrections go to Gmail; the account says it can label", async () => {
    ldb.addAuto(ACC, "m1", "Label_inv", 0.93, "model");
    L.correctInApp(ACC, "m2", "Label_trip", false);
    expect(await flushLabelWrites(store, ACC)).toBe(2);
    expect(calls).toEqual([
      { path: "m1", body: { addLabelIds: ["Label_inv"] } },
      { path: "m2", body: { removeLabelIds: ["Label_trip"] } },
    ]);
    expect(ldb.writeCounts(ACC)).toEqual({ pending: 0, failed: 0, written: 2 });
    expect(gmailStatus().accounts.map((a) => [a.email, a.canLabel])).toEqual([[ACC, true], [NOPE, false]]);
  });

  it("a mailbox that isn't Gmail keeps its labels in the app (nothing written)", async () => {
    ldb.addAuto(NOPE, "p1", "Label_inv", 0.9, "model");
    expect(await flushLabelWrites(store, NOPE)).toBe(0);
    expect(calls).toEqual([]);
    expect(ldb.writeCounts(NOPE).pending).toBe(1);
  });

  it("the newest decision wins: a correction replaces Imprint's pending label", async () => {
    ldb.addAuto(ACC, "m1", "Label_inv", 0.9, "model");
    L.correctInApp(ACC, "m1", "Label_inv", false);
    await flushLabelWrites(store, ACC);
    expect(calls).toEqual([{ path: "m1", body: { removeLabelIds: ["Label_inv"] } }]);
  });

  it("gone mail is dropped; a refused write stays for the next check", async () => {
    ldb.addAuto(ACC, "gone", "Label_inv", 0.9, "model");
    answer = (id) => (id === "gone" ? "gone" : "written");
    await flushLabelWrites(store, ACC);
    expect(ldb.writeCounts(ACC)).toEqual({ pending: 0, failed: 0, written: 0 });
    ldb.addAuto(ACC, "m1", "Label_inv", 0.9, "model");
    answer = () => "error";
    await flushLabelWrites(store, ACC);
    expect(ldb.writeCounts(ACC).pending).toBe(1);
  });
});

describe("Gmail's changes after a write", () => {
  it("Imprint's own write coming back is not a correction", async () => {
    ldb.addAuto(ACC, "m1", "Label_inv", 0.9, "model");
    await flushLabelWrites(store, ACC);
    const before = ldb.labelState(ACC).corrections;
    L.noteGmailRelabel(ACC, "m1", "Label_inv", true);
    expect(ldb.labelState(ACC).corrections).toBe(before);
  });

  it("the owner removing Imprint's label in Gmail is a precise correction, not written back", async () => {
    ldb.addAuto(ACC, "m1", "Label_inv", 0.9, "model");
    await flushLabelWrites(store, ACC);
    calls.length = 0;
    const before = ldb.labelState(ACC).corrections;
    L.noteGmailRelabel(ACC, "m1", "Label_inv", false);
    expect(ldb.labelState(ACC).corrections).toBe(before + 1);
    expect(ldb.examplesFor(ACC, [msg(ACC, "m1", ["INBOX"])], "Label_inv")).toEqual([{ id: "m1", y: 0, w: 1 }]);
    expect(await flushLabelWrites(store, ACC)).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe("Imprint's labels in Gmail stay Imprint's", () => {
  it("shown as auto until the owner confirms; never a training example on their own", () => {
    ldb.addAuto(ACC, "m1", "Label_inv", 0.9, "model");
    const inGmail = msg(ACC, "m1", ["INBOX", "Label_inv"]);
    expect(ldb.shownLabels(ACC, [inGmail]).m1).toEqual([{ id: "Label_inv", name: "Invoices", auto: true }]);
    expect(ldb.examplesFor(ACC, [inGmail], "Label_inv")).toEqual([]);
    L.correctInApp(ACC, "m1", "Label_inv", true);
    expect(ldb.shownLabels(ACC, [inGmail]).m1).toEqual([{ id: "Label_inv", name: "Invoices", auto: false }]);
    expect(ldb.examplesFor(ACC, [inGmail], "Label_inv")).toEqual([{ id: "m1", y: 1, w: 1 }]);
  });

  it("the owner's own Gmail labels still teach as before", () => {
    expect(ldb.examplesFor(ACC, [msg(ACC, "m2", ["INBOX", "Label_trip"])], "Label_trip")).toEqual([{ id: "m2", y: 1, w: 1 }]);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "imprint-label-writes-"));
process.env.DATA_DIR = dir;
process.env.GOOGLE_CLIENT_ID = "client-1";
process.env.GOOGLE_CLIENT_SECRET = "secret-1";
process.env.IMPRINT_GOOGLE_MOCK = "http://google.test";
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Fake Google: tokens, and messages.modify that answers per message (404 for gone mail, 429 when told to).
const calls: { path: string; body: unknown }[] = [];
let answer: (id: string) => number = () => 200;
vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.pathname === "/token") return new Response(JSON.stringify({ access_token: "at", expires_in: 3600 }), { status: 200 });
    const m = u.pathname.match(/\/gmail\/v1\/users\/me\/messages\/([^/]+)\/modify$/);
    if (m && init?.method === "POST") {
      calls.push({ path: m[1], body: JSON.parse(String(init.body)) });
      const status = answer(m[1]);
      return new Response(JSON.stringify(status === 200 ? { id: m[1] } : { error: { code: status, errors: [{ reason: status === 429 ? "rateLimitExceeded" : "notFound" }] } }), { status });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  }),
);

const gdb = await import("@/db/gmail-db");
const ldb = await import("@/db/labels-db");
const L = await import("./labeller");
const { flushLabelWrites } = await import("./writer");
const { assertGmailRequest } = await import("@/db/guards");
const { gmailStatus } = await import("@/integrations/gmail");
const { liveStore } = await import("@/db/store");

const ACC = "erik@lund.example";
const NOPE = "perso@gmail.com";
const MODIFY = "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify";
const store = liveStore();
const msg = (account: string, id: string, labels: string[]) => ({ account, id, threadId: `t${id}`, at: Date.now(), from: "a@x.io", to: [account], cc: [], subject: id, labels, snippet: "", text: id, bulk: null });

beforeEach(() => {
  gdb.resetSyncForTests();
  for (const a of gdb.listAccounts()) gdb.removeAccount(a.email);
  gdb.upsertAccount(ACC, "rt-1", Date.now(), MODIFY);
  gdb.upsertAccount(NOPE, "rt-2");
  for (const a of [ACC, NOPE]) ldb.setLabelNames(a, [{ id: "Label_inv", name: "Invoices" }, { id: "Label_trip", name: "Trips" }]);
  gdb.saveMessages([msg(ACC, "m1", ["INBOX"]), msg(ACC, "m2", ["INBOX", "Label_trip"]), msg(ACC, "gone", ["INBOX"]), msg(NOPE, "p1", ["INBOX"])]);
  calls.length = 0;
  answer = () => 200;
});

describe("the guard: only the owner's own labels, one message at a time", () => {
  const ok = (body: unknown) => () => assertGmailRequest(store, "POST", "users/me/messages/m1/modify", body);
  it("allows adding or removing Label_… ids", () => {
    expect(ok({ addLabelIds: ["Label_inv"] })).not.toThrow();
    expect(ok({ removeLabelIds: ["Label_123_x"] })).not.toThrow();
  });
  it.each([
    ["system labels (archive, mark read, delete, spam)", { removeLabelIds: ["INBOX"] }],
    ["unread", { addLabelIds: ["UNREAD"] }],
    ["trash", { addLabelIds: ["TRASH"] }],
    ["nothing to change", {}],
    ["other fields", { addLabelIds: ["Label_inv"], ids: ["m1", "m2"] }],
  ])("blocks %s", (_n, body) => {
    expect(ok(body)).toThrow(/approval/);
  });
  it("blocks batch changes and other paths", () => {
    expect(() => assertGmailRequest(store, "POST", "users/me/messages/batchModify", { addLabelIds: ["Label_inv"] })).toThrow();
    expect(() => assertGmailRequest(store, "POST", "users/me/messages/m1/trash", {})).toThrow();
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

  it("an account without the permission keeps its labels in the app (nothing sent to Google)", async () => {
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

  it("gone mail is dropped; 'slow down' keeps it for the next check", async () => {
    ldb.addAuto(ACC, "gone", "Label_inv", 0.9, "model");
    answer = (id) => (id === "gone" ? 404 : 200);
    await flushLabelWrites(store, ACC);
    expect(ldb.writeCounts(ACC)).toEqual({ pending: 0, failed: 0, written: 0 });
    ldb.addAuto(ACC, "m1", "Label_inv", 0.9, "model");
    answer = () => 429;
    await flushLabelWrites(store, ACC);
    expect(ldb.writeCounts(ACC).pending).toBe(1);
  });
});

describe("Gmail's change history after a write", () => {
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

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "imprint-labels-test-"));
process.env.DATA_DIR = dir;
process.env.EMBEDDINGS_URL = "http://embed.test";
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Fake embedding server: a few topic dimensions from keywords, plus a little spread per text.
const TOPICS = [/invoice|facture|payment due/i, /flight|boarding|trip/i, /recipe|dinner/i, /meeting|agenda/i];
let embedCalls = 0;
function vec(text: string): number[] {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const v: number[] = TOPICS.map((t) => (t.test(text) ? 1 : 0));
  for (let i = 0; i < 4; i++) v.push(((h >> (i * 8)) & 255) / 2550);
  return v;
}
vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.host === "embed.test" && u.pathname === "/embed") {
      embedCalls++;
      const { inputs } = JSON.parse(String(init?.body)) as { inputs: string[] };
      return new Response(JSON.stringify(inputs.map(vec)), { status: 200 });
    }
    return new Response("{}", { status: 500 });
  }),
);

const { train, predict, loss } = await import("./logistic");
const gdb = await import("@/db/gmail-db");
const ldb = await import("@/db/labels-db");
const L = await import("./labeller");
const { liveStore } = await import("@/db/store");
type Ask = import("@/engine/judgments").Ask;

const ACC = "erik@lund.example";
let seq = 0;
function mail(subject: string, text: string, minsAgo: number, labels: string[] = ["INBOX"], extra: Partial<import("@/db/gmail-db").StoredMessage> = {}) {
  const id = `m${++seq}`;
  return { account: ACC, id, threadId: `t${id}`, at: Date.now() - minsAgo * 60_000, from: "someone@x.io", to: [ACC], cc: [], subject, labels, snippet: text.slice(0, 50), text, bulk: null, ...extra };
}

/** jev stand-in: yes when the label's name (from the question) is in the mail; counts its calls. */
let asked = 0;
const ask: Ask = async (body) => {
  asked++;
  const m = body.state.mail as { subject: string; text: string };
  return Object.fromEntries(
    Object.entries(body.questions).map(([k, q]) => {
      const name = String((q.criteria as { label: string }).label).toLowerCase();
      const hit = `${m.subject} ${m.text}`.toLowerCase().includes(name.slice(0, -1));
      return [k, { type: "noul" as const, noul: hit ? 0.9 : 0.1 }];
    }),
  );
};

function mailbox() {
  const rows = [];
  // Interleaved in time so the newest 20% (held out) has some of each.
  for (let i = 0; i < 15; i++) rows.push(mail(`Invoice #${i}`, "Your invoice is attached, payment due in 30 days.", 10 + i * 30, ["INBOX", "Label_inv"]));
  for (let i = 0; i < 12; i++) rows.push(mail(`Trip ${i}`, "Your flight and boarding pass for the trip.", 20 + i * 30, ["INBOX", "Label_trip"]));
  for (let i = 0; i < 5; i++) rows.push(mail(`Recipe ${i}`, "A recipe for dinner tonight.", 25 + i * 30, ["INBOX", "Label_rec"]));
  for (let i = 0; i < 6; i++) rows.push(mail(`Cook ${i}`, "Another recipe idea for dinner.", 27 + i * 30));
  for (let i = 0; i < 40; i++) rows.push(mail(`Hello ${i}`, `Catching up about the meeting agenda number ${i}.`, 15 + i * 13));
  return rows;
}

const store = liveStore();

beforeEach(() => {
  gdb.resetSyncForTests();
  for (const a of gdb.listAccounts()) gdb.removeAccount(a.email);
  gdb.upsertAccount({ email: ACC, name: "Erik", provider: "gmail", auth: "password", username: ACC, secret: "pw", imap: { host: "imap.gmail.com", port: 993, tls: "ssl" }, smtp: { host: "smtp.gmail.com", port: 465, tls: "ssl" } });
  gdb.updateSync(ACC, { importDone: true });
  ldb.setLabelNames(ACC, [
    { id: "Label_inv", name: "Invoices" },
    { id: "Label_trip", name: "Trips" },
    { id: "Label_rec", name: "Recipes" },
    { id: "Label_empty", name: "Empty" },
  ]);
  gdb.saveMessages(mailbox());
  asked = 0;
  embedCalls = 0;
});

describe("logistic regression", () => {
  const pts = (n: number, x: number, y: 0 | 1, w = 1) => Array.from({ length: n }, (_, i) => ({ x: [x + (i % 3) * 0.05, 1 - x], y, w }));

  it("separates two groups", () => {
    const m = train([...pts(10, 1, 1), ...pts(30, 0, 0)]);
    expect(predict(m, [1, 0])).toBeGreaterThan(0.9);
    expect(predict(m, [0, 1])).toBeLessThan(0.1);
  });

  it("half-weight examples pull less than full ones", () => {
    const base = [...pts(10, 1, 1), ...pts(10, 0, 0)];
    const doubt = (w: number) => predict(train([...base, ...pts(10, 1, 0, w)]), [1, 0]);
    expect(doubt(0.5)).toBeGreaterThan(doubt(1));
  });

  it("the penalty keeps weights small", () => {
    const data = [...pts(10, 1, 1), ...pts(10, 0, 0)];
    const norm = (l2: number) => train(data, { l2 }).weights.reduce((n, w) => n + w * w, 0);
    expect(norm(0.5)).toBeLessThan(norm(0));
    expect(loss(train(data), data)).toBeLessThan(loss({ weights: [0, 0], bias: 0 }, data));
  });
});

describe("training", () => {
  it("learns only the owner's labels with at least 10 examples", async () => {
    await L.trainAccount(store, ACC, null);
    expect(ldb.models(ACC).map((m) => m.labelId).sort()).toEqual(["Label_inv", "Label_trip"]);
    expect(L.labelStatus(ACC)).toMatchObject({ on: true, learned: 2, labels: 4 });
    // Every message embedded once; a second training embeds nothing new.
    const calls = embedCalls;
    await L.trainAccount(store, ACC, null);
    expect(embedCalls).toBe(calls);
  });

  it("jev labels examples for a label with 3-9, at half weight, and the label becomes learnable", async () => {
    await L.trainAccount(store, ACC, ask);
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThanOrEqual(50);
    expect(ldb.models(ACC).map((m) => m.labelId).sort()).toEqual(["Label_inv", "Label_rec", "Label_trip"]);
    const ex = ldb.examplesFor(ACC, ldb.recentMessages(ACC, 2000), "Label_rec");
    expect(ex.filter((e) => e.y === 1 && e.w === 0.5)).toHaveLength(6);
  });

  it("jev teaching stops at 50 questions a day", async () => {
    gdb.saveMessages(Array.from({ length: 80 }, (_, i) => mail(`Other ${i}`, "Nothing to do with food.", 5000 + i)));
    await L.trainAccount(store, ACC, ask);
    expect(asked).toBe(50);
    asked = 0;
    await L.trainAccount(store, ACC, ask);
    expect(asked).toBe(0);
  });

  it("no labels of the owner's: nothing is learned, nothing applied", async () => {
    ldb.setLabelNames(ACC, []);
    await L.trainAccount(store, ACC, ask);
    expect(ldb.models(ACC)).toEqual([]);
    const fresh = mail("Invoice #99", "Your invoice is attached, payment due in 30 days.", 1);
    gdb.saveMessages([fresh]);
    expect(await L.classifyNew(store, ACC, [fresh.id], ask)).toEqual({});
  });

  it("keeps the previous model when a retrain does worse on the newest mail", async () => {
    await L.trainAccount(store, ACC, null);
    const before = ldb.models(ACC).find((m) => m.labelId === "Label_inv")!;
    // Older mail relabelled at random (the newest 20% stay right): the new model would be worse.
    const msgs = ldb.recentMessages(ACC, 2000);
    const older = msgs.slice(Math.floor(msgs.length * 0.2));
    for (const [i, m] of older.entries()) ldb.setOverride(ACC, m.id, "Label_inv", i % 2 === 0);
    await L.trainAccount(store, ACC, null);
    const after = ldb.models(ACC).find((m) => m.labelId === "Label_inv")!;
    expect(after.trainedAt).toBe(before.trainedAt);
    expect(after.weights).toEqual(before.weights);
  });
});

describe("new mail", () => {
  beforeEach(async () => {
    await L.trainAccount(store, ACC, null);
  });

  it("a clear case is labelled by the model; nothing else gets that label", async () => {
    const inv = mail("Invoice #100", "Your invoice is attached, payment due in 30 days.", 1);
    const hi = mail("Hello there", "Catching up about the meeting agenda next week.", 1);
    gdb.saveMessages([inv, hi]);
    const got = await L.classifyNew(store, ACC, [inv.id, hi.id], ask);
    expect(got[inv.id]).toEqual(["Label_inv"]);
    expect(got[hi.id]).toBeUndefined();
    expect(ldb.shownLabels(ACC, [inv])[inv.id]).toEqual([{ id: "Label_inv", name: "Invoices", auto: true }]);
  });

  it("an unsure case goes to jev, who decides", async () => {
    process.env.IMPRINT_LABEL_APPLY = "0.999";
    process.env.IMPRINT_LABEL_UNSURE = "0.5";
    try {
      const inv = mail("Invoices for March", "Your invoice is attached, payment due in 30 days.", 1);
      gdb.saveMessages([inv]);
      const got = await L.classifyNew(store, ACC, [inv.id], ask);
      expect(asked).toBe(1);
      expect(got[inv.id]).toEqual(["Label_inv"]);
      expect(ldb.wasAutoLabelled(ACC, inv.id)).toBe(true);
    } finally {
      delete process.env.IMPRINT_LABEL_APPLY;
      delete process.env.IMPRINT_LABEL_UNSURE;
    }
  });

  it("skips bulk mail, the owner's own sent mail, and mail that already has one of their labels", async () => {
    const bulk = mail("Invoice news", "Your invoice is attached, payment due in 30 days.", 1, ["INBOX"], { bulk: "Mailing list" });
    const sent = mail("Invoice", "Your invoice is attached, payment due in 30 days.", 1, ["SENT"]);
    const filtered = mail("Invoice", "Your invoice is attached, payment due in 30 days.", 1, ["INBOX", "Label_trip"]);
    gdb.saveMessages([bulk, sent, filtered]);
    expect(await L.classifyNew(store, ACC, [bulk.id, sent.id, filtered.id], ask)).toEqual({});
  });
});

describe("corrections", () => {
  it("in the app: shown at once, a training example, and 5 of them retrain", async () => {
    await L.trainAccount(store, ACC, null);
    const first = ldb.labelState(ACC).trainedAt!;
    const hi = ldb.recentMessages(ACC, 2000).find((m) => m.subject.startsWith("Hello"))!;
    L.correctInApp(ACC, hi.id, "Label_trip", true);
    expect(ldb.shownLabels(ACC, [hi])[hi.id]).toEqual([{ id: "Label_trip", name: "Trips", auto: false }]);
    expect(ldb.examplesFor(ACC, [hi], "Label_trip")[0]).toMatchObject({ y: 1, w: 1 });
    const inv = ldb.recentMessages(ACC, 2000).find((m) => m.labels.includes("Label_inv"))!;
    L.correctInApp(ACC, inv.id, "Label_inv", false);
    expect(ldb.shownLabels(ACC, [inv])[inv.id]).toEqual([]);
    expect(() => L.correctInApp(ACC, inv.id, "INBOX", true)).toThrow(/Unknown label/);
    for (let i = 0; i < 3; i++) L.correctInApp(ACC, hi.id, "Label_trip", i % 2 === 0);
    expect(ldb.labelState(ACC).corrections).toBe(5);
    await new Promise((r) => setTimeout(r, 2));
    L.labelTick(store, ACC);
    await L.labelRunsSettled();
    expect(ldb.labelState(ACC).trainedAt).toBeGreaterThan(first);
    expect(ldb.labelState(ACC).corrections).toBe(0);
  });

  it("in Gmail: counts only on mail Imprint labelled", async () => {
    await L.trainAccount(store, ACC, null);
    const inv = mail("Invoice #101", "Your invoice is attached, payment due in 30 days.", 1);
    const other = mail("Hello", "Catching up about the meeting agenda.", 1);
    gdb.saveMessages([inv, other]);
    await L.classifyNew(store, ACC, [inv.id], null);
    L.noteGmailRelabel(ACC, other.id);
    expect(ldb.labelState(ACC).corrections).toBe(0);
    L.noteGmailRelabel(ACC, inv.id);
    expect(ldb.labelState(ACC).corrections).toBe(1);
  });

  it("training waits for the import before the first time", async () => {
    gdb.updateSync(ACC, { importDone: false, imported: 300 });
    L.labelTick(store, ACC);
    await L.labelRunsSettled();
    expect(ldb.labelState(ACC).trainedAt).toBeUndefined();
  });
});

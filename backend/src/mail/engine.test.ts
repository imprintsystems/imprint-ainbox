// Mail through the engine: conversations become people and cards, drafts go to the right mailbox's
// Drafts on the right thread, one person per account, Send with 5 seconds to undo, reading the
// imported mail, and no other way to send. The network is faked one layer down (an IMAP connection
// with a Drafts and a Sent folder, and an SMTP transport), so mail/drafts.ts and the sending code run
// for real. mail.it.test.ts does the same against a real IMAP server.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({
  complete: vi.fn(async (system: string) => (system.startsWith("Write Erik's next") ? JSON.stringify({ message: "Hi Maya,\n\nYes, 250k works for us. I'll confirm by Friday.\n\nBest,\nErik", rules_used: [], facts_used: [] }) : null)),
  drafter: () => "api",
}));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

// Each account's Drafts and Sent folders, and what went out over SMTP.
type Box = Record<"Drafts" | "Sent", { uid: number; raw: string }[]>;
const boxes: Record<string, Box> = {};
const sent: { account: string; to: string[]; raw: string }[] = [];
let failSend = false;
let uidSeq = 0;
const box = (account: string) => (boxes[account] ??= { Drafts: [], Sent: [] });
vi.mock("@/mail/imap", async (importOriginal) => {
  const real = await importOriginal<typeof import("./imap")>();
  return {
    ...real,
    connect: vi.fn(async (_server: unknown, cred: { username: string }) => {
      const b = box(cred.username);
      let cur: keyof Box = "Drafts";
      return {
        capabilities: new Set<string>(),
        list: async () => [
          { path: "Drafts", specialUse: "\\Drafts", flags: new Set() },
          { path: "Sent", specialUse: "\\Sent", flags: new Set() },
        ],
        append: async (path: keyof Box, raw: Buffer) => void b[path].push({ uid: ++uidSeq, raw: raw.toString() }),
        getMailboxLock: async (path: keyof Box) => ((cur = path), { release() {} }),
        search: async (q: { header: Record<string, string> }) => b[cur].filter((m) => m.raw.includes(`Message-ID: ${q.header["message-id"]}`)).map((m) => m.uid),
        messageDelete: async (uid: string) => void (b[cur] = b[cur].filter((m) => String(m.uid) !== uid)),
        fetchOne: async (uid: string) => ({ source: Buffer.from(b[cur].find((m) => String(m.uid) === uid)!.raw) }),
        logout: async () => undefined,
        close() {},
      };
    }),
  };
});
vi.mock("@/mail/smtp", async (importOriginal) => {
  const real = await importOriginal<typeof import("./smtp")>();
  return {
    ...real,
    smtpTransport: (_server: unknown, cred: { username: string }) => ({
      sendMail: async (m: { envelope: { to: string[] }; raw: Buffer }) => {
        if (failSend) throw Object.assign(new Error("451 Temporary local problem"), { responseCode: 451 });
        sent.push({ account: cred.username, to: m.envelope.to, raw: m.raw.toString() });
      },
      close() {},
    }),
  };
});

const dir = mkdtempSync(join(tmpdir(), "imprint-mail-engine-"));
process.env.DATA_DIR = dir;
process.env.IMPRINT_OWNER_NAME = "Erik";
process.env.DRY_RUN = "true";
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const { liveStore, replaceStore } = await import("@/db/store");
const { assertMailAction, Gate2Error } = await import("@/db/guards");
const { approve, artifactsOf, sendOwn, useInGmail } = await import("@/engine/executor");
const accounts = await import("./accounts");
const { feedThreads } = await import("./sync");
const { bulkReason } = await import("./parse");
const gdb = await import("@/db/gmail-db");
const { linkedPeople, shareCrm } = await import("@/engine/links");
const { refreshMemory, setImportance } = await import("@/engine/importance");
const sending = await import("@/engine/sending");
type Store = import("@/engine/types").Store;
type MessagePayload = import("@/engine/types").MessagePayload;
type StoredMessage = import("@/db/gmail-db").StoredMessage;

const ERIK_ADDR = "erik@lund.example";
const PERSO = "erik.lund@gmail.com";

let seq = 0;
function msg(from: string, subject: string, text: string, minsAgo: number, extra: { labels?: string[]; headers?: Record<string, string>; to?: string; cc?: string[]; refs?: string } = {}): StoredMessage {
  const id = `m${++seq}`;
  const f = from.match(/^(.*?)\s*<(.+)>$/);
  const labels = extra.labels ?? ["INBOX"];
  const email = (f ? f[2] : from).toLowerCase();
  return {
    account: "",
    id,
    threadId: "",
    at: Date.now() - minsAgo * 60_000,
    from: email,
    fromName: f?.[1] || undefined,
    to: [(extra.to ?? ERIK_ADDR).replace(/^.*<|>$/g, "").toLowerCase()],
    cc: extra.cc ?? [],
    subject,
    labels,
    snippet: text.slice(0, 50),
    text: text.split("\n\nOn ")[0],
    messageId: `<${id}@mail.test>`,
    refs: extra.refs,
    bulk: bulkReason(labels, Object.fromEntries(Object.entries(extra.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])), email),
  };
}
const ERIK = `Erik Lund <${ERIK_ADDR}>`;
const thread = (account: string, id: string, messages: StoredMessage[]) => messages.map((m) => ({ ...m, account, threadId: id }));

function inbox(): StoredMessage[] {
  return [
    ...thread(ERIK_ADDR, "t-maya", [
      msg(ERIK, "Seed round", "Hi Maya, sharing the deck ahead of Thursday.\n\nBest,\nErik", 3 * 24 * 60, { labels: ["SENT"], to: "maya@northwind.vc" }),
      msg("Maya Brandt <maya@northwind.vc>", "Re: Seed round", "Thanks Erik. Can you confirm the €250k ticket by Friday?\n\nOn Mon, Dec 7, 2026 at 10:00 Erik wrote:\n> Hi Maya", 60),
    ]),
    ...thread(ERIK_ADDR, "t-news", [msg("SaaS Weekly <hello@saasweekly.com>", "This week", "Top posts this week. Can you believe it?", 120, { headers: { "List-Unsubscribe": "<mailto:u@saasweekly.com>" } })]),
    ...thread(ERIK_ADDR, "t-bulk", [msg("Events <events@conf.io>", "Last tickets", "Should we hold your seat? Reply today.", 130, { headers: { Precedence: "bulk" } })]),
    ...thread(ERIK_ADDR, "t-gh", [msg("GitHub <notifications@github.com>", "PR review", "Could you review #12?", 140)]),
    ...thread(ERIK_ADDR, "t-promo", [msg("Shop <deals@shop.com>", "Sale", "Can we tempt you with 20% off?", 150, { labels: ["INBOX", "CATEGORY_PROMOTIONS"] })]),
    ...thread(ERIK_ADDR, "t-auto", [msg("Lina <lina@fund.vc>", "Out of office", "I'm away until Monday, can you write to Tom?", 160, { headers: { "Auto-Submitted": "auto-replied" } })]),
    ...thread(ERIK_ADDR, "t-jonas", [msg("Jonas Weber <jonas@acme.io>", "Intro", "Could you send the deck?", 24 * 60), msg(ERIK, "Re: Intro", "Here it is, Jonas.\n\nBest,\nErik", 23 * 60, { labels: ["SENT"], to: "jonas@acme.io" })]),
  ];
}

/** The personal account: one friend, and an older mail from Maya (she writes to both). */
function persoInbox(): StoredMessage[] {
  return [...thread(PERSO, "p-lea", [msg("Lea Martin <lea@friends.org>", "Dinner", "Are you free Saturday?", 90, { to: PERSO })]), ...thread(PERSO, "p-maya", [msg("Maya Brandt <maya@northwind.vc>", "Ski trip", "Did you book the chalet?", 5 * 24 * 60, { to: PERSO })])];
}

const server = (host: string) => ({ host, port: 993, tls: "ssl" as const });
const addAccount = (email: string) => gdb.upsertAccount({ email, name: "Erik Lund", provider: "imap", auth: "password", username: email, secret: "pw", imap: server("imap.x"), smtp: server("smtp.x") });

/** What a first read does: messages stored, then each thread given to the engine. */
async function read(messages: StoredMessage[]) {
  gdb.saveMessages(messages);
  const byAccount = new Map<string, Set<string>>();
  for (const m of messages) byAccount.set(m.account, (byAccount.get(m.account) ?? new Set()).add(m.threadId));
  for (const [account, threads] of byAccount) await feedThreads(store, account, [...threads], "read");
}
const readAll = () => read(inbox());
async function connectPerso() {
  addAccount(PERSO);
  await read(persoInbox());
}
const drafts = (account: string) => box(account).Drafts;

let store: Store;

beforeEach(() => {
  sending.clearSendTimers();
  gdb.resetSyncForTests();
  for (const a of gdb.listAccounts()) gdb.removeAccount(a.email);
  addAccount(ERIK_ADDR);
  store = { ...liveStore(), chatRoutes: {} };
  replaceStore(store);
  for (const k of Object.keys(boxes)) delete boxes[k];
  sent.length = 0;
  failSend = false;
});

describe("conversations become people and cards", () => {
  it("reads real conversations, skips bulk and automatic mail", async () => {
    await readAll();
    expect(store.people.map((p) => p.displayName).sort()).toEqual(["Jonas Weber", "Maya Brandt"]);
    const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    const signals = store.signals.filter((s) => s.personId === maya.id);
    expect(signals.map((s) => s.direction)).toEqual(["outbound", "inbound"]);
    expect(signals[1].rawText).toBe("Thanks Erik. Can you confirm the €250k ticket by Friday?");
    const loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
    const draft = artifactsOf(store, loop)[0];
    expect(draft.kind).toBe("reply_email");
    expect(draft.payload).toMatchObject({ to: "maya@northwind.vc", subject: "Re: Seed round" });
    expect(store.gmailThreads?.[`${ERIK_ADDR} maya@northwind.vc`]).toMatchObject({ account: ERIK_ADDR, threadId: "t-maya", subject: "Seed round" });
    const jonas = store.people.find((p) => p.displayName === "Jonas Weber")!;
    expect(store.loops.some((l) => l.personId === jonas.id && l.state === "ready")).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("drafts go into the mailbox's Drafts", () => {
  it("Use saves the draft on the thread; Save replaces it", async () => {
    await readAll();
    const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    const loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
    const draft = artifactsOf(store, loop)[0];

    await useInGmail(store, loop, maya, draft.id);
    expect(drafts(ERIK_ADDR)).toHaveLength(1);
    const raw = drafts(ERIK_ADDR)[0].raw;
    expect(raw).toMatch(/^To: maya@northwind\.vc\r?$/m);
    expect(raw).toMatch(/^Subject: Re: Seed round\r?$/m);
    expect(raw).toMatch(/^In-Reply-To: <m\d+@mail\.test>\r?$/m);
    expect(raw).toMatch(new RegExp(`^From: Erik Lund <${ERIK_ADDR}>\\r?$`, "m"));
    expect(raw).toContain("Yes, 250k works for us.");
    expect(loop.state).toBe("ready");

    await approve(store, loop, maya, { [draft.id]: { ...(draft.payload as MessagePayload), body: "Hi Maya,\n\nConfirmed.\n\nBest,\nErik" } });
    expect(drafts(ERIK_ADDR)).toHaveLength(1);
    expect(drafts(ERIK_ADDR)[0].raw).toContain("Confirmed.");
    expect(drafts(ERIK_ADDR)[0].raw).toContain(`Message-ID: ${store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId}`);
    expect(loop.state).toBe("waiting_on");
    expect(loop.waitingLabel).toMatch(/your Drafts/);
    expect(loop.waitingNudgeAt).toBeUndefined();
  });

  it("makes a new draft when the old one is gone (deleted in another mail app)", async () => {
    await readAll();
    const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    const loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
    await useInGmail(store, loop, maya, artifactsOf(store, loop)[0].id);
    const first = store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId!;
    drafts(ERIK_ADDR).length = 0;
    await sendOwn(store, maya, "gmail", "One more thing.", "Re: Seed round");
    const second = store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId!;
    expect(second).not.toBe(first);
    expect(drafts(ERIK_ADDR).map((d) => d.raw.includes(second))).toEqual([true]);
  });
});

describe("several accounts", () => {
  it("reads both and saves each draft in the mailbox the thread is in, from that address", async () => {
    await readAll();
    await connectPerso();
    expect(store.people.map((p) => `${p.displayName} @ ${p.account}`).sort()).toEqual([`Jonas Weber @ ${ERIK_ADDR}`, `Lea Martin @ ${PERSO}`, `Maya Brandt @ ${PERSO}`, `Maya Brandt @ ${ERIK_ADDR}`]);
    expect(store.gmailThreads?.[`${PERSO} lea@friends.org`]).toMatchObject({ account: PERSO, threadId: "p-lea" });
    const lea = store.people.find((p) => p.displayName === "Lea Martin")!;
    await sendOwn(store, lea, "gmail", "Yes, Saturday works.", "Re: Dinner");
    expect(drafts(ERIK_ADDR)).toEqual([]);
    expect(drafts(PERSO)).toHaveLength(1);
    expect(drafts(PERSO)[0].raw).toMatch(new RegExp(`^From: Erik Lund <${PERSO}>\\r?$`, "m"));
  });

  it("without an account, the reply goes on the person's latest thread", async () => {
    await readAll();
    await connectPerso();
    // Maya wrote to the work address an hour ago and to the personal one 5 days ago: work wins.
    expect(accounts.gmailThreadFor(store, "maya@northwind.vc")).toMatchObject({ account: ERIK_ADDR, threadId: "t-maya" });
    expect(accounts.gmailThreadFor(store, "maya@northwind.vc", PERSO)).toMatchObject({ account: PERSO, threadId: "p-maya" });
  });
});

describe("one person per account, linked by email", () => {
  const mayas = () => store.people.filter((p) => p.displayName === "Maya Brandt");
  const at = (account: string) => mayas().find((p) => p.account === account)!;

  it("the same sender on two accounts is two people, linked, each with their own conversation and scope", async () => {
    await readAll();
    await connectPerso();
    expect(mayas()).toHaveLength(2);
    const work = at(ERIK_ADDR);
    const perso = at(PERSO);
    expect(linkedPeople(store, work).map((p) => p.id)).toEqual([perso.id]);
    expect(store.signals.filter((s) => s.personId === work.id).map((s) => s.subject)).toEqual(["Seed round", "Re: Seed round"]);
    expect(store.signals.filter((s) => s.personId === perso.id).map((s) => s.subject)).toEqual(["Ski trip"]);
    perso.scope = "personal";
    expect(work.scope).toBe("work");
    const { cardFor } = await import("@/engine/view");
    const chat = cardFor(store, work.id)!;
    expect(chat.meta.linked).toEqual([{ id: perso.id, account: PERSO, app: "gmail", displayName: "Maya Brandt" }]);
  });

  it("importance, facts and the CRM record are shared; the CRM only with work people", async () => {
    await readAll();
    await connectPerso();
    const work = at(ERIK_ADDR);
    const perso = at(PERSO);
    setImportance(store, perso, "important");
    expect(work.importance).toBe("important");
    work.memory = undefined;
    perso.memory = undefined;
    const look = vi.fn(async () => [{ claim: "Partner at Northwind" }]);
    await refreshMemory(store, work, look, () => true);
    await refreshMemory(store, perso, look, () => true);
    expect(look).toHaveBeenCalledTimes(1);
    expect(at(PERSO).memory?.facts).toEqual(["Partner at Northwind"]);
    perso.scope = "personal";
    work.crmRecordId = "rec-maya";
    shareCrm(store, work);
    expect(perso.crmRecordId).toBeNull();
    perso.scope = "work";
    shareCrm(store, work);
    expect(perso.crmRecordId).toBe("rec-maya");
  });

  it("replies go from the person's own account, on that account's thread", async () => {
    await readAll();
    await connectPerso();
    await sendOwn(store, at(PERSO), "gmail", "Booked it.", "Re: Ski trip");
    expect(drafts(PERSO)).toHaveLength(1);
    expect(drafts(PERSO)[0].raw).toMatch(/^Subject: Re: Ski trip\r?$/m);
  });

  it("someone met in a meeting first is claimed by the mailbox that hears from them", async () => {
    const { ingest } = await import("@/engine/stitcher");
    ingest(store, { channel: "gcal", direction: "meeting", externalId: "cal-1", occurredAt: Date.now() - 86_400_000, text: "Seed round call", from: { name: "Maya Brandt", email: "maya@northwind.vc" } });
    await readAll();
    expect(mayas()).toHaveLength(1);
    expect(mayas()[0].account).toBe(ERIK_ADDR);
  });

  it("WhatsApp and LinkedIn still match as before (no account involved)", async () => {
    const { ingest } = await import("@/engine/stitcher");
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "wa-1", occurredAt: Date.now(), text: "Hi", from: { name: "Ana", phone: "+33 6 11 22 33 44" } });
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "wa-2", occurredAt: Date.now(), text: "Still there?", from: { name: "Ana", phone: "+33611223344" } });
    const ana = store.people.filter((p) => p.displayName === "Ana");
    expect(ana).toHaveLength(1);
    expect(ana[0].account).toBeUndefined();
  });
});

describe("Send with 5 seconds to undo", () => {
  const LIVE = { toFake: ["setTimeout", "clearTimeout", "Date"] as ("setTimeout" | "clearTimeout" | "Date")[] };
  let maya: import("@/engine/types").Person;
  let loop: import("@/engine/types").Loop;

  beforeEach(async () => {
    vi.useFakeTimers(LIVE);
    process.env.DRY_RUN = "false";
    await readAll();
    maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
  });
  afterEach(() => {
    process.env.DRY_RUN = "true";
    vi.useRealTimers();
  });

  it("saves the draft at once and sends it from the right account only after 5 seconds", async () => {
    await approve(store, loop, maya, {});
    const draftId = store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId!;
    expect(store.gmailSends?.[0]).toMatchObject({ state: "pending", account: ERIK_ADDR, draftId });
    expect(loop.waitingLabel).toMatch(/Sending from/);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ account: ERIK_ADDR, to: ["maya@northwind.vc"] });
    expect(sent[0].raw).toContain(`Message-ID: ${draftId}`);
    expect(store.gmailSends?.[0].state).toBe("sent");
    expect(loop.state).toBe("waiting_on");
    expect(loop.waitingLabel).toMatch(new RegExp(`^Sent from ${ERIK_ADDR}`));
    expect(store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId).toBeUndefined();
    // Other providers don't file what was sent over SMTP: Imprint puts a copy in Sent; the draft is gone.
    expect(box(ERIK_ADDR).Sent).toHaveLength(1);
    expect(drafts(ERIK_ADDR)).toEqual([]);
  });

  it("Undo within the window: nothing is sent, the card is ready again with the pressed text", async () => {
    const draft = artifactsOf(store, loop)[0];
    await approve(store, loop, maya, { [draft.id]: { ...(draft.payload as MessagePayload), body: "Hi Maya,\n\nConfirmed.\n\nBest,\nErik" } });
    await vi.advanceTimersByTimeAsync(3_000);
    sending.undoSend(store, store.gmailSends![0].id);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent).toHaveLength(0);
    expect(store.gmailSends?.[0].state).toBe("cancelled");
    expect(loop.state).toBe("ready");
    const again = artifactsOf(store, loop).find((a) => a.id === draft.id)!;
    expect(again.executedAt).toBeUndefined();
    expect((again.payload as MessagePayload).body).toContain("Confirmed.");
    expect(drafts(ERIK_ADDR)).toHaveLength(1);
  });

  it("Undo after it went out is refused", async () => {
    await approve(store, loop, maya, {});
    await vi.advanceTimersByTimeAsync(5_100);
    expect(() => sending.undoSend(store, store.gmailSends![0].id)).toThrow(/Already sent/);
  });

  it("a server error leaves it failed with a message, the draft kept, the card ready", async () => {
    failSend = true;
    await approve(store, loop, maya, {});
    await vi.advanceTimersByTimeAsync(5_100);
    expect(store.gmailSends?.[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^Not sent: .*451.*still in your Drafts/) });
    expect(drafts(ERIK_ADDR)).toHaveLength(1);
    expect(loop.state).toBe("ready");
  });

  it("a restart during the window: failed, nothing sent", async () => {
    await approve(store, loop, maya, {});
    sending.clearSendTimers();
    sending.failInterruptedSends(store);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent).toHaveLength(0);
    expect(store.gmailSends?.[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/restarted/) });
  });

  it("pressing Send twice holds one send", async () => {
    await sendOwn(store, maya, "gmail", "One.", "Re: Seed round");
    await sendOwn(store, maya, "gmail", "Two.", "Re: Seed round");
    expect(store.gmailSends?.filter((s) => s.state === "pending")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(sent).toHaveLength(1);
  });

  it("sends from the person's own account", async () => {
    await connectPerso();
    const persoMaya = store.people.find((p) => p.displayName === "Maya Brandt" && p.account === PERSO)!;
    await sendOwn(store, persoMaya, "gmail", "Booked it.", "Re: Ski trip");
    await vi.advanceTimersByTimeAsync(5_100);
    expect(sent.map((s) => s.account)).toEqual([PERSO]);
  });

  it("the guard refuses a send unless that draft's window is over", async () => {
    await approve(store, loop, maya, {});
    const s = store.gmailSends![0];
    const send = (draftId: string) => () => assertMailAction(store, { kind: "send", account: ERIK_ADDR, draftId });
    expect(send(s.draftId)).toThrow(Gate2Error);
    s.state = "sending";
    expect(send(s.draftId)).toThrow(Gate2Error);
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(s.sendAt + 1);
    expect(send("<other@draft>")).toThrow(Gate2Error);
    expect(() => assertMailAction(store, { kind: "send", account: PERSO, draftId: s.draftId })).toThrow(Gate2Error);
    expect(send(s.draftId)).not.toThrow();
    process.env.DRY_RUN = "true";
    expect(send(s.draftId)).toThrow(Gate2Error);
    s.state = "cancelled";
  });
});

describe("reading the imported mail", () => {
  it("Newsletters: bulk mail grouped by sender, newest first, paged, never the owner's own", async () => {
    await readAll();
    const senders = gdb.newsletterSenders([ERIK_ADDR]);
    expect(senders.map((x) => [x.email, x.reason, x.count])).toEqual([
      ["hello@saasweekly.com", "Mailing list", 1],
      ["events@conf.io", "Bulk mail", 1],
      ["notifications@github.com", "No-reply sender", 1],
      ["deals@shop.com", "Promotions", 1],
      ["lina@fund.vc", "Sent automatically", 1],
    ]);
    expect(senders[0]).toMatchObject({ account: ERIK_ADDR, name: "SaaS Weekly", subject: "This week" });
    const next = gdb.newsletterSenders([ERIK_ADDR], senders[1].lastAt);
    expect(next.map((x) => x.email)).toEqual(["notifications@github.com", "deals@shop.com", "lina@fund.vc"]);
    expect(gdb.senderMail(ERIK_ADDR, "hello@saasweekly.com").map((m) => m.text)).toEqual(["Top posts this week. Can you believe it?"]);
    expect(gdb.senderMail(ERIK_ADDR, "maya@northwind.vc")).toEqual([]);
  });

  it("earlier mail: that account, that exact address (CC too), before a time, without bulk", async () => {
    await read([
      ...inbox(),
      ...thread(ERIK_ADDR, "t-cc", [msg("Tom Reed <tom@acme.io>", "Board deck", "Looping Maya in.", 2 * 24 * 60, { cc: ["maya@northwind.vc"] })]),
      ...thread(ERIK_ADDR, "t-amaya", [msg("Amaya Ruiz <amaya@northwind.vc>", "Hello", "Not the same person.", 2 * 24 * 60)]),
    ]);
    await connectPerso();
    const own = [ERIK_ADDR, PERSO];
    const items = gdb.earlierMail(ERIK_ADDR, ["maya@northwind.vc"], own, Date.now());
    expect(items.map((m) => [m.subject, m.direction])).toEqual([
      ["Re: Seed round", "inbound"],
      ["Board deck", "inbound"],
      ["Seed round", "outbound"],
    ]);
    expect(gdb.earlierMail(ERIK_ADDR, ["maya@northwind.vc"], own, items[1].at).map((m) => m.subject)).toEqual(["Seed round"]);
    expect(gdb.earlierMail(PERSO, ["maya@northwind.vc"], own, Date.now()).map((m) => m.subject)).toEqual(["Ski trip"]);
  });

  it("the routes: earlier mail per person, nothing for someone without a mailbox", async () => {
    await readAll();
    const { GET } = await import("@/routes/gmail/[action]/route");
    const call = async (q: string, action: string) => (await GET(new Request(`http://x/api/gmail/${action}?${q}`), { params: Promise.resolve({ action }) })).json();
    const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    expect((await call(`personId=${maya.id}`, "earlier")).messages).toHaveLength(2);
    maya.account = undefined;
    expect((await call(`personId=${maya.id}`, "earlier")).messages).toEqual([]);
    expect((await call("", "newsletters")).senders).toHaveLength(5);
    expect((await call("account=nobody@x.io&from=a@b.c", "newsletter")).error).toBe("Unknown account");
  });
});

describe("no other send path", () => {
  it("with DRY_RUN on, Send only saves the draft, and nothing is ever sent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await readAll();
      const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
      const loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
      await approve(store, loop, maya, {});
      await sendOwn(store, maya, "gmail", "Following up.", "Re: Seed round");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent).toEqual([]);
      expect(store.gmailSends ?? []).toEqual([]);
      expect(loop.waitingLabel).toMatch(/your Drafts/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the guard: drafts are free; deleting only Imprint's drafts; labels only the owner's", () => {
    expect(() => assertMailAction(store, { kind: "save-draft", account: ERIK_ADDR })).not.toThrow();
    expect(() => assertMailAction(store, { kind: "delete-draft", account: ERIK_ADDR, draftId: "<someone-elses@draft>" })).toThrow(Gate2Error);
    store.gmailThreads = { [`${ERIK_ADDR} a@b.c`]: { account: ERIK_ADDR, threadId: "t", subject: "", draftId: "<ours@draft>" } };
    expect(() => assertMailAction(store, { kind: "delete-draft", account: ERIK_ADDR, draftId: "<ours@draft>" })).not.toThrow();
    expect(() => assertMailAction(store, { kind: "copy-to-sent", account: ERIK_ADDR, draftId: "<ours@draft>" })).toThrow(Gate2Error);
    expect(() => assertMailAction(store, { kind: "send", account: ERIK_ADDR, draftId: "<ours@draft>" })).toThrow(Gate2Error);
  });

  it("email to people outside any mailbox stays simulated", async () => {
    process.env.DRY_RUN = "false";
    try {
      const { ingest } = await import("@/engine/stitcher");
      ingest(store, { channel: "gmail", direction: "inbound", externalId: "x1", occurredAt: Date.now(), subject: "Hi", text: "Can you call me?", from: { name: "Sam", email: "sam@sample.io" } });
      const sam = store.people.find((p) => p.displayName === "Sam")!;
      sam.sample = true;
      await sendOwn(store, sam, "gmail", "Sure.", "Re: Hi");
      expect(store.outbox[0]).toMatchObject({ channel: "gmail", dryRun: true });
      expect(drafts(ERIK_ADDR)).toEqual([]);
    } finally {
      process.env.DRY_RUN = "true";
    }
  });
});

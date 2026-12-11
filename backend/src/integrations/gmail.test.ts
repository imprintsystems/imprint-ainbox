import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({
  complete: vi.fn(async (system: string) => (system.startsWith("Write Erik's next") ? JSON.stringify({ message: "Hi Maya,\n\nYes, 250k works for us. I'll confirm by Friday.\n\nBest,\nErik", rules_used: [], facts_used: [] }) : null)),
}));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const dir = mkdtempSync(join(tmpdir(), "imprint-gmail-test-"));
process.env.DATA_DIR = dir;
process.env.IMPRINT_OWNER_NAME = "Erik";
process.env.DRY_RUN = "true";
process.env.GOOGLE_CLIENT_ID = "client-1.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "client-secret-1";
process.env.IMPRINT_GOOGLE_MOCK = "http://google.test";
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Part = { mimeType?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: Part[] };
type Msg = { id: string; threadId: string; labelIds?: string[]; internalDate?: string; payload?: Part };
type Thread = { id: string; messages: Msg[] };

const requests: { method: string; url: string; body?: string; account?: string }[] = [];
const ERIK_ADDR = "erik@lund.example";
const PERSO = "erik.lund@gmail.com";
/** Each account's mailbox: threads, the history.list answer, and whether its checkpoint is too old. */
const mail: Record<string, { threads: Thread[]; history: unknown[]; historyGone?: boolean; failPage?: string; failSend?: boolean }> = {};
const drafts = new Map<string, { account: string; body: string }>();
let draftSeq = 0;
const LOGINS: Record<string, { at: string; rt: string; email: string }> = {
  "code-1": { at: "at-erik", rt: "rt-secret-123", email: ERIK_ADDR },
  "code-2": { at: "at-perso", rt: "rt-perso-456", email: PERSO },
};
const byToken = (auth: string | undefined) => Object.values(LOGINS).find((l) => `Bearer ${l.at}` === auth)?.email;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
/** The fake messages.list answers 3 per page, so paging and resuming are tested with a few messages. */
const LIST_PAGE = 3;

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : String(init.body);
    const account = byToken((init?.headers as Record<string, string> | undefined)?.Authorization);
    requests.push({ method, url, body, account });
    const u = new URL(url);
    if (u.pathname === "/token") {
      const p = new URLSearchParams(body);
      if (p.get("grant_type") === "authorization_code") {
        const l = LOGINS[p.get("code")!];
        return json({ access_token: l.at, refresh_token: l.rt, expires_in: 3600, scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose" });
      }
      const l = Object.values(LOGINS).find((x) => x.rt === p.get("refresh_token"))!;
      return json({ access_token: l.at, expires_in: 3600 });
    }
    if (u.pathname === "/revoke") return json({});
    if (!account) return json({ error: { code: 401 } }, 401);
    const box = (mail[account] ??= { threads: [], history: [] });
    const all = box.threads.flatMap((t) => t.messages).sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
    const path = u.pathname.replace("/gmail/v1/", "");
    if (path === "users/me/profile") return json({ emailAddress: account, historyId: "100", messagesTotal: all.length });
    if (path === "users/me/threads") return json({ threads: box.threads.map((t) => ({ id: t.id })) });
    if (path.startsWith("users/me/threads/")) return json(box.threads.find((t) => t.id === decodeURIComponent(path.split("/")[3])));
    if (path === "users/me/history") return box.historyGone ? json({ error: { code: 404 } }, 404) : json({ history: box.history, historyId: "101" });
    if (path === "users/me/messages") {
      const token = u.searchParams.get("pageToken");
      if (token && token === box.failPage) return json({ error: { code: 500 } }, 500);
      const from = Number(token ?? 0);
      const next = from + LIST_PAGE < all.length ? String(from + LIST_PAGE) : undefined;
      return json({ messages: all.slice(from, from + LIST_PAGE).map((m) => ({ id: m.id, threadId: m.threadId })), nextPageToken: next });
    }
    if (path.startsWith("users/me/messages/")) return json(all.find((m) => m.id === path.split("/")[3]) ?? { error: { code: 404 } }, all.some((m) => m.id === path.split("/")[3]) ? 200 : 404);
    if (path === "users/me/drafts/send" && method === "POST") {
      if (box.failSend) return json({ error: { code: 500, status: "INTERNAL" } }, 500);
      const id = JSON.parse(body!).id as string;
      if (drafts.get(id)?.account !== account) return json({ error: { code: 404 } }, 404);
      drafts.delete(id);
      return json({ id: `sent-${id}`, threadId: "t-sent", labelIds: ["SENT"] });
    }
    if (path === "users/me/drafts" && method === "POST") {
      const id = `d${++draftSeq}`;
      drafts.set(id, { account, body: body! });
      return json({ id, message: { threadId: JSON.parse(body!).message.threadId ?? "t-new" } });
    }
    if (path.startsWith("users/me/drafts/") && method === "PUT") {
      const id = path.split("/")[3];
      if (drafts.get(id)?.account !== account) return json({ error: { code: 404 } }, 404);
      drafts.set(id, { account, body: body! });
      return json({ id });
    }
    return json({ error: "unexpected" }, 500);
  }),
);

const { liveStore, replaceStore } = await import("@/db/store");
const { assertGmailRequest, Gate2Error } = await import("@/db/guards");
const { approve, artifactsOf, sendOwn, useInGmail } = await import("@/engine/executor");
const gmail = await import("./gmail");
const sync = await import("./gmail-sync");
const gdb = await import("@/db/gmail-db");
const { linkedPeople, shareCrm } = await import("@/engine/links");
const { refreshMemory, setImportance } = await import("@/engine/importance");
const sending = await import("@/engine/sending");
type Store = import("@/engine/types").Store;
type MessagePayload = import("@/engine/types").MessagePayload;

const b64 = (s: string) => Buffer.from(s).toString("base64url");
let seq = 0;
function msg(from: string, subject: string, text: string, minsAgo: number, extra: { labels?: string[]; headers?: Record<string, string>; to?: string } = {}): Msg {
  const id = `m${++seq}`;
  const headers = { From: from, To: extra.to ?? "Erik Lund <erik@lund.example>", Subject: subject, "Message-ID": `<${id}@mail.test>`, ...extra.headers };
  return {
    id,
    threadId: "",
    labelIds: extra.labels ?? ["INBOX"],
    internalDate: String(Date.now() - minsAgo * 60_000),
    payload: { mimeType: "multipart/alternative", headers: Object.entries(headers).map(([name, value]) => ({ name, value })), parts: [{ mimeType: "text/plain", body: { data: b64(text) } }, { mimeType: "text/html", body: { data: b64(`<p>${text}</p>`) } }] },
  };
}
const ERIK = "Erik Lund <erik@lund.example>";
const mime = (body: string) => Buffer.from(JSON.parse(body).message.raw, "base64url").toString("utf8");

const thread = (id: string, messages: Msg[]): Thread => ({ id, messages: messages.map((m) => ({ ...m, threadId: id })) });

function inbox(): Thread[] {
  return ([
    {
      id: "t-maya",
      messages: [
        msg(ERIK, "Seed round", "Hi Maya, sharing the deck ahead of Thursday.\n\nBest,\nErik", 3 * 24 * 60, { labels: ["SENT"], to: "Maya Brandt <maya@northwind.vc>" }),
        msg("Maya Brandt <maya@northwind.vc>", "Re: Seed round", "Thanks Erik. Can you confirm the €250k ticket by Friday?\n\nOn Mon, Dec 7, 2026 at 10:00 Erik Lund <erik@lund.example>\nwrote:\n> Hi Maya, sharing the deck", 60),
      ],
    },
    { id: "t-news", messages: [msg("SaaS Weekly <hello@saasweekly.com>", "This week", "Top posts this week. Can you believe it?", 120, { headers: { "List-Unsubscribe": "<mailto:u@saasweekly.com>" } })] },
    { id: "t-bulk", messages: [msg("Events <events@conf.io>", "Last tickets", "Should we hold your seat? Reply today.", 130, { headers: { Precedence: "bulk" } })] },
    { id: "t-gh", messages: [msg("GitHub <notifications@github.com>", "PR review", "Could you review #12?", 140)] },
    { id: "t-promo", messages: [msg("Shop <deals@shop.com>", "Sale", "Can we tempt you with 20% off?", 150, { labels: ["INBOX", "CATEGORY_PROMOTIONS"] })] },
    { id: "t-auto", messages: [msg("Lina <lina@fund.vc>", "Out of office", "I'm away until Monday, can you write to Tom?", 160, { headers: { "Auto-Submitted": "auto-replied" } })] },
    {
      id: "t-jonas",
      messages: [
        msg("Jonas Weber <jonas@acme.io>", "Intro", "Could you send the deck?", 24 * 60),
        msg(ERIK, "Re: Intro", "Here it is, Jonas.\n\nBest,\nErik", 23 * 60, { labels: ["SENT"], to: "jonas@acme.io" }),
      ],
    },
  ] as Thread[]).map((t) => thread(t.id, t.messages));
}

/** The personal account: one friend, and an old mail from Maya (she writes to both). */
function persoInbox(): Thread[] {
  return [
    thread("p-lea", [msg("Lea Martin <lea@friends.org>", "Dinner", "Are you free Saturday?", 90, { to: PERSO })]),
    thread("p-maya", [msg("Maya Brandt <maya@northwind.vc>", "Ski trip", "Did you book the chalet?", 5 * 24 * 60, { to: PERSO })]),
  ];
}

/** First read of every account, then wait for the background imports. */
async function readAll() {
  await sync.syncGmail(store, true);
  await sync.importsSettled();
}

let store: Store;

beforeAll(async () => {
  process.env.IMPRINT_GMAIL_IMPORT_UNITS = "1000000";
  store = liveStore();
  replaceStore(store);
  const url = new URL(gmail.gmailAuthUrl("http://127.0.0.1:3100/api/gmail/callback"));
  expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify");
  expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:3100/api/gmail/callback");
  expect(url.searchParams.get("prompt")).toBe("consent select_account");
  const logs = vi.spyOn(console, "log");
  const warns = vi.spyOn(console, "warn");
  await gmail.finishGmailAuth(store, "code-1", url.searchParams.get("state")!);
  for (const call of [...logs.mock.calls, ...warns.mock.calls]) expect(JSON.stringify(call)).not.toContain("rt-secret-123");
});

beforeEach(async () => {
  sending.clearSendTimers();
  await sync.importsSettled();
  sync.resetGmailRuns();
  gdb.resetSyncForTests();
  for (const a of gmail.gmailAccounts()) if (a !== ERIK_ADDR) gdb.removeAccount(a);
  store = { ...liveStore(), chatRoutes: {} };
  replaceStore(store);
  for (const k of Object.keys(mail)) delete mail[k];
  mail[ERIK_ADDR] = { threads: inbox(), history: [] };
  requests.length = 0;
  drafts.clear();
});

async function connectPerso() {
  const state = new URL(gmail.gmailAuthUrl("http://127.0.0.1:3100/api/gmail/callback", PERSO)).searchParams.get("state")!;
  mail[PERSO] = { threads: persoInbox(), history: [] };
  return gmail.finishGmailAuth(store, "code-2", state);
}

describe("Gmail sign-in", () => {
  it("keeps the refresh token in the 600 database and nowhere else", () => {
    expect(statSync(join(dir, "backend.db")).mode & 0o777).toBe(0o600);
    expect(gdb.getAccount(ERIK_ADDR)?.refreshToken).toBe("rt-secret-123");
    expect(gmail.gmailStatus()).toMatchObject({ connected: true, email: ERIK_ADDR, accounts: [{ email: ERIK_ADDR }] });
    expect(JSON.stringify(gmail.gmailStatus())).not.toContain("rt-secret");
  });

  it("rejects a sign-in that didn't start here", async () => {
    await expect(gmail.finishGmailAuth(store, "code-2", "forged")).rejects.toThrow(/expired/);
  });

  it("adds a second account next to the first", async () => {
    expect(await connectPerso()).toBe(PERSO);
    expect(gmail.gmailAccounts()).toEqual([ERIK_ADDR, PERSO]);
    expect(gmail.gmailStatus().accounts.map((a) => a.email)).toEqual([ERIK_ADDR, PERSO]);
  });

  it("moves the old single-account gmail.json into the database", () => {
    writeFileSync(join(dir, "gmail.json"), JSON.stringify({ refreshToken: "rt-old", email: "old@lund.example", connectedAt: 1 }));
    gdb.migrateTokenFile();
    expect(existsSync(join(dir, "gmail.json"))).toBe(false);
    expect(gdb.getAccount("old@lund.example")?.refreshToken).toBe("rt-old");
    gdb.removeAccount("old@lund.example");
  });

  it("disconnecting revokes the grant at Google and deletes that account's mail", async () => {
    await connectPerso();
    await readAll();
    expect(gdb.countMessages(PERSO)).toBeGreaterThan(0);
    await gmail.disconnectGmail(store, PERSO);
    const revoke = requests.find((r) => r.url.endsWith("/revoke"))!;
    expect(new URLSearchParams(revoke.body).get("token")).toBe("rt-perso-456");
    expect(gmail.gmailAccounts()).toEqual([ERIK_ADDR]);
    expect(gdb.countMessages(PERSO)).toBe(0);
    expect(Object.values(store.gmailThreads ?? {}).some((t) => t.account === PERSO)).toBe(false);
  });
});

describe("threads become people and loops", () => {
  it("reads real conversations, skips bulk and automatic mail", async () => {
    await readAll();
    expect(store.people.map((p) => p.displayName).sort()).toEqual(["Jonas Weber", "Maya Brandt"]);
    const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    expect(maya.scope).toBe("work");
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
    expect(requests.every((r) => r.method === "GET" || r.url.endsWith("/token"))).toBe(true);
  });

  it("names why each kind of bulk mail is skipped", () => {
    const reasons = inbox().map((t) => gmail.signalsFromThread(t as never, ERIK_ADDR)).map((r) => ("skip" in r ? r.skip : "read"));
    expect(reasons).toEqual(["read", "Mailing list", "Bulk mail", "No-reply sender", "Promotions", "Sent automatically", "read"]);
  });
});

describe("drafts go into Gmail Drafts", () => {
  it("Use creates the draft on the thread, Save updates the same draft", async () => {
    await readAll();
    const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    const loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
    const draft = artifactsOf(store, loop)[0];
    requests.length = 0;

    await useInGmail(store, loop, maya, draft.id);
    const created = requests.find((r) => r.method === "POST" && r.url.endsWith("/users/me/drafts"))!;
    expect(JSON.parse(created.body!).message.threadId).toBe("t-maya");
    const raw = mime(created.body!);
    expect(raw).toMatch(/^To: maya@northwind\.vc$/m);
    expect(raw).toMatch(/^Subject: Re: Seed round$/m);
    expect(raw).toMatch(/^In-Reply-To: <m\d+@mail\.test>$/m);
    expect(raw).toContain("Yes, 250k works for us.");
    expect(loop.state).toBe("ready");

    await approve(store, loop, maya, { [draft.id]: { ...(draft.payload as MessagePayload), body: "Hi Maya,\n\nConfirmed.\n\nBest,\nErik" } });
    const updated = requests.filter((r) => r.method === "PUT");
    expect(updated).toHaveLength(1);
    expect(updated[0].url).toMatch(new RegExp(`/users/me/drafts/${store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId}$`));
    expect(mime(updated[0].body!)).toContain("Confirmed.");
    expect(drafts.size).toBe(1);
    expect(loop.state).toBe("waiting_on");
    expect(loop.waitingLabel).toMatch(/Gmail Drafts/);
    expect(loop.waitingNudgeAt).toBeUndefined();
    expect(store.signals.some((s) => s.personId === maya.id && s.externalId.startsWith("sent-"))).toBe(false);
  });

  it("makes a new draft when the old one is gone", async () => {
    await readAll();
    const maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    const loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
    await useInGmail(store, loop, maya, artifactsOf(store, loop)[0].id);
    const first = store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId!;
    drafts.clear();
    await sendOwn(store, maya, "gmail", "One more thing.", "Re: Seed round");
    expect(requests.filter((r) => r.method === "PUT").map((r) => r.url)).toEqual([expect.stringMatching(new RegExp(`drafts/${first}$`))]);
    const second = store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId!;
    expect(second).not.toBe(first);
    expect([...drafts.keys()]).toEqual([second]);
    expect(JSON.parse(drafts.get(second)!.body).message.threadId).toBe("t-maya");
  });
});

describe("several accounts", () => {
  it("reads both mailboxes and saves each draft in the mailbox the thread is in, from that address", async () => {
    await connectPerso();
    await readAll();
    expect(store.people.map((p) => `${p.displayName} @ ${p.account}`).sort()).toEqual([`Jonas Weber @ ${ERIK_ADDR}`, `Lea Martin @ ${PERSO}`, `Maya Brandt @ ${PERSO}`, `Maya Brandt @ ${ERIK_ADDR}`]);
    expect(store.gmailThreads?.[`${PERSO} lea@friends.org`]).toMatchObject({ account: PERSO, threadId: "p-lea" });
    const lea = store.people.find((p) => p.displayName === "Lea Martin")!;
    requests.length = 0;
    await sendOwn(store, lea, "gmail", "Yes, Saturday works.", "Re: Dinner");
    const created = requests.find((r) => r.method === "POST" && r.url.endsWith("/users/me/drafts"))!;
    expect(created.account).toBe(PERSO);
    expect(JSON.parse(created.body!).message.threadId).toBe("p-lea");
    expect(mime(created.body!)).toMatch(new RegExp(`^From: ${PERSO}$`, "m"));
  });

  it("without an account, the reply goes on the person's latest thread", async () => {
    await connectPerso();
    await readAll();
    // Maya wrote to the work address an hour ago and to the personal one 5 days ago: work wins.
    expect(gmail.gmailThreadFor(store, "maya@northwind.vc")).toMatchObject({ account: ERIK_ADDR, threadId: "t-maya" });
    expect(gmail.gmailThreadFor(store, "maya@northwind.vc", PERSO)).toMatchObject({ account: PERSO, threadId: "p-maya" });
  });

  it("keys from before several accounts move to the first account", async () => {
    store.gmailThreads = { "maya@northwind.vc": { threadId: "t-old", subject: "Old" } };
    expect(gmail.gmailThreadFor(store, "maya@northwind.vc")).toMatchObject({ account: ERIK_ADDR, threadId: "t-old" });
    await sync.syncGmail(store, true);
    expect(Object.keys(store.gmailThreads ?? {})).not.toContain("maya@northwind.vc");
  });
});

describe("one person per account, linked by email", () => {
  const mayas = () => store.people.filter((p) => p.displayName === "Maya Brandt");
  const at = (account: string) => mayas().find((p) => p.account === account)!;

  it("the same sender on two accounts is two people, linked, each with their own conversation and scope", async () => {
    await connectPerso();
    await readAll();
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
    expect(chat.person.account).toBe(ERIK_ADDR);
  });

  it("importance, facts and the CRM record are shared; the CRM only with work people", async () => {
    await connectPerso();
    await readAll();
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
    await connectPerso();
    await readAll();
    requests.length = 0;
    await sendOwn(store, at(PERSO), "gmail", "Booked it.", "Re: Ski trip");
    const created = requests.find((r) => r.method === "POST" && r.url.endsWith("/users/me/drafts"))!;
    expect(created.account).toBe(PERSO);
    expect(JSON.parse(created.body!).message.threadId).toBe("p-maya");
    expect(mime(created.body!)).toMatch(new RegExp(`^From: ${PERSO}$`, "m"));
  });

  it("someone met in a meeting first is claimed by the Gmail account that hears from them", async () => {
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

  it("Gmail people from before get the first account, once", async () => {
    await readAll();
    for (const p of store.people) p.account = undefined;
    store.gmailPeopleV = undefined;
    await sync.syncGmail(store, true);
    expect(store.people.filter((p) => !p.group).every((p) => p.account === ERIK_ADDR)).toBe(true);
    expect(store.gmailPeopleV).toBe(1);
  });
});

describe("checks for changes", () => {
  it("saves Gmail's checkpoint, then reads only the threads that changed", async () => {
    await readAll();
    expect(gdb.getAccount(ERIK_ADDR)?.historyId).toBe("100");
    const nora = thread("t-nora", [msg("Nora Kim <nora@acme.io>", "Contract", "Can you sign the contract today?", 1)]);
    mail[ERIK_ADDR].threads.push(nora);
    mail[ERIK_ADDR].history = [{ messagesAdded: [{ message: { id: nora.messages[0].id, threadId: "t-nora", labelIds: ["INBOX"] } }] }];
    requests.length = 0;
    await sync.syncGmail(store, true);
    expect(store.people.some((p) => p.displayName === "Nora Kim")).toBe(true);
    expect(gdb.getAccount(ERIK_ADDR)?.historyId).toBe("101");
    const reads = requests.filter((r) => r.url.includes("/gmail/v1/")).map((r) => new URL(r.url).pathname.replace("/gmail/v1/users/me/", ""));
    expect(reads.filter((r) => !r.startsWith("messages"))).toEqual(["history", "threads/t-nora"]);
  });

  it("does not check again within 10 seconds unless asked", async () => {
    await readAll();
    requests.length = 0;
    await sync.syncGmail(store);
    expect(requests.some((r) => r.url.includes("/history"))).toBe(false);
  });

  it("our own drafts and label changes don't re-read threads; labels are kept", async () => {
    await readAll();
    const first = mail[ERIK_ADDR].threads[0].messages[1];
    mail[ERIK_ADDR].history = [{ messagesAdded: [{ message: { id: "d-own", threadId: "t-maya", labelIds: ["DRAFT"] } }], labelsAdded: [{ message: { id: first.id, threadId: "t-maya", labelIds: ["INBOX", "Label_7"] } }] }];
    requests.length = 0;
    await sync.syncGmail(store, true);
    expect(requests.some((r) => r.url.includes("/threads/"))).toBe(false);
    expect(gdb.threadMessages(ERIK_ADDR, "t-maya").find((m) => m.id === first.id)?.labels).toEqual(["INBOX", "Label_7"]);
  });

  it("a Gmail relabel of a mail Imprint labelled counts as a correction for the labeller", async () => {
    await readAll();
    const ldb = await import("@/db/labels-db");
    const [mine, other] = mail[ERIK_ADDR].threads[0].messages;
    ldb.addAuto(ERIK_ADDR, other.id, "Label_7", 0.8, "model");
    mail[ERIK_ADDR].history = [
      { labelsAdded: [{ message: { id: other.id, threadId: "t-maya", labelIds: ["INBOX", "Label_9"] } }] },
      { labelsAdded: [{ message: { id: mine.id, threadId: "t-maya", labelIds: ["SENT", "Label_9"] } }] },
    ];
    await sync.syncGmail(store, true);
    expect(ldb.labelState(ERIK_ADDR).corrections).toBe(1);
  });

  it("a checkpoint Google no longer knows means reading the last 14 days again", async () => {
    await readAll();
    mail[ERIK_ADDR].historyGone = true;
    requests.length = 0;
    await sync.syncGmail(store, true);
    expect(requests.some((r) => new URL(r.url).pathname.endsWith("/users/me/threads"))).toBe(true);
    expect(gdb.getAccount(ERIK_ADDR)?.historyId).toBe("100");
  });
});

describe("deep import", () => {
  it("stores every message, bulk included, as text with labels, outside the engine", async () => {
    await readAll();
    const total = mail[ERIK_ADDR].threads.flatMap((t) => t.messages).length;
    expect(gdb.countMessages(ERIK_ADDR)).toBe(total);
    expect(gmail.gmailStatus().accounts[0].import).toEqual({ done: true, imported: total, total });
    const news = gdb.threadMessages(ERIK_ADDR, "t-news")[0];
    expect(news).toMatchObject({ from: "hello@saasweekly.com", bulk: "Mailing list", labels: ["INBOX"], text: "Top posts this week. Can you believe it?" });
    expect(store.signals.some((s) => s.externalId === `gmail-${news.id}`)).toBe(false);
  });

  it("resumes from the saved page after an error, without reading earlier pages again", async () => {
    mail[ERIK_ADDR].failPage = "3";
    await readAll();
    expect(gdb.getAccount(ERIK_ADDR)).toMatchObject({ importDone: false, importPage: "3" });
    expect(gmail.gmailStatus().error).toMatch(/Import paused/);
    mail[ERIK_ADDR].failPage = undefined;
    sync.resetGmailRuns();
    requests.length = 0;
    await readAll();
    const pages = requests.filter((r) => new URL(r.url).pathname.endsWith("/users/me/messages")).map((r) => new URL(r.url).searchParams.get("pageToken"));
    expect(pages[0]).toBe("3");
    expect(gdb.getAccount(ERIK_ADDR)?.importDone).toBe(true);
    expect(gdb.countMessages(ERIK_ADDR)).toBe(mail[ERIK_ADDR].threads.flatMap((t) => t.messages).length);
  });
});

describe("Send with 5 seconds to undo", () => {
  const LIVE = { toFake: ["setTimeout", "clearTimeout", "Date"] as ("setTimeout" | "clearTimeout" | "Date")[] };
  let maya: import("@/engine/types").Person;
  let loop: import("@/engine/types").Loop;
  const sends = () => requests.filter((r) => r.method === "POST" && new URL(r.url).pathname.endsWith("/drafts/send"));

  beforeEach(async () => {
    vi.useFakeTimers(LIVE);
    process.env.DRY_RUN = "false";
    await readAll();
    maya = store.people.find((p) => p.displayName === "Maya Brandt")!;
    loop = store.loops.find((l) => l.personId === maya.id && l.state === "ready")!;
    requests.length = 0;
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
    expect(sends()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ account: ERIK_ADDR });
    expect(JSON.parse(sends()[0].body!)).toEqual({ id: draftId });
    expect(store.gmailSends?.[0].state).toBe("sent");
    expect(loop.state).toBe("waiting_on");
    expect(loop.waitingLabel).toMatch(new RegExp(`^Sent from ${ERIK_ADDR}`));
    expect(store.gmailThreads![`${ERIK_ADDR} maya@northwind.vc`].draftId).toBeUndefined();
  });

  it("Undo within the window: nothing is sent, the card is ready again with the pressed text", async () => {
    const draft = artifactsOf(store, loop)[0];
    await approve(store, loop, maya, { [draft.id]: { ...(draft.payload as MessagePayload), body: "Hi Maya,\n\nConfirmed.\n\nBest,\nErik" } });
    await vi.advanceTimersByTimeAsync(3_000);
    sending.undoSend(store, store.gmailSends![0].id);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sends()).toHaveLength(0);
    expect(store.gmailSends?.[0].state).toBe("cancelled");
    expect(loop.state).toBe("ready");
    const again = artifactsOf(store, loop).find((a) => a.id === draft.id)!;
    expect(again.executedAt).toBeUndefined();
    expect((again.payload as MessagePayload).body).toContain("Confirmed.");
  });

  it("Undo after it went out is refused", async () => {
    await approve(store, loop, maya, {});
    await vi.advanceTimersByTimeAsync(5_100);
    expect(() => sending.undoSend(store, store.gmailSends![0].id)).toThrow(/Already sent/);
  });

  it("a Gmail error leaves it failed with a message, the draft kept, the card ready", async () => {
    mail[ERIK_ADDR].failSend = true;
    await approve(store, loop, maya, {});
    await vi.advanceTimersByTimeAsync(5_100);
    expect(store.gmailSends?.[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/^Not sent: .*still in your Gmail Drafts/) });
    expect(drafts.size).toBe(1);
    expect(loop.state).toBe("ready");
  });

  it("a restart during the window: failed, nothing sent", async () => {
    await approve(store, loop, maya, {});
    sending.clearSendTimers();
    sending.failInterruptedSends(store);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sends()).toHaveLength(0);
    expect(store.gmailSends?.[0]).toMatchObject({ state: "failed", error: expect.stringMatching(/restarted/) });
  });

  it("pressing Send twice holds one send", async () => {
    await sendOwn(store, maya, "gmail", "One.", "Re: Seed round");
    await sendOwn(store, maya, "gmail", "Two.", "Re: Seed round");
    expect(store.gmailSends?.filter((s) => s.state === "pending")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(sends()).toHaveLength(1);
  });

  it("sends from the person's own account", async () => {
    await connectPerso();
    await readAll();
    const persoMaya = store.people.find((p) => p.displayName === "Maya Brandt" && p.account === PERSO)!;
    requests.length = 0;
    await sendOwn(store, persoMaya, "gmail", "Booked it.", "Re: Ski trip");
    await vi.advanceTimersByTimeAsync(5_100);
    expect(sends().map((r) => r.account)).toEqual([PERSO]);
  });

  it("the guard refuses drafts/send unless that draft's window is over", async () => {
    await approve(store, loop, maya, {});
    const s = store.gmailSends![0];
    expect(() => assertGmailRequest(store, "POST", "users/me/drafts/send", { id: s.draftId })).toThrow(Gate2Error);
    s.state = "sending";
    expect(() => assertGmailRequest(store, "POST", "users/me/drafts/send", { id: s.draftId })).toThrow(Gate2Error);
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(s.sendAt + 1);
    expect(() => assertGmailRequest(store, "POST", "users/me/drafts/send", { id: "other-draft" })).toThrow(Gate2Error);
    expect(() => assertGmailRequest(store, "POST", "users/me/drafts/send", { id: s.draftId })).not.toThrow();
    process.env.DRY_RUN = "true";
    expect(() => assertGmailRequest(store, "POST", "users/me/drafts/send", { id: s.draftId })).toThrow(Gate2Error);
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
    mail[ERIK_ADDR].threads.push(
      thread("t-cc", [msg("Tom Reed <tom@acme.io>", "Board deck", "Looping Maya in.", 2 * 24 * 60, { headers: { Cc: "Maya Brandt <maya@northwind.vc>" } })]),
      thread("t-amaya", [msg("Amaya Ruiz <amaya@northwind.vc>", "Hello", "Not the same person.", 2 * 24 * 60)]),
    );
    await connectPerso();
    await readAll();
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

  it("the routes: earlier mail per person, nothing for someone without a Gmail account", async () => {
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
      expect(requests.some((r) => /send/i.test(new URL(r.url).pathname))).toBe(false);
      expect(store.gmailSends ?? []).toEqual([]);
      expect(loop.waitingLabel).toMatch(/Gmail Drafts/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the guard blocks every Gmail write except saving a draft", () => {
    for (const [method, path] of [
      ["POST", "users/me/messages/send"],
      ["POST", "users/me/drafts/send"],
      ["POST", "users/me/drafts/r-123/send"],
      ["PUT", "users/me/drafts/send"],
      ["POST", "users/me/messages"],
      ["POST", "users/me/threads/t1/modify"],
    ])
      expect(() => assertGmailRequest(store, method, path)).toThrow(Gate2Error);
    expect(() => assertGmailRequest(store, "POST", "users/me/drafts")).not.toThrow();
    expect(() => assertGmailRequest(store, "PUT", "users/me/drafts/r-123")).not.toThrow();
  });

  it("email to people outside Gmail stays simulated", async () => {
    process.env.DRY_RUN = "false";
    try {
      const { ingest } = await import("@/engine/stitcher");
      ingest(store, { channel: "gmail", direction: "inbound", externalId: "x1", occurredAt: Date.now(), subject: "Hi", text: "Can you call me?", from: { name: "Sam", email: "sam@sample.io" } });
      const sam = store.people.find((p) => p.displayName === "Sam")!;
      sam.sample = true;
      await sendOwn(store, sam, "gmail", "Sure.", "Re: Hi");
      expect(store.outbox[0]).toMatchObject({ channel: "gmail", dryRun: true });
      expect(requests.some((r) => r.url.includes("/drafts"))).toBe(false);
    } finally {
      process.env.DRY_RUN = "true";
    }
  });
});

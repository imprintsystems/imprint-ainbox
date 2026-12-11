import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { system: string; user: string }[] = [];
let mode: "api" | "off" = "api";
let answer: (system: string) => string | null = () => null;
vi.mock("@/integrations/claude", () => ({
  complete: vi.fn(async (system: string, user: string) => {
    calls.push({ system, user });
    return answer(system);
  }),
  drafter: () => mode,
}));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const { emptyStore, replaceStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { assist, ASSISTS_PER_DAY } = await import("./assist");
const { buildApp } = await import("@/server");
type Store = import("./types").Store;

const H = 3_600_000;
let store: Store;
let n = 0;

function chat(name: string, phone: string, lines: ["in" | "out", string, number][]) {
  for (const [dir, text, hoursAgo] of lines)
    ingest(store, { channel: "whatsapp", direction: dir === "in" ? "inbound" : "outbound", externalId: `m${n++}`, occurredAt: Date.now() - hoursAgo * H, text, from: { name, phone } });
  return store.people.find((p) => p.displayName === name)!;
}

const mia = () =>
  chat("Mia Keller", "+41790000001", [
    ["out", "I'll send you the term sheet tomorrow.", 30],
    ["in", "Great, thanks.", 29],
    ["in", "Quick one: are you joining the board call on Thursday? Can you also share the Q3 numbers?", 2],
  ]);

beforeEach(() => {
  store = emptyStore();
  store.onboarded = true;
  store.owner = { name: "Dana", email: "dana@example.com", company: "", profileMd: "" };
  store.followups = [];
  replaceStore(store);
  calls.length = 0;
  mode = "api";
  answer = () => null;
});

describe("Draft reply", () => {
  it("returns a draft to edit, and stores or sends nothing", async () => {
    answer = (s) => (s.startsWith("Write Dana's next") ? JSON.stringify({ message: "Yes, I'll be there. Numbers follow tonight.", rules_used: [], facts_used: [] }) : null);
    const p = mia();
    const before = { artifacts: store.artifacts.length, outbox: store.outbox.length, signals: store.signals.length };
    const r = await assist(store, p, "draft");
    expect(r).toMatchObject({ action: "draft", channel: "whatsapp", text: "Yes, I'll be there. Numbers follow tonight." });
    expect({ artifacts: store.artifacts.length, outbox: store.outbox.length, signals: store.signals.length }).toEqual(before);
    expect(calls[0].user).toContain("board call on Thursday");
  });

  it("writes out a rough note from the reply box: its points, the owner's voice, the conversation for context", async () => {
    const note = "ja passt, donnerstag geht, zahlen kommen heute abend";
    answer = (s) => (s.startsWith("Write Dana's next") ? JSON.stringify({ message: "Ja, passt. Donnerstag geht, die Zahlen kommen heute Abend.", rules_used: [], facts_used: [] }) : null);
    const p = mia();
    const before = { artifacts: store.artifacts.length, outbox: store.outbox.length, signals: store.signals.length };
    const r = await assist(store, p, "draft", { intent: `  ${note}  ` });
    expect(r).toMatchObject({ action: "draft", text: "Ja, passt. Donnerstag geht, die Zahlen kommen heute Abend.", fromIntent: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].user).toContain(`Rough note: """${note}"""`);
    expect(calls[0].user).toMatch(/keep every point/);
    expect(calls[0].user).toMatch(/add nothing the note doesn't say/);
    expect(calls[0].user).toContain("board call on Thursday");
    expect(calls[0].system).toMatch(/the way Dana writes/);
    expect({ artifacts: store.artifacts.length, outbox: store.outbox.length, signals: store.signals.length }).toEqual(before);
  });

  it("drafts a plain reply when the box is empty or only spaces", async () => {
    answer = (s) => (s.startsWith("Write Dana's next") ? JSON.stringify({ message: "Sounds good.", rules_used: [], facts_used: [] }) : null);
    const p = mia();
    for (const intent of [undefined, "", "   "]) {
      calls.length = 0;
      const r = await assist(store, p, "draft", { intent });
      expect(r).toMatchObject({ text: "Sounds good.", fromIntent: false });
      expect(calls[0].user).not.toContain("Rough note");
    }
  });

  it("writes with the owner's rules, or without them to compare; a rule can be added by hand", async () => {
    answer = (s) => (s.startsWith("Write Dana's next") ? JSON.stringify({ message: "Tue 10:00 or Wed 14:00?", rules_used: [1], facts_used: [] }) : null);
    const p = mia();
    p.scope = "work";
    const app = buildApp({ auth: null, devNoAuth: true });
    const made = await app.inject({ method: "POST", url: "/api/rules", headers: { "x-inbox-secret": "s" }, payload: { kind: "lens", op: "create", title: "Offer two slots", instruction: "When someone asks to meet, propose two concrete time slots.", origin: { person: "Mia Keller", channel: "whatsapp", before: "When works for you?", after: "Tue 10:00 or Wed 14:00?" } } });
    expect(made.statusCode).toBe(200);
    expect(store.lenses[0]).toMatchObject({ scope: "work", domain: "tone", title: "Offer two slots", sourceLabel: "per your edit for Mia", origin: { before: "When works for you?" } });
    const withRules = await assist(store, p, "draft");
    expect(calls.at(-1)!.user).toContain("R1. When someone asks to meet, propose two concrete time slots.");
    expect(withRules).toMatchObject({ why: expect.arrayContaining([expect.objectContaining({ kind: "rule", label: "Offer two slots" })]) });
    await assist(store, p, "draft", { rules: false });
    expect(calls.at(-1)!.user).not.toContain("rules, learned from their edits");
    const bad = await app.inject({ method: "POST", url: "/api/rules", headers: { "x-inbox-secret": "s" }, payload: { kind: "lens", op: "create", title: "" } });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it("keeps a long note whole instead of cutting it to one point", async () => {
    const long = Array.from({ length: 80 }, (_, i) => `point${i}`).join(" ");
    answer = (s) => (s.startsWith("Write Dana's next") ? JSON.stringify({ message: long, rules_used: [], facts_used: [] }) : null);
    const p = mia();
    chat("Mia Keller", "+41790000001", [["out", "ok", 3], ["out", "sure thing", 2.5], ["out", "yes see you", 2.2]]);
    const r = await assist(store, p, "draft", { intent: "alles aus der liste" });
    expect(r).toMatchObject({ text: long });
    expect(calls).toHaveLength(1);
  });

  it("tells the model the note is shorthand, without the usual-length rule (models handed short notes back as they were)", async () => {
    answer = (s) => (s.startsWith("Write Dana's next") ? JSON.stringify({ message: "Yes, Thursday works.", rules_used: [], facts_used: [] }) : null);
    const p = mia();
    chat("Mia Keller", "+41790000001", [["out", "ok", 3], ["out", "sure thing", 2.5], ["out", "yes see you", 2.2]]);
    await assist(store, p, "draft", { intent: "yes thursday" });
    expect(calls[0].system).toMatch(/rough note in shorthand\. It is not the message/);
    expect(calls[0].system).not.toMatch(/usually about/);
    calls.length = 0;
    await assist(store, p, "draft");
    expect(calls[0].system).toMatch(/usually about/);
    expect(calls[0].system).not.toMatch(/shorthand/);
  });

  it("says so when no model is set up, or the day's limit is used", async () => {
    const p = mia();
    mode = "off";
    await expect(assist(store, p, "draft")).rejects.toThrow(/isn't set up/);
    mode = "api";
    store.usage = { day: new Date().toISOString().slice(0, 10), judged: 0, drafts: ASSISTS_PER_DAY };
    await expect(assist(store, p, "draft")).rejects.toThrow(/limit/);
  });
});

describe("Catch me up", () => {
  it("summarizes only the unread messages with the model", async () => {
    answer = (s) => (s.startsWith("Catch Dana up") ? JSON.stringify({ points: ["Mia asks if you join Thursday's board call.", "She wants the Q3 numbers."] }) : null);
    const p = mia();
    p.readAt = Date.now() - 10 * H;
    const r = await assist(store, p, "catchup");
    expect(r).toEqual({ action: "catchup", scope: "unread", count: 1, points: ["Mia asks if you join Thursday's board call.", "She wants the Q3 numbers."], by: "model" });
    expect(calls[0].user).toMatch(/NEW .*board call/);
    expect(calls[0].user).not.toMatch(/NEW .*term sheet/);
  });

  it("answers from the messages themselves without a model", async () => {
    mode = "off";
    const p = mia();
    p.readAt = Date.now() - 10 * H;
    const r = await assist(store, p, "catchup");
    expect(r).toMatchObject({ action: "catchup", scope: "unread", count: 1, by: "rules" });
    if (r.action !== "catchup") throw new Error();
    expect(r.points[0]).toBe("1 new message from Mia.");
    expect(r.points.join(" ")).toContain("are you joining the board call on Thursday?");
    expect(calls).toEqual([]);
  });

  it("covers the recent conversation when everything is read", async () => {
    mode = "off";
    const p = mia();
    p.readAt = Date.now();
    const r = await assist(store, p, "catchup");
    expect(r).toMatchObject({ scope: "recent", count: 3 });
  });
});

describe("Loose ends", () => {
  it("lists what each side owes from the model", async () => {
    answer = (s) => (s.startsWith("List the loose ends") ? JSON.stringify({ you: ["Send the term sheet", "Say if you join Thursday's call"], them: [] }) : null);
    const r = await assist(store, mia(), "loose_ends");
    expect(r).toEqual({ action: "loose_ends", you: ["Send the term sheet", "Say if you join Thursday's call"], them: [], by: "model" });
  });

  it("falls back to tracked promises and the open question", async () => {
    mode = "off";
    const p = mia();
    const said = store.signals.find((s) => s.personId === p.id && s.direction === "outbound")!;
    store.followups!.push({ id: "f1", personId: p.id, kind: "promise", title: "Send the term sheet", quote: said.rawText, signalId: said.id, saidAt: said.occurredAt, dueAt: Date.now() + H });
    const r = await assist(store, p, "loose_ends");
    expect(r).toMatchObject({ action: "loose_ends", by: "rules", them: [] });
    if (r.action !== "loose_ends") throw new Error();
    expect(r.you[0]).toBe("Send the term sheet");
    expect(r.you[1]).toMatch(/^Answer “.*Q3 numbers\?”$/);
  });

  it("finds a promise in the owner's latest message that nothing tracks yet", async () => {
    mode = "off";
    const r = await assist(store, mia(), "loose_ends");
    if (r.action !== "loose_ends") throw new Error();
    expect(r.you[0]).toMatch(/^You said “I'll send you the term sheet/);
  });

  it("puts the owner's own open question on their side", async () => {
    mode = "off";
    const p = chat("Leo Brandt", "+41790000002", [["out", "Can you send me the deck?", 3]]);
    const r = await assist(store, p, "loose_ends");
    expect(r).toMatchObject({ you: [], them: ["Answer your question “Can you send me the deck?”"] });
  });
});

describe("drafts only on demand", () => {
  it("writes no drafts as messages arrive unless IMPRINT_AUTO_DRAFTS=true", async () => {
    const { draftImportant } = await import("@/integrations/pipeline");
    answer = () => JSON.stringify({ message: "Sure.", rules_used: [], facts_used: [] });
    const p = mia();
    p.importance = "important";
    const loop = store.loops.find((l) => l.personId === p.id && l.state === "ready")!;
    vi.stubEnv("IMPRINT_AUTO_DRAFTS", "");
    await draftImportant(store, [{ loop, person: p }], async () => [], () => false, null);
    vi.unstubAllEnvs();
    expect(store.artifacts).toEqual([]);
    expect(calls.filter((c) => c.system.startsWith("Write Dana's next"))).toEqual([]);
  });
});

describe("the route", () => {
  it("returns the result with the state, and refuses unknown actions", async () => {
    mode = "off";
    const app = buildApp({ auth: null, devNoAuth: true });
    const p = mia();
    const ok = await app.inject({ method: "POST", url: `/api/people/${p.id}/assist`, headers: { "x-inbox-secret": "s" }, payload: { action: "loose_ends" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().assist.action).toBe("loose_ends");
    expect(ok.json().state.outbox).toEqual([]);
    const bad = await app.inject({ method: "POST", url: `/api/people/${p.id}/assist`, headers: { "x-inbox-secret": "s" }, payload: { action: "send" } });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});

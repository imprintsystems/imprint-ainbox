import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const systems: string[] = [];
const replies: string[] = [];
vi.mock("@/integrations/claude", () => ({
  complete: vi.fn(async (system: string, user: string) => {
    calls.push(user);
    systems.push(system);
    return replies.shift() ?? JSON.stringify({ message: "Passt, machen wir so.", rules_used: [], facts_used: [] });
  }),
}));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const { emptyStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { importanceOf, readAsk, refreshMemory, setImportance } = await import("./importance");
const { draftImportant } = await import("@/integrations/pipeline");
const { openFollowups, scanChatByRules, tidyTitle } = await import("./followups");
const { draftWithContext } = await import("./drafting");
const { cardFor } = await import("./view");
type Store = import("./types").Store;
type Person = import("./types").Person;

const H = 3_600_000;
let store: Store;
let n = 0;

function chat(name: string, phone: string, lines: ["in" | "out", string, number][]) {
  for (const [dir, text, hoursAgo] of lines)
    ingest(store, { channel: "whatsapp", direction: dir === "in" ? "inbound" : "outbound", externalId: `m${n++}`, occurredAt: Date.now() - hoursAgo * H, text, from: { name, phone } });
  return store.people.find((p) => p.displayName === name)!;
}
const loopOf = (p: Person) => store.loops.find((l) => l.personId === p.id && (l.state === "ready" || l.state === "needs_clarify")) ?? null;
const remember = (p: Person, facts: string[]) => refreshMemory(store, p, async () => facts.map((claim) => ({ claim })), () => true);
const imp = (p: Person) => importanceOf(store, p, loopOf(p));

const friend = (name: string, phone: string, last: string) =>
  chat(name, phone, [
    ["out", "Hey, wie gahts?", 30],
    ["in", "Guet und dir?", 29.5],
    ["out", "Au guet", 29],
    ["in", "Was machsch hüt?", 6],
    ["out", "Schaffe", 5.5],
    ["out", "Und du?", 5.4],
    ["in", "Nüt bsunders", 5],
    ["out", "Nice", 4.8],
    ["in", last, 1],
  ]);

beforeEach(() => {
  store = emptyStore();
  calls.length = 0;
  systems.length = 0;
  replies.length = 0;
});

describe("what the last message asks", () => {
  it("tells real asks from low-signal messages", () => {
    expect(readAsk(["Sölle mer das so mache, was meinsch?"])!.label).toBe("asks for a decision");
    expect(readAsk(["Was kostet das Angebot in CHF?"])!.label).toBe("asks about money");
    expect(readAsk(["Hast du morgen um 14:00 Zeit?"])!.label).toBe("asks about a date");
    expect(readAsk(["Kannst du mir das PDF schicken?"])!.label).toBe("asks for a document");
    expect(readAsk(["Wie gahts dir?"])!.label).toBe("asks a question");
    expect(readAsk(["😭😭😭"])!.label).toBe("just a reaction");
    expect(readAsk(["hahahaha bro würklich"])!.label).toBe("small talk");
    expect(readAsk(["https://example.com/x"])!.label).toBe("only a link");
    expect(readAsk(["Seeehr geil!"])!.weight).toBeLessThan(0);
  });
});

describe("importance", () => {
  it("a cofounder from Imprint memory who asks something is important, with a readable reason", async () => {
    const david = chat("David Kandler", "+41790000001", [
      ["out", "Hesch d Zahle gseh?", 20],
      ["in", "Hesch es scho agluegt?", 1],
    ]);
    expect(imp(david).important).toBe(false);
    await remember(david, ["David Kandler is co-founder and CEO of Imprint Systems."]);
    expect(imp(david)).toMatchObject({ important: true, by: "imprint", reason: "Cofounder, asks a question" });
    chat("David Kandler", "+41790000001", [["in", "Sölle mer das Angebot so verschicke?", 0.5]]);
    expect(imp(david).reason).toBe("Cofounder, asks for a decision");
  });

  it("a known work contact is moved to work, unknown phone contacts stay personal, Erik's own choice wins", async () => {
    const david = chat("David Kandler", "+41790000001", [["in", "Hesch Zyt?", 1]]);
    const lena = chat("Lena", "+41790000002", [["in", "Hesch Zyt?", 1]]);
    const moris = chat("Moris", "+41790000003", [["in", "Hesch Zyt?", 1]]);
    expect(david.scope).toBe("personal");
    await remember(david, ["David Kandler is co-founder and CEO of Imprint Systems."]);
    await remember(lena, []);
    moris.scope = "personal";
    moris.scopeBy = "you";
    await remember(moris, ["Moris is a colleague of the owner at START Global."]);
    expect([david.scope, lena.scope, moris.scope]).toEqual(["work", "personal", "personal"]);
    expect(david.crmRecordId).toBeNull();
  });

  it("small talk, reactions and pitches from people Erik never wrote to land in Other", () => {
    const dennis = friend("Dennis", "+41790000004", "Seeehr geil!");
    const robin = friend("Robin", "+41790000005", "😭😭😭");
    const pitch = chat("Anthony", "+41790000006", [["in", "Hey Erik, now a better time to connect?", 2]]);
    expect(imp(dennis)).toMatchObject({ important: false, reason: "Small talk" });
    expect(imp(robin)).toMatchObject({ important: false, reason: "Just a reaction" });
    expect(imp(pitch)).toMatchObject({ important: false, reason: "You've never replied" });
  });

  it("a close friend who asks something is important; an old ask fades", () => {
    const ella = friend("Ella", "+41790000007", "Chunsch hüt am 19:00 zum Znacht?");
    expect(imp(ella)).toMatchObject({ important: true, reason: "Asks about a date, you reply fast" });
    const old = chat("Noah", "+41790000008", [
      ["out", "Hoi", 200],
      ["in", "Hast du Zeit?", 150],
    ]);
    expect(imp(old).important).toBe(false);
    expect(imp(old).reason).toMatch(/days old/);
  });
});

describe("Erik's corrections", () => {
  it("an override sticks and shows as his choice", () => {
    const dennis = friend("Dennis", "+41790000004", "Seeehr geil!");
    setImportance(store, dennis, "important", loopOf(dennis));
    expect(imp(dennis)).toMatchObject({ important: true, by: "you", reason: "You marked important" });
    setImportance(store, dennis, "other", loopOf(dennis));
    expect(imp(dennis)).toMatchObject({ important: false, by: "you" });
  });

  it("moving people to Other changes later decisions for people like them", () => {
    const a = friend("Ella", "+41790000007", "Wie gahts dir?");
    const b = friend("Mia", "+41790000009", "Was machsch am Wuchenend?");
    const c = friend("Lia", "+41790000010", "Hesch gseh was passiert isch?");
    expect([imp(a), imp(b), imp(c)].map((x) => x.important)).toEqual([true, true, true]);
    expect(setImportance(store, a, "other", loopOf(a))).toMatch(/count .* for less/);
    expect(imp(c).important).toBe(false);
    expect(c.importance).toBeUndefined();
    setImportance(store, b, "important", loopOf(b));
    expect(imp(b).important).toBe(true);
  });
});

describe("drafting only for important people", () => {
  it("drafts Needs you, spends nothing on Other, and drops old unasked drafts once", async () => {
    const david = chat("David Kandler", "+41790000001", [
      ["out", "Hesch d Zahle gseh?", 20],
      ["in", "Sölle mer das Angebot so verschicke?", 1],
    ]);
    const dennis = friend("Dennis", "+41790000004", "Seeehr geil!");
    const dl = loopOf(david)!;
    const nl = loopOf(dennis)!;
    store.artifacts.push({ id: "old", loopId: nl.id, kind: "reply_whatsapp", primaryActionLabel: "Send", draftPayload: { to: "x", body: "old" }, payload: { to: "x", body: "old" }, requiresGate2: true, idempotencyKey: "old" });
    const facts: Record<string, string[]> = { "David Kandler": ["David Kandler is co-founder and CEO of Imprint Systems."] };
    await draftImportant(store, [{ loop: dl, person: david }, { loop: nl, person: dennis }], async (name) => (facts[name] ?? []).map((claim) => ({ claim, subject: name })), () => true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/David/);
    expect(store.artifacts.filter((a) => a.loopId === dl.id)).toHaveLength(1);
    expect(store.artifacts.filter((a) => a.loopId === nl.id)).toHaveLength(0);
    expect(david.scope).toBe("work");
  });
});

describe("follow-ups", () => {
  it("a due promise counts until Erik writes to them again", async () => {
    const juan = chat("Juan", "+41790000013", [
      ["in", "How is it going?", 80],
      ["out", "Ofc! Will let you know", 79],
    ]);
    store.followups = [{ id: "f1", personId: juan.id, kind: "promise", title: "Tell Juan how it goes", quote: "Will let you know", signalId: "s", saidAt: Date.now() - 79 * H, dueAt: Date.now() - H }];
    const loop = { id: "l1", personId: juan.id, state: "ready" as const, triggerType: "followup_due" as const, summary: "", priorityScore: 0.6, createdAt: 0, updatedAt: 0 };
    store.followups[0].surfacedLoopId = loop.id;
    expect(importanceOf(store, juan, loop).reason).toMatch(/promise is due/i);
    for (const l of store.loops) l.state = "dismissed";
    store.loops.push({ ...loop, decayLabel: "Due" });
    expect(cardFor(store, juan.id)!.loop.decayLabel).toBe("Due");
    chat("Juan", "+41790000013", [["out", "Going well, lots of pivoting", 2]]);
    expect(importanceOf(store, juan, loop)).toMatchObject({ important: false, reason: "You wrote since your promise" });
    expect(cardFor(store, juan.id)!.loop.decayLabel).toBeUndefined();
    await remember(juan, ["Juan is co-founder of a startup Erik works with."]);
    expect(importanceOf(store, juan, loop)).toMatchObject({ important: false, reason: "Cofounder, you wrote since your promise" });
  });

  it("promise titles name the thing, never a vague follow-up", () => {
    expect(tidyTitle("Send Dennis the new version", "I schick dir d neui Version")).toBe("Send Dennis the new version");
    expect(tidyTitle("Follow up with Juan as promised", "Ofc! Will let you know")).toBe("You said: “Ofc! Will let you know”");
    expect(tidyTitle("Get back to Mia", "I'll check the numbers tonight and tell you. Promise")).toBe("You said: “I'll check the numbers tonight and tell you.”");
  });

  it("never nudges a call that is long over", () => {
    const luis = chat("Luis", "+41790000011", [["out", "hey bro, bin im call, chunsch no? https://meet.google.com/abc", 200]]);
    const mia = chat("Mia", "+41790000012", [["out", "Hesch s Dokument scho agluegt?", 200]]);
    scanChatByRules(store, luis);
    scanChatByRules(store, mia);
    expect(openFollowups(store).map((f) => f.personId)).toEqual([mia.id]);
  });
});

describe("draft length", () => {
  it("drafts as long as Erik usually writes to that person and shortens a long draft once", async () => {
    const dennis = chat("Dennis", "+41790000004", [
      ["out", "Jo safe", 50],
      ["out", "Passt für mich", 40],
      ["out", "Klar, morn am 10i", 30],
      ["out", "Nice, merci dir", 20],
      ["in", "Wie findsch d neui Version vom Pitch Deck?", 1],
    ]);
    const long = Array.from({ length: 45 }, (_, i) => `wort${i}`).join(" ");
    replies.push(JSON.stringify({ message: long, rules_used: [], facts_used: [] }), JSON.stringify({ message: "Gseht guet us, merci!", rules_used: [], facts_used: [] }));
    const d = await draftWithContext(store, dennis, "Reply to their latest message.", "whatsapp");
    expect(systems[0]).toMatch(/usually about 3 words and rarely over 4/);
    expect(calls).toHaveLength(2);
    expect(d!.body).toBe("Gseht guet us, merci!");
    expect(d!.why.map((w) => w.label)).toContain("Length: about 3 words, like your messages to Dennis");
  });
});

describe("reason when you wrote last", () => {
  it("says so instead of 'Nothing asked'", async () => {
    const { emptyStore } = await import("@/db/store");
    const { ingest } = await import("./stitcher");
    const { importanceOf } = await import("./importance");
    const store = emptyStore();
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "w1", occurredAt: Date.now() - 7200_000, text: "Ça marche pour demain", from: { name: "Inès", phone: "+33600000001" } });
    ingest(store, { channel: "whatsapp", direction: "outbound", externalId: "w2", occurredAt: Date.now() - 3600_000, text: "Top, à demain", from: { name: "Inès", phone: "+33600000001" } });
    expect(importanceOf(store, store.people[0]).reason).toBe("You wrote last");
  });
});

describe("groups need you only when it's about you", () => {
  const setup = async () => {
    const { emptyStore } = await import("@/db/store");
    const { ingest } = await import("./stitcher");
    const { importanceOf } = await import("./importance");
    const store = emptyStore();
    let n = 0;
    const say = (text: string, dir: "inbound" | "outbound", extra: { author?: string; toYou?: boolean } = {}) =>
      ingest(store, { channel: "whatsapp", direction: dir, externalId: `g${n++}`, occurredAt: Date.now() - 600_000 + n * 1000, text, from: { name: "Climbing crew", group: "whatsapp-group-!g" }, ...extra });
    return { store, say, imp: () => importanceOf(store, store.people[0]) };
  };

  it("chatter waits, even with questions and prices", async () => {
    const { say, imp } = await setup();
    say("Who has the price list for the gym?", "inbound", { author: "Ana" });
    expect(imp()).toMatchObject({ important: false, reason: "Group, nothing for you" });
  });

  it("a mention or a reply to you", async () => {
    const { say, imp } = await setup();
    say("Hello all", "inbound", { author: "Ana" });
    say("Can you book?", "inbound", { author: "Ben", toYou: true });
    expect(imp()).toMatchObject({ important: true, reason: "Ben wrote to you" });
  });

  it("a question right after your message", async () => {
    const { say, imp } = await setup();
    say("I can drive", "outbound");
    say("Great, at what time?", "inbound", { author: "Ana" });
    expect(imp()).toMatchObject({ important: true, reason: "Ana asks after your message" });
  });

  it("groups never go to TypeSafe", async () => {
    const { store, say } = await setup();
    say("Who's in?", "inbound", { author: "Ana" });
    const { judge } = await import("./judgments");
    let called = 0;
    store.owner.role = "founder";
    expect(await judge(store, store.people[0], async () => (called++, {}))).toBeNull();
    expect(called).toBe(0);
  });
});

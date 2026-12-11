import { beforeEach, describe, expect, it, vi } from "vitest";

// How the inbox learns the owner's way of writing without the Imprint daemon: their own sent messages
// as style examples, and a rule from what they changed in a draft before sending it.
const calls: { system: string; user: string }[] = [];
let answer: (system: string) => string | null = () => null;
vi.mock("@/integrations/claude", () => ({
  complete: vi.fn(async (system: string, user: string) => {
    calls.push({ system, user });
    return answer(system);
  }),
  drafter: () => "api",
}));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));
process.env.DRY_RUN = "true";

const { emptyStore, replaceStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { ownVoice, ownWords } = await import("./voice");
const { draftWithContext, learnFromSentDraft } = await import("./drafting");
const { buildApp } = await import("@/server");
type Store = import("./types").Store;
type Channel = import("./types").Channel;

const H = 3_600_000;
let store: Store;
let n = 0;

function say(name: string, who: { phone?: string; email?: string }, lines: ["in" | "out", string, number][], channel: Channel = "whatsapp") {
  for (const [dir, text, hoursAgo] of lines)
    ingest(store, { channel, direction: dir === "in" ? "inbound" : "outbound", externalId: `m${n++}`, occurredAt: Date.now() - hoursAgo * H, text, subject: channel === "gmail" ? "Hello" : undefined, from: { name, ...who } });
  return store.people.find((p) => p.displayName === name)!;
}

beforeEach(() => {
  store = emptyStore();
  store.onboarded = true;
  store.chatRoutes = {};
  store.owner = { name: "Dana", email: "dana@example.com", company: "", profileMd: "" };
  store.followups = [];
  replaceStore(store);
  calls.length = 0;
  answer = () => null;
});

describe("own voice (style examples from the owner's sent messages)", () => {
  it("takes the same kind of message and side of life, this person's first, and none the draft already sees", () => {
    const ben = say("Ben Ito", { phone: "+41790000002" }, [["in", "Lunch?", 50], ["out", "hey ben, sure thing, 12:30 works", 49], ["out", "running 5 min late sorry", 48]]);
    say("Cleo Hart", { phone: "+41790000003" }, [["in", "Deck?", 40], ["out", "yep sending it tonight", 39]]);
    say("Dan Roy", { email: "dan@example.com" }, [["in", "Hi Dana", 30], ["out", "Hi Dan,\n\nThanks, all good on my side.\n\nBest,\nDana", 29]], "gmail");
    const mia = say("Mia Keller", { phone: "+41790000001" }, [["in", "Call Thursday?", 3], ["out", "works for me", 2]]);
    const mum = say("Mum", { phone: "+41790000009" }, [["in", "Dinner sunday?", 5], ["out", "oui maman, avec plaisir", 4]]);
    for (const p of [ben, mia]) p.scope = "work";
    store.people.find((p) => p.displayName === "Cleo Hart")!.scope = "work";
    store.people.find((p) => p.displayName === "Dan Roy")!.scope = "work";
    mum.scope = "personal";
    // Mia's whole chat is already in the draft's conversation, so only Ben's and Cleo's lines are examples.
    const inChat = new Set(store.signals.filter((s) => s.personId === mia.id).map((s) => s.id));
    const v = ownVoice(store, mia, "whatsapp", inChat)!;
    expect(v.examples).toBe(3);
    expect(v.text).toContain("hey ben, sure thing");
    expect(v.text).toContain("yep sending it tonight");
    expect(v.text).not.toContain("Thanks, all good"); // an email, not a chat message
    expect(v.text).not.toContain("oui maman"); // personal, not work
    expect(v.text).toMatch(/only for style.*take no facts/);
    // To Ben, his own older messages come first.
    const forBen = ownVoice(store, ben, "whatsapp", new Set())!;
    expect(forBen.examplesToRecipient).toBe(2);
    expect(forBen.text.split("\n")[1]).toContain("to Ben");
  });

  it("needs three messages, and nothing for a sample contact", () => {
    const mia = say("Mia Keller", { phone: "+41790000001" }, [["out", "ok cool", 3], ["out", "see you then", 2]]);
    expect(ownVoice(store, mia, "whatsapp", new Set())).toBeNull();
    say("Ben Ito", { phone: "+41790000002" }, [["out", "on my way now", 1]]);
    expect(ownVoice(store, mia, "whatsapp", new Set())).not.toBeNull();
    mia.sample = true;
    expect(ownVoice(store, mia, "whatsapp", new Set())).toBeNull();
  });

  it("keeps only the owner's words of an email", () => {
    expect(ownWords("Sounds good, Friday then.\n\nOn Mon, 7 Dec 2026, Maya wrote:\n> Friday?\n> M")).toBe("Sounds good, Friday then.");
    expect(ownWords("Yes.\n> quoted\nBest,\nDana")).toBe("Yes.\nBest,\nDana");
  });

  it("goes into the draft when the daemon isn't there, and the draft says so", async () => {
    say("Ben Ito", { phone: "+41790000002" }, [["out", "hey ben, sure thing", 49], ["out", "running 5 min late sorry", 48], ["out", "yep sending it tonight", 39]]);
    const mia = say("Mia Keller", { phone: "+41790000001" }, [["in", "Call Thursday?", 3]]);
    answer = () => JSON.stringify({ message: "works for me", rules_used: [], facts_used: [] });
    const d = (await draftWithContext(store, mia, "Answer Mia.", "whatsapp"))!;
    expect(calls[0].user).toContain("How Dana writes:\nMessages Dana sent recently");
    expect(calls[0].user).toContain("running 5 min late sorry");
    expect(d.why.find((w) => w.kind === "style")?.label).toBe("How you write: 3 past messages");
  });
});

describe("learning from a sent draft", () => {
  const rule = () => JSON.stringify({ title: "No greeting", rule: "Start with the answer, no greeting." });

  it("learns the habit from what the owner changed", async () => {
    const mia = say("Mia Keller", { phone: "+41790000001" }, [["in", "Call Thursday?", 3]]);
    answer = (s) => (s.startsWith("The author edited") ? rule() : null);
    const lens = await learnFromSentDraft(store, mia, "Hi Mia, yes, Thursday works for me.", "yes, thursday works for me", "whatsapp");
    expect(lens?.instruction).toBe("Start with the answer, no greeting.");
    expect(store.lenses[0].origin).toMatchObject({ before: "Hi Mia, yes, Thursday works for me.", after: "yes, thursday works for me" });
  });

  it("a draft cut down hard is still an edit (the most telling kind)", async () => {
    const mia = say("Mia Keller", { phone: "+41790000001" }, [["in", "Call Thursday?", 3]]);
    answer = (s) => (s.startsWith("The author edited") ? rule() : null);
    expect(await learnFromSentDraft(store, mia, "Hello Mia! Thank you so much for the reminder. I will definitely join.", "Yes I'll join", "whatsapp")).not.toBeNull();
  });

  it("learns nothing from an unchanged draft, a rewrite, a demo inbox, or a failed model call", async () => {
    const mia = say("Mia Keller", { phone: "+41790000001" }, [["in", "Call Thursday?", 3]]);
    answer = (s) => (s.startsWith("The author edited") ? rule() : null);
    expect(await learnFromSentDraft(store, mia, "Thursday works.", "Thursday works.", "whatsapp")).toBeNull();
    expect(await learnFromSentDraft(store, mia, "Hi Mia, yes, Thursday works for me.", "Can't talk, driving. Later!", "whatsapp")).toBeNull();
    expect(calls).toHaveLength(0);
    store.chatRoutes = undefined;
    expect(await learnFromSentDraft(store, mia, "Hi Mia, Thursday works.", "thursday works", "whatsapp")).toBeNull();
    store.chatRoutes = {};
    const extract = vi.fn(async () => {
      throw new Error("model down");
    });
    expect(await learnFromSentDraft(store, mia, "Hi Mia, Thursday works.", "thursday works", "whatsapp", extract)).toBeNull();
    expect(store.lenses).toHaveLength(0);
  });

  it("the reply box's send carries the draft, sends, then says what it learned", async () => {
    const mia = say("Mia Keller", { phone: "+41790000001" }, [["in", "Call Thursday?", 3]]);
    answer = (s) => (s.startsWith("The author edited") ? rule() : null);
    const app = buildApp({ auth: null, devNoAuth: true });
    const res = await app.inject({ method: "POST", url: `/api/people/${mia.id}/send`, headers: { "x-inbox-secret": "s" }, payload: { channel: "whatsapp", body: "yes, thursday works for me", draft: "Hi Mia, yes, Thursday works for me." } });
    expect(res.statusCode).toBe(200);
    expect(res.json().learned).toBe("Learned: No greeting. Start with the answer, no greeting.");
    expect(store.outbox.at(-1)).toMatchObject({ dryRun: true });
    expect(store.signals.some((s) => s.direction === "outbound" && s.rawText === "yes, thursday works for me")).toBe(true);
    // Without a draft, a send is only a send.
    calls.length = 0;
    const plain = await app.inject({ method: "POST", url: `/api/people/${mia.id}/send`, headers: { "x-inbox-secret": "s" }, payload: { channel: "whatsapp", body: "talk soon" } });
    expect(plain.json().learned ?? null).toBeNull();
    expect(calls).toHaveLength(0);
    await app.close();
  });
});

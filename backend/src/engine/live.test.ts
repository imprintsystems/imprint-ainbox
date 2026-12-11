import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const calls: { system: string; user: string }[] = [];
let draftReply = JSON.stringify({ message: "Klar, ich schick dir die neue Version morgen.", rules_used: [1], facts_used: [1] });

vi.mock("@/integrations/claude", () => ({
  complete: vi.fn(async (system: string, user: string) => {
    calls.push({ system, user });
    if (system.startsWith("Write Erik's next")) return draftReply;
    if (system.includes("edited a drafted message")) return JSON.stringify({ title: "Drop the greeting", rule: "Start chat replies with the answer, no greeting line." });
    return null;
  }),
}));

const recorded: string[] = [];
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => true,
  daemonUrl: async () => "http://127.0.0.1:4173",
  writingContext: async () => ({ summary: "Short, Swiss German with friends", rules: ["No em dashes"], examples: 6, examplesToRecipient: 2, fixes: 1, text: "Erik writes short Swiss German messages." }),
  recall: async (name: string) => (name.startsWith("Dennis") ? [{ claim: "Dennis Schmid builds the new landing page with Erik.", subject: "Dennis Schmid" }] : []),
  addRule: async (statement: string) => {
    recorded.push(statement);
    return true;
  },
}));

const dir = mkdtempSync(join(tmpdir(), "imprint-inbox-test-"));
process.env.DATA_DIR = dir;
process.env.IMPRINT_OWNER_NAME = "Erik";
process.env.DRY_RUN = "true";
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const { liveStore, replaceStore, now } = await import("@/db/store");
const { loadStore, saveStoreNow, dbPath } = await import("@/db/persist");
const { approve, artifactsOf, autoDraft, retarget, adaptForChannel } = await import("./executor");
const { closeFollowup, detectPromise, dueFrom, openFollowups, scanChat, surfaceDue } = await import("./followups");
const { learnRuleFromEdit } = await import("./drafting");
const { setSample } = await import("./sample");
const { ingest } = await import("./stitcher");
const { factsAbout } = await vi.importActual<typeof import("@/integrations/imprint")>("@/integrations/imprint");
type Store = import("./types").Store;
type MessagePayload = import("./types").MessagePayload;

const D = 86_400_000;
let store: Store;

function chat(name: string, phone: string, lines: [("in" | "out"), string, number][]) {
  for (const [dir, text, daysAgo] of lines)
    ingest(store, { channel: "whatsapp", direction: dir === "in" ? "inbound" : "outbound", externalId: `${phone}-${text.slice(0, 12)}`, occurredAt: Date.now() - daysAgo * D, text, from: { name, phone } });
  return store.people.find((p) => p.displayName === name)!;
}
const openLoop = (personId: string) => store.loops.find((l) => l.personId === personId && (l.state === "ready" || l.state === "needs_clarify"))!;

beforeEach(() => {
  store = liveStore();
  store.chatRoutes = {};
  replaceStore(store);
  calls.length = 0;
  recorded.length = 0;
  draftReply = JSON.stringify({ message: "Klar, ich schick dir die neue Version morgen.", rules_used: [1], facts_used: [1] });
});

describe("drafts that know how you write", () => {
  it("a draft carries its sources: chat, Imprint style, facts about the person", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [["in", "Hesch scho d neui Version?", 0.1]]);
    await autoDraft(store, openLoop(dennis.id), dennis);
    const a = artifactsOf(store, openLoop(dennis.id))[0];
    expect((a.payload as MessagePayload).body).toMatch(/neue Version/);
    const kinds = a.why!.map((w) => w.kind);
    expect(kinds).toEqual(expect.arrayContaining(["chat", "style", "fact"]));
    expect(a.why!.find((w) => w.kind === "style")!.label).toMatch(/6 past messages \(2 to Dennis\)/);
    expect(calls[0].user).toMatch(/How Erik writes \(from Imprint\)/);
    expect(calls[0].user).toMatch(/Dennis Schmid builds the new landing page/);
  });

  it("only uses facts whose subject is the person", () => {
    const facts = [
      { claim: "David Schmid is at CSEM.", subject: "David Schmid" },
      { claim: "Dennis Schmid builds the landing page.", subject: "Dennis Schmid" },
    ];
    expect(factsAbout(facts, "Dennis Schmid").map((f) => f.subject)).toEqual(["Dennis Schmid"]);
    expect(factsAbout(facts, "Dennis")).toHaveLength(1);
  });
});

describe("learning from edits", () => {
  it("an edited draft becomes a rule with its source, is saved in Imprint and cited on the next draft", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [["in", "Hesch scho d neui Version?", 0.1]]);
    await autoDraft(store, openLoop(dennis.id), dennis);
    const loop = openLoop(dennis.id);
    const draft = artifactsOf(store, loop)[0];
    const { learned } = await approve(store, loop, dennis, { [draft.id]: { ...(draft.payload as MessagePayload), body: "Morn schick ich sie dir." } });
    expect(learned).toMatch(/Drop the greeting/);
    const lens = store.lenses.find((l) => l.title === "Drop the greeting")!;
    expect(lens.scope).toBe("personal");
    expect(lens.origin).toMatchObject({ person: "Dennis Schmid", channel: "whatsapp", after: "Morn schick ich sie dir.", savedToImprint: true });
    expect(recorded).toEqual(["Start chat replies with the answer, no greeting line."]);

    const ella = chat("Ella", "+41790000002", [["in", "Chunsch au am Samstig?", 0.05]]);
    await autoDraft(store, openLoop(ella.id), ella);
    const next = artifactsOf(store, openLoop(ella.id))[0];
    expect(calls.at(-1)!.user).toMatch(/R1\. Start chat replies with the answer/);
    expect(next.why!.find((w) => w.kind === "rule")).toMatchObject({ label: "Drop the greeting", lensId: lens.id });
    expect(next.learnedCitation).toBe("Drop the greeting · per your edit for Dennis");
  });

  it("an unchanged send learns nothing and counts as a Shadow Mode match", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [["in", "Hesch scho d neui Version?", 0.1]]);
    for (let i = 0; i < 5; i++) {
      ingest(store, { channel: "whatsapp", direction: "inbound", externalId: `d-${i}`, occurredAt: Date.now() + i, text: `Frage ${i}?`, from: { name: "Dennis Schmid", phone: "+41790000001" } });
      const loop = openLoop(dennis.id);
      await autoDraft(store, loop, dennis);
      const { learned } = await approve(store, loop, dennis, {});
      expect(learned).toBeNull();
    }
    const pattern = store.shadowPatterns.find((p) => p.patternKey === "chat_reply" && p.scope === "personal")!;
    expect(pattern.consecutiveMatches).toBe(5);
    expect(pattern.offerPending).toBe(true);
    expect(pattern.graduatedZeroTouch).toBe(false);
  });

  it("personal-chat rules never become work rules", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [["in", "Hesch Zyt?", 0.1]]);
    const lens = await learnRuleFromEdit(store, dennis, "Hallo Dennis, ja ich habe Zeit.", "Ja klar", "whatsapp", async () => ({ title: "Short yes", rule: "Answer yes questions in two words." }), async () => true);
    expect(lens!.scope).toBe("personal");
    expect(store.lenses.filter((l) => l.scope === "work")).toHaveLength(0);
  });
});

describe("promises become follow-ups", () => {
  it("finds promises in English, German and Swiss German", () => {
    expect(detectPromise("Sure, I'll send you the deck tomorrow")).toMatch(/I'll send you the deck tomorrow/);
    expect(detectPromise("Ich schicke dir die Unterlagen am Freitag")).toMatch(/schicke dir/);
    expect(detectPromise("I denk es wär besser, wenn ich dir di neu Version schick wenn sie fertig isch")).toBeTruthy();
    expect(detectPromise("Haha nice, see you")).toBeNull();
  });

  it("dates the follow-up from what was said", () => {
    const monday = new Date(2026, 11, 7, 15).getTime();
    expect(new Date(dueFrom(monday, "I'll send it tomorrow")).getDate()).toBe(8);
    expect(new Date(dueFrom(monday, "ich schick dir das am Freitag")).getDay()).toBe(5);
    expect(new Date(dueFrom(monday, "something")).getDate()).toBe(9);
  });

  it("a real-chat promise lands in Jobs and comes back in Needs you when due", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [
      ["in", "Wie gseht d Landingpage us?", 4],
      ["out", "I denk es wär besser, wenn ich dir di neu Version schick wenn sie fertig isch", 3.9],
      ["in", "Perfekt, danke!", 3.8],
    ]);
    await scanChat(store, dennis, async () => [{ quote: "wenn ich dir di neu Version schick", title: "Send Dennis the new version", due_in_days: 2 }]);
    const open = openFollowups(store, dennis.id);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "promise", title: "Send Dennis the new version" });
    await scanChat(store, dennis, async () => {
      throw new Error("must not scan an unchanged chat twice");
    });
    expect(surfaceDue(store)).toHaveLength(0);
    openLoop(dennis.id).state = "dismissed";
    const loops = surfaceDue(store);
    expect(loops).toHaveLength(1);
    expect(loops[0]).toMatchObject({ triggerType: "followup_due", state: "ready", summary: "Send Dennis the new version" });
    closeFollowup(store, open[0].id);
    expect(openFollowups(store)).toHaveLength(0);
    expect(store.loops.find((l) => l.id === loops[0].id)!.state).toBe("dismissed");
  });

  it("ignores a model quote that Erik never wrote", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [["out", "Bis morn!", 1]]);
    await scanChat(store, dennis, async () => [{ quote: "I will send the contract", title: "Send contract" }]);
    expect(openFollowups(store)).toHaveLength(0);
  });
});

describe("state survives a restart", () => {
  it("rules, archive, snooze, follow-ups and Shadow Mode counts come back from disk", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [["out", "I'll send you the deck tomorrow", 1]]);
    await scanChat(store, dennis, async () => null);
    await learnRuleFromEdit(store, dennis, "Hallo Dennis, gerne.", "Gern", "whatsapp", async () => ({ title: "Short yes", rule: "Keep it short." }), async () => false);
    dennis.archivedAt = now(store);
    store.shadowPatterns[0].consecutiveMatches = 3;
    saveStoreNow(store);
    expect(statSync(dbPath()).mode & 0o777).toBe(0o600);
    const back = loadStore()!;
    expect(back.lenses.map((l) => l.title)).toContain("Short yes");
    expect(back.people.find((p) => p.displayName === "Dennis Schmid")!.archivedAt).toBe(dennis.archivedAt);
    expect(back.followups).toHaveLength(1);
    expect(back.shadowPatterns[0].consecutiveMatches).toBe(3);
  });
});

describe("sample deals", () => {
  it("blends marked sample deals next to real chats and removes them again", async () => {
    const dennis = chat("Dennis Schmid", "+41790000001", [["in", "Hesch Zyt?", 0.1]]);
    const before = { people: store.people.length, lenses: store.lenses.length, patterns: store.shadowPatterns.length };
    await setSample(store, true);
    const sample = store.people.filter((p) => p.sample);
    expect(sample.length).toBeGreaterThan(5);
    expect(store.people).toContain(dennis);
    expect(dennis.sample).toBeUndefined();
    expect(Object.keys(store.crm).length).toBeGreaterThan(0);
    const hanna = sample.find((p) => p.displayName === "Hanna")!;
    expect(hanna.scope).toBe("personal");
    expect(hanna.crmRecordId).toBeNull();
    await setSample(store, false);
    expect(store.people.length).toBe(before.people);
    expect(store.lenses.length).toBe(before.lenses);
    expect(store.shadowPatterns.length).toBe(before.patterns);
    expect(store.crm).toEqual({});
    expect(store.loops.every((l) => l.personId === dennis.id)).toBe(true);
  });
});

describe("a draft stays on its conversation's app", () => {
  it("won't move to another app (that's the person's other conversation), and adapts text between formats", async () => {
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "j1", occurredAt: Date.now(), text: "Can you send the pricing?", from: { name: "Jonas Weber", phone: "+4917612345678", email: "jonas@helixlabs.com" } });
    const jonas = store.people.find((p) => p.displayName === "Jonas Weber")!;
    draftReply = JSON.stringify({ message: "Sure, sending it today.", rules_used: [], facts_used: [] });
    await autoDraft(store, openLoop(jonas.id), jonas);
    const loop = openLoop(jonas.id);
    expect(jonas.app).toBe("whatsapp");
    await expect(retarget(store, loop, jonas, artifactsOf(store, loop)[0].id, "gmail")).rejects.toThrow(/is on WhatsApp/);
    expect(artifactsOf(store, loop)[0].kind).toBe("reply_whatsapp");
    expect(adaptForChannel("Hi Jonas,\n\nSure.\n\nBest,\nErik", "whatsapp", "Jonas")).toBe("Sure.");
  });
});

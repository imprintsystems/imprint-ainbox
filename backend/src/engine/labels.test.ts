import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({ complete: vi.fn(async () => null), drafter: () => "off" }));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const { emptyStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { judge, mockAsk } = await import("./judgments");
const { autoLabels, createLabel, deleteLabel, labelsOf, renameLabel, setLabel } = await import("./labels");
const { cardFor, snapshot } = await import("./view");
type Store = import("./types").Store;
type Person = import("./types").Person;

const H = 3_600_000;
let store: Store;
let n = 0;

function chat(name: string, from: { phone?: string; email?: string }, lines: ["in" | "out", string, number][], channel: "whatsapp" | "gmail" = "whatsapp") {
  for (const [dir, text, hoursAgo] of lines)
    ingest(store, { channel, direction: dir === "in" ? "inbound" : "outbound", externalId: `m${n++}`, occurredAt: Date.now() - hoursAgo * H, text, from: { name, ...from } });
  return store.people.find((p) => p.displayName === name)!;
}
const labels = (p: Person) => labelsOf(store, p, cardFor(store, p.id)?.loop ?? null);

beforeEach(() => {
  store = emptyStore();
  store.onboarded = true;
  store.owner = { name: "Dana", email: "dana@example.com", company: "", profileMd: "", role: "investor" };
});

describe("built-in labels from the plain patterns", () => {
  it("a question waiting for the owner needs a reply; answering it clears that", () => {
    const p = chat("Mia Keller", { phone: "+41790000001" }, [["in", "Can you send me the deck before Friday?", 2]]);
    expect(labels(p)).toContain("needs_reply");
    chat("Mia Keller", { phone: "+41790000001" }, [["out", "Sure, here it is.", 1]]);
    expect(labels(p)).not.toContain("needs_reply");
  });

  it("the owner's own unanswered question is waiting on them", () => {
    const p = chat("Leo Brandt", { phone: "+41790000002" }, [
      ["in", "Thanks for the call", 5],
      ["out", "Could you send the numbers for Q3?", 4],
    ]);
    expect(labels(p)).toContain("waiting");
    expect(labels(p)).not.toContain("needs_reply");
  });

  it("pitches, intros and newsletters", () => {
    const pitch = chat("Ana Ruiz", { email: "ana@startup.io" }, [["in", "Hi Dana, we're raising a seed round for our logistics startup. Could I share our deck?", 3]], "gmail");
    const intro = chat("Tom Weber", { phone: "+41790000003" }, [["in", "Could you introduce me to Sara from your fund?", 3]]);
    const news = chat("Weekly Digest", { email: "newsletter@digest.com" }, [["in", "This week in fintech. Unsubscribe here.", 3]], "gmail");
    expect(labels(pitch)).toEqual(expect.arrayContaining(["pitch", "work"]));
    expect(labels(intro)).toContain("intro");
    expect(labels(news)).toEqual(["bulk"]);
  });

  it("work or personal follows the chat's scope", () => {
    const p = chat("Mom", { phone: "+41790000004" }, [["in", "Dinner on Sunday?", 1]]);
    p.scope = "personal";
    expect(labels(p)).toContain("personal");
    p.scope = "work";
    expect(labels(p)).toContain("work");
  });
});

describe("built-in labels from TypeSafe's judgment", () => {
  it("uses the judgment's kind and bulk answer", async () => {
    const p = chat("Ben Ito", { email: "ben@co.com" }, [["in", "Would you be open to an intro to our CEO? We're raising a pre-seed.", 1]], "gmail");
    await judge(store, p, mockAsk);
    expect(p.judgment?.kind).toBe("intro_request");
    expect(autoLabels(store, p, null)).toEqual(expect.arrayContaining(["intro", "needs_reply", "work"]));
  });
});

describe("the owner's labels", () => {
  it("creates, renames and deletes their own labels, with names unique and built-ins protected", () => {
    const l = createLabel(store, "  Board  ");
    expect(l.name).toBe("Board");
    expect(() => createLabel(store, "board")).toThrow(/already/);
    expect(() => createLabel(store, "Needs reply")).toThrow(/already/);
    expect(() => createLabel(store, " ")).toThrow(/name/);
    renameLabel(store, l.id, "Board members");
    expect(snapshot(store).labels.find((x) => x.id === l.id)?.name).toBe("Board members");
    expect(() => renameLabel(store, "work", "Job")).toThrow(/Built-in/);
    const p = chat("Mia Keller", { phone: "+41790000001" }, [["in", "Hi", 2]]);
    setLabel(store, p, l.id, true);
    expect(labels(p)).toContain(l.id);
    deleteLabel(store, l.id);
    expect(labels(p)).not.toContain(l.id);
    expect(p.labels).toEqual([]);
  });

  it("takes a built-in label off for good, and puts one on by hand", () => {
    const p = chat("Mia Keller", { phone: "+41790000001" }, [["in", "Can you call me?", 2]]);
    expect(labels(p)).toContain("needs_reply");
    setLabel(store, p, "needs_reply", false);
    chat("Mia Keller", { phone: "+41790000001" }, [["in", "Are you there?", 1]]);
    expect(labels(p)).not.toContain("needs_reply");
    setLabel(store, p, "pitch", true);
    expect(labels(p)).toContain("pitch");
    setLabel(store, p, "needs_reply", true);
    expect(labels(p)).toContain("needs_reply");
    expect(() => setLabel(store, p, "nope", true)).toThrow(/not found/);
  });

  it("shows every chat's labels in the snapshot", () => {
    chat("Mia Keller", { phone: "+41790000001" }, [["in", "Can you call me?", 2]]);
    const s = snapshot(store);
    expect(s.chats[0].meta.labels).toContain("needs_reply");
    expect(s.labels.map((l) => l.id)).toEqual(["needs_reply", "important", "work", "personal", "pitch", "intro", "waiting", "bulk"]);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({ complete: vi.fn(async () => null) }));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const { emptyStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { importanceOf } = await import("./importance");
const { buildRequest, judge, readAnswers, mockAsk, JUDGED_PER_DAY } = await import("./judgments");
type Store = import("./types").Store;
type Person = import("./types").Person;
type Ask = import("./judgments").Ask;

const H = 3_600_000;
let store: Store;
let n = 0;

function chat(name: string, from: { phone?: string; email?: string }, lines: ["in" | "out", string, number][], channel: "whatsapp" | "gmail" = "whatsapp") {
  for (const [dir, text, hoursAgo] of lines)
    ingest(store, { channel, direction: dir === "in" ? "inbound" : "outbound", externalId: `j${n++}`, occurredAt: Date.now() - hoursAgo * H, text, from: { name, ...from } });
  return store.people.find((p) => p.displayName === name)!;
}
const loopOf = (p: Person) => store.loops.find((l) => l.personId === p.id && l.state === "ready") ?? null;
const noul = (v: number) => ({ type: "noul" as const, noul: v });
const answers = (o: Partial<Record<"asks" | "work" | "bulk" | "small_talk" | "promise" | "kind_fits", number>>, kind?: string, urgency = 0): Ask =>
  async () => ({
    asks: noul(o.asks ?? 0.1),
    work: noul(o.work ?? 0.9),
    bulk: noul(o.bulk ?? 0.05),
    small_talk: noul(o.small_talk ?? 0.1),
    promise: noul(o.promise ?? 0.1),
    urgency: { type: "score" as const, score: urgency, probabilities: {} },
    ...(kind ? { kind: { type: "choice" as const, choice: kind, probabilities: { [kind]: 0.8 } }, kind_fits: noul(o.kind_fits ?? 0.9) } : {}),
  });

beforeEach(() => {
  store = emptyStore();
  store.owner.name = "Lea Meier";
  store.owner.role = "investor";
});

describe("the TypeSafe request", () => {
  it("sends who wrote what with names, and asks the kind only when the owner picked a role", () => {
    const p = chat("Tom Weber", { email: "tom@acme.vc" }, [["out", "Happy to look at it.", 30], ["in", "Thanks Lea, would you co-invest in Nordlicht?", 2]], "gmail");
    const req = buildRequest(store, p);
    expect(req.model).toBe("jev-latest");
    expect(req.state).toMatchObject({ owner: { name: "Lea Meier", works_as: "an investor" }, channel: "email", other_person: { name: "Tom Weber" } });
    expect((req.state.messages as { from: string }[]).map((m) => m.from)).toEqual(["Lea Meier", "Tom Weber"]);
    expect(req.questions.asks.instructions).toMatch(/Tom Weber.*ask Lea Meier/);
    expect(Object.keys(req.questions.kind.criteria as object)).toContain("co_investor");
    store.owner.role = undefined;
    expect(buildRequest(store, p).questions.kind).toBeUndefined();
  });
});

describe("reading answers", () => {
  it("reads 0.7 and above as yes, 0.3 and below as no, the band between as unsure", () => {
    const j = readAnswers("k", 0, { asks: noul(0.82), work: noul(0.5), bulk: noul(0.1), small_talk: noul(0.2), promise: noul(0.71) });
    expect([j.asks, j.work, j.bulk, j.smallTalk, j.promise]).toEqual(["yes", "unsure", "no", "no", "yes"]);
  });
  it("drops the kind when the companion question says nothing fits", () => {
    const j = readAnswers("k", 0, { kind: { type: "choice", choice: "lp", probabilities: { lp: 0.9 } }, kind_fits: noul(0.1) });
    expect(j.kind).toBeNull();
  });
});

describe("sorting with judgments, decided in code", () => {
  it("a co-investor asking something lands in Needs you with the reason", async () => {
    const p = chat("Tom Weber", { email: "tom@acme.vc" }, [["in", "Would you co-invest in Nordlicht? We close Friday.", 2]], "gmail");
    await judge(store, p, answers({ asks: 0.9 }, "co_investor", 1));
    const i = importanceOf(store, p, loopOf(p));
    expect(i.important).toBe(true);
    expect(i.reason).toBe("Co-investor, asks you something");
  });

  it("a cold pitch waits in Other without a draft", async () => {
    const p = chat("Max Startup", { email: "max@startup.io" }, [["in", "Hi Lea, we are raising a seed round, can I send the deck?", 3]], "gmail");
    await judge(store, p, answers({ asks: 0.9 }, "pitch"));
    const i = importanceOf(store, p, loopOf(p));
    expect(i.important).toBe(false);
    expect(i.reason).toBe("Cold pitch, you've never replied");
  });

  it("a founder can mark an unasked sales pitch too (it was 'partner' before, and important)", async () => {
    store.owner.role = "founder";
    const p = chat("Dan Sales", { email: "dan@devshop.io" }, [["in", "Hi Lea, we help startups scale with offshore dev teams. Worth a 15 min chat?", 3]], "gmail");
    expect(Object.keys(buildRequest(store, p).questions.kind.criteria as object)).toContain("pitch");
    await judge(store, p, answers({ asks: 0.9 }, "pitch"));
    const i = importanceOf(store, p, loopOf(p));
    expect(i.important).toBe(false);
    expect(i.reason).toBe("Cold pitch, you've never replied");
  });

  it("a pitch through an intro counts even when you never wrote to them", async () => {
    const p = chat("Ana Costa", { email: "ana@flow.ai" }, [["in", "Hi Lea, Tom suggested I reach out. Could we talk about our round next week?", 3]], "gmail");
    await judge(store, p, answers({ asks: 0.9 }, "warm_pitch"));
    expect(importanceOf(store, p, loopOf(p)).important).toBe(true);
  });

  it("mail written for many people never needs you", async () => {
    const p = chat("Fund News", { email: "news@fund.com" }, [["in", "Our Q4 letter is out. Can you share it?", 3]], "gmail");
    await judge(store, p, answers({ asks: 0.8, bulk: 0.95 }));
    const i = importanceOf(store, p, loopOf(p));
    expect(i.important).toBe(false);
    expect(i.reason).toBe("Sent to many people");
  });

  it("an answer due today weighs more than a plain question", async () => {
    const p = chat("Nina Roth", { phone: "+41790000009" }, [["out", "Talk soon", 50], ["in", "Ok", 49], ["out", "Send it over", 30], ["in", "Can you sign the term sheet today?", 1]]);
    await judge(store, p, answers({ asks: 0.95 }, undefined, 2));
    expect(importanceOf(store, p, loopOf(p)).hits.find((h) => h.key === "ask")).toMatchObject({ weight: 3, label: "needs an answer today" });
  });

  it("small talk drops to Other", async () => {
    const p = chat("Ben Graf", { phone: "+41790000010" }, [["out", "Great dinner", 5], ["in", "Haha yes, thanks again", 1]]);
    await judge(store, p, answers({ small_talk: 0.9 }));
    expect(importanceOf(store, p, loopOf(p)).hits.find((h) => h.key === "low_signal")?.label).toBe("small talk");
  });

  it("moves an unknown phone contact to work only when TypeSafe is sure", async () => {
    const sure = chat("Kim Lee", { phone: "+41790000011" }, [["in", "Can we go through the cap table?", 1]]);
    const unsure = chat("Sam Ott", { phone: "+41790000012" }, [["in", "Can we talk later?", 1]]);
    expect(sure.scope).toBe("personal");
    await judge(store, sure, answers({ work: 0.92 }));
    await judge(store, unsure, answers({ work: 0.55 }));
    expect(sure.scope).toBe("work");
    expect(unsure.scope).toBe("personal");
  });

  it("a failed call is an error, not a no: the code rules decide and the log says why", async () => {
    const p = chat("Tom Weber", { email: "tom@acme.vc" }, [["in", "Would you co-invest?", 2]], "gmail");
    const j = await judge(store, p, async () => {
      throw new Error("TypeSafe 500");
    });
    expect(j).toBeNull();
    expect(p.judgment).toBeUndefined();
    expect(importanceOf(store, p, loopOf(p)).hits.find((h) => h.key === "ask")?.label).toBe("asks a question");
    expect(store.debug[0].text).toMatch(/Sorting Tom Weber failed.*TypeSafe 500/);
  });

  it("asks once per new message and stops after the daily limit", async () => {
    const ask = vi.fn(answers({ asks: 0.9 }));
    const p = chat("Tom Weber", { email: "tom@acme.vc" }, [["in", "Would you co-invest?", 2]], "gmail");
    await judge(store, p, ask);
    await judge(store, p, ask);
    expect(ask).toHaveBeenCalledTimes(1);
    store.usage = { day: store.usage!.day, judged: JUDGED_PER_DAY, drafts: 0 };
    const q = chat("Ana Costa", { email: "ana@flow.ai" }, [["in", "Got a minute?", 1]], "gmail");
    expect(await judge(store, q, ask)).toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("sorts again after the sorter is switched (mock answers are not kept for the real one)", async () => {
    const ask = vi.fn(answers({ asks: 0.9 }));
    const p = chat("Tom Weber", { email: "tom@acme.vc" }, [["in", "Would you co-invest?", 2]], "gmail");
    vi.stubEnv("IMPRINT_TYPESAFE", "mock");
    await judge(store, p, ask);
    await judge(store, p, ask);
    expect(ask).toHaveBeenCalledTimes(1);
    vi.stubEnv("IMPRINT_TYPESAFE", "local");
    vi.stubEnv("LLM_URL", "http://llm.test");
    await judge(store, p, ask);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(p.judgment?.mode).toBe("local");
    vi.unstubAllEnvs();
  });

  it("the plain inbox sends nothing to TypeSafe", async () => {
    store.owner.plain = true;
    const ask = vi.fn(mockAsk);
    const p = chat("Tom Weber", { email: "tom@acme.vc" }, [["in", "Would you co-invest?", 2]], "gmail");
    expect(await judge(store, p, ask)).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});

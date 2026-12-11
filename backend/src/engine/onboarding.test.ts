import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({ complete: vi.fn(async () => null), drafter: () => "off" }));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));
vi.mock("@/db/persist", () => ({ saveStoreNow: () => {}, saveStore: () => {}, kvGet: () => null, kvSet: () => {} }));

const { db, emptyStore, goLive, replaceStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { followupInstruction } = await import("./executor");
const { jobsView } = await import("./jobs");
const { INTRO_INSTRUCTION, PASS_INSTRUCTION, REPLY_INSTRUCTION } = await import("./instructions");
const { POST } = await import("@/routes/onboarding/profile/route");
type Judgment = import("./judgments").Judgment;

const profile = (body: unknown) => POST(new Request("http://localhost/api/onboarding/profile", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => replaceStore(emptyStore()));

describe("first run", () => {
  it("keeps name, role and the plain choice when the first account connects", async () => {
    await profile({ name: "Maya Chen", role: "investor", plain: true });
    const live = goLive();
    expect(live.chatRoutes).toEqual({});
    expect(live.onboarded).toBe(false);
    expect(live.owner).toMatchObject({ name: "Maya Chen", role: "investor", plain: true });
    expect(goLive()).toBe(live);
  });

  it("keeps the company and what it does, trimmed and capped; empty means just me", async () => {
    await profile({ name: "Maya Chen", role: "founder", company: "  Northwind ", about: `We sell inbox software to funds. ${"x".repeat(2000)}` });
    const live = goLive();
    expect(live.owner.company).toBe("Northwind");
    expect(live.owner.profileMd.startsWith("We sell inbox software to funds.")).toBe(true);
    expect(live.owner.profileMd.length).toBe(1500);
    await profile({ company: "", about: "" });
    expect(db().owner).toMatchObject({ company: "", profileMd: "" });
  });

  it("ignores roles it doesn't know", async () => {
    await profile({ role: "admin" });
    expect(db().owner.role).toBeUndefined();
  });

  it("opens the inbox only after something is connected", async () => {
    expect((await profile({ done: true })).status).toBe(400);
    expect(db().onboarded).toBe(false);
    goLive();
    expect((await profile({ done: true })).status).toBe(200);
    expect(db().onboarded).toBe(true);
  });

  it("an existing install stays onboarded when it goes live", () => {
    const s = emptyStore();
    s.onboarded = true;
    replaceStore(s);
    expect(goLive().onboarded).toBe(true);
  });
});

describe("pass and intro drafts", () => {
  const person = (kind: string) => {
    const store = goLive();
    ingest(store, { channel: "gmail", direction: "inbound", externalId: `m-${kind}`, occurredAt: Date.now(), text: "Hi, quick question", from: { name: `P ${kind}`, email: `${kind}@x.com` } });
    const p = store.people.find((x) => x.displayName === `P ${kind}`)!;
    p.judgment = { kind } as Judgment;
    const loop = store.loops.find((l) => l.personId === p.id) ?? { id: "l", personId: p.id };
    return { store, loop: loop as import("./types").Loop };
  };

  it("picks the instruction from the sorted kind", () => {
    let t = person("pitch");
    expect(followupInstruction(t.store, t.loop)).toBe(PASS_INSTRUCTION);
    t = person("intro_request");
    expect(followupInstruction(t.store, t.loop)).toBe(INTRO_INSTRUCTION);
    t = person("customer");
    expect(followupInstruction(t.store, t.loop)).toBe(REPLY_INSTRUCTION);
  });

  it("shows Passes to investors and Intros to everyone", () => {
    const store = goLive();
    store.owner.role = "founder";
    let keys = jobsView(store).map((j) => j.key);
    expect(keys).toContain("intros");
    expect(keys).not.toContain("passes");
    store.owner.role = "investor";
    keys = jobsView(store).map((j) => j.key);
    expect(keys).toContain("passes");
  });
});

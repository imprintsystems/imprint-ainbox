import { beforeEach, describe, expect, it, vi } from "vitest";
import { FirewallError, Gate2Error, assertGate2, executeOnce } from "@/db/guards";
import { db, emptyStore, now, replaceStore } from "@/db/store";
import { attio } from "@/integrations/crm";
import { runBacktest } from "./backtest";
import { approve, archive, artifactsOf, clarify, handOff, sendOwn, settle, takeBack } from "./executor";
import { SIMULATIONS } from "./fixtures";
import { acceptGraduation } from "./shadow";
import { ingest } from "./stitcher";
import type { MessagePayload, Store } from "./types";

process.env.DRY_RUN = "true";

let store: Store;
beforeEach(async () => {
  replaceStore(emptyStore());
  store = await runBacktest();
});

const sim = (key: string) => SIMULATIONS.find((s) => s.key === key)!.signals!(now(store)).map((s) => ingest(store, s));
const ready = () => store.loops.filter((l) => l.state === "ready" || l.state === "needs_clarify");
// One conversation per app: Jonas writes on LinkedIn and WhatsApp, two linked people (app picks one).
const loopOf = (name: string, app?: string) => {
  const open = (p: { id: string }) => store.loops.find((l) => l.personId === p.id && ["ready", "needs_clarify"].includes(l.state));
  const p = store.people.find((x) => x.displayName === name && (!app || x.app === app) && open(x)) ?? store.people.find((x) => x.displayName === name && (!app || x.app === app))!;
  return { person: p, loop: open(p)! };
};

describe("guards", () => {
  it("backtest drops exactly 3 cards into Ready", () => {
    expect(ready()).toHaveLength(3);
    expect(db()).toBe(store);
  });

  it("personal contacts throw FirewallError on CRM write", async () => {
    sim("hanna");
    const hanna = store.people.find((p) => p.displayName === "Hanna")!;
    await expect(
      attio.apply(store, hanna, { crm: "attio", recordId: "x", recordName: "Hanna", changes: [{ field: "Stage", from: null, to: "Lead" }] }),
    ).rejects.toBeInstanceOf(FirewallError);
    expect(artifactsOf(store, loopOf("Hanna").loop).some((a) => a.kind === "crm_update")).toBe(false);
  });

  it("Gate 2 blocks outward sends without approval, even for a graduated pattern", () => {
    const { loop } = loopOf("Maya Chen");
    const email = artifactsOf(store, loop).find((a) => a.kind === "reply_email")!;
    expect(() => assertGate2(store, email, null)).toThrow(Gate2Error);
    const pattern = { ...store.shadowPatterns[0], graduatedZeroTouch: true };
    expect(() => assertGate2(store, { ...email, shadowPatternKey: pattern.patternKey }, { kind: "zero_touch", pattern })).toThrow(Gate2Error);
  });

  it("duplicate and repeat signals merge into one card per person", () => {
    const before = store.loops.length;
    sim("maya_followup");
    sim("maya_followup");
    expect(store.loops.length).toBe(before);
    const { loop } = loopOf("Maya Chen");
    const email = artifactsOf(store, loop).find((a) => a.kind === "reply_email")!;
    expect((email.payload as MessagePayload).body).toContain("onboarding sessions");
  });

  it("executes an artifact once", async () => {
    const { loop } = loopOf("Maya Chen");
    const a = artifactsOf(store, loop)[0];
    let runs = 0;
    await executeOnce(store, a, () => runs++);
    await executeOnce(store, a, () => runs++);
    expect(runs).toBe(1);
  });

  it("your own message goes out once, dry run, and lands in the person's history", async () => {
    const { person } = loopOf("Jonas Weber", "whatsapp");
    const before = store.outbox.length;
    await sendOwn(store, person, "whatsapp", "Call you in 10?");
    expect(store.outbox.length).toBe(before + 1);
    expect(store.outbox[0].dryRun).toBe(true);
    expect(store.signals.some((s) => s.personId === person.id && s.direction === "outbound" && s.rawText === "Call you in 10?")).toBe(true);
  });

  it("noise produces zero cards", () => {
    const before = ready().length;
    const outcomes = sim("noise").map((o) => o.outcome);
    expect(outcomes).toEqual(["dropped", "never"]);
    expect(ready().length).toBe(before);
  });
});

describe("learning", () => {
  it("an edit on draft 1 becomes a cited lens on draft 2", async () => {
    const maya = loopOf("Maya Chen");
    const email = artifactsOf(store, maya.loop).find((a) => a.kind === "reply_email")!;
    const body = (email.payload as MessagePayload).body.replace(" We can do a 10% discount if you sign before the 20th.", "");
    const { learned } = await approve(store, maya.loop, maya.person, { [email.id]: { ...(email.payload as MessagePayload), body } });
    expect(learned).toMatch(/discount/);
    const jonas = loopOf("Jonas Weber", "whatsapp");
    const wa = artifactsOf(store, jonas.loop).find((a) => a.kind === "reply_whatsapp")!;
    expect((wa.payload as MessagePayload).body).not.toMatch(/10% off/);
    expect(wa.learnedCitation).toBe("No unprompted discounts · per Northwind edit");
  });

  it("a clarify answer resumes the card and becomes a lens", () => {
    sim("tom_call");
    const tom = loopOf("Tom Becker");
    expect(tom.loop.state).toBe("needs_clarify");
    const { learned } = clarify(store, tom.loop, tom.person, "Counter at 10%");
    expect(tom.loop.state).toBe("ready");
    expect(learned).toMatch(/10%/);
  });
});

describe("shadow mode", () => {
  it("5 matches offer graduation; graduated CRM logs run silently and undo", async () => {
    const maya = loopOf("Maya Chen");
    await approve(store, maya.loop, maya.person, {});
    const pattern = store.shadowPatterns.find((p) => p.patternKey === "crm_log_after_granola")!;
    expect(pattern.consecutiveMatches).toBe(5);
    expect(pattern.offerPending).toBe(true);
    sim("lea_call");
    const lea = loopOf("Lea Fischer");
    expect(lea.loop.graduationOffer?.text).toMatch(/last 5/);
    await acceptGraduation(store, "crm_log_after_granola", "work");
    await settle();
    expect(lea.loop.state).toBe("handled_silent");
    expect(store.crm.att_oakline.fields.Stage).toBe("Qualified");
    const { undoReceipt } = await import("./executor");
    undoReceipt(store, store.receipts[0].id);
    expect(store.crm.att_oakline.fields.Stage).toBe("Discovery");
  });
});

describe("inbox", () => {
  it("archive closes the card; on WhatsApp a new message keeps it archived (as in WhatsApp), an email brings it back", () => {
    const { person } = loopOf("Jonas Weber", "whatsapp");
    archive(store, person);
    expect(person.archivedAt).toBeDefined();
    expect(ready().some((l) => l.personId === person.id)).toBe(false);
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "wa-jonas-back", occurredAt: now(store), text: "Any update?", from: { name: "Jonas Weber", phone: "+4917612345678" } });
    expect(person.archivedAt).toBeDefined();
    ingest(store, { channel: "gmail", direction: "inbound", externalId: "gm-lea-1", occurredAt: now(store), subject: "Hi", text: "Quick question?", from: { name: "Lea Mail", email: "lea@mail.example" } });
    const lea = store.people.find((p) => p.displayName === "Lea Mail")!;
    archive(store, lea);
    ingest(store, { channel: "gmail", direction: "inbound", externalId: "gm-lea-2", occurredAt: now(store), subject: "Re: Hi", text: "Any news?", from: { name: "Lea Mail", email: "lea@mail.example" } });
    expect(lea.archivedAt).toBeUndefined();
    expect(store.debug.some((d) => /Lea Mail: unarchived by a new gmail message \(gm-lea-2\)/.test(d.text))).toBe(true);
  });

  it("a hand-off drafts a reply that still needs your send, and can be taken back", async () => {
    vi.useFakeTimers();
    const hanna = store.people.find((p) => p.displayName === "Hanna") ?? (sim("hanna"), store.people.find((p) => p.displayName === "Hanna")!);
    for (const l of store.loops) if (l.personId === hanna.id && ["ready", "needs_clarify"].includes(l.state)) l.state = "dismissed";
    const outbox = store.outbox.length;
    await handOff(store, hanna, "tell her Sunday works");
    const loop = store.loops.find((l) => l.personId === hanna.id && l.state === "prepping")!;
    expect(loop.handoff?.instruction).toBe("tell her Sunday works");
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    expect(loop.state).toBe("ready");
    const draft = artifactsOf(store, loop).find((a) => a.kind.startsWith("reply_"))!;
    expect((draft.payload as MessagePayload).body).toContain("Sunday works");
    expect(store.outbox.length).toBe(outbox);
    expect(artifactsOf(store, loop).some((a) => a.kind === "crm_update")).toBe(false);
    takeBack(store, hanna);
    expect(loop.state).toBe("dismissed");
  });
});

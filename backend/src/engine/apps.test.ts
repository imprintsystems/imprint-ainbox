import { beforeEach, describe, expect, it } from "vitest";
import { emptyStore, replaceStore } from "@/db/store";
import { splitAcrossApps } from "./apps";
import { sendOwn } from "./executor";
import { linkedPeople } from "./links";
import { ingest } from "./stitcher";
import type { Person, Store } from "./types";
import { cardFor } from "./view";

// One conversation per app: the same someone on Gmail and Slack (or WhatsApp and LinkedIn) is two
// conversations, linked, each answered on its own app.
const H = 3_600_000;
let store: Store;
beforeEach(() => {
  store = emptyStore();
  store.onboarded = true;
  replaceStore(store);
  process.env.DRY_RUN = "true";
});

const priyaMail = () => ingest(store, { channel: "gmail", account: "sam@demo.example", direction: "inbound", externalId: "g1", occurredAt: Date.now() - 2 * H, text: "Can you send the pilot proposal?", subject: "Pilot", from: { name: "Priya Shah", email: "priya@northwind.example" } });
const priyaSlack = () => ingest(store, { channel: "slack", direction: "inbound", externalId: "s1", occurredAt: Date.now() - H, text: "Could we move Thursday's call to 3pm?", from: { name: "Priya Shah", email: "priya@northwind.example", slack: "UPRIYA" } });
const priyas = () => store.people.filter((p) => p.displayName === "Priya Shah");

describe("one conversation per app", () => {
  it("keeps Gmail and Slack apart, linked both ways, each chat saying where the other is", () => {
    priyaMail();
    priyaSlack();
    expect(priyas().map((p) => p.app).sort()).toEqual(["gmail", "slack"]);
    const [mail, slack] = ["gmail", "slack"].map((a) => priyas().find((p) => p.app === a)!);
    expect(linkedPeople(store, mail).map((p) => p.id)).toEqual([slack.id]);
    expect(cardFor(store, slack.id)!.meta.linked).toEqual([{ id: mail.id, account: "sam@demo.example", app: "gmail", displayName: "Priya Shah" }]);
    expect(cardFor(store, mail.id)!.proof.map((s) => s.channel)).toEqual(["gmail"]);
    // More messages go to their own app's conversation.
    ingest(store, { channel: "slack", direction: "inbound", externalId: "s2", occurredAt: Date.now(), text: "Or Friday?", from: { name: "Priya Shah", slack: "UPRIYA" } });
    expect(cardFor(store, slack.id)!.proof).toHaveLength(2);
  });

  it("a new conversation on another app is on the same side (work), not on a name alone", () => {
    priyaMail();
    expect(priyas()[0].scope).toBe("work");
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "w1", occurredAt: Date.now(), text: "Hi!", from: { name: "Priya Shah", phone: "+41790000001" } });
    const wa = priyas().find((p) => p.app === "whatsapp")!;
    expect(wa.scope).toBe("personal"); // a phone number only: nothing links it to the work Priya
    expect(linkedPeople(store, wa)).toEqual([]);
    priyaSlack();
    expect(priyas().find((p) => p.app === "slack")!.scope).toBe("work");
  });

  it("links a LinkedIn contact by full name, to show only", () => {
    priyaMail();
    ingest(store, { channel: "linkedin", direction: "inbound", externalId: "l1", occurredAt: Date.now(), text: "Great to connect", from: { name: "Priya Shah", linkedin: "priya-shah" } });
    const [mail, li] = ["gmail", "linkedin"].map((a) => priyas().find((p) => p.app === a)!);
    expect(cardFor(store, mail.id)!.meta.linked.map((l) => l.app)).toEqual(["linkedin"]);
    expect(linkedPeople(store, mail)).toEqual([]); // nothing shared on a name
    expect(li.app).toBe("linkedin");
  });

  it("answers each conversation on its own app only", async () => {
    priyaMail();
    priyaSlack();
    const slack = priyas().find((p) => p.app === "slack")!;
    await expect(sendOwn(store, slack, "gmail", "Sure")).rejects.toThrow(/is on Slack/);
  });

  it("people only met in Calendar so far are claimed by the first app that writes", () => {
    ingest(store, { channel: "gcal", direction: "inbound", externalId: "c1", occurredAt: Date.now() - 5 * H, text: "Pilot call", from: { name: "Priya Shah", email: "priya@northwind.example" } });
    expect(priyas()[0].app).toBeUndefined();
    priyaMail();
    expect(priyas()).toHaveLength(1);
    expect(priyas()[0].app).toBe("gmail");
  });
});

describe("splitting conversations that mixed apps (once, at start)", () => {
  /** How an inbox from before looked: one Priya with her Gmail thread and Slack DM in one conversation. */
  function mixed(): Person {
    priyaMail();
    const p = priyas()[0];
    delete p.app;
    p.identifiers.slack = ["UPRIYA"];
    p.labels = ["lbl_pilot"];
    p.importance = "important";
    p.memory = { facts: ["Runs ops at Northwind"], at: 1 };
    store.signals.push({ id: "sig-s1", personId: p.id, channel: "slack", direction: "inbound", externalId: "slack-s1", occurredAt: Date.now() - H, rawText: "Could we move Thursday's call to 3pm?", loopId: "loop-s" });
    store.loops.push({ id: "loop-s", personId: p.id, state: "ready", triggerType: "inbound_push", summary: "Move the call", priorityScore: 1, createdAt: 0, updatedAt: 0 });
    store.followups = [{ id: "f1", personId: p.id, kind: "waiting", title: "Call time", quote: "3pm?", signalId: "sig-s1", saidAt: 0, dueAt: 0 }];
    delete store.appsV;
    return p;
  }

  it("gives each app its own conversation, with its messages, card and promises, and the rest shared", () => {
    const p = mixed();
    expect(splitAcrossApps(store)).toBe(1);
    const slack = priyas().find((x) => x.app === "slack")!;
    expect(p.app).toBe("gmail");
    expect(p.account).toBe("sam@demo.example");
    expect(slack.account).toBeUndefined();
    expect(store.signals.filter((s) => s.personId === slack.id).map((s) => s.id)).toEqual(["sig-s1"]);
    expect(store.signals.filter((s) => s.personId === p.id).every((s) => s.channel === "gmail")).toBe(true);
    expect(store.loops.find((l) => l.id === "loop-s")!.personId).toBe(slack.id);
    expect(store.followups![0].personId).toBe(slack.id);
    expect(slack).toMatchObject({ scope: p.scope, labels: ["lbl_pilot"], importance: "important", memory: { facts: ["Runs ops at Northwind"] } });
    expect(slack.identifiers.slack).toEqual(["UPRIYA"]);
    expect(p.identifiers.slack).toEqual([]);
    expect(linkedPeople(store, p).map((x) => x.id)).toEqual([slack.id]);
  });

  it("runs once, and leaves one-app people as they are (marking their app)", () => {
    priyaSlack();
    const solo = priyas()[0];
    delete solo.app;
    expect(splitAcrossApps(store)).toBe(0);
    expect(solo.app).toBe("slack");
    mixed();
    store.appsV = 1;
    expect(splitAcrossApps(store)).toBe(0);
  });
});

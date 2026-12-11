import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({ complete: vi.fn(async () => null), drafter: () => "off" }));
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const { emptyStore, replaceStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { createLabel, setLabel } = await import("./labels");
const { cleanFilter, deleteFilter, filterChats, saveFilter, updateFilter } = await import("./filters");
const { snapshot } = await import("./view");
const { buildApp } = await import("@/server");
type Store = import("./types").Store;

const H = 3_600_000;
let store: Store;
let n = 0;

function chat(name: string, from: { phone?: string; email?: string }, lines: ["in" | "out", string, number][], channel: "whatsapp" | "gmail" | "linkedin" = "whatsapp") {
  for (const [dir, text, hoursAgo] of lines)
    ingest(store, { channel, direction: dir === "in" ? "inbound" : "outbound", externalId: `m${n++}`, occurredAt: Date.now() - hoursAgo * H, text, from: { name, ...from } });
  return store.people.find((p) => p.displayName === name)!;
}
const names = (f: Parameters<typeof filterChats>[1]) => filterChats(snapshot(store).chats, f).map((c) => c.person.displayName);

beforeEach(() => {
  store = emptyStore();
  store.onboarded = true;
  store.owner = { name: "Dana", email: "dana@example.com", company: "", profileMd: "" };
  replaceStore(store);
  chat("Mia Keller", { phone: "+41790000001" }, [["in", "Can you send me the deck?", 1]]);
  chat("Leo Brandt", { email: "leo@fund.vc" }, [["out", "Here are the numbers.", 3], ["in", "Thanks, all clear now.", 2]], "gmail");
  chat("Sara Lind", { phone: "+41790000002" }, [["in", "Lunch tomorrow?", 4], ["out", "Yes!", 3.5]]);
  store.people.find((p) => p.displayName === "Sara Lind")!.readAt = Date.now();
});

describe("filters", () => {
  it("filters by unread, needs reply, channel, label and words, newest first", () => {
    expect(names({})).toEqual(["Mia Keller", "Leo Brandt", "Sara Lind"]);
    expect(names({ unread: true })).toEqual(["Mia Keller", "Leo Brandt"]);
    expect(names({ needsReply: true })).toEqual(["Mia Keller"]);
    expect(names({ channels: ["gmail"] })).toEqual(["Leo Brandt"]);
    expect(names({ channels: ["gmail", "whatsapp"], unread: true })).toEqual(["Mia Keller", "Leo Brandt"]);
    expect(names({ q: "numbers leo" })).toEqual(["Leo Brandt"]);
    const vip = createLabel(store, "VIP");
    setLabel(store, store.people.find((p) => p.displayName === "Sara Lind")!, vip.id, true);
    expect(names({ labels: [vip.id] })).toEqual(["Sara Lind"]);
    expect(names({ labels: [vip.id, "needs_reply"] })).toEqual([]);
  });

  it("leaves archived chats out unless asked", () => {
    store.people.find((p) => p.displayName === "Mia Keller")!.archivedAt = Date.now();
    expect(names({})).toEqual(["Leo Brandt", "Sara Lind"]);
    expect(filterChats(snapshot(store).chats, {}, { archived: true }).map((c) => c.person.displayName)).toEqual(["Mia Keller"]);
  });

  it("keeps only known fields when cleaning a filter", () => {
    expect(cleanFilter(store, { labels: "needs_reply,nope", channels: ["gmail", "fax"], unread: "1", needsReply: false, q: "  hi ", extra: 1 })).toEqual({ labels: ["needs_reply"], channels: ["gmail"], unread: true, q: "hi" });
  });
});

describe("saved filters", () => {
  it("saves, renames, changes and deletes; an empty filter or a taken name is refused", () => {
    const f = saveFilter(store, "To answer", { needsReply: true });
    expect(snapshot(store).savedFilters).toEqual([f]);
    expect(() => saveFilter(store, "Other", {})).toThrow(/at least one/);
    expect(() => saveFilter(store, "to answer", { unread: true })).toThrow(/already/);
    updateFilter(store, f.id, { name: "Answer these", filter: { channels: ["whatsapp"], unread: true } });
    expect(store.savedFilters![0]).toMatchObject({ name: "Answer these", filter: { channels: ["whatsapp"], unread: true } });
    deleteFilter(store, f.id);
    expect(store.savedFilters).toEqual([]);
  });
});

describe("the routes", () => {
  const app = buildApp({ auth: null, devNoAuth: true });
  const h = { "x-inbox-secret": "s" };

  it("labels a chat, saves a filter and lists chats through it", async () => {
    const mia = store.people.find((p) => p.displayName === "Mia Keller")!;
    const created = await app.inject({ method: "POST", url: "/api/labels/create", headers: h, payload: { name: "Fund" } });
    expect(created.statusCode).toBe(200);
    const label = created.json().label;
    expect(created.json().state.labels.some((l: { id: string }) => l.id === label.id)).toBe(true);
    const tagged = await app.inject({ method: "POST", url: `/api/people/${mia.id}/label`, headers: h, payload: { label: label.id, on: true } });
    expect(tagged.json().state.chats.find((c: { person: { id: string } }) => c.person.id === mia.id).meta.labels).toContain(label.id);
    const saved = await app.inject({ method: "POST", url: "/api/filters/save", headers: h, payload: { name: "Fund", filter: { labels: [label.id] } } });
    expect(saved.statusCode).toBe(200);
    const list = await app.inject({ method: "GET", url: `/api/chats?saved=${saved.json().savedFilter.id}`, headers: h });
    expect(list.json().chats.map((c: { name: string }) => c.name)).toEqual(["Mia Keller"]);
    const byQuery = await app.inject({ method: "GET", url: "/api/chats?channels=gmail&unread=1", headers: h });
    expect(byQuery.json().chats.map((c: { name: string }) => c.name)).toEqual(["Leo Brandt"]);
    const removed = await app.inject({ method: "POST", url: `/api/people/${mia.id}/label`, headers: h, payload: { label: label.id, on: false } });
    expect(removed.json().state.chats.find((c: { person: { id: string } }) => c.person.id === mia.id).meta.labels).not.toContain(label.id);
    const bad = await app.inject({ method: "POST", url: "/api/labels/rename", headers: h, payload: { id: "work", name: "Job" } });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });
});

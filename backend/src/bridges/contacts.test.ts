import { beforeEach, describe, expect, it, vi } from "vitest";

const S = "alice.inbox.internal";
const calls: string[] = [];
vi.mock("./login", () => ({
  prov: vi.fn(async (_s: unknown, network: string, method: string, path: string, body?: { query?: string }) => {
    calls.push(`${network} ${method} ${path.split("?")[0]}`);
    if (path.endsWith("/contacts")) return { contacts: [
      { id: "41791111111", name: "Claire Martin", identifiers: ["tel:+41791111111"], mxid: `@whatsapp_41791111111:${S}` },
      { id: "41792222222", name: "Paul Durand", identifiers: ["tel:+41792222222"], mxid: `@whatsapp_41792222222:${S}` },
    ] };
    if (path.endsWith("/search_users")) return { results: body?.query?.toLowerCase().startsWith("so") ? [{ id: "ACoAAX", name: "Sofia Keller (LinkedIn)", mxid: `@linkedin_a_co_a_a_x:${S}` }] : [] };
    if (path.includes("/create_dm/")) return path.includes("41792222222") ? { id: "41792222222", name: "Paul Durand", mxid: `@whatsapp_41792222222:${S}`, dm_room_mxid: "!paul" } : { id: "41791111111", name: "Claire Martin", dm_room_mxid: "!claire-lid" };
    throw new Error(`unexpected ${path}`);
  }),
}));
vi.mock("@/matrix/client", () => ({
  mx: vi.fn(async (_s: unknown, method: string, path: string) => void calls.push(`matrix ${method} ${path}`)),
  knownPeople: () => new Map([
    [`@whatsapp_lid-77:${S}`, { name: "Erik Lund", groups: ["Founders Zurich", "Climbing crew", "Ski trip"] }],
    [`@whatsapp_41791111111:${S}`, { name: "Claire Martin", groups: [] }],
  ]),
}));

const { setInboxConfig } = await import("@/config");
const { liveStore, replaceStore } = await import("@/db/store");
const { ingest } = await import("@/engine/stitcher");
const { assertBridgeRequest } = await import("@/db/guards");
const { keysOf, searchContacts, startChat } = await import("./contacts");
setInboxConfig({ inboxId: "alice", matrixUrl: "", ownerUserId: `@owner:${S}`, accessToken: "t", serverName: S, backendSecret: "s", bridges: { whatsapp: { url: "", secret: "" }, linkedin: { url: "", secret: "" } }, locksDir: null });

let store: ReturnType<typeof liveStore>;
beforeEach(() => {
  store = liveStore();
  store.chatRoutes = {};
  replaceStore(store);
  calls.length = 0;
});

describe("contacts", () => {
  it("knows a contact by phone, hidden-number id or LinkedIn id", () => {
    expect(keysOf("whatsapp", { id: "41791111111", identifiers: ["tel:+41791111111"], mxid: `@whatsapp_41791111111:${S}` })).toEqual(["+41791111111"]);
    expect(keysOf("whatsapp", { id: "lid-9", mxid: `@whatsapp_lid-9:${S}` })).toEqual(["whatsapp-lid-9"]);
    expect(keysOf("linkedin", { id: "ACoAAX", mxid: `@linkedin_a_co_a_a_x:${S}` })).toEqual(["acoaax"]);
  });

  it("search covers WhatsApp contacts and LinkedIn people, and points to an existing chat", async () => {
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "c1", occurredAt: Date.now(), text: "Salut", from: { name: "Claire Martin", whatsapp: "whatsapp-lid-5" } });
    const claire = await searchContacts(store, "claire");
    expect(claire).toEqual([{ network: "whatsapp", id: "41791111111", name: "Claire Martin", detail: "+41791111111", personId: store.people[0].id }]);
    expect(await searchContacts(store, "+4179222")).toMatchObject([{ name: "Paul Durand", personId: undefined }]);
    expect(await searchContacts(store, "sofia")).toMatchObject([{ network: "linkedin", name: "Sofia Keller", detail: "LinkedIn search" }]);
    // someone known only from groups, and no duplicate for a contact who is also a group member
    expect(await searchContacts(store, "erik")).toEqual([{ network: "whatsapp", id: "lid-77", name: "Erik Lund", detail: "in Founders Zurich, Climbing crew…", personId: undefined }]);
    expect((await searchContacts(store, "claire")).filter((h) => h.name === "Claire Martin")).toHaveLength(1);
    // a number nobody has yet; a number of a known contact points to them instead
    expect(await searchContacts(store, "+41 79 333 44 55")).toEqual([{ network: "whatsapp", id: "41793334455", name: "+41793334455", detail: "New chat with this number", personId: undefined }]);
    expect((await searchContacts(store, "+41791111111")).map((h) => h.name)).toEqual(["Claire Martin"]);
    expect(await searchContacts(store, "x")).toEqual([]);
  });

  it("starting a chat opens the room, joins it and makes a person with a reply route; nothing is sent", async () => {
    const paul = await startChat(store, "whatsapp", "41792222222", "Paul Durand");
    expect(paul).toMatchObject({ displayName: "Paul Durand", scope: "personal", identifiers: { phones: ["+41792222222"] } });
    expect(store.chatRoutes?.["+41792222222"]).toBe("matrix:!paul");
    expect(calls).toEqual(["whatsapp POST /_matrix/provision/v3/create_dm/41792222222", "matrix POST /_matrix/client/v3/rooms/!paul/join"]);
    expect(store.outbox).toEqual([]);
  });

  it("when the bridge hands back an existing hidden-number chat, it is the same person", async () => {
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "c2", occurredAt: Date.now(), text: "Coucou", from: { name: "Claire M", whatsapp: "whatsapp-lid-5" } });
    store.chatRoutes!["whatsapp-lid-5"] = "matrix:!claire-lid";
    const p = await startChat(store, "whatsapp", "41791111111", "Claire Martin");
    expect(p.id).toBe(store.people[0].id);
    expect(store.people).toHaveLength(1);
    expect(p.identifiers.phones).toContain("+41791111111");
  });

  it("the guard allows search and opening a chat, not other bridge writes", () => {
    expect(() => assertBridgeRequest(store, "POST", "/_matrix/provision/v3/search_users")).not.toThrow();
    expect(() => assertBridgeRequest(store, "POST", "/_matrix/provision/v3/create_dm/123")).not.toThrow();
    expect(() => assertBridgeRequest(store, "POST", "/_matrix/provision/v3/create_group")).toThrow();
  });
});

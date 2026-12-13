// WhatsApp people known only by their number: the name they set for themselves ("~Alias"), from the
// bridge's contact store (boot's contact-names.json), on a DM's person and on a group's authors.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/pipeline", () => ({ openOrClose: vi.fn(), finishPull: vi.fn(async () => undefined) }));
vi.mock("@/bridges/login", () => ({ ownRemoteIds: async () => ({}) }));
vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));

const { setInboxConfig } = await import("@/config");
const { liveStore, replaceStore } = await import("@/db/store");
const { applySync } = await import("./client");
const { setSavedNames } = await import("@/bridges/names");

const S = "ainbox.local";
const OWNER = `@owner:${S}`;
setInboxConfig({ inboxId: "ainbox", matrixUrl: "http://m", ownerUserId: OWNER, accessToken: "t", serverName: S, backendSecret: null, bridges: { whatsapp: { url: "", secret: "" }, linkedin: { url: "", secret: "" } }, locksDir: null });

const member = (user: string, name: string) => ({ type: "m.room.member", sender: user, state_key: user, event_id: `$m${user}`, origin_server_ts: Date.now(), content: { membership: "join", displayname: name } });
const msg = (id: string, sender: string, body: string) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - 1000, content: { msgtype: "m.text", body } });
const bridge = { type: "m.bridge", sender: `@whatsappbot:${S}`, state_key: "x", event_id: "$b", origin_server_ts: 0, content: { protocol: { id: "whatsapp" }, "com.beeper.room_type": "group" } };
const NUMBER = `@whatsapp_41791234567:${S}`;
const HIDDEN = `@whatsapp_lid-555:${S}`;
const io = { join: async () => undefined, messages: async () => [] };

let store: ReturnType<typeof liveStore>;
let state: { since: null; rooms: Record<string, import("./rooms").RoomCache> };
beforeEach(() => {
  store = liveStore();
  replaceStore(store);
  state = { since: null, rooms: {} };
});

const dm = { next_batch: "a", rooms: { join: { "!dm": { state: { events: [member(OWNER, "Owner"), member(NUMBER, "+41 79 123 45 67")] }, timeline: { events: [msg("$1", NUMBER, "Hoi")] } } } } };
const group = {
  next_batch: "g",
  rooms: { join: { "!grp": { state: { events: [bridge, { type: "m.room.name", sender: OWNER, state_key: "", event_id: "$n", origin_server_ts: 0, content: { name: "Climbing" } }, member(OWNER, "Owner"), member(HIDDEN, "+41 79 000 00 05"), member(NUMBER, "Dennis")] }, timeline: { events: [msg("$g1", HIDDEN, "Saturday?"), msg("$g2", NUMBER, "Yes")] } } } },
};

describe("aliases", () => {
  it("a DM contact who is only a number gets the name they set for themselves", async () => {
    setSavedNames({}, { "+41791234567": "Denny" });
    // Names follow on the next step after a chat's first messages (as saved names do).
    await applySync(store, state as never, dm as never, {}, io);
    await applySync(store, state as never, dm as never, {}, io);
    expect(store.people.find((p) => p.identifiers.phones.includes("+41791234567"))!.alias).toBe("Denny");
  });

  it("a contact the owner saved has their saved name and no alias", async () => {
    setSavedNames({ "+41791234567": "Dennis Schmid" }, { "+41791234567": "Denny" });
    await applySync(store, state as never, dm as never, {}, io);
    const p = store.people.find((x) => x.identifiers.phones.includes("+41791234567"))!;
    expect(p.displayName).toBe("Dennis Schmid");
    expect(p.alias).toBeUndefined();
  });

  it("a group author who is only a number gets their alias; one with a name doesn't need it", async () => {
    setSavedNames({}, { "whatsapp-lid-555": "Hidden Pusher", "+41791234567": "Denny" });
    await applySync(store, state as never, group as never, {}, io);
    await applySync(store, state as never, group as never, {}, io);
    expect(store.aliases).toEqual({ [HIDDEN]: "Hidden Pusher" });
  });
});

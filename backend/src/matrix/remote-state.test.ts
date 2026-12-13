// Read, archive and mute between Imprint and WhatsApp/LinkedIn, through the owner's Matrix account:
// coming in from a /sync step (what the bridge set as the owner), and going out (the Matrix calls).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/pipeline", () => ({ openOrClose: vi.fn(), finishPull: vi.fn(async () => undefined) }));
vi.mock("@/bridges/login", () => ({ ownRemoteIds: async () => ({}) }));

const calls: { method: string; path: string; body?: unknown }[] = [];
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", path: decodeURIComponent(new URL(url).pathname), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response("{}", { status: 200 });
  }),
);

const { setInboxConfig } = await import("@/config");
const { liveStore, replaceStore } = await import("@/db/store");
const { applySync, archiveInApp, readInApp, readRemoteOnce, unreadInApp } = await import("./client");
const { mutedRooms, personOfRoom, roomOf } = await import("./remote-state");
const { assertMatrixRequest, Gate2Error } = await import("@/db/guards");
const { notWatched } = await import("@/engine/watch");

const S = "ainbox.local";
const OWNER = `@owner:${S}`;
setInboxConfig({ inboxId: "ainbox", matrixUrl: "http://m", ownerUserId: OWNER, accessToken: "t", serverName: S, backendSecret: null, bridges: { whatsapp: { url: "", secret: "" }, linkedin: { url: "", secret: "" } }, locksDir: null });

const member = (user: string, name: string) => ({ type: "m.room.member", sender: user, state_key: user, event_id: `$m${user}`, origin_server_ts: Date.now(), content: { membership: "join", displayname: name } });
const msg = (id: string, sender: string, body: string, ago: number) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - ago, content: { msgtype: "m.text", body } });
const io = { join: async () => undefined, messages: async () => [] };
const DENNIS = `@whatsapp_41791234567:${S}`;

let store: ReturnType<typeof liveStore>;
let state: { since: null; rooms: Record<string, import("./rooms").RoomCache> };

/** One sync step: Dennis's chat (two messages), plus whatever account data / receipts / push rules. */
async function step(extra: { account_data?: unknown[]; ephemeral?: unknown[]; rules?: unknown } = {}) {
  const resp = {
    next_batch: "b",
    ...(extra.rules ? { account_data: { events: [{ type: "m.push_rules", content: extra.rules }] } } : {}),
    rooms: {
      join: {
        "!dm": {
          state: { events: [member(OWNER, "Owner"), member(DENNIS, "Dennis Schmid")] },
          timeline: { events: [msg("$1", DENNIS, "Hoi, are you free tomorrow?", 120_000), msg("$2", DENNIS, "Or Friday?", 60_000)] },
          ...(extra.account_data ? { account_data: { events: extra.account_data } } : {}),
          ...(extra.ephemeral ? { ephemeral: { events: extra.ephemeral } } : {}),
        },
      },
    },
  };
  await applySync(store, state as never, resp as never, {}, io);
  return store.people.find((p) => p.displayName === "Dennis Schmid")!;
}
const tag = (...tags: string[]) => ({ type: "m.tag", content: { tags: Object.fromEntries(tags.map((t) => [t, {}])) } });
/** As the inbox shows it (engine/view.ts): the last message is theirs and came after the read mark. */
const unreadOf = () => {
  const p = store.people.find((x) => x.displayName === "Dennis Schmid")!;
  const last = store.signals.filter((s) => s.personId === p.id).sort((a, b) => a.occurredAt - b.occurredAt).at(-1)!;
  return last.direction === "inbound" && last.occurredAt > (p.readAt ?? 0);
};

beforeEach(() => {
  store = liveStore();
  replaceStore(store);
  state = { since: null, rooms: {} };
  calls.length = 0;
});

describe("which room is whose", () => {
  it("finds the person of a room and the room (and app) of a person", async () => {
    const dennis = await step();
    expect(personOfRoom(store, "!dm")?.id).toBe(dennis.id);
    expect(roomOf(store, dennis)).toEqual({ roomId: "!dm", app: "whatsapp" });
    expect(personOfRoom(store, "!unknown")).toBeUndefined();
  });
});

describe("from the app to Imprint", () => {
  it("archived in WhatsApp: archived here; unarchived there: back here", async () => {
    await step();
    let dennis = await step({ account_data: [tag("m.lowpriority")] });
    expect(dennis.archivedAt).toBeDefined();
    dennis = await step({ account_data: [tag()] });
    expect(dennis.archivedAt).toBeUndefined();
    expect(store.debug.some((d) => d.text === "Dennis Schmid: archived in the app")).toBe(true);
  });

  it("archived in WhatsApp before its messages were read (a first import): archived once they are", async () => {
    // The first import: the room and its archive tag arrive, its messages not yet.
    const early = { next_batch: "a", rooms: { join: { "!dm": { state: { events: [member(OWNER, "Owner"), member(DENNIS, "Dennis Schmid")] }, account_data: { events: [tag("m.lowpriority")] } } } } };
    await applySync(store, state as never, early as never, {}, io);
    expect(state.rooms["!dm"].remote?.archived).toBeUndefined();
    let dennis = await step();
    expect(dennis.archivedAt).toBeUndefined();
    // The tags are read again now that the room has someone.
    const f = vi.mocked(fetch);
    const before = f.getMockImplementation();
    f.mockImplementation(async (url) => new Response(String(url).includes("/tags") ? JSON.stringify({ tags: { "m.lowpriority": {} } }) : "{}", { status: 200 }));
    try {
      await readRemoteOnce(store, state as never);
    } finally {
      f.mockImplementation(before!);
    }
    dennis = store.people.find((p) => p.displayName === "Dennis Schmid")!;
    expect(dennis.archivedAt).toBeDefined();
  });

  it("a new message keeps a WhatsApp chat archived", async () => {
    await step({ account_data: [tag("m.lowpriority")] });
    const resp = { next_batch: "c", rooms: { join: { "!dm": { timeline: { events: [msg("$3", DENNIS, "Hello??", 1000)] } } } } };
    await applySync(store, state as never, resp as never, {}, io);
    expect(store.people.find((p) => p.displayName === "Dennis Schmid")!.archivedAt).toBeDefined();
  });

  it("the first look at a chat never unarchives what was archived in Imprint before", async () => {
    const dennis = await step();
    dennis.archivedAt = Date.now();
    state.rooms["!dm"].remote = undefined;
    await step({ account_data: [tag("m.favourite")] });
    expect(dennis.archivedAt).toBeDefined();
  });

  it("read on the phone: read here, up to the message read", async () => {
    await step();
    expect(unreadOf()).toBe(true);
    await step({ ephemeral: [{ type: "m.receipt", content: { $1: { "m.read": { [OWNER]: { ts: Date.now() } } } } }] });
    expect(unreadOf()).toBe(true); // "Or Friday?" came after
    await step({ ephemeral: [{ type: "m.receipt", content: { $2: { "m.read": { [OWNER]: { ts: Date.now() } } } } }] });
    expect(unreadOf()).toBe(false);
  });

  it("someone else's read receipt changes nothing", async () => {
    await step({ ephemeral: [{ type: "m.receipt", content: { $2: { "m.read": { [DENNIS]: { ts: Date.now() } } } } }] });
    expect(unreadOf()).toBe(true);
  });

  it("marked unread on the phone: unread here", async () => {
    await step({ ephemeral: [{ type: "m.receipt", content: { $2: { "m.read": { [OWNER]: { ts: Date.now() } } } } }] });
    expect(unreadOf()).toBe(false);
    await step({ account_data: [{ type: "m.marked_unread", content: { unread: true } }] });
    expect(unreadOf()).toBe(true);
  });

  it("muted in WhatsApp: not watched, unless the owner chose 'watched'", async () => {
    const rules = { global: { room: [{ rule_id: "!dm", enabled: true, actions: ["dont_notify"] }], override: [] } };
    let dennis = await step({ rules });
    expect(dennis.mutedRemote).toBe(true);
    expect(notWatched(dennis)).toBe(true);
    dennis.watch = "on";
    expect(notWatched(dennis)).toBe(false);
    dennis = await step({ rules: { global: { room: [] } } });
    expect(dennis.mutedRemote).toBe(false);
  });

  it("reads mutes from room rules and room overrides; a room rule that still notifies isn't a mute", () => {
    const m = mutedRooms({
      global: {
        room: [
          { rule_id: "!a", enabled: true, actions: [] },
          { rule_id: "!b", enabled: true, actions: ["notify"] },
          { rule_id: "!c", enabled: false, actions: [] },
        ],
        override: [{ rule_id: "x", enabled: true, actions: ["dont_notify"], conditions: [{ kind: "event_match", key: "room_id", pattern: "!d" }] }],
      },
    });
    expect([...m].sort()).toEqual(["!a", "!d"]);
  });
});

describe("from Imprint to the app", () => {
  it("read here: a read receipt on the chat's latest message (the bridge marks it read in WhatsApp)", async () => {
    const dennis = await step();
    await readInApp(store, dennis);
    expect(calls.map((c) => [c.method, c.path])).toEqual([["POST", `/_matrix/client/v3/rooms/!dm/receipt/m.read/$2`]]);
  });

  it("marked unread here: marked unread in the app; read again clears it", async () => {
    const dennis = await step();
    await unreadInApp(store, dennis);
    await readInApp(store, dennis);
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/account_data/m.marked_unread`, { unread: true }],
      ["POST", `/_matrix/client/v3/rooms/!dm/receipt/m.read/$2`, {}],
      ["PUT", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/account_data/m.marked_unread`, { unread: false }],
    ]);
  });

  it("archived here: the archive tag in WhatsApp, and its echo isn't news", async () => {
    const dennis = await step();
    await archiveInApp(store, dennis, true);
    await archiveInApp(store, dennis, false);
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ["PUT", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/tags/m.lowpriority`],
      ["DELETE", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/tags/m.lowpriority`],
    ]);
    dennis.archivedAt = Date.now();
    await step({ account_data: [tag()] }); // the echo of our DELETE, already known
    expect(dennis.archivedAt).toBeDefined();
  });

  it("LinkedIn chats aren't archived in LinkedIn (its bridge can't)", async () => {
    const li = `@linkedin_abc:${S}`;
    const resp = { next_batch: "l", rooms: { join: { "!li": { state: { events: [member(OWNER, "Owner"), member(li, "Lina Link")] }, timeline: { events: [msg("$9", li, "Hello there, quick question?", 1000)] } } } } };
    await applySync(store, state as never, resp as never, {}, io);
    const lina = store.people.find((p) => p.displayName === "Lina Link")!;
    expect(roomOf(store, lina)?.app).toBe("linkedin");
    await archiveInApp(store, lina, true);
    expect(calls).toEqual([]);
  });

  it("the guard lets through only the read mark, 'marked unread' and the archive tag", () => {
    const ok = (m: string, p: string) => () => assertMatrixRequest(store, m, p);
    expect(ok("POST", "/_matrix/client/v3/rooms/!dm/receipt/m.read/$2")).not.toThrow();
    expect(ok("PUT", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/account_data/m.marked_unread`)).not.toThrow();
    expect(ok("DELETE", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/tags/m.lowpriority`)).not.toThrow();
    expect(ok("PUT", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/tags/m.favourite`)).toThrow(Gate2Error);
    expect(ok("PUT", `/_matrix/client/v3/user/${OWNER}/rooms/!dm/account_data/m.direct`)).toThrow(Gate2Error);
    expect(ok("POST", "/_matrix/client/v3/rooms/!dm/receipt/m.read.private/$2")).toThrow(Gate2Error);
    expect(ok("POST", "/_matrix/client/v3/rooms/!dm/leave")).toThrow(Gate2Error);
  });
});

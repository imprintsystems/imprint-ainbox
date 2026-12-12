import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/pipeline", () => ({ openOrClose: vi.fn(), finishPull: vi.fn(async () => undefined) }));
vi.mock("@/bridges/login", () => ({ ownRemoteIds: async () => ({}) }));

const { setInboxConfig } = await import("@/config");
const { liveStore, replaceStore } = await import("@/db/store");
const { applySync } = await import("./client");

const S = "alice.inbox.internal";
const OWNER = `@owner:${S}`;
setInboxConfig({ inboxId: "alice", matrixUrl: "http://tuwunel:6167", ownerUserId: OWNER, accessToken: "t", serverName: S, backendSecret: "s", bridges: { whatsapp: { url: "", secret: "" }, linkedin: { url: "", secret: "" } }, locksDir: null });

const member = (user: string, name: string) => ({ type: "m.room.member", sender: user, state_key: user, event_id: `$m${user}`, origin_server_ts: Date.now(), content: { membership: "join", displayname: name } });
const msg = (id: string, sender: string, body: string) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - 1000, content: { msgtype: "m.text", body } });
const invite = (sender: string) => ({ invite_state: { events: [{ type: "m.room.member", sender, state_key: OWNER, event_id: "$i", origin_server_ts: 0, content: { membership: "invite" } }] } });

const io = { join: async () => undefined, messages: async () => [] };
let store: ReturnType<typeof liveStore>;
beforeEach(() => {
  store = liveStore();
  replaceStore(store);
});

describe("one sync step", () => {
  it("joins invites from our bridges only", async () => {
    const joined: string[] = [];
    await applySync(store, { since: null, rooms: {} }, { next_batch: "b1", rooms: { invite: { "!a": invite(`@whatsappbot:${S}`), "!b": invite(`@whatsapp_4179:${S}`), "!c": invite("@stranger:evil.example"), "!d": invite(`@someone:${S}`) } } }, {}, { join: async (r) => void joined.push(r), messages: async () => [] });
    expect(joined).toEqual(["!a", "!b"]);
  });

  it("turns new DM messages into people and a reply route, once", async () => {
    const state = { since: null, rooms: {} };
    const dennis = `@whatsapp_41791234567:${S}`;
    const resp = { next_batch: "b2", rooms: { join: { "!dm": { state: { events: [member(OWNER, "Owner"), member(dennis, "Dennis Schmid")] }, timeline: { events: [msg("$1", dennis, "Hesch Zyt?")] } } } } };
    expect(await applySync(store, state, resp, {}, io)).toEqual(["!dm"]);
    expect(store.people.map((p) => p.displayName)).toEqual(["Dennis Schmid"]);
    expect(store.chatRoutes?.["+41791234567"]).toBe("matrix:!dm");
    await applySync(store, state, resp, {}, io);
    expect(store.signals).toHaveLength(1);
  });

  it("forgets rooms we left", async () => {
    const state = { since: null, rooms: { "!gone": { members: {} } } };
    await applySync(store, state, { next_batch: "b3", rooms: { leave: { "!gone": {} } } }, {}, io);
    expect(state.rooms).toEqual({});
  });
});

describe("catch-up", () => {
  it("reads a chat once with /messages when its messages went by before it was recognised", async () => {
    const dennis = `@whatsapp_41791234567:${S}`;
    const state = { since: null, rooms: { "!late": { members: { [OWNER]: "Owner", [dennis]: "Dennis Schmid" }, channel: "whatsapp" as const } } };
    const asked: string[] = [];
    const messages = async (roomId: string) => {
      asked.push(roomId);
      return [msg("$2", dennis, "Bist du morgen da?"), msg("$1", dennis, "Hoi!")];
    };
    expect(await applySync(store, state, { next_batch: "b4" }, {}, { join: async () => undefined, messages })).toEqual(["!late"]);
    expect(store.signals.map((s) => s.rawText)).toEqual(["Hoi!", "Bist du morgen da?"]);
    await applySync(store, state, { next_batch: "b5" }, {}, { join: async () => undefined, messages });
    expect(asked).toEqual(["!late"]);
  });
});

describe("hidden-number WhatsApp contacts (real account, 2026-12-09)", () => {
  it("all messages of one contact make one person, and replies are addressed to their WhatsApp id", async () => {
    const lid = `@whatsapp_lid-555:${S}`;
    const state = { since: null, rooms: {} };
    const resp = { next_batch: "b6", rooms: { join: { "!lid": { state: { events: [member(OWNER, "Owner"), member(lid, "Hidden Number")] }, timeline: { events: [msg("$a", lid, "Salut"), msg("$b", lid, "Tu es dispo demain ?"), msg("$c", lid, "Pour le call")] } } } } };
    await applySync(store, state, resp, {}, io);
    expect(store.people).toHaveLength(1);
    expect(store.signals).toHaveLength(3);
    expect(store.people[0].identifiers.whatsapp).toEqual(["whatsapp-lid-555"]);
    expect(store.chatRoutes?.["whatsapp-lid-555"]).toBe("matrix:!lid");
    const { idOn } = await import("@/engine/executor");
    expect(idOn(store.people[0], "whatsapp")).toBe("whatsapp-lid-555");
  });
});

describe("names that arrive later", () => {
  it("a contact first seen as a number gets their name when the bridge learns it", async () => {
    const lid = `@whatsapp_lid-777:${S}`;
    const state = { since: null, rooms: {} };
    await applySync(store, state, { next_batch: "n1", rooms: { join: { "!n": { state: { events: [member(OWNER, "Owner"), member(lid, "+33 6 12 34 56 78")] }, timeline: { events: [msg("$n1", lid, "Coucou")] } } } } }, {}, io);
    expect(store.people[0].displayName).toBe("+33 6 12 34 56 78");
    await applySync(store, state, { next_batch: "n2", rooms: { join: { "!n": { timeline: { events: [member(lid, "Claire Martin")] } } } } }, {}, io);
    expect(store.people[0].displayName).toBe("Claire Martin");
  });

  it("a name the owner or the bridge already has is kept", async () => {
    const lid = `@whatsapp_lid-778:${S}`;
    const state = { since: null, rooms: {} };
    await applySync(store, state, { next_batch: "m1", rooms: { join: { "!m": { state: { events: [member(OWNER, "Owner"), member(lid, "Paul")] }, timeline: { events: [msg("$m1", lid, "Hi")] } } } } }, {}, io);
    await applySync(store, state, { next_batch: "m2", rooms: { join: { "!m": { timeline: { events: [member(lid, "Paul Durand")] } } } } }, {}, io);
    expect(store.people[0].displayName).toBe("Paul");
  });
});

describe("names only in the global profile (real account, 2026-12-09)", () => {
  it("asks the profile once when the DM room only shows a number", async () => {
    const lid = `@whatsapp_lid-779:${S}`;
    const state = { since: null, rooms: {} };
    const asked: string[] = [];
    const profileName = async (u: string) => (asked.push(u), "Léa Bernard");
    const io2 = { ...io, profileName };
    await applySync(store, state, { next_batch: "p1", rooms: { join: { "!p": { state: { events: [member(OWNER, "Owner"), member(lid, "+33612345678")] }, timeline: { events: [msg("$p1", lid, "Bonjour")] } } } } }, {}, io2);
    await applySync(store, state, { next_batch: "p2" }, {}, io2);
    expect(store.people[0].displayName).toBe("Léa Bernard");
    expect(asked).toEqual([lid]);
  });
});

describe("groups", () => {
  const ME = `@whatsapp_41790000000:${S}`;
  const ana = `@whatsapp_41791111111:${S}`;
  const ben = `@whatsapp_41792222222:${S}`;
  const named = (name: string) => ({ type: "m.room.name", sender: ana, state_key: "", event_id: "$name", origin_server_ts: Date.now(), content: { name } });
  const text = (id: string, sender: string, body: string, extra: Record<string, unknown> = {}) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - 5000 + Number(id.replace(/\D/g, "")), content: { msgtype: "m.text", body, ...extra } });
  const remote = { whatsapp: "41790000000" };

  it("a group is one row with authors; a reply to us or a mention marks it; it never merges with a member's own chat", async () => {
    const state = { since: null, rooms: {} };
    const resp = { next_batch: "g1", rooms: { join: {
      "!dm": { state: { events: [member(OWNER, "Owner"), member(ana, "Ana")] }, timeline: { events: [text("$1", ana, "Hoi")] } },
      "!grp": { state: { events: [member(OWNER, "Owner"), member(ME, "Me"), member(ana, "Ana"), member(ben, "Ben"), named("Climbing crew")] }, timeline: { events: [
        text("$2", ana, "Who's in on Saturday?"),
        text("$3", ME, "Me!"),
        text("$4", ben, "Great, bring the rope", { "m.relates_to": { "m.in_reply_to": { event_id: "$3" } } }),
        text("$5", ana, "@Me can you book?", { "m.mentions": { user_ids: [ME] } }),
      ] } },
    } } };
    await applySync(store, state, resp, remote, io);
    const group = store.people.find((p) => p.group)!;
    expect(group.displayName).toBe("Climbing crew");
    expect(store.people.filter((p) => !p.group).map((p) => p.displayName)).toEqual(["Ana"]);
    const sigs = store.signals.filter((s) => s.personId === group.id);
    expect(sigs.map((s) => [s.author ?? "you", s.direction, !!s.toYou])).toEqual([["Ana", "inbound", false], ["you", "outbound", false], ["Ben", "inbound", true], ["Ana", "inbound", true]]);
    expect(store.chatRoutes?.["whatsapp-group-!grp"]).toBe("matrix:!grp");
    const { idOn } = await import("@/engine/executor");
    expect(idOn(group, "whatsapp")).toBe("whatsapp-group-!grp");

    await applySync(store, state, { next_batch: "g2", rooms: { join: { "!grp": { timeline: { events: [named("Climbing crew 2026")] } } } } }, remote, io);
    expect(group.displayName).toBe("Climbing crew 2026");
  });
});

describe("group authors named later", () => {
  it("an author shown as a number gets their profile name, also on messages already stored", async () => {
    const ann = `@whatsapp_lid-31:${S}`;
    const bob = `@whatsapp_lid-32:${S}`;
    const state = { since: null, rooms: {} };
    const profileName = async (u: string) => (u === ann ? "Ann Weber" : undefined);
    const ev = (id: string, sender: string, body: string) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - 1000, content: { msgtype: "m.text", body } });
    await applySync(store, state, { next_batch: "a1", rooms: { join: { "!g": { state: { events: [member(OWNER, "Owner"), member(ann, "+41790000031"), member(bob, "Bob"), { type: "m.room.name", sender: bob, state_key: "", event_id: "$n", origin_server_ts: 0, content: { name: "Team" } }] }, timeline: { events: [ev("$x1", ann, "Hello team")] } } } } }, {}, { ...io, profileName });
    expect(store.signals[0].author).toBe("Ann Weber");
  });
});

describe("names saved in the owner's phone contacts", () => {
  it("win for chats, group authors and hidden-number people", async () => {
    const { setSavedNames } = await import("@/bridges/names");
    setSavedNames({ "whatsapp-lid-41": "Erik Lund", "whatsapp-lid-42": "Lea Contact" });
    const erik = `@whatsapp_lid-41:${S}`;
    const lea = `@whatsapp_lid-42:${S}`;
    const state = { since: null, rooms: {} };
    const ev = (id: string, sender: string, body: string) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - 1000, content: { msgtype: "m.text", body } });
    await applySync(store, state, { next_batch: "s1", rooms: { join: {
      "!dm": { state: { events: [member(OWNER, "Owner"), member(erik, "+41790000071")] }, timeline: { events: [ev("$s1", erik, "Hoi")] } },
      "!grp": { state: { events: [member(OWNER, "Owner"), member(lea, "lea🌸"), member(erik, "+41790000071"), { type: "m.room.name", sender: lea, state_key: "", event_id: "$gn", origin_server_ts: 0, content: { name: "Team" } }] }, timeline: { events: [ev("$s2", lea, "Salut")] } },
    } } }, {}, io);
    expect(store.people.find((p) => !p.group)?.displayName).toBe("Erik Lund");
    expect(store.signals.find((s) => s.externalId === "matrix-$s2")?.author).toBe("Lea Contact");
    setSavedNames({});
  });
});

describe("after an update that keeps photos and quoted replies", () => {
  it("reads each known chat once more and adds only what was skipped, quietly", async () => {
    const dennis = `@whatsapp_41791234567:${S}`;
    const room = { members: { [OWNER]: "Owner", [dennis]: "Dennis Schmid" }, channel: "whatsapp" as const, read: true };
    const state = { since: "b0", rooms: { "!dm": room } };
    // As read by an older version: the text only.
    await applySync(store, { since: null, rooms: {} }, { next_batch: "b1", rooms: { join: { "!dm": { state: { events: [member(OWNER, "Owner"), member(dennis, "Dennis Schmid")] }, timeline: { events: [msg("$1", dennis, "Are you free Friday?")] } } } } }, {}, io);
    const person = store.people[0];
    person.archivedAt = 123;
    const photo = { type: "m.room.message", sender: dennis, event_id: "$2", origin_server_ts: Date.now() - 500, content: { msgtype: "m.image", body: "IMG.jpg", url: `mxc://${S}/p1`, info: { mimetype: "image/jpeg" } } };
    const reply = { type: "m.room.message", sender: dennis, event_id: "$3", origin_server_ts: Date.now() - 400, content: { msgtype: "m.text", body: "Or Saturday", "m.relates_to": { "m.in_reply_to": { event_id: "$1" } } } };
    const asked: string[] = [];
    const messages = async (roomId: string) => (asked.push(roomId), [reply, photo, msg("$1", dennis, "Are you free Friday?")]);
    await applySync(store, state, { next_batch: "b2" }, {}, { join: async () => undefined, messages });
    expect(asked).toEqual(["!dm"]);
    expect(store.signals.map((s) => [s.rawText, s.media?.[0]?.src, s.replyTo])).toEqual([
      ["Are you free Friday?", undefined, undefined],
      ["📷 Photo", `mxc://${S}/p1`, undefined],
      ["Or Saturday", undefined, "matrix-$1"],
    ]);
    // Quietly: the archived chat stays archived.
    expect(person.archivedAt).toBe(123);
    expect(state.rooms["!dm"]).toMatchObject({ media: true });
    // Once.
    await applySync(store, state, { next_batch: "b3" }, {}, { join: async () => undefined, messages });
    expect(asked).toEqual(["!dm"]);
  });
});

describe("the owner's own messages in WhatsApp groups", () => {
  const me = `@whatsapp_lid-63063055167606:${S}`;
  const anna = `@whatsapp_lid-111:${S}`;
  const group = { members: { [OWNER]: "Owner", [me]: "Manu", [anna]: "Anna" }, channel: "whatsapp" as const, dm: false, name: "Climbing" };

  it("known from the bridge, they are the owner's from the first read, before any one-to-one chat", async () => {
    const state = { since: null, rooms: { "!g": { ...group, members: { ...group.members } } } };
    await applySync(store, state, { next_batch: "b1", rooms: { join: { "!g": { timeline: { events: [msg("$1", anna, "Sunday?"), msg("$2", me, "I'm in")] } } } } }, {}, { ...io, ownGhosts: () => [me] });
    expect(store.signals.map((s) => [s.rawText, s.direction, s.author ?? null])).toEqual([["Sunday?", "inbound", "Anna"], ["I'm in", "outbound", null]]);
  });

  it("read before the owner was known, they are fixed once the owner is, and the group stops waiting for a reply", async () => {
    const state = { since: null, rooms: { "!g": { ...group, members: { ...group.members } } } };
    await applySync(store, state, { next_batch: "b1", rooms: { join: { "!g": { timeline: { events: [msg("$1", anna, "Sunday?"), msg("$2", me, "I'm in")] } } } } }, {}, io);
    expect(store.signals.find((s) => s.rawText === "I'm in")).toMatchObject({ direction: "inbound", author: "Manu" });
    const person = store.people.find((p) => p.group)!;
    // Taken for someone else's message, "I'm in" made the group wait for a reply.
    expect(store.loops.find((l) => l.personId === person.id)).toMatchObject({ state: "ready", triggerType: "inbound_push" });
    await applySync(store, state, { next_batch: "b2" }, {}, { ...io, ownGhosts: () => [me] });
    const mine = store.signals.find((s) => s.rawText === "I'm in")!;
    expect(mine.direction).toBe("outbound");
    expect(mine.author).toBeUndefined();
    expect(mine.authorId).toBeUndefined();
    expect(store.loops[0].state).toBe("dismissed");
  });
});

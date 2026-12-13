// Photos of WhatsApp and LinkedIn people: a DM's contact (the room's picture), a group's own picture, and the
// people writing in groups (their picture in the room, else their global profile, asked at most once a day).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/pipeline", () => ({ openOrClose: vi.fn(), finishPull: vi.fn(async () => undefined) }));
vi.mock("@/bridges/login", () => ({ ownRemoteIds: async () => ({}) }));
vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));

const { setInboxConfig } = await import("@/config");
const { liveStore, replaceStore } = await import("@/db/store");
const { applySync } = await import("./client");
const { isSlackAvatar } = await import("@/integrations/slack");

const S = "ainbox.local";
const OWNER = `@owner:${S}`;
setInboxConfig({ inboxId: "ainbox", matrixUrl: "http://m", ownerUserId: OWNER, accessToken: "t", serverName: S, backendSecret: null, bridges: { whatsapp: { url: "", secret: "" }, linkedin: { url: "", secret: "" } }, locksDir: null });

const member = (user: string, name: string, avatar?: string) => ({ type: "m.room.member", sender: user, state_key: user, event_id: `$m${user}`, origin_server_ts: Date.now(), content: { membership: "join", displayname: name, ...(avatar ? { avatar_url: avatar } : {}) } });
const roomAvatar = (url: string) => ({ type: "m.room.avatar", sender: "@whatsappbot:ainbox.local", state_key: "", event_id: "$av", origin_server_ts: Date.now(), content: { url } });
const msg = (id: string, sender: string, body: string) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - 1000, content: { msgtype: "m.text", body } });
const bridge = { type: "m.bridge", sender: "@whatsappbot:ainbox.local", state_key: "x", event_id: "$b", origin_server_ts: 0, content: { protocol: { id: "whatsapp" }, "com.beeper.room_type": "group" } };
const DENNIS = `@whatsapp_41791234567:${S}`;
const ANNA = `@whatsapp_41790000001:${S}`;
const BOB = `@whatsapp_41790000002:${S}`;

let store: ReturnType<typeof liveStore>;
let state: { since: null; rooms: Record<string, import("./rooms").RoomCache>; profiles?: Record<string, number> };
const io = { join: async () => undefined, messages: async () => [] };

beforeEach(() => {
  store = liveStore();
  replaceStore(store);
  state = { since: null, rooms: {} };
});

const dm = (extra: unknown[] = []) => ({ next_batch: "a", rooms: { join: { "!dm": { state: { events: [member(OWNER, "Owner"), member(DENNIS, "Dennis Schmid"), ...extra] }, timeline: { events: [msg("$1", DENNIS, "Hoi")] } } } } });
const group = (extra: unknown[] = []) => ({
  next_batch: "g",
  rooms: { join: { "!grp": { state: { events: [bridge, { type: "m.room.name", sender: OWNER, state_key: "", event_id: "$n", origin_server_ts: 0, content: { name: "Climbing" } }, member(OWNER, "Owner"), member(ANNA, "Anna", "mxc://s/anna"), member(BOB, "Bob"), ...extra] }, timeline: { events: [msg("$g1", ANNA, "Saturday?"), msg("$g2", BOB, "Yes!")] } } } },
});

describe("photos", () => {
  it("a DM's contact gets the room's picture (the bridge sets it to theirs)", async () => {
    await applySync(store, state as never, dm([roomAvatar("mxc://s/dennis")]) as never, {}, io);
    expect(store.people.find((p) => p.displayName === "Dennis Schmid")!.avatar).toBe("mxc://s/dennis");
  });

  it("a group gets its picture; the people writing in it get theirs, from the room or else their profile", async () => {
    const asked: string[] = [];
    const withProfiles = { ...io, profileAvatar: async (u: string) => (asked.push(u), u === BOB ? "mxc://s/bob" : undefined) };
    await applySync(store, state as never, group([roomAvatar("mxc://s/climbing")]) as never, {}, withProfiles);
    expect(store.people.find((p) => p.displayName === "Climbing")!.avatar).toBe("mxc://s/climbing");
    expect(store.avatars).toMatchObject({ [ANNA]: "mxc://s/anna", [BOB]: "mxc://s/bob" });
    // Anna's is in the room: her profile isn't asked. Bob's profile, once a day only.
    expect(asked).toEqual([BOB]);
    await applySync(store, state as never, group() as never, {}, withProfiles);
    expect(asked).toEqual([BOB]);
  });

  it("someone without a photo is asked again a day later, not before", async () => {
    let n = 0;
    const none = { ...io, profileAvatar: async () => (n++, undefined) };
    await applySync(store, state as never, group() as never, {}, none);
    await applySync(store, state as never, group() as never, {}, none);
    expect(n).toBe(1);
    state.profiles![BOB] = Date.now() - 25 * 3600_000;
    await applySync(store, state as never, group() as never, {}, none);
    expect(n).toBe(2);
  });

  it("rooms from before photos: their whole state is read once, for the members' photos", async () => {
    let reads = 0;
    const withState = { ...io, state: async () => (reads++, [member(BOB, "Bob", "mxc://s/bob2")]) };
    await applySync(store, state as never, group() as never, {}, withState);
    await applySync(store, state as never, group() as never, {}, withState);
    expect(reads).toBe(1);
    expect(store.avatars![BOB]).toBe("mxc://s/bob2");
  });

  it("a photo taken away in the room goes from the room", async () => {
    await applySync(store, state as never, group() as never, {}, io);
    expect(state.rooms["!grp"].avatars?.[ANNA]).toBe("mxc://s/anna");
    await applySync(store, state as never, group([member(ANNA, "Anna")]) as never, {}, io);
    expect(state.rooms["!grp"].avatars?.[ANNA]).toBeUndefined();
  });

  it("someone also on Slack keeps their Slack photo", async () => {
    await applySync(store, state as never, dm() as never, {}, io);
    const dennis = store.people.find((p) => p.displayName === "Dennis Schmid")!;
    dennis.avatar = "https://avatars.slack-edge.com/d.png";
    await applySync(store, state as never, dm([roomAvatar("mxc://s/dennis")]) as never, {}, io);
    expect(dennis.avatar).toBe("https://avatars.slack-edge.com/d.png");
  });

  it("Slack photos come only from Slack's image servers", () => {
    expect(isSlackAvatar("https://avatars.slack-edge.com/2024/a_72.png")).toBe(true);
    expect(isSlackAvatar("https://secure.gravatar.com/avatar/x.jpg")).toBe(true);
    expect(isSlackAvatar("http://avatars.slack-edge.com/a.png")).toBe(false);
    expect(isSlackAvatar("https://evil.com/a.png")).toBe(false);
    expect(isSlackAvatar("https://avatars.slack-edge.com.evil.com/a.png")).toBe(false);
    expect(isSlackAvatar("not a url")).toBe(false);
  });
});

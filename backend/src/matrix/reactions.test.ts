// Reactions on WhatsApp and LinkedIn messages: coming in from a /sync step (m.reaction, taken back with a
// redaction), and going out (the owner's reaction, one per message, only with DRY_RUN off).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/pipeline", () => ({ openOrClose: vi.fn(), finishPull: vi.fn(async () => undefined) }));
vi.mock("@/bridges/login", () => ({ ownRemoteIds: async () => ({}) }));

const calls: { method: string; path: string; body?: unknown }[] = [];
let sent = 0;
vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    const path = decodeURIComponent(new URL(url).pathname);
    calls.push({ method: init?.method ?? "GET", path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(path.includes("/send/") || path.includes("/redact/") ? { event_id: `$sent${++sent}` } : {}), { status: 200 });
  }),
);

const { setInboxConfig } = await import("@/config");
const { liveStore, replaceStore } = await import("@/db/store");
const { applySync, reactInApp } = await import("./client");
const { isReactionKey } = await import("./reactions");
const { assertMatrixRequest } = await import("@/db/guards");

const S = "ainbox.local";
const OWNER = `@owner:${S}`;
setInboxConfig({ inboxId: "ainbox", matrixUrl: "http://m", ownerUserId: OWNER, accessToken: "t", serverName: S, backendSecret: null, bridges: { whatsapp: { url: "", secret: "" }, linkedin: { url: "", secret: "" } }, locksDir: null });

const member = (user: string, name: string) => ({ type: "m.room.member", sender: user, state_key: user, event_id: `$m${user}`, origin_server_ts: Date.now(), content: { membership: "join", displayname: name } });
const msg = (id: string, sender: string, body: string, ago: number) => ({ type: "m.room.message", sender, event_id: id, origin_server_ts: Date.now() - ago, content: { msgtype: "m.text", body } });
const reaction = (id: string, sender: string, on: string, key: string) => ({ type: "m.reaction", sender, event_id: id, origin_server_ts: Date.now(), content: { "m.relates_to": { rel_type: "m.annotation", event_id: on, key } } });
const redaction = (id: string, sender: string, of: string) => ({ type: "m.room.redaction", sender, event_id: id, origin_server_ts: Date.now(), redacts: of, content: {} });
const io = { join: async () => undefined, messages: async () => [] };
const DENNIS = `@whatsapp_41791234567:${S}`;

let store: ReturnType<typeof liveStore>;
let state: { since: null; rooms: Record<string, import("./rooms").RoomCache> };

/** One sync step in Dennis's chat: his two messages first, then whatever else. */
async function step(events: unknown[] = []) {
  const resp = {
    next_batch: "b",
    rooms: { join: { "!dm": { state: { events: [member(OWNER, "Owner"), member(DENNIS, "Dennis Schmid")] }, timeline: { events: [msg("$1", DENNIS, "Hoi, are you free tomorrow?", 120_000), msg("$2", DENNIS, "Or Friday?", 60_000), ...events] } } } },
  };
  await applySync(store, state as never, resp as never, {}, io);
  return store.signals.find((s) => s.externalId === "matrix-$2")!;
}
const dennis = () => store.people.find((p) => p.displayName === "Dennis Schmid")!;

beforeEach(() => {
  store = liveStore();
  replaceStore(store);
  state = { since: null, rooms: {} };
  calls.length = 0;
});
afterEach(() => {
  process.env.DRY_RUN = "true";
});

describe("from the app", () => {
  it("a reaction lands on the message it is on, with who reacted", async () => {
    const sig = await step([reaction("$r1", DENNIS, "$2", "👍")]);
    expect(sig.reactions).toEqual([{ key: "👍", eventId: "$r1", authorId: DENNIS, author: "Dennis Schmid" }]);
    expect(store.signals.find((s) => s.externalId === "matrix-$1")!.reactions).toBeUndefined();
  });

  it("the owner's reaction from the phone is theirs; taken back, it goes", async () => {
    let sig = await step([reaction("$r1", OWNER, "$2", "❤️")]);
    expect(sig.reactions).toEqual([{ key: "❤️", eventId: "$r1", own: true }]);
    sig = await step([redaction("$x1", OWNER, "$r1")]);
    expect(sig.reactions).toEqual([]);
  });

  it("a changed reaction replaces the person's earlier one; the same event twice counts once", async () => {
    await step([reaction("$r1", OWNER, "$2", "❤️"), reaction("$r1", OWNER, "$2", "❤️")]);
    const sig = await step([reaction("$r2", OWNER, "$2", "😂"), reaction("$r3", DENNIS, "$2", "😂")]);
    expect(sig.reactions?.map((r) => [r.key, r.own ?? false])).toEqual([
      ["😂", true],
      ["😂", false],
    ]);
  });

  it("a reaction is not a message: no new message, nothing unread", async () => {
    await step();
    const before = store.signals.length;
    await step([reaction("$r1", DENNIS, "$1", "👍")]);
    expect(store.signals.length).toBe(before);
  });

  it("reactions from before this version are read once per chat", async () => {
    let asked = 0;
    const withReactions = { ...io, reactions: async () => (asked++, [reaction("$old", DENNIS, "$1", "🎉")]) };
    const resp = (b: string) => ({ next_batch: b, rooms: { join: { "!dm": { state: { events: [member(OWNER, "Owner"), member(DENNIS, "Dennis Schmid")] }, timeline: { events: [msg("$1", DENNIS, "Hoi", 1000)] } } } } });
    await applySync(store, state as never, resp("a") as never, {}, withReactions);
    await applySync(store, state as never, resp("b") as never, {}, withReactions);
    expect(asked).toBe(1);
    expect(store.signals.find((s) => s.externalId === "matrix-$1")!.reactions?.map((r) => r.key)).toEqual(["🎉"]);
  });

  it("a reaction on a message we don't have is skipped", async () => {
    const sig = await step([reaction("$r1", DENNIS, "$unknown", "👍")]);
    expect(sig.reactions).toBeUndefined();
  });
});

describe("from Imprint", () => {
  it("reacts on the message's event; reacting again replaces it; the same emoji takes it back", async () => {
    process.env.DRY_RUN = "false";
    const sig = await step();
    await reactInApp(store, dennis(), sig, "👍");
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { "m.relates_to": { rel_type: "m.annotation", event_id: "$2", key: "👍" } } });
    expect(calls.at(-1)!.path).toMatch(/^\/_matrix\/client\/v3\/rooms\/!dm\/send\/m\.reaction\//);
    const first = sig.reactions![0].eventId;
    await reactInApp(store, dennis(), sig, "❤️");
    expect(calls.at(-2)!.path).toMatch(new RegExp(`/rooms/!dm/redact/\\${first}/`));
    expect(sig.reactions?.map((r) => r.key)).toEqual(["❤️"]);
    await reactInApp(store, dennis(), sig, "❤️");
    expect(sig.reactions).toEqual([]);
  });

  it("the same emoji with or without the emoji-style mark takes it back (WhatsApp sends 👍️)", async () => {
    process.env.DRY_RUN = "false";
    const sig = await step([reaction("$r1", OWNER, "$2", "👍\uFE0F")]);
    await reactInApp(store, dennis(), sig, "👍");
    expect(sig.reactions).toEqual([]);
    expect(calls.filter((c) => c.path.includes("/send/"))).toEqual([]);
  });

  it("its echo from /sync isn't added twice", async () => {
    process.env.DRY_RUN = "false";
    let sig = await step();
    await reactInApp(store, dennis(), sig, "👍");
    const id = sig.reactions![0].eventId;
    sig = await step([reaction(id, OWNER, "$2", "👍")]);
    expect(sig.reactions).toHaveLength(1);
  });

  it("nothing goes out in test mode", async () => {
    const sig = await step();
    await expect(reactInApp(store, dennis(), sig, "👍")).rejects.toThrow(/Test mode/);
    expect(calls).toEqual([]);
  });

  it("the guard: reactions only with DRY_RUN off; taking back only the owner's own reaction", async () => {
    const sig = await step([reaction("$theirs", DENNIS, "$2", "👍")]);
    sig.reactions!.push({ key: "❤️", eventId: "$mine", own: true });
    const send = "/_matrix/client/v3/rooms/!dm/send/m.reaction/t1";
    const redact = (id: string) => `/_matrix/client/v3/rooms/!dm/redact/${encodeURIComponent(id)}/t2`;
    expect(() => assertMatrixRequest(store, "PUT", send)).toThrow();
    expect(() => assertMatrixRequest(store, "PUT", redact("$mine"))).toThrow();
    process.env.DRY_RUN = "false";
    expect(() => assertMatrixRequest(store, "PUT", send)).not.toThrow();
    expect(() => assertMatrixRequest(store, "PUT", redact("$mine"))).not.toThrow();
    // Someone else's reaction, or a message: never deleted.
    expect(() => assertMatrixRequest(store, "PUT", redact("$theirs"))).toThrow();
    expect(() => assertMatrixRequest(store, "PUT", redact("$2"))).toThrow();
  });

  it("a reaction is one emoji", () => {
    for (const ok of ["👍", "❤️", "👍🏽", "🇨🇭", "👨‍👩‍👧", "1️⃣"]) expect(isReactionKey(ok), ok).toBe(true);
    for (const bad of ["", "ok", "👍 nice", "a👍", "x".repeat(20), 5, null]) expect(isReactionKey(bad), String(bad)).toBe(false);
  });
});

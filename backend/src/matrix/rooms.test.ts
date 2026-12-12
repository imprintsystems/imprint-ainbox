import { describe, expect, it } from "vitest";
import { applyState, decodeLocalpart, ghostOf, otherOf, ownGhostsOf, readMessage, signalsFromRoom, stripReplyFallback, type MatrixEvent, type RoomCache } from "./rooms";

const S = "alice.inbox.internal";
const OWNER = `@owner:${S}`;
let n = 0;
const ev = (type: string, sender: string, content: Record<string, unknown>, extra: Partial<MatrixEvent> = {}): MatrixEvent => ({ type, sender, content, event_id: `$e${++n}`, origin_server_ts: Date.now() - 60_000 + n, ...extra });
const member = (user: string, name: string, membership = "join") => ev("m.room.member", user, { membership, displayname: name }, { state_key: user });
const text = (sender: string, body: string, extra: Partial<MatrixEvent> = {}) => ev("m.room.message", sender, { msgtype: "m.text", body }, extra);
const opts = { owner: OWNER, server: S, own: { remoteIds: { whatsapp: "41790000000", linkedin: "ACoAAOwn" } }, since: Date.now() - 14 * 86_400_000 };

function dm(ghost: string, name: string, extra: MatrixEvent[] = []): RoomCache {
  const room: RoomCache = { members: {} };
  applyState(room, [member(OWNER, "Owner"), member(`@whatsappbot:${S}`, "WhatsApp bridge bot"), member(ghost, name), ...extra], S);
  return room;
}

describe("ghost ids", () => {
  it("decode like mautrix-go's localpart encoding", () => {
    expect(decodeLocalpart("_a_co_a_a_eo_d_o08_b4")).toBe("ACoAAEoDO08B4");
    expect(decodeLocalpart("a__b=2fc")).toBe("a_b/c");
    expect(ghostOf(`@whatsapp_41791234567:${S}`, S)).toEqual({ bridge: "whatsapp", remoteId: "41791234567" });
    expect(ghostOf(`@whatsapp_lid-123:${S}`, S)).toEqual({ bridge: "whatsapp", remoteId: "lid-123" });
    expect(ghostOf(`@whatsappbot:${S}`, S)).toBeNull();
    expect(ghostOf(`@whatsapp_41791234567:evil.example`, S)).toBeNull();
  });
});

describe("which rooms are one-to-one chats", () => {
  it("a WhatsApp DM with one other ghost is a chat with that person", () => {
    const room = dm(`@whatsapp_41791234567:${S}`, "Dennis Schmid");
    expect(room.channel).toBe("whatsapp");
    expect(otherOf(room, S, opts.own)).toBe(`@whatsapp_41791234567:${S}`);
  });

  it("our own ghost in the room does not count as the other person", () => {
    const room = dm(`@whatsapp_41791234567:${S}`, "Dennis Schmid", [member(`@whatsapp_41790000000:${S}`, "Me")]);
    expect(otherOf(room, S, opts.own)).toBe(`@whatsapp_41791234567:${S}`);
  });

  it("groups are skipped: two other ghosts, or m.bridge says group", () => {
    const two = dm(`@whatsapp_41791234567:${S}`, "Dennis", [member(`@whatsapp_41797654321:${S}`, "Hanna")]);
    expect(otherOf(two, S, opts.own)).toBeNull();
    const marked = dm(`@whatsapp_41791234567:${S}`, "Dennis", [ev("m.bridge", `@whatsappbot:${S}`, { protocol: { id: "whatsapp" }, "com.beeper.room_type": "group" }, { state_key: "x" })]);
    expect(otherOf(marked, S, opts.own)).toBeNull();
  });

  it("the bridge's management room (only the bot) is not a chat", () => {
    const room: RoomCache = { members: {} };
    applyState(room, [member(OWNER, "Owner"), member(`@whatsappbot:${S}`, "bot")], S);
    expect(otherOf(room, S, opts.own)).toBeNull();
  });

  it("lazy-loaded rooms use the summary's heroes", () => {
    const room: RoomCache = { members: {}, channel: "linkedin", heroes: [`@linkedin_a_co_a_a_x:${S}`, `@linkedinbot:${S}`], joinedCount: 3 };
    expect(otherOf(room, S, opts.own)).toBe(`@linkedin_a_co_a_a_x:${S}`);
  });

  it("people who left are dropped from the room", () => {
    const room = dm(`@whatsapp_41791234567:${S}`, "Dennis");
    applyState(room, [member(`@whatsapp_41791234567:${S}`, "Dennis", "leave")], S);
    expect(otherOf(room, S, opts.own)).toBeNull();
  });
});

describe("messages become signals", () => {
  it("their texts are inbound, ours (owner or own ghost) outbound, with phone and name", () => {
    const dennis = `@whatsapp_41791234567:${S}`;
    const room = dm(dennis, "Dennis Schmid (WA)");
    const read = signalsFromRoom("!r", room, [text(dennis, "Hesch Zyt morn?"), text(OWNER, "Ja, 10i"), text(`@whatsapp_41790000000:${S}`, "Bis denn")], opts)!;
    expect(read.route).toBe("+41791234567");
    expect(read.signals.map((s) => [s.direction, s.text])).toEqual([["inbound", "Hesch Zyt morn?"], ["outbound", "Ja, 10i"], ["outbound", "Bis denn"]]);
    expect(read.signals[0]).toMatchObject({ channel: "whatsapp", externalId: expect.stringMatching(/^matrix-\$e/), from: { name: "Dennis Schmid", phone: "+41791234567" } });
  });

  it("skips notices, edits, redactions and bot messages; keeps media, and old ones as history", () => {
    const dennis = `@whatsapp_41791234567:${S}`;
    const room = dm(dennis, "Dennis");
    const read = signalsFromRoom("!r", room, [
      ev("m.room.message", dennis, { msgtype: "m.notice", body: "notice" }),
      ev("m.room.message", dennis, { msgtype: "m.image", body: "IMG.jpg" }),
      ev("m.room.message", dennis, { msgtype: "m.text", body: "* fixed", "m.relates_to": { rel_type: "m.replace" } }),
      text(dennis, "gone", { unsigned: { redacted_because: {} } }),
      text(`@whatsappbot:${S}`, "Bridge restarted"),
      text(dennis, "ancient", { origin_server_ts: Date.now() - 30 * 86_400_000 }),
      text(dennis, "> <@x> quoted\n\nthe answer"),
    ], opts)!;
    expect(read.signals.map((s) => [s.text, !!s.history])).toEqual([["ancient", true], ["📷 Photo", false], ["the answer", false]]);
  });

  it("WhatsApp contacts without a number keep their WhatsApp id; LinkedIn uses the member id", () => {
    const lid = signalsFromRoom("!r", dm(`@whatsapp_lid-99:${S}`, "Hidden Number"), [text(`@whatsapp_lid-99:${S}`, "hi")], opts)!;
    expect(lid.route).toBe("whatsapp-lid-99");
    expect(lid.signals[0].from).toMatchObject({ name: "Hidden Number", whatsapp: "whatsapp-lid-99" });
    expect(lid.signals[0].from.phone).toBeUndefined();

    const room: RoomCache = { members: {} };
    applyState(room, [member(OWNER, "Owner"), member(`@linkedin_a_co_a_a_x:${S}`, "Sofia Keller")], S);
    const li = signalsFromRoom("!l", room, [text(`@linkedin_a_co_a_a_x:${S}`, "Quick question about the round")], opts)!;
    expect(li).toMatchObject({ channel: "linkedin", route: "acoaax" });
    expect(li.signals[0].from).toMatchObject({ name: "Sofia Keller", linkedin: "acoaax" });
  });

  it("reply fallback lines are removed", () => {
    expect(stripReplyFallback("> <@a:b> earlier\n> more\n\nnew text")).toBe("new text");
    expect(stripReplyFallback("plain")).toBe("plain");
  });
});

describe("real WhatsApp shape (2026-12-09): everyone is a lid- ghost, us included", () => {
  const ME = `@whatsapp_lid-900:${S}`;
  const contact = (i: number) => `@whatsapp_lid-${100 + i}:${S}`;
  const dmRoom = (i: number): RoomCache => {
    const room: RoomCache = { members: {} };
    applyState(room, [member(OWNER, "Owner"), member(`@whatsappbot:${S}`, "bot"), member(ME, "manu"), member(contact(i), `Contact ${i}`), ev("m.bridge", `@whatsappbot:${S}`, { protocol: { id: "whatsapp" }, "com.beeper.room_type": "dm" }, { state_key: "b" })], S);
    return room;
  };
  const rooms = [0, 1, 2, 3, 4].map(dmRoom);
  const group: RoomCache = { members: {} };
  applyState(group, [member(OWNER, "Owner"), member(ME, "manu"), member(contact(0), "Contact 0"), member(contact(1), "Contact 1")], S);
  // our login id is the phone number, which matches no ghost
  const remoteIds = { whatsapp: "41790000000" };

  it("our own ghost is the one in most DM rooms", () => {
    expect([...ownGhostsOf([...rooms, group], S)]).toEqual([ME]);
  });

  it("without it every DM would look like a group (the bug the real test found)", () => {
    expect(otherOf(rooms[2], S, { remoteIds })).toBeNull();
  });

  it("with it each DM has its contact, and our messages are ours", () => {
    const own = { remoteIds, ghosts: ownGhostsOf(rooms, S) };
    expect(otherOf(rooms[2], S, own)).toBe(contact(2));
    const read = signalsFromRoom("!r", rooms[2], [text(contact(2), "Salut, tu as 5 min ?"), text(ME, "Oui, je t'appelle")], { ...opts, own })!;
    expect(read.signals.map((x) => x.direction)).toEqual(["inbound", "outbound"]);
    expect(read).toMatchObject({ route: "whatsapp-lid-102" });
  });

  it("does not guess with fewer than 3 DM rooms", () => {
    expect(ownGhostsOf(rooms.slice(0, 2), S).size).toBe(0);
  });
});

describe("photos, files and quoted replies", () => {
  const D = `@whatsapp_41791234567:${S}`;
  const pic = (content: Record<string, unknown>) => ev("m.room.message", D, { msgtype: "m.image", url: `mxc://${S}/AbC123`, info: { mimetype: "image/jpeg", size: 52_000, w: 1200, h: 900 }, ...content });

  it("a photo without caption shows alone, with words naming it for the list and drafting", () => {
    expect(readMessage(pic({ body: "IMG_0001.jpg" }))).toEqual({
      text: "📷 Photo",
      mediaText: true,
      media: [{ kind: "image", name: "IMG_0001.jpg", mime: "image/jpeg", size: 52_000, w: 1200, h: 900, src: `mxc://${S}/AbC123` }],
    });
  });

  it("a photo with a caption keeps the caption as its text", () => {
    const m = readMessage(pic({ body: "The venue for Friday", filename: "IMG_0002.jpg" }));
    expect(m?.text).toBe("The venue for Friday");
    expect(m?.mediaText).toBeUndefined();
    expect(m?.media?.[0]).toMatchObject({ kind: "image", name: "IMG_0002.jpg" });
  });

  it("voice messages, documents and stickers", () => {
    const voice = readMessage(ev("m.room.message", D, { msgtype: "m.audio", body: "Voice message.ogg", url: `mxc://${S}/v1`, info: { mimetype: "audio/ogg" }, "org.matrix.msc3245.voice": {} }));
    expect(voice).toMatchObject({ text: "🎤 Voice message", media: [{ kind: "audio", voice: true }] });
    const doc = readMessage(ev("m.room.message", D, { msgtype: "m.file", body: "Offer.pdf", url: `mxc://${S}/f1`, info: { mimetype: "application/pdf", size: 80_000 } }));
    expect(doc).toMatchObject({ text: "📎 Offer.pdf", media: [{ kind: "file", name: "Offer.pdf", mime: "application/pdf" }] });
    const sticker = readMessage(ev("m.sticker", D, { body: "😀", url: `mxc://${S}/s1`, info: { mimetype: "image/webp" } }));
    expect(sticker).toMatchObject({ text: "Sticker", media: [{ kind: "image", sticker: true }] });
  });

  it("a quoted reply knows the message it answers, without the quoted text", () => {
    const m = readMessage(text(D, "> <@x> Are you free Friday?\n\nYes, after 3", { content: { msgtype: "m.text", body: "> <@x> Are you free Friday?\n\nYes, after 3", "m.relates_to": { "m.in_reply_to": { event_id: "$q1" } } } } as Partial<MatrixEvent>));
    expect(m).toEqual({ text: "Yes, after 3", replyTo: "matrix-$q1" });
  });

  it("edits, deleted messages and notices are not messages", () => {
    expect(readMessage(ev("m.room.message", D, { msgtype: "m.text", body: "* fixed", "m.relates_to": { rel_type: "m.replace", event_id: "$x" } }))).toBeNull();
    expect(readMessage(ev("m.room.message", D, { msgtype: "m.image", body: "x.jpg" }, { unsigned: { redacted_because: {} } }))).toBeNull();
    expect(readMessage(ev("m.room.message", D, { msgtype: "m.notice", body: "Bridge restarted" }))).toBeNull();
  });

  it("a chat's photos become signals with their media", () => {
    const read = signalsFromRoom("!r", dm(D, "Dennis"), [pic({ body: "IMG.jpg" })], opts);
    expect(read?.signals[0]).toMatchObject({ direction: "inbound", text: "📷 Photo", mediaText: true, media: [{ src: `mxc://${S}/AbC123` }] });
  });
});

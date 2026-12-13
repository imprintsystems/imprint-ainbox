// Pure mapping from what Matrix sync returns to the engine's RawSignals. No network.
//
// Assumptions about mautrix bridgev2 portals (to verify with a real account, see KNOWN_ISSUES.md):
// - ghosts are @whatsapp_<remote id> / @linkedin_<remote id>, the remote id encoded like mautrix-go's
//   EncodeUserLocalpart (uppercase as "_" + lowercase, "_" as "__", other bytes as "=xx");
// - WhatsApp remote ids are phone digits, or "lid-<n>" for contacts WhatsApp hides the number of;
// - own messages arrive from the owner (double puppeting) or from our own ghost. Verified 2026-12-09 on a
//   real account: WhatsApp DMs use "lid-" ghosts for everyone, us included, so our own ghost is not our login
//   id (the phone number); it is found as the ghost present in most DM rooms (ownGhostsOf);
// - a DM portal has m.bridge content "com.beeper.room_type": "dm", or exactly one other ghost.
import { normLinkedin, normPhone } from "@/engine/stitcher";
import { mediaLabel } from "@/engine/media";
import { plainText } from "@/engine/text";
import type { Attachment, RawSignal } from "@/engine/types";
import type { BridgeName } from "@/config";

export interface MatrixEvent {
  type: string;
  event_id: string;
  sender: string;
  origin_server_ts: number;
  state_key?: string;
  content: Record<string, unknown>;
  unsigned?: Record<string, unknown>;
  /** m.room.redaction in room versions before 11 (11 has it in content). */
  redacts?: string;
}

export interface RoomCache {
  channel?: BridgeName;
  dm?: boolean;
  /** Its recent messages were read once (catch-up for rooms recognised as a chat later). */
  read?: boolean;
  /** Its recent messages were read by a version that keeps photos, files and quoted replies. */
  media?: boolean;
  /** Room name (groups). */
  name?: string;
  /** The room's picture (m.room.avatar): a group's photo; in a DM the bridge sets the contact's. */
  avatar?: string;
  members: Record<string, string>;
  /** Members' photos in this room (mxc), where they have one. */
  avatars?: Record<string, string>;
  /** Its whole state was read once (inboxes from before photos: avatars). */
  stateRead?: boolean;
  heroes?: string[];
  joinedCount?: number;
  /** What the owner did in the app itself, last seen (archive, marked unread): remote-state.ts. */
  remote?: { archived?: boolean; markedUnread?: boolean };
  /** Its archive state was read once (inboxes from before archive sync). */
  remoteRead?: boolean;
  /** Its latest reactions were read once (inboxes from before reactions: matrix/reactions.ts). */
  reactionsRead?: boolean;
}

export function decodeLocalpart(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "_" && i + 1 < s.length) {
      const n = s[++i];
      out += n === "_" ? "_" : n.toUpperCase();
    } else if (c === "=" && i + 2 < s.length) {
      out += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else out += c;
  }
  return out;
}

/** "@whatsapp_33612345678:x" -> { bridge: "whatsapp", remoteId: "33612345678" }; bots and others -> null. */
export function ghostOf(userId: string, server: string): { bridge: BridgeName; remoteId: string } | null {
  const m = userId.match(/^@(whatsapp|linkedin)_(.+):(.+)$/);
  if (!m || m[3] !== server) return null;
  return { bridge: m[1] as BridgeName, remoteId: decodeLocalpart(m[2]) };
}

export const isBridgeBot = (userId: string, server: string) => userId === `@whatsappbot:${server}` || userId === `@linkedinbot:${server}`;

/** Keep the room cache current from state events (state block and timeline). */
export function applyState(room: RoomCache, events: MatrixEvent[], server: string) {
  for (const ev of events) {
    if (ev.type === "m.room.member" && ev.state_key) {
      const membership = ev.content.membership;
      if (membership === "join" || membership === "invite") room.members[ev.state_key] = String(ev.content.displayname ?? room.members[ev.state_key] ?? "");
      else delete room.members[ev.state_key];
      const pic = membership === "join" || membership === "invite" ? ev.content.avatar_url : undefined;
      if (typeof pic === "string" && pic.startsWith("mxc://")) (room.avatars ??= {})[ev.state_key] = pic;
      else if (room.avatars) delete room.avatars[ev.state_key];
      const g = ghostOf(ev.state_key, server);
      if (g) room.channel ??= g.bridge;
    }
    if (ev.type === "m.room.name" && typeof ev.content.name === "string") room.name = ev.content.name;
    if (ev.type === "m.room.avatar") room.avatar = typeof ev.content.url === "string" && ev.content.url.startsWith("mxc://") ? ev.content.url : undefined;
    if (ev.type === "m.bridge" || ev.type === "uk.half-shot.bridge") {
      const protocol = (ev.content.protocol as { id?: string } | undefined)?.id;
      if (protocol === "whatsapp" || protocol === "linkedin") room.channel = protocol;
      const kind = ev.content["com.beeper.room_type"];
      if (kind === "dm") room.dm = true;
      else if (typeof kind === "string") room.dm = false;
    }
  }
}

export interface Own {
  /** Our login id per network (WhatsApp: phone digits; LinkedIn: member id). */
  remoteIds: Partial<Record<BridgeName, string>>;
  /** Our own ghosts, learned from the rooms (see ownGhostsOf). */
  ghosts?: Set<string>;
}

export function isOwn(userId: string, server: string, own: Own): boolean {
  if (own.ghosts?.has(userId)) return true;
  const g = ghostOf(userId, server);
  return !!g && sameRemote(g.remoteId, own.remoteIds[g.bridge]);
}

/**
 * Our own ghost is in every DM portal of a network; each contact is in one (or a few). A ghost in more
 * than half of at least 3 DM rooms is us. With fewer DM rooms, only the login id match applies.
 */
export function ownGhostsOf(rooms: Iterable<RoomCache>, server: string): Set<string> {
  const count = new Map<string, number>();
  const dms: Partial<Record<BridgeName, number>> = {};
  for (const r of rooms) {
    if (!r.channel || r.dm !== true) continue;
    dms[r.channel] = (dms[r.channel] ?? 0) + 1;
    for (const u of new Set([...Object.keys(r.members), ...(r.heroes ?? [])])) if (ghostOf(u, server)?.bridge === r.channel) count.set(u, (count.get(u) ?? 0) + 1);
  }
  const own = new Set<string>();
  for (const [u, n] of count) {
    const total = dms[ghostOf(u, server)!.bridge] ?? 0;
    if (total >= 3 && n > total / 2) own.add(u);
  }
  return own;
}

/** The other person of a DM portal, or null for groups, management rooms and unknown rooms. */
export function otherOf(room: RoomCache, server: string, own: Own): string | null {
  if (!room.channel || room.dm === false) return null;
  const candidates = new Set([...Object.keys(room.members), ...(room.heroes ?? [])]);
  const others = [...candidates].filter((u) => {
    const g = ghostOf(u, server);
    return g && g.bridge === room.channel && !isOwn(u, server, own);
  });
  if (others.length !== 1) return null;
  if (room.dm === undefined && (room.joinedCount ?? 0) > 4) return null;
  return others[0];
}

function sameRemote(a: string, own?: string) {
  return !!own && a.toLowerCase() === own.toLowerCase();
}

export interface ChatRead {
  channel: BridgeName;
  /** The key replies are addressed to: phone, LinkedIn id, or "whatsapp-lid-<n>" for hidden numbers. */
  route: string;
  signals: RawSignal[];
}

/** Who the other person of a DM portal is, and the keys the engine knows them by. */
export function contactOf(room: RoomCache, server: string, own: Own) {
  const other = otherOf(room, server, own);
  if (!other || !room.channel) return null;
  const channel = room.channel;
  const remote = ghostOf(other, server)!.remoteId;
  const name = (room.members[other] || "").replace(/ \((WA|WhatsApp|LinkedIn)\)$/, "") || undefined;
  const phone = channel === "whatsapp" && /^\d{6,}$/.test(remote) ? normPhone(remote) : undefined;
  const linkedin = channel === "linkedin" ? normLinkedin(remote) : undefined;
  // Contacts WhatsApp hides the number of keep their WhatsApp id as their identity (verified 2026-12-09:
  // on a real account every DM used such ids, and without one each message became a new person).
  const whatsapp = channel === "whatsapp" && !phone ? `whatsapp-${remote}` : undefined;
  return { other, channel, name, phone, linkedin, whatsapp, route: phone ?? linkedin ?? whatsapp! };
}

/** A bridged group: not a DM, and at least one other ghost of its network in it (management rooms have none). */
export function groupOf(roomId: string, room: RoomCache, server: string, own: Own) {
  if (!room.channel || room.dm === true || otherOf(room, server, own)) return null;
  const others = [...new Set([...Object.keys(room.members), ...(room.heroes ?? [])])].filter((u) => ghostOf(u, server)?.bridge === room.channel && !isOwn(u, server, own));
  if (!others.length && room.dm !== false) return null;
  return { channel: room.channel, name: room.name?.trim() || "Group", route: `${room.channel}-group-${roomId}` };
}

/** Group messages: authors, and whether a message mentions the owner or replies to the owner's message. */
export function signalsFromGroup(
  roomId: string,
  room: RoomCache,
  timeline: MatrixEvent[],
  opts: { owner: string; server: string; own: Own; since: number; isOwnEvent: (eventId: string) => boolean },
): ChatRead | null {
  const g = groupOf(roomId, room, opts.server, opts.own);
  if (!g) return null;
  const signals: RawSignal[] = [];
  // Our own messages in this batch count too: a reply can arrive together with the message it answers.
  const ownHere = new Set(timeline.filter((e) => e.sender === opts.owner || isOwn(e.sender, opts.server, opts.own)).map((e) => e.event_id));
  for (const ev of timeline) {
    const msg = readMessage(ev);
    if (!msg || isBridgeBot(ev.sender, opts.server)) continue;
    const c = ev.content;
    const outbound = ev.sender === opts.owner || isOwn(ev.sender, opts.server, opts.own);
    const mentions = ((c["m.mentions"] as { user_ids?: string[] } | undefined)?.user_ids ?? []).some((u) => u === opts.owner || isOwn(u, opts.server, opts.own));
    const replyTo = msg.replyTo?.slice("matrix-".length);
    const toYou = !outbound && (mentions || (!!replyTo && (ownHere.has(replyTo) || opts.isOwnEvent(replyTo))));
    signals.push({
      channel: g.channel,
      direction: outbound ? "outbound" : "inbound",
      externalId: `matrix-${ev.event_id}`,
      occurredAt: ev.origin_server_ts,
      ...msg,
      from: { name: g.name, group: g.route },
      author: outbound ? undefined : (room.members[ev.sender] || "").replace(/ \((WA|WhatsApp|LinkedIn)\)$/, "") || undefined,
      ...(outbound ? {} : { authorId: ev.sender }),
      ...(toYou ? { toYou } : {}),
      ...(ev.origin_server_ts < opts.since ? { history: true } : {}),
    });
  }
  signals.sort((a, b) => a.occurredAt - b.occurredAt);
  return { channel: g.channel, route: g.route, signals };
}

export function signalsFromRoom(
  roomId: string,
  room: RoomCache,
  timeline: MatrixEvent[],
  opts: { owner: string; server: string; own: Own; since: number },
): ChatRead | null {
  const contact = contactOf(room, opts.server, opts.own);
  if (!contact) return null;
  const { other, channel, name, phone, linkedin, whatsapp, route } = contact;
  const signals: RawSignal[] = [];
  for (const ev of timeline) {
    const msg = readMessage(ev);
    if (!msg) continue;
    const outbound = ev.sender === opts.owner || isOwn(ev.sender, opts.server, opts.own);
    if (!outbound && ev.sender !== other) continue;
    // Older than the 14 days Imprint works on: kept as the chat's history, no card and no sorting.
    signals.push({ channel, direction: outbound ? "outbound" : "inbound", externalId: `matrix-${ev.event_id}`, occurredAt: ev.origin_server_ts, ...msg, from: { name, phone, linkedin, whatsapp }, ...(ev.origin_server_ts < opts.since ? { history: true } : {}) });
  }
  signals.sort((a, b) => a.occurredAt - b.occurredAt);
  return { channel, route, signals };
}

const MEDIA_TYPES: Record<string, Attachment["kind"]> = { "m.image": "image", "m.video": "video", "m.audio": "audio", "m.file": "file" };

/**
 * A message event as text, media and the message it quotes; null for what is not a message (edits,
 * deleted messages, notices, polls...). Media (bridges run without encryption, so `url` is a plain
 * mxc:// URL): per Matrix, `body` is a caption when `filename` is given and differs from it, else the
 * file's name. A message with no caption gets words that name its media ("📷 Photo") as its text.
 */
export function readMessage(ev: MatrixEvent): Pick<RawSignal, "text" | "media" | "mediaText" | "replyTo"> | null {
  if (ev.type !== "m.room.message" && ev.type !== "m.sticker") return null;
  if (ev.unsigned?.redacted_because) return null;
  const c = ev.content;
  const rel = c["m.relates_to"] as { rel_type?: string; "m.in_reply_to"?: { event_id?: string } } | undefined;
  if (rel?.rel_type === "m.replace") return null;
  const quoted = rel?.["m.in_reply_to"]?.event_id;
  const replyTo = quoted ? { replyTo: `matrix-${quoted}` } : {};
  const body = typeof c.body === "string" ? c.body : "";
  const kind = ev.type === "m.sticker" ? "image" : MEDIA_TYPES[String(c.msgtype)];
  if (!kind) {
    if (c.msgtype !== "m.text" && c.msgtype !== "m.emote") return null;
    const text = plainText(stripReplyFallback(body));
    return text.trim() ? { text, ...replyTo } : null;
  }
  const info = (c.info ?? {}) as { mimetype?: string; size?: number; w?: number; h?: number };
  const filename = typeof c.filename === "string" ? c.filename : undefined;
  const url = typeof c.url === "string" && c.url.startsWith("mxc://") ? c.url : undefined;
  const mime = typeof info.mimetype === "string" ? info.mimetype : undefined;
  const name = filename ?? (body || undefined);
  const a: Attachment = {
    kind,
    ...(name ? { name } : {}),
    ...(mime ? { mime } : {}),
    ...(typeof info.size === "number" ? { size: info.size } : {}),
    ...(typeof info.w === "number" && typeof info.h === "number" ? { w: info.w, h: info.h } : {}),
    ...(kind === "audio" && ("org.matrix.msc3245.voice" in c || "org.matrix.msc3245.voice.v2" in c) ? { voice: true } : {}),
    ...(ev.type === "m.sticker" ? { sticker: true } : {}),
    ...(url ? { src: url } : {}),
  };
  const caption = ev.type !== "m.sticker" && filename && body && body !== filename ? plainText(stripReplyFallback(body)).trim() : "";
  if (caption) return { text: caption, media: [a], ...replyTo };
  return { text: ev.type === "m.sticker" ? "Sticker" : mediaLabel([a]), media: [a], mediaText: true, ...replyTo };
}

/** Replies carry the quoted message as "> <@user> text" lines first. */
export function stripReplyFallback(body: string): string {
  const lines = body.split("\n");
  let i = 0;
  while (i < lines.length && lines[i].startsWith(">")) i++;
  if (i > 0 && lines[i] === "") i++;
  return lines.slice(i).join("\n");
}

/** A reaction: the message it is on (Matrix event id) and its emoji; null for anything else. */
export function readReaction(ev: MatrixEvent): { target: string; key: string } | null {
  if (ev.type !== "m.reaction" || ev.unsigned?.redacted_because) return null;
  const rel = ev.content["m.relates_to"] as { rel_type?: string; event_id?: string; key?: string } | undefined;
  if (rel?.rel_type !== "m.annotation" || !rel.event_id || !rel.key) return null;
  return { target: rel.event_id, key: rel.key };
}

/** The event a redaction removes (a reaction taken back, a message deleted); null for anything else. */
export function redactedBy(ev: MatrixEvent): string | null {
  if (ev.type !== "m.room.redaction") return null;
  const id = ev.redacts ?? ev.content.redacts;
  return typeof id === "string" ? id : null;
}

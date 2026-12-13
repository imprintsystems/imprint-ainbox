// Reads WhatsApp and LinkedIn through the inbox's own Matrix server (Tuwunel + mautrix bridges).
// One long-poll /sync loop; its position and a small room cache live in SQLite, so a restart
// never repeats the full sync (Tuwunel was killed on repeated full syncs at a 512 MiB limit).
import { randomUUID } from "node:crypto";
import { assertMatrixRequest, isDryRun } from "@/db/guards";
import { kvGet, kvSet, saveStore } from "@/db/persist";
import { db, log } from "@/db/store";
import { dropEchoedSends, ingest, looksUnnamed } from "@/engine/stitcher";
import { ACTIVE_STATES, type Loop, type Person, type Signal, type Store } from "@/engine/types";
import { inboxConfig, type BridgeName } from "@/config";
import { finishPull, openOrClose } from "@/integrations/pipeline";
import { ownRemoteIds } from "@/bridges/login";
import { aliasOf, savedNameOf } from "@/bridges/names";
import { ownWhatsAppLid } from "@/bridges/own";
import { normPhone } from "@/engine/stitcher";
import { applyMutes, applyReceipts, applyRoomAccountData, ARCHIVE_TAG, logRemote, mutedRooms, personOfRoom, roomOf } from "./remote-state";
import { applyAvatars, wantedProfiles } from "./avatars";
import { applyReactions, sameEmoji, type Who } from "./reactions";
import { applyState, contactOf, groupOf, isBridgeBot, ghostOf, isOwn, otherOf, ownGhostsOf, signalsFromGroup, signalsFromRoom, type MatrixEvent, type Own, type RoomCache } from "./rooms";

const LOOKBACK_DAYS = 14;
const FINISH_EVERY_MS = 10_000;
const LONG_POLL_MS = 30_000;
/** Rooms recognised as chats after their messages went by in /sync are read once with /messages, this many per step. */
const CATCH_UP_PER_STEP = 40;
/** Global profiles asked for a photo per step (avatars.ts). */
const PROFILES_PER_STEP = 30;

interface SyncState {
  since: string | null;
  filterId?: string;
  /** The FILTER the saved filterId was made from: a changed FILTER makes a new one. */
  filterKey?: string;
  rooms: Record<string, RoomCache>;
  /** When each person's global profile was last asked for their photo (avatars.ts). */
  profiles?: Record<string, number>;
  /** Archive tags seen before their room had anyone (a first import) were dropped: read again, once. */
  archiveRepaired?: boolean;
}

interface SyncResponse {
  next_batch: string;
  account_data?: { events?: MatrixEvent[] };
  rooms?: {
    join?: Record<string, { summary?: { "m.heroes"?: string[]; "m.joined_member_count"?: number }; state?: { events?: MatrixEvent[] }; timeline?: { events?: MatrixEvent[]; limited?: boolean }; account_data?: { events?: MatrixEvent[] }; ephemeral?: { events?: MatrixEvent[] } }>;
    invite?: Record<string, { invite_state?: { events?: MatrixEvent[] } }>;
    leave?: Record<string, unknown>;
  };
}

let catchUpPending = false;
/** The room cache of the running sync loop (contacts search reads the people in it). */
let current: SyncState | null = null;

/** Everyone in the inbox's bridged rooms, with the groups they are in. */
export function knownPeople(): Map<string, { name: string; groups: string[] }> {
  const out = new Map<string, { name: string; groups: string[] }>();
  for (const room of Object.values(current?.rooms ?? {})) {
    const group = room.dm === true ? null : room.name;
    for (const [u, n] of Object.entries(room.members)) {
      if (!u.startsWith("@whatsapp_") && !u.startsWith("@linkedin_")) continue;
      const e = out.get(u) ?? { name: "", groups: [] };
      if (n && !looksUnnamed(n)) e.name = n;
      if (group && !e.groups.includes(group)) e.groups.push(group);
      out.set(u, e);
    }
  }
  return out;
}
const status = { running: false, lastSyncAt: 0, error: undefined as string | undefined, rooms: 0, chats: 0, lastNewRoomAt: 0 };
export const matrixStatus = () => ({ ...status });

export async function mx<T>(store: Store, method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  assertMatrixRequest(store, method, path);
  const cfg = inboxConfig();
  const res = await fetch(cfg.matrixUrl + path, {
    method,
    headers: { Authorization: `Bearer ${cfg.accessToken}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Matrix ${method} ${path.split("?")[0]}: ${res.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * Send a text into a bridged room, as a quoted reply to `replyTo` (a Matrix event id) if given: the
 * WhatsApp bridge sends it as a WhatsApp reply. Only called through sendChat (guards + DRY_RUN).
 */
export async function sendText(store: Store, roomId: string, text: string, replyTo?: string) {
  const content = { msgtype: "m.text", body: text, ...(replyTo ? { "m.relates_to": { "m.in_reply_to": { event_id: replyTo } } } : {}) };
  await mx(store, "PUT", `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${randomUUID()}`, content);
}

const MXC = /^mxc:\/\/([A-Za-z0-9.:[\]-]+)\/([A-Za-z0-9_-]+)$/;

/**
 * A photo or file of a chat, from the inbox's Matrix server (authenticated media, Matrix 1.11). With
 * `thumb`, a picture scaled down to fit `size` px (cropped square when small: photos of people) when the
 * server makes one, else the file itself.
 */
export async function matrixMedia(store: Store, mxc: string, thumb = false, size = 800): Promise<globalThis.Response> {
  const m = mxc.match(MXC);
  if (!m) throw new Error("Not a chat file address");
  const cfg = inboxConfig();
  const get = async (path: string) => {
    assertMatrixRequest(store, "GET", path);
    return fetch(cfg.matrixUrl + path, { headers: { Authorization: `Bearer ${cfg.accessToken}` }, signal: AbortSignal.timeout(120_000) });
  };
  const at = `${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}`;
  if (thumb) {
    const r = await get(`/_matrix/client/v1/media/thumbnail/${at}?width=${size}&height=${size}&method=${size < 200 ? "crop" : "scale"}`).catch(() => null);
    if (r?.ok) return r;
    await r?.body?.cancel().catch(() => undefined);
  }
  const r = await get(`/_matrix/client/v1/media/download/${at}`);
  if (!r.ok) throw new Error(`The file isn't available (${r.status})`);
  return r;
}

const FILTER = {
  presence: { types: [] },
  // Mutes (push rules), archive and "marked unread" (room tags and account data), and the owner's read
  // receipts: what the owner does in the apps themselves, set by the bridges as the owner (remote-state.ts).
  account_data: { types: ["m.push_rules"] },
  room: {
    account_data: { types: ["m.tag", "m.marked_unread", "com.famedly.marked_unread"] },
    ephemeral: { types: ["m.receipt"] },
    state: { lazy_load_members: true, types: ["m.room.member", "m.room.name", "m.room.avatar", "m.bridge", "uk.half-shot.bridge"] },
    // Reactions, and redactions (a reaction taken back): matrix/reactions.ts.
    timeline: { limit: 20, types: ["m.room.message", "m.sticker", "m.reaction", "m.room.redaction", "m.room.member", "m.room.name", "m.room.avatar", "m.bridge", "uk.half-shot.bridge"] },
  },
};

const FILTER_KEY = JSON.stringify(FILTER);
/** What /messages reads of a room. */
const MESSAGES_FILTER = encodeURIComponent(JSON.stringify({ types: ["m.room.message", "m.sticker", "m.reaction"] }));
/** A room's reactions, read once (reactionsRead). */
const REACTIONS_FILTER = encodeURIComponent(JSON.stringify({ types: ["m.reaction"] }));

async function filterId(store: Store, state: SyncState) {
  if (state.filterId && state.filterKey === FILTER_KEY) return state.filterId;
  const owner = inboxConfig().ownerUserId;
  const r = await mx<{ filter_id: string }>(store, "POST", `/_matrix/client/v3/user/${encodeURIComponent(owner)}/filter`, FILTER);
  state.filterId = r.filter_id;
  state.filterKey = FILTER_KEY;
  return r.filter_id;
}

let pendingOpen: { loop: Loop; person: Person }[] = [];
let finishTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleFinish(store: Store) {
  if (finishTimer) return;
  finishTimer = setTimeout(() => {
    finishTimer = undefined;
    const open = pendingOpen;
    pendingOpen = [];
    void finishPull(store, open, `WhatsApp/LinkedIn: ${open.length} open chats`).catch((e: Error) => log(store, "guard_block", `Drafting failed: ${e.message}`));
  }, FINISH_EVERY_MS);
}

/** Apply one /sync response. Exported for tests; returns the rooms that produced messages. */
export interface SyncIo {
  join(roomId: string): Promise<void>;
  /** Latest messages of a room, newest first (GET /rooms/{id}/messages?dir=b). */
  messages(roomId: string): Promise<MatrixEvent[]>;
  /** Latest reactions of a room, newest first. */
  reactions?(roomId: string): Promise<MatrixEvent[]>;
  /** A room's whole state (GET /rooms/{id}/state): its members' photos, once. */
  state?(roomId: string): Promise<MatrixEvent[]>;
  /** A user's global photo (GET /profile/{id}/avatar_url). */
  profileAvatar?(userId: string): Promise<string | undefined>;
  /** A user's global display name (GET /profile/{id}/displayname). */
  profileName?(userId: string): Promise<string | undefined>;
  /** The owner's own ghosts when known for sure (WhatsApp: from the bridge, see bridges/own.ts). */
  ownGhosts?(): string[];
}

/** Contacts whose global profile was already asked for (once per process). */
const profileAsked = new Set<string>();

function take(store: Store, roomId: string, read: ReturnType<typeof signalsFromRoom>) {
  if (!read?.signals.length) return false;
  store.chatRoutes ??= {};
  store.chatRoutes[read.route] = `matrix:${roomId}`;
  for (const sig of read.signals) ingest(store, sig);
  openOrClose(store, read.signals[read.signals.length - 1], pendingOpen);
  return true;
}

export async function applySync(store: Store, state: SyncState, resp: SyncResponse, remoteIds: Partial<Record<BridgeName, string>>, io: SyncIo) {
  current = state;
  const { ownerUserId: owner, serverName: server } = inboxConfig();
  for (const [roomId, inv] of Object.entries(resp.rooms?.invite ?? {})) {
    const me = inv.invite_state?.events?.find((e) => e.type === "m.room.member" && e.state_key === owner);
    if (me && (isBridgeBot(me.sender, server) || ghostOf(me.sender, server))) {
      await io.join(roomId).catch((e: Error) => log(store, "guard_block", `Join ${roomId} failed: ${e.message}`));
      status.lastNewRoomAt = Date.now();
    }
  }
  const since = Date.now() - LOOKBACK_DAYS * 86_400_000;
  const touched: string[] = [];
  const joined = Object.entries(resp.rooms?.join ?? {});
  // State first for every room, so our own ghost is known before any room is read.
  for (const [roomId, r] of joined) {
    if (!state.rooms[roomId]) status.lastNewRoomAt = Date.now();
    const room = (state.rooms[roomId] ??= { members: {} });
    applyState(room, [...(r.state?.events ?? []), ...(r.timeline?.events ?? []).filter((e) => e.state_key !== undefined)], server);
    if (r.summary?.["m.heroes"]) room.heroes = r.summary["m.heroes"];
    if (r.summary?.["m.joined_member_count"] !== undefined) room.joinedCount = r.summary["m.joined_member_count"];
  }
  const own: Own = { remoteIds, ghosts: ownGhostsOf(Object.values(state.rooms), server) };
  for (const g of io.ownGhosts?.() ?? []) own.ghosts!.add(g);
  repairOwnMessages(store, own.ghosts!);
  let renamed = false;
  // A contact renamed by the bridge (names from the phone's contacts arrive after the chats). Seen on a real
  // account: the DM room kept the number as the member name while the contact's global profile had the name.
  for (const room of Object.values(state.rooms)) {
    const c = contactOf(room, server, own);
    if (!c) continue;
    const person = store.people.find((p) => [...p.identifiers.phones, ...p.identifiers.linkedin, ...(p.identifiers.whatsapp ?? [])].includes(c.route));
    if (!person) continue;
    const saved = c.channel === "whatsapp" ? savedNameOf([...person.identifiers.phones, ...(person.identifiers.whatsapp ?? [])]) : undefined;
    // The name they set for themselves, shown by their number when the owner hasn't saved them.
    const alias = c.channel === "whatsapp" && !saved ? aliasOf([...person.identifiers.phones, ...(person.identifiers.whatsapp ?? [])]) : undefined;
    if (person.alias !== alias) {
      person.alias = alias;
      renamed = true;
    }
    if (saved) {
      if (person.displayName !== saved) person.displayName = saved;
      continue;
    }
    if (!looksUnnamed(person.displayName)) continue;
    let name = c.name;
    if ((!name || looksUnnamed(name)) && io.profileName && !profileAsked.has(c.other)) {
      profileAsked.add(c.other);
      name = await io.profileName(c.other).catch(() => undefined);
      if (name && !looksUnnamed(name)) room.members[c.other] = name;
    }
    if (name && !looksUnnamed(name)) person.displayName = name;
  }
  // Names saved in the owner's phone contacts first, for everyone in the rooms (authors, search, rows);
  // the people who wrote in a group and are only a number get the name they set for themselves.
  const authors = new Set(store.signals.map((s) => s.authorId).filter(Boolean));
  for (const room of Object.values(state.rooms))
    for (const u of Object.keys(room.members)) {
      const g = ghostOf(u, server);
      if (g?.bridge !== "whatsapp") continue;
      const key = /^\d{6,}$/.test(g.remoteId) ? normPhone(g.remoteId) : `whatsapp-${g.remoteId}`;
      const saved = savedNameOf([key]);
      if (saved && room.members[u] !== saved) room.members[u] = saved;
      const alias = !saved && authors.has(u) && looksUnnamed(room.members[u] ?? "") ? aliasOf([key]) : undefined;
      if (alias && store.aliases?.[u] !== alias) {
        (store.aliases ??= {})[u] = alias;
        renamed = true;
      }
    }
  const nameSenders = async (events: MatrixEvent[]) => {
    if (!io.profileName) return;
    let asked = 0;
    for (const ev of events) {
      if (asked >= 30 || ev.type !== "m.room.message" || profileAsked.has(ev.sender) || !ghostOf(ev.sender, server)) continue;
      if (!Object.values(state.rooms).some((room) => ev.sender in room.members && looksUnnamed(room.members[ev.sender] ?? ""))) continue;
      profileAsked.add(ev.sender);
      asked++;
      const name = await io.profileName(ev.sender).catch(() => undefined);
      if (name && !looksUnnamed(name)) for (const room of Object.values(state.rooms)) if (ev.sender in room.members) room.members[ev.sender] = name;
    }
  };
  // Group authors shown as numbers: ask their global profile once (as for one-to-one contacts).
  await nameSenders(joined.flatMap(([, r]) => r.timeline?.events ?? []));
  const isOwnEvent = (eventId: string) => store.signals.some((s) => s.externalId === `matrix-${eventId}` && s.direction === "outbound");
  const readRoom = (roomId: string, room: RoomCache, events: MatrixEvent[]) =>
    signalsFromRoom(roomId, room, events, { owner, server, own, since }) ?? signalsFromGroup(roomId, room, events, { owner, server, own, since, isOwnEvent });
  // Who reacted, as the room knows them (after the messages they react to are in).
  const whoIn =
    (room: RoomCache): Who =>
    (sender) => ({ own: sender === owner || isOwn(sender, server, own), author: (room.members[sender] || "").replace(/ \((WA|WhatsApp|LinkedIn)\)$/, "") || undefined });
  let reacted = 0;
  for (const [roomId, r] of joined) {
    const room = state.rooms[roomId];
    const read = readRoom(roomId, room, r.timeline?.events ?? []);
    if (read) room.read = true;
    if (take(store, roomId, read)) touched.push(roomId);
    reacted += applyReactions(store, r.timeline?.events ?? [], whoIn(room));
  }
  // Authors whose name arrived after their messages.
  const authorNames = new Map<string, string>();
  for (const room of Object.values(state.rooms)) for (const [u, n] of Object.entries(room.members)) if (n && !looksUnnamed(n)) authorNames.set(u, n);
  // Group authors follow the person's current name (saved contact name first, see above).
  for (const s of store.signals) {
    const n = s.authorId && authorNames.get(s.authorId);
    if (n && s.author !== n) s.author = n;
  }
  // Group names change; the row follows.
  for (const [roomId, room] of Object.entries(state.rooms)) {
    const g = room.name && groupOf(roomId, room, server, own);
    if (!g) continue;
    const person = store.people.find((p) => p.group && p.identifiers.groups?.includes(g.route));
    if (person && person.displayName !== g.name) person.displayName = g.name;
  }
  // Chats whose messages we never read (recognised late, or first seen while the backend was down).
  let caught = 0;
  catchUpPending = false;
  for (const [roomId, room] of Object.entries(state.rooms)) {
    if (room.read || !(otherOf(room, server, own) || groupOf(roomId, room, server, own))) continue;
    if (caught >= CATCH_UP_PER_STEP) {
      catchUpPending = true;
      break;
    }
    caught++;
    const events = await io.messages(roomId).catch((e: Error) => {
      log(store, "guard_block", `Reading ${roomId} failed: ${e.message}`);
      return null;
    });
    if (!events) continue;
    room.read = true;
    room.media = true;
    await nameSenders(events);
    if (take(store, roomId, readRoom(roomId, room, [...events].reverse()))) touched.push(roomId);
    reacted += applyReactions(store, [...events].reverse(), whoIn(room));
  }
  // Once, after an update: chats read by versions that skipped photos, files and quoted replies are read
  // again. As history (no card, no sorting, nothing unarchived): only what was missing is added.
  for (const [roomId, room] of Object.entries(state.rooms)) {
    if (room.media || !room.read || !(otherOf(room, server, own) || groupOf(roomId, room, server, own))) continue;
    if (caught >= CATCH_UP_PER_STEP) {
      catchUpPending = true;
      break;
    }
    caught++;
    const events = await io.messages(roomId).catch(() => null);
    if (!events) continue;
    room.media = true;
    for (const sig of readRoom(roomId, room, [...events].reverse())?.signals ?? []) ingest(store, { ...sig, history: true });
    reacted += applyReactions(store, [...events].reverse(), whoIn(room));
  }
  // Once, after an update: the reactions made before this version read them (new ones come with /sync).
  for (const [roomId, room] of Object.entries(state.rooms)) {
    if (room.reactionsRead || !room.read || !io.reactions) continue;
    if (caught >= CATCH_UP_PER_STEP) {
      catchUpPending = true;
      break;
    }
    caught++;
    const events = await io.reactions(roomId).catch(() => null);
    if (!events) continue;
    room.reactionsRead = true;
    reacted += applyReactions(store, [...events].reverse(), whoIn(room));
  }
  // Once, after an update: each room's whole state, for its members' photos (/sync repeats only changes).
  for (const [roomId, room] of Object.entries(state.rooms)) {
    if (room.stateRead || !io.state) continue;
    if (caught >= CATCH_UP_PER_STEP) {
      catchUpPending = true;
      break;
    }
    caught++;
    const events = await io.state(roomId).catch(() => null);
    if (!events) continue;
    room.stateRead = true;
    applyState(room, events, server);
  }
  // Photos the rooms carry first; then those they don't, from people's global profile (the bridge sets it
  // as it refreshes them): each person at most once a day, a few per step. Only the inbox's own Matrix
  // server is asked.
  let pictured = applyAvatars(store, state.rooms, server, own);
  if (io.profileAvatar) {
    const asked = (state.profiles ??= {});
    let n = 0;
    for (const u of wantedProfiles(store, state.rooms, server, own)) {
      if (n >= PROFILES_PER_STEP) break;
      if (Date.now() - (asked[u] ?? 0) < 86_400_000) continue;
      n++;
      asked[u] = Date.now();
      const pic = await io.profileAvatar(u).catch(() => undefined);
      if (!pic?.startsWith("mxc://")) continue;
      (store.avatars ??= {})[u] = pic;
      pictured = true;
    }
    if (n) applyAvatars(store, state.rooms, server, own);
  }
  // What the owner did in the apps themselves: archive, marked unread, read, mute.
  const changes: string[] = [];
  for (const [roomId, r] of joined) {
    const room = state.rooms[roomId];
    if (!room) continue;
    if (r.account_data?.events?.length) changes.push(...applyRoomAccountData(store, roomId, (room.remote ??= {}), r.account_data.events));
    if (r.ephemeral?.events?.length) applyReceipts(store, roomId, owner, r.ephemeral.events);
  }
  const rules = resp.account_data?.events?.find((e) => e.type === "m.push_rules");
  if (rules) changes.push(...applyMutes(store, mutedRooms(rules.content)));
  logRemote(store, changes);
  for (const roomId of Object.keys(resp.rooms?.leave ?? {})) delete state.rooms[roomId];
  status.rooms = Object.keys(state.rooms).length;
  status.chats = Object.keys(store.chatRoutes ?? {}).filter((k) => store.chatRoutes![k].startsWith("matrix:")).length;
  if (touched.length) scheduleFinish(store);
  // Only reactions, photos or aliases changed: nothing else saves.
  else if (reacted || pictured || renamed) saveStore(store);
  return touched;
}

/**
 * Group messages read before the owner's own ghost was known (a new inbox: the bridge makes the group
 * rooms before enough one-to-one chats show which ghost is the owner) were kept as someone else's,
 * under the owner's own name. They become the owner's; a group whose last message is the owner's own
 * no longer waits for a reply. Cheap when there is nothing to repair.
 */
export function repairOwnMessages(store: Store, ghosts: Set<string>): number {
  if (!ghosts.size) return 0;
  const touched = new Set<string>();
  for (const s of store.signals) {
    if (s.direction !== "inbound" || !s.authorId || !ghosts.has(s.authorId)) continue;
    s.direction = "outbound";
    delete s.author;
    delete s.authorId;
    delete s.toYou;
    touched.add(s.personId);
  }
  for (const personId of touched) {
    const last = store.signals.filter((s) => s.personId === personId).reduce((a, b) => (b.occurredAt >= a.occurredAt ? b : a));
    const loop = store.loops.find((l) => l.personId === personId && ACTIVE_STATES.includes(l.state));
    if (last.direction === "outbound" && loop?.triggerType === "inbound_push" && !loop.handoff) loop.state = "dismissed";
  }
  // A message sent from Imprint whose echo was taken for someone else's: now the same message twice.
  if (touched.size) dropEchoedSends(store);
  if (touched.size) log(store, "ingest", `WhatsApp/LinkedIn: your own messages in ${touched.size} groups were shown as someone else's, fixed`);
  return touched.size;
}

// ---- the other direction: what the owner does here, in the app (the bridge passes it on)

const enc = encodeURIComponent;
const ownerPath = () => `/_matrix/client/v3/user/${enc(inboxConfig().ownerUserId)}/rooms`;

/** The latest message of this person's chat that came through Matrix (what a read receipt points at). */
function lastMatrixEvent(store: Store, person: Person): string | undefined {
  let best: { at: number; id: string } | undefined;
  for (const s of store.signals) if (s.personId === person.id && s.externalId.startsWith("matrix-") && (!best || s.occurredAt >= best.at)) best = { at: s.occurredAt, id: s.externalId.slice("matrix-".length) };
  return best?.id;
}

/** Read here: read in WhatsApp/LinkedIn too (the contact sees it as read, as when reading on the phone). */
export async function readInApp(store: Store, person: Person) {
  const r = roomOf(store, person);
  const ev = r && lastMatrixEvent(store, person);
  if (!r || !ev) return;
  await mx(store, "POST", `/_matrix/client/v3/rooms/${enc(r.roomId)}/receipt/m.read/${enc(ev)}`, {});
  const room = current?.rooms[r.roomId];
  if (room?.remote?.markedUnread) {
    await mx(store, "PUT", `${ownerPath()}/${enc(r.roomId)}/account_data/m.marked_unread`, { unread: false });
    room.remote.markedUnread = false;
  }
}

/** Marked unread here: marked unread in the app too. */
export async function unreadInApp(store: Store, person: Person) {
  const r = roomOf(store, person);
  if (!r) return;
  await mx(store, "PUT", `${ownerPath()}/${enc(r.roomId)}/account_data/m.marked_unread`, { unread: true });
  const room = current?.rooms[r.roomId];
  if (room) (room.remote ??= {}).markedUnread = true;
}

/** Archived (or not) here: the same in WhatsApp. LinkedIn's bridge can't archive, so it stays in Imprint there. */
export async function archiveInApp(store: Store, person: Person, archived: boolean) {
  const r = roomOf(store, person);
  if (!r || r.app !== "whatsapp") return;
  const path = `${ownerPath()}/${enc(r.roomId)}/tags/${ARCHIVE_TAG}`;
  if (archived) await mx(store, "PUT", path, { order: 0.5 });
  else await mx(store, "DELETE", path);
  const room = current?.rooms[r.roomId];
  // Our own change coming back in /sync is not news.
  if (room) (room.remote ??= {}).archived = archived;
}

/**
 * React to a WhatsApp or LinkedIn message as the owner, or take the owner's reaction back (key null, or
 * the same emoji again). One reaction per message: a new one replaces the owner's earlier one. Through the
 * guard: sent only with DRY_RUN off, and only the owner's own reaction is ever taken back.
 */
export async function reactInApp(store: Store, person: Person, sig: Signal, key: string | null) {
  if (!sig.externalId.startsWith("matrix-") || (sig.channel !== "whatsapp" && sig.channel !== "linkedin")) throw new Error("Reactions work on WhatsApp and LinkedIn messages");
  const r = roomOf(store, person, sig.channel);
  if (!r) throw new Error("This chat isn't connected to the app any more");
  if (isDryRun()) throw new Error("Test mode is on: nothing is sent, reactions included");
  const mine = sig.reactions?.find((x) => x.own);
  if (mine) {
    await mx(store, "PUT", `/_matrix/client/v3/rooms/${enc(r.roomId)}/redact/${enc(mine.eventId)}/${randomUUID()}`, {});
    sig.reactions = sig.reactions!.filter((x) => x !== mine);
  }
  if (!key || (mine && sameEmoji(key, mine.key))) return;
  const content = { "m.relates_to": { rel_type: "m.annotation", event_id: sig.externalId.slice("matrix-".length), key } };
  const sent = await mx<{ event_id: string }>(store, "PUT", `/_matrix/client/v3/rooms/${enc(r.roomId)}/send/m.reaction/${randomUUID()}`, content);
  // Its echo in /sync has the same event id: not added twice.
  sig.reactions = [...(sig.reactions ?? []), { key, eventId: sent.event_id, own: true }];
}

/** Fire and forget from the routes: a failure is logged, the owner's action here already happened. */
export function toApp(store: Store, what: string, work: Promise<unknown>) {
  void work.catch((e: Error) => log(store, "guard_block", `Couldn't pass "${what}" on to the app: ${e.message}`));
}

let rulesRead = false;
/**
 * Once per room (inboxes from before archive sync) and once per start (mutes): the current archive tags
 * and push rules, which an incremental /sync doesn't repeat. A chat archived here but not in WhatsApp is
 * archived there now (Imprint's earlier archive wins once); LinkedIn's stay as they are. Exported for tests.
 */
export async function readRemoteOnce(store: Store, state: SyncState) {
  if (!rulesRead) {
    const rules = await mx<unknown>(store, "GET", "/_matrix/client/v3/pushrules/").catch(() => null);
    if (rules) {
      logRemote(store, applyMutes(store, mutedRooms(rules)));
      rulesRead = true;
    }
  }
  if (!state.archiveRepaired) {
    for (const [roomId, room] of Object.entries(state.rooms)) {
      const person = room.remote?.archived ? personOfRoom(store, roomId) : undefined;
      if (!person || person.archivedAt) continue;
      room.remote!.archived = undefined;
      room.remoteRead = false;
    }
    state.archiveRepaired = true;
  }
  let n = 0;
  for (const [roomId, room] of Object.entries(state.rooms)) {
    // Not before the room has someone (its messages read): the tag would have nobody to archive.
    if (room.remoteRead || !personOfRoom(store, roomId)) continue;
    if (n++ >= CATCH_UP_PER_STEP) break;
    const tags = await mx<{ tags?: Record<string, unknown> }>(store, "GET", `${ownerPath()}/${enc(roomId)}/tags`).catch(() => null);
    if (!tags) continue;
    room.remoteRead = true;
    const seen = (room.remote ??= {});
    logRemote(store, applyRoomAccountData(store, roomId, seen, [{ type: "m.tag", content: { tags: tags.tags ?? {} } }]));
    const person = personOfRoom(store, roomId);
    if (person?.archivedAt && !seen.archived) {
      const r = roomOf(store, person);
      if (r?.app === "whatsapp") toApp(store, "archive", archiveInApp(store, person, true));
    }
  }
}

/** Runs for the life of the process. */
export async function syncForever(signal: AbortSignal) {
  if (status.running) return;
  status.running = true;
  const state: SyncState = kvGet<SyncState>("matrix") ?? { since: null, rooms: {} };
  current = state;
  let backoff = 1000;
  while (!signal.aborted) {
    const store = db();
    try {
      const own = await ownRemoteIds(store);
      const fid = await filterId(store, state);
      // While chats are still being read (catch-up), do not wait for news between steps.
      const q = `filter=${encodeURIComponent(fid)}&timeout=${state.since && !catchUpPending ? LONG_POLL_MS : 0}${state.since ? `&since=${encodeURIComponent(state.since)}` : ""}`;
      const resp = await mx<SyncResponse>(store, "GET", `/_matrix/client/v3/sync?${q}`, undefined, LONG_POLL_MS + 30_000);
      await applySync(store, state, resp, own, {
        join: (roomId) => mx(store, "POST", `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/join`, {}).then(() => undefined),
        ownGhosts: () => {
          const lid = ownWhatsAppLid();
          return lid ? [`@whatsapp_lid-${lid}:${inboxConfig().serverName}`] : [];
        },
        profileName: (userId) => mx<{ displayname?: string }>(store, "GET", `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/displayname`).then((r) => r.displayname),
        messages: (roomId) => mx<{ chunk: MatrixEvent[] }>(store, "GET", `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=30&filter=${MESSAGES_FILTER}`).then((r) => r.chunk),
        state: (roomId) => mx<MatrixEvent[]>(store, "GET", `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state`),
        profileAvatar: (userId) => mx<{ avatar_url?: string }>(store, "GET", `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/avatar_url`).then((r) => r.avatar_url),
        reactions: (roomId) => mx<{ chunk: MatrixEvent[] }>(store, "GET", `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=50&filter=${REACTIONS_FILTER}`).then((r) => r.chunk),
      });
      await readRemoteOnce(store, state);
      state.since = resp.next_batch;
      kvSet("matrix", state);
      status.lastSyncAt = Date.now();
      status.error = undefined;
      backoff = 1000;
    } catch (e) {
      if (signal.aborted) break;
      status.error = (e as Error).message;
      log(store, "guard_block", `Matrix sync failed: ${status.error}`);
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 60_000);
    }
  }
  status.running = false;
}

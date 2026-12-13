// What the owner does in WhatsApp and LinkedIn themselves, as the bridges report it on the owner's
// Matrix account (double puppeting, see boot/src/bridges.ts):
//   archived   the room tag m.lowpriority (bridge setting archive_tag) -> the conversation is archived here
//   unread     "marked as unread" (m.marked_unread room account data)  -> unread here
//   read       the owner's read receipt (m.receipt)                      -> read here, up to that message
//   muted      a push rule that silences the room (m.push_rules)         -> not watched here, unless the
//                                                                            owner chose otherwise (engine/watch.ts)
// And which room is whose: rooms map to people through store.chatRoutes (route -> "matrix:<room>").
// Pure: no network. client.ts calls these on each /sync and sends the other direction.
import { log, now } from "@/db/store";
import { archive } from "@/engine/executor";
import type { Person, Store } from "@/engine/types";
import type { MatrixEvent } from "./rooms";

/** Account data and receipts carry only a type and content. */
export type Ev = Pick<MatrixEvent, "type" | "content">;

export const ARCHIVE_TAG = "m.lowpriority";
const UNREAD_TYPES = new Set(["m.marked_unread", "com.famedly.marked_unread"]);

/** What we last saw of a room's remote state (kept with the room cache, so only changes count). */
export interface RemoteRoomState {
  archived?: boolean;
  markedUnread?: boolean;
}

/** Everything a person can be routed by. */
export const routeKeys = (p: Person) => [...p.identifiers.phones, ...p.identifiers.linkedin, ...(p.identifiers.whatsapp ?? []), ...(p.identifiers.groups ?? [])];

export function personOfRoom(store: Store, roomId: string): Person | undefined {
  const target = `matrix:${roomId}`;
  const routes = new Set(Object.entries(store.chatRoutes ?? {}).filter(([, v]) => v === target).map(([k]) => k));
  if (!routes.size) return undefined;
  return store.people.find((p) => !p.sample && routeKeys(p).some((k) => routes.has(k)));
}

/** The person's WhatsApp or LinkedIn room (on `only` that app, when given), and which app it is. */
export function roomOf(store: Store, person: Person, only?: "whatsapp" | "linkedin"): { roomId: string; app: "whatsapp" | "linkedin" } | undefined {
  for (const k of routeKeys(person)) {
    const r = store.chatRoutes?.[k];
    if (!r?.startsWith("matrix:")) continue;
    const linkedin = person.identifiers.linkedin.includes(k) || k.startsWith("linkedin-");
    const app = linkedin ? "linkedin" : "whatsapp";
    if (only && app !== only) continue;
    return { roomId: r.slice("matrix:".length), app };
  }
  return undefined;
}

/** A room's account data from /sync: archive and "marked unread". Returns what changed, for the log. */
export function applyRoomAccountData(store: Store, roomId: string, seen: RemoteRoomState, events: Ev[]): string[] {
  const changed: string[] = [];
  const person = personOfRoom(store, roomId);
  for (const ev of events) {
    const c = (ev.content ?? {}) as Record<string, unknown>;
    if (ev.type === "m.tag") {
      const archived = Object.keys((c.tags ?? {}) as Record<string, unknown>).includes(ARCHIVE_TAG);
      // A room whose messages aren't read yet (a first import) has nobody to archive: leave it unseen, so
      // client.ts readRemoteOnce reads its tags again once it has someone.
      if (!person) continue;
      if (seen.archived === archived) continue;
      const first = seen.archived === undefined;
      seen.archived = archived;
      // The first look at a room never unarchives: a chat archived in Imprint before archive sync stays archived.
      if (first && !archived) continue;
      if (archived && !person.archivedAt) {
        archive(store, person);
        changed.push(`${person.displayName}: archived in the app`);
      } else if (!archived && person.archivedAt) {
        person.archivedAt = undefined;
        changed.push(`${person.displayName}: unarchived in the app`);
      }
    } else if (UNREAD_TYPES.has(ev.type)) {
      const unread = c.unread === true;
      if (seen.markedUnread === unread) continue;
      seen.markedUnread = unread;
      if (person && unread) {
        person.readAt = 0;
        changed.push(`${person.displayName}: marked unread in the app`);
      }
    }
  }
  return changed;
}

/** The owner's read receipts in a room (ephemeral m.receipt): read here up to that message. */
export function applyReceipts(store: Store, roomId: string, owner: string, events: Ev[]): boolean {
  let moved = false;
  for (const ev of events) {
    if (ev.type !== "m.receipt") continue;
    for (const [eventId, kinds] of Object.entries((ev.content ?? {}) as Record<string, Record<string, Record<string, { ts?: number }>>>)) {
      const mine = kinds["m.read"]?.[owner] ?? kinds["m.read.private"]?.[owner];
      if (!mine) continue;
      const person = personOfRoom(store, roomId);
      if (!person) continue;
      // Up to the message read (later ones stay unread); a message we don't have: up to when it was read.
      const sig = store.signals.find((s) => s.externalId === `matrix-${eventId}`);
      const upTo = sig ? sig.occurredAt : (mine.ts ?? now(store));
      if (upTo > (person.readAt ?? 0)) {
        person.readAt = upTo;
        moved = true;
      }
    }
  }
  return moved;
}

/** Rooms silenced by the owner's push rules: a room rule, or an override for one room, that doesn't notify. */
export function mutedRooms(pushRules: unknown): Set<string> {
  const out = new Set<string>();
  const global = ((pushRules as { global?: Record<string, unknown> } | null)?.global ?? {}) as Record<string, { rule_id?: string; enabled?: boolean; actions?: unknown[]; conditions?: { kind?: string; key?: string; pattern?: string }[] }[]>;
  const silent = (actions: unknown[] | undefined) => !(actions ?? []).some((a) => a === "notify" || (typeof a === "object" && a !== null && (a as { set_tweak?: string }).set_tweak === "sound"));
  for (const r of global.room ?? []) if (r.enabled !== false && r.rule_id?.startsWith("!") && silent(r.actions)) out.add(r.rule_id);
  for (const r of global.override ?? []) {
    if (r.enabled === false || !silent(r.actions)) continue;
    const cond = r.conditions?.find((c) => c.kind === "event_match" && c.key === "room_id");
    if (cond?.pattern?.startsWith("!")) out.add(cond.pattern);
  }
  return out;
}

/** The owner's mutes changed: each WhatsApp/LinkedIn person follows their room. */
export function applyMutes(store: Store, muted: Set<string>): string[] {
  const changed: string[] = [];
  for (const p of store.people) {
    const r = roomOf(store, p);
    if (!r) continue;
    const m = muted.has(r.roomId);
    if (!!p.mutedRemote === m) continue;
    p.mutedRemote = m;
    changed.push(`${p.displayName}: ${m ? "muted" : "unmuted"} in the app${p.watch ? ` (you chose ${p.watch === "on" ? "watched" : "not watched"}, that stays)` : ""}`);
  }
  return changed;
}

export function logRemote(store: Store, changes: string[]) {
  for (const c of changes) log(store, "ingest", c);
}

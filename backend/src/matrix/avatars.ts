// Photos of WhatsApp and LinkedIn people, from the inbox's Matrix server: a DM's contact (the bridge sets
// the DM room's picture to theirs), a group's own picture, and the people writing in groups (their
// picture in the room, else their global profile). Shown by the page through GET /api/media?avatar=1.
// Pure: no network (client.ts reads profiles and room state).
import type { Person, Store } from "@/engine/types";
import { routeKeys } from "./remote-state";
import { contactOf, groupOf, isOwn, type Own, type RoomCache } from "./rooms";

/** Photos from the rooms onto people and group authors. Returns whether anything changed. */
export function applyAvatars(store: Store, rooms: Record<string, RoomCache>, server: string, own: Own): boolean {
  let changed = false;
  const avatars = (store.avatars ??= {});
  for (const room of Object.values(rooms))
    for (const [u, pic] of Object.entries(room.avatars ?? {}))
      if (avatars[u] !== pic && !isOwn(u, server, own)) {
        avatars[u] = pic;
        changed = true;
      }
  const byRoute = new Map<string, Person>();
  for (const p of store.people) if (!p.sample) for (const k of routeKeys(p)) byRoute.set(k, p);
  for (const [roomId, room] of Object.entries(rooms)) {
    const c = contactOf(room, server, own);
    const g = c ? null : groupOf(roomId, room, server, own);
    const person = byRoute.get(c?.route ?? g?.route ?? "");
    const pic = c ? (room.avatar ?? avatars[c.other]) : room.avatar;
    // Someone also on Slack keeps the photo they have: each app replaces only its own.
    if (!person || !pic || person.avatar === pic || (person.avatar && !person.avatar.startsWith("mxc://"))) continue;
    person.avatar = pic;
    changed = true;
  }
  return changed;
}

/** Whom to look up in their global profile: DM contacts and the people writing in groups, without a photo yet. */
export function wantedProfiles(store: Store, rooms: Record<string, RoomCache>, server: string, own: Own): string[] {
  const want = new Set<string>();
  for (const room of Object.values(rooms)) {
    const c = contactOf(room, server, own);
    if (c && !room.avatar) want.add(c.other);
  }
  for (const s of store.signals) if (s.authorId?.startsWith("@")) want.add(s.authorId);
  return [...want].filter((u) => !store.avatars?.[u]);
}

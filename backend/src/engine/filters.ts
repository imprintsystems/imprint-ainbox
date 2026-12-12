// Filtering the chat list (label, channel, unread, needs reply, words) and the owner's saved filters,
// which the page shows in its sidebar. The page applies the same rules to the chats it already has
// (imprint-inbox-web src/lib/shared.ts, matchesFilter): keep the two in step.
import { id, now } from "@/db/store";
import { isSystemLabel } from "./labels";
import type { CardView } from "./view";
import type { Channel, ChatFilter, SavedFilter, Store } from "./types";

const CHANNELS: Channel[] = ["gmail", "whatsapp", "linkedin", "slack"];
const NAME_MAX = 40;
const FILTERS_MAX = 30;
const Q_MAX = 200;

/** Only the known fields, with the right types; anything else is dropped. */
export function cleanFilter(store: Store, raw: unknown): ChatFilter {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? x : typeof x === "string" && x ? x.split(",") : []).map(String);
  const f: ChatFilter = {};
  const labels = list(r.labels).filter((l) => isSystemLabel(l) || store.labels?.some((u) => u.id === l));
  if (labels.length) f.labels = [...new Set(labels)];
  const channels = list(r.channels).filter((c): c is Channel => (CHANNELS as string[]).includes(c));
  if (channels.length) f.channels = [...new Set(channels)];
  if (r.unread === true || r.unread === "true" || r.unread === "1") f.unread = true;
  if (r.needsReply === true || r.needsReply === "true" || r.needsReply === "1") f.needsReply = true;
  if (r.notWatched === true || r.notWatched === "true" || r.notWatched === "1") f.notWatched = true;
  const q = typeof r.q === "string" ? r.q.trim().slice(0, Q_MAX) : "";
  if (q) f.q = q;
  return f;
}

export function isEmptyFilter(f: ChatFilter): boolean {
  return !f.labels?.length && !f.channels?.length && !f.unread && !f.needsReply && !f.notWatched && !f.q;
}

/** Every condition holds: all labels, any of the channels, unread, needs reply, and every word somewhere in the chat. */
export function matchesFilter(c: CardView, f: ChatFilter): boolean {
  if (f.labels?.length && !f.labels.every((l) => c.meta.labels.includes(l))) return false;
  if (f.channels?.length && !f.channels.some((ch) => c.channels.includes(ch))) return false;
  if (f.unread && !c.meta.unread) return false;
  if (f.needsReply && !c.meta.labels.includes("needs_reply")) return false;
  if (f.notWatched && !c.meta.notWatched) return false;
  if (f.q) {
    const hay = [c.person.displayName, c.person.company ?? "", ...c.proof.map((s) => `${s.author ?? ""} ${s.subject ?? ""} ${s.rawText}`)].join(" ").toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

/** Chats in the inbox (not archived or snoozed unless asked) that match, newest first. */
export function filterChats(chats: CardView[], f: ChatFilter, opts: { archived?: boolean } = {}): CardView[] {
  return chats.filter((c) => (opts.archived ? c.meta.archived : !c.meta.archived && !c.meta.snoozed) && matchesFilter(c, f));
}

function cleanName(store: Store, name: unknown, except?: string): string {
  const n = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  if (!n) throw new Error("A saved filter needs a name");
  if ((store.savedFilters ?? []).some((s) => s.id !== except && s.name.toLowerCase() === n.toLowerCase())) throw new Error(`There is already a filter called ${n}`);
  return n;
}

export function saveFilter(store: Store, name: unknown, raw: unknown): SavedFilter {
  store.savedFilters ??= [];
  if (store.savedFilters.length >= FILTERS_MAX) throw new Error(`At most ${FILTERS_MAX} saved filters`);
  const filter = cleanFilter(store, raw);
  if (isEmptyFilter(filter)) throw new Error("Pick at least one filter to save");
  const saved: SavedFilter = { id: id("flt"), name: cleanName(store, name), filter, createdAt: now(store) };
  store.savedFilters.push(saved);
  return saved;
}

function savedFilter(store: Store, filterId: unknown): SavedFilter {
  const f = store.savedFilters?.find((s) => s.id === filterId);
  if (!f) throw new Error("Saved filter not found");
  return f;
}

export function updateFilter(store: Store, filterId: unknown, change: { name?: unknown; filter?: unknown }): SavedFilter {
  const f = savedFilter(store, filterId);
  if (change.name !== undefined) f.name = cleanName(store, change.name, f.id);
  if (change.filter !== undefined) {
    const next = cleanFilter(store, change.filter);
    if (isEmptyFilter(next)) throw new Error("Pick at least one filter to save");
    f.filter = next;
  }
  return f;
}

export function deleteFilter(store: Store, filterId: unknown) {
  const f = savedFilter(store, filterId);
  store.savedFilters = store.savedFilters!.filter((s) => s !== f);
}

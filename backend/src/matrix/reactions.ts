// Reactions on WhatsApp and LinkedIn messages, both ways. Coming in: the bridges post each reaction as an
// m.reaction (m.annotation on the message's event) and take one back with a redaction; we keep them on
// the message (Signal.reactions). Going out: the owner's reaction is sent the same way and the bridge
// passes it on; the guard (db/guards.ts) lets it through only with DRY_RUN off, and takes back only the
// owner's own. The owner keeps one reaction per message, as WhatsApp allows: a new one replaces it.
import type { Reaction, Signal, Store } from "@/engine/types";
import { readReaction, redactedBy, type MatrixEvent } from "./rooms";

/** The same emoji with or without the emoji-style mark (WhatsApp sends "👍️", pickers "👍"). */
export const sameEmoji = (a: string, b: string) => a.replace(/\uFE0F/g, "") === b.replace(/\uFE0F/g, "");

/** Who sent an event, as the room knows them. */
export type Who = (sender: string) => { own: boolean; author?: string };

/** Apply a room's reactions and removals to the messages they are on. Returns how many changed. */
export function applyReactions(store: Store, events: MatrixEvent[], who: Who): number {
  if (!events.some((e) => e.type === "m.reaction" || e.type === "m.room.redaction")) return 0;
  const byEvent = new Map<string, Signal>();
  for (const s of store.signals) if (s.externalId.startsWith("matrix-")) byEvent.set(s.externalId.slice("matrix-".length), s);
  let changed = 0;
  for (const ev of events) {
    const removed = redactedBy(ev);
    if (removed) {
      for (const s of store.signals) {
        if (!s.reactions?.some((r) => r.eventId === removed)) continue;
        s.reactions = s.reactions.filter((r) => r.eventId !== removed);
        changed++;
      }
      continue;
    }
    const r = readReaction(ev);
    const sig = r && byEvent.get(r.target);
    if (!r || !sig || sig.reactions?.some((x) => x.eventId === ev.event_id)) continue;
    const w = who(ev.sender);
    const next: Reaction = { key: r.key, eventId: ev.event_id, ...(w.own ? { own: true } : { authorId: ev.sender }), ...(w.author && !w.own ? { author: w.author } : {}) };
    // One per person and emoji; the owner's newest replaces the owner's older one (one per message).
    const same = (x: Reaction) => (w.own ? !!x.own : x.authorId === ev.sender && sameEmoji(x.key, r.key));
    sig.reactions = [...(sig.reactions ?? []).filter((x) => !same(x)), next];
    changed++;
  }
  return changed;
}

/** Emoji only: what a reaction may be (WhatsApp takes one emoji: skin tones, joiners and flags included). */
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\u200D\uFE0F\u20E3#*0-9])+$/u;

export function isReactionKey(key: unknown): key is string {
  return typeof key === "string" && key.length <= 16 && EMOJI_ONLY.test(key) && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(key);
}

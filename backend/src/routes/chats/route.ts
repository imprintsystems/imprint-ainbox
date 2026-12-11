import { db } from "@/db/store";
import { cleanFilter, filterChats } from "@/engine/filters";
import { snapshot } from "@/engine/view";

// The chat list, filtered: ?labels=a,b&channels=whatsapp&unread=1&needsReply=1&q=words&saved=<id>&archived=1.
// One short row per chat, newest first (the page itself filters the chats it already has).
export async function GET(req: Request) {
  const store = db();
  const url = new URL(req.url);
  const p = Object.fromEntries(url.searchParams);
  const saved = p.saved ? store.savedFilters?.find((f) => f.id === p.saved) : undefined;
  if (p.saved && !saved) return Response.json({ error: "Saved filter not found" }, { status: 404 });
  const filter = saved ? saved.filter : cleanFilter(store, p);
  const chats = filterChats(snapshot(store).chats, filter, { archived: p.archived === "1" || p.archived === "true" });
  return Response.json({
    filter,
    chats: chats.map((c) => {
      const last = c.proof[c.proof.length - 1];
      return { personId: c.person.id, name: c.person.displayName, channels: c.channels, unread: c.meta.unread, labels: c.meta.labels, lastAt: last.occurredAt, preview: last.rawText.replace(/\s+/g, " ").slice(0, 140) };
    }),
  });
}

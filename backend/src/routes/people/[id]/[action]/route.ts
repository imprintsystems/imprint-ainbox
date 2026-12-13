import { saveStore } from "@/db/persist";
import { db } from "@/db/store";
import { archive, draftNow, flipScope, handOff, markRead, sendOwn, snooze, takeBack } from "@/engine/executor";
import { assist, isAssistAction } from "@/engine/assist";
import { learnFromSentDraft } from "@/engine/drafting";
import { setImportance } from "@/engine/importance";
import { setLabel } from "@/engine/labels";
import { ACTIVE_STATES } from "@/engine/types";
import { respond } from "../../../http";
import { archiveInApp, reactInApp, readInApp, toApp, unreadInApp } from "@/matrix/client";
import { isReactionKey } from "@/matrix/reactions";
import { notWatched, NotWatched, setWatched } from "@/engine/watch";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  return respond(async () => {
    const store = db();
    const person = store.people.find((p) => p.id === id);
    if (!person) throw new Error("Person not found");
    switch (action) {
      case "send": {
        const channel = body.channel === "whatsapp" || body.channel === "linkedin" || body.channel === "slack" ? body.channel : "gmail";
        const text = String(body.body ?? "");
        await sendOwn(store, person, channel, text, body.subject ? String(body.subject) : undefined, typeof body.replyTo === "string" ? body.replyTo : undefined);
        markRead(store, person);
        toApp(store, "read", readInApp(store, person));
        // Sent from a draft Imprint wrote (the reply box's Draft reply): what the owner changed is how they write.
        if (typeof body.draft === "string" && body.draft.trim()) {
          const lens = await learnFromSentDraft(store, person, body.draft, text, channel);
          if (lens) return { learned: `Learned: ${lens.title}. ${lens.instruction}` };
        }
        return;
      }
      // The owner's reaction on a WhatsApp or LinkedIn message ({ signal: externalId, key: emoji | null }).
      case "react": {
        const sig = store.signals.find((s) => s.personId === person.id && s.externalId === body.signal);
        if (!sig) throw new Error("Message not found");
        if (body.key !== null && !isReactionKey(body.key)) throw new Error("A reaction is one emoji");
        await reactInApp(store, person, sig, body.key);
        return;
      }
      // Read, unread and archive are passed on to WhatsApp/LinkedIn (matrix/client.ts; LinkedIn can't archive).
      case "read":
        markRead(store, person);
        toApp(store, "read", readInApp(store, person));
        return;
      case "unread":
        person.readAt = 0;
        toApp(store, "unread", unreadInApp(store, person));
        return;
      case "archive":
        archive(store, person);
        toApp(store, "archive", archiveInApp(store, person, true));
        return;
      case "unarchive":
        person.archivedAt = undefined;
        toApp(store, "unarchive", archiveInApp(store, person, false));
        return;
      // Not watched: no AI on this conversation (engine/watch.ts). The owner's choice wins over a mute in the app.
      case "unwatch":
        setWatched(store, person, false);
        return;
      case "watch":
        setWatched(store, person, true);
        return;
      case "snooze":
        snooze(store, person);
        return;
      case "unsnooze":
        person.snoozedUntil = undefined;
        return;
      case "handoff":
        if (notWatched(person)) throw new NotWatched("Hand off");
        await handOff(store, person, String(body.instruction ?? ""));
        return;
      case "takeback":
        takeBack(store, person);
        return;
      case "scope":
        flipScope(store, person);
        return;
      case "draft":
        await draftNow(store, person, () => saveStore(store));
        return;
      case "label":
        setLabel(store, person, body.label, body.on !== false);
        return;
      case "assist": {
        // Draft, catch up or loose ends, on the owner's click. Returns text for the page; sends nothing.
        if (!isAssistAction(body.action)) throw new Error("Unknown assist action");
        return { assist: await assist(store, person, body.action, { channel: body.channel, intent: body.intent, rules: body.rules !== false }) };
      }
      case "important":
      case "other": {
        const loop = store.loops.find((l) => l.personId === person.id && ACTIVE_STATES.includes(l.state));
        const learned = setImportance(store, person, action, loop);
        if (action === "important" && loop?.state === "ready") await draftNow(store, person, () => saveStore(store));
        return learned ? { learned } : undefined;
      }
      default:
        throw new Error(`Unknown action ${action}`);
    }
  });
}

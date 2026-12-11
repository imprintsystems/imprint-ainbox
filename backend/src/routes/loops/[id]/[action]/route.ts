import { db } from "@/db/store";
import { approve, clarify, flipScope, generateOffer, never, retarget, rewrite, snooze, uploadExamples, useInGmail } from "@/engine/executor";
import { SAMPLE_PROPOSALS } from "@/integrations/docs";
import { acceptGraduation, declineGraduation } from "@/engine/shadow";
import { respond } from "../../../http";

export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  return respond(async () => {
    const store = db();
    const loop = store.loops.find((l) => l.id === id);
    if (!loop) throw new Error("Card not found");
    const person = store.people.find((p) => p.id === loop.personId);
    if (!person) throw new Error("Person not found");
    switch (action) {
      case "approve":
        return approve(store, loop, person, body.finals ?? {}, body.skip ?? []);
      case "never":
        never(store, loop, person, body.matchType === "domain" ? "domain" : "sender");
        return;
      case "clarify":
        return clarify(store, loop, person, String(body.answer));
      case "scope":
        flipScope(store, person);
        return;
      case "snooze":
        snooze(store, person);
        return;
      case "graduate":
        if (!loop.graduationOffer) return;
        if (body.accept) await acceptGraduation(store, loop.graduationOffer.patternKey, person.scope);
        else declineGraduation(store, loop.graduationOffer.patternKey, person.scope);
        return;
      case "offer-upload": {
        const docs = Array.isArray(body.docs) && body.docs.length ? body.docs : SAMPLE_PROPOSALS;
        const notes = uploadExamples(store, docs);
        if (!store.artifacts.some((a) => a.loopId === loop.id && a.kind === "offer_doc")) generateOffer(store, loop, person);
        return { learned: `Learned from ${docs.length} proposals: ${notes[0]?.toLowerCase() ?? "your structure"}.` };
      }
      case "rewrite": {
        const a = store.artifacts.find((x) => x.id === body.artifactId && x.loopId === loop.id);
        if (!a) throw new Error("Draft not found");
        const payload = await rewrite(a.kind, body.payload ?? a.payload, String(body.instruction ?? ""));
        return payload ? { payload } : { error: "Couldn't apply that. Edit the text directly." };
      }
      case "gmail-draft":
        return (await useInGmail(store, loop, person, String(body.artifactId), body.body === undefined ? undefined : String(body.body))) ?? undefined;
      case "channel": {
        const channel = body.channel === "gmail" || body.channel === "linkedin" || body.channel === "slack" ? body.channel : "whatsapp";
        const a = await retarget(store, loop, person, String(body.artifactId), channel);
        return { payload: a.payload };
      }
      default:
        throw new Error(`Unknown action ${action}`);
    }
  });
}
